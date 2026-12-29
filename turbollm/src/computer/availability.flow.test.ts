// When Computer is offered, which model and browser a run uses, and who may call it.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { Deps } from '../deps'
import { click, finish, type FakeBrowsers } from '../test-support/tests/computer-fakes'
import { createHarness, fakeManager, type Harness, RAW_KEY } from '../test-support/tests/computer-harness'
import { loadComputer } from '../test-support/tests/computer-load'

const CONTROL_REQUESTS: [string, string, unknown?][] = [
  ['POST', '/runs', { task: 'x' }],
  ['POST', '/runs/r1/stop'],
  ['POST', '/runs/r1/requests/q1', { action: 'allow' }],
  ['DELETE', '/runs/r1'],
  ['DELETE', '/runs'],
  ['DELETE', '/browser-data'],
]

test('CU-C-001.2 with the setting off every request to start or control a run is refused and no browser starts', async () => {
  const h = await createHarness({ enabled: false })
  for (const [method, path, body] of [...CONTROL_REQUESTS, ['GET', ''] as [string, string], ['GET', '/runs'] as [string, string]]) {
    const res = await h.api(method, path, body)
    assert.equal(res.status, 403, `${method} ${path}`)
    assert.equal(res.body.error.code, 'computer_disabled', `${method} ${path}`)
  }
  assert.equal(h.browsers.launched.length, 0)
})

test('CU-C-001.3 another device cannot change the setting, and the host can', async () => {
  const h = await createHarness({ enabled: false })
  const setting = () => (h.store.read().daemon.experimental as { computer?: boolean }).computer
  const remote = await h.send('PATCH', '/api/v1/settings', { experimental: { computer: true } }, { remote: true, key: RAW_KEY })
  assert.equal(remote.status, 403, remote.text)
  assert.equal(setting(), false)
  h.store.update((c) => { c.daemon.lanBind = false })
  const host = await h.send('PATCH', '/api/v1/settings', { experimental: { computer: true } })
  assert.equal(host.status, 200, host.text)
  assert.equal(setting(), true)
})

// ── The model, through the real adapter over Manager, scanner and callChatUpstream ─────────────────────────────

interface Library {
  loaded?: { key: string; embedding?: boolean; jev?: boolean; vision?: boolean }
  linked?: boolean
}

/** The daemon's model services, recording every load, stop and engine request. */
function modelDeps(library: Library) {
  const changes: string[] = []
  let holds = 0
  const loaded = library.loaded
  const status = loaded
    ? { state: 'running', model: { key: loaded.key, name: loaded.key, ctx: 8192, vision: !!loaded.vision } }
    : { state: 'stopped', model: null }
  const manager = fakeManager(status, loaded ? 'http://primary.invalid' : null, {
    hold: () => { holds++; return () => { holds-- } },
    start: () => { changes.push('start') },
    stop: () => { changes.push('stop') },
  })
  const linkedModel = library.linked ? [{ id: 'rig/qwen', name: 'qwen', linkId: 'l1' }] : []
  const deps = {
    manager,
    scanner: { get: (key: string) => (loaded && key === loaded.key ? { ...loaded, vision: !!loaded.vision, embedding: !!loaded.embedding } : undefined), list: () => [] },
    modelRouter: { resolveRemoteTarget: () => undefined },
    remoteCatalog: { list: () => linkedModel, modelOn: () => linkedModel[0] },
  }
  return { deps, changes, holds: () => holds }
}

async function withModel(library: Library): Promise<Harness & { changes: string[]; holds: () => number }> {
  const fake = modelDeps(library)
  const h = await createHarness({
    deps: fake.deps,
    ports: async (deps: Deps) => ({ model: (await loadComputer('agent-model')).createAgentModel(deps) }),
  })
  return Object.assign(h, { changes: fake.changes, holds: fake.holds })
}

async function assertNoModel(library: Library): Promise<void> {
  const h = await withModel(library)
  const overview = await h.overview()
  assert.equal(overview.startAvailable, false)
  assert.deepEqual(overview.texts, ['no-model'])
  const res = await h.api('POST', '/runs', { task: 'x' })
  assert.equal(res.status, 409)
  assert.equal(res.body.error.code, 'no_model')
  assert.equal(h.browsers.launched.length, 0)
  assert.deepEqual(h.changes, [])
}

test('CU-C-003.1 with no model loaded on the Models page Start is unavailable and no-model is shown', async () => {
  await assertNoModel({})
})

test('CU-C-003.4 with a primary model that cannot chat Start is unavailable and no-model is shown', async () => {
  await assertNoModel({ loaded: { key: 'nomic-embed', embedding: true } })
  await assertNoModel({ loaded: { key: 'jev-classifier', jev: true } })
})

test('CU-C-003.2 with only a linked machine\'s model available a run cannot start', async () => {
  await assertNoModel({ linked: true })
})

/** Answers the engine's chat route with a finish call, recording every address asked. */
function stubEngine(t: TestContext, first?: { name: string; arguments: string }): string[] {
  const asked: string[] = []
  const calls = first ? [first] : []
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    asked.push(String(input instanceof Request ? input.url : input))
    const message = { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: calls.shift() ?? { name: 'finish', arguments: '{"answer":"ok"}' } }] }
    return new Response(JSON.stringify({ choices: [{ message, finish_reason: 'tool_calls' }] }), { headers: { 'Content-Type': 'application/json' } })
  })
  return asked
}

test('CU-C-003.5 with several models loaded the run uses the primary one', async (t) => {
  const asked = stubEngine(t)
  const h = await withModel({ loaded: { key: 'primary-model' }, linked: true })
  await h.state(await h.start(), 'finished')
  assert.deepEqual(asked, ['http://primary.invalid/v1/chat/completions'])
})

test('CU-C-003.3 starting a run causes no model load or switch', async (t) => {
  stubEngine(t)
  const h = await withModel({ loaded: { key: 'primary-model' } })
  await h.state(await h.start(), 'finished')
  assert.deepEqual(h.changes, [])
})

test('CU-C-013.2 the run holds the loaded model while it waits, so it is not unloaded for being idle', async (t) => {
  stubEngine(t, { name: 'click', arguments: '{"ref":"e2"}' })
  const h = await withModel({ loaded: { key: 'primary-model' } })
  const id = await h.start()
  const request = await h.pending(id)
  h.clock.advance(5 * 3_600_000)
  assert.equal(h.holds(), 1)
  await h.answer(id, request.id, 'allow')
  await h.state(id, 'finished')
  assert.equal(h.holds(), 0)
})

test('CU-C-004.1 with a non-vision model loaded no-vision is shown and Start stays available', async () => {
  const h = await createHarness()
  const overview = await h.overview()
  assert.equal(overview.startAvailable, true)
  assert.deepEqual(overview.texts, ['no-vision'])
})

// ── The browser and its profile ────────────────────────────────────────────────────────────────────────────────

test('CU-L-001.1 without a desktop the overview and start refuse without launching a browser', async () => {
  const h = await createHarness({ ports: () => ({ desktopAvailable: () => false }) })
  assert.equal((await h.overview()).startAvailable, false)
  assert.deepEqual((await h.overview()).texts, ['no-desktop'])
  const res = await h.api('POST', '/runs', { task: 'x' })
  assert.equal(res.status, 409)
  assert.equal(res.body.error.code, 'no_desktop')
  assert.equal(h.browsers.launched.length, 0)
})

test('CU-C-006.1 with no supported browser installed Start is unavailable and no-browser is shown', async () => {
  const h = await createHarness({ ids: [] })
  h.model.model = { key: 'm', name: 'M', chat: true, vision: true }
  const overview = await h.overview()
  assert.equal(overview.startAvailable, false)
  assert.deepEqual(overview.texts, ['no-browser'])
  const res = await h.api('POST', '/runs', { task: 'x' })
  assert.equal(res.body.error.code, 'no_browser')
})

test('CU-C-006.3 no browser is downloaded, with none installed or during a run', async (t) => {
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    requests.push(String(input))
    throw new Error('no network in tests')
  })
  const none = await createHarness({ ids: [] })
  assert.equal((await none.api('POST', '/runs', { task: 'x' })).status, 409)
  assert.equal(none.browsers.launched.length, 0)
  const h = await createHarness()
  h.model.script = [finish()]
  await h.state(await h.start(), 'finished')
  assert.deepEqual(requests, [])
  assert.equal(h.browsers.launched.length, 1)
})

test('CU-C-006.4 after a run ends the window stays open and the next run uses it', async () => {
  const h = await createHarness()
  h.model.script = [finish(), finish()]
  await h.state(await h.start(), 'finished')
  assert.equal(h.page.closed, false)
  await h.state(await h.start('again'), 'finished')
  assert.equal(h.browsers.launched.length, 1)
})

/** A profile made by `browser` in a data folder, as an earlier daemon left it. */
async function profileOf(browser: 'edge' | 'chrome'): Promise<{ dataDir: string; profileDir: string }> {
  const h = await createHarness({ ids: [browser] })
  h.model.script = [finish()]
  await h.state(await h.start(), 'finished')
  await h.service.shutdown()
  return { dataDir: h.dataDir, profileDir: h.browsers.launched[0].profileDir }
}

const files = (dir: string) => readdirSync(dir).sort().map((name) => `${name}:${readFileSync(join(dir, name), 'utf8')}`)

async function oneRun(h: Harness): Promise<FakeBrowsers['launched'][number]> {
  h.model.script = [finish()]
  await h.state(await h.start(), 'finished')
  return h.browsers.launched.at(-1)!
}

test('CU-C-007.5 installing a browser earlier in the order does not change an existing profile\'s browser', async () => {
  const { dataDir, profileDir } = await profileOf('edge')
  const h = await createHarness({ dataDir, ids: ['chrome', 'edge'] })
  assert.deepEqual(await oneRun(h), { id: 'edge', profileDir })
})

test('CU-C-007.6 after browser data is cleared the next run uses the first installed browser in the order', async () => {
  const { dataDir } = await profileOf('edge')
  const h = await createHarness({ dataDir, ids: ['edge', 'chrome'] })
  assert.ok((await h.api('DELETE', '/browser-data')).status < 300)
  assert.equal((await oneRun(h)).id, 'chrome')
})

test('CU-C-007.7 with the profile\'s browser uninstalled Start is unavailable and browser-removed names it', async () => {
  const { dataDir } = await profileOf('edge')
  const h = await createHarness({ dataDir, ids: ['chrome'] })
  const overview = await h.overview()
  assert.equal(overview.startAvailable, false)
  assert.ok(overview.texts.includes('browser-removed'))
  assert.equal(overview.missingBrowser, 'edge')
  const res = await h.api('POST', '/runs', { task: 'x' })
  assert.equal(res.body.error.code, 'browser_removed')
})

test('CU-C-007.8 clearing browser data in that state lets a run start with an installed browser', async () => {
  const { dataDir } = await profileOf('edge')
  const h = await createHarness({ dataDir, ids: ['chrome'] })
  assert.ok((await h.api('DELETE', '/browser-data')).status < 300)
  assert.equal((await h.overview()).startAvailable, true)
  assert.equal((await oneRun(h)).id, 'chrome')
})

test('CU-C-007.9 until browser data is cleared the profile is not changed or opened by another browser', async () => {
  const { dataDir, profileDir } = await profileOf('edge')
  const before = files(profileDir)
  for (let restart = 0; restart < 2; restart++) {
    const h = await createHarness({ dataDir, ids: ['chrome'] })
    await h.overview()
    assert.equal((await h.api('POST', '/runs', { task: 'x' })).status, 409)
    assert.equal(h.browsers.launched.length, 0)
    await h.service.shutdown()
  }
  assert.deepEqual(files(profileDir), before)
})

test('CU-C-007.10 reinstalling the missing browser makes Start available again with the earlier sign-ins', async () => {
  const { dataDir, profileDir } = await profileOf('edge')
  const h = await createHarness({ dataDir, ids: ['chrome'] })
  assert.equal((await h.overview()).startAvailable, false)
  h.browsers.ids = ['chrome', 'edge']
  assert.equal((await h.overview()).startAvailable, true)
  assert.equal((await oneRun(h)).id, 'edge')
  assert.ok(existsSync(join(profileDir, 'signed-in-with-edge')))
})

test('CU-C-007.3 clearing browser data removes the profile', async () => {
  const { dataDir, profileDir } = await profileOf('chrome')
  const h = await createHarness({ dataDir })
  assert.ok((await h.api('DELETE', '/browser-data')).status < 300)
  assert.equal(existsSync(join(profileDir, 'signed-in-with-chrome')), false)
})

test('CU-C-007.4 browser data cannot be cleared while a run is active', async () => {
  const h = await createHarness()
  h.model.script = [click('e2')]
  const id = await h.start()
  await h.state(id, 'waiting_approval')
  const res = await h.api('DELETE', '/browser-data')
  assert.equal(res.status, 409)
  assert.equal(res.body.error.code, 'run_active')
  assert.ok(existsSync(join(h.browsers.launched[0].profileDir, 'signed-in-with-chrome')))
  await h.stop(id)
})

// ── Other devices ──────────────────────────────────────────────────────────────────────────────────────────────

test('CU-C-029.1 every Computer request from another device without a valid key is refused, pictures included', async () => {
  const h = await createHarness()
  const requests: [string, string, unknown?][] = [
    ['GET', ''], ['GET', '/events'], ['GET', '/runs'], ['GET', '/runs/r1'], ['GET', '/runs/r1/pictures/1.png'], ...CONTROL_REQUESTS,
  ]
  for (const [method, path, body] of requests) {
    for (const key of [undefined, 'tllm-wrong']) {
      const res = await h.api(method, path, body, { remote: true, key })
      assert.equal(res.status, 401, `${method} ${path} with ${key ?? 'no key'}`)
    }
  }
  assert.equal(h.browsers.launched.length, 0)
})

test('CU-C-029.2 with a valid key another device can start, watch, approve, stop and delete', async () => {
  const h = await createHarness()
  const caller = { remote: true, key: RAW_KEY }
  h.model.script = [click('e2')]
  const id = await h.start('Send it', caller)
  const request = await h.pending(id)
  assert.equal((await h.api('GET', `/runs/${id}`, undefined, caller)).status, 200)
  assert.equal((await h.api('GET', '/events', undefined, caller)).status, 200)
  assert.ok((await h.answer(id, request.id, 'allow', undefined, caller)).status < 300)
  await h.until(id, (r) => r.steps.length === 1, 'one step')
  assert.ok((await h.stop(id, caller)).status < 300)
  await h.state(id, 'stopped')
  assert.ok((await h.api('DELETE', `/runs/${id}`, undefined, caller)).status < 300)
})

test('CU-C-029.3 a run started from another device opens its window on the TurboLLM machine', async () => {
  const h = await createHarness()
  h.model.script = [finish()]
  const res = await h.api('POST', '/runs', { task: 'x' }, { remote: true, key: RAW_KEY })
  assert.ok(res.status < 300, res.text)
  await h.state(res.body.id, 'finished')
  assert.equal(h.browsers.launched.length, 1)
  assert.ok(h.browsers.launched[0].profileDir.startsWith(h.dataDir))
  assert.deepEqual(Object.keys(res.body), ['id'])
})
