// #454: /v1/messages/count_tokens joined the message text and tokenized that, so the tools, past tool calls and the
// text the chat template adds were not counted. A client that uses the count to stay inside the context window went
// over it. The count is now what the engine would read for the same request: its own template, then its tokenizer.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { Hono } from 'hono'
import { registerGateway } from './gateway'
import type { Deps } from '../deps'

interface EngineCall { path: string; body: Record<string, unknown> }

const render = (body: Record<string, unknown>) =>
  `<tools>${JSON.stringify(body.tools ?? [])}</tools>` +
  (body.messages as Array<{ role: string; content?: unknown; tool_calls?: unknown }>)
    .map((m) => `<|${m.role}|>${JSON.stringify([m.content, m.tool_calls])}`).join('') + '<|assistant|>'

/** A llama-server stand-in: /apply-template renders messages and tools, /tokenize makes one token of each character
 *  (and a BOS with add_special), so the count says exactly what was tokenized. */
async function startEngine(t: { after: (fn: () => unknown) => void }, o: { applyTemplate?: boolean } = {}) {
  const calls: EngineCall[] = []
  const server = createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8').on('data', (c) => { raw += c }).on('end', () => {
      const body = JSON.parse(raw) as Record<string, unknown>
      calls.push({ path: req.url!, body })
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/apply-template' && o.applyTemplate !== false) {
        res.end(JSON.stringify({ prompt: render(body) }))
      } else if (req.url === '/tokenize') {
        const length = (body.content as string).length + (body.add_special ? 1 : 0)
        res.end(JSON.stringify({ tokens: Array.from({ length }, () => 1) }))
      } else {
        res.statusCode = 404
        res.end('{}')
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  }))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls }
}

async function count(engineUrl: string, request: Record<string, unknown>): Promise<number> {
  const app = new Hono()
  registerGateway(app, {
    store: { snapshot: () => ({ modelDefaults: { maxTokens: 0 } }), read: () => ({ modelDefaults: { maxTokens: 0 } }) },
    manager: { status: () => ({ state: 'running' }), target: () => engineUrl, currentOpts: () => ({ engine: { kind: 'llama-server' } }) },
    registry: { active: () => ({ kind: 'llama-server' }) },
  } as unknown as Deps)
  const res = await app.request('/v1/messages/count_tokens', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request),
  })
  assert.equal(res.status, 200)
  return ((await res.json()) as { input_tokens: number }).input_tokens
}

const HELLO = { model: 'm', messages: [{ role: 'user', content: 'Say hello.' }] }
const TOOL = { name: 'get_weather', description: 'Weather for a city.', input_schema: { type: 'object', properties: { city: { type: 'string' } } } }
const TOOL_TURNS = [
  { role: 'user', content: 'Weather in Pune?' },
  { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'get_weather', input: { city: 'Pune' } }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Sunny.' }] },
]

test('count_tokens counts the prompt the engine\'s chat template makes, tools included', async (t) => {
  const { url, calls } = await startEngine(t)

  const n = await count(url, { ...HELLO, tools: [TOOL] })

  assert.deepEqual(calls.map((c) => c.path), ['/apply-template', '/tokenize'])
  const [template, tokenize] = calls
  assert.equal((template.body.tools as Array<{ function: { name: string } }>)[0].function.name, 'get_weather')
  assert.equal(tokenize.body.content, render(template.body))
  assert.equal(n, render(template.body).length + 1, 'BOS counted, as a completion adds it')
})

test('count_tokens templates the system text /v1/messages adds to a request with tools', async (t) => {
  const { url, calls } = await startEngine(t)

  await count(url, { ...HELLO, tools: [TOOL] })

  const [system] = calls[0].body.messages as Array<{ role: string; content: string }>
  assert.equal(system.role, 'system')
  assert.match(system.content, /api\/v1\/routines/)
})

test('count_tokens passes thinking off to the template', async (t) => {
  const { url, calls } = await startEngine(t)

  await count(url, { ...HELLO, thinking: { type: 'disabled' } })

  assert.deepEqual(calls[0].body.chat_template_kwargs, { enable_thinking: false })
})

test('count_tokens without /apply-template still counts the tools and past tool calls', async (t) => {
  const { url, calls } = await startEngine(t, { applyTemplate: false })

  await count(url, { messages: TOOL_TURNS, tools: [TOOL] })

  const content = calls.find((c) => c.path === '/tokenize')!.body.content as string
  assert.match(content, /Weather for a city\./)
  assert.match(content, /"arguments":"\{\\"city\\":\\"Pune\\"\}"/)
  assert.match(content, /Sunny\./)
})

// An image's tokens are the projector's, not the template's: the templated prompt holds only a marker for it, which
// would count a whole image as a few tokens. Such a request is counted from its text, as it was.
test('count_tokens does not template a request with an image', async (t) => {
  const { url, calls } = await startEngine(t)

  await count(url, { messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(400) } }] }] })

  assert.deepEqual(calls.map((c) => c.path), ['/tokenize'])
  assert.match(calls[0].body.content as string, /A{400}/)
})
