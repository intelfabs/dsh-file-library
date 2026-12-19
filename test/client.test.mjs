import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { cleanup, loadClient, makeHome, serialize } from './helpers.mjs'

const NOW = 1_800_000_000_000

function entry(overrides) {
  return {
    sha256: 'a'.repeat(64),
    name: 'Q3 review.pdf',
    mediaType: 'application/pdf',
    bytes: 2048,
    sentAt: NOW - 90 * 24 * 60 * 60 * 1000,
    sessionId: 'session-1',
    sessionTitle: 'Quarterly reports',
    kind: 'pdf',
    ext: 'pdf',
    occurrences: 1,
    filed: false,
    tags: [],
    preview: { supported: true },
    ...overrides,
  }
}

test('the panel renders at 768px, in fullscreen, with zero files (empty state, no broken image)', async () => {
  const api = await loadClient()
  const model = api.__internals.buildModel({
    entries: [], width: 768, fullscreen: true, view: 'grid', now: NOW,
  })
  const html = serialize(api.__internals.buildView(model))
  assert.match(html, /data-dfl-width="768"/)
  assert.match(html, /data-dfl-fullscreen="true"/)
  assert.match(html, /data-dfl-empty="true"/)
  assert.match(html, /data-dfl-count="0"/)
  assert.match(html, /Your file library is empty/)
  assert.match(html, /shared attachment store/)
  assert.doesNotMatch(html, /<img\b/, 'an empty library must not render a broken image')
  assert.match(html, /data-dfl-empty-state="library-empty"/)
})

test('the grid renders thumbnail sources, type chips, recency and session title', async () => {
  const api = await loadClient()
  const image = entry({
    sha256: 'b'.repeat(64), name: 'pixel.png', mediaType: 'image/png', kind: 'image', ext: 'png',
  })
  const pdf = entry({})
  const model = api.__internals.buildModel({
    entries: [image, pdf], width: 900, fullscreen: false, view: 'grid', now: NOW,
  })
  const html = serialize(api.__internals.buildView(model))
  assert.match(html, /data-dfl-count="2"/)
  assert.match(html, /data-dfl-kind="image"/)
  assert.match(html, /data-dfl-kind="pdf"/)
  assert.equal((html.match(/<img\b/g) ?? []).length, 1, 'before a PDF thumbnail is ready, only image rows carry an <img>')
  assert.match(html, new RegExp(`src="/plugins/dsh-file-library/thumb/${image.sha256}"`))
  assert.match(html, /class="dfl-thumb dfl-thumb-pdf" data-dfl-thumb-state="idle"/)
  assert.match(html, />PDF</, 'the PDF fallback is drawn underneath the eventual preview')
  assert.match(html, /sent 3 months ago/)
  assert.match(html, /Quarterly reports/)
  assert.match(html, /data-dfl-chip="pdf"/)
  assert.match(html, /pixel\.png/)
})

test('list view and multi-select toolbar render, and search filters deterministically', async () => {
  const api = await loadClient()
  const pdf = entry({})
  const doc = entry({ sha256: 'c'.repeat(64), name: 'notes.docx', mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', kind: 'doc', ext: 'docx' })
  const list = api.__internals.buildModel({
    entries: [pdf, doc], width: 500, view: 'list', selected: [pdf.sha256], now: NOW,
  })
  const html = serialize(api.__internals.buildView(list))
  assert.match(html, /data-dfl-view="list"/)
  assert.match(html, /class="dfl-list"/)
  assert.match(html, /data-dfl-selected="1"/)
  assert.match(html, /Use in chat/)
  assert.match(html, /File this/)

  const filtered = api.__internals.buildModel({ entries: [pdf, doc], query: 'notes', width: 700, now: NOW })
  assert.equal(filtered.entries.length, 1)
  assert.equal(filtered.entries[0].name, 'notes.docx')
  const noResults = serialize(api.__internals.buildView(
    api.__internals.buildModel({ entries: [pdf], query: 'zzz', width: 700, now: NOW }),
  ))
  assert.match(noResults, /data-dfl-empty-state="no-results"/)
  assert.match(noResults, /No files match that search/)
})

test('a name with a space is quoted so the reference token does not stop early', async () => {
  const api = await loadClient()
  const reference = api.__internals.buildReference({ name: 'Q3 review.pdf' })
  assert.equal(reference, '@"library/Q3 review.pdf"')
  assert.match(reference, /^@"library\/[^/]+"$/)
  assert.equal(api.__internals.buildReference({ name: 'pixel.png' }), '@library/pixel.png')
  assert.equal(api.__internals.buildReference({ name: 'report.' }), '@"library/report."')

  const home = await makeHome()
  try {
    await mkdir(join(home, 'workspace', 'library'), { recursive: true })
    const relative = reference.slice(2, -1)
    await writeFile(join(home, 'workspace', relative), 'readable')
    const { readFile } = await import('node:fs/promises')
    assert.equal(await readFile(join(home, 'workspace', relative), 'utf8'), 'readable')
  } finally {
    await cleanup(home)
  }
})

test('use in chat emits one composer text insertion with a trailing space', async () => {
  const api = await loadClient()
  const emitted = []
  const fakeScope = {
    bail(name, request) {
      emitted.push({ name, request })
      return name === 'slash/input-insert-text' && typeof request.text === 'string'
    },
  }
  const fakeCtx = {
    effect: fn => fn(),
    sidebarRightTabs: { register: () => () => undefined },
    slots: { inject: (_name, fn) => fn(), register: () => () => undefined },
    sessions: { scope: () => fakeScope },
    conversation: { input: { for: () => ({ state: { getSnapshot: () => ({ draft: 'hello ', draftRev: 7 }) }, focus: () => {} }) } },
  }
  api.apply(fakeCtx)
  const result = api.__internals.insertReference('session-1', '@library/Q3 review.pdf')
  assert.equal(result.ok, true)
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0].name, 'slash/input-insert-text')
  assert.equal(emitted[0].request.text, '@library/Q3 review.pdf ')
  assert.deepEqual(emitted[0].request.span, { start: 6, end: 6, draftRev: 7 })
})

test('a failing composer insertion is reported instead of pretending success', async () => {
  const api = await loadClient()
  const fakeCtx = {
    effect: fn => fn(),
    sidebarRightTabs: { register: () => () => undefined },
    slots: { inject: (_name, fn) => fn(), register: () => () => undefined },
    sessions: { scope: () => ({ bail: () => false }) },
    conversation: { input: { for: () => ({ state: { getSnapshot: () => ({ draft: '', draftRev: 1 }) } }) } },
  }
  api.apply(fakeCtx)
  const result = api.__internals.insertReference('session-1', '@library/x.pdf')
  assert.equal(result.ok, false)
  assert.match(result.error, /rejected/)
})

test('the stylesheet is responsive at 768px and has no fixed-width or remote asset assumption', async () => {
  const api = await loadClient()
  const css = api.__internals.CSS
  assert.match(css, /@media \(max-width:768px\)/)
  assert.match(css, /@container \(max-width:520px\)/)
  assert.match(css, /min-width:0/)
  assert.match(css, /height:100%/)
  assert.doesNotMatch(css, /[{;\s]width:\s*768px/)
  assert.doesNotMatch(css, /https?:\/\//)
  assert.doesNotMatch(css, /position:\s*fixed/)
  assert.match(css, /prefers-reduced-motion/)
})

test('a prefixed deployment builds same-origin URLs under the prefix', async () => {
  const api = await loadClient()
  const previous = globalThis.document
  globalThis.document = { baseURI: 'https://example.test/dsh/' }
  try {
    assert.equal(api.__internals.apiUrl('index'), '/dsh/plugins/dsh-file-library/index')
    assert.equal(api.__internals.appRoot(), '/dsh/')
    assert.equal(
      api.__internals.pdfjsAssetUrl('pdf.worker.min.mjs'),
      `https://example.test/dsh/plugins/dsh-file-library/vendor/pdfjs/${api.__internals.PDFJS_VERSION}/pdf.worker.min.mjs`,
    )
  } finally {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  }
})

test('the header defaults to this workspace and offers the all-files switch', async () => {
  const api = await loadClient()
  const model = api.__internals.buildModel({ entries: [entry({})], totalAll: 5, width: 900, now: NOW })
  assert.equal(model.scope, 'workspace')
  assert.equal(model.totalAll, 5)
  const html = serialize(api.__internals.buildView(model))
  assert.match(html, /data-dfl-scope="workspace"/)
  assert.match(html, /data-dfl-scope="all"/)
  assert.match(html, /class="dfl-scope-btn is-active" aria-pressed data-dfl-scope="workspace">This workspace/)
  assert.match(html, /class="dfl-scope-btn" data-dfl-scope="all">All files/)
  assert.match(html, /1 of 5 files/)
  assert.match(html, /data-dfl-total-all="5"/)

  const wide = api.__internals.buildModel({ entries: [entry({})], totalAll: 5, scope: 'all', width: 900, now: NOW })
  assert.equal(wide.scope, 'all')
  const allHtml = serialize(api.__internals.buildView(wide))
  assert.match(allHtml, /class="dfl-scope-btn" data-dfl-scope="workspace">This workspace/)
  assert.match(allHtml, /class="dfl-scope-btn is-active" aria-pressed data-dfl-scope="all">All files/)
})

test('an empty workspace view offers the all-files escape hatch', async () => {
  const api = await loadClient()
  const model = api.__internals.buildModel({ entries: [], totalAll: 4, width: 700, now: NOW })
  const html = serialize(api.__internals.buildView(model))
  assert.match(html, /data-dfl-empty-state="workspace-empty"/)
  assert.match(html, /No files in this workspace yet/)
  assert.match(html, /data-dfl-switch-scope="all"/)
  assert.match(html, /Show all files/)
  assert.match(html, /holds 4 files sent in other chats/)

  const trulyEmpty = api.__internals.buildModel({ entries: [], totalAll: 0, width: 700, now: NOW })
  assert.match(serialize(api.__internals.buildView(trulyEmpty)), /data-dfl-empty-state="library-empty"/)
})

test('a scope fallback is surfaced instead of silently listing every file', async () => {
  const api = await loadClient()
  const model = api.__internals.buildModel({
    entries: [entry({})], scope: 'all', scopeFallback: 'unknown-session', totalAll: 9, width: 800, now: NOW,
  })
  const html = serialize(api.__internals.buildView(model))
  assert.match(html, /data-dfl-scope-fallback="unknown-session"/)
  assert.match(html, /Showing all files instead — this session has no resolvable workspace\./)
  assert.equal(api.__internals.scopeFallbackText('http-404'), 'Showing all files instead — the host did not return a scoped list.')
})

test('the scope is sent as a name and remembered per chat', async () => {
  const api = await loadClient()
  assert.equal(api.__internals.SCOPE_STORAGE_KEY, 'dsh-file-library:scope')
  assert.equal(api.__internals.scopeStorageKey('session-1'), 'dsh-file-library:scope:session-1')
  assert.equal(api.__internals.indexQuery('session-1', 'workspace'), 'index?sessionId=session-1&scope=workspace&limit=2000')
  assert.equal(api.__internals.indexQuery('a b', 'all'), 'index?sessionId=a%20b&scope=all&limit=2000')
  assert.equal(api.__internals.indexQuery('session-1', null), 'index?sessionId=session-1&scope=workspace&limit=2000')

  assert.equal(api.__internals.readScopePreference('session-1'), 'workspace')
  const map = new Map()
  const store = {
    getItem(key) { return map.get(key) ?? null },
    setItem(key, value) { map.set(key, value) },
    removeItem(key) { map.delete(key) },
  }
  assert.equal(api.__internals.saveScopePreference('session-1', 'all', store), 'all')
  assert.equal(api.__internals.readScopePreference('session-1', store), 'all')
  // A choice in one chat must not widen another chat.
  assert.equal(api.__internals.readScopePreference('session-2', store), 'workspace')
  assert.equal(api.__internals.saveScopePreference('session-1', 'workspace', store), 'workspace')
  assert.equal(api.__internals.readScopePreference('session-1', store), 'workspace')

  // The pre-0.2.3 global key leaked "all" into every chat; it is dropped, not inherited.
  const legacy = {
    map: new Map([['dsh-file-library:scope', 'all']]),
    getItem(key) { return this.map.get(key) ?? null },
    setItem(key, value) { this.map.set(key, value) },
    removeItem(key) { this.map.delete(key) },
  }
  assert.equal(api.__internals.readScopePreference('session-9', legacy), 'workspace')
  assert.equal(legacy.map.has('dsh-file-library:scope'), false)

  const denied = {
    getItem() { throw new Error('denied') },
    setItem() { throw new Error('denied') },
    removeItem() { throw new Error('denied') },
  }
  assert.equal(api.__internals.readScopePreference('session-1', denied), 'workspace')
  assert.equal(api.__internals.saveScopePreference('session-1', 'all', denied), 'all')
})

 test('the import form takes an absolute path and marks an imported row', async () => {
  const api = await loadClient()
  const model = api.__internals.buildModel({
    entries: [entry({ imported: true })], importOpen: true, importPath: 'C:\\Users\\me\\a.pdf', width: 900, now: NOW,
  })
  const html = serialize(api.__internals.buildView(model))
  assert.match(html, /data-dfl-import-form="1"/)
  assert.match(html, /data-dfl-import-path="1"/)
  assert.match(html, /C:\\Users\\me\\a\.pdf/)
  assert.match(html, /data-dfl-imported="1"/)
  const closed = api.__internals.buildModel({ entries: [], width: 900, now: NOW })
  assert.doesNotMatch(serialize(api.__internals.buildView(closed)), /data-dfl-import-form/)
})

test('the all-files view labels rows from other workspaces', async () => {
  const api = await loadClient()
  const own = entry({ sha256: 'b'.repeat(64), state: 'in-workspace', inWorkspace: true })
  const foreign = entry({ sha256: 'c'.repeat(64), state: 'global', inWorkspace: false })
  const model = api.__internals.buildModel({
    entries: [own, foreign], scope: 'all', totalAll: 9, width: 900, now: NOW,
  })
  assert.equal(model.foreignCount, 1)
  const html = serialize(api.__internals.buildView(model))
  assert.match(html, /1 from other workspaces/)
  assert.match(html, /data-dfl-foreign="1"/)
  assert.match(html, /Other workspace/)
})

 test('a type chip with no rows explains that only sent files are indexed', async () => {
  const api = await loadClient()
  const model = api.__internals.buildModel({ entries: [], totalAll: 4, kind: 'pdf', width: 800, now: NOW })
  const html = serialize(api.__internals.buildView(model))
  assert.match(html, /data-dfl-empty-state="kind-empty"/)
  assert.match(html, /No PDF files in this view/)
  assert.match(html, /not stored as an attachment/)
})
test('a preview-eligible row says Preview beside a forced-download link, while an ineligible row says Download', async () => {
  const api = await loadClient()
  const sha = 'd'.repeat(64)
  assert.equal(api.__internals.objectUrl(sha), `/plugins/dsh-file-library/object/${sha}`)
  assert.equal(api.__internals.downloadUrl(sha), `/plugins/dsh-file-library/object/${sha}?download=1`)
  const pdf = entry({ sha256: sha })
  const html = serialize(api.__internals.buildView(api.__internals.buildModel({
    entries: [pdf], width: 900, now: NOW, previewAvailable: true,
  })))
  assert.match(html, new RegExp(`<button type="button" class="dfl-open" data-dfl-open="${sha}" data-dfl-action="preview"`))
  assert.match(html, />Preview</)
  assert.match(html, new RegExp(`<a class="dfl-download" href="/plugins/dsh-file-library/object/${sha}\\?download=1" download="" data-dfl-download="${sha}"`))
  assert.match(html, />Download</)
  assert.match(html, /temporary copy is prepared outside the workspace/)
  assert.match(html, /“Preview” opens a temporary copy in DSH’s built-in viewer; “Download” saves the original/)
  assert.doesNotMatch(html, /“Open”|>Open<|new tab|pop-up|popup/i)

  // Office, text and spreadsheet rows are Preview-capable only when the host says so.
  for (const sample of [
    entry({ sha256: 'e'.repeat(64), name: 'notes.docx', kind: 'doc', ext: 'docx' }),
    entry({ sha256: '1'.repeat(64), name: 'sheet.xlsx', kind: 'xlsx', ext: 'xlsx' }),
    entry({ sha256: '2'.repeat(64), name: 'readme.md', kind: 'doc', ext: 'md' }),
  ]) {
    const markup = serialize(api.__internals.buildView(api.__internals.buildModel({
      entries: [sample], width: 900, now: NOW, previewAvailable: true,
    })))
    assert.match(markup, /data-dfl-action="preview"[^>]*>Preview</)
  }

  // Unsupported and oversized rows: Download only, pointing at the forced form.
  for (const reason of ['unsupported-format', 'exceeds-viewer-limit', 'exceeds-cache-limit']) {
    const sample = entry({ sha256: 'f'.repeat(64), name: 'photo.avif', kind: 'image', ext: 'avif', mediaType: 'image/avif', preview: { supported: false, reason } })
    const markup = serialize(api.__internals.buildView(api.__internals.buildModel({
      entries: [sample], width: 900, now: NOW, previewAvailable: true,
    })))
    assert.match(markup, /<a class="dfl-open" href="\/plugins\/dsh-file-library\/object\/ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff\?download=1" download="" data-dfl-open="ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" data-dfl-action="download"/)
    assert.match(markup, />Download</)
    assert.doesNotMatch(markup, />Preview<|data-dfl-download=|data-dfl-action="preview"/)
  }
})

test('a missing row is marked and its Open and Use actions are disabled', async () => {
  const api = await loadClient()
  const gone = entry({ sha256: 'f'.repeat(64), state: 'missing' })
  const html = serialize(api.__internals.buildView(api.__internals.buildModel({
    entries: [gone], width: 900, now: NOW,
  })))
  assert.match(html, /data-dfl-state="missing"/)
  assert.match(html, /data-dfl-missing="1"/)
  assert.match(html, /Missing · bytes are gone/)
  assert.match(html, /data-dfl-open="ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"[^>]*disabled/)
})

test('a truncated scan shows the coverage banner, with counts when known', async () => {
  const api = await loadClient()
  assert.equal(
    api.__internals.coverageText({ truncated: true, sessionsSeen: 70, sessionsFound: 120 }),
    'The index covers 70 of 120 sessions.',
  )
  assert.equal(
    api.__internals.coverageText({ truncated: true }),
    'Some sessions were not indexed because of scan limits.',
  )
  const html = serialize(api.__internals.buildView(api.__internals.buildModel({
    entries: [entry({})], width: 900, now: NOW,
    coverage: { truncated: true, sessionsSeen: 70, sessionsFound: 120 },
  })))
  assert.match(html, /data-dfl-coverage="truncated"/)
  assert.match(html, /The index covers 70 of 120 sessions\./)

  const quiet = serialize(api.__internals.buildView(api.__internals.buildModel({
    entries: [entry({})], width: 900, now: NOW,
    coverage: { truncated: false, sessionsSeen: 120, sessionsFound: 120 },
  })))
  assert.doesNotMatch(quiet, /data-dfl-coverage/)
})

test('a building index shows the indexing state, and a stale rebuild shows Updating', async () => {
  const api = await loadClient()
  const building = api.__internals.buildModel({
    entries: [], refreshing: true, indexState: 'building', width: 700, now: NOW,
  })
  assert.equal(building.refreshing, true)
  assert.equal(building.loading, true)
  const coldHtml = serialize(api.__internals.buildView(building))
  assert.match(coldHtml, /Indexing files…/)
  assert.doesNotMatch(coldHtml, /data-dfl-empty-state="library-empty"/)

  const stale = api.__internals.buildModel({
    entries: [entry({})], refreshing: true, indexState: 'ready', width: 700, now: NOW,
  })
  assert.equal(stale.loading, false, 'existing rows stay visible during a background rebuild')
  const staleHtml = serialize(api.__internals.buildView(stale))
  assert.match(staleHtml, /Updating…/)
  assert.match(staleHtml, /Q3 review\.pdf/)
})

const tick = () => new Promise(resolve => setImmediate(resolve))

function deferred() {
  let resolve
  let reject
  const promise = new Promise((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

/** Exercise the production PDF-thumbnail scheduler with a controllable renderer. */
function thumbnailHarness(api, options = {}) {
  const calls = []
  const revoked = []
  let nextUrl = 0
  const loader = api.__internals.createPdfThumbnailLoader({
    render(sha, signal) {
      const pending = deferred()
      calls.push({ sha, signal, resolve: pending.resolve, reject: pending.reject })
      return pending.promise
    },
    createObjectURL: () => `blob:dfl/test-${++nextUrl}`,
    revokeObjectURL: url => revoked.push(url),
    ...options,
  })
  return { loader, calls, revoked }
}

test('PDF thumbnails follow the vendored build and keep a small bounded cache by default', async () => {
  const api = await loadClient()
  const internals = api.__internals
  const vendored = (await readFile(new URL('../lib/vendor/pdfjs/VERSION', import.meta.url), 'utf8')).trim()
  assert.equal(internals.PDFJS_VERSION, vendored)
  assert.equal(internals.PDF_THUMB_WIDTH / internals.PDF_THUMB_HEIGHT, 4 / 3)
  assert.equal(internals.PDF_THUMB_MAX_SOURCE_BYTES, 32 * 1024 * 1024)
  assert.equal(internals.PDF_THUMB_CACHE_ENTRIES, 24)
  assert.equal(internals.PDF_THUMB_CACHE_BYTES, 12 * 1024 * 1024)
  assert.equal(internals.PDF_THUMB_CONCURRENCY, 2)
  assert.equal(internals.PDF_THUMB_RENDER_TIMEOUT_MS, 15000)
  assert.equal(
    internals.pdfjsAssetUrl('pdf.worker.min.mjs'),
    '/plugins/dsh-file-library/vendor/pdfjs/6.5.438/pdf.worker.min.mjs',
  )
})

test('a PDF thumbnail view keeps its type fallback until a rendered image is ready', async () => {
  const api = await loadClient()
  const pdf = entry({ sha256: 'b'.repeat(64) })
  const loading = serialize(api.__internals.pdfThumbnailView(pdf, { status: 'rendering' }))
  assert.match(loading, /data-dfl-thumb-state="rendering"/)
  assert.match(loading, />PDF</)
  assert.doesNotMatch(loading, /<img\b/)

  const ready = serialize(api.__internals.pdfThumbnailView(pdf, { status: 'ready', url: 'blob:dsh/thumb-1' }))
  assert.match(ready, /data-dfl-thumb-state="ready"/)
  assert.match(ready, /<img class="dfl-thumb-img dfl-pdf-thumb-img" src="blob:dsh\/thumb-1" alt="" decoding="async" data-dfl-pdf-thumbnail="bbbb/)
  assert.match(ready, />PDF</, 'the fallback stays underneath the image')

  const failed = serialize(api.__internals.pdfThumbnailView(pdf, { status: 'failed' }))
  assert.match(failed, /data-dfl-thumb-state="failed"/)
  assert.doesNotMatch(failed, /<img\b/)
  assert.match(failed, />PDF</)
})

test('only ordinary PDF rows inside the source-byte budget are eligible for thumbnails', async () => {
  const api = await loadClient()
  const canRender = api.__internals.canRenderPdfThumbnail
  assert.equal(canRender(entry({})), true)
  assert.equal(canRender(entry({ bytes: api.__internals.PDF_THUMB_MAX_SOURCE_BYTES })), true)
  assert.equal(canRender(entry({ bytes: api.__internals.PDF_THUMB_MAX_SOURCE_BYTES + 1 })), false)
  assert.equal(canRender(entry({ bytes: 'not a size' })), false)
  assert.equal(canRender(entry({ kind: 'doc' })), false)
  assert.equal(canRender(entry({ state: 'missing' })), false)
  assert.equal(canRender(entry({ sha256: '../not-a-sha' })), false)
  assert.equal(canRender(null), false)
})

test('the PDF thumbnail queue renders at most two jobs at once and delivers each result', async () => {
  const api = await loadClient()
  const h = thumbnailHarness(api, { concurrency: 2 })
  const seenA = []
  const seenB = []
  const seenC = []
  const unsubscribeA = h.loader.subscribe('a', state => seenA.push(state))
  h.loader.subscribe('b', state => seenB.push(state))
  h.loader.subscribe('c', state => seenC.push(state))

  assert.deepEqual(h.calls.map(call => call.sha), ['a', 'b'], 'the third card waits for a slot')
  assert.deepEqual(seenA.map(state => state.status), ['queued', 'rendering'])
  assert.deepEqual(seenB.map(state => state.status), ['queued', 'rendering'])
  assert.deepEqual(seenC.map(state => state.status), ['queued'])
  assert.deepEqual(h.loader.stats(), { entries: 0, bytes: 0, active: 2, queued: 1, failed: 0, shas: [] })

  h.calls[0].resolve({ size: 100 })
  await tick()
  assert.deepEqual(seenA.at(-1), { status: 'ready', url: 'blob:dfl/test-1' })
  assert.deepEqual(h.calls.map(call => call.sha), ['a', 'b', 'c'], 'resolving a starts the queued job')
  assert.deepEqual(seenC.map(state => state.status), ['queued', 'rendering'])
  assert.equal(h.loader.stats().entries, 1)
  assert.equal(h.loader.stats().active, 2)

  h.calls[1].resolve({ size: 120 })
  h.calls[2].resolve({ size: 130 })
  await tick()
  assert.deepEqual(seenB.at(-1), { status: 'ready', url: 'blob:dfl/test-2' })
  assert.deepEqual(seenC.at(-1), { status: 'ready', url: 'blob:dfl/test-3' })
  assert.deepEqual(h.loader.stats(), { entries: 3, bytes: 350, active: 0, queued: 0, failed: 0, shas: ['a', 'b', 'c'] })
  unsubscribeA()
  assert.equal(h.revoked.length, 0)
})

test('PDF thumbnails are shared per SHA, reused across remounts, and failures stay on the fallback', async () => {
  const api = await loadClient()
  const h = thumbnailHarness(api)
  const first = []
  const second = []
  const unsubscribeFirst = h.loader.subscribe('dup', state => first.push(state))
  const unsubscribeSecond = h.loader.subscribe('dup', state => second.push(state))
  assert.equal(h.calls.length, 1, 'two cards with the same bytes share one render')
  assert.deepEqual(second.map(state => state.status), ['rendering'])

  h.calls[0].resolve({ size: 42 })
  await tick()
  assert.deepEqual(first.at(-1), { status: 'ready', url: 'blob:dfl/test-1' })
  assert.deepEqual(second.at(-1), { status: 'ready', url: 'blob:dfl/test-1' })
  unsubscribeFirst()
  unsubscribeSecond()

  const remounted = []
  h.loader.subscribe('dup', state => remounted.push(state))
  assert.deepEqual(remounted, [{ status: 'ready', url: 'blob:dfl/test-1' }], 'a remount receives the cached thumbnail synchronously')
  assert.equal(h.calls.length, 1, 'a cache hit does not render again')
  assert.deepEqual(h.loader.stats(), { entries: 1, bytes: 42, active: 0, queued: 0, failed: 0, shas: ['dup'] })

  const broken = []
  h.loader.subscribe('broken', state => broken.push(state))
  h.calls[1].reject(new Error('damaged PDF'))
  await tick()
  assert.equal(broken.at(-1).status, 'failed')
  assert.equal(broken.some(state => state.status === 'ready'), false)
  const repeat = []
  h.loader.subscribe('broken', state => repeat.push(state))
  assert.deepEqual(repeat, [{ status: 'failed' }], 'a failed file is remembered without another request')
  assert.equal(h.calls.length, 2)
  assert.equal(h.loader.stats().failed, 1)
})

test('the PDF thumbnail memory cache evicts the least recently used URLs by count and by bytes', async () => {
  const api = await loadClient()
  const h = thumbnailHarness(api, { maxEntries: 2, maxBytes: 1000 })
  const load = async sha => {
    h.loader.subscribe(sha, () => {})
    h.calls.find(call => call.sha === sha).resolve({ size: 10 })
    await tick()
  }
  await load('a')
  await load('b')
  assert.deepEqual(h.loader.stats().shas, ['a', 'b'])
  assert.equal(h.loader.peek('a').url, 'blob:dfl/test-1', 'peeking refreshes a without rendering it')
  await load('c')
  assert.deepEqual(h.loader.stats().shas, ['a', 'c'])
  assert.equal(h.loader.stats().entries, 2)
  assert.equal(h.loader.stats().bytes, 20)
  assert.deepEqual(h.revoked, ['blob:dfl/test-2'], 'the least recently viewed URL is revoked')
  assert.deepEqual(h.loader.peek('b'), { status: 'idle' })
  assert.equal(h.calls.length, 3)

  const byBytes = thumbnailHarness(api, { maxEntries: 24, maxBytes: 25 })
  for (const sha of ['x', 'y', 'z']) {
    byBytes.loader.subscribe(sha, () => {})
    byBytes.calls.find(call => call.sha === sha).resolve({ size: 10 })
    await tick()
  }
  assert.deepEqual(byBytes.loader.stats().shas, ['y', 'z'])
  assert.equal(byBytes.loader.stats().bytes, 20)
  assert.deepEqual(byBytes.revoked, ['blob:dfl/test-1'])
})

test('leaving the viewport cancels queued PDF work and aborts a running render without caching failure', async () => {
  const api = await loadClient()
  const h = thumbnailHarness(api, { concurrency: 1 })
  const statesA = []
  const statesB = []
  const unsubscribeA = h.loader.subscribe('a', state => statesA.push(state))
  const unsubscribeB = h.loader.subscribe('b', state => statesB.push(state))
  assert.deepEqual(h.calls.map(call => call.sha), ['a'])
  assert.deepEqual(statesB.map(state => state.status), ['queued'])

  unsubscribeB()
  assert.deepEqual(h.loader.stats().queued, 0)
  assert.equal(h.calls.length, 1)

  const runningSignal = h.calls[0].signal
  assert.equal(runningSignal.aborted, false)
  unsubscribeA()
  assert.equal(runningSignal.aborted, true, 'the renderer receives an AbortSignal')
  h.calls[0].reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }))
  await tick()
  assert.equal(statesA.some(state => state.status === 'failed'), false)
  assert.equal(statesB.some(state => state.status === 'rendering'), false, 'cancelled queued work never started')
  assert.deepEqual({ active: h.loader.stats().active, queued: h.loader.stats().queued, entries: h.loader.stats().entries, failed: h.loader.stats().failed },
    { active: 0, queued: 0, entries: 0, failed: 0 })

  const retry = []
  h.loader.subscribe('a', state => retry.push(state))
  assert.deepEqual(h.calls.map(call => call.sha), ['a', 'a'], 'returning to the card starts a fresh render')
  assert.deepEqual(retry.map(state => state.status), ['queued', 'rendering'])
  h.calls[1].resolve({ size: 12 })
  await tick()
  assert.equal(retry.at(-1).status, 'ready')
  assert.equal(retry.at(-1).url, 'blob:dfl/test-1')
})

test('a thumbnail larger than the whole cache budget falls back instead of entering the LRU', async () => {
  const api = await loadClient()
  const h = thumbnailHarness(api, { maxBytes: 10 })
  const states = []
  h.loader.subscribe('huge', state => states.push(state))
  h.calls[0].resolve({ size: 11 })
  await tick()
  assert.equal(states.at(-1).status, 'failed')
  assert.deepEqual(h.revoked, [], 'no blob URL was created for an oversized result')
  assert.deepEqual(h.loader.stats(), { entries: 0, bytes: 0, active: 0, queued: 0, failed: 1, shas: [] })
})

test('a stalled PDF render times out, aborts its signal, frees the slot and stays on fallback', async () => {
  const api = await loadClient()
  const h = thumbnailHarness(api, { concurrency: 1, timeoutMs: 20 })
  const statesA = []
  const statesB = []
  h.loader.subscribe('a', state => statesA.push(state))
  h.loader.subscribe('b', state => statesB.push(state))
  assert.deepEqual(h.calls.map(call => call.sha), ['a'])
  const deadline = Date.now() + 1000
  while (h.calls.length < 2 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.deepEqual(h.calls.map(call => call.sha), ['a', 'b'], 'the waiting card takes the freed slot')
  assert.equal(h.calls[0].signal.aborted, true)
  assert.equal(statesA.at(-1).status, 'failed')
  assert.deepEqual(statesB.map(state => state.status), ['queued', 'rendering'])
  assert.equal(h.loader.stats().failed, 1)

  h.calls[1].resolve({ size: 20 })
  await tick()
  assert.equal(statesB.at(-1).status, 'ready')
  assert.equal(statesB.at(-1).url, 'blob:dfl/test-1')

  h.calls[0].resolve({ size: 10 })
  await tick()
  assert.equal(h.loader.peek('a').status, 'failed', 'a late result after timeout is ignored')
  assert.equal(h.loader.stats().entries, 1, 'only the successful b thumbnail is cached')
  assert.deepEqual(h.loader.stats(), { entries: 1, bytes: 20, active: 0, queued: 0, failed: 1, shas: ['b'] })
})

function previewHarness(api, options = {}) {
  const events = []
  const errors = []
  const requests = []
  const opened = []
  let pending = null
  const controller = api.__internals.createPreviewController({
    getSessionId: () => options.sessionId ?? 'session-current',
    getOpenResource: options.getOpenResource ?? (() => (address, opts) => { opened.push({ address, options: opts }) }),
    prepare(sha256, sessionId) {
      requests.push({ sha256, sessionId })
      if (pending !== null) return pending
      if (options.prepareError !== undefined) return Promise.reject(options.prepareError)
      if (options.prepare !== undefined) return options.prepare(sha256, sessionId)
      return Promise.resolve({ ok: true, address: `dsh-resource://file/session/${sessionId}/C:/cache/previews/key/Q3%20review.pdf`, alias: 'Q3 review.pdf', expiresAt: '2026-12-20T20:00:00.000Z' })
    },
    onPrepareChange: (sha, busy) => events.push({ sha, busy }),
    onError: (target, message) => errors.push({ target, message }),
  })
  return { controller, events, errors, requests, opened, setPending: value => { pending = value } }
}

test('clicking Preview never calls window.open: it prepares then opens the returned address as the built-in text type for the current session', async () => {
  const api = await loadClient()
  const h = previewHarness(api)
  const pdf = entry({})
  let windowOpenCalls = 0
  const previousWindow = globalThis.window
  globalThis.window = { open() { windowOpenCalls += 1; throw new Error('window.open must not be called') } }
  try {
    const result = await h.controller.preview(pdf)
    assert.equal(result.ok, true)
    assert.equal(windowOpenCalls, 0)
    assert.equal(h.requests.length, 1)
    assert.deepEqual(h.requests[0], { sha256: pdf.sha256, sessionId: 'session-current' })
    assert.equal(h.opened.length, 1)
    assert.equal(h.opened[0].address, 'dsh-resource://file/session/session-current/C:/cache/previews/key/Q3%20review.pdf')
    assert.deepEqual(h.opened[0].options, { kind: 'text' })
    assert.deepEqual(h.events, [{ sha: pdf.sha256, busy: true }, { sha: pdf.sha256, busy: false }])
    assert.equal(h.errors.length, 0)
    assert.equal(h.controller.isPreparing(pdf.sha256), false)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /window\.open\s*\(/)
  assert.doesNotMatch(source, /blocked the new tab|allow pop-ups|new tab|pop-up/i)
  assert.doesNotMatch(source, /target\s*:\s*['"]_blank['"]|_blank['"],\s*['"]noopener/)
})

test('repeated clicks while preparing are suppressed and only one preparation and handoff happen', async () => {
  const api = await loadClient()
  const pending = deferred()
  const h = previewHarness(api)
  h.setPending(pending.promise)
  const pdf = entry({})
  const first = h.controller.preview(pdf)
  const second = h.controller.preview(pdf)
  const third = h.controller.preview(pdf)
  assert.deepEqual(await second, { ok: false, skipped: true })
  assert.deepEqual(await third, { ok: false, skipped: true })
  assert.equal(h.requests.length, 1, 'suppressed clicks do not start another POST')
  assert.equal(h.controller.isPreparing(pdf.sha256), true)
  assert.deepEqual(h.events, [{ sha: pdf.sha256, busy: true }])
  pending.resolve({ ok: true, address: 'dsh-resource://file/session/session-current/C:/cache/previews/key/Q3%20review.pdf', alias: 'Q3 review.pdf' })
  const result = await first
  assert.equal(result.ok, true)
  assert.equal(h.opened.length, 1)
  assert.deepEqual(h.events, [{ sha: pdf.sha256, busy: true }, { sha: pdf.sha256, busy: false }])
  assert.equal(h.controller.isPreparing(pdf.sha256), false)

  // After settlement the same row can be requested again.
  h.setPending(null)
  const again = await h.controller.preview(pdf)
  assert.equal(again.ok, true)
  assert.equal(h.requests.length, 2)
  assert.equal(h.opened.length, 2)
})

test('a host failure produces a concise status, clears preparing, and leaves Download and File this usable', async () => {
  const api = await loadClient()
  for (const [error, expected] of [
    [Object.assign(new Error('The original bytes are missing from this host.'), { status: 404, code: 'missing-bytes' }), /Could not preview Q3 review\.pdf: the original bytes are missing or changed\. You can still download the original\./],
    [Object.assign(new Error('This format is not supported by the built-in preview.'), { status: 415, code: 'unsupported-format' }), /this format is not supported by the built-in preview/],
    [Object.assign(new Error('the file is too large'), { status: 413, code: 'too-large' }), /the file is too large to preview/],
    [Object.assign(new Error('server exploded at C:\\secret\\path'), { status: 500 }), /server exploded at C:\\secret\\path/],
    [new Error('fetch failed'), /fetch failed/],
  ]) {
    const h = previewHarness(api, { prepareError: error })
    const pdf = entry({})
    const result = await h.controller.preview(pdf)
    assert.equal(result.ok, false)
    assert.equal(h.opened.length, 0)
    assert.equal(h.controller.isPreparing(pdf.sha256), false)
    assert.equal(h.errors.length, 1)
    assert.match(h.errors[0].message, expected)
    assert.ok(h.errors[0].message.length < 260, 'status text stays bounded')
    assert.deepEqual(h.events, [{ sha: pdf.sha256, busy: true }, { sha: pdf.sha256, busy: false }])
    // The row state is unchanged: Preview/Download and selection actions still render.
    const model = api.__internals.buildModel({
      entries: [pdf], selected: [pdf.sha256], toast: h.errors[0].message, width: 900, now: NOW, previewAvailable: true,
    })
    const html = serialize(api.__internals.buildView(model))
    assert.match(html, new RegExp(`data-dfl-download="${pdf.sha256}"`))
    assert.match(html, /href="\/plugins\/dsh-file-library\/object\/[a-f0-9]{64}\?download=1"/)
    assert.match(html, />File this</)
    assert.match(html, />Use in chat</)
    assert.match(html, />Preview</)
    assert.match(html, /Could not preview Q3 review\.pdf/)
  }
})

test('the preparing state disables only that row’s Preview control and restores it after settlement', async () => {
  const api = await loadClient()
  const pdf = entry({})
  const other = entry({ sha256: '9'.repeat(64), name: 'other.pdf' })
  const model = api.__internals.buildModel({
    entries: [pdf, other], width: 900, now: NOW, previewAvailable: true, preparingPreviews: [pdf.sha256],
  })
  const html = serialize(api.__internals.buildView(model))
  assert.match(html, new RegExp(`data-dfl-open="${pdf.sha256}" data-dfl-action="preview" data-dfl-preparing="1" aria-busy="true"[^>]*disabled`))
  assert.match(html, />Preparing…</)
  assert.match(html, new RegExp(`data-dfl-download="${pdf.sha256}"`), 'Download stays available while preparing')
  assert.match(html, new RegExp(`<button type="button" class="dfl-open" data-dfl-open="${other.sha256}" data-dfl-action="preview" data-dfl-preparing="0" aria-busy="false"[^>]*>Preview</button>`))
})

test('missing rows stay disabled, and removing the built-in text type removes the Preview affordance', async () => {
  const api = await loadClient()
  const sha = 'f'.repeat(64)
  const gone = entry({ sha256: sha, state: 'missing', preview: { supported: false, reason: 'missing' } })
  const missingHtml = serialize(api.__internals.buildView(api.__internals.buildModel({
    entries: [gone], width: 900, now: NOW, previewAvailable: true,
  })))
  assert.match(missingHtml, /data-dfl-state="missing"/)
  assert.match(missingHtml, /Missing · bytes are gone/)
  assert.match(missingHtml, /<button type="button" class="dfl-open" data-dfl-open="ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" data-dfl-action="download" title="The bytes are missing from this host" disabled>Download<\/button>/)
  assert.doesNotMatch(missingHtml, /href="\/plugins\/dsh-file-library\/object\//, 'a missing row offers no download link')
  assert.doesNotMatch(missingHtml, /data-dfl-download=|data-dfl-action="preview"/)

  // Built-in text type unregistered/unavailable: eligible rows become Download only.
  const pdf = entry({})
  const noType = serialize(api.__internals.buildView(api.__internals.buildModel({
    entries: [pdf], width: 900, now: NOW, previewAvailable: false,
  })))
  assert.doesNotMatch(noType, />Preview<|data-dfl-action="preview"|data-dfl-download=/)
  assert.match(noType, /<a class="dfl-open" href="\/plugins\/dsh-file-library\/object\/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\?download=1" download="" data-dfl-open="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" data-dfl-action="download"/)
  assert.match(noType, />Download</)
})

test('capability detection requires the installed built-in text type and a public right-sidebar opener', async () => {
  const api = await loadClient()
  const detect = api.__internals.builtinPreviewAvailable
  const builtin = { id: '@deepseek-ai/dsh-client-ui-sidebar-documentpreview', kind: 'text', priority: 'fallback' }
  const base = () => ({ sidebarRightTabs: { get: kind => kind === 'text' ? builtin : undefined }, sidebarRight: { openResource() {} } })
  assert.equal(detect(base()), true)
  assert.equal(detect({ sidebarRightTabs: { get: () => undefined }, sidebarRight: { openResource() {} } }), false, 'type absent')
  assert.equal(detect({ sidebarRightTabs: { get: () => ({ id: 'someone/else', kind: 'text', priority: 'extension' }) }, sidebarRight: { openResource() {} } }), false, 'foreign type shadows text')
  assert.equal(detect({ sidebarRightTabs: { get: () => builtin }, sidebarRight: {} }), false, 'no public opener')
  assert.equal(detect({ sidebarRightTabs: {}, sidebarRight: {} }), false)
  assert.equal(detect({ sidebarRightTabs: { get() { throw new Error('gone') } }, sidebarRight: { openResource() {} } }), false)
  assert.equal(detect(undefined), false)

  // The controller checks availability before and after the await.
  const h = previewHarness(api, { getOpenResource: () => undefined })
  const result = await h.controller.preview(entry({}))
  assert.equal(result.ok, false)
  assert.equal(h.requests.length, 0, 'no host work when the viewer is unavailable')
  assert.match(h.errors[0].message, /the built-in preview is unavailable in this DSH version/)

  let available = true
  const later = deferred()
  const h2 = previewHarness(api, { getOpenResource: () => available ? (address, opts) => { h2.opened.push({ address, options: opts }) } : undefined })
  h2.setPending(later.promise)
  const first = h2.controller.preview(entry({}))
  assert.equal(h2.requests.length, 1)
  // The built-in type disappears while the host is preparing the copy.
  available = false
  later.resolve({ ok: true, address: 'dsh-resource://file/session/session-current/C:/cache/previews/key/Q3%20review.pdf' })
  const lateResult = await first
  assert.equal(lateResult.ok, false)
  assert.equal(h2.opened.length, 0, 'no handoff after the type was removed')
  assert.match(h2.errors[0].message, /the built-in preview is unavailable in this DSH version/)
  assert.equal(h2.controller.isPreparing('a'.repeat(64)), false)
})

test('a session switch during preparation fails gracefully instead of opening in another session', async () => {
  const api = await loadClient()
  const pending = deferred()
  const h = previewHarness(api, {
    getOpenResource: () => (address, options) => {
      if (h.sessionId !== 'session-current') throw Object.assign(new Error('moved'), { code: 'session-changed' })
      h.opened.push({ address, options })
    },
  })
  h.sessionId = 'session-current'
  h.setPending(pending.promise)
  const first = h.controller.preview(entry({}))
  h.sessionId = 'session-other'
  pending.resolve({ ok: true, address: 'dsh-resource://file/session/session-current/C:/cache/previews/key/Q3%20review.pdf' })
  const result = await first
  assert.equal(result.ok, false)
  assert.equal(h.opened.length, 0)
  assert.match(h.errors[0].message, /no longer on screen; open the library again and retry/)
  assert.equal(h.controller.isPreparing('a'.repeat(64)), false)
})

test('the public opener refuses to open on a different mounted session and passes the explicit built-in kind', async () => {
  const api = await loadClient()
  let mounted = 'session-current'
  const opened = []
  const fakeCtx = {
    effect: fn => fn(),
    sidebarRightTabs: {
      get: () => ({ id: api.__internals.BUILTIN_PREVIEW_ID, kind: 'text' }),
      register: () => () => undefined,
      subscribe: () => () => undefined,
    },
    sidebarRight: {
      mounted: { getSnapshot: () => mounted },
      openResource: (address, options) => opened.push({ address, options }),
    },
    slots: { inject: (_name, fn) => fn(), register: () => () => undefined },
    sessions: { scope: () => undefined },
    conversation: { input: { for: () => ({ state: { getSnapshot: () => ({ draft: '', draftRev: 1 }) } }) } },
  }
  api.apply(fakeCtx)
  const opener = api.__internals.builtinPreviewOpener('session-current')
  assert.equal(typeof opener, 'function')
  opener('dsh-resource://file/session/session-current/C:/cache/previews/key/a.pdf', { kind: 'text' })
  assert.deepEqual(opened, [{ address: 'dsh-resource://file/session/session-current/C:/cache/previews/key/a.pdf', options: { kind: 'text' } }])
  mounted = 'session-other'
  assert.throws(() => opener('dsh-resource://file/session/session-current/C:/cache/previews/key/a.pdf', { kind: 'text' }), error => error.code === 'session-changed')
  assert.equal(opened.length, 1)
})
