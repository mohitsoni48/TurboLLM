// GitHub #453: a body the gateway could not map threw past the handler (a bare 500 from Hono's default handler), and
// one that was not JSON was sent to the engine empty. Each is a 400 in the route's own envelope, refused before routing.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Hono } from 'hono'
import { webToolNames } from './agent-guidance'
import { registerGateway } from './gateway'
import type { Deps } from '../deps'

/** `routed` counts the router calls: a refused request must make none, or a bad body could switch models. */
function setUp() {
  const routed: string[] = []
  const config = () => ({ modelDefaults: { maxTokens: 0 }, gateway: { autoSwap: false }, tools: { search: {} } })
  const app = new Hono()
  registerGateway(app, {
    scanner: { list: () => ({ models: [], scanning: false, lastScanAt: '' }) },
    modelRouter: {
      targetEntry: () => undefined,
      loadedModelKeys: () => new Set<string>(),
      route: async (model: string) => {
        routed.push(model)
        return { status: 503, message: 'routed', permanent: false }
      },
    },
    store: { snapshot: config, read: config, dir: () => '' },
    manager: { status: () => ({ state: 'stopped', model: null }), target: () => null, currentOpts: () => null },
    registry: { active: () => ({ kind: 'llama.cpp' }) },
  } as unknown as Deps)
  const post = async (path: string, body: string) =>
    app.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
  return { post, routed }
}

const user = { role: 'user', content: 'hi' }
/** Each is merged over a valid Anthropic request. */
const UNMAPPABLE: Array<Record<string, unknown>> = [
  { messages: undefined },
  { messages: 'hi' },
  { messages: [null] },
  { messages: ['hi'] },
  { messages: [{ role: 'user' }] },
  { messages: [{ role: 'assistant', content: 5 }] },
  { messages: [{ role: 'assistant', content: [null] }] },
  { messages: [{ role: 'user', content: [{ type: 'text', text: 'a' }, null] }] },
  { messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 5 }] }] },
  { messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: [null] }] }] },
  { messages: [{ role: 'user', content: [{ type: 'document', source: { type: 'content', content: [null] } }] }] },
  { system: 5 },
  { system: [null] },
  { tools: 'Read' },
  { tools: [null] },
  { messages: undefined, tools: [{ type: 'web_search_20250305', name: 'web_search' }] },
]

for (const path of ['/v1/messages', '/v1/messages/count_tokens']) {
  for (const bad of UNMAPPABLE) {
    test(`${path}: ${JSON.stringify(bad)} is a 400 invalid_request_error, before routing`, async () => {
      const { post, routed } = setUp()
      const res = await post(path, JSON.stringify({ model: 'm', max_tokens: 5, messages: [user], ...bad }))
      assert.equal(res.status, 400, await res.clone().text())
      const body = await res.json() as { type: string; error: { type: string; message: string } }
      assert.equal(body.type, 'error')
      assert.equal(body.error.type, 'invalid_request_error')
      assert.ok(body.error.message)
      assert.deepEqual(routed, [])
    })
  }
}

const UNPARSEABLE = ['{bad', '', '{"model":"m",']
/** A null entry threw in the agent scaffolding, which runs when the request declares tools. */
const tool = { type: 'function', function: { name: 'Read' } }
const NULL_ENTRIES = [
  JSON.stringify({ model: 'm', messages: [null], tools: [tool] }),
  JSON.stringify({ model: 'm', messages: [user], tools: [null] }),
]

for (const [path, bodies, code] of [
  ['/v1/chat/completions', UNPARSEABLE, 'invalid_json'],
  ['/v1/embeddings', UNPARSEABLE, 'invalid_json'],
  ['/v1/chat/completions', NULL_ENTRIES, 'invalid_type'],
] as const) {
  for (const bad of bodies) {
    test(`${path}: a body of ${JSON.stringify(bad)} is a 400 ${code}, before routing`, async () => {
      const { post, routed } = setUp()
      const res = await post(path, bad)
      assert.equal(res.status, 400, await res.clone().text())
      const body = await res.json() as { error: { type: string; code: string; message: string } }
      assert.equal(body.error.type, 'invalid_request_error')
      assert.equal(body.error.code, code)
      assert.ok(body.error.message)
      assert.deepEqual(routed, [])
    })
  }
}

test('/v1/chat/completions: a null tool call in the history does not throw in the agent scaffolding', async () => {
  const { post, routed } = setUp()
  const res = await post('/v1/chat/completions', JSON.stringify({
    model: 'm', tools: [tool], messages: [user, { role: 'assistant', content: null, tool_calls: [null] }],
  }))
  assert.equal(res.status, 503, await res.clone().text())
  assert.deepEqual(routed, ['m'])
})

// The Anthropic scaffolding reads tool names after routing; the engine is the one to refuse a name of the wrong type.
test('a tool name that is not a string does not throw in the agent scaffolding', () => {
  assert.deepEqual(webToolNames([{ name: 5 }] as never), { search: null, fetch: null })
})
