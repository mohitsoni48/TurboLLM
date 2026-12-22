// contract:mgap-held-other-model (checks.md): a chat completion naming a local model X other than the swapped-out M stays
// open, with no 503 and no "ComfyUI is rendering" refusal, while any holder of the GPU remains (queue phases running
// and reloading, a gate-only hold, a gate hold that outlasts the queue), is routed only after the GPU is released and
// M's reload has run, and is then answered as today's rules answer it with nothing held (MGAP-C-080.12, .13, .14;
// MGAP-C-110). Each run is made with auto-swap on and off; a control request with no swap in progress records what
// today's rules do with X in that mode. The keep-alive cadence is set to 1 s through the gateway seam so the open
// streams' keep-alives are seen within the shortened observation window (the shipped cadence is measured in
// held-streams.test.ts).
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-timeout=120000 src/media/api/test/held-other-model.test.ts
import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { chatBody, HeldRig } from './test-support/held-rig'
import { largestGapMs, type WireRequest } from './test-support/held-wire-client'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'
const PING_MS = 1_000
/** How long each run watches the held requests for a refusal (sampled every second). */
const WATCH_MS = 5_000
const OPEN_WITHIN_MS = 1_000
const REFUSAL_TEXT = /ComfyUI is rendering|engine_busy/

interface ControlAnswer {
  status: number | null
  model: string | null
}

/** Boots the rig, records how today's rules answer a request for X with M loaded and nothing held, then leaves M
 *  loaded. */
async function bootWithControl(t: TestContext, criterion: string, autoSwap: boolean, gate: boolean): Promise<{ rig: HeldRig; control: ControlAnswer }> {
  const rig = await HeldRig.boot(t, { criterion, gate, autoSwap, gateway: { pingIntervalMs: PING_MS } })
  await rig.loadModel(rig.models.M)
  const control = rig.v1('/v1/chat/completions', chatBody(rig.models.X.name, 'control'))
  await control.done
  const answered = rig.engine.requestsMarked('control')[0]
  if (rig.daemon.deps.manager.status().model?.key !== rig.models.M.key) await rig.loadModel(rig.models.M)
  return { rig, control: { status: control.status, model: answered?.model ?? null } }
}

/** Samples `requests` every second for `ms`: none may get a status line other than an opened stream's 200, and no
 *  stream may carry anything but keep-alive comments. */
async function watchHeld(requests: readonly WireRequest[], ms: number, what: string): Promise<void> {
  for (let waited = 0; waited < ms; waited += 1_000) {
    await delay(1_000)
    for (const request of requests) assertStillHeld(request, what)
  }
}

function assertStillHeld(request: WireRequest, what: string): void {
  assert.doesNotMatch(request.text, REFUSAL_TEXT, `${what}: no refusal text`)
  assert.equal(request.settled, false, `${what}: still open, but ${request.describe()}`)
  if (request.status === null) return
  assert.equal(request.status, 200, `${what}: only an opened stream has a status line: ${request.describe()}`)
  assert.ok(request.frames().every((f) => f.kind === 'comment'), `${what}: only keep-alives while held: ${request.describe()}`)
}

/** Fails unless the stream opened within a second and got a keep-alive at least every PING_MS while held. */
function assertOpenedWithKeepAlives(stream: WireRequest, heldUntil: number, what: string): void {
  const opened = stream.headDelayMs()
  assert.ok(opened !== null && opened <= OPEN_WITHIN_MS, `${what}: the stream opened within one second (${opened} ms)`)
  assert.equal(stream.contentType(), 'text/event-stream', `${what}: event-stream headers`)
  const held = stream.frames().filter((f) => f.at < heldUntil)
  const gap = largestGapMs(held, stream.headAt ?? 0, heldUntil)
  assert.ok(gap <= PING_MS + 500, `${what}: keep-alive gaps up to ${Math.round(gap)} ms`)
}

/** The start of M after `from` starts: its reload. */
function reloadOfM(rig: HeldRig, from: number): { at: number; index: number } {
  const later = rig.starts().slice(from)
  const index = later.findIndex((s) => s.model === rig.models.M.name)
  assert.ok(index >= 0, `M was loaded again: ${later.map((s) => s.model).join(', ')}`)
  return { at: later[index].at, index }
}

/** Fails unless the request marked `marker` was routed after M's reload and answered as the control was. */
function assertAnsweredAfterReload(rig: HeldRig, request: WireRequest, marker: string, control: ControlAnswer, reloadAt: number, what: string): void {
  assert.equal(request.status, control.status, `${what}: answered as the control run (${control.status}): ${request.describe()}`)
  const reached = rig.engine.requestsMarked(marker)
  if (control.model === null) {
    assert.equal(reached.length, 0, `${what}: as the control, not sent to an engine`)
    return
  }
  assert.equal(reached.length, 1, `${what}: reached the engine once`)
  assert.equal(reached[0].model, control.model, `${what}: answered by ${control.model}, as the control`)
  assert.ok(reached[0].at >= reloadAt, `${what}: routed only after M's reload started`)
}

/** Fails unless M's reload was the first load after the swap (X never took its place). */
function assertReloadFirst(rig: HeldRig, from: number, what: string): void {
  const later = rig.starts().slice(from).map((s) => s.model)
  assert.equal(later[0], rig.models.M.name, `${what}: M's reload is the first load after the swap: ${later.join(', ')}`)
}

for (const autoSwap of [true, false]) {
  const swapLabel = `auto-swap ${autoSwap ? 'on' : 'off'}`

  test(`MGAP-C-080.12 during a queue swap (${swapLabel}) a chat completion naming another local model stays open through running and reloading and is routed as today only after M's reload`, { skip: SKIP_WINDOWS }, async (t) => {
    const { rig, control } = await bootWithControl(t, 'MGAP-C-080.12', autoSwap, false)
    const swap = await rig.swap('queue')
    const from = rig.starts().length
    const qOther = rig.v1('/v1/chat/completions', chatBody(rig.models.X.name, 'q-other'))
    const qOtherStream = rig.v1('/v1/chat/completions', chatBody(rig.models.X.name, 'q-other-stream', { stream: true }))
    await watchHeld([qOther, qOtherStream], WATCH_MS, `MGAP-C-080.12 (${swapLabel}) phase running`)
    assert.equal(await rig.queuePhase(), 'running', 'MGAP-C-080.12: the queue phase read running while watched')
    rig.holdLoads()
    await swap.end()
    await rig.waitStarts(from + 1)
    assert.equal(await rig.queuePhase(), 'reloading', 'MGAP-C-080.12: the queue phase reads reloading')
    await rig.checkpoint()
    assertStillHeld(qOther, `MGAP-C-080.12 (${swapLabel}) phase reloading`)
    assertStillHeld(qOtherStream, `MGAP-C-080.12 (${swapLabel}) phase reloading, stream`)
    const heldUntil = performance.now()
    rig.releaseLoads()
    await Promise.all([qOther.done, qOtherStream.done])

    const reload = reloadOfM(rig, from)
    assertReloadFirst(rig, from, `MGAP-C-080.12 (${swapLabel})`)
    assertOpenedWithKeepAlives(qOtherStream, heldUntil, `MGAP-C-080.12 (${swapLabel}) stream`)
    assertAnsweredAfterReload(rig, qOther, 'q-other', control, reload.at, `MGAP-C-080.12 (${swapLabel})`)
    assert.ok(qOtherStream.frames().some((f) => f.data === '[DONE]') === (control.status === 200), `MGAP-C-080.12 (${swapLabel}): the stream ends as the control: ${qOtherStream.text.slice(-300)}`)
  })

  test(`MGAP-C-080.13 during a gate-only hold (${swapLabel}) a chat completion naming another local model stays open with no 503 and is routed as today once the gate node releases; a client that leaves changes nothing`, { skip: SKIP_WINDOWS }, async (t) => {
    const { rig, control } = await bootWithControl(t, 'MGAP-C-080.13', autoSwap, true)
    const swap = await rig.swap('gate')
    const from = rig.starts().length
    const gOther = rig.v1('/v1/chat/completions', chatBody(rig.models.X.name, 'g-other'))
    const gOtherStream = rig.v1('/v1/chat/completions', chatBody(rig.models.X.name, 'g-other-stream', { stream: true }))
    const gLeaver = rig.v1('/v1/chat/completions', chatBody(rig.models.X.name, 'g-leaver'))
    await watchHeld([gOther, gOtherStream, gLeaver], WATCH_MS, `MGAP-C-080.13 (${swapLabel})`)
    assert.equal(await rig.queuePhase(), 'idle', 'MGAP-C-080.13: the queue phase reads idle throughout a gate-only hold')
    gLeaver.abort()
    await gLeaver.done
    const heldUntil = performance.now()
    await swap.end()
    await Promise.all([gOther.done, gOtherStream.done])
    await rig.waitStarts(from + 1)
    await rig.checkpoint()

    const reload = reloadOfM(rig, from)
    assertReloadFirst(rig, from, `MGAP-C-080.13 (${swapLabel})`)
    assertOpenedWithKeepAlives(gOtherStream, heldUntil, `MGAP-C-080.13 (${swapLabel}) stream`)
    assertAnsweredAfterReload(rig, gOther, 'g-other', control, reload.at, `MGAP-C-080.13 (${swapLabel})`)
    assert.equal(gLeaver.ending, 'client_aborted', `MGAP-C-080.13 (${swapLabel}): g_leaver closed from the client side: ${gLeaver.describe()}`)
    assert.equal(rig.engine.requestsMarked('g-leaver').length, 0, `MGAP-C-080.13 (${swapLabel}): the engine never received g_leaver`)
    const xLoads = rig.starts().slice(from).filter((s) => s.model === rig.models.X.name).length
    assert.equal(xLoads, control.model === rig.models.X.name ? 1 : 0, `MGAP-C-080.13 (${swapLabel}): X loaded only for the requests still waiting`)
  })

  test(`MGAP-C-080.14 when the queue drains while the gate node still holds (${swapLabel}), a chat completion for another local model stays open after the phase reads idle and is routed only once the gate node releases`, { skip: SKIP_WINDOWS }, async (t) => {
    const { rig, control } = await bootWithControl(t, 'MGAP-C-080.14', autoSwap, true)
    const swap = await rig.swap('queue')
    await (await rig.gateAcquire()).text()
    const from = rig.starts().length
    const dOther = rig.v1('/v1/chat/completions', chatBody(rig.models.X.name, 'd-other'))
    await rig.checkpoint()
    assertStillHeld(dOther, `MGAP-C-080.14 (${swapLabel}) during the queue`)
    await swap.end()
    assert.equal(await rig.queuePhase(), 'idle', 'MGAP-C-080.14: the queue phase reads idle once j1 ended')
    await watchHeld([dOther], WATCH_MS, `MGAP-C-080.14 (${swapLabel}) after idle`)
    assert.equal(rig.starts().length, from, `MGAP-C-080.14 (${swapLabel}): nothing loaded while the gate node holds`)
    const releasedAt = Date.now()
    await (await rig.gateRelease()).text()
    await dOther.done
    await rig.waitStarts(from + 1)

    const reload = reloadOfM(rig, from)
    assert.ok(reload.at >= releasedAt, 'MGAP-C-080.14: M was reloaded only after the gate node released')
    assertReloadFirst(rig, from, `MGAP-C-080.14 (${swapLabel})`)
    assertAnsweredAfterReload(rig, dOther, 'd-other', control, reload.at, `MGAP-C-080.14 (${swapLabel})`)
  })
}
