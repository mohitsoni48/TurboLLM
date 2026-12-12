// The heard cut of a cascade voice reply through the chat routes (ADR-500 decision 6, arch 3.3): every chat reply is
// in the heard ledger while it runs, a stopped reply is saved cut to what its listener heard, and the ledger forgets it
// once the turn has ended. The engine is a fetch double (nothing here listens on a port).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Hono } from 'hono'
import { registerChatRoutes } from './chat-routes.js'
import { ConversationStore, IN_MEMORY_DATA_DIR } from './db.js'
import type { Deps } from '../deps.js'
import { tmpDir } from '../test-support/tmp'
import { chatRegistries } from '../test-support/chat-registries'

const REPLY = 'First sentence. Second sentence. Third one.'
const FIRST_SENTENCE_CHARS = 'First sentence.'.length + 1

interface EngineRequest { stream?: boolean; messages: Array<{ role: string; content: unknown }> }
interface EngineStream { say(text: string): void; finish(): void }
type EngineScript = (stream: EngineStream) => void

/** A llama-server double behind globalThis.fetch: each streaming request plays the next script queued (by default it
 *  says "Fine." and finishes); a stream still open when the turn is stopped errors as Node's fetch body does. A request
 *  that does not stream (a compaction summary) is answered with SUMMARY. */
function fakeEngine() {
  const original = globalThis.fetch
  const requests: EngineRequest[] = []
  const scripts: EngineScript[] = []
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body ?? '{}')) as EngineRequest
    requests.push(request)
    if (!request.stream) return Response.json({ choices: [{ message: { content: 'SUMMARY' }, finish_reason: 'stop' }] })
    return new Response(scriptedBody(scripts.shift() ?? sayAndFinish('Fine.'), init?.signal), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }) as typeof fetch
  return { requests, play: (script: EngineScript) => scripts.push(script), restore: () => { globalThis.fetch = original } }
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
      })
    },
  })
}

function sayAndFinish(text: string): EngineScript {
  return (stream) => { stream.say(text); stream.finish() }
}

/** Says the reply and holds the stream open until the turn is stopped. */
const sayAndHold: EngineScript = (stream) => stream.say(REPLY)

function harness() {
  const dir = tmpDir('tllm-chat-heard-text-')
  const store = new ConversationStore(IN_MEMORY_DATA_DIR)
  const cfg = {
    modelDefaults: { maxTokens: 0 },
    gateway: { autoSwap: true },
    daemon: { autoGenerateTitles: false, experimental: { memory: false }, autoMemoryEnabled: false },
    tools: { toolPolicies: {}, autoAllowAll: false },
    requestLog: { enabled: false },
  }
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
  } as unknown as Deps
  const app = new Hono()
  registerChatRoutes(app, d)
  const engine = fakeEngine()
  return {
    app, store, d, engine,
    cleanup: () => { engine.restore(); store.close() },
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
    h.cleanup()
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
    h.cleanup()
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
    h.cleanup()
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
    h.cleanup()
  }
})
