/**
 * Durable shelf for pinned library files.
 *
 * Pins are user intent, not derived index metadata: they live in their own
 * plugin-owned JSON file so deleting or rebuilding the index cache never
 * loses them. A pin is keyed by the attachment SHA-256, the library's stable
 * identity for a file. The store never touches attachment bytes.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWrite, isSha256 } from './util.js'

export const PINS_VERSION = 1
export const PINS_FILE = 'pins.v1.json'

export class PinStoreError extends Error {
  constructor(message, code = 'PINS_UNAVAILABLE') {
    super(message)
    this.name = 'PinStoreError'
    this.code = code
  }
}

function isoNow(now) {
  const value = typeof now === 'function' ? now() : now
  const date = value instanceof Date ? value : new Date(value ?? Date.now())
  if (!Number.isFinite(date.getTime())) throw new PinStoreError('pin clock returned an invalid time')
  return date.toISOString()
}

function normalizeTimestamp(value) {
  if (typeof value !== 'string' || value.trim() === '') return undefined
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined
}

/** Parse the on-disk shape; corrupt or unsupported data fails closed. */
function parsePinFile(raw) {
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new PinStoreError('saved pins are not valid JSON', 'PINS_CORRUPT')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== PINS_VERSION || !Array.isArray(parsed.pins)) {
    throw new PinStoreError('saved pins have an unexpected shape or version', 'PINS_CORRUPT')
  }
  const records = new Map()
  for (const pin of parsed.pins) {
    if (pin === null || typeof pin !== 'object' || !isSha256(pin.sha)) {
      throw new PinStoreError('saved pins contain an invalid file digest', 'PINS_CORRUPT')
    }
    const pinnedAt = normalizeTimestamp(pin.pinnedAt)
    if (pinnedAt === undefined) throw new PinStoreError('saved pins contain an invalid timestamp', 'PINS_CORRUPT')
    if (records.has(pin.sha)) throw new PinStoreError('saved pins contain a duplicate file digest', 'PINS_CORRUPT')
    records.set(pin.sha, pinnedAt)
  }
  return records
}

function serializePins(records, updatedAt) {
  const pins = [...records.entries()]
    .map(([sha, pinnedAt]) => ({ sha, pinnedAt }))
    .sort((left, right) => left.pinnedAt.localeCompare(right.pinnedAt) || left.sha.localeCompare(right.sha))
  return `${JSON.stringify({ version: PINS_VERSION, updatedAt, pins }, null, 2)}\n`
}

/**
 * Create the pin store for one DSH home.
 *
 * @param {{home?: string, stateDir?: string, filePath?: string, now?: () => Date|number|string}} [options]
 */
export function createPinStore(options = {}) {
  const stateDir = options.stateDir ?? (typeof options.home === 'string' && options.home !== '' ? join(options.home, 'dsh-file-library') : undefined)
  const filePath = options.filePath ?? (stateDir === undefined ? undefined : join(stateDir, PINS_FILE))
  if (typeof filePath !== 'string' || filePath === '') throw new PinStoreError('pin storage directory is unknown')
  const now = options.now ?? (() => new Date())
  let records = new Map()
  let loaded = false
  let loadPromise
  let tail = Promise.resolve()

  const load = () => {
    if (loaded) return Promise.resolve()
    if (loadPromise === undefined) {
      loadPromise = (async () => {
        let raw
        try {
          raw = await readFile(filePath, 'utf8')
        } catch (error) {
          if (error?.code === 'ENOENT') {
            records = new Map()
            loaded = true
            return
          }
          throw new PinStoreError('saved pins could not be read', 'PINS_UNREADABLE')
        }
        records = parsePinFile(raw)
        loaded = true
      })().catch(error => {
        loadPromise = undefined
        throw error
      })
    }
    return loadPromise
  }

  const serialized = work => {
    const run = tail.then(work, work)
    tail = run.then(() => undefined, () => undefined)
    return run
  }

  /** Last committed timestamp for a digest, or undefined when unpinned. */
  const get = sha => (loaded ? records.get(sha) : undefined)

  const setPinned = (sha, pinned) => {
    if (!isSha256(sha)) return Promise.reject(new TypeError('sha is not a SHA-256 digest'))
    if (typeof pinned !== 'boolean') return Promise.reject(new TypeError('pinned must be a boolean'))
    return serialized(async () => {
      await load()
      const existing = records.get(sha)
      if (pinned && existing !== undefined) return { sha, pinned: true, pinnedAt: existing }
      if (!pinned && existing === undefined) return { sha, pinned: false, pinnedAt: null }
      const next = new Map(records)
      let pinnedAt = null
      if (pinned) {
        pinnedAt = isoNow(now)
        next.set(sha, pinnedAt)
      } else {
        next.delete(sha)
      }
      // Publish only after the atomic write succeeds; a failed write changes nothing in memory.
      await atomicWrite(filePath, serializePins(next, isoNow(now)))
      records = next
      return { sha, pinned, pinnedAt }
    })
  }

  return { filePath, load, get, setPinned }
}

/** Shape the pin fields added to a library row. */
export function pinFields(pins, sha) {
  const pinnedAt = pins === null || pins === undefined ? undefined : pins.get(sha)
  return pinnedAt === undefined ? { pinned: false, pinnedAt: null } : { pinned: true, pinnedAt }
}

/**
 * Pinned rows first, newest pin first; unpinned rows keep their existing
 * recency order. Array.prototype.sort is stable, so ties preserve input order.
 */
export function sortPinnedFirst(entries) {
  return [...entries].sort((left, right) => {
    const leftPinned = left?.pinned === true
    const rightPinned = right?.pinned === true
    if (leftPinned !== rightPinned) return leftPinned ? -1 : 1
    if (leftPinned && rightPinned) {
      const delta = Date.parse(right.pinnedAt) - Date.parse(left.pinnedAt)
      if (Number.isFinite(delta) && delta !== 0) return delta
    }
    return 0
  })
}
