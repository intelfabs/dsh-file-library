import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { DEFAULT_LIMITS } from '../lib/indexer.js'
import { createFiler } from '../lib/filing.js'
import { createLibrary } from '../lib/library.js'
import { createPinStore, PinStoreError, PINS_FILE, sortPinnedFirst } from '../lib/pins.js'
import { createRoutes } from '../lib/routes.js'
import { createWorkspaceResolver } from '../lib/sessions.js'
import { createToolDefinitions } from '../lib/tools.js'
import { cleanup, loadClient, makeHome, serialize, startRouteServer, writeObject, writeSession } from './helpers.mjs'

const A = 'a'.repeat(64)
const B = 'b'.repeat(64)
const SESSION_A = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
const SESSION_B = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb'
const T0 = '2026-12-17T02:00:00.000Z'

test('pin store persists pins idempotently, serializes concurrent writes, and reloads', async () => {
  const home = await makeHome()
  const stateDir = join(home, 'pin-state')
  try {
    const clock = { value: Date.parse(T0) }
    const store = createPinStore({ home, stateDir, now: () => new Date(clock.value) })
    await store.load()
    assert.equal(store.get(A), undefined)

    const first = await store.setPinned(A, true)
    assert.deepEqual(first, { sha: A, pinned: true, pinnedAt: T0 })
    clock.value += 5000
    const repeated = await store.setPinned(A, true)
    assert.deepEqual(repeated, first, 'pinning twice keeps the original timestamp')

    const secondAt = new Date(clock.value).toISOString()
    assert.deepEqual(await store.setPinned(B, true), { sha: B, pinned: true, pinnedAt: secondAt })
    await Promise.all([store.setPinned(A, true), store.setPinned(B, true), store.setPinned(A, true)])

    const onDisk = JSON.parse(await readFile(join(stateDir, PINS_FILE), 'utf8'))
    assert.equal(onDisk.version, 1)
    assert.deepEqual(onDisk.pins, [
      { sha: A, pinnedAt: T0 },
      { sha: B, pinnedAt: secondAt },
    ])
    assert.deepEqual(await readdir(stateDir), [PINS_FILE], 'atomic writes leave no temporary files')

    clock.value += 1000
    const reopened = createPinStore({ home, stateDir, now: () => new Date(clock.value) })
    await reopened.load()
    assert.equal(reopened.get(A), T0)
    assert.equal(reopened.get(B), secondAt)

    assert.deepEqual(await reopened.setPinned(A, false), { sha: A, pinned: false, pinnedAt: null })
    assert.deepEqual(await reopened.setPinned(A, false), { sha: A, pinned: false, pinnedAt: null })
    const afterUnpin = JSON.parse(await readFile(join(stateDir, PINS_FILE), 'utf8'))
    assert.deepEqual(afterUnpin.pins, [{ sha: B, pinnedAt: secondAt }])

    clock.value += 1000
    const repinnedAt = new Date(clock.value).toISOString()
    assert.deepEqual(await reopened.setPinned(A, true), { sha: A, pinned: true, pinnedAt: repinnedAt })
  } finally {
    await cleanup(home)
  }
})

test('a corrupt or unsupported pin file fails closed and is never overwritten', async () => {
  const home = await makeHome()
  const stateDir = join(home, 'pin-state')
  const filePath = join(stateDir, PINS_FILE)
  try {
    await mkdir(stateDir, { recursive: true })
    const cases = [
      '{broken',
      JSON.stringify({ version: 2, pins: [] }),
      JSON.stringify({ version: 1, pins: [{ sha: 'not-a-sha', pinnedAt: T0 }] }),
      JSON.stringify({ version: 1, pins: [{ sha: A, pinnedAt: 'not-a-date' }] }),
      JSON.stringify({ version: 1, pins: [{ sha: A, pinnedAt: T0 }, { sha: A, pinnedAt: T0 }] }),
    ]
    for (const raw of cases) {
      await writeFile(filePath, raw)
      const store = createPinStore({ home, stateDir })
      await assert.rejects(() => store.load(), error => error instanceof PinStoreError && error.code === 'PINS_CORRUPT')
      await assert.rejects(store.setPinned(B, true), error => error instanceof PinStoreError && error.code === 'PINS_CORRUPT')
      assert.equal(await readFile(filePath, 'utf8'), raw, 'the damaged bytes are left for the user to repair')
    }
  } finally {
    await cleanup(home)
  }
})

function indexEntry(overrides = {}) {
  return {
    sha256: A,
    name: 'Q3 review.pdf',
    mediaType: 'application/pdf',
    bytes: 2048,
    sentAt: 1_800_000_000_000,
    sessionId: 'session-1',
    sessionTitle: 'Quarterly reports',
    kind: 'pdf',
    ext: 'pdf',
    occurrences: 1,
    filed: false,
    tags: [],
    pinned: false,
    pinnedAt: null,
    ...overrides,
  }
}

test('client shows a dedicated Pinned section first with an always-visible accessible toggle', async () => {
  const api = await loadClient()
  const pinned = indexEntry({ sha256: A, name: 'Important contract.pdf', pinned: true, pinnedAt: '2026-12-17T02:00:00.000Z' })
  const ordinary = indexEntry({ sha256: B, name: 'Ordinary notes.pdf' })
  const html = serialize(api.__internals.buildView(api.__internals.buildModel({
    entries: [ordinary, pinned], width: 900, view: 'grid', now: 1_800_000_000_000,
  })))

  assert.match(html, /data-dfl-pinned-section="1"/)
  assert.match(html, /aria-label="Pinned files"/)
  assert.match(html, /data-dfl-pinned-count="1">1</)
  assert.match(html, /data-dfl-other-section="1"/)
  assert.match(html, /data-dfl-pinned-label="1">Pinned</)
  const pinnedHead = html.indexOf('data-dfl-pinned-section')
  const pinnedCard = html.indexOf('data-dfl-sha="' + A + '"')
  const otherHead = html.indexOf('data-dfl-other-section')
  const ordinaryCard = html.indexOf('data-dfl-sha="' + B + '"')
  assert.ok(pinnedHead >= 0 && pinnedHead < pinnedCard && pinnedCard < otherHead && otherHead < ordinaryCard)

  const buttons = [...html.matchAll(/<button[^>]*data-dfl-pin="[a-f0-9]+"[^>]*>/g)].map(match => match[0])
  assert.equal(buttons.length, 2)
  const pinnedButton = buttons.find(button => button.includes('data-dfl-pin="' + A + '"'))
  const ordinaryButton = buttons.find(button => button.includes('data-dfl-pin="' + B + '"'))
  assert.match(pinnedButton, /class="dfl-pin-btn is-pinned"/)
  assert.match(pinnedButton, /aria-label="Unpin Important contract\.pdf"/)
  assert.match(pinnedButton, /aria-pressed="true"/)
  assert.doesNotMatch(pinnedButton, /disabled/)
  assert.match(ordinaryButton, /class="dfl-pin-btn"/)
  assert.match(ordinaryButton, /aria-label="Pin Ordinary notes\.pdf"/)
  assert.match(ordinaryButton, /aria-pressed="false"/)
  assert.doesNotMatch(ordinaryButton, /data-dfl-pin-pending="1"/)
  assert.doesNotMatch(ordinaryButton, /disabled/)
  assert.match(html, /<svg[^>]*class="dfl-pin-glyph"/)
  assert.match(api.__internals.CSS, /\.dfl-pin-btn\{/)
  assert.match(api.__internals.CSS, /\.dfl-card\.is-pinned\{/)
  assert.match(api.__internals.CSS, /\.dfl-pinned-label\{/)
  assert.doesNotMatch(api.__internals.CSS, /\.dfl-pin-btn\{[^}]*opacity:0/)
})

test('client sorts newest pins first, preserves ordinary order, and keeps search/type filters working', async () => {
  const api = await loadClient()
  const olderUnpinned = indexEntry({ sha256: '1'.repeat(64), name: 'first ordinary.pdf', kind: 'pdf', ext: 'pdf' })
  const olderPinned = indexEntry({ sha256: '2'.repeat(64), name: 'shared report old.pdf', kind: 'pdf', ext: 'pdf', pinned: true, pinnedAt: '2026-12-17T01:00:00.000Z' })
  const newerUnpinned = indexEntry({ sha256: '3'.repeat(64), name: 'second ordinary.pdf', kind: 'pdf', ext: 'pdf' })
  const newerPinned = indexEntry({ sha256: '4'.repeat(64), name: 'shared report new.pdf', kind: 'doc', ext: 'docx', pinned: true, pinnedAt: '2026-12-17T03:00:00.000Z' })
  const sorted = api.__internals.sortPinnedFirst([olderUnpinned, olderPinned, newerUnpinned, newerPinned])
  assert.deepEqual(sorted.map(entry => entry.name), ['shared report new.pdf', 'shared report old.pdf', 'first ordinary.pdf', 'second ordinary.pdf'])
  assert.deepEqual([olderUnpinned, olderPinned, newerUnpinned, newerPinned].map(entry => entry.name), ['first ordinary.pdf', 'shared report old.pdf', 'second ordinary.pdf', 'shared report new.pdf'], 'sorting does not mutate the input')

  const searched = api.__internals.buildModel({ entries: [olderUnpinned, olderPinned, newerUnpinned, newerPinned], query: 'shared report', kind: 'all' })
  assert.deepEqual(searched.entries.map(entry => entry.name), ['shared report new.pdf', 'shared report old.pdf'])
  const docsOnly = api.__internals.buildModel({ entries: [olderUnpinned, olderPinned, newerUnpinned, newerPinned], query: 'shared report', kind: 'doc' })
  assert.deepEqual(docsOnly.entries.map(entry => entry.name), ['shared report new.pdf'])
  const unmatched = api.__internals.buildModel({ entries: [olderUnpinned, olderPinned], query: 'does not exist', kind: 'all' })
  assert.equal(unmatched.entries.length, 0)
})

test('client pin rank restores ordinary position after unpin and rollback', async () => {
  const api = await loadClient()
  const rows = [
    { sha256: '1'.repeat(64), name: 'pinned newest', pinned: true, pinnedAt: '2026-12-17T03:00:00.000Z', _order: 1 },
    { sha256: '2'.repeat(64), name: 'pinned older', pinned: true, pinnedAt: '2026-12-17T02:00:00.000Z', _order: 2 },
    { sha256: '3'.repeat(64), name: 'ordinary first', pinned: false, pinnedAt: null, _order: 0 },
    { sha256: '4'.repeat(64), name: 'ordinary second', pinned: false, pinnedAt: null, _order: 3 },
  ]
  assert.deepEqual(api.__internals.sortPinnedFirst(rows).map(entry => entry.name), ['pinned newest', 'pinned older', 'ordinary first', 'ordinary second'])
  const afterUnpin = rows.map(entry => entry.name === 'pinned older' ? { ...entry, pinned: false, pinnedAt: null } : entry)
  assert.deepEqual(api.__internals.sortPinnedFirst(afterUnpin).map(entry => entry.name), ['pinned newest', 'ordinary first', 'pinned older', 'ordinary second'])
  const optimistic = rows.map(entry => entry.name === 'ordinary second' ? { ...entry, pinned: true, pinnedAt: '2026-12-17T04:00:00.000Z' } : entry)
  assert.deepEqual(api.__internals.sortPinnedFirst(optimistic).map(entry => entry.name), ['ordinary second', 'pinned newest', 'pinned older', 'ordinary first'])
  assert.deepEqual(api.__internals.sortPinnedFirst(rows).map(entry => entry.name), ['pinned newest', 'pinned older', 'ordinary first', 'ordinary second'])
})

test('client disables only a pending pin and degrades explicitly when pin storage is unavailable', async () => {
  const api = await loadClient()
  const first = indexEntry({ sha256: A, name: 'First.pdf' })
  const second = indexEntry({ sha256: B, name: 'Second.pdf' })
  const pendingHtml = serialize(api.__internals.buildView(api.__internals.buildModel({
    entries: [first, second], pendingPins: [A], width: 800, now: 1_800_000_000_000,
  })))
  const pendingButton = pendingHtml.match(new RegExp('<button[^>]*data-dfl-pin="' + A + '"[^>]*>'))?.[0]
  assert.ok(pendingButton)
  assert.match(pendingButton, /data-dfl-pin-pending="1"/)
  assert.match(pendingButton, /disabled/)
  const otherButton = pendingHtml.match(new RegExp('<button[^>]*data-dfl-pin="' + B + '"[^>]*>'))?.[0]
  assert.ok(otherButton)
  assert.doesNotMatch(otherButton, /disabled/)

  assert.equal(api.__internals.CSS.includes('.dfl-pin-warning'), true)
  const warning = 'Saved pins are damaged; pin changes are disabled until the file is repaired.'
  const degraded = serialize(api.__internals.buildView(api.__internals.buildModel({
    entries: [first, second], pinsAvailable: false, pinsError: warning, width: 800, now: 1_800_000_000_000,
  })))
  assert.match(degraded, /data-dfl-pin-warning="1"/)
  assert.ok(degraded.includes(warning))
  const degradedButtons = [...degraded.matchAll(/<button[^>]*data-dfl-pin="[a-f0-9]+"[^>]*>/g)].map(match => match[0])
  assert.equal(degradedButtons.length, 2)
  for (const button of degradedButtons) assert.match(button, /disabled/)
})

async function setupPinRoutes(options = {}) {
  const home = await makeHome()
  const workspaceA = join(home, 'workspace-a')
  const workspaceB = join(home, 'workspace-b')
  await mkdir(workspaceA, { recursive: true })
  await mkdir(workspaceB, { recursive: true })
  const base = 1_800_000_000_000
  const aOld = await writeObject(home, Buffer.from('%PDF-1.7 oldest pinned candidate'))
  const aNew = await writeObject(home, Buffer.from('%PDF-1.7 newest in workspace A'))
  const bMid = await writeObject(home, Buffer.from('%PDF-1.7 middle in workspace B'))
  await writeSession(home, {
    workspaceDir: '--a--', sessionId: SESSION_A, cwd: workspaceA, title: 'Workspace A',
    messages: [
      { time: base, name: 'a-old.pdf', mime: 'application/pdf', bytes: aOld.bytes, sha: aOld.sha },
      { time: base + 2000, name: 'a-new.pdf', mime: 'application/pdf', bytes: aNew.bytes, sha: aNew.sha },
    ],
  })
  await writeSession(home, {
    workspaceDir: '--b--', sessionId: SESSION_B, cwd: workspaceB, title: 'Workspace B',
    messages: [{ time: base + 1000, name: 'b-mid.pdf', mime: 'application/pdf', bytes: bMid.bytes, sha: bMid.sha }],
  })
  const cacheDir = join(home, 'cache')
  const limits = { ...DEFAULT_LIMITS, ...(options.limits ?? {}) }
  const library = createLibrary({ home, cacheDir, limits })
  await library.init({ background: false })
  const filer = createFiler({ home, limits })
  const resolveWorkspace = createWorkspaceResolver({ home, library })
  const stateDir = join(home, 'pin-state')
  if (options.corrupt === true) {
    await mkdir(stateDir, { recursive: true })
    await writeFile(join(stateDir, PINS_FILE), '{not json')
  }
  const clock = { value: Date.parse(T0) }
  const pins = createPinStore({ home, stateDir, now: () => new Date(clock.value) })
  const routes = createRoutes({ library, filer, pins, resolveWorkspace, cacheDir, limits })
  const server = await startRouteServer(routes.handle)
  return { home, workspaceA, workspaceB, aOld, aNew, bMid, cacheDir, stateDir, library, filer, pins, resolveWorkspace, routes, server, clock, limits }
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

async function indexFor(server, query) {
  const response = await get(server, '/plugins/dsh-file-library/index?' + query)
  assert.equal(response.status, 200)
  return response.json()
}

test('POST /pin persists through reindex, orders pinned first before the limit, and keeps shortcuts visible across workspace scope', async () => {
  const ctx = await setupPinRoutes()
  const base = '/plugins/dsh-file-library'
  try {
    const before = await indexFor(ctx.server, 'sessionId=' + SESSION_A)
    assert.equal(before.pinsAvailable, true)
    assert.equal(before.entries.some(entry => entry.pinned === true), false)
    assert.deepEqual(before.entries.map(entry => entry.name), ['a-new.pdf', 'a-old.pdf'])
    assert.deepEqual(before.entries.map(entry => entry.recencyRank), [0, 2])

    const pinPath = base + '/pin'
    const pinnedResponse = await post(ctx.server, pinPath, { sha: ctx.aOld.sha, pinned: true })
    assert.equal(pinnedResponse.status, 200)
    const pinnedBody = await pinnedResponse.json()
    assert.deepEqual(pinnedBody, { ok: true, sha: ctx.aOld.sha, pinned: true, pinnedAt: T0 })

    ctx.clock.value += 5000
    const repeated = await (await post(ctx.server, pinPath, { sha: ctx.aOld.sha, pinned: true })).json()
    assert.equal(repeated.pinnedAt, T0, 'repeating a pin keeps its timestamp and position')

    const workspaceA = await indexFor(ctx.server, 'sessionId=' + SESSION_A)
    assert.deepEqual(workspaceA.entries.map(entry => entry.name), ['a-old.pdf', 'a-new.pdf'])
    assert.equal(workspaceA.entries[0].pinned, true)
    assert.equal(workspaceA.entries[0].pinnedAt, T0)
    assert.equal(workspaceA.entries[1].pinned, false)
    assert.equal(workspaceA.entries[1].pinnedAt, null)
    assert.equal(workspaceA.entries[0].recencyRank, 2)

    const allB = await indexFor(ctx.server, 'sessionId=' + SESSION_B + '&scope=all')
    assert.deepEqual(allB.entries.map(entry => entry.name), ['a-old.pdf', 'a-new.pdf', 'b-mid.pdf'])
    const workspaceB = await indexFor(ctx.server, 'sessionId=' + SESSION_B)
    assert.deepEqual(workspaceB.entries.map(entry => entry.name), ['a-old.pdf', 'b-mid.pdf'], 'a host-wide shortcut stays visible in another workspace')
    assert.equal(workspaceB.entries[0].pinned, true)
    assert.equal(workspaceB.entries[0].inWorkspace, false)
    assert.equal(workspaceB.entries[0].state, 'global')
    assert.equal(workspaceB.entries[1].inWorkspace, true)

    const listed = createToolDefinitions({ library: ctx.library, filer: ctx.filer, pins: ctx.pins, resolveWorkspace: ctx.resolveWorkspace })[0]
    const execA = { agent: { session: { id: SESSION_A, header: { cwd: ctx.workspaceA } } } }
    const execB = { agent: { session: { id: SESSION_B, header: { cwd: ctx.workspaceB } } } }
    const workspaceBTool = await listed.execute({ limit: 10 }, execB)
    assert.equal(workspaceBTool.scope, 'workspace')
    assert.equal(workspaceBTool.total, 2)
    assert.equal(workspaceBTool.count, 2)
    assert.deepEqual(workspaceBTool.entries.map(entry => entry.name), ['a-old.pdf', 'b-mid.pdf'], 'the agent sees the same host-wide pinned shortcut in another workspace')
    assert.equal(workspaceBTool.entries[0].pinned, true)
    assert.equal(workspaceBTool.entries[0].pinnedAt, T0)
    assert.equal(workspaceBTool.entries[0].state, 'global')
    assert.equal(workspaceBTool.entries[1].pinned, false)
    assert.equal(workspaceBTool.entries[1].state, 'in-workspace')
    const workspaceATool = await listed.execute({}, execA)
    assert.equal(workspaceATool.scope, 'workspace')
    assert.equal(workspaceATool.total, 2)
    assert.deepEqual(workspaceATool.entries.map(entry => entry.name), ['a-old.pdf', 'a-new.pdf'])

    const limited = await indexFor(ctx.server, 'sessionId=' + SESSION_A + '&limit=1')
    assert.equal(limited.entries.length, 1)
    assert.equal(limited.entries[0].sha256, ctx.aOld.sha, 'an old pin is sorted before the response is capped')

    const toolRows = await listed.execute({ scope: 'all', limit: 2 }, execA)
    assert.equal(toolRows.pinsAvailable, true)
    assert.equal(toolRows.total, 3)
    assert.equal(toolRows.count, 2)
    assert.deepEqual(toolRows.entries.map(entry => entry.name), ['a-old.pdf', 'a-new.pdf'])
    assert.deepEqual({ pinned: toolRows.entries[0].pinned, pinnedAt: toolRows.entries[0].pinnedAt }, { pinned: true, pinnedAt: T0 })
    assert.deepEqual({ pinned: toolRows.entries[1].pinned, pinnedAt: toolRows.entries[1].pinnedAt }, { pinned: false, pinnedAt: null })

    const reindexed = await post(ctx.server, base + '/reindex', {})
    assert.equal(reindexed.status, 200)
    const afterReindex = await indexFor(ctx.server, 'sessionId=' + SESSION_A)
    assert.deepEqual(afterReindex.entries.map(entry => entry.name), ['a-old.pdf', 'a-new.pdf'])
    assert.equal(afterReindex.entries[0].pinned, true)
    assert.match(await readFile(join(ctx.stateDir, PINS_FILE), 'utf8'), new RegExp(ctx.aOld.sha))

    await assert.rejects(stat(join(ctx.workspaceA, 'library')), error => error.code === 'ENOENT')
    await assert.rejects(stat(join(ctx.workspaceB, 'library')), error => error.code === 'ENOENT')

    const reloaded = createPinStore({ home: ctx.home, stateDir: ctx.stateDir })
    await reloaded.load()
    assert.equal(reloaded.get(ctx.aOld.sha), T0)

    const unpinnedResponse = await post(ctx.server, pinPath, { sha: ctx.aOld.sha, pinned: false })
    assert.equal(unpinnedResponse.status, 200)
    assert.deepEqual(await unpinnedResponse.json(), { ok: true, sha: ctx.aOld.sha, pinned: false, pinnedAt: null })
    const afterUnpinB = await indexFor(ctx.server, 'sessionId=' + SESSION_B)
    assert.deepEqual(afterUnpinB.entries.map(entry => entry.name), ['b-mid.pdf'], 'unpinning a foreign shortcut removes it from workspace scope')
    const afterUnpinToolB = await listed.execute({ limit: 10 }, execB)
    assert.equal(afterUnpinToolB.total, 1)
    assert.deepEqual(afterUnpinToolB.entries.map(entry => entry.name), ['b-mid.pdf'], 'unpinning restores strict workspace scope for the agent too')
    assert.equal(afterUnpinToolB.entries[0].pinned, false)
    const afterUnpinToolA = await listed.execute({}, execA)
    assert.deepEqual(afterUnpinToolA.entries.map(entry => entry.name), ['a-new.pdf', 'a-old.pdf'], 'an ordinary row returns to recency order for the agent as well')
    assert.equal(afterUnpinToolA.entries.every(entry => entry.pinned === false), true)
    const afterUnpinAll = await indexFor(ctx.server, 'sessionId=' + SESSION_B + '&scope=all')
    assert.deepEqual(afterUnpinAll.entries.map(entry => entry.name), ['a-new.pdf', 'b-mid.pdf', 'a-old.pdf'], 'unpinning restores the original recency order')
    assert.equal(afterUnpinAll.entries.every(entry => entry.pinned === false && entry.pinnedAt === null), true)

    const pinFile = join(ctx.stateDir, PINS_FILE)
    const rawAfterValid = await readFile(pinFile, 'utf8')
    assert.equal((await post(ctx.server, pinPath, { sha: 'not-a-sha', pinned: true })).status, 400)
    assert.equal((await post(ctx.server, pinPath, { sha: ctx.aOld.sha })).status, 400)
    assert.equal((await post(ctx.server, pinPath, { sha: ctx.aOld.sha, pinned: 'yes' })).status, 400)
    assert.equal((await post(ctx.server, pinPath, { sha: 'c'.repeat(64), pinned: true })).status, 404)
    assert.equal((await post(ctx.server, pinPath, { sha: ctx.aOld.sha, pinned: true }, { 'Content-Type': 'text/plain' })).status, 415)
    assert.equal((await post(ctx.server, pinPath, { sha: ctx.aOld.sha, pinned: true, padding: 'x'.repeat(70 * 1024) })).status, 413)
    assert.equal((await get(ctx.server, pinPath)).status, 405)
    assert.equal((await post(ctx.server, pinPath, { sha: ctx.aOld.sha, pinned: true }, { 'sec-fetch-site': 'cross-site' })).status, 403)
    assert.equal(await readFile(pinFile, 'utf8'), rawAfterValid, 'rejected requests never alter saved pins')
  } finally {
    await ctx.server.close()
    await cleanup(ctx.home)
  }
})

test('pin-first ordering and workspace shortcuts consider the whole index beyond the response page size', async () => {
  // The page size is deliberately one while the index holds three files: the
  // oldest pin must still be found before either the HTTP or agent page cap.
  const ctx = await setupPinRoutes({ limits: { maxIndexEntries: 1, maxObjects: 50 } })
  const base = '/plugins/dsh-file-library'
  try {
    assert.equal(ctx.library.all().length, 3)
    assert.equal(ctx.limits.maxIndexEntries, 1)
    assert.equal((await post(ctx.server, base + '/pin', { sha: ctx.aOld.sha, pinned: true })).status, 200)

    const workspacePage = await indexFor(ctx.server, 'sessionId=' + SESSION_A + '&limit=1')
    assert.equal(workspacePage.entries.length, 1)
    assert.deepEqual(workspacePage.entries.map(entry => entry.name), ['a-old.pdf'])
    assert.equal(workspacePage.entries[0].pinned, true)

    const allPage = await indexFor(ctx.server, 'sessionId=' + SESSION_B + '&scope=all&limit=1')
    assert.equal(allPage.entries.length, 1)
    assert.equal(allPage.entries[0].sha256, ctx.aOld.sha)
    assert.equal(allPage.totalAll, 3)

    const listed = createToolDefinitions({ library: ctx.library, filer: ctx.filer, pins: ctx.pins, resolveWorkspace: ctx.resolveWorkspace })[0]
    const execB = { agent: { session: { id: SESSION_B, header: { cwd: ctx.workspaceB } } } }
    const workspaceTool = await listed.execute({ limit: 1 }, execB)
    assert.equal(workspaceTool.scope, 'workspace')
    assert.equal(workspaceTool.count, 1)
    assert.equal(workspaceTool.total, 2)
    assert.equal(workspaceTool.entries[0].sha256, ctx.aOld.sha, 'the foreign pinned shortcut is returned before the local newer file')
    assert.equal(workspaceTool.entries[0].pinned, true)
    assert.equal(workspaceTool.entries[0].state, 'global')

    const allTool = await listed.execute({ scope: 'all', limit: 1 }, execB)
    assert.equal(allTool.count, 1)
    assert.equal(allTool.total, 3)
    assert.equal(allTool.entries[0].sha256, ctx.aOld.sha)
  } finally {
    await ctx.server.close()
    await cleanup(ctx.home)
  }
})

test('a damaged pin file leaves browsing usable, reports the problem, and refuses writes without overwriting it', async () => {
  const ctx = await setupPinRoutes({ corrupt: true })
  const base = '/plugins/dsh-file-library'
  try {
    const raw = await readFile(join(ctx.stateDir, PINS_FILE), 'utf8')
    const listed = await indexFor(ctx.server, 'sessionId=' + SESSION_A)
    assert.equal(listed.count, 2)
    assert.equal(listed.pinsAvailable, false)
    assert.match(listed.pinsError, /damaged/)
    assert.deepEqual(listed.entries.map(entry => entry.name), ['a-new.pdf', 'a-old.pdf'])
    assert.equal(listed.entries.every(entry => entry.pinned === false && entry.pinnedAt === null), true)

    const write = await post(ctx.server, base + '/pin', { sha: ctx.aOld.sha, pinned: true })
    assert.equal(write.status, 503)
    assert.match((await write.json()).error, /were not changed/)
    assert.equal(await readFile(join(ctx.stateDir, PINS_FILE), 'utf8'), raw)

    const listedTool = createToolDefinitions({ library: ctx.library, filer: ctx.filer, pins: ctx.pins, resolveWorkspace: ctx.resolveWorkspace })[0]
    const toolRows = await listedTool.execute({ scope: 'all' }, { agent: { session: { id: SESSION_A, header: { cwd: ctx.workspaceA } } } })
    assert.equal(toolRows.pinsAvailable, false)
    assert.equal(toolRows.entries.every(entry => entry.pinned === false && entry.pinnedAt === null), true)
  } finally {
    await ctx.server.close()
    await cleanup(ctx.home)
  }
})
