import assert from 'node:assert/strict'
import { mkdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { buildIndex, DEFAULT_LIMITS } from '../lib/indexer.js'
import { createLibrary } from '../lib/library.js'
import { createRoutes } from '../lib/routes.js'
import { createToolDefinitions } from '../lib/tools.js'
import { atomicWrite } from '../lib/util.js'
import { cleanup, makeHome, startRouteServer, writeObject, writeSession } from './helpers.mjs'

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const SID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

async function waitFor(predicate, tries = 200) {
  for (let index = 0; index < tries; index += 1) {
    if (predicate()) return true
    await delay(10)
  }
  return predicate()
}

/**
 * One synthetic session plus an optional gate. 'first' stalls the setup build;
 * 'later' stalls every rebuild. The gate is released explicitly by the test,
 * so "did not wait" is proven without a timing guess.
 */
async function fixture({ gate = '', spyWrites = false } = {}) {
  const home = await makeHome()
  const workspace = join(home, 'workspace')
  await mkdir(workspace, { recursive: true })
  const first = await writeObject(home, Buffer.from('first attachment'))
  await writeSession(home, {
    sessionId: SID, cwd: workspace, title: 'Async fixture',
    messages: [{ name: 'first.pdf', mime: 'application/pdf', bytes: first.bytes, sha: first.sha }],
  })
  let calls = 0
  let writes = 0
  let release
  const held = new Promise(resolve => { release = resolve })
  const options = { home, cacheDir: join(home, 'cache') }
  if (gate !== '') {
    options.buildIndex = async input => {
      calls += 1
      const result = await buildIndex(input)
      if ((gate === 'first' && calls === 1) || (gate === 'later' && calls > 1)) await held
      return result
    }
  }
  if (spyWrites) {
    options.atomicWrite = async (path, data) => { writes += 1; return atomicWrite(path, data) }
  }
  const library = createLibrary(options)
  return {
    home, workspace, first, library,
    calls: () => calls,
    writes: () => writes,
    release: () => release(),
  }
}

function routesFor(ctx, limits = DEFAULT_LIMITS) {
  return createRoutes({
    library: ctx.library, filer: {}, resolveWorkspace: async () => undefined,
    cacheDir: join(ctx.home, 'cache'), limits,
  })
}

function indexGet(server) {
  return fetch(server.url('/plugins/dsh-file-library/index?scope=all'), {
    headers: { 'sec-fetch-site': 'same-origin' },
  })
}

test('a stale read serves current rows without waiting for a slow rebuild', async () => {
  const ctx = await fixture({ gate: 'later' })
  let server
  try {
    await ctx.library.init({ background: false })
    assert.equal(ctx.library.status().state, 'ready')
    assert.equal(ctx.library.status().count, 1)

    const late = await writeObject(ctx.home, Buffer.from('second attachment'))
    await writeSession(ctx.home, {
      sessionId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      cwd: ctx.workspace, title: 'Late arrival',
      messages: [{ name: 'second.pdf', mime: 'application/pdf', bytes: late.bytes, sha: late.sha }],
    })
    server = await startRouteServer(routesFor(ctx, { ...DEFAULT_LIMITS, autoReindexMs: -1 }).handle)

    const response = await indexGet(server)
    const body = await response.json()
    assert.equal(response.status, 200)
    assert.equal(body.count, 1, 'the rows already in memory are served now')
    assert.equal(body.refreshing, true)
    assert.equal(ctx.calls(), 2, 'the stalled rebuild has started, but the read did not wait for it')
    assert.equal(ctx.library.status().count, 1, 'the held build has not applied its rows yet')

    ctx.release()
    assert.equal(await waitFor(() => ctx.library.status().count === 2 && ctx.library.status().refreshing === false), true)
  } finally {
    if (server !== undefined) await server.close()
    await cleanup(ctx.home)
  }
})

test('a cold start answers immediately with state building and refreshing true', async () => {
  const ctx = await fixture({ gate: 'first' })
  let server
  try {
    const status = await ctx.library.init({ background: true })
    assert.equal(status.state, 'building')
    assert.equal(status.refreshing, true)
    assert.equal(status.count, 0)

    server = await startRouteServer(routesFor(ctx).handle)
    const response = await indexGet(server)
    const body = await response.json()
    assert.equal(response.status, 200)
    assert.equal(body.state, 'building')
    assert.equal(body.refreshing, true)
    assert.equal(body.entries.length, 0)

    ctx.release()
    // Rows become readable when apply() lands; the cache write finishes just
    // after that. Wait for the whole rebuild to settle before removing its home.
    assert.equal(await waitFor(() => ctx.library.status().state === 'ready' && ctx.library.status().refreshing === false), true)
    assert.equal(ctx.library.status().count, 1)
  } finally {
    if (server !== undefined) await server.close()
    await cleanup(ctx.home)
  }
})

test('a no-op warm rebuild decodes no logs and does not rewrite the cache', async () => {
  const ctx = await fixture({ spyWrites: true })
  try {
    await ctx.library.init({ background: false })
    assert.equal(ctx.writes(), 1)
    const before = await stat(ctx.library.cacheFilePath())
    const generatedAt = ctx.library.status().generatedAt

    const result = await ctx.library.rebuild()
    assert.equal(result.ok, true)
    assert.equal(ctx.library.status().stats.logsDecoded, 0)
    assert.equal(ctx.library.status().stats.logsReused, 1)
    assert.equal(ctx.writes(), 1, 'an unchanged index must not rewrite the cache')
    assert.equal((await stat(ctx.library.cacheFilePath())).mtimeMs, before.mtimeMs)
    assert.ok(ctx.library.status().generatedAt >= generatedAt, 'generatedAt still advances in memory')

    let warmWrites = 0
    const warm = createLibrary({
      home: ctx.home, cacheDir: join(ctx.home, 'cache'),
      atomicWrite: async (path, data) => { warmWrites += 1; return atomicWrite(path, data) },
    })
    await warm.init({ background: false })
    await warm.rebuild()
    assert.equal(warmWrites, 0, 'a warm start knows what is already on disk')
  } finally {
    await cleanup(ctx.home)
  }
})

test('failed background rebuilds respect the backoff', async () => {
  const home = await makeHome()
  let attempts = 0
  const library = createLibrary({
    home, cacheDir: join(home, 'cache'), rebuildBackoffMs: 80,
    buildIndex: async () => { attempts += 1; throw new Error('scan exploded') },
  })
  try {
    const first = await library.rebuild({ background: true })
    assert.equal(first.ok, false)
    assert.match(first.error, /scan exploded/)
    assert.equal(attempts, 1)

    const second = await library.rebuild({ background: true })
    assert.equal(second.skipped, true)
    assert.equal(attempts, 1, 'a stale read inside the window must not retry')
    assert.equal(library.status().error, 'scan exploded')

    await delay(120)
    const third = await library.rebuild({ background: true })
    assert.equal(third.ok, false)
    assert.equal(attempts, 2, 'the retry happens after the window')

    const explicit = await library.rebuild()
    assert.equal(explicit.ok, false)
    assert.equal(attempts, 3, 'an explicit rebuild is never held back by the backoff')
  } finally {
    await cleanup(home)
  }
})

test('agent tools report a building index instead of waiting on a cold scan', async () => {
  const ctx = await fixture({ gate: 'first' })
  try {
    const [list, read, use] = createToolDefinitions({
      library: ctx.library, filer: {}, resolveWorkspace: async () => undefined,
    })
    const listed = await list.execute({})
    assert.equal(listed.state, 'building')
    assert.equal(listed.refreshing, true)
    assert.match(listed.message, /still building/)
    assert.deepEqual(listed.entries, [])

    const readResult = await read.execute({ nameOrSha: 'first.pdf' })
    assert.match(readResult.message, /still building/)
    const useResult = await use.execute({ nameOrSha: 'first.pdf' })
    assert.match(useResult.message, /still building/)

    ctx.release()
    assert.equal(await waitFor(() => ctx.library.status().state === 'ready' && ctx.library.status().refreshing === false), true)
  } finally {
    await cleanup(ctx.home)
  }
})
