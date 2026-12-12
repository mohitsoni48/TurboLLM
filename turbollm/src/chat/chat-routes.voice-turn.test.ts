// A hands-free cascade turn (`voice: true`, ADR-501, ADR-502) through the real chat routes over a real store. It is
// answered exactly as a typed turn in the same chat is; only its title and memory timing and its stats mark differ.
// The engine is a stubbed fetch: no port is opened (plan §16.1 rule 2).
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { Hono } from 'hono'
import { registerChatRoutes } from './chat-routes.js'
import { ConversationStore } from './db.js'
import { VOICE_QUIET_MS } from './side-work.js'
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
  model?: string
  stream?: boolean
  messages: Array<{ role: string; content: unknown }>
  tools?: Array<{ function: { name: string } }>
  thinking_budget_tokens?: number
  chat_template_kwargs?: Record<string, unknown>
}

/** The local engine as the manager reports it; a test may stop it or swap its model while side work is held. */
interface LocalEngine { state: 'running' | 'stopped'; model: { key: string; name: string; ctx: number } }

interface HarnessOptions {
  sideWork?: boolean
  /** Records each telemetry event a turn asks permission to send (none is sent). */
  telemetryAsked?: string[]
}

function harness(t: { after: (fn: () => unknown) => void }, opts: HarnessOptions = {}) {
  const dir = tmpDir('tllm-chat-voice-turn-')
  const store = new ConversationStore(dir)
  const sideWork = opts.sideWork === true
  const cfg = {
    modelDefaults: { maxTokens: 0 },
    gateway: { autoSwap: true },
    daemon: { autoGenerateTitles: sideWork, experimental: { memory: sideWork }, autoMemoryEnabled: sideWork },
    tools: { toolPolicies: {}, autoAllowAll: false },
  }
  const local: LocalEngine = { state: 'running', model: { key: 'qwen-35b', name: 'Qwen 35B', ctx: 32768 } }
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
      status: () => (local.state === 'running' ? { state: 'running', model: local.model } : { state: 'stopped' }),
      target: () => (local.state === 'running' ? 'http://engine.invalid' : ''),
      currentOpts: () => null,
      generationStart: () => {},
      generationEnd: () => {},
      setLiveGen: () => {},
      recordCompletion: () => {},
    },
    ...(opts.telemetryAsked ? { telemetry: { canSend: (event: string) => { opts.telemetryAsked!.push(event); return false } } } : {}),
  } as unknown as Deps
  const app = new Hono()
  registerChatRoutes(app, d)
  const engine = fakeEngine()
  t.after(() => {
    engine.restore()
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { app, store, d, engine, local }
}

const ENGINE_TITLE = 'Lisbon Weather Chat'
const ENGINE_FACT = 'The user lives in Lisbon.'

/** Answers every chat turn with one short streamed reply and every title or memory call with JSON, as the engine does,
 *  recording each request body. */
function fakeEngine() {
  const original = globalThis.fetch
  const requests: EngineRequest[] = []
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const req = JSON.parse(String(init?.body)) as EngineRequest
    requests.push(req)
    if (req.stream === false) return Response.json({ choices: [{ message: { content: isTitleCall(req) ? ENGINE_TITLE : ENGINE_FACT } }] })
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

/** The chat's own system prompt (date line included), every tool the registry offers, the body's thinking budget. */
function assertTypedShaped(req: EngineRequest, thinkingBudget: number): void {
  assert.match(systemOf(req), /^You are running inside TurboLLM/)
  assert.match(systemOf(req), /live-previews/)
  assert.match(systemOf(req), /Your name is Juno\./)
  assert.deepEqual(toolsOf(req), REGISTRY_TOOLS)
  assert.equal(req.thinking_budget_tokens, thinkingBudget)
}

test("a voice send gets the chat's own system prompt, all tools and its thinking setting (ADR-502)", async (t) => {
  const h = harness(t)
  const typed = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  const spoken = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  const turn = { content: 'What is the capital of France?', thinkingBudget: 4096, reasoningEffort: 'high' }
  await sendTurn(h, typed.id, turn)
  const res = await sendTurn(h, spoken.id, { ...turn, voice: true })
  assert.equal(res.status, 200)
  const [typedReq, voiceReq] = h.engine.requests
  assertTypedShaped(voiceReq!, 4096)
  assert.deepEqual(voiceReq, typedReq, 'a voice send reaches the engine exactly as the typed send does')
})

test('a voice send asks to send a chat bench_result, as a typed send does (ADR-502)', async (t) => {
  const asked: string[] = []
  const h = harness(t, { telemetryAsked: asked })
  const conv = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  await sendTurn(h, conv.id, { content: 'What is the capital of France?', voice: true })
  assert.ok(asked.includes('bench_result'))
})

test('a send without voice is the typed turn: the stored prompt, every tool, the body\'s thinking budget', async (t) => {
  const h = harness(t)
  const conv = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  await sendTurn(h, conv.id, { content: 'What is the capital of France?', voice: false, thinkingBudget: 4096 })
  const req = h.engine.requests[0]!
  assert.match(systemOf(req), /^You are running inside TurboLLM/)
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

test("a voice regenerate on /continue gets the chat's own prompt, all tools and its thinking setting (ADR-502)", async (t) => {
  const h = harness(t)
  const conv = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  await sendTurn(h, conv.id, { content: 'What is the capital of France?', voice: true })
  const res = await continueTurn(h, conv.id, { regenerate: true, voice: true, thinkingBudget: 2048 })
  assert.equal(res.status, 200)
  assertTypedShaped(h.engine.requests[1]!, 2048)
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
  assert.deepEqual(toolsOf(h.engine.requests[0]!), ['web_search', 'run_python', 'save_skill'], 'as a typed turn: the allow-list, and the enabled skill\'s tool')
})

// P7-C6 (ADR-501 d6, OR-11, OR-12): during a voice run the title and memory calls wait until the chat has been quiet
// for 90 s, never hold the engine meanwhile, and run against the engine loaded when their time comes.
/** The title and memory calls the engine received (the chat turns stream; these do not). */
const sideCalls = (h: H) => h.engine.requests.filter((req) => req.stream === false)
const isTitleCall = (req: EngineRequest) => String(req.messages.at(-1)?.content).startsWith('Generate a concise')
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve)) }

function sideWorkHarness(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  return harness(t, { sideWork: true })
}

test('after a voice reply no title or memory call is made within 2 s; both come 90 s after the last voice turn', async (t) => {
  const h = sideWorkHarness(t)
  const conv = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  await sendTurn(h, conv.id, { content: 'I live in Lisbon. What is the weather like?', voice: true })
  t.mock.timers.tick(2_000)
  await settle()
  assert.deepEqual(sideCalls(h), [])
  assert.equal(h.d.chatTurns.holdsEngine(), false, 'held work does not hold the engine (OR-12)')
  assert.deepEqual(h.d.chatTurns.afterReplyChatIds(), [])
  t.mock.timers.tick(VOICE_QUIET_MS - 2_000)
  await settle()
  assert.deepEqual(sideCalls(h).map(isTitleCall), [true, false])
  assert.equal(h.d.chatTurns.holdsEngine(), false)
})

test('a second voice turn within the window pushes the held calls to 90 s after it', async (t) => {
  const h = sideWorkHarness(t)
  const conv = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  await sendTurn(h, conv.id, { content: 'first question', voice: true })
  t.mock.timers.tick(60_000)
  await sendTurn(h, conv.id, { content: 'second question', voice: true })
  t.mock.timers.tick(VOICE_QUIET_MS - 1_000)
  await settle()
  assert.deepEqual(sideCalls(h), [])
  t.mock.timers.tick(1_000)
  await settle()
  assert.deepEqual(sideCalls(h).map(isTitleCall), [true, false, false], 'one title for the run, one memory call per turn')
})

test('a five-turn voice run makes one title call and five memory calls once it goes quiet', async (t) => {
  const h = sideWorkHarness(t)
  const conv = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  for (let turn = 1; turn <= 5; turn++) {
    await sendTurn(h, conv.id, { content: `I live in Lisbon, question ${turn}`, voice: true })
    t.mock.timers.tick(10_000)
  }
  t.mock.timers.tick(VOICE_QUIET_MS)
  await settle()
  assert.deepEqual(sideCalls(h).map(isTitleCall), [true, false, false, false, false, false])
  assert.equal(h.store.getConversation(conv.id)!.title, ENGINE_TITLE)
})

test('a chat renamed during the hold gets no title call; its memory call still runs', async (t) => {
  const h = sideWorkHarness(t)
  const conv = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  await sendTurn(h, conv.id, { content: 'I live in Lisbon. What is the weather like?', voice: true })
  const renamed = await h.app.request(`/api/v1/conversations/${conv.id}`, { ...post({ title: 'My trip' }), method: 'PATCH' })
  assert.equal(renamed.status, 200)
  t.mock.timers.tick(VOICE_QUIET_MS)
  await settle()
  assert.deepEqual(sideCalls(h).map(isTitleCall), [false])
  assert.equal(h.store.getConversation(conv.id)!.title, 'My trip')
})

test('a run that ends with a voice regenerate still gets its title 90 s later (OR-11)', async (t) => {
  const h = sideWorkHarness(t)
  const conv = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  await sendTurn(h, conv.id, { content: 'a question', voice: true })
  t.mock.timers.tick(30_000)
  await continueTurn(h, conv.id, { regenerate: true, voice: true })
  t.mock.timers.tick(VOICE_QUIET_MS)
  await settle()
  assert.ok(sideCalls(h).some(isTitleCall))
  assert.equal(h.d.chatTurns.holdsEngine(), false)
})

const MEMORABLE = 'I live in Lisbon and I work as a nurse there.'

test('a chat deleted during the hold gets no title or memory call and no memory fact (P7-E-28)', async (t) => {
  const h = sideWorkHarness(t)
  const conv = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  await sendTurn(h, conv.id, { content: MEMORABLE, voice: true })
  const deleted = await h.app.request(`/api/v1/conversations/${conv.id}`, { method: 'DELETE' })
  assert.equal(deleted.status, 200)
  t.mock.timers.tick(VOICE_QUIET_MS)
  await settle()
  assert.deepEqual(sideCalls(h), [])
  assert.deepEqual(h.store.listMemoryFacts(), [])
  assert.equal(h.store.getConversation(conv.id), null, 'no row is recreated')
  assert.equal(h.d.chatTurns.holdsEngine(), false)
  assert.deepEqual(h.d.chatTurns.afterReplyChatIds(), [])
})

test('the same voice run without the delete saves its memory fact', async (t) => {
  const h = sideWorkHarness(t)
  const conv = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  await sendTurn(h, conv.id, { content: MEMORABLE, voice: true })
  t.mock.timers.tick(VOICE_QUIET_MS)
  await settle()
  assert.deepEqual(h.store.listMemoryFacts().map((fact) => fact.factText), [ENGINE_FACT])
})

test('a held title whose engine was stopped meanwhile is skipped without a call or an error', async (t) => {
  const h = sideWorkHarness(t)
  const conv = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  await sendTurn(h, conv.id, { content: 'a question', voice: true })
  h.local.state = 'stopped'
  t.mock.timers.tick(VOICE_QUIET_MS)
  await settle()
  assert.deepEqual(sideCalls(h), [])
  assert.equal(h.d.chatTurns.holdsEngine(), false)
  assert.equal(h.store.getConversation(conv.id)!.title, 'New chat')
})

test('a held title whose engine was swapped for another model runs against the model loaded then', async (t) => {
  const h = sideWorkHarness(t)
  const conv = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  await sendTurn(h, conv.id, { content: 'a question', voice: true })
  h.local.model = { key: 'gemma-27b', name: 'Gemma 27B', ctx: 8192 }
  t.mock.timers.tick(VOICE_QUIET_MS)
  await settle()
  const title = sideCalls(h).find(isTitleCall)
  assert.equal(title?.model, 'gemma-27b')
})

test("a typed reply's title and memory calls run at 1.0 s and 1.5 s, as today", async (t) => {
  const h = sideWorkHarness(t)
  const conv = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  await sendTurn(h, conv.id, { content: 'I live in Lisbon.' })
  assert.equal(h.d.chatTurns.holdsEngine(), true)
  t.mock.timers.tick(999)
  await settle()
  assert.deepEqual(sideCalls(h), [])
  t.mock.timers.tick(1)
  await settle()
  assert.deepEqual(sideCalls(h).map(isTitleCall), [true])
  t.mock.timers.tick(500)
  await settle()
  assert.deepEqual(sideCalls(h).map(isTitleCall), [true, false])
})

test('a voice reply is saved with stats.voice true; a typed reply carries no voice mark', async (t) => {
  const h = harness(t)
  const conv = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  await sendTurn(h, conv.id, { content: 'spoken', voice: true })
  await sendTurn(h, conv.id, { content: 'typed' })
  const [voiceReply, typedReply] = h.store.getMessages(conv.id).filter((m) => m.role === 'assistant')
  assert.equal(voiceReply!.stats.voice, true)
  assert.equal(typedReply!.stats.voice, undefined)
})

test('a voice send refused for its model leaves nothing held (P7-E-32)', async (t) => {
  const h = sideWorkHarness(t)
  const conv = h.store.createConversation({ systemPrompt: STORED_PROMPT })
  h.local.state = 'stopped'
  const res = await sendTurn(h, conv.id, { content: 'a question', voice: true })
  assert.equal(res.status, 409)
  assert.deepEqual(h.store.getMessages(conv.id), [])
  assert.equal(h.d.chatTurns.holdsEngine(), false)
})
