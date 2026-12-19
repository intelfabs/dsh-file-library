import assert from 'node:assert/strict'
import { lstat, mkdir, readFile, readdir, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import test from 'node:test'
import { apply } from '../index.js'
import { createFiler } from '../lib/filing.js'
import { createLibrary } from '../lib/library.js'
import { createPreviewManager, DEFAULT_PREVIEW_SWEEP_INTERVAL_MS, DEFAULT_PREVIEW_TTL_MS } from '../lib/previews.js'
import { createRoutes } from '../lib/routes.js'
import { createWorkspaceResolver } from '../lib/sessions.js'
import { DEFAULT_LIMITS } from '../lib/indexer.js'
import { sha256Bytes } from '../lib/util.js'
import { makeHome, startRouteServer, writeFileObject, writeObject, writeSession } from './helpers.mjs'

const SID = '12345678-1234-4123-8123-123456789abc'
const NOW = 1_800_000_000_000
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

async function setup(options = {}) {
  const home = await makeHome('dfl-preview-routes-')
  const workspace = join(home, 'workspace')
  const cacheDir = join(home, 'cache')
  await mkdir(workspace, { recursive: true })
  const fixtures = {
    png: await writeObject(home, ONE_PIXEL_PNG),
    pdf: await writeObject(home, Buffer.from('%PDF-1.7 preview route fixture\n' + 'pdf body '.repeat(20))),
    txt: await writeObject(home, Buffer.from('plain text preview fixture\nsecond line\n')),
    csv: await writeObject(home, Buffer.from('name,value\nalpha,1\nbeta,2\n')),
  }
  const generic = {
    docx: await writeFileObject(home, Buffer.from('PK\u0003\u0004 fake docx bytes for route tests'), 'memo.docx'),
    xlsx: await writeFileObject(home, Buffer.from('PK\u0003\u0004 fake xlsx bytes for route tests'), 'sheet.xlsx'),
    vanished: await writeFileObject(home, Buffer.from('this object disappears after indexing'), 'vanished.docx'),
    html: await writeFileObject(home, Buffer.from('<html><body><script>alert(1)</script></body></html>'), 'page.html'),
    avif: await writeObject(home, Buffer.from('\u0000\u0000\u0000\u001cftypavif avif bytes')),
    svg: await writeObject(home, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')),
    zip: await writeFileObject(home, Buffer.from('PK\u0003\u0004 zip bytes'), 'archive.zip'),
  }
  await writeSession(home, {
    sessionId: SID,
    cwd: workspace,
    title: 'Preview route fixtures',
    messages: [
      { name: 'pixel.png', mime: 'image/png', bytes: fixtures.png.bytes, sha: fixtures.png.sha },
      { name: 'Q3 review.pdf', mime: 'application/pdf', bytes: fixtures.pdf.bytes, sha: fixtures.pdf.sha },
      { name: 'notes.txt', mime: 'text/plain', bytes: fixtures.txt.bytes, sha: fixtures.txt.sha },
      { name: 'data.csv', mime: 'text/csv', bytes: fixtures.csv.bytes, sha: fixtures.csv.sha },
      { name: 'memo.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: generic.docx.bytes, sha: generic.docx.sha },
      { name: 'sheet.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: generic.xlsx.bytes, sha: generic.xlsx.sha },
      { name: 'vanished.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: generic.vanished.bytes, sha: generic.vanished.sha },
      { name: 'page.html', mime: 'text/html', bytes: generic.html.bytes, sha: generic.html.sha },
      { name: 'photo.avif', mime: 'image/avif', bytes: generic.avif.bytes, sha: generic.avif.sha },
      { name: 'vector.svg', mime: 'image/svg+xml', bytes: generic.svg.bytes, sha: generic.svg.sha },
      { name: 'archive.zip', mime: 'application/zip', bytes: generic.zip.bytes, sha: generic.zip.sha },
    ],
  })
  const library = createLibrary({ home, cacheDir })
  await library.init({ background: false })
  // The route's "missing" case: indexed while present, then the object vanishes.
  await unlink(join(home, 'attachments', 'v1', 'file-objects', generic.vanished.sha.slice(0, 2), generic.vanished.sha))
  let now = NOW
  const previews = createPreviewManager({
    home, cacheDir, lookup: sha => library.get(sha), now: () => now,
    limits: { previewTtlMs: options.ttlMs ?? 60_000, previewMaxBytes: options.maxBytes ?? 100_000 },
    ...(options.fs === undefined ? {} : { fs: options.fs }),
  })
  const filer = createFiler({ home, limits: DEFAULT_LIMITS })
  const resolveWorkspace = createWorkspaceResolver({ home, library })
  const routes = createRoutes({ library, filer, previews, resolveWorkspace, cacheDir, limits: DEFAULT_LIMITS })
  const server = await startRouteServer(routes.handle)
  return {
    home, workspace, cacheDir, previewsDir: previews.previewsDir, fixtures, generic, library, previews, routes, server,
    setNow: value => { now = value }, advance: delta => { now += delta },
  }
}

async function teardown(ctx) {
  await ctx.server.close()
  await rm(ctx.home, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }).catch(() => undefined)
}

async function get(server, path, headers = {}) {
  return fetch(server.url(path), { headers: { 'sec-fetch-site': 'same-origin', Accept: '*/*', ...headers } })
}

async function post(server, path, body, headers = {}) {
  return fetch(server.url(path), {
    method: 'POST',
    headers: { 'sec-fetch-site': 'same-origin', 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function decodePreviewAddress(address) {
  const prefix = 'dsh-resource://file/session/'
  assert.equal(address.startsWith(prefix), true, address)
  const [id, ...segments] = address.slice(prefix.length).split('/')
  return { sessionId: decodeURIComponent(id), path: segments.map(decodeURIComponent).join('/') }
}

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

test('POST /preview prepares a copy outside the workspace and returns the public right-sidebar resource address', async () => {
  const ctx = await setup()
  try {
    const response = await post(ctx.server, '/plugins/dsh-file-library/preview', { sha256: ctx.fixtures.pdf.sha, sessionId: SID })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8')
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const body = await response.json()
    assert.deepEqual(Object.keys(body).sort(), ['address', 'alias', 'expiresAt', 'ok'])
    assert.equal(body.ok, true)
    assert.equal(body.alias, 'Q3 review.pdf')
    assert.equal(body.expiresAt, new Date(NOW + 60_000).toISOString())

    const decoded = decodePreviewAddress(body.address)
    assert.equal(decoded.sessionId, SID)
    assert.equal(decoded.path.toLowerCase().startsWith(ctx.previewsDir.replaceAll('\\', '/').toLowerCase() + '/'), true)
    assert.equal(basename(decoded.path), body.alias)
    const copy = await lstat(decoded.path)
    assert.equal(copy.isFile(), true)
    assert.equal(copy.isSymbolicLink(), false)
    assert.equal(copy.nlink, 1)
    assert.equal(sha256Bytes(await readFile(decoded.path)), ctx.fixtures.pdf.sha)
    assert.equal(sha256Bytes(await readFile(ctx.library.get(ctx.fixtures.pdf.sha).objectPath)), ctx.fixtures.pdf.sha)
    assert.deepEqual(await readdir(ctx.workspace), [], 'previewing never writes into the session workspace')

    // Renewal through the route keeps the payload mtime and advances expiry.
    const mtime = copy.mtimeMs
    ctx.advance(5_000)
    const renewed = await (await post(ctx.server, '/plugins/dsh-file-library/preview', { sha256: ctx.fixtures.pdf.sha, sessionId: SID })).json()
    assert.equal(renewed.address, body.address)
    assert.equal(renewed.expiresAt, new Date(NOW + 5_000 + 60_000).toISOString())
    assert.equal((await lstat(decoded.path)).mtimeMs, mtime)
  } finally {
    await teardown(ctx)
  }
})

test('index rows carry the host-owned preview disposition for every type and never expose host paths', async () => {
  const ctx = await setup()
  try {
    const response = await get(ctx.server, `/plugins/dsh-file-library/index?sessionId=${SID}&scope=all`)
    assert.equal(response.status, 200)
    const text = await response.text()
    assert.equal(text.includes(ctx.home), false, 'index JSON must not carry attachment or cache paths')
    assert.equal(text.includes('objectPath'), false)
    const index = JSON.parse(text)
    const byName = Object.fromEntries(index.entries.map(entry => [entry.name, entry]))
    for (const name of ['pixel.png', 'Q3 review.pdf', 'notes.txt', 'data.csv', 'memo.docx', 'sheet.xlsx']) {
      assert.deepEqual(byName[name].preview, { supported: true }, name)
    }
    for (const name of ['page.html', 'photo.avif', 'vector.svg', 'archive.zip']) {
      assert.deepEqual(byName[name].preview, { supported: false, reason: 'unsupported-format' }, name)
    }
    for (const entry of index.entries) {
      assert.deepEqual(Object.keys(entry.preview).sort(), entry.preview.supported ? ['supported'] : ['reason', 'supported'])
    }

    // Agent tools keep their existing shape and do not gain preview paths.
    const toolsRoute = ctx.routes.handle
    assert.equal(typeof toolsRoute, 'function')
    const toolSource = await readFile(new URL('../lib/tools.js', import.meta.url), 'utf8')
    assert.equal(/previewsDir|previewAddress|previewDisposition/.test(toolSource), false)

    // An over-limit row is reported as ineligible without creating anything.
    const pdf = ctx.library.get(ctx.fixtures.pdf.sha)
    const realBytes = pdf.bytes
    pdf.bytes = 32 * 1024 * 1024 + 1
    try {
      const over = await (await get(ctx.server, `/plugins/dsh-file-library/index?sessionId=${SID}&scope=all`)).json()
      assert.deepEqual(over.entries.find(entry => entry.sha256 === ctx.fixtures.pdf.sha).preview, { supported: false, reason: 'exceeds-viewer-limit' })
      const refused = await post(ctx.server, '/plugins/dsh-file-library/preview', { sha256: ctx.fixtures.pdf.sha, sessionId: SID })
      assert.equal(refused.status, 413)
      assert.equal((await refused.json()).code, 'too-large')
    } finally {
      pdf.bytes = realBytes
    }
  } finally {
    await teardown(ctx)
  }
})

test('POST /preview returns distinct typed failures for bad input, sessions, formats, missing bytes, limits and I/O', async () => {
  const ctx = await setup({ maxBytes: 100_000 })
  try {
    const endpoint = '/plugins/dsh-file-library/preview'
    const expectTyped = async (response, status, code) => {
      assert.equal(response.status, status)
      const body = await response.json()
      assert.equal(body.ok, false)
      assert.equal(body.code, code)
      assert.equal(typeof body.error, 'string')
      assert.ok(body.error.length > 0 && body.error.length <= 300)
      assert.equal(body.error.includes(ctx.home), false)
      return body
    }

    // Wrong content type and malformed bodies.
    await expectTyped(await post(ctx.server, endpoint, { sha256: ctx.fixtures.pdf.sha, sessionId: SID }, { 'Content-Type': 'text/plain' }), 415, 'invalid-request')
    await expectTyped(await post(ctx.server, endpoint, '{not json'), 400, 'invalid-request')
    await expectTyped(await post(ctx.server, endpoint, '[]'), 400, 'invalid-request')
    await expectTyped(await post(ctx.server, endpoint, { sha256: 'not-a-sha', sessionId: SID }), 400, 'invalid-request')
    await expectTyped(await post(ctx.server, endpoint, { sha256: ctx.fixtures.pdf.sha.toUpperCase(), sessionId: SID }), 400, 'invalid-request')
    await expectTyped(await post(ctx.server, endpoint, { sha256: ctx.fixtures.pdf.sha }), 400, 'invalid-session')
    await expectTyped(await post(ctx.server, endpoint, { sha256: ctx.fixtures.pdf.sha, sessionId: '../escape' }), 400, 'invalid-session')
    // The endpoint accepts no target path, alias, MIME type, size, or expiry.
    for (const extra of [{ path: 'C:\\Windows\\win.ini' }, { alias: 'evil.html' }, { mediaType: 'text/html' }, { bytes: 1 }, { expiresAt: 0 }, { ttlMs: 1 }]) {
      await expectTyped(await post(ctx.server, endpoint, { sha256: ctx.fixtures.pdf.sha, sessionId: SID, ...extra }), 400, 'invalid-request')
    }
    // Cross-origin requests are refused before any parsing.
    const cross = await post(ctx.server, endpoint, { sha256: ctx.fixtures.pdf.sha, sessionId: SID }, { 'sec-fetch-site': 'cross-site' })
    assert.equal(cross.status, 403)
    assert.equal((await cross.text()).includes('cross-origin'), true)

    // Session that parses but is unknown to this host.
    await expectTyped(await post(ctx.server, endpoint, { sha256: ctx.fixtures.pdf.sha, sessionId: '99999999-9999-4999-8999-999999999999' }), 404, 'unknown-session')
    // Unknown digest and an indexed digest whose bytes vanished.
    await expectTyped(await post(ctx.server, endpoint, { sha256: 'a'.repeat(64), sessionId: SID }), 404, 'not-indexed')
    await expectTyped(await post(ctx.server, endpoint, { sha256: ctx.generic.vanished.sha, sessionId: SID }), 404, 'missing-bytes')
    // Formats the built-in preview does not safely render for untrusted attachments.
    for (const sha of [ctx.generic.avif.sha, ctx.generic.html.sha, ctx.generic.svg.sha, ctx.generic.zip.sha]) {
      await expectTyped(await post(ctx.server, endpoint, { sha256: sha, sessionId: SID }), 415, 'unsupported-format')
    }
    // Viewer limit (32 MiB PDF) and lowered cache cap.
    const pdf = ctx.library.get(ctx.fixtures.pdf.sha)
    const realBytes = pdf.bytes
    try {
      pdf.bytes = 32 * 1024 * 1024 + 1
      await expectTyped(await post(ctx.server, endpoint, { sha256: pdf.sha256, sessionId: SID }), 413, 'too-large')
    } finally {
      pdf.bytes = realBytes
    }

    // No failed request materialized a preview entry, temp directory, or metadata.
    const leftovers = await readdir(ctx.previewsDir).catch(() => [])
    assert.deepEqual(leftovers, [])
    assert.deepEqual(await readdir(ctx.workspace), [])
  } finally {
    await teardown(ctx)
  }
})

test('a lowered cache cap returns too-large, locked space returns cache-unavailable, and an I/O failure returns io-error', async () => {
  // Lowered cache cap: the 20-byte text file does not fit 10 bytes.
  const tiny = await setup({ maxBytes: 10 })
  try {
    const body = await (await post(tiny.server, '/plugins/dsh-file-library/preview', { sha256: tiny.fixtures.txt.sha, sessionId: SID })).json()
    assert.equal(body.code, 'too-large')
    assert.deepEqual(await readdir(tiny.previewsDir).catch(() => []), [])
  } finally {
    await teardown(tiny)
  }

  // Locked old entry: new entry cannot fit, so decline with cache-unavailable.
  const locked = new Set()
  const lockFs = {
    async unlink(path, ...args) {
      if ([...locked].some(candidate => String(path).toLowerCase().endsWith(candidate.toLowerCase()))) {
        throw Object.assign(new Error('locked'), { code: 'EBUSY' })
      }
      return unlink(path, ...args)
    },
  }
  const capped = await setup({ maxBytes: 240, fs: lockFs })
  try {
    const first = await (await post(capped.server, '/plugins/dsh-file-library/preview', { sha256: capped.fixtures.txt.sha, sessionId: SID })).json()
    assert.equal(first.ok, true)
    locked.add(first.alias)
    // The PDF fixture is larger than the remaining room; the only other entry is locked.
    const second = await post(capped.server, '/plugins/dsh-file-library/preview', { sha256: capped.fixtures.pdf.sha, sessionId: SID })
    assert.equal(second.status, 507)
    assert.equal((await second.json()).code, 'cache-unavailable')
    const decoded = decodePreviewAddress(first.address)
    assert.equal((await stat(decoded.path)).isFile(), true, 'locked entry is retained for a later retry')
  } finally {
    await teardown(capped)
  }

  // Filesystem failure while publishing maps to io-error with bounded text.
  const failing = await setup({
    fs: {
      async rename(from, to) {
        if (String(from).includes('.tmp-') && /^[a-f0-9]{64}$/.test(String(to).split(/[\\/]/).pop())) {
          throw Object.assign(new Error(`EPERM: rename ${from}`), { code: 'EPERM' })
        }
        return (await import('node:fs/promises')).rename(from, to)
      },
    },
  })
  try {
    const response = await post(failing.server, '/plugins/dsh-file-library/preview', { sha256: failing.fixtures.pdf.sha, sessionId: SID })
    assert.equal(response.status, 500)
    const body = await response.json()
    assert.equal(body.code, 'io-error')
    assert.equal(body.error.includes(failing.home), false)
    assert.deepEqual(await readdir(failing.previewsDir).catch(() => []), [])
  } finally {
    await teardown(failing)
  }
})

test('GET and HEAD /preview neither prepare nor renew; other methods are refused', async () => {
  const ctx = await setup()
  try {
    const endpoint = `/plugins/dsh-file-library/preview?sha256=${ctx.fixtures.pdf.sha}&sessionId=${SID}`
    for (const method of ['GET', 'HEAD']) {
      const response = await fetch(ctx.server.url(endpoint), { method, headers: { 'sec-fetch-site': 'same-origin' } })
      assert.equal(response.status, 405, method)
    }
    assert.deepEqual(await readdir(ctx.previewsDir).catch(() => []), [], 'a read request never prepares a preview')

    const prepared = await (await post(ctx.server, '/plugins/dsh-file-library/preview', { sha256: ctx.fixtures.pdf.sha, sessionId: SID })).json()
    const decoded = decodePreviewAddress(prepared.address)
    const metaPath = join(decoded.path, '..', '.meta.json')
    const before = await readFile(metaPath, 'utf8')
    ctx.advance(30_000)
    for (const method of ['GET', 'HEAD', 'PUT', 'DELETE']) {
      const response = await fetch(ctx.server.url(`/plugins/dsh-file-library/preview?sessionId=${SID}`), { method, headers: { 'sec-fetch-site': 'same-origin' } })
      assert.equal(response.status, 405, method)
    }
    assert.equal(await readFile(metaPath, 'utf8'), before, 'read requests did not renew lastRequestedAt/expiresAt')
  } finally {
    await teardown(ctx)
  }
})

test('forced download returns the untouched original as an attachment with a safe type; ordinary /object streaming is unchanged', async () => {
  const ctx = await setup()
  try {
    const pdfPath = `/plugins/dsh-file-library/object/${ctx.fixtures.pdf.sha}`
    const normal = await get(ctx.server, pdfPath)
    assert.equal(normal.status, 200)
    assert.equal(normal.headers.get('content-type'), 'application/pdf')
    assert.match(normal.headers.get('content-disposition'), /^inline;/)
    const normalBytes = Buffer.from(await normal.arrayBuffer())
    assert.equal(sha256Bytes(normalBytes), ctx.fixtures.pdf.sha)

    const forced = await get(ctx.server, `${pdfPath}?download=1`)
    assert.equal(forced.status, 200)
    assert.equal(forced.headers.get('content-type'), 'application/octet-stream')
    assert.match(forced.headers.get('content-disposition'), /^attachment;/)
    assert.match(forced.headers.get('content-disposition'), /filename="Q3 review\.pdf"/)
    assert.equal(forced.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(forced.headers.get('content-security-policy'), "default-src 'none'; style-src 'unsafe-inline'; sandbox")
    const downloadBytes = Buffer.from(await forced.arrayBuffer())
    assert.equal(sha256Bytes(downloadBytes), ctx.fixtures.pdf.sha)
    assert.deepEqual(downloadBytes, normalBytes, 'forced download is the untouched original')
    assert.equal(sha256Bytes(await readFile(ctx.library.get(ctx.fixtures.pdf.sha).objectPath)), ctx.fixtures.pdf.sha)

    const head = await fetch(ctx.server.url(`${pdfPath}?download=1`), { method: 'HEAD', headers: { 'sec-fetch-site': 'same-origin' } })
    assert.equal(head.status, 200)
    assert.equal(head.headers.get('content-type'), 'application/octet-stream')
    assert.match(head.headers.get('content-disposition'), /^attachment;/)
    assert.equal((await head.arrayBuffer()).byteLength, 0)

    const range = await get(ctx.server, `${pdfPath}?download=1`, { Range: 'bytes=0-3' })
    assert.equal(range.status, 206)
    assert.match(range.headers.get('content-disposition'), /^attachment;/)
    assert.equal(Buffer.from(await range.arrayBuffer()).toString(), '%PDF')

    for (const sha of [ctx.fixtures.png.sha, ctx.generic.avif.sha]) {
      const response = await get(ctx.server, `/plugins/dsh-file-library/object/${sha}?download=1`)
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('content-type'), 'application/octet-stream')
      assert.match(response.headers.get('content-disposition'), /^attachment;/)
    }
    // ?download=0 keeps ordinary inline streaming for allowlisted types.
    const zero = await get(ctx.server, `${pdfPath}?download=0`)
    assert.equal(zero.headers.get('content-type'), 'application/pdf')
    assert.match(zero.headers.get('content-disposition'), /^inline;/)

    // The original route still refuses unknown/unindexed objects and cross-origin reads.
    assert.equal((await get(ctx.server, `/plugins/dsh-file-library/object/${'a'.repeat(64)}?download=1`)).status, 404)
    assert.equal((await get(ctx.server, `${pdfPath}?download=1`, { 'sec-fetch-site': 'cross-site' })).status, 403)
  } finally {
    await teardown(ctx)
  }
})

test('the plugin entry starts one non-blocking maintenance schedule and unloading stops it', async () => {
  const home = await makeHome('dfl-preview-plugin-')
  const cacheDir = join(home, 'cache')
  try {
    const disposers = []
    const routes = []
    const tools = []
    const ctx = {
      inject: (_deps, callback) => callback(ctx),
      effect: fn => {
        const dispose = fn()
        if (typeof dispose === 'function') disposers.push(dispose)
        return dispose
      },
      webServer: { register: route => { routes.push(route); return () => undefined } },
      tools: { register: definition => { tools.push(definition); return () => undefined } },
    }
    const plugin = apply(ctx, { home, cacheDir, limits: { previewTtlMs: 1_234, previewMaxBytes: 2_345, previewSweepIntervalMs: 4_321 } })
    assert.equal(routes.length, 1)
    assert.equal(tools.length, 3)
    assert.equal(plugin.previews.isMaintenanceRunning(), true)
    assert.deepEqual(plugin.previews.limits, { ttlMs: 1_234, maxBytes: 2_345, sweepIntervalMs: 4_321 })
    assert.equal(plugin.routes.previewsDir, plugin.previews.previewsDir)
    assert.equal(plugin.previews.previewsDir, join(cacheDir, 'previews'))
    // Activation returned synchronously; its startup sweep settles in the background.
    await plugin.previews.sweep()
    for (const dispose of disposers) dispose()
    assert.equal(plugin.previews.isMaintenanceRunning(), false)
    // Disposing twice or calling stop again is harmless.
    plugin.previews.stopMaintenance()
    assert.equal(plugin.previews.isMaintenanceRunning(), false)
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }).catch(() => undefined)
  }
})

test('maintenance scheduling runs the first sweep without waiting for disk and cancels its timer on stop', async () => {
  const home = await makeHome('dfl-preview-timer-')
  try {
    let release
    const gate = new Promise(resolve => { release = resolve })
    let scheduled
    let cancelled = 0
    let reads = 0
    const manager = createPreviewManager({
      home,
      cacheDir: join(home, 'cache'),
      lookup: () => undefined,
      limits: { previewSweepIntervalMs: 7_654 },
      fs: {
        async readdir(...args) {
          reads += 1
          await gate
          return readdir(...args)
        },
      },
      scheduleInterval(fn, ms) {
        scheduled = { fn, ms }
        return { id: 'fake-timer' }
      },
      cancelInterval(timer) {
        assert.equal(timer.id, 'fake-timer')
        cancelled += 1
      },
    })
    const started = Date.now()
    const stop = manager.startMaintenance()
    assert.ok(Date.now() - started < 200, 'startMaintenance does not wait for disk cleanup')
    assert.equal(manager.isMaintenanceRunning(), true)
    assert.equal(scheduled.ms, 7_654)
    assert.equal(typeof scheduled.fn, 'function')
    // A second start reuses the running schedule instead of creating another.
    const stopAgain = manager.startMaintenance()
    assert.equal(typeof stopAgain, 'function')
    release()
    await manager.sweep()
    assert.ok(reads >= 1)
    stop()
    assert.equal(cancelled, 1)
    assert.equal(manager.isMaintenanceRunning(), false)
    stop()
    assert.equal(cancelled, 1)
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 }).catch(() => undefined)
  }
})

test('preview maintenance defaults are the documented 24 hours, 256 MiB and one hour', () => {
  assert.equal(DEFAULT_PREVIEW_TTL_MS, 24 * 60 * 60 * 1000)
  assert.equal(DEFAULT_PREVIEW_SWEEP_INTERVAL_MS, 60 * 60 * 1000)
  const manager = createPreviewManager({ home: '/tmp', cacheDir: '/tmp/unused-cache2', lookup: () => undefined })
  assert.equal(manager.limits.ttlMs, 24 * 60 * 60 * 1000)
  assert.equal(manager.limits.maxBytes, 256 * 1024 * 1024)
  assert.equal(manager.limits.sweepIntervalMs, 60 * 60 * 1000)
})
