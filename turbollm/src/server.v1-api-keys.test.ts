// API keys on the routes Claude Code, opencode and the SDKs call. The key rules are unit-tested in auth*.test.ts, mostly
// on stub routes; here the REAL createApp runs lanAuth in front of the REAL gateway, with an HTTP server standing in for
// the engine, so a refusal is known to reach neither the model router nor the engine, and an accepted key to get an answer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createApp } from './server'
import { defaultConfig } from './config/config'
import type { Deps } from './deps'
import { tmpDir } from './test-support/tmp'

const MODEL = 'qwen3-8b|Q4|123'
const REPLY = 'hello from the engine'
/** What `turbollm launch` sends when it has no key of its own (cli-launch.ts AUTH_TOKEN). */
const LAUNCH_PLACEHOLDER = 'turbollm-local'

const CHAT_BODY = { model: MODEL, max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] }

interface ApiRequest { path: string; body?: object; method?: string }
interface Route extends ApiRequest { name: string; answer: string }

const ROUTES: Route[] = [
  { name: 'GET /v1/models', path: '/v1/models', answer: MODEL },
  { name: 'POST /v1/chat/completions', path: '/v1/chat/completions', body: CHAT_BODY, answer: REPLY },
  { name: 'POST /v1/chat/completions (stream)', path: '/v1/chat/completions', body: { ...CHAT_BODY, stream: true }, answer: REPLY },
  { name: 'POST /v1/messages', path: '/v1/messages', body: CHAT_BODY, answer: REPLY },
  { name: 'POST /v1/messages (stream)', path: '/v1/messages', body: { ...CHAT_BODY, stream: true }, answer: REPLY },
  { name: 'POST /v1/messages/count_tokens', path: '/v1/messages/count_tokens', body: CHAT_BODY, answer: 'input_tokens' },
]

/** The two headers API clients send a key in: the Anthropic SDK's, and OpenAI's (Claude Code's ANTHROPIC_AUTH_TOKEN too). */
const KEY_HEADERS = {
  'x-api-key': (key: string) => ({ 'x-api-key': key }),
  'Authorization: Bearer': (key: string) => ({ Authorization: `Bearer ${key}` }),
}

/** An engine that answers as llama-server does, and records the path of every request that reaches it. */
async function startEngine(t: { after: (fn: () => unknown) => void }) {
  const calls: string[] = []
  const server = createServer(async (req, res) => {
    calls.push(req.url ?? '')
    let text = ''
    for await (const chunk of req) text += chunk
    if (req.url === '/tokenize') return res.end(JSON.stringify({ tokens: [1, 2, 3] }))
    const usage = { prompt_tokens: 3, completion_tokens: 4 }
    if (!JSON.parse(text).stream) {
      res.setHeader('Content-Type', 'application/json')
      return res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: REPLY }, finish_reason: 'stop' }], usage }))
    }
    res.setHeader('Content-Type', 'text/event-stream')
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: REPLY }, finish_reason: null }] })}\n\n`)
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage })}\n\n`)
    res.end('data: [DONE]\n\n')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  }))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls }
}

/** The app on a daemon that listens to the LAN (`lan`) or to this machine only, with one model loaded. */
async function setUp(t: { after: (fn: () => unknown) => void }, { lan }: { lan: boolean }) {
  const engine = await startEngine(t)
  const cfg = defaultConfig()
  cfg.daemon.lanBind = lan
  assert.equal(cfg.daemon.requireApiKey, true, 'the shipped default')
  const dir = tmpDir('v1-api-keys-')
  const routed: string[] = []
  const app = createApp({
    version: 'test',
    store: { snapshot: () => cfg, read: () => cfg, update: (fn: (c: typeof cfg) => void) => fn(cfg), dir: () => dir },
    db: new Proxy({}, { get: () => () => [] }),
    telemetry: { firstUse: () => {}, useFeature: () => {}, harnessFirstSeen: () => {} },
    scanner: { list: () => ({ models: [{ key: MODEL, name: 'Qwen3 8B', format: 'gguf' }], scanning: false, lastScanAt: '' }) },
    modelRouter: {
      targetEntry: () => undefined,
      loadedModelKeys: () => new Set([MODEL]),
      route: async (model: string) => {
        routed.push(model)
        return { target: engine.url }
      },
    },
    manager: {
      status: () => ({ state: 'running', model: { key: MODEL, name: 'Qwen3 8B' } }),
      target: () => engine.url,
      currentOpts: () => null,
      generationStart: () => {},
      generationEnd: () => {},
      setLiveGen: () => {},
      recordCompletion: () => {},
    },
    registry: { list: () => ({ engines: [] }), active: () => ({ kind: 'llama-server' }), customSources: () => [] },
  } as unknown as Deps)

  const from = (remoteAddress: string, host: string) => async ({ path, body, method = body ? 'POST' : 'GET' }: ApiRequest, headers: Record<string, string> = {}) =>
    app.request(path, {
      method,
      headers: { Host: host, 'Content-Type': 'application/json', ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }, { incoming: { socket: { localPort: 7000, remoteAddress, remotePort: 55555, remoteFamily: 'IPv4' } } } as never)
  const fromThisMachine = from('127.0.0.1', '127.0.0.1:7000')

  return {
    engine,
    routed,
    fromThisMachine,
    fromLan: from('192.168.1.50', '192.168.1.20:7000'),
    /** A key made the way the Developer screen makes one. */
    async createKey(name: string): Promise<{ key: string; id: string }> {
      const res = await fromThisMachine({ path: '/api/v1/keys', body: { name } })
      assert.equal(res.status, 201)
      const made = (await res.json()) as { key: string; meta: { id: string } }
      return { key: made.key, id: made.meta.id }
    },
    async revokeKey(id: string): Promise<void> {
      assert.equal((await fromThisMachine({ path: `/api/v1/keys/${id}`, method: 'DELETE' })).status, 200)
    },
  }
}

async function assertAnswered(res: Response, route: Route, why: string): Promise<void> {
  const text = await res.text()
  assert.equal(res.status, 200, `${why}: ${text}`)
  assert.ok(text.includes(route.answer), `${why}: expected ${route.answer} in ${text}`)
}

/** Refused with a plain JSON 401, a streaming request too: an SDK reads the status, and would not find it in a 200 stream.
 *  `code` is checked on the OpenAI routes only: Anthropic's error shape, which /v1/messages gives its other errors, has none. */
async function assertRefused(res: Response, route: Route, why: string): Promise<void> {
  assert.equal(res.status, 401, why)
  assert.match(res.headers.get('content-type') ?? '', /^application\/json/, why)
  const { error } = (await res.json()) as { error: { code?: string; message: string } }
  if (!route.path.startsWith('/v1/messages')) assert.equal(error.code, 'unauthorized', why)
  assert.match(error.message, /API key/, why)
}

test('from the LAN, a missing or wrong key is a 401 on every /v1 route, and no model is routed and no engine called', async (t) => {
  const { engine, routed, fromLan, createKey } = await setUp(t, { lan: true })
  const { key } = await createKey('laptop') // a key exists; the caller just does not have it
  const wrong = { 'an unknown key': 'tllm-notakeythisdaemonevermade', 'a real key cut short': key.slice(0, -1), 'the placeholder `turbollm launch` sends': LAUNCH_PLACEHOLDER }

  for (const route of ROUTES) {
    await assertRefused(await fromLan(route), route, `${route.name}, no key`)
    for (const [what, value] of Object.entries(wrong)) {
      for (const [header, headers] of Object.entries(KEY_HEADERS)) {
        await assertRefused(await fromLan(route, headers(value)), route, `${route.name}, ${what} in ${header}`)
      }
    }
  }
  assert.deepEqual(routed, [], 'a refused request must not get as far as swapping the loaded model')
  assert.deepEqual(engine.calls, [], 'a refused request must not reach the engine')
})

test('from the LAN, a created key works in x-api-key and in Authorization: Bearer on every /v1 route', async (t) => {
  const { fromLan, createKey } = await setUp(t, { lan: true })
  const { key } = await createKey('laptop')

  for (const route of ROUTES) {
    for (const [header, headers] of Object.entries(KEY_HEADERS)) {
      await assertAnswered(await fromLan(route, headers(key)), route, `${route.name}, key in ${header}`)
    }
  }
})

test('from the LAN, a revoked key is refused from the next request on, and another key keeps working', async (t) => {
  const { engine, fromLan, createKey, revokeKey } = await setUp(t, { lan: true })
  const lost = await createKey('lost laptop')
  const kept = await createKey('desktop')
  for (const route of ROUTES) await assertAnswered(await fromLan(route, KEY_HEADERS['x-api-key'](lost.key)), route, `${route.name}, before the revoke`)

  await revokeKey(lost.id)

  const callsBefore = engine.calls.length
  for (const route of ROUTES) {
    for (const [header, headers] of Object.entries(KEY_HEADERS)) {
      await assertRefused(await fromLan(route, headers(lost.key)), route, `${route.name}, revoked key in ${header}`)
    }
  }
  assert.equal(engine.calls.length, callsBefore, 'a revoked key must not reach the engine')
  for (const route of ROUTES) await assertAnswered(await fromLan(route, KEY_HEADERS['x-api-key'](kept.key)), route, `${route.name}, the other key`)
})

for (const lan of [false, true]) {
  test(`on this machine every /v1 route works with no key and with a placeholder key, ${lan ? 'also while the LAN needs one' : 'as installed'}`, async (t) => {
    const { fromThisMachine } = await setUp(t, { lan })

    for (const route of ROUTES) {
      await assertAnswered(await fromThisMachine(route), route, `${route.name}, no key`)
      // SDKs refuse to start without a key, so local users type anything; `turbollm launch` sends its own placeholder.
      for (const [header, headers] of Object.entries(KEY_HEADERS)) {
        await assertAnswered(await fromThisMachine(route, headers(LAUNCH_PLACEHOLDER)), route, `${route.name}, placeholder in ${header}`)
      }
    }
  })
}
