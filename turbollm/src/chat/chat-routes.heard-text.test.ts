// The heard cut of a cascade voice reply through the chat routes (ADR-500 decision 6, arch 3.3): every chat reply is
// in the heard ledger while it runs, a stopped reply is saved cut to what its listener heard, and the ledger forgets it
// once the turn has ended. The engine is a fetch double (nothing here listens on a port).
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { Hono } from 'hono'
import { registerChatRoutes } from './chat-routes.js'
import { ConversationStore, IN_MEMORY_DATA_DIR } from './db.js'
import { INTERRUPTED_MARK, INTERRUPTED_UNANSWERED } from './chat-compaction.js'
import type { Deps } from '../deps.js'
import { tmpDir } from '../test-support/tmp'
import { chatRegistries } from '../test-support/chat-registries'

const REPLY = 'First sentence. Second sentence. Third one.'
const FIRST_SENTENCE_CHARS = 'First sentence.'.length + 1
/** A stored voice clip's reference, as a spoken reply's attachments name it. */
const SPOKEN_CLIP = `attachment:${'a'.repeat(64)}.wav`

interface EngineRequest { stream?: boolean; messages: Array<{ role: string; content: unknown }> }
interface EngineStream { say(text: string): void; finish(): void; callTool(): void; measurePrompt(tokens: number): void }
type EngineScript = (stream: EngineStream) => void

/** A llama-server double behind globalThis.fetch: each streaming request plays the next script queued (by default it
 *  says "Fine." and finishes); a stream still open when the turn is stopped errors as Node's fetch body does. A request
 *  that does not stream (a compaction summary) is answered with SUMMARY, once `holdSummaries`'s release is called if
 *  it was. */
function fakeEngine() {
  const original = globalThis.fetch
  const requests: EngineRequest[] = []
  const scripts: EngineScript[] = []
  let summariesHeld: Promise<void> = Promise.resolve()
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body ?? '{}')) as EngineRequest
    requests.push(request)
    if (!request.stream) {
      await summariesHeld
      return Response.json({ choices: [{ message: { content: 'SUMMARY' }, finish_reason: 'stop' }] })
    }
    return new Response(scriptedBody(scripts.shift() ?? sayAndFinish('Fine.'), init?.signal), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }) as typeof fetch
  const holdSummaries = (): (() => void) => {
    let release = () => {}
    summariesHeld = new Promise<void>((resolve) => { release = resolve })
    return release
  }
  return { requests, play: (script: EngineScript) => scripts.push(script), holdSummaries, restore: () => { globalThis.fetch = original } }
}

function scriptedBody(script: EngineScript, signal: AbortSignal | null | undefined): ReadableStream<Uint8Array> {
  const enc = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (o: unknown) => controller.enqueue(enc.encode(`data: ${JSON.stringify(o)}\n\n`))
      signal?.addEventListener('abort', () => {
        try { controller.error(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })) } catch { /* closed */ }
      }, { once: true })
      script({
        say: (text) => send({ choices: [{ index: 0, delta: { content: text } }] }),
        finish: () => {
          send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
          controller.enqueue(enc.encode('data: [DONE]\n\n'))
          controller.close()
        },
        measurePrompt: (tokens) => send({ choices: [], usage: { prompt_tokens: tokens, completion_tokens: 1 } }),
        callTool: () => {
          send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'run_code', arguments: '{"code": "6*7"}' } }] } }] })
          send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
          controller.enqueue(enc.encode('data: [DONE]\n\n'))
          controller.close()
        },
      })
    },
  })
}

function sayAndFinish(text: string): EngineScript {
  return (stream) => { stream.say(text); stream.finish() }
}

/** Says the reply and holds the stream open until the turn is stopped. */
const sayAndHold: EngineScript = (stream) => stream.say(REPLY)

/** Says the reply, then calls run_code. */
const sayAndCallTool: EngineScript = (stream) => { stream.say(REPLY); stream.callTool() }

/** A run_code that ignores Stop, as a slow fetch_url does (E-39): it runs until the test lets it return. */
function stubbornTool() {
  let started = false
  let finish = () => {}
  const returned = new Promise<void>((resolve) => { finish = resolve })
  return {
    started: () => started,
    finish,
    tools: {
      buildToolDefinitions: async () => [{ type: 'function', function: { name: 'run_code', description: '', parameters: { type: 'object', properties: {} } } }],
      executeTool: async () => { started = true; await returned; return '42' },
    },
  }
}

function harness() {
  const dir = tmpDir('tllm-chat-heard-text-')
  const store = new ConversationStore(IN_MEMORY_DATA_DIR)
  const cfg = {
    modelDefaults: { maxTokens: 0 },
    gateway: { autoSwap: true },
    daemon: { autoGenerateTitles: false, experimental: { memory: false }, autoMemoryEnabled: false },
    tools: { toolPolicies: { run_code: 'allow' }, autoAllowAll: false },
    requestLog: { enabled: false },
  }
  const tool = stubbornTool()
  const d = {
    ...chatRegistries(),
    db: store,
    store: { snapshot: () => cfg, read: () => cfg, dir: () => dir },
    scanner: { get: () => undefined },
    registry: { active: () => ({ kind: 'llama.cpp', id: 'e1', capabilities: {} }) },
    modelRouter: { resolveRemoteTarget: () => undefined },
    manager: {
      status: () => ({ state: 'running', model: { key: 'm', name: 'Test Model', ctx: 8192 } }),
      target: () => 'http://127.0.0.1:8081',
      currentOpts: () => null,
      generationStart: () => {},
      generationEnd: () => {},
      setLiveGen: () => {},
      recordCompletion: () => {},
    },
    tools: tool.tools,
  } as unknown as Deps
  const app = new Hono()
  registerChatRoutes(app, d)
  const engine = fakeEngine()
  return {
    app, store, d, engine, tool,
    /** Lets a stubborn tool return and waits for every turn to end before the store closes under it. */
    cleanup: async () => { tool.finish(); await d.chatTurns.turnsEnded(); engine.restore(); store.close() },
  }
}

type Harness = ReturnType<typeof harness>

const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

/** Reads an SSE response; `until` resolves once a frame of that event has arrived. */
function sseFrames(res: Response) {
  const events: string[] = []
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  const ended = (async () => {
    let buf = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      for (const m of buf.matchAll(/^event: (.*)$/gm)) events.push(m[1])
      buf = buf.slice(buf.lastIndexOf('\n\n') + 2)
    }
  })()
  return { ended, until: (event: string) => waitFor(() => events.includes(event), `a ${event} frame`) }
}

async function waitFor(cond: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 2))
  }
}

/** Sends `content` and waits until the reply has streamed its first text; the reply's id. */
async function sendAndStream(h: Harness, convId: string, content: string) {
  const sse = sseFrames(await h.app.request(`/api/v1/conversations/${convId}/messages`, json({ content })))
  await sse.until('delta')
  return { replyId: h.store.getLastMessage(convId)!.id, ended: sse.ended }
}

async function stop(h: Harness, convId: string): Promise<void> {
  assert.equal((await h.app.request('/api/v1/chat/stop', json({ conversationId: convId }))).status, 200)
}

const GUARD_MS = 60_000

test('a chat reply is in the heard ledger as a text reply while it runs, and forgotten once its turn ends', { timeout: GUARD_MS }, async () => {
  const h = harness()
  try {
    const conv = h.store.createConversation()
    h.engine.play(sayAndHold)
    const turn = await sendAndStream(h, conv.id, 'Tell me three things.')
    assert.equal(h.d.chatTurns.runningReplyKind(turn.replyId), 'text')
    await stop(h, conv.id)
    await turn.ended
    await h.d.chatTurns.turnsEnded()
    assert.equal(h.d.chatTurns.isReplyRunning(turn.replyId), false)
  } finally {
    await h.cleanup()
  }
})

test('a stopped reply with a heard note is saved cut to what was heard and marked interrupted', { timeout: GUARD_MS }, async () => {
  const h = harness()
  try {
    const conv = h.store.createConversation()
    h.engine.play(sayAndHold)
    const turn = await sendAndStream(h, conv.id, 'Tell me three things.')
    h.d.chatTurns.noteHeard(turn.replyId, { chars: FIRST_SENTENCE_CHARS })
    await stop(h, conv.id)
    await turn.ended

    const saved = h.store.getMessage(turn.replyId)!
    assert.equal(saved.content, 'First sentence.')
    assert.equal(saved.stats.interrupted, true)
    assert.equal(saved.stats.heardChars, FIRST_SENTENCE_CHARS)
    assert.equal(saved.stats.aborted, true)
  } finally {
    await h.cleanup()
  }
})

test('a reply stopped before any of it was heard is saved empty and marked interrupted', { timeout: GUARD_MS }, async () => {
  const h = harness()
  try {
    const conv = h.store.createConversation()
    h.engine.play(() => {})
    const sse = sseFrames(await h.app.request(`/api/v1/conversations/${conv.id}/messages`, json({ content: 'Tell me three things.' })))
    await waitFor(() => h.engine.requests.length === 1, 'the engine to be asked')
    const replyId = h.store.getLastMessage(conv.id)!.id
    h.d.chatTurns.noteHeard(replyId, { chars: 0 })
    await stop(h, conv.id)
    await sse.ended

    const saved = h.store.getMessage(replyId)!
    assert.equal(saved.content, '')
    assert.equal(saved.stats.interrupted, true)
    assert.equal(saved.stats.heardChars, 0)
  } finally {
    await h.cleanup()
  }
})

/** Answers with the model-only note it read in the history, in two pieces, as the model did live (e2e F-A). */
const copiesTheUnansweredNote: EngineScript = (stream) => {
  stream.say(INTERRUPTED_UNANSWERED.slice(0, 20))
  stream.say(INTERRUPTED_UNANSWERED.slice(20))
  stream.finish()
}

test('a reply that only copies the unanswered note from the history is never streamed and is saved empty (e2e F-A)', { timeout: GUARD_MS }, async () => {
  const h = harness()
  try {
    const conv = h.store.createConversation()
    h.engine.play(copiesTheUnansweredNote)
    h.engine.play(copiesTheUnansweredNote)
    const res = await h.app.request(`/api/v1/conversations/${conv.id}/messages`, json({ content: 'Tell me three things.' }))
    const streamed = await res.text()

    assert.doesNotMatch(streamed, /interrupted by the user/, 'the page is never sent the note')
    assert.equal(h.engine.requests.filter((r) => r.stream).length, 2, 'an empty reply gets the extra pass every empty reply gets')
    assert.equal(h.store.getLastMessage(conv.id)!.content, '')
  } finally {
    await h.cleanup()
  }
})

test('a stopped reply nobody reported on is saved whole and not marked', { timeout: GUARD_MS }, async () => {
  const h = harness()
  try {
    const conv = h.store.createConversation()
    h.engine.play(sayAndHold)
    const turn = await sendAndStream(h, conv.id, 'Tell me three things.')
    await stop(h, conv.id)
    await turn.ended

    const saved = h.store.getMessage(turn.replyId)!
    assert.equal(saved.content, REPLY)
    assert.equal(saved.stats.interrupted, undefined)
  } finally {
    await h.cleanup()
  }
})

test('a regenerated reply is in the heard ledger as a text reply too', { timeout: GUARD_MS }, async () => {
  const h = harness()
  try {
    const conv = h.store.createConversation()
    h.store.addMessage(conv.id, 'user', 'Tell me three things.')
    h.store.addMessage(conv.id, 'assistant', 'An older answer.')
    h.engine.play(sayAndHold)
    const sse = sseFrames(await h.app.request(`/api/v1/conversations/${conv.id}/continue`, json({ regenerate: true })))
    await sse.until('delta')
    const replyId = h.store.getLastMessage(conv.id)!.id
    assert.equal(h.d.chatTurns.runningReplyKind(replyId), 'text')
    await stop(h, conv.id)
    await sse.ended
    await h.d.chatTurns.turnsEnded()
    assert.equal(h.d.chatTurns.isReplyRunning(replyId), false)
  } finally {
    await h.cleanup()
  }
})

// ── POST …/heard with { heardChars } (arch 3.3, 4.1; QG-6) ──────────────────────────

const heard = (h: Harness, convId: string, msgId: string, body: unknown) =>
  h.app.request(`/api/v1/conversations/${convId}/messages/${msgId}/heard`, json(body))

async function status(res: Response | Promise<Response>): Promise<[number, string | undefined]> {
  const r = await res
  const body = await r.json() as { applied?: string; error?: { code: string } }
  return [r.status, body.error?.code ?? body.applied]
}

/** A chat with a question and a saved reply; with `spoken`, the reply carries a voice clip, as a spoken reply does. */
function savedReply(h: Harness, opts: { spoken?: boolean } = {}) {
  const conv = h.store.createConversation()
  h.store.addMessage(conv.id, 'user', 'Tell me three things.')
  const reply = h.store.addMessage(conv.id, 'assistant', REPLY, { stats: { aborted: false }, attachments: opts.spoken ? [SPOKEN_CLIP] : [] })
  return { convId: conv.id, replyId: reply.id }
}

async function announcedDuring(t: TestContext, fn: () => Promise<unknown>): Promise<string[]> {
  const { eventBus } = await import('../events/bus.js')
  const emitted: string[] = []
  const spy = t.mock.method(eventBus, 'emit', (key: string) => { emitted.push(key) })
  try {
    await fn()
  } finally {
    spy.mock.restore()
  }
  return emitted
}

test('heard: exactly one of heardMs and heardChars, and heardChars a whole number 0 or more', async () => {
  const h = harness()
  try {
    const { convId, replyId } = savedReply(h)
    const bad = [{}, { heardMs: 10, heardChars: 10 }, { heardChars: -1 }, { heardChars: 1.5 }, { heardChars: null }, { heardChars: '12' }, { heardChars: Number.NaN }]
    for (const body of bad) assert.deepEqual(await status(heard(h, convId, replyId, body)), [400, 'invalid_input'], JSON.stringify(body))
  } finally {
    await h.cleanup()
  }
})

test('heard while a text reply is still running: pending, noted in the ledger', { timeout: GUARD_MS }, async () => {
  const h = harness()
  try {
    const conv = h.store.createConversation()
    h.engine.play(sayAndHold)
    const turn = await sendAndStream(h, conv.id, 'Tell me three things.')
    assert.deepEqual(await status(heard(h, conv.id, turn.replyId, { heardChars: FIRST_SENTENCE_CHARS })), [200, 'pending'])
    assert.equal(h.d.chatTurns.pendingHeardChars(turn.replyId), FIRST_SENTENCE_CHARS)
    await stop(h, conv.id)
    await turn.ended
    assert.equal(h.store.getMessage(turn.replyId)!.content, 'First sentence.')
  } finally {
    await h.cleanup()
  }
})

test('heard after a text reply was saved: cut, saved and announced once', async (t) => {
  const h = harness()
  try {
    const { convId, replyId } = savedReply(h)
    let answer: [number, string | undefined] = [0, undefined]
    const announced = await announcedDuring(t, async () => { answer = await status(heard(h, convId, replyId, { heardChars: FIRST_SENTENCE_CHARS })) })
    assert.deepEqual(answer, [200, 'saved'])
    assert.deepEqual(announced, [`conversation:${convId}`])
    const saved = h.store.getMessage(replyId)!
    assert.equal(saved.content, 'First sentence.')
    assert.equal(saved.stats.interrupted, true)
  } finally {
    await h.cleanup()
  }
})

test('heard on an edited reply changes nothing and announces nothing', async (t) => {
  const h = harness()
  try {
    const { convId, replyId } = savedReply(h)
    h.store.updateMessage(replyId, { edited: true })
    let answer: [number, string | undefined] = [0, undefined]
    const announced = await announcedDuring(t, async () => { answer = await status(heard(h, convId, replyId, { heardChars: FIRST_SENTENCE_CHARS })) })
    assert.deepEqual(answer, [200, 'unchanged'])
    assert.deepEqual(announced, [])
    assert.equal(h.store.getMessage(replyId)!.content, REPLY)
  } finally {
    await h.cleanup()
  }
})

test('heard of the wrong kind is refused, whether the reply is saved or still running (QG-6)', async () => {
  const h = harness()
  try {
    const text = savedReply(h)
    const spoken = savedReply(h, { spoken: true })
    const refusals = async () => [
      await status(heard(h, text.convId, text.replyId, { heardMs: 10 })),
      await status(heard(h, spoken.convId, spoken.replyId, { heardChars: 10 })),
    ]
    assert.deepEqual(await refusals(), [[409, 'not_spoken_reply'], [409, 'spoken_reply']], 'saved')
    h.d.chatTurns.beginReply(text.replyId, 'text')
    h.d.chatTurns.beginReply(spoken.replyId, 'spoken')
    assert.deepEqual(await refusals(), [[409, 'not_spoken_reply'], [409, 'spoken_reply']], 'running')
    assert.deepEqual(h.d.chatTurns.finishReply(text.replyId), {}, 'nothing noted for the text reply')
    assert.deepEqual(h.d.chatTurns.finishReply(spoken.replyId), {}, 'nothing noted for the spoken reply')
  } finally {
    await h.cleanup()
  }
})

test('heard of the right kind is accepted while the reply runs: ms for a spoken reply, chars for a text one', async () => {
  const h = harness()
  try {
    const text = savedReply(h)
    const spoken = savedReply(h, { spoken: true })
    h.d.chatTurns.beginReply(text.replyId, 'text')
    h.d.chatTurns.beginReply(spoken.replyId, 'spoken')
    assert.deepEqual(await status(heard(h, text.convId, text.replyId, { heardChars: 10 })), [200, 'pending'])
    assert.deepEqual(await status(heard(h, spoken.convId, spoken.replyId, { heardMs: 10 })), [200, 'pending'])
    assert.deepEqual(h.d.chatTurns.finishReply(text.replyId), { chars: 10 })
    assert.deepEqual(h.d.chatTurns.finishReply(spoken.replyId), { ms: 10 })
  } finally {
    await h.cleanup()
  }
})

// ── the history race (PG-15, arch 3.3) ──────────────────────────

/** Reply A says REPLY and is stopped inside a tool call that ignores the Stop, with FIRST_SENTENCE_CHARS heard: the
 *  chat's slot is free and A is still unwinding. Nothing saves A's text here: a real Stop must (NF-1). */
async function stoppedWhileUnwinding(h: Harness, convId: string): Promise<string> {
  h.engine.play(sayAndCallTool)
  const sse = sseFrames(await h.app.request(`/api/v1/conversations/${convId}/messages`, json({ content: 'Tell me three things.' })))
  const replyId = h.store.getLastMessage(convId)!.id
  await waitFor(h.tool.started, 'the tool call to start')
  h.d.chatTurns.noteHeard(replyId, { chars: FIRST_SENTENCE_CHARS })
  await stop(h, convId)
  void sse.ended
  return replyId
}

const lastRequestFor = (h: Harness, question: string) =>
  h.engine.requests.findLast((r) => r.stream && r.messages.some((m) => m.role === 'user' && m.content === question))!

test('a reply still unwinding after Stop reaches the next turn cut to what was heard', { timeout: GUARD_MS }, async () => {
  const h = harness()
  try {
    const conv = h.store.createConversation()
    await stoppedWhileUnwinding(h, conv.id)
    const next = sseFrames(await h.app.request(`/api/v1/conversations/${conv.id}/messages`, json({ content: 'And a fourth?' })))
    await next.ended

    const history = lastRequestFor(h, 'And a fourth?').messages.map((m) => String(m.content)).join('\n')
    assert.match(history, /First sentence\./)
    assert.doesNotMatch(history, /Second sentence/, 'the unheard text never reaches the model')
    assert.ok(history.includes(`First sentence.\n\n${INTERRUPTED_MARK}`), 'and the model is told it was interrupted')
  } finally {
    await h.cleanup()
  }
})

test('a stopped reply that finishes unwinding while the next turn compacts still reaches that turn cut and marked', { timeout: GUARD_MS }, async () => {
  const h = harness()
  try {
    const conv = h.store.createConversation()
    h.store.addMessage(conv.id, 'user', `An earlier question. ${'x'.repeat(6000)}`)
    const earlier = h.store.addMessage(conv.id, 'assistant', 'An earlier answer.')
    const stoppedId = await stoppedWhileUnwinding(h, conv.id)
    h.store.updateMessage(earlier.id, { stats: { ctxUsed: 7000, ctxMax: 8192 } })
    const releaseSummary = h.engine.holdSummaries()

    const next = sseFrames(await h.app.request(`/api/v1/conversations/${conv.id}/messages`, json({ content: 'And a fourth?' })))
    await waitFor(() => h.engine.requests.some((r) => !r.stream), 'the next turn to start compacting')
    h.tool.finish()
    await waitFor(() => h.store.getMessage(stoppedId)!.stats.interrupted === true, 'the stopped reply to be saved cut')
    releaseSummary()
    await next.ended

    const history = lastRequestFor(h, 'And a fourth?').messages.map((m) => String(m.content)).join('\n')
    assert.doesNotMatch(history, /Second sentence/, 'the unheard text never reaches the model')
    assert.ok(history.includes(`First sentence.\n\n${INTERRUPTED_MARK}`), 'and the model is told it was interrupted')
  } finally {
    await h.cleanup()
  }
})

// ── compaction never summarises unheard text (QG-2) ──────────────────────────

/** A question long enough to fill the kept tail on its own, so the turns before it are summarised. */
const LONG_QUESTION = `And a fourth? ${'x'.repeat(6000)}`

/** Answers "Fine." and reports a prompt that fills most of the 8192-token window: the next turn auto-compacts. */
const fineAndNearlyFull: EngineScript = (stream) => { stream.say('Fine.'); stream.measurePrompt(7000); stream.finish() }

test('an auto-compaction while a stopped reply is still unwinding summarises only what was heard of it', { timeout: GUARD_MS }, async () => {
  const h = harness()
  try {
    const conv = h.store.createConversation()
    await stoppedWhileUnwinding(h, conv.id)
    h.engine.play(fineAndNearlyFull)
    await sseFrames(await h.app.request(`/api/v1/conversations/${conv.id}/messages`, json({ content: LONG_QUESTION }))).ended
    await sseFrames(await h.app.request(`/api/v1/conversations/${conv.id}/messages`, json({ content: 'And a fifth?' }))).ended

    const summarisation = h.engine.requests.find((r) => !r.stream)
    assert.ok(summarisation, 'the turn auto-compacted')
    const summarised = summarisation.messages.map((m) => String(m.content)).join('\n')
    assert.match(summarised, /First sentence\./)
    assert.doesNotMatch(summarised, /Second sentence/, 'the unheard text is never summarised')
  } finally {
    await h.cleanup()
  }
})
