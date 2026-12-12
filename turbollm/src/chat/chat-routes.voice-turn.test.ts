// A hands-free cascade turn (`voice: true`, ADR-501 d5, arch §11.6) through the real chat routes over a real store.
// The engine is a stubbed fetch: no port is opened (plan §16.1 rule 2).
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { test } from 'node:test'
import { Hono } from 'hono'
import { registerChatRoutes } from './chat-routes.js'
import { ConversationStore } from './db.js'
import { VOICE_REPLY_RULES } from './voice-turn.js'
import type { Deps } from '../deps.js'
import { chatRegistries } from '../test-support/chat-registries'
import { tmpDir } from '../test-support/tmp'

const REGISTRY_TOOLS = ['web_search', 'fetch_url', 'run_python', 'lookup']
const STORED_PROMPT = [
  'You are running inside TurboLLM, a local-first AI chat app. You can render text-based charts.',
  'TurboLLM also live-previews three kinds of fenced code block.',
  "Today's date is Sunday, December 13, 2026.",
  'Your name is Juno.',
].join('\n\n')

interface EngineRequest {
  messages: Array<{ role: string; content: unknown }>
  tools?: Array<{ function: { name: string } }>
  thinking_budget_tokens?: number
  chat_template_kwargs?: Record<string, unknown>
}

function harness(t: { after: (fn: () => unknown) => void }) {
  const dir = tmpDir('tllm-chat-voice-turn-')
  const store = new ConversationStore(dir)
  const cfg = {
    modelDefaults: { maxTokens: 0 },
    gateway: { autoSwap: true },
    daemon: { autoGenerateTitles: false, experimental: { memory: false }, autoMemoryEnabled: false },
    tools: { toolPolicies: {}, autoAllowAll: false },
  }
  const toolDef = (name: string) => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } })
  const d = {
    ...chatRegistries(),
    db: store,
    store: { snapshot: () => cfg, read: () => cfg, update: (fn: (c: never) => void) => fn(cfg as never), dir: () => dir },
    scanner: { list: () => ({ models: [], scanning: false, lastScanAt: '' }), get: () => undefined },
    registry: { active: () => ({ kind: 'llama.cpp', id: 'e1', capabilities: {} }) },
    modelRouter: { resolveRemoteTarget: () => undefined },
    tools: {
      buildToolDefinitions: async () => REGISTRY_TOOLS.map(toolDef),
      executeTool: async () => 'done',
    },
    manager: {
      status: () => ({ state: 'running', model: { key: 'qwen-35b', name: 'Qwen 35B', ctx: 32768 } }),
      target: () => 'http://engine.invalid',
      currentOpts: () => null,
      generationStart: () => {},
      generationEnd: () => {},
      setLiveGen: () => {},
      recordCompletion: () => {},
    },
  } as unknown as Deps
  const app = new Hono()
  registerChatRoutes(app, d)
  const engine = fakeEngine()
  t.after(() => {
    engine.restore()
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { app, store, d, engine }
}

/** Answers every chat request with one short reply, recording each request body. */
function fakeEngine() {
  const original = globalThis.fetch
  const requests: EngineRequest[] = []
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)) as EngineRequest)
    const sse = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'Paris.' } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`,
      'data: [DONE]\n\n',
    ].join('')
    return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }) as typeof fetch
  return { requests, restore: () => { globalThis.fetch = original } }
}

const post = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const errorOf = async (res: Response) => ((await res.json()) as { error: { code: string; message: string } }).error
const systemOf = (req: EngineRequest) => String(req.messages.find((m) => m.role === 'system')?.content ?? '')
const toolsOf = (req: EngineRequest) => (req.tools ?? []).map((tool) => tool.function.name)

type H = ReturnType<typeof harness>

async function sendTurn(h: H, convId: string, body: Record<string, unknown>): Promise<Response> {
  const res = await h.app.request(`/api/v1/conversations/${convId}/messages`, post(body))
  await res.text()
  return res
}

async function continueTurn(h: H, convId: string, body: Record<string, unknown>): Promise<Response> {
  const res = await h.app.request(`/api/v1/conversations/${convId}/continue`, post(body))
  await res.text()
  return res
}

function assertVoiceShaped(req: EngineRequest): void {
  const system = systemOf(req)
  assert.ok(system.startsWith(VOICE_REPLY_RULES), 'the voice rules come first')
  assert.doesNotMatch(system, /running inside TurboLLM|live-previews/)
  assert.match(system, /Your name is Juno\./)
  assert.equal(system.match(/Today['’]s date is/g)?.length, 1)
  assert.match(system, /Today's date is \d{4}-\d{2}-\d{2}\. [^\n]*$/, 'the date is last')
  assert.deepEqual(toolsOf(req), ['web_search', 'fetch_url'])
  assert.equal(req.thinking_budget_tokens, 0)
  assert.equal(req.chat_template_kwargs?.enable_thinking, false)
  assert.equal(req.chat_template_kwargs?.reasoning_effort, undefined)
}

test('a voice send reaches the engine with the voice rules, the persona, the two voice tools and thinking off', async (t) => {
  const h = harness(t)
  const conv = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  const res = await sendTurn(h, conv.id, { content: 'What is the capital of France?', voice: true, thinkingBudget: 4096, reasoningEffort: 'high' })
  assert.equal(res.status, 200)
  assertVoiceShaped(h.engine.requests[0]!)
})

test('a send without voice is the typed turn: the stored prompt, every tool, the body\'s thinking budget', async (t) => {
  const h = harness(t)
  const conv = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  await sendTurn(h, conv.id, { content: 'What is the capital of France?', voice: false, thinkingBudget: 4096 })
  const req = h.engine.requests[0]!
  assert.match(systemOf(req), /^You are running inside TurboLLM/)
  assert.doesNotMatch(systemOf(req), new RegExp(VOICE_REPLY_RULES.slice(0, 40)))
  assert.deepEqual(toolsOf(req), REGISTRY_TOOLS)
  assert.equal(req.thinking_budget_tokens, 4096)
})

test('voice must be a boolean; nothing is stored for the refused send', async (t) => {
  const h = harness(t)
  const conv = h.store.createConversation()
  const res = await h.app.request(`/api/v1/conversations/${conv.id}/messages`, post({ content: 'hi', voice: 'yes' }))
  assert.equal(res.status, 400)
  assert.deepEqual(await errorOf(res), { code: 'invalid_input', message: 'voice must be a boolean.' })
  assert.deepEqual(h.store.getMessages(conv.id), [])
})

test('voice and replyAudio together are refused: a spoken reply keeps its own path', async (t) => {
  const h = harness(t)
  const conv = h.store.createConversation()
  const res = await h.app.request(`/api/v1/conversations/${conv.id}/messages`, post({ content: 'hi', voice: true, replyAudio: true }))
  assert.equal(res.status, 400)
  assert.equal((await errorOf(res)).code, 'invalid_input')
  assert.deepEqual(h.store.getMessages(conv.id), [])
})

test('a voice regenerate on /continue is shaped as a voice turn', async (t) => {
  const h = harness(t)
  const conv = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  await sendTurn(h, conv.id, { content: 'What is the capital of France?', voice: true })
  const res = await continueTurn(h, conv.id, { regenerate: true, voice: true, thinkingBudget: -1 })
  assert.equal(res.status, 200)
  assertVoiceShaped(h.engine.requests[1]!)
})

test('a typed regenerate on /continue keeps the full prompt and tools', async (t) => {
  const h = harness(t)
  const conv = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  await sendTurn(h, conv.id, { content: 'What is the capital of France?', voice: true })
  await continueTurn(h, conv.id, { regenerate: true })
  assert.match(systemOf(h.engine.requests[1]!), /^You are running inside TurboLLM/)
  assert.deepEqual(toolsOf(h.engine.requests[1]!), REGISTRY_TOOLS)
})

test('/continue refuses a voice that is not a boolean', async (t) => {
  const h = harness(t)
  const conv = h.store.createConversation()
  await sendTurn(h, conv.id, { content: 'hi' })
  const res = await h.app.request(`/api/v1/conversations/${conv.id}/continue`, post({ regenerate: true, voice: 1 }))
  assert.equal(res.status, 400)
  assert.deepEqual(await errorOf(res), { code: 'invalid_input', message: 'voice must be a boolean.' })
})

test('the stored conversation is unchanged by a voice turn: prompt, allow-list, skills and agent', async (t) => {
  const h = harness(t)
  const created = h.store.createConversation({
    systemPrompt: STORED_PROMPT, allowedTools: ['web_search', 'run_python'], skillIds: ['skill-creator'], agentId: 'default',
  })
  const pick = (id: string) => {
    const c = h.store.getConversation(id)!
    return { systemPrompt: c.systemPrompt, allowedTools: c.allowedTools, skillIds: c.skillIds, agentId: c.agentId, chatAgentId: c.chatAgentId }
  }
  const before = pick(created.id)
  await sendTurn(h, created.id, { content: 'hi', voice: true })
  await continueTurn(h, created.id, { regenerate: true, voice: true })
  assert.deepEqual(pick(created.id), before)
  assert.deepEqual(toolsOf(h.engine.requests[0]!), ['web_search'])
})
