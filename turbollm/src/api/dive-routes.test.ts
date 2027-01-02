import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Hono } from 'hono'
import { defaultConfig } from '../config/config'
import type { Deps } from '../deps'
import type { DiveAsk, DiveCompanion, DiveView } from '../dive/companion'
import { diveSupported, isDiveEnabled } from '../dive/gate'
import { readAsk, registerDiveRoutes } from './dive-routes'

const VIEW: DiveView = { running: true, problem: null, settings: null, shortcutProblem: null, working: false }

function mk({ on = true, running = true, dive = true, bindHost = '127.0.0.1', model = null as null | Record<string, unknown>, state = 'running' } = {}) {
  const cfg = defaultConfig()
  cfg.daemon.experimental.dive = on
  const asked: (DiveAsk | string)[] = []
  const companion = {
    isInstalled: () => true,
    view: () => ({ ...VIEW, running }),
    ask: (a: DiveAsk) => { asked.push(a); return running },
    history: () => [{ at: 1, mode: 'do_it', action: 'click', target: 'Save', window: 'Notepad', result: 'done' }],
    clearHistory: () => { asked.push('clear') },
    turn: async (v: boolean) => { asked.push(`turn ${v}`) },
  } as unknown as DiveCompanion
  const d = {
    store: { snapshot: () => cfg, read: () => cfg },
    dive: dive ? companion : undefined,
    bindHost,
    manager: { status: () => ({ state, model }) },
    scanner: { get: (k: string) => (k === 'q' ? { arch: 'qwen35', sizeBytes: 5e9 } : undefined) },
  } as unknown as Deps
  const app = new Hono()
  registerDiveRoutes(app, d)
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(`http://127.0.0.1:6996/api/v1/dive${path}`, { method, headers: { host: '127.0.0.1:6996', 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, body: await res.json() as Record<string, any> }
  }
  return { asked, call }
}

test('only on Windows, or where a developer points at the program; off unless it says true', () => {
  assert.equal(diveSupported('win32', {}), true)
  for (const p of ['linux', 'darwin'] as const) {
    assert.equal(diveSupported(p, {}), false)
    assert.equal(diveSupported(p, { TURBOLLM_DIVE_PATH: '/x' }), true)
  }
  assert.equal(diveSupported('android', { TURBOLLM_DIVE_PATH: '/x' }), false)
  const flag = (dive: unknown) => ({ store: { read: () => ({ daemon: { experimental: { dive } } }) } }) as unknown as Deps
  assert.equal(isDiveEnabled(flag(true), true), true)
  assert.equal(isDiveEnabled(flag(true), false), false)
  for (const v of [undefined, 'true', 1]) assert.equal(isDiveEnabled(flag(v), true), false)
  assert.equal(isDiveEnabled({ store: { read: () => ({ daemon: {} }) } } as unknown as Deps, true), false)
})

test('a machine that cannot run it says so', async () => {
  const r = await mk({ dive: false }).call('GET', '')
  assert.deepEqual([r.status, r.body.error.code], [501, 'dive_unsupported'])
})

test('whether it is installed is told to the app on this computer; all others hear no, without an error', async () => {
  const ask = async (opts: Parameters<typeof mk>[0], headers?: Record<string, string>) => {
    const r = await mk(opts).call('GET', '/installed', undefined, headers)
    assert.equal(r.status, 200)
    return r.body.installed
  }
  assert.equal(await ask({}), true)
  assert.equal(await ask({}, { 'sec-fetch-site': 'same-origin' }), true)
  assert.equal(await ask({ dive: false }), false)
  assert.equal(await ask({ bindHost: '0.0.0.0' }), false)
  assert.equal(await ask({}, { 'sec-fetch-site': 'cross-site' }), false)
  assert.equal(await ask({}, { host: 'evil.example', origin: 'http://evil.example' }), false)
})

test('every route is for this computer only', async () => {
  const routes: [string, string][] = [['GET', ''], ['GET', '/model'], ['GET', '/history'], ['DELETE', '/history'], ['POST', '/do'], ['POST', '/start']]
  for (const [method, path] of routes) {
    // On the network, and the caller's address is not known to be this computer's.
    const b = mk({ bindHost: '0.0.0.0' })
    assert.equal((await b.call(method, path, method === 'POST' ? { do: 'open' } : undefined)).status, 403, `${method} ${path}`)
    // Another site in the user's own browser.
    assert.equal((await mk().call(method, path, method === 'POST' ? { do: 'open' } : undefined, { 'sec-fetch-site': 'cross-site' })).status, 403)
    // A name that a web page made point here.
    assert.equal((await mk().call(method, path, method === 'POST' ? { do: 'open' } : undefined, { host: 'evil.example', origin: 'http://evil.example' })).status, 403)
    assert.deepEqual(b.asked, [])
  }
})

test('it can be asked for its bar and its settings, never for a task', async () => {
  for (const ask of [{ do: 'open' }, { do: 'stop' }, { do: 'mode', mode: 'do_it' }, { do: 'pace', pace: 'fast' }, { do: 'shortcut', keys: 'Ctrl+D' }]) {
    const b = mk()
    assert.equal((await b.call('POST', '/do', ask)).status, 202)
    assert.deepEqual(b.asked, [ask])
  }
  for (const no of [{ do: 'request', text: 'click Save' }, { do: 'agree' }, { do: 'address', url: 'http://x' }, { do: 'mode', mode: 'all' }, { do: 'shortcut' }, { do: 'shortcut', keys: 'x'.repeat(61) }, {}, null, 'open']) assert.equal(readAsk(no), null)
  assert.deepEqual(readAsk({ do: 'open', text: 'extra' }), { do: 'open' }, 'nothing more is passed on')
})

test('turned off or not running, it says so', async () => {
  const off = mk({ on: false })
  assert.equal((await off.call('POST', '/do', { do: 'open' })).body.error.code, 'dive_off')
  assert.equal((await off.call('POST', '/start', {})).status, 409)
  assert.deepEqual(off.asked, [])
  assert.equal((await mk({ running: false }).call('POST', '/do', { do: 'open' })).body.error.code, 'dive_not_running')
  assert.equal((await off.call('GET', '')).body.enabled, false)
})

test('the loaded model is described; one that is still loading is none', async () => {
  const model = { key: 'q', name: 'Qwen', vision: true }
  assert.deepEqual((await mk({ model }).call('GET', '/model')).body, { model: { id: 'q', name: 'Qwen', sees: true, family: 'qwen35', size_bytes: 5e9 } })
  assert.deepEqual((await mk({ model, state: 'starting' }).call('GET', '/model')).body, { model: null })
  assert.deepEqual((await mk().call('GET', '/model')).body, { model: null })
  assert.equal((await mk({ model: { key: 'gone', name: 'G', vision: false } }).call('GET', '/model')).body.model.family, '')
})

test('the history is read and cleared', async () => {
  const b = mk()
  assert.equal((await b.call('GET', '/history')).body.steps[0].target, 'Save')
  assert.equal((await b.call('DELETE', '/history')).status, 200)
  assert.deepEqual(b.asked, ['clear'])
})
