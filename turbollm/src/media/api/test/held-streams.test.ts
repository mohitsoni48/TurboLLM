// contract:mgap-held-streams (checks.md): a streaming /v1 request held during a swap opens its stream at once, gets the
// protocol's keep-alive at least every value:mgap.keepalive_s seconds, and then carries the normal reply on the same
// connection; a held stream whose client leaves changes nothing; a stream with no swap behaves as today
// (MGAP-C-080.2, MGAP-C-081.1 to .5; MGAP-C-110). The swap lasts 35 s (three keep-alive periods) with the production
// keep-alive cadence, so the cadence measured is the shipped one. The slot-wait run uses the gateway seam
// `gateAcquireTimeoutMs` of 2 s with the engine slot occupied after the reload, so a refusal arises after the stream
// opened.
//
// Not covered here: the method's `sdk client` step (the official OpenAI library raising nothing for the keep-alives)
// needs the `openai` package as a dependency, which the project does not declare; the comment-line shape asserted
// below is the one every event-stream client skips.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-timeout=180000 src/media/api/test/held-streams.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { MGAP_VALUES } from './test-support/gateway-spec'
import { PROBE_REPLY } from './test-support/held-engine'
import { chatBody, HeldRig, messagesBody, SWAP_MODES } from './test-support/held-rig'
import { largestGapMs, type WireFrame, type WireRequest } from './test-support/held-wire-client'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'
const SWAP_MS = 35_000
const LEAVER_ABORT_MS = 15_000
const OPEN_WITHIN_MS = 1_000
/** Scheduling slack on a keep-alive gap: the cadence is the gateway's timer, read on a loaded test machine. */
const GAP_SLACK_MS = 500
const MAX_GAP_MS = MGAP_VALUES.keepaliveS * 1_000 + GAP_SLACK_MS

/** The frames received before `until` (a time on the performance clock). */
function framesBefore(request: WireRequest, until: number): WireFrame[] {
  return request.frames().filter((f) => f.at < until)
}

/** The data payloads of `frames`, parsed where they are JSON. */
function dataOf(frames: readonly WireFrame[]): unknown[] {
  return frames.filter((f) => f.kind === 'data').map((f) => (f.data === '[DONE]' ? '[DONE]' : JSON.parse(f.data ?? 'null')))
}

/** The reply text the OpenAI chunks of `frames` carry. */
function chunkText(frames: readonly WireFrame[]): string {
  return dataOf(frames)
    .filter((d): d is { choices: { delta?: { content?: string } }[] } => typeof d === 'object' && d !== null && 'choices' in d)
    .map((d) => d.choices[0]?.delta?.content ?? '')
    .join('')
}

for (const mode of SWAP_MODES) {
  test(`contract:mgap-held-streams ${mode} swap: streams held for ${SWAP_MS / 1000} s`, { skip: SKIP_WINDOWS, timeout: 180_000 }, async (t) => {
    const rig = await HeldRig.boot(t, { criterion: 'MGAP-C-081', gate: mode === 'gate' })
    await rig.loadModel(rig.models.M)
    const swap = await rig.swap(mode)
    const startsBefore = rig.starts().length
    const oaStream = rig.v1('/v1/chat/completions', chatBody(rig.models.M.name, 'oa-stream', { stream: true }))
    const anStream = rig.v1('/v1/messages', messagesBody(rig.models.M.name, 'an-stream', { stream: true }))
    const leaver = rig.v1('/v1/chat/completions', chatBody(rig.models.M.name, 'leaver', { stream: true }))
    await delay(LEAVER_ABORT_MS)
    leaver.abort()
    await delay(SWAP_MS - LEAVER_ABORT_MS)
    const swapEndedAt = performance.now()
    await swap.end()
    await rig.waitLoaded(rig.models.M)
    await Promise.all([oaStream.done, anStream.done])
    const heldUntil = Math.min(swapEndedAt, ...oaStream.frames().filter((f) => f.kind !== 'comment').map((f) => f.at))

    await t.test(`MGAP-C-081.1 a streaming chat completion held during a ${mode} swap receives 200 and event-stream headers within one second`, () => {
      assert.equal(oaStream.status, 200, `MGAP-C-081.1 (${mode}): ${oaStream.describe()}`)
      assert.equal(oaStream.contentType(), 'text/event-stream', 'MGAP-C-081.1: event-stream headers')
      const delayMs = oaStream.headDelayMs()
      assert.ok(delayMs !== null && delayMs <= OPEN_WITHIN_MS, `MGAP-C-081.1 (${mode}): headers after ${delayMs} ms`)
    })

    await t.test(`MGAP-C-080.2 a streaming chat completion held during a ${mode} swap receives a keep-alive at least every value:mgap.keepalive_s seconds`, () => {
      assert.ok(oaStream.headAt !== null && oaStream.headAt < heldUntil, `MGAP-C-080.2 (${mode}): the stream opened while held: ${oaStream.describe()}`)
      const held = framesBefore(oaStream, heldUntil)
      const gap = largestGapMs(held, oaStream.headAt ?? 0, heldUntil)
      assert.ok(gap <= MAX_GAP_MS, `MGAP-C-080.2 (${mode}): largest gap while held ${Math.round(gap)} ms, frames at ${held.map((f) => Math.round(f.at - oaStream.startedAt)).join(', ')}`)
    })

    await t.test(`MGAP-C-081.2 the keep-alives of a held streaming chat completion (${mode} swap) are comment lines, then the same stream carries the engine's chunks ending with [DONE]`, () => {
      const frames = oaStream.frames()
      const firstData = frames.findIndex((f) => f.kind !== 'comment')
      assert.ok(firstData > 0, `MGAP-C-081.2 (${mode}): comment lines before the reply: ${frames.map((f) => f.kind).join(',')}`)
      assert.ok(frames.slice(0, firstData).every((f) => f.kind === 'comment'), 'MGAP-C-081.2: every held frame is a comment line')
      const reply = frames.slice(firstData)
      assert.equal(chunkText(reply), PROBE_REPLY, `MGAP-C-081.2 (${mode}): the engine's chunks: ${oaStream.text.slice(-400)}`)
      assert.equal(reply.at(-1)?.data, '[DONE]', `MGAP-C-081.2 (${mode}): ends with [DONE]`)
      assert.equal(oaStream.ending, 'answered', 'MGAP-C-081.2: the daemon ended the stream after the reply')
    })

    await t.test(`MGAP-C-081.3 a streaming POST /v1/messages held during a ${mode} swap receives message_start within one second, pings while held, then the reply`, () => {
      assert.equal(anStream.status, 200, `MGAP-C-081.3 (${mode}): ${anStream.describe()}`)
      const frames = anStream.frames()
      assert.equal(frames[0]?.kind, 'message_start', `MGAP-C-081.3 (${mode}): opens with message_start: ${frames.map((f) => f.kind).join(',')}`)
      assert.ok(frames[0].at - anStream.startedAt <= OPEN_WITHIN_MS, `MGAP-C-081.3 (${mode}): message_start after ${Math.round(frames[0].at - anStream.startedAt)} ms`)
      const start = JSON.parse(frames[0].data ?? '{}') as { message?: { model?: string } }
      assert.equal(start.message?.model, rig.models.M.name, 'MGAP-C-081.3: message_start names the requested model')
      const firstContent = frames.findIndex((f) => f.kind === 'content_block_start' || f.kind === 'content_block_delta')
      assert.ok(firstContent > 0, `MGAP-C-081.3 (${mode}): the reply's content events follow: ${frames.map((f) => f.kind).join(',')}`)
      const held = frames.slice(1, firstContent).filter((f) => f.at < swapEndedAt)
      assert.ok(held.length > 0 && held.every((f) => f.kind === 'ping'), `MGAP-C-081.3 (${mode}): only pings while held: ${held.map((f) => f.kind).join(',')}`)
      const gap = largestGapMs(held, frames[0].at, swapEndedAt)
      assert.ok(gap <= MAX_GAP_MS, `MGAP-C-081.3 (${mode}): largest gap between pings ${Math.round(gap)} ms`)
      const text = frames
        .filter((f) => f.kind === 'content_block_delta')
        .map((f) => (JSON.parse(f.data ?? '{}') as { delta?: { text?: string } }).delta?.text ?? '')
        .join('')
      assert.equal(text, PROBE_REPLY, `MGAP-C-081.3 (${mode}): the reply's text`)
      assert.ok(frames.some((f) => f.kind === 'message_stop'), 'MGAP-C-081.3: the message ends')
    })

    await t.test(`MGAP-C-081.4 a held stream whose client disconnects during a ${mode} swap leaves the wait, and the swap and M's reload run as without it`, () => {
      assert.equal(leaver.ending, 'client_aborted', `MGAP-C-081.4 (${mode}): ${leaver.describe()}`)
      assert.equal(leaver.status, 200, `MGAP-C-081.4 (${mode}): its stream had opened before it left: ${leaver.describe()}`)
      assert.equal(rig.engine.requestsMarked('leaver').length, 0, `MGAP-C-081.4 (${mode}): the engine never received it`)
      assert.deepEqual(rig.starts().slice(startsBefore).map((s) => s.model), [rig.models.M.name], `MGAP-C-081.4 (${mode}): only M's reload ran`)
    })
  })
}

test('MGAP-C-081.5 a streaming chat completion made with no swap in progress gets no keep-alive before its first chunk and behaves as today', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await HeldRig.boot(t, { criterion: 'MGAP-C-081.5', gate: false })
  await rig.loadModel(rig.models.M)
  const plain = rig.v1('/v1/chat/completions', chatBody(rig.models.M.name, 'plain', { stream: true }))
  await plain.done

  assert.equal(plain.status, 200, `MGAP-C-081.5: ${plain.describe()}`)
  const frames = plain.frames()
  assert.equal(frames.filter((f) => f.kind === 'comment').length, 0, `MGAP-C-081.5: no keep-alive: ${frames.map((f) => f.kind).join(',')}`)
  assert.equal(chunkText(frames), PROBE_REPLY, 'MGAP-C-081.5: the engine chunks relayed')
  assert.equal(frames.at(-1)?.data, '[DONE]', 'MGAP-C-081.5: ends with [DONE]')
  const messages = rig.v1('/v1/messages', messagesBody(rig.models.M.name, 'plain-messages', { stream: true }))
  await messages.done
  const kinds = messages.frames().map((f) => f.kind)
  assert.equal(kinds[0], 'message_start', `MGAP-C-081.5: a messages stream with no swap opens as today: ${kinds.join(',')}`)
  assert.ok(kinds.includes('content_block_delta') && kinds.at(-1) === 'message_stop', `MGAP-C-081.5: ${kinds.join(',')}`)
})

for (const mode of SWAP_MODES) {
  test(`contract:mgap-held-streams slot-wait run (MGAP-C-081, MGAP-C-110): a held stream (${mode} swap) whose engine-slot wait times out after the reload ends with one in-stream error and no [DONE]`, { skip: SKIP_WINDOWS, timeout: 120_000 }, async (t) => {
    const rig = await HeldRig.boot(t, {
      criterion: 'MGAP-C-081 slot wait',
      gate: mode === 'gate',
      gateway: { gateAcquireTimeoutMs: 2_000 },
      modelProfile: { parallel: 1 },
    })
    await rig.loadModel(rig.models.M)
    assert.equal(rig.daemon.deps.manager.parallelSlots(), 1, 'precondition: M serves one generation at a time')
    const swap = await rig.swap(mode)
    // Queued first, so it takes the one engine slot when the model is back; the engine then holds its answer.
    const occupant = rig.v1('/v1/chat/completions', chatBody(rig.models.M.name, 'occupant'))
    await rig.checkpoint()
    const held = rig.v1('/v1/chat/completions', chatBody(rig.models.M.name, 'slot-wait', { stream: true }))
    await rig.checkpoint()
    assert.equal(held.status, 200, `the held stream opened at once: ${held.describe()}`)
    rig.engine.set({ holdChat: true })
    await swap.end()
    await rig.waitLoaded(rig.models.M)
    await held.done
    rig.engine.set({ holdChat: false })
    await occupant.done

    assert.equal(held.status, 200, `the held stream opened at once: ${held.describe()}`)
    assert.equal(held.contentType(), 'text/event-stream')
    const frames = held.frames()
    const errors = dataOf(frames).filter((d): d is { error: { code?: string; type?: string; message?: string } } => typeof d === 'object' && d !== null && 'error' in d)
    assert.equal(errors.length, 1, `exactly one in-stream error: ${held.text.slice(-400)}`)
    assert.ok(errors[0].error.message && errors[0].error.type, `the error has the OpenAI shape: ${JSON.stringify(errors[0])}`)
    assert.ok(!frames.some((f) => f.data === '[DONE]'), 'the stream ends with no [DONE]')
    assert.equal(rig.engine.requestsMarked('slot-wait').length, 0, 'the timed-out request never reached the engine')
    assert.equal(occupant.status, 200, `the occupant is answered once the engine lets go: ${occupant.describe()}`)
  })
}
