import assert from 'node:assert/strict'
import { chmod, lstat, mkdir, readFile, readdir, rename, rm, rmdir, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import test from 'node:test'
import { makeHome, writeObject } from './helpers.mjs'
import {
  DEFAULT_PREVIEW_MAX_BYTES, DEFAULT_PREVIEW_SWEEP_INTERVAL_MS, DEFAULT_PREVIEW_TTL_MS,
  PREVIEW_COMPLETE_VIEWER_MAX_BYTES, PREVIEW_MAX_ALIAS_LENGTH, PREVIEW_METADATA_VERSION,
  PREVIEW_META_NAME, PREVIEW_SPREADSHEET_VIEWER_MAX_BYTES, PreviewError,
  createPreviewManager, previewAddress, previewAlias, previewPolicy,
} from '../lib/previews.js'
import { sha256Bytes } from '../lib/util.js'

const NOW = 1_800_000_000_000
const MiB = 1024 * 1024

async function removeHome(home) {
  await rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }).catch(() => undefined)
}

async function tree(root) {
  const out = []
  const walk = async (dir, rel = '') => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (error) {
      if (error?.code === 'ENOENT') return
      throw error
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (entry.isDirectory()) {
        out.push(`${childRel}/`)
        await walk(join(dir, entry.name), childRel)
      } else out.push(childRel)
    }
  }
  await walk(root)
  return out
}

async function makeCache(options = {}) {
  const home = await makeHome('dfl-preview-test-')
  const cacheDir = join(home, 'cache', 'dsh-file-library')
  const workspace = join(home, 'workspace')
  await mkdir(workspace, { recursive: true })
  const entries = new Map()
  let now = options.now ?? NOW
  const manager = createPreviewManager({
    home,
    cacheDir,
    lookup: sha => entries.get(sha),
    now: options.nowFn ?? (() => now),
    limits: {
      previewTtlMs: options.ttlMs ?? 60_000,
      previewMaxBytes: options.maxBytes ?? 1024 * 1024,
      previewSweepIntervalMs: options.sweepIntervalMs ?? DEFAULT_PREVIEW_SWEEP_INTERVAL_MS,
    },
    ...(options.fs === undefined ? {} : { fs: options.fs }),
  })
  const add = async (data, name, mediaType = 'application/octet-stream', overrides = {}) => {
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data)
    const object = await writeObject(home, buffer)
    const entry = {
      sha256: object.sha,
      name,
      mediaType,
      ext: extname(name).slice(1).toLowerCase(),
      bytes: buffer.length,
      objectPath: object.path,
      store: 'image',
      available: true,
      kind: 'other',
      ...overrides,
    }
    entries.set(object.sha, entry)
    return entry
  }
  return {
    home, cacheDir, workspace, entries, manager,
    previewsDir: manager.previewsDir,
    add,
    setNow: value => { now = value },
    advance: delta => { now += delta },
  }
}

async function rejectsCode(promise, code) {
  await assert.rejects(promise, error => {
    assert.ok(error instanceof PreviewError, `expected PreviewError, got ${error}`)
    assert.equal(error.code, code)
    return true
  })
}

test('eligibility follows the normalized suffix and media type, not broad display chips', () => {
  const supported = [
    ['report.pdf', 'application/pdf', 'pdf'],
    ['photo.png', 'image/png', 'image'], ['photo.jpg', 'image/jpeg', 'image'], ['photo.jpeg', 'image/jpeg', 'image'],
    ['anim.gif', 'image/gif', 'image'], ['pic.webp', 'image/webp', 'image'], ['bitmap.bmp', 'image/bmp', 'image'],
    ['favicon.ico', 'image/x-icon', 'image'],
    ['README.md', 'text/markdown', 'markdown'], ['NOTES.MARKDOWN', 'text/plain', 'markdown'],
    ['notes.txt', 'text/plain', 'text'], ['app.js', 'application/octet-stream', 'text'],
    ['app.ts', 'text/javascript', 'text'], ['data.json', 'application/json', 'text'], ['feed.xml', 'application/xml', 'text'],
    ['server.log', 'application/octet-stream', 'text'], ['config.yaml', 'application/yaml', 'text'],
    ['table.csv', 'text/csv', 'spreadsheet'], ['table.tsv', 'text/tab-separated-values', 'spreadsheet'],
    ['old.xls', 'application/vnd.ms-excel', 'spreadsheet'], ['book.xlsx', 'application/octet-stream', 'spreadsheet'],
    ['memo.doc', 'application/msword', 'office'], ['memo.docx', 'application/octet-stream', 'office'],
    ['deck.ppt', 'application/octet-stream', 'office'], ['deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'office'],
  ]
  for (const [name, mediaType, category] of supported) {
    const policy = previewPolicy({ name, mediaType, bytes: 10, available: true }, { maxBytes: DEFAULT_PREVIEW_MAX_BYTES })
    assert.equal(policy.supported, true, `${name} (${mediaType}) should be previewable`)
    assert.equal(policy.category, category, name)
    assert.equal(policy.suffix, extname(name).slice(1).toLowerCase())
  }

  const excluded = [
    ['text.odt', 'application/vnd.oasis.opendocument.text'], ['sheet.ods', 'application/vnd.oasis.opendocument.spreadsheet'],
    ['old.rtf', 'application/rtf'], ['modern.avif', 'image/avif'], ['scan.tiff', 'image/tiff'], ['scan.tif', 'image/tiff'],
    ['phone.heic', 'image/heic'], ['page.html', 'text/html'], ['page.htm', 'text/html'], ['vector.svg', 'image/svg+xml'],
    ['archive.zip', 'application/zip'], ['audio.mp3', 'audio/mpeg'], ['movie.mp4', 'video/mp4'], ['tool.exe', 'application/octet-stream'],
    ['blob.bin', 'application/octet-stream'], ['script.sh.html', 'text/html'],
    // Contradictory declared types inside otherwise-eligible suffixes.
    ['mislabelled.png', 'image/avif'], ['mislabelled.docx', 'text/html'], ['mislabelled.pdf', 'text/plain'],
    ['mislabelled.md', 'text/html'], ['mislabelled.txt', 'application/rtf'], ['mislabelled.csv', 'application/pdf'],
  ]
  for (const [name, mediaType] of excluded) {
    assert.deepEqual(
      previewPolicy({ name, mediaType, bytes: 10, available: true }, { maxBytes: DEFAULT_PREVIEW_MAX_BYTES }),
      { supported: false, reason: 'unsupported-format' },
      `${name} (${mediaType}) must not be previewed`,
    )
  }
  // A suffix the library refuses inline stays refused even if the log claims plain text.
  assert.deepEqual(previewPolicy({ name: 'page.html', mediaType: 'text/plain', bytes: 10, available: true }), { supported: false, reason: 'unsupported-format' })
  assert.deepEqual(previewPolicy({ name: 'x.pdf', mediaType: 'application/pdf', bytes: 10, available: true, state: 'missing' }), { supported: false, reason: 'missing' })
  assert.deepEqual(previewPolicy({ name: 'x.pdf', mediaType: 'application/pdf', bytes: 10, available: false }), { supported: false, reason: 'missing' })
})

test('viewer and cache size boundaries are separate and conservative', () => {
  const cache = { maxBytes: DEFAULT_PREVIEW_MAX_BYTES }
  const at = (name, mediaType, bytes, limits = cache) => previewPolicy({ name, mediaType, bytes, available: true }, limits)

  assert.equal(at('a.pdf', 'application/pdf', PREVIEW_COMPLETE_VIEWER_MAX_BYTES).supported, true)
  assert.deepEqual(at('a.pdf', 'application/pdf', PREVIEW_COMPLETE_VIEWER_MAX_BYTES + 1), { supported: false, reason: 'exceeds-viewer-limit' })
  assert.equal(at('a.png', 'image/png', PREVIEW_COMPLETE_VIEWER_MAX_BYTES).supported, true)
  assert.deepEqual(at('a.png', 'image/png', PREVIEW_COMPLETE_VIEWER_MAX_BYTES + 1), { supported: false, reason: 'exceeds-viewer-limit' })
  assert.deepEqual(at('a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', PREVIEW_COMPLETE_VIEWER_MAX_BYTES + 1), { supported: false, reason: 'exceeds-viewer-limit' })
  // A large cache cap never enlarges a complete-file viewer's own limit.
  assert.deepEqual(at('a.pdf', 'application/pdf', 40 * MiB, { maxBytes: 512 * MiB }), { supported: false, reason: 'exceeds-viewer-limit' })

  for (const [name, type] of [['a.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], ['a.xls', 'application/vnd.ms-excel'], ['a.csv', 'text/csv'], ['a.tsv', 'text/tab-separated-values']]) {
    assert.equal(at(name, type, PREVIEW_SPREADSHEET_VIEWER_MAX_BYTES).supported, true, name)
    assert.deepEqual(at(name, type, PREVIEW_SPREADSHEET_VIEWER_MAX_BYTES + 1), { supported: false, reason: 'exceeds-viewer-limit' }, name)
  }
  // Text is paged, so it may use the cache limit instead of the 32 MiB viewer cap.
  assert.equal(at('notes.txt', 'text/plain', 40 * MiB).supported, true)
  assert.equal(at('notes.txt', 'text/plain', DEFAULT_PREVIEW_MAX_BYTES).supported, true)
  assert.deepEqual(at('notes.txt', 'text/plain', DEFAULT_PREVIEW_MAX_BYTES + 1), { supported: false, reason: 'exceeds-cache-limit' })
  assert.equal(at('readme.md', 'text/markdown', 200 * MiB).supported, true)

  // Operators may lower the cache cap below viewer limits.
  assert.equal(at('a.pdf', 'application/pdf', 1024, { maxBytes: 1024 }).supported, true)
  assert.deepEqual(at('a.pdf', 'application/pdf', 1025, { maxBytes: 1024 }), { supported: false, reason: 'exceeds-cache-limit' })
  assert.deepEqual(at('a.txt', 'text/plain', 1025, { maxBytes: 1024 }), { supported: false, reason: 'exceeds-cache-limit' })

  const manager = createPreviewManager({ home: '/tmp', cacheDir: '/tmp/unused-cache', lookup: () => undefined })
  assert.deepEqual(manager.disposition({ name: 'a.pdf', mediaType: 'application/pdf', bytes: 5, available: true }), { supported: true })
  assert.deepEqual(manager.disposition({ name: 'a.avif', mediaType: 'image/avif', bytes: 5, available: true }), { supported: false, reason: 'unsupported-format' })
  assert.deepEqual(manager.limits, { ttlMs: DEFAULT_PREVIEW_TTL_MS, maxBytes: DEFAULT_PREVIEW_MAX_BYTES, sweepIntervalMs: DEFAULT_PREVIEW_SWEEP_INTERVAL_MS })
})

test('aliases preserve safe names, sanitize hostile ones, and always keep the chosen suffix', () => {
  assert.equal(previewAlias('Q3 review.pdf', 'pdf'), 'Q3 review.pdf')
  assert.equal(previewAlias('报告 100% #1.PDF', 'pdf'), '报告 100% #1.PDF')

  const reserved = { 'CON.pdf': '_CON.pdf', 'con.txt': '_con.txt', 'aux.csv': '_aux.csv', 'NUL.md': '_NUL.md', 'COM1.log': '_COM1.log', 'lpt9.json': '_lpt9.json' }
  for (const [input, expected] of Object.entries(reserved)) {
    assert.equal(previewAlias(input, extname(input).slice(1).toLowerCase()), expected)
  }

  assert.equal(previewAlias('Q3: report?.pdf', 'pdf'), 'Q3_ report_.pdf')
  assert.equal(previewAlias('.meta.json', 'json'), 'meta.json')
  assert.equal(previewAlias('..\\..\\evil.pdf', 'pdf'), 'evil.pdf')
  assert.equal(previewAlias('../../etc/passwd', 'txt'), 'passwd.txt')
  assert.equal(previewAlias('bad<name>.docx', 'docx'), 'bad_name_.docx')
  assert.equal(previewAlias('report.pdf... ', 'pdf'), 'report.pdf')
  assert.equal(previewAlias('CON.', 'txt'), '_CON.txt')
  assert.equal(previewAlias('', 'pdf'), 'preview.pdf')
  assert.equal(previewAlias('\u0000\u0001', 'png'), 'preview.png')
  assert.equal(previewAlias('bad\ud800name.txt', 'txt').includes('\ud800'), false)
  assert.ok(previewAlias('bad\ud800name.txt', 'txt').endsWith('.txt'))

  const long = previewAlias(`${'a'.repeat(400)}.pdf`, 'pdf')
  assert.ok([...long].length <= PREVIEW_MAX_ALIAS_LENGTH)
  assert.ok(long.endsWith('.pdf'))
  assert.equal(long.startsWith('a'), true)

  for (const [name, suffix] of [['a:b*c?.xlsx', 'xlsx'], ['CON', 'pptx'], ['....', 'txt'], ['x'.repeat(300), 'webp']]) {
    const alias = previewAlias(name, suffix)
    assert.ok(alias.endsWith(`.${suffix}`), alias)
    assert.ok([...alias].length <= PREVIEW_MAX_ALIAS_LENGTH)
    assert.doesNotMatch(alias, /[\\/:*?"<>|\u0000-\u001f]/)
    assert.notEqual(alias[0], '.')
  }
})

test('preview addresses component-encode Windows and POSIX paths per the DSH file-address grammar', () => {
  const address = previewAddress('session-1', 'C:\\Users\\me\\cache\\dsh-file-library\\previews\\abc\\Q3 100% #1? 报告.pdf')
  assert.equal(
    address,
    'dsh-resource://file/session/session-1/C:/Users/me/cache/dsh-file-library/previews/abc/Q3%20100%25%20%231%3F%20%E6%8A%A5%E5%91%8A.pdf',
  )
  assert.equal(address.includes('\\'), false)
  assert.equal(address.slice(address.indexOf('/session-1/') + '/session-1/'.length).includes('#'), false)
  assert.equal(previewAddress('a.b_c', '/home/user/My Docs/a#b?c%20.txt'), 'dsh-resource://file/session/a.b_c//home/user/My%20Docs/a%23b%3Fc%2520.txt')
  assert.equal(previewAddress('s', 'D:\\cache\\CON_.pdf'), 'dsh-resource://file/session/s/D:/cache/CON_.pdf')
})

test('first preparation copies exact bytes to a separate regular file with private metadata and no workspace writes', async () => {
  const ctx = await makeCache({ ttlMs: 60_000, maxBytes: 100_000 })
  try {
    const data = Buffer.from(`%PDF-1.7 first preview copy ${'x'.repeat(64)}`)
    const entry = await ctx.add(data, 'Q3 review.pdf', 'application/pdf')
    const before = await stat(entry.objectPath)
    const original = await readFile(entry.objectPath)

    const result = await ctx.manager.prepare(entry.sha256)
    assert.equal(result.ok, true)
    assert.equal(result.alias, 'Q3 review.pdf')
    assert.equal(result.suffix, 'pdf')
    assert.equal(result.sha256, entry.sha256)
    assert.equal(result.bytes, data.length)
    assert.equal(result.reused, false)
    assert.equal(result.createdAt, NOW)
    assert.equal(result.lastRequestedAt, NOW)
    assert.equal(result.expiresAt, NOW + 60_000)

    const entryDir = join(ctx.previewsDir, result.path.slice(ctx.previewsDir.length + 1).split(/[\\/]/)[0])
    assert.equal(result.path, join(entryDir, 'Q3 review.pdf'))
    const info = await lstat(result.path)
    assert.equal(info.isFile(), true)
    assert.equal(info.isSymbolicLink(), false)
    assert.equal(info.size, data.length)
    assert.equal(info.nlink, 1, 'the preview is a real separate file, not a hard link')
    assert.notEqual(result.path.toLowerCase(), entry.objectPath.toLowerCase())
    assert.deepEqual(await readFile(result.path), data)
    assert.equal(sha256Bytes(await readFile(result.path)), entry.sha256)

    // Original object and the workspace are untouched.
    const after = await stat(entry.objectPath)
    assert.equal(after.mtimeMs, before.mtimeMs)
    assert.equal(after.size, before.size)
    assert.equal(after.ino, before.ino)
    assert.deepEqual(await readFile(entry.objectPath), original)
    assert.deepEqual(await readdir(ctx.workspace), [])

    const meta = JSON.parse(await readFile(join(entryDir, PREVIEW_META_NAME), 'utf8'))
    assert.deepEqual(meta, {
      version: PREVIEW_METADATA_VERSION,
      key: entryDir.slice(ctx.previewsDir.length + 1),
      sha256: entry.sha256,
      bytes: data.length,
      mediaType: 'application/pdf',
      suffix: 'pdf',
      alias: 'Q3 review.pdf',
      createdAt: NOW,
      lastRequestedAt: NOW,
      expiresAt: NOW + 60_000,
    })
    assert.deepEqual(Object.keys(meta).sort(), ['alias', 'bytes', 'createdAt', 'expiresAt', 'key', 'lastRequestedAt', 'mediaType', 'sha256', 'suffix', 'version'])
    assert.equal(JSON.stringify(meta).includes('session'), false)
    assert.equal(JSON.stringify(meta).includes(ctx.home), false)

    // Read-only convention where the platform exposes it.
    if (process.platform !== 'win32') assert.equal(info.mode & 0o222, 0)
    else assert.equal(info.mode & 0o200, 0, 'Windows read-only attribute')

    assert.deepEqual(await tree(ctx.previewsDir), [
      `${entryDir.slice(ctx.previewsDir.length + 1)}/`,
      `${entryDir.slice(ctx.previewsDir.length + 1)}/${PREVIEW_META_NAME}`,
      `${entryDir.slice(ctx.previewsDir.length + 1)}/Q3 review.pdf`,
    ])
  } finally {
    await removeHome(ctx.home)
  }
})

test('a hit renews last-request and expiry without rewriting the preview or changing its mtime, including expired-but-unswept entries', async () => {
  const ctx = await makeCache({ ttlMs: 5_000, maxBytes: 100_000 })
  try {
    const entry = await ctx.add(Buffer.from('notes for renewal '.repeat(20)), 'notes.txt', 'text/plain')
    const first = await ctx.manager.prepare(entry.sha256)
    const dir = join(ctx.previewsDir, first.path.slice(ctx.previewsDir.length + 1).split(/[\\/]/)[0])
    const born = await stat(first.path)
    const metaBorn = JSON.parse(await readFile(join(dir, PREVIEW_META_NAME), 'utf8'))

    ctx.advance(1_234)
    const second = await ctx.manager.prepare(entry.sha256)
    assert.equal(second.path, first.path)
    assert.equal(second.reused, true)
    assert.equal(second.renewed, true)
    assert.equal(second.createdAt, NOW)
    assert.equal(second.lastRequestedAt, NOW + 1_234)
    assert.equal(second.expiresAt, NOW + 1_234 + 5_000)
    const again = await stat(second.path)
    assert.equal(again.mtimeMs, born.mtimeMs, 'metadata renewal must not touch the preview mtime')
    assert.equal(again.ino, born.ino)
    const metaSecond = JSON.parse(await readFile(join(dir, PREVIEW_META_NAME), 'utf8'))
    assert.equal(metaSecond.createdAt, metaBorn.createdAt)
    assert.equal(metaSecond.lastRequestedAt, NOW + 1_234)
    assert.equal(metaSecond.expiresAt, NOW + 6_234)

    // Expired but not yet swept: the same request path wins the race and renews it.
    ctx.setNow(NOW + 6_234 + 10_000)
    const expiredHit = await ctx.manager.prepare(entry.sha256)
    assert.equal(expiredHit.path, first.path)
    assert.equal(expiredHit.reused, true)
    assert.equal(expiredHit.lastRequestedAt, NOW + 16_234)
    assert.equal(expiredHit.expiresAt, NOW + 21_234)
    const afterExpiredHit = await stat(expiredHit.path)
    assert.equal(afterExpiredHit.mtimeMs, born.mtimeMs)
    assert.deepEqual(await readFile(expiredHit.path), Buffer.from('notes for renewal '.repeat(20)))

    const sweep = await ctx.manager.sweep()
    assert.equal(sweep.kept, 1)
    assert.equal(sweep.expired, 0)
    assert.equal((await stat(expiredHit.path)).isFile(), true)
  } finally {
    await removeHome(ctx.home)
  }
})

test('a missing, damaged, or metadata-mismatched cache entry is rebuilt on the next request', async () => {
  const ctx = await makeCache({ ttlMs: 60_000, maxBytes: 100_000 })
  try {
    const data = Buffer.from('spreadsheet,copy,bytes\n' + '1,2,3\n'.repeat(30))
    const entry = await ctx.add(data, 'sheet.csv', 'text/csv')
    const first = await ctx.manager.prepare(entry.sha256)
    const dir = join(ctx.previewsDir, first.path.slice(ctx.previewsDir.length + 1).split(/[\\/]/)[0])
    const metaPath = join(dir, PREVIEW_META_NAME)

    // Truncated cached payload.
    await chmod(first.path, 0o666)
    await writeFile(first.path, 'damaged')
    ctx.advance(100)
    const rebuiltTruncated = await ctx.manager.prepare(entry.sha256)
    assert.equal(rebuiltTruncated.path, first.path)
    assert.equal(rebuiltTruncated.reused, false)
    assert.equal(rebuiltTruncated.createdAt, NOW + 100)
    assert.deepEqual(await readFile(first.path), data)
    assert.equal((await lstat(first.path)).size, data.length)

    // Missing preview file with its sidecar left behind.
    await chmod(first.path, 0o666)
    await unlink(first.path)
    ctx.advance(100)
    const rebuiltMissing = await ctx.manager.prepare(entry.sha256)
    assert.equal(rebuiltMissing.path, first.path)
    assert.deepEqual(await readFile(first.path), data)

    // Malformed sidecar.
    await writeFile(metaPath, '{not json')
    ctx.advance(100)
    const rebuiltMeta = await ctx.manager.prepare(entry.sha256)
    assert.equal(rebuiltMeta.path, first.path)
    assert.equal(JSON.parse(await readFile(metaPath, 'utf8')).lastRequestedAt, NOW + 300)
    assert.deepEqual(await readFile(first.path), data)

    // A symlink planted at the cached preview path is not a valid hit.
    const outside = join(ctx.home, 'outside-target.txt')
    await writeFile(outside, 'do not follow')
    await unlink(first.path)
    try {
      await symlink(outside, first.path, 'file')
    } catch (error) {
      if (error?.code !== 'EPERM') throw error
      // Windows without developer mode cannot create unprivileged file symlinks;
      // the junction and containment cases below still exercise the guard.
      ctx.advance(100)
    }
    ctx.advance(100)
    const rebuiltLink = await ctx.manager.prepare(entry.sha256)
    assert.equal((await lstat(rebuiltLink.path)).isSymbolicLink(), false)
    assert.deepEqual(await readFile(rebuiltLink.path), data)
    assert.equal(await readFile(outside, 'utf8'), 'do not follow')
  } finally {
    await removeHome(ctx.home)
  }
})

test('sweep removes expired entries, leaves fresh ones, cleans orphans/malformed/temporaries, and never follows links', async () => {
  const ctx = await makeCache({ ttlMs: 1_000, maxBytes: 100_000 })
  try {
    const a = await ctx.add(Buffer.from('A'.repeat(120)), 'a.pdf', 'application/pdf')
    const first = await ctx.manager.prepare(a.sha256)
    ctx.advance(400)
    const b = await ctx.add(Buffer.from('B'.repeat(120)), 'b.pdf', 'application/pdf')
    const second = await ctx.manager.prepare(b.sha256)

    // Orphan: a real payload file with no sidecar.
    const orphanKey = 'f'.repeat(64)
    await mkdir(join(ctx.previewsDir, orphanKey))
    await writeFile(join(ctx.previewsDir, orphanKey, 'orphan.pdf'), 'orphan')
    // Malformed sidecar.
    const malformedKey = 'e'.repeat(64)
    await mkdir(join(ctx.previewsDir, malformedKey))
    await writeFile(join(ctx.previewsDir, malformedKey, PREVIEW_META_NAME), '{"version":1,"key":"wrong"}')
    await writeFile(join(ctx.previewsDir, malformedKey, 'x.pdf'), 'junk')
    // Valid-looking schema but preview missing.
    const missingKey = 'd'.repeat(64)
    await mkdir(join(ctx.previewsDir, missingKey))
    await writeFile(join(ctx.previewsDir, missingKey, PREVIEW_META_NAME), JSON.stringify({
      version: 1, key: missingKey, sha256: 'a'.repeat(64), bytes: 4, mediaType: 'application/pdf',
      suffix: 'pdf', alias: 'gone.pdf', createdAt: ctx.getNow?.() ?? NOW, lastRequestedAt: NOW, expiresAt: NOW + 100_000,
    }))
    // Abandoned temporary directory and file.
    await mkdir(join(ctx.previewsDir, '.tmp-abandoned'))
    await writeFile(join(ctx.previewsDir, '.tmp-abandoned', 'half.pdf'), 'half')
    await writeFile(join(ctx.previewsDir, '.tmp-abandoned-file'), 'half')
    // Unknown directory that is not ours stays untouched.
    await mkdir(join(ctx.previewsDir, 'not-ours'))
    await writeFile(join(ctx.previewsDir, 'not-ours', 'keep.txt'), 'keep')
    // A junction/symlink inside the cache pointing outside must not be followed or removed.
    const outside = join(ctx.home, 'outside-dir')
    await mkdir(outside)
    await writeFile(join(outside, 'sentinel.txt'), 'sentinel')
    const link = join(ctx.previewsDir, '.tmp-junction-outside')
    await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir')

    ctx.setNow(NOW + 1_100)
    const summary = await ctx.manager.sweep()
    assert.ok(summary.removed >= 6, JSON.stringify(summary))
    assert.equal(summary.kept, 1)
    assert.equal(summary.expired, 1)
    assert.ok(summary.orphaned >= 2)
    assert.ok(summary.temporary >= 2)
    assert.equal(summary.failed, 0)

    await assert.rejects(stat(first.path), error => error.code === 'ENOENT')
    assert.deepEqual(await readFile(second.path), Buffer.from('B'.repeat(120)))
    assert.equal(await stat(second.path).then(info => info.isFile()), true)
    for (const gone of [orphanKey, malformedKey, missingKey, '.tmp-abandoned', '.tmp-abandoned-file']) {
      await assert.rejects(lstat(join(ctx.previewsDir, gone)), error => error.code === 'ENOENT', gone)
    }
    assert.equal(await readFile(join(ctx.previewsDir, 'not-ours', 'keep.txt'), 'utf8'), 'keep')
    assert.equal(await readFile(join(outside, 'sentinel.txt'), 'utf8'), 'sentinel')
    assert.equal((await lstat(link)).isSymbolicLink(), true, 'the link itself is left untouched')
    assert.equal(await readFile(join(ctx.home, 'outside-dir', 'sentinel.txt'), 'utf8'), 'sentinel')
    if (process.platform === 'win32') await rmdir(link).catch(() => undefined)
    else await unlink(link).catch(() => undefined)
  } finally {
    await removeHome(ctx.home)
  }
})

test('eviction uses last Preview request time, evicts un-expired copies, and has no open-viewer exemption', async () => {
  const ctx = await makeCache({ ttlMs: 1_000_000, maxBytes: 1_000 })
  try {
    const a = await ctx.add(Buffer.alloc(400, 'A'), 'old-but-renewed.pdf', 'application/pdf')
    const pa = await ctx.manager.prepare(a.sha256)
    const born = await stat(pa.path).then(info => info.mtimeMs)
    ctx.advance(10)
    const b = await ctx.add(Buffer.alloc(400, 'B'), 'newer-not-renewed.pdf', 'application/pdf')
    const pb = await ctx.manager.prepare(b.sha256)
    ctx.advance(10)
    // Renew the older entry by asking for Preview again; its payload mtime must stay put.
    const renewed = await ctx.manager.prepare(a.sha256)
    assert.equal(renewed.reused, true)
    assert.equal(await stat(pa.path).then(info => info.mtimeMs), born)

    ctx.advance(10)
    const c = await ctx.add(Buffer.alloc(400, 'C'), 'newest.pdf', 'application/pdf')
    const pc = await ctx.manager.prepare(c.sha256)
    assert.equal(pc.reused, false)

    // B was created later than A, but A was requested more recently, so B goes first.
    await assert.rejects(lstat(pb.path), error => error.code === 'ENOENT')
    assert.equal((await lstat(pa.path)).isFile(), true)
    assert.equal((await lstat(pc.path)).isFile(), true)
    const keyOf = prepared => prepared.path.slice(ctx.previewsDir.length + 1).split(/[\\/]/)[0]
    assert.deepEqual((await readdir(ctx.previewsDir)).sort(), [keyOf(pa), keyOf(pc)].sort())

    // Total preview payload after cleanup fits the cap.
    let total = 0
    for (const name of await readdir(ctx.previewsDir)) {
      const dir = join(ctx.previewsDir, name)
      for (const child of await readdir(dir)) {
        if (child !== PREVIEW_META_NAME) total += (await stat(join(dir, child))).size
      }
    }
    assert.equal(total, 800)
    assert.ok(total <= 1_000)
  } finally {
    await removeHome(ctx.home)
  }
})

test('an entry larger than the cap is refused with no partial file; a full cache declines clearly', async () => {
  const ctx = await makeCache({ maxBytes: 1_000, ttlMs: 60_000 })
  try {
    const tooBig = await ctx.add(Buffer.from('small actual bytes'), 'too-big.pdf', 'application/pdf', { bytes: 1_001 })
    await rejectsCode(ctx.manager.prepare(tooBig.sha256), 'too-large')
    assert.deepEqual(await tree(ctx.previewsDir), [], 'no entry, temp directory, or metadata is left behind')

    const exact = await ctx.add(Buffer.alloc(1_000, 'E'), 'exactly-cap.pdf', 'application/pdf')
    const prepared = await ctx.manager.prepare(exact.sha256)
    assert.equal((await stat(prepared.path)).size, 1_000)
    assert.equal((await lstat(prepared.path)).isFile(), true)

    // Another valid entry larger than the cache cap is refused before touching storage.
    const fakeBytes = await ctx.add(Buffer.from('tiny'), 'fake-large.txt', 'text/plain', { bytes: 256 * MiB + 1 })
    await rejectsCode(ctx.manager.prepare(fakeBytes.sha256), 'too-large')
  } finally {
    await removeHome(ctx.home)
  }
})

test('a locked copy stays accounted for, is retried later, and can make a new preview decline instead of overstating the bound', async () => {
  const locked = new Set()
  const fs = {
    async unlink(path, ...args) {
      if (locked.has(path)) throw Object.assign(new Error('locked by another program'), { code: 'EBUSY' })
      return unlink(path, ...args)
    },
  }
  const ctx = await makeCache({ maxBytes: 1_000, ttlMs: 1_000, fs })
  try {
    const a = await ctx.add(Buffer.alloc(600, 'A'), 'locked-a.pdf', 'application/pdf')
    const pa = await ctx.manager.prepare(a.sha256)
    locked.add(pa.path)
    ctx.advance(10)
    const b = await ctx.add(Buffer.alloc(500, 'B'), 'needs-room.pdf', 'application/pdf')
    await rejectsCode(ctx.manager.prepare(b.sha256), 'cache-unavailable')
    // Locked copy still intact and counted; nothing partial for B exists.
    assert.deepEqual(await readFile(pa.path), Buffer.alloc(600, 'A'))
    const afterFailure = (await tree(ctx.previewsDir)).filter(name => name.endsWith('.pdf') || name.endsWith('.tmp-abandoned'))
    assert.equal(afterFailure.length, 1, 'only the locked copy remains on disk')
    assert.equal(afterFailure[0].includes('needs-room'), false)
    assert.equal((await stat(pa.path)).size, 600)

    // Once unlocked, the next request can reclaim the space and succeed.
    locked.clear()
    ctx.advance(10)
    const pb = await ctx.manager.prepare(b.sha256)
    assert.equal((await lstat(pb.path)).isFile(), true)
    await assert.rejects(lstat(pa.path), error => error.code === 'ENOENT')
    assert.equal((await tree(ctx.previewsDir)).filter(name => name.startsWith('.tmp-')).length, 0)
  } finally {
    await removeHome(ctx.home)
  }

  // Expired but locked: sweep leaves it and retries successfully later.
  const lock2 = new Set()
  const ctx2 = await makeCache({
    maxBytes: 10_000, ttlMs: 1_000,
    fs: {
      async unlink(path, ...args) {
        if (lock2.has(path)) throw Object.assign(new Error('locked'), { code: 'EBUSY' })
        return unlink(path, ...args)
      },
    },
  })
  try {
    const c = await ctx2.add(Buffer.alloc(200, 'C'), 'locked-expired.pdf', 'application/pdf')
    const pc = await ctx2.manager.prepare(c.sha256)
    lock2.add(pc.path)
    ctx2.setNow(NOW + 1_001)
    const firstSweep = await ctx2.manager.sweep()
    assert.equal(firstSweep.expired, 0)
    assert.ok(firstSweep.failed >= 1)
    assert.equal((await lstat(pc.path)).isFile(), true)
    const meta = JSON.parse(await readFile(join(pc.path, '..', PREVIEW_META_NAME), 'utf8'))
    assert.equal(meta.expiresAt, NOW + 1_000, 'sidecar kept so the locked entry stays accounted for and retried')
    lock2.clear()
    const secondSweep = await ctx2.manager.sweep()
    assert.equal(secondSweep.expired, 1)
    assert.equal(secondSweep.failed, 0)
    await assert.rejects(lstat(pc.path), error => error.code === 'ENOENT')
  } finally {
    await removeHome(ctx2.home)
  }
})

test('concurrent requests for one key share one copy; queued eviction and sweep leave published paths visible to their responses', async () => {
  let publishes = 0
  let clock = NOW
  const fs = {
    async rename(from, to) {
      if (from.includes('.tmp-') && /^[a-f0-9]{64}$/.test(to.split(/[\\/]/).pop())) publishes += 1
      return rename(from, to)
    },
  }
  // A ticking clock gives each queued request a distinct last-request time.
  const ctx = await makeCache({ maxBytes: 800, ttlMs: 1_000_000, fs, nowFn: () => { clock += 1; return clock } })
  try {
    const a = await ctx.add(Buffer.alloc(400, 'A'), 'same.pdf', 'application/pdf')
    const results = await Promise.all(Array.from({ length: 6 }, () => ctx.manager.prepare(a.sha256)))
    assert.equal(publishes, 1, 'one publish for six concurrent preparations of the same key')
    assert.equal(new Set(results.map(result => result.path)).size, 1)
    assert.equal((await lstat(results[0].path)).isFile(), true)
    assert.equal((await tree(ctx.previewsDir)).filter(name => name.includes('.tmp-')).length, 0)

    const b = await ctx.add(Buffer.alloc(400, 'B'), 'second.pdf', 'application/pdf')
    const c = await ctx.add(Buffer.alloc(400, 'C'), 'third.pdf', 'application/pdf')
    const observations = []
    const track = (label, promise) => promise.then(async result => {
      const exists = await lstat(result.path).then(info => info.isFile(), () => false)
      observations.push({ label, alias: result.alias, exists })
      return result
    })
    const pendingA = track('A', ctx.manager.prepare(a.sha256))
    const pendingB = track('B', ctx.manager.prepare(b.sha256))
    const pendingC = track('C', ctx.manager.prepare(c.sha256))
    const [ra, rb, rc] = await Promise.all([pendingA, pendingB, pendingC])
    assert.equal(observations.length, 3)
    assert.deepEqual(observations.map(item => item.exists), [true, true, true], 'each returned path existed when its response resolved')
    assert.equal(publishes, 3, 'one publish for the first copy, one for B, one for C; A was only renewed')
    // A was renewed first, then B was added, then C forced the oldest request (A) out.
    assert.equal((await lstat(rb.path)).isFile(), true)
    assert.equal((await lstat(rc.path)).isFile(), true)
    await assert.rejects(lstat(ra.path), error => error.code === 'ENOENT')

    // Asking again recreates the evicted copy; nothing about its former path is reused as source.
    const recreated = await ctx.manager.prepare(a.sha256)
    assert.equal(recreated.path, ra.path)
    assert.equal(recreated.reused, false)
    assert.deepEqual(await readFile(recreated.path), Buffer.alloc(400, 'A'))
    assert.equal(publishes, 4)

    let total = 0
    for (const name of await readdir(ctx.previewsDir)) {
      const dir = join(ctx.previewsDir, name)
      if ((await lstat(dir)).isDirectory()) {
        for (const child of await readdir(dir)) if (child !== PREVIEW_META_NAME) total += (await stat(join(dir, child))).size
      }
    }
    assert.ok(total <= 800, `total ${total} must fit the cap`)
    assert.equal((await tree(ctx.previewsDir)).filter(name => name.includes('.tmp-')).length, 0, 'no temporary path is visible after the queue drains')
  } finally {
    await removeHome(ctx.home)
  }
})

test('response-visible paths: a concurrent sweep never deletes a just-published entry, and each prepare returns a path that exists at resolution', async () => {
  let clock = NOW
  const ctx = await makeCache({ maxBytes: 800, ttlMs: 1_000_000, nowFn: () => { clock += 1; return clock } })
  try {
    const a = await ctx.add(Buffer.alloc(400, 'A'), 'one.pdf', 'application/pdf')
    const b = await ctx.add(Buffer.alloc(400, 'B'), 'two.pdf', 'application/pdf')
    const c = await ctx.add(Buffer.alloc(400, 'C'), 'three.pdf', 'application/pdf')
    const seen = []
    const prepareTracked = (label, entry) => ctx.manager.prepare(entry.sha256).then(async result => {
      const exists = await lstat(result.path).then(info => info.isFile(), () => false)
      seen.push({ label, exists, alias: result.alias })
      return result
    })
    const pA = prepareTracked('A', a)
    const pB = prepareTracked('B', b)
    const pC = prepareTracked('C', c)
    const sweep = ctx.manager.sweep()
    const [ra, rb, rc, summary] = await Promise.all([pA, pB, pC, sweep])
    assert.equal(summary.kept, 2)
    assert.equal(summary.expired, 0)
    assert.equal(seen.every(item => item.exists === true), true, `each path existed at resolution: ${JSON.stringify(seen)}`)
    // Final state: A was LRU-evicted by C, B and C remain.
    assert.equal((await lstat(rb.path)).isFile(), true)
    assert.equal((await lstat(rc.path)).isFile(), true)
    await assert.rejects(lstat(ra.path), error => error.code === 'ENOENT')
  } finally {
    await removeHome(ctx.home)
  }
})

test('missing sources, path-containment failures, symlinked sources, and digest mismatches never materialize a copy', async () => {
  const ctx = await makeCache({ maxBytes: 100_000, ttlMs: 60_000 })
  try {
    // Unknown digest.
    await rejectsCode(ctx.manager.prepare('a'.repeat(64)), 'not-indexed')
    await rejectsCode(ctx.manager.prepare('not-a-sha'), 'invalid-request')

    // Entry marked unavailable.
    const gone = await ctx.add(Buffer.from('gone'), 'gone.pdf', 'application/pdf')
    gone.available = false
    await rejectsCode(ctx.manager.prepare(gone.sha256), 'missing-bytes')

    // Object path outside the attachment store (even though it is a real file).
    const outside = join(ctx.home, 'workspace', 'not-an-object.pdf')
    await writeFile(outside, '%PDF-1.7 outside')
    const escaped = await ctx.add(Buffer.from('%PDF-1.7 escaped'), 'escaped.pdf', 'application/pdf')
    escaped.objectPath = outside
    await rejectsCode(ctx.manager.prepare(escaped.sha256), 'missing-bytes')

    // Object path inside the store but a symlink to an outside file.
    const target = await ctx.add(Buffer.from('%PDF-1.7 target'), 'target.pdf', 'application/pdf')
    const symlinked = await ctx.add(Buffer.from('%PDF-1.7 symlink'), 'symlink.pdf', 'application/pdf')
    await chmod(symlinked.objectPath, 0o666)
    await unlink(symlinked.objectPath)
    try {
      await symlink(target.objectPath, symlinked.objectPath, 'file')
      await rejectsCode(ctx.manager.prepare(symlinked.sha256), 'missing-bytes')
    } catch (error) {
      if (error?.code !== 'EPERM') throw error
      // Windows without privilege cannot create a file symlink; a junction at
      // the same content-addressed path is likewise not a regular file.
      await mkdir(target.objectPath + '-dir', { recursive: true }).catch(() => undefined)
      await mkdir(symlinked.objectPath + '-real', { recursive: true })
      await symlink(symlinked.objectPath + '-real', symlinked.objectPath, 'junction')
      await rejectsCode(ctx.manager.prepare(symlinked.sha256), 'missing-bytes')
      await rmdir(symlinked.objectPath).catch(() => undefined)
    }

    // Bytes changed under the indexed path: same object path, wrong digest.
    const corrupt = await ctx.add(Buffer.from('%PDF-1.7 original'), 'corrupt.pdf', 'application/pdf')
    await chmod(corrupt.objectPath, 0o666)
    await writeFile(corrupt.objectPath, Buffer.from('%PDF-1.7 tampered'))
    await rejectsCode(ctx.manager.prepare(corrupt.sha256), 'missing-bytes')

    // Source disappeared after indexing.
    const vanished = await ctx.add(Buffer.from('%PDF-1.7 vanished'), 'vanished.pdf', 'application/pdf')
    await unlink(vanished.objectPath)
    await rejectsCode(ctx.manager.prepare(vanished.sha256), 'missing-bytes')

    assert.deepEqual(await tree(ctx.previewsDir), [], 'no partial entry or temp directory survives any failure')
  } finally {
    await removeHome(ctx.home)
  }
})

test('filesystem failures map to bounded typed errors without leaking host paths', async () => {
  const ctx = await makeCache({
    maxBytes: 100_000,
    fs: {
      async rename(from, to) {
        if (from.includes('.tmp-') && /^[a-f0-9]{64}$/.test(String(to).split(/[\\/]/).pop())) {
          throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: 'EPERM' })
        }
        return rename(from, to)
      },
    },
  })
  try {
    const entry = await ctx.add(Buffer.from('%PDF-1.7 publish failure'), 'fail.pdf', 'application/pdf')
    await assert.rejects(ctx.manager.prepare(entry.sha256), error => {
      assert.ok(error instanceof PreviewError)
      assert.equal(error.code, 'io-error')
      assert.equal(error.status, 500)
      assert.equal(error.message.includes(ctx.home), false)
      assert.equal(error.message.includes('.tmp-'), false)
      assert.ok(error.message.length <= 120)
      return true
    })
    assert.equal((await tree(ctx.previewsDir)).filter(name => name.startsWith('.tmp-')).length, 0, 'failed temp directory cleaned')
  } finally {
    await removeHome(ctx.home)
  }
})
