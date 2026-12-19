/**
 * Built-in preview copies for the File library.
 *
 * DSH's document viewer chooses its renderer from a filename suffix, while
 * attachment objects have no suffix and live in DSH's attachment store. This
 * module owns the bounded, disposable cache that bridges the two:
 *
 *   indexed original -> separate read-only copy + private sidecar -> viewer
 *
 * Nothing here knows about HTTP, the right Sidebar, or the browser. Every
 * mutation (prepare, renewal, eviction, sweep) runs through one in-process
 * queue, and every file written or removed lives below `<cacheDir>/previews`.
 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import {
  chmod, lstat, mkdir, open, readdir, readFile, rename, rmdir, unlink, writeFile,
} from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { isAttachmentObjectPath } from './indexer.js'
import { TEXT_EXTENSIONS, baseDisplayName, isSha256 } from './util.js'

export const PREVIEW_METADATA_VERSION = 1
export const DEFAULT_PREVIEW_TTL_MS = 24 * 60 * 60 * 1000
export const DEFAULT_PREVIEW_MAX_BYTES = 256 * 1024 * 1024
export const DEFAULT_PREVIEW_SWEEP_INTERVAL_MS = 60 * 60 * 1000
/** Conservative host-side viewer limits (separate from the cache cap). */
export const PREVIEW_COMPLETE_VIEWER_MAX_BYTES = 32 * 1024 * 1024
export const PREVIEW_SPREADSHEET_VIEWER_MAX_BYTES = 16 * 1024 * 1024
export const PREVIEW_META_NAME = '.meta.json'
export const PREVIEW_TEMP_PREFIX = '.tmp-'
/** Bound the alias basename so cache paths stay comfortably below legacy Windows limits. */
export const PREVIEW_MAX_ALIAS_LENGTH = 96

const MIB = 1024 * 1024
const KEY_PATTERN = /^[a-f0-9]{64}$/
const META_TEMP_PREFIX = '.meta.tmp-'
const UNKNOWN_MEDIA_TYPES = new Set([
  '', 'application/octet-stream', 'binary/octet-stream', 'application/unknown', 'application/x-unknown',
])

/** Typed, bounded failures. Routes translate these directly. */
export class PreviewError extends Error {
  /**
   * @param {string} code machine-readable failure code
   * @param {string} message bounded human-readable text (never contains a host path)
   * @param {number} status HTTP status the route should use
   * @param {unknown} [cause]
   */
  constructor(code, message, status, cause) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'PreviewError'
    this.code = code
    this.status = status
    this.bounded = true
  }
}

/* ------------------------------------------------------------ eligibility -- */

const PDF_TYPES = ['application/pdf']
const IMAGE_TYPES = {
  png: ['image/png'],
  jpg: ['image/jpeg', 'image/jpg'],
  jpeg: ['image/jpeg', 'image/jpg'],
  gif: ['image/gif'],
  webp: ['image/webp'],
  bmp: ['image/bmp', 'image/x-ms-bmp'],
  ico: ['image/x-icon', 'image/vnd.microsoft.icon', 'image/ico', 'image/icon'],
}
const SPREADSHEET_TYPES = {
  csv: ['text/csv', 'application/csv', 'text/plain', 'application/vnd.ms-excel'],
  tsv: ['text/tab-separated-values', 'text/tsv', 'text/plain'],
  xls: ['application/vnd.ms-excel', 'application/x-excel', 'application/x-msexcel'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
}
const OFFICE_TYPES = {
  doc: ['application/msword', 'application/vnd.ms-word'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ppt: ['application/vnd.ms-powerpoint', 'application/powerpoint'],
  pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
}

/** Suffixes deliberately kept out of the first release even though the library displays them. */
const EXCLUDED_TEXT_SUFFIXES = new Set(['html', 'htm', 'svg', 'md', 'markdown', 'csv', 'tsv'])
const PLAIN_TEXT_SUFFIXES = new Set([...TEXT_EXTENSIONS].filter(suffix => !EXCLUDED_TEXT_SUFFIXES.has(suffix)))

const TEXT_APPLICATION_TYPES = new Set([
  'application/json', 'application/xml', 'application/javascript', 'application/ecmascript',
  'application/yaml', 'application/x-yaml', 'application/toml', 'application/x-sh', 'application/sql',
  'application/x-ndjson', 'application/x-httpd-php', 'application/x-python-code', 'application/x-ruby',
])

/**
 * Rules keyed by the normalized renderer suffix. `viewerLimit` is `null` for
 * text-paged viewers, which may use the cache limit instead of a fixed cap.
 */
const SUFFIX_RULES = new Map()
const defineRule = (suffix, rule) => { SUFFIX_RULES.set(suffix, { suffix, ...rule }) }
defineRule('pdf', { category: 'pdf', family: 'pdf', types: PDF_TYPES, viewerLimit: PREVIEW_COMPLETE_VIEWER_MAX_BYTES })
for (const [suffix, types] of Object.entries(IMAGE_TYPES)) {
  defineRule(suffix, { category: 'image', family: 'image', types, viewerLimit: PREVIEW_COMPLETE_VIEWER_MAX_BYTES })
}
for (const suffix of ['md', 'markdown']) {
  defineRule(suffix, { category: 'markdown', family: 'text', types: [], viewerLimit: null })
}
for (const suffix of PLAIN_TEXT_SUFFIXES) {
  if (SUFFIX_RULES.has(suffix)) continue
  defineRule(suffix, { category: 'text', family: 'text', types: [], viewerLimit: null })
}
for (const [suffix, types] of Object.entries(SPREADSHEET_TYPES)) {
  defineRule(suffix, { category: 'spreadsheet', family: 'spreadsheet', types, viewerLimit: PREVIEW_SPREADSHEET_VIEWER_MAX_BYTES })
}
for (const [suffix, types] of Object.entries(OFFICE_TYPES)) {
  defineRule(suffix, { category: 'office', family: 'office', types, viewerLimit: PREVIEW_COMPLETE_VIEWER_MAX_BYTES })
}

function normalizeMediaType(value) {
  const raw = typeof value === 'string' ? value.split(';')[0].trim().toLowerCase().replace(/\s+/g, '') : ''
  return raw === '' ? 'application/octet-stream' : raw
}

function isUnknownMediaType(type) {
  return UNKNOWN_MEDIA_TYPES.has(type)
}

function isTextualMediaType(type) {
  if (type.startsWith('text/')) return type !== 'text/html' && type !== 'text/x-component'
  if (TEXT_APPLICATION_TYPES.has(type)) return true
  return type.endsWith('+json') || (type.endsWith('+xml') && type !== 'application/xhtml+xml' && type !== 'image/svg+xml')
}

function mediaTypeAllows(rule, type) {
  if (isUnknownMediaType(type)) return true
  if (rule.family === 'text') return isTextualMediaType(type)
  return rule.types.includes(type)
}

function suffixFromValue(value) {
  if (typeof value !== 'string') return ''
  const suffix = value.trim().toLowerCase().replace(/^\./, '')
  return /^[a-z0-9]{1,10}$/.test(suffix) ? suffix : ''
}

function suffixFromName(name) {
  if (typeof name !== 'string' || name === '') return ''
  const normalized = name.replaceAll('\\', '/')
  const last = normalized.slice(normalized.lastIndexOf('/') + 1)
  return suffixFromValue(extname(last).slice(1))
}

/**
 * Decide, from the indexed normalized suffix and media type only, which
 * built-in renderer may receive a disposable copy of these bytes.
 *
 * @param {object} entry index row (raw or public shape)
 * @param {{maxBytes?: number}} [limits] effective cache cap
 * @returns {{supported: true, category: string, suffix: string, mediaType: string, maxBytes: number, bytes: number}
 *   | {supported: false, reason: string}}
 */
export function previewPolicy(entry, limits = {}) {
  if (entry === null || typeof entry !== 'object') return { supported: false, reason: 'missing' }
  if (entry.available === false || entry.state === 'missing') return { supported: false, reason: 'missing' }

  const maxCacheBytes = positiveInt(limits.maxBytes, DEFAULT_PREVIEW_MAX_BYTES)
  const mediaType = normalizeMediaType(entry.mediaType)
  // The indexed normalized suffix decides the renderer. The library derives
  // `ext` from the name (or from the media type when a name has no suffix), so
  // a hostile `.html` cannot become plain text merely by declaring text/plain.
  const candidates = [suffixFromName(entry.name), suffixFromValue(entry.ext)]
  let rule
  for (const candidate of candidates) {
    const found = SUFFIX_RULES.get(candidate)
    if (found !== undefined) { rule = found; break }
  }
  if (rule === undefined) return { supported: false, reason: 'unsupported-format' }
  // The suffix the viewer will use is the eligible one; a declared media type
  // from a contradictory family (for example an AVIF-labelled .png) is refused.
  if (!mediaTypeAllows(rule, mediaType)) return { supported: false, reason: 'unsupported-format' }

  const rawBytes = Number(entry.bytes)
  const bytes = Number.isFinite(rawBytes) && rawBytes > 0 ? Math.floor(rawBytes) : 0
  if (rule.viewerLimit !== null && bytes > rule.viewerLimit) return { supported: false, reason: 'exceeds-viewer-limit' }
  if (bytes > maxCacheBytes) return { supported: false, reason: 'exceeds-cache-limit' }
  return {
    supported: true,
    category: rule.category,
    suffix: rule.suffix,
    mediaType,
    maxBytes: rule.viewerLimit === null ? maxCacheBytes : Math.min(rule.viewerLimit, maxCacheBytes),
    bytes,
  }
}

/* -------------------------------------------------------- alias and keys -- */

const WINDOWS_RESERVED = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
])

function isReservedStem(stem) {
  return WINDOWS_RESERVED.has(String(stem).toLowerCase())
}

function wellFormed(value) {
  if (typeof value !== 'string') return ''
  return typeof value.toWellFormed === 'function' ? value.toWellFormed() : value
}

function isSafeAliasCandidate(name, suffix) {
  if (typeof name !== 'string' || name.length === 0 || name !== wellFormed(name)) return false
  if ([...name].length > PREVIEW_MAX_ALIAS_LENGTH) return false
  if (name !== name.trim()) return false
  if (name.startsWith('.')) return false // keeps private sidecars and hidden names apart
  if (/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f]/.test(name)) return false
  if (/[. ]$/.test(name)) return false
  if (!name.toLowerCase().endsWith(`.${suffix}`)) return false
  return !isReservedStem(name.split('.')[0])
}

function isValidAlias(alias, suffix) {
  return isSafeAliasCandidate(alias, suffix) && !alias.includes('/') && !alias.includes('\\')
    && !alias.startsWith(META_TEMP_PREFIX) && alias !== PREVIEW_META_NAME
}

/**
 * The basename the viewer will show for one indexed name and chosen suffix.
 * A safe, usable original name is kept verbatim. Anything else is sanitized:
 * separators and reserved characters become `_`, Windows device names gain an
 * underscore, trailing dots/spaces go, and length is bounded while the chosen
 * suffix is always preserved so sanitizing can never change the renderer.
 *
 * @param {unknown} name indexed attachment display name
 * @param {string} suffix eligible suffix selected for the bytes
 * @returns {string} one safe path segment ending in `.<suffix>`
 */
export function previewAlias(name, suffix) {
  const normalizedSuffix = suffixFromValue(suffix)
  if (normalizedSuffix === '' || !SUFFIX_RULES.has(normalizedSuffix)) {
    throw new TypeError('previewAlias requires an eligible suffix')
  }
  const raw = wellFormed(name)
  if (isSafeAliasCandidate(raw, normalizedSuffix)) return raw

  const tail = `.${normalizedSuffix}`
  let text = baseDisplayName(raw, '')
  text = text.replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
  text = text.replace(/[<>:"/\\|?*]/g, '_')
  text = text.replace(/\s+/g, ' ').trim()
  text = text.replace(/^[. ]+/, '').replace(/[. ]+$/, '')
  if (text === '' || text === '.' || text === '..') text = 'preview'
  if (!text.toLowerCase().endsWith(tail)) text = `${text}${tail}`
  if (isReservedStem(text.split('.')[0])) text = `_${text}`

  let chars = [...text]
  if (chars.length > PREVIEW_MAX_ALIAS_LENGTH) {
    const suffixChars = [...tail]
    const room = PREVIEW_MAX_ALIAS_LENGTH - suffixChars.length
    let stemChars = chars.slice(0, room)
    while (stemChars.length > 0 && /[ .]/.test(stemChars[stemChars.length - 1])) stemChars.pop()
    if (stemChars.length === 0) stemChars = [...'preview']
    let stem = stemChars.join('')
    if (isReservedStem(stem.split('.')[0])) {
      stem = `_${stem}`
      const stemArray = [...stem]
      if (stemArray.length > room) stem = stemArray.slice(0, room).join('').replace(/[. ]+$/, '') || 'preview'
    }
    text = `${stem}${tail}`
  }
  // The forced suffix and underscore prefix keep every output within the
  // validated shape. Fall back to the conservative generic stem if a hostile
  // string somehow escaped the rules above.
  if (!isValidAlias(text, normalizedSuffix)) text = `preview${tail}`
  return text
}

function cacheKeyFor(entry, suffix) {
  return createHash('sha256')
    .update(`dsh-file-library/preview/v1\u0000${entry.sha256}\u0000${String(entry.name ?? '')}\u0000${suffix}`)
    .digest('hex')
}

/**
 * Build the documented DSH file-resource address for a preview copy.
 * Mirrors `sessionFileAddress` from `@deepseek-ai/dsh-util-workspace-path`:
 * backslashes become `/`, every segment is component-encoded, and a drive
 * letter's colon stays literal. The route interpolates nothing itself.
 *
 * @param {string} sessionId live session id
 * @param {string} absolutePath absolute host path of the preview copy
 * @returns {string} `dsh-resource://file/session/<sessionId>/<encoded path>`
 */
export function previewAddress(sessionId, absolutePath) {
  const encodeSegment = segment => encodeURIComponent(segment).replace(/%3A/gi, ':')
  const normalized = String(absolutePath).replaceAll('\\', '/').replace(/^(?:\.\/)+/, '')
  const encodedPath = normalized.split('/').map(encodeSegment).join('/')
  return `dsh-resource://file/session/${encodeSegment(String(sessionId))}/${encodedPath}`
}

/* ------------------------------------------------------------- utilities -- */

function positiveInt(value, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return fallback
  return Math.max(1, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(number)))
}

function serializeMeta(meta) {
  return JSON.stringify({
    version: meta.version,
    key: meta.key,
    sha256: meta.sha256,
    bytes: meta.bytes,
    mediaType: meta.mediaType,
    suffix: meta.suffix,
    alias: meta.alias,
    createdAt: meta.createdAt,
    lastRequestedAt: meta.lastRequestedAt,
    expiresAt: meta.expiresAt,
  })
}

function parseMeta(text) {
  if (typeof text !== 'string') return undefined
  try {
    const value = JSON.parse(text)
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined
  } catch {
    return undefined
  }
}

function validMeta(meta, expectedKey) {
  if (meta === undefined || meta === null || typeof meta !== 'object' || Array.isArray(meta)) return false
  if (meta.version !== PREVIEW_METADATA_VERSION) return false
  if (typeof meta.key !== 'string' || !KEY_PATTERN.test(meta.key)) return false
  if (expectedKey !== undefined && meta.key !== expectedKey) return false
  if (!isSha256(meta.sha256)) return false
  if (!Number.isSafeInteger(meta.bytes) || meta.bytes < 0) return false
  if (typeof meta.mediaType !== 'string' || meta.mediaType.length === 0 || meta.mediaType.length > 200) return false
  if (typeof meta.suffix !== 'string' || !SUFFIX_RULES.has(meta.suffix)) return false
  if (typeof meta.alias !== 'string' || !isValidAlias(meta.alias, meta.suffix)) return false
  for (const field of ['createdAt', 'lastRequestedAt', 'expiresAt']) {
    if (!Number.isFinite(meta[field])) return false
  }
  return true
}

function isRegularFile(info) {
  return info !== undefined && info !== null && info.isFile() === true && info.isSymbolicLink() !== true
}

function isRealDirectory(info) {
  return info !== undefined && info !== null && info.isDirectory() === true && info.isSymbolicLink() !== true
}

function isLockedError(error) {
  return error?.code === 'EBUSY' || error?.code === 'EPERM' || error?.code === 'EACCES'
}

/* --------------------------------------------------------------- manager -- */

/**
 * Create the preview-cache manager. All paths are derived host-side; the
 * browser never supplies a target path, alias, MIME type, size, or expiry.
 *
 * @param {{
 *   home?: string,
 *   cacheDir: string,
 *   limits?: {previewTtlMs?: number, previewMaxBytes?: number, previewSweepIntervalMs?: number},
 *   lookup?: (sha256: string) => object | undefined,
 *   now?: () => number,
 *   ttlMs?: number,
 *   maxBytes?: number,
 *   sweepIntervalMs?: number,
 *   fs?: object,
 *   scheduleInterval?: (fn: () => void, ms: number) => unknown,
 *   cancelInterval?: (timer: unknown) => void,
 * }} options
 */
export function createPreviewManager(options) {
  const cacheDir = options.cacheDir
  if (typeof cacheDir !== 'string' || cacheDir === '') throw new TypeError('createPreviewManager requires cacheDir')
  const home = options.home
  const lookup = typeof options.lookup === 'function' ? options.lookup : () => undefined
  const limits = options.limits ?? {}
  const ttlMs = positiveInt(options.ttlMs ?? limits.previewTtlMs, DEFAULT_PREVIEW_TTL_MS)
  const maxBytes = positiveInt(options.maxBytes ?? limits.previewMaxBytes, DEFAULT_PREVIEW_MAX_BYTES)
  const sweepIntervalMs = positiveInt(options.sweepIntervalMs ?? limits.previewSweepIntervalMs, DEFAULT_PREVIEW_SWEEP_INTERVAL_MS)
  const clock = typeof options.now === 'function' ? options.now : () => Date.now()
  const ops = {
    chmod, lstat, mkdir, open, readdir, readFile, rename, rmdir, unlink, writeFile,
    ...(options.fs ?? {}),
  }
  const scheduleInterval = typeof options.scheduleInterval === 'function'
    ? options.scheduleInterval
    : (fn, ms) => {
      const timer = setInterval(fn, ms)
      timer.unref?.()
      return timer
    }
  const cancelInterval = typeof options.cancelInterval === 'function'
    ? options.cancelInterval
    : timer => clearInterval(timer)

  const previewsDir = join(cacheDir, 'previews')
  const inFlight = new Map()
  let chain = Promise.resolve()
  let timer
  let maintenanceRunning = false

  /** Serialize every mutation so sweep/eviction cannot race a publish. */
  function enqueue(task) {
    const run = chain.then(task, task)
    // Let the caller's continuations (and an HTTP response) run before the
    // next queued mutation can evict the entry this task just published.
    const yieldTurn = () => new Promise(resolve => setImmediate(resolve))
    chain = run.then(yieldTurn, yieldTurn)
    return run
  }

  async function lstatOrUndefined(path) {
    try {
      return await ops.lstat(path)
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return undefined
      throw error
    }
  }

  async function readMetaFile(path) {
    let text
    try {
      text = await ops.readFile(path, 'utf8')
    } catch {
      return undefined
    }
    return parseMeta(text)
  }

  /**
   * Remove one regular file without following links. Clears a read-only
   * attribute first where the filesystem supports it. Returns true when the
   * file is gone (including already missing), false when it is locked.
   */
  async function unlinkManagedFile(path) {
    let info
    try {
      info = await ops.lstat(path)
    } catch (error) {
      return error?.code === 'ENOENT' || error?.code === 'ENOTDIR'
    }
    if (info.isSymbolicLink()) {
      // Remove only the link itself; never chmod or read its target.
      try {
        await ops.unlink(path)
        return true
      } catch (error) {
        return error?.code === 'ENOENT'
      }
    }
    if (!info.isFile()) return false
    try {
      await ops.chmod(path, 0o666)
    } catch {
      // Missing, read-only already cleared, or a platform without chmod bits.
    }
    try {
      await ops.unlink(path)
      return true
    } catch (error) {
      return error?.code === 'ENOENT'
    }
  }

  /**
   * Non-recursive managed deletion. Symlinks and junctions are unlinked as
   * links, never followed; unexpected nested directories are left alone so a
   * hostile tree can never make us recurse outside the entry directory.
   */
  async function removeManagedDir(dir) {
    let entries
    try {
      entries = await ops.readdir(dir, { withFileTypes: true })
    } catch (error) {
      return { removed: error?.code === 'ENOENT' }
    }
    let clean = true
    for (const dirent of entries) {
      const child = join(dir, dirent.name)
      let info
      try {
        info = await ops.lstat(child)
      } catch (error) {
        if (error?.code === 'ENOENT') continue
        clean = false
        continue
      }
      if (info.isSymbolicLink()) {
        try {
          await ops.unlink(child)
        } catch (error) {
          if (error?.code !== 'ENOENT') clean = false
        }
      } else if (info.isFile()) {
        if (!(await unlinkManagedFile(child))) clean = false
      } else {
        // Never recurse into an unexpected directory or special file.
        clean = false
      }
    }
    if (clean) {
      try {
        await ops.rmdir(dir)
      } catch (error) {
        if (error?.code !== 'ENOENT') clean = false
      }
    }
    return { removed: clean }
  }

  /** Delete one known entry, attempting its preview first so a lock keeps the sidecar for retry. */
  async function removeEntry(entryDir, meta) {
    if (meta !== undefined && typeof meta.alias === 'string' && isValidAlias(meta.alias, meta.suffix)) {
      const gone = await unlinkManagedFile(join(entryDir, meta.alias))
      if (!gone) return { removed: false }
    }
    return removeManagedDir(entryDir)
  }

  async function directoryPayloadBytes(dir) {
    let entries
    try {
      entries = await ops.readdir(dir, { withFileTypes: true })
    } catch {
      return 0
    }
    let total = 0
    for (const dirent of entries) {
      if (dirent.name === PREVIEW_META_NAME || dirent.name.startsWith(META_TEMP_PREFIX)) continue
      const info = await lstatOrUndefined(join(dir, dirent.name))
      if (isRegularFile(info)) total += info.size
    }
    return total
  }

  /** Remove metadata temp files abandoned inside one managed entry by an interrupted renewal. */
  async function cleanupMetaTemps(dir) {
    let entries
    try {
      entries = await ops.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const dirent of entries) {
      if (dirent.name.startsWith(META_TEMP_PREFIX)) await unlinkManagedFile(join(dir, dirent.name))
    }
  }

  /**
   * Inspect managed key directories. Invalid entries carry enough information
   * for cleanup but never authorize reading or executing their payload.
   */
  async function scanEntries() {
    let dirents
    try {
      dirents = await ops.readdir(previewsDir, { withFileTypes: true })
    } catch (error) {
      if (error?.code === 'ENOENT') return []
      throw error
    }
    const found = []
    for (const dirent of dirents) {
      if (!KEY_PATTERN.test(dirent.name) || dirent.isSymbolicLink()) continue
      const entryDir = join(previewsDir, dirent.name)
      let dirInfo
      try {
        dirInfo = await ops.lstat(entryDir)
      } catch {
        continue
      }
      if (!isRealDirectory(dirInfo)) continue
      const meta = await readMetaFile(join(entryDir, PREVIEW_META_NAME))
      if (!validMeta(meta, dirent.name)) {
        found.push({ key: dirent.name, dir: entryDir, valid: false, meta: undefined, size: 0 })
        continue
      }
      const previewPath = join(entryDir, meta.alias)
      const info = await lstatOrUndefined(previewPath)
      if (!isRegularFile(info) || info.size !== meta.bytes) {
        found.push({ key: dirent.name, dir: entryDir, valid: false, meta, size: 0 })
        continue
      }
      found.push({ key: dirent.name, dir: entryDir, valid: true, meta, previewPath, size: info.size })
    }
    return found
  }

  /** Atomically replace a sidecar without opening or touching the preview file. */
  async function writeMeta(dir, meta) {
    const target = join(dir, PREVIEW_META_NAME)
    const temp = join(dir, `${META_TEMP_PREFIX}${randomUUID()}`)
    let handle
    try {
      handle = await ops.open(temp, 'wx', 0o600)
      await handle.writeFile(serializeMeta(meta), 'utf8')
      await handle.sync()
    } finally {
      await handle?.close().catch(() => undefined)
    }
    try {
      await ops.rename(temp, target)
    } catch (error) {
      if (error?.code === 'EPERM' || error?.code === 'EEXIST' || error?.code === 'ENOTEMPTY') {
        await ops.unlink(target).catch(() => undefined)
        await ops.rename(temp, target)
      } else {
        await ops.unlink(temp).catch(() => undefined)
        throw error
      }
    }
  }

  /**
   * Stream the indexed original into a temp file, hashing while copying.
   * Destination write failures are I/O errors; source read failures and
   * count/digest mismatches are normal missing-bytes outcomes.
   */
  async function copyOriginal(sourcePath, destPath, expectedBytes, expectedSha) {
    let handle
    try {
    handle = await ops.open(destPath, 'wx', 0o600)
    } catch (cause) {
      throw new PreviewError('io-error', 'The preview copy could not be written.', 500, cause)
    }
    const hash = createHash('sha256')
    let bytes = 0
    try {
      const stream = createReadStream(sourcePath, { flags: 'r', highWaterMark: 1024 * 1024, autoClose: true })
      try {
        for await (const chunk of stream) {
          hash.update(chunk)
          let offset = 0
          while (offset < chunk.length) {
            let result
            try {
              result = await handle.write(chunk, offset, chunk.length - offset, bytes + offset)
            } catch (cause) {
              throw new PreviewError('io-error', 'The preview copy could not be written.', 500, cause)
            }
            if (!result || !(result.bytesWritten > 0)) {
              throw new PreviewError('io-error', 'The preview copy could not be written.', 500)
            }
            offset += result.bytesWritten
          }
          bytes += chunk.length
        }
      } catch (cause) {
        if (cause instanceof PreviewError) throw cause
        throw new PreviewError('missing-bytes', 'The original bytes are missing or could not be read.', 404, cause)
      }
      try {
        await handle.sync()
      } catch (cause) {
        throw new PreviewError('io-error', 'The preview copy could not be written.', 500, cause)
      }
    } finally {
      await handle.close().catch(() => undefined)
    }
    const digest = hash.digest('hex')
    if (bytes !== expectedBytes || digest !== expectedSha) {
      throw new PreviewError('missing-bytes', 'The original bytes are missing or no longer match the index.', 404)
    }
    return { bytes, sha256: digest }
  }

  /**
   * Evict by oldest last Preview request until the new payload fits. A locked
   * copy stays counted; if enough space cannot be reclaimed the preview is
   * declined rather than overstating the cap. Never exempts any entry.
   */
  async function makeRoom(newBytes, targetKey) {
    if (newBytes > maxBytes) throw new PreviewError('too-large', 'The file is too large for the preview cache.', 413)
    const entries = await scanEntries()
    let total = 0
    const candidates = []
    for (const entry of entries) {
      if (entry.valid) {
        if (entry.key === targetKey) continue
        total += entry.size
        candidates.push(entry)
      } else if (entry.meta !== undefined) {
        const result = await removeEntry(entry.dir, entry.meta)
        if (!result.removed) total += await directoryPayloadBytes(entry.dir)
      } else {
        const result = await removeManagedDir(entry.dir)
        if (!result.removed) total += await directoryPayloadBytes(entry.dir)
      }
    }
    candidates.sort((a, b) => a.meta.lastRequestedAt - b.meta.lastRequestedAt
      || a.meta.createdAt - b.meta.createdAt
      || a.key.localeCompare(b.key))
    for (const candidate of candidates) {
      if (total + newBytes <= maxBytes) break
      const result = await removeEntry(candidate.dir, candidate.meta)
      if (result.removed) total -= candidate.size
      // A locked copy remains on disk and therefore in `total`.
    }
    if (total + newBytes > maxBytes) {
      throw new PreviewError('cache-unavailable', 'Preview storage is full or its files are locked; try again later.', 507)
    }
  }

  function resultFor(prepared, meta, flags = {}) {
    return {
      ok: true,
      path: prepared.previewPath,
      alias: meta.alias,
      suffix: meta.suffix,
      sha256: meta.sha256,
      bytes: meta.bytes,
      createdAt: meta.createdAt,
      lastRequestedAt: meta.lastRequestedAt,
      expiresAt: meta.expiresAt,
      reused: flags.reused === true,
      renewed: flags.renewed === true,
      rebuilt: flags.rebuilt === true,
    }
  }

  async function prepareLocked(entry, policy, key) {
    const requestedAt = Math.floor(clock())
    const alias = previewAlias(entry.name, policy.suffix)
    const entryDir = join(previewsDir, key)
    const previewPath = join(entryDir, alias)
    const metaPath = join(entryDir, PREVIEW_META_NAME)

    // A valid existing entry is reused without rewriting the payload. This
    // includes an expired entry whose files have not yet been swept.
    const dirInfo = await lstatOrUndefined(entryDir)
    if (dirInfo !== undefined && isRealDirectory(dirInfo)) {
      const meta = await readMetaFile(metaPath)
      const info = await lstatOrUndefined(previewPath)
      if (validMeta(meta, key) && meta.sha256 === entry.sha256 && meta.bytes === entry.bytes
        && meta.mediaType === policy.mediaType && meta.suffix === policy.suffix && meta.alias === alias
        && isRegularFile(info) && info.size === meta.bytes) {
        const renewed = { ...meta, lastRequestedAt: requestedAt, expiresAt: requestedAt + ttlMs }
        await writeMeta(entryDir, renewed)
        return resultFor({ previewPath }, renewed, { reused: true, renewed: true })
      }
      // Damaged, mismatched, or orphaned: remove before rebuilding.
      const cleaned = await removeManagedDir(entryDir)
      if (!cleaned.removed && (await lstatOrUndefined(entryDir)) !== undefined) {
        throw new PreviewError('cache-unavailable', 'Preview storage is busy; try again later.', 507)
      }
    }

    // Re-authorize the source immediately before copying.
    const sourcePath = entry.objectPath
    if (!isAttachmentObjectPath(home, sourcePath, entry.sha256)) {
      throw new PreviewError('missing-bytes', 'The original bytes are missing from this host.', 404)
    }
    const sourceInfo = await lstatOrUndefined(sourcePath)
    if (!isRegularFile(sourceInfo)) {
      throw new PreviewError('missing-bytes', 'The original bytes are missing from this host.', 404)
    }

    await makeRoom(entry.bytes, key)

    let tempDir
    try {
      await ops.mkdir(previewsDir, { recursive: true })
      tempDir = join(previewsDir, `${PREVIEW_TEMP_PREFIX}${randomUUID()}`)
      await ops.mkdir(tempDir, { recursive: false })
      const tempPreview = join(tempDir, alias)
      const copied = await copyOriginal(sourcePath, tempPreview, entry.bytes, entry.sha256)
      // Read-only convention where supported. mtime stays the copy's mtime;
      // later renewals write only the sidecar.
      try {
        await ops.chmod(tempPreview, 0o444)
      } catch {
        // Platform without a read-only attribute.
      }
      const meta = {
        version: PREVIEW_METADATA_VERSION,
        key,
        sha256: entry.sha256,
        bytes: copied.bytes,
        mediaType: policy.mediaType,
        suffix: policy.suffix,
        alias,
        createdAt: requestedAt,
        lastRequestedAt: requestedAt,
        expiresAt: requestedAt + ttlMs,
      }
      let metaHandle
      try {
        metaHandle = await ops.open(join(tempDir, PREVIEW_META_NAME), 'wx', 0o600)
        await metaHandle.writeFile(serializeMeta(meta), 'utf8')
        await metaHandle.sync()
      } catch (cause) {
        throw new PreviewError('io-error', 'The preview metadata could not be written.', 500, cause)
      } finally {
        await metaHandle?.close().catch(() => undefined)
      }
      try {
        await ops.rename(tempDir, entryDir)
      } catch (cause) {
        throw new PreviewError('io-error', 'The preview copy could not be published.', 500, cause)
      }
      return resultFor({ previewPath }, meta, { rebuilt: false })
    } catch (error) {
      if (tempDir !== undefined) await removeManagedDir(tempDir).catch(() => undefined)
      if (error instanceof PreviewError) throw error
      throw new PreviewError('io-error', 'The preview copy could not be written.', 500, error)
    }
  }

  /**
   * Prepare (or renew) the one preview copy for an indexed digest.
   * Repeated concurrent calls for the same derived key share one operation.
   *
   * @param {string} sha256 indexed attachment digest
   */
  function prepare(sha256) {
    if (!isSha256(sha256)) return Promise.reject(new PreviewError('invalid-request', 'sha256 is not a SHA-256 digest.', 400))
    const raw = lookup(sha256)
    if (raw === undefined || raw === null) {
      return Promise.reject(new PreviewError('not-indexed', 'This attachment is not in the library index.', 404))
    }
    if (raw.available !== true) {
      return Promise.reject(new PreviewError('missing-bytes', 'The original bytes are missing from this host.', 404))
    }
    const policy = previewPolicy(raw, { maxBytes })
    if (!policy.supported) {
      if (policy.reason === 'missing') return Promise.reject(new PreviewError('missing-bytes', 'The original bytes are missing from this host.', 404))
      if (policy.reason === 'unsupported-format') return Promise.reject(new PreviewError('unsupported-format', 'This format is not supported by the built-in preview.', 415))
      return Promise.reject(new PreviewError('too-large', 'The file is too large for the built-in preview or preview cache.', 413))
    }
    // Snapshot only the fields this operation needs. The client never supplies any of them.
    const entry = {
      sha256: raw.sha256,
      name: typeof raw.name === 'string' ? raw.name : '',
      ext: raw.ext,
      mediaType: raw.mediaType,
      bytes: policy.bytes,
      objectPath: raw.objectPath,
      available: raw.available,
    }
    const key = cacheKeyFor(entry, policy.suffix)
    const existing = inFlight.get(key)
    if (existing !== undefined) return existing
    const task = enqueue(async () => {
      try {
        return await prepareLocked(entry, policy, key)
      } catch (error) {
        if (error instanceof PreviewError) throw error
        throw new PreviewError('io-error', 'The preview copy could not be written.', 500, error)
      }
    })
    inFlight.set(key, task)
    const clear = () => { if (inFlight.get(key) === task) inFlight.delete(key) }
    void task.then(clear, clear)
    return task
  }

  async function sweepLocked(at) {
    const summary = {
      at, removed: 0, kept: 0, failed: 0, skipped: 0, expired: 0, orphaned: 0, malformed: 0, temporary: 0,
    }
    let dirents
    try {
      dirents = await ops.readdir(previewsDir, { withFileTypes: true })
    } catch (error) {
      if (error?.code === 'ENOENT') return summary
      throw error
    }
    for (const dirent of dirents) {
      if (dirent.isSymbolicLink()) { summary.skipped += 1; continue }
      const path = join(previewsDir, dirent.name)
      let info
      try {
        info = await ops.lstat(path)
      } catch (error) {
        if (error?.code === 'ENOENT') continue
        summary.failed += 1
        continue
      }
      if (info.isSymbolicLink()) { summary.skipped += 1; continue }
      if (info.isFile()) {
        if (dirent.name.startsWith(PREVIEW_TEMP_PREFIX)) {
          if (await unlinkManagedFile(path)) { summary.removed += 1; summary.temporary += 1 } else summary.failed += 1
        } else summary.skipped += 1
        continue
      }
      if (!info.isDirectory()) { summary.skipped += 1; continue }
      if (dirent.name.startsWith(PREVIEW_TEMP_PREFIX)) {
        const result = await removeManagedDir(path)
        if (result.removed) { summary.removed += 1; summary.temporary += 1 } else { summary.failed += 1; summary.skipped += 1 }
        continue
      }
      if (!KEY_PATTERN.test(dirent.name)) { summary.skipped += 1; continue }
      await cleanupMetaTemps(path)
      const meta = await readMetaFile(join(path, PREVIEW_META_NAME))
      if (!validMeta(meta, dirent.name)) {
        const result = await removeManagedDir(path)
        if (result.removed) { summary.removed += 1; summary.orphaned += 1 } else { summary.failed += 1; summary.skipped += 1 }
        continue
      }
      const previewInfo = await lstatOrUndefined(join(path, meta.alias))
      if (!isRegularFile(previewInfo) || previewInfo.size !== meta.bytes) {
        const result = await removeEntry(path, meta)
        if (result.removed) { summary.removed += 1; summary.malformed += 1 } else { summary.failed += 1; summary.skipped += 1 }
        continue
      }
      if (meta.expiresAt <= at) {
        const result = await removeEntry(path, meta)
        if (result.removed) { summary.removed += 1; summary.expired += 1 } else summary.failed += 1
        continue
      }
      summary.kept += 1
    }
    return summary
  }

  /**
   * Delete expired entries, abandoned temporaries, orphans and malformed
   * entries. Only this cache's own directory is touched; symlinks/junctions
   * found inside are never followed, and locked files stay for a later sweep.
   */
  function sweep() {
    return enqueue(async () => {
      try {
        return await sweepLocked(Math.floor(clock()))
      } catch (error) {
        if (error instanceof PreviewError) throw error
        throw new PreviewError('io-error', 'The preview cache could not be cleaned.', 500, error)
      }
    })
  }

  /**
   * Start one immediate background sweep followed by hourly sweeps. The
   * returned disposer stops the timer; it is idempotent.
   */
  function startMaintenance() {
    if (maintenanceRunning) return stopMaintenance
    maintenanceRunning = true
    void sweep().catch(() => undefined)
    timer = scheduleInterval(() => { void sweep().catch(() => undefined) }, sweepIntervalMs)
    return stopMaintenance
  }

  function stopMaintenance() {
    if (!maintenanceRunning && timer === undefined) return
    maintenanceRunning = false
    if (timer !== undefined) {
      const held = timer
      timer = undefined
      try { cancelInterval(held) } catch { /* timer already gone */ }
    }
  }

  return {
    cacheDir,
    previewsDir,
    limits: Object.freeze({ ttlMs, maxBytes, sweepIntervalMs }),
    /** Preview disposition for one index row: supported plus a reason when not. */
    disposition(entry) {
      const policy = previewPolicy(entry, { maxBytes })
      return policy.supported ? { supported: true } : { supported: false, reason: policy.reason }
    },
    prepare,
    sweep,
    startMaintenance,
    stopMaintenance,
    isMaintenanceRunning: () => maintenanceRunning,
  }
}
