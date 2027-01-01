// characterisation: flow:chef-stop-closes-engine, the close and what follows it (CHEF-C-094.1 to .5, CHEF-C-117), with
// flow:chef-stop-keeps-streamed (CHEF-C-094.6). On Node v26.13.1, the only runtime checked here (the daemon allows
// >= 22.13), revision 15's build already closes the engine connection within value:chef.stop.close_ms of Stop with the
// request log on or off, because the turn's abort reaches the fetch itself, and sends no request after Stop
// (CHEF-R18-SF-1); so these pin today's behaviour, which CHEF-C-117 must keep. The request log half, which fails
// today, is chef-stop-closes-engine.test.ts. Measured from each Stop's answer to the stub's
// recorded close of the open request's connection, with its script not yet at its end; each Stop is repeated 5 times
// per case and every run must pass. A close later than value:chef.stop.close_ms, a close only after the script ended,
// or a close by the stub itself fails. After every Stop the stub receives no further chat request for that turn.
import assert from 'node:assert/strict'
import { describe, it, type TestContext } from 'node:test'
import { chefValue } from './test-support/chef-vectors'
import { EngineKindDaemon } from './test-support/engine-kind-daemon'
import type { EngineReply } from './test-support/engine-kind-stub'
import { type StopPoint, type StoppedTurn, stopAt, streamedText, streamingText } from './test-support/stop-cases'

const CLOSE_MS = chefValue('chef.stop.close_ms')
const WINDOW = 40960
const RUNS = 5

async function boot(t: TestContext, requestLog: boolean): Promise<EngineKindDaemon> {
  return EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: WINDOW, requestLog, autoAllow: true })
}

/** Asserts the stopped request's connection was closed by the daemon within value:chef.stop.close_ms of Stop's
 *  answer, before its script ended, and that the turn sent no request after Stop. */
function assertClosedAtOnce(stopped: StoppedTurn, what: string): void {
  assert.equal(stopped.endedByStub, false, `${what}: the stub had not ended the request itself`)
  assert.ok(stopped.closedAt !== undefined, `${what}: the daemon closed the engine request's connection`)
  const late = stopped.closedAt - stopped.stopAnsweredAt
  assert.ok(late <= CLOSE_MS, `${what}: closed ${late.toFixed(0)} ms after Stop's answer, at most value:chef.stop.close_ms ${CLOSE_MS}`)
}

/** Runs the Stop case `RUNS` times, each in a new chat, and checks every run. */
async function everyRun(daemon: EngineKindDaemon, replies: () => EngineReply[], point: StopPoint, what: string): Promise<void> {
  for (let run = 1; run <= RUNS; run++) {
    const stopped = await stopAt(daemon, replies(), point)
    assertClosedAtOnce(stopped, `${what}, run ${run}`)
    assert.equal(daemon.engine.requests.length, stopped.requestsAtStop, `${what}, run ${run}: no engine request after Stop`)
  }
}

describe('flow:chef-stop-closes-engine, the close (characterisation)', () => {
  it('CHEF-C-094.1 with the request log on, Stop while the engine streams reply text closes its connection within value:chef.stop.close_ms (5 runs)', async (t) => {
    const daemon = await boot(t, true)

    await everyRun(daemon, streamingText, { request: 0, ready: (r) => r.streamedTokens >= 3 }, 'log_on')
  })

  it('CHEF-C-094.2 with the request log off, the same Stop closes the connection within value:chef.stop.close_ms (5 runs)', async (t) => {
    const daemon = await boot(t, false)

    await everyRun(daemon, streamingText, { request: 0, ready: (r) => r.streamedTokens >= 3 }, 'log_off')
  })

  it('CHEF-C-094.3 Stop after the engine answered its headers and before any token closes the connection within value:chef.stop.close_ms (5 runs)', async (t) => {
    const daemon = await boot(t, true)

    await everyRun(daemon, () => [{ steps: [{ hold: true }] }], { request: 0, ready: (r) => r.headersSent }, 'before_first_token')
  })

  it('CHEF-C-094.3 Stop before the engine answered its headers closes the connection within value:chef.stop.close_ms (5 runs)', async (t) => {
    const daemon = await boot(t, true)

    await everyRun(daemon, () => [{ steps: [{ text: 'never' }], holdBeforeHeaders: true }], { request: 0, ready: () => true }, 'before_headers')
  })

  it("CHEF-C-094.4 Stop during the extra pass's request closes that request's connection within value:chef.stop.close_ms (5 runs)", async (t) => {
    const daemon = await boot(t, true)

    await everyRun(daemon, () => [{ steps: [{ reasoning: 50 }] }, { steps: [{ reasoning: 20 }, { hold: true }] }], { request: 1, ready: (r) => r.streamedTokens >= 3 }, 'in_extra_pass')
  })
})

describe('flow:chef-stop-closes-engine, nothing after Stop (characterisation)', () => {
  it('CHEF-C-094.5 Stop while a round streams reasoning before its web_search call: the call is not run and the stub receives no second request', async (t) => {
    const daemon = await boot(t, true)

    const stopped = await stopAt(daemon, [{ steps: [{ reasoning: 30 }, { hold: true }, { call: 'web_search', args: { query: 'fox' } }] }, { steps: [{ text: 'Found.' }] }], { request: 0, ready: (r) => r.streamedTokens >= 3 })

    assertClosedAtOnce(stopped, 'before_tool_call')
    assert.equal(daemon.engine.requests.length, 1, 'no second request')
    assert.equal(daemon.toolRuns, 0, 'the web_search call is not run')
  })

  it('CHEF-C-094.5 Stop while a round streams only reasoning: no extra pass is sent, and a second Stop answers as today and sends nothing', async (t) => {
    const daemon = await boot(t, true)
    const conv = daemon.conversation()

    const stopped = await stopAt(daemon, [{ steps: [{ reasoning: 80 }, { hold: true }] }, { steps: [{ text: 'Rescued.' }] }], { request: 0, ready: (r) => r.streamedTokens >= 3 }, conv)
    const again = await daemon.stop(conv)

    assertClosedAtOnce(stopped, 'before_extra_pass')
    assert.equal(again.stopped, false, 'the second Stop finds nothing to stop, as today')
    assert.equal(daemon.engine.requests.length, 1, 'no extra pass and no request after the second Stop')
    assert.equal(daemon.engine.pending(), 1, 'the extra pass reply was never asked for')
  })
})

describe('flow:chef-stop-keeps-streamed (characterisation)', () => {
  it('CHEF-C-094.6 characterisation: the stopped reply keeps the text streamed before Stop and is stored as stopped, also when read again, as today', async (t) => {
    const daemon = await boot(t, true)
    const conv = daemon.conversation()

    await stopAt(daemon, [{ steps: [{ text: 'The quick ' }, { text: 'brown fox ' }, { hold: true }] }], { request: 0, ready: (r) => r.streamedTokens >= 2, seen: (frames) => streamedText(frames, 'delta').includes('brown') }, conv)

    const stored = await daemon.lastReply(conv)
    assert.equal(stored.content, 'The quick brown fox ')
    assert.equal(stored.stats.aborted, true)
    assert.equal(stored.stats.noAnswer, undefined, 'not marked as a reply with no answer')
    assert.deepEqual(await daemon.lastReply(conv), stored, 'read again, the same reply')
  })
})
