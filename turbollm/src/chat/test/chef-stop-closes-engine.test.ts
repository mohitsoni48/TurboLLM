// flow:chef-stop-closes-engine, the request log half (CHEF-C-094.7, CHEF-C-117). Stop during a
// chat turn's engine request closes that request's connection within value:chef.stop.close_ms of Stop's answer, with
// the developer request log on or off, before the first token or the headers, and during the extra pass; the turn
// sends no further engine request; the request log's entry for the stopped request is finished, not left in progress,
// marked stopped and keeping the tokens read before Stop. Driven through the real send, stop and request log routes on
// the engine-kind stub as `mlx`, which records on the real monotonic clock when the daemon closed a connection it had
// not ended itself.
//
// Owner's answers at plan review (SPEC-FEEDBACK.md CHEF-R18-SF-2, CHEF-R18-SF-3): a stopped request's log entry ends as
// an error with code `stopped`, its status as received (none before the headers); its completion tokens up to Stop are
// counted from the streamed content and reasoning chunks. Today's build finalizes it as `drain_error` with no tokens,
// or `engine_unreachable` before the headers. On Node v26 aborting the turn already closes the connection with the
// log on (CHEF-R18-SF-1), so the close timing checks are in chef-stop-close-timing.characterisation.test.ts.
import assert from 'node:assert/strict'
import { describe, it, type TestContext } from 'node:test'
import { drainOpenAiSseForLog, type RequestLogEntry } from '../../observability/request-log'
import { chefValue } from './test-support/chef-vectors'
import { EngineKindDaemon } from './test-support/engine-kind-daemon'
import type { EngineReply } from './test-support/engine-kind-stub'
import { stopWhile, type StoppedRequest, streamedText, streamingText } from './test-support/stop-cases'

const CLOSE_MS = chefValue('chef.stop.close_ms')
const WINDOW = 40960
/** The owner's error code for a stopped request's log entry (CHEF-R18-SF-2). */
const STOPPED = 'stopped'

/** Reasoning tokens the turn stream has shown: the stub streams each as `r `. */
function reasoningTokens(frames: Parameters<typeof streamedText>[0]): number {
  return (streamedText(frames, 'reasoning').match(/r/g) ?? []).length
}

async function boot(t: TestContext): Promise<EngineKindDaemon> {
  return EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: WINDOW, requestLog: true })
}

/** The request log's entry for the `index`th engine request, once it is no longer in progress, or the entry as it
 *  stands when value:chef.stop.close_ms has passed since its connection closed. */
async function settledEntry(daemon: EngineKindDaemon, index: number, stopped: StoppedRequest): Promise<RequestLogEntry> {
  const settled = (entry: RequestLogEntry | undefined) => entry !== undefined && (entry.status !== null || entry.error !== null)
  const remaining = Math.max(0, stopped.closedAt + CLOSE_MS - performance.now())
  await new Promise<void>((resolve) => {
    const timer = setTimeout(done, remaining)
    const unsubscribe = daemon.requestLog.subscribe(() => {
      if (settled(daemon.requestLog.list()[index])) done()
    })
    function done() {
      clearTimeout(timer)
      unsubscribe()
      resolve()
    }
    if (settled(daemon.requestLog.list()[index])) done()
  })
  const entries = await daemon.requestLogEntries()
  assert.equal(entries.length, daemon.engine.requests.length, 'precondition: one log entry per engine request')
  return entries[index]
}

/** Asserts the entry is finished and marked stopped, keeping `completion` tokens. */
function assertStoppedEntry(entry: RequestLogEntry, expected: { status: readonly (number | null)[]; completion: (tokens: number) => boolean; what: string }): void {
  assert.ok(entry.status !== null || entry.error !== null, `${expected.what}: the entry is no longer in progress within value:chef.stop.close_ms of the close`)
  assert.equal(entry.error?.code, STOPPED, `${expected.what}: the entry is marked stopped: ${JSON.stringify(entry.error)}`)
  assert.ok(expected.status.includes(entry.status), `${expected.what}: the status as received, one of ${JSON.stringify(expected.status)}, got ${entry.status}`)
  assert.ok(expected.completion(entry.tokens.completion), `${expected.what}: the completion tokens read before Stop, got ${entry.tokens.completion}`)
}

describe('flow:chef-stop-closes-engine, request log (CHEF-C-094.7, CHEF-C-117)', () => {
  it('CHEF-C-094.7 with the request log on, Stop while the engine streams reply text finishes the log entry as stopped, status 200, keeping the 3 tokens streamed before Stop', async (t) => {
    const daemon = await boot(t)

    const stopped = await stopWhile(daemon, streamingText(), { request: 0, ready: (r) => r.streamedTokens >= 3, seen: (frames) => streamedText(frames, 'delta').includes('jumps') })

    const entry = await settledEntry(daemon, 0, stopped)
    assertStoppedEntry(entry, { status: [200], completion: (tokens) => tokens === 3, what: 'log_on' })
  })

  it('CHEF-C-094.7 Stop after the engine answered its headers and before any token finishes the log entry as stopped, status 200, with no tokens', async (t) => {
    const daemon = await boot(t)

    const stopped = await stopWhile(daemon, [{ steps: [{ hold: true }] }], { request: 0, ready: (r) => r.headersSent })

    // The stub has sent its headers, but Stop may reach the daemon before they do; either way the entry is stopped.
    assertStoppedEntry(await settledEntry(daemon, 0, stopped), { status: [200, null], completion: (tokens) => tokens === 0, what: 'before_first_token' })
  })

  it('CHEF-C-094.7 Stop before the engine answered its headers finishes the log entry as stopped with no status and no tokens', async (t) => {
    const daemon = await boot(t)

    const stopped = await stopWhile(daemon, [{ steps: [{ text: 'never' }], holdBeforeHeaders: true }], { request: 0, ready: () => true })

    assertStoppedEntry(await settledEntry(daemon, 0, stopped), { status: [null], completion: (tokens) => tokens === 0, what: 'before_headers' })
  })

  it("CHEF-C-094.7 Stop during the extra pass's request finishes that request's log entry as stopped, keeping the 20 reasoning chunks it streamed; the round's entry stays finished as it was", async (t) => {
    const daemon = await boot(t)
    const replies: EngineReply[] = [{ steps: [{ reasoning: 50 }] }, { steps: [{ reasoning: 20 }, { hold: true }] }]

    const stopped = await stopWhile(daemon, replies, { request: 1, ready: (r) => r.streamedTokens >= 20, seen: (frames) => reasoningTokens(frames) >= 70 })

    const extraPass = await settledEntry(daemon, 1, stopped)
    assertStoppedEntry(extraPass, { status: [200], completion: (tokens) => tokens === 20, what: 'in_extra_pass' })
    const [round] = await daemon.requestLogEntries()
    assert.deepEqual({ status: round.status, error: round.error }, { status: 200, error: null }, "the round's own entry finished as today")
  })

  it('CHEF-C-094.7 with the request log off, the same Stop writes no log entry, as today', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: WINDOW, requestLog: false })

    await stopWhile(daemon, streamingText(), { request: 0, ready: (r) => r.streamedTokens >= 3 })

    assert.deepEqual(await daemon.requestLogEntries(), [])
  })
})

/** An engine body that streams `chunks` reasoning deltas, then stays open; records whether its reader cancelled it. */
function openEngineBody(chunks: number): { body: ReadableStream<Uint8Array>; cancelled: () => boolean } {
  let cancelled = false
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < chunks; i++) controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning: 'r ' }, finish_reason: null }] })}\n\n`))
    },
    cancel() {
      cancelled = true
    },
  })
  return { body, cancelled: () => cancelled }
}

describe('the request log drain on Stop (CHEF-C-117, seam plan R18.3)', () => {
  it("CHEF-C-117 the log's drain of a copied engine body, given the turn's signal, cancels the body at its source when the signal aborts and resolves with what it read, marked stopped, counting the streamed chunks as tokens", async () => {
    const { body, cancelled } = openEngineBody(4)
    const turn = new AbortController()
    const drained = drainOpenAiSseForLog(body, { captureBody: false, signal: turn.signal } as Parameters<typeof drainOpenAiSseForLog>[1])
    await new Promise((resolve) => setImmediate(resolve))

    turn.abort()

    const result = await Promise.race([
      drained,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`the drain did not end within value:chef.stop.close_ms (${CLOSE_MS} ms) of the abort`)), CLOSE_MS)),
    ])
    assert.equal(cancelled(), true, 'the body is cancelled at its source')
    assert.deepEqual({ stopped: (result as { stopped?: boolean }).stopped, completionTokens: result.completionTokens }, { stopped: true, completionTokens: 4 })
  })
})
