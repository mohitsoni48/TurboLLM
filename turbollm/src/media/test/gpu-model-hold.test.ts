// The model hold rule (MGEN-C-031, MGEN-C-104): flow:mgen-chat-held-during-swap (031.1, .2),
// flow:mgen-user-load-during-queue (031.3), flow:mgen-held-through-reload (031.4), flow:mgen-gate-only-hold (031.6,
// .7, .8) and flow:mgen-reload-failure (033.1, .2). A held chat turn is an open event stream with no end; a held
// model request is still pending once the router has run every step it takes without I/O (gpu-requests.ts). Today the
// daemon refuses both at once.
import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import { GpuRig } from './test-support/gpu-rig'
import { assertChatHeld, assertHeld } from './test-support/gpu-requests'
import { LOAD_OPTIONS_CTX, STAND_IN_REPLY, startedWithCtx } from './test-support/gpu-stand-in'
import { specStrings } from './test-support/vectors'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'

async function heldRig(t: TestContext, criterion: string, gate = false): Promise<GpuRig> {
  const rig = await GpuRig.boot(t, { criterion, gate })
  await rig.loadModel(rig.models.M)
  return rig
}

/** Submits `count` held jobs and waits until the first renders (the model unloaded). */
async function queueOf(rig: GpuRig, count: number): Promise<string[]> {
  const jobs: string[] = []
  for (let i = 0; i < count; i++) jobs.push(await rig.submit(`job ${i + 1}`, { holdBeforeStep: 0 }))
  await rig.stage(jobs[0], 'rendering')
  return jobs
}

async function drain(rig: GpuRig, jobs: string[]): Promise<void> {
  for (const job of jobs) {
    await rig.stage(job, 'rendering')
    rig.backend.release(job)
    await rig.ended(job)
  }
}

test('MGEN-C-031.1 a chat request made during a swap is held and answered after the reload, with no error', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await heldRig(t, 'MGEN-C-031.1')
  const jobs = await queueOf(rig, 3)
  const turn = rig.chatTurn()
  const request = rig.modelRequest(rig.models.M)
  await assertChatHeld(turn, 'MGEN-C-031.1 chat_turn during the swap')
  await assertHeld(request, rig.settleStarts(), 'MGEN-C-031.1 model_request during the swap')
  const startsWhileHeld = rig.starts().length
  await drain(rig, jobs)
  await rig.waitLoaded(rig.models.M)

  const answered = await turn.result
  assert.ok(answered.ok && answered.value.refusal === null && answered.value.error === null, `MGEN-C-031.1: ${turn.describe()}`)
  assert.equal(answered.value.reply, STAND_IN_REPLY, 'MGEN-C-031.1: a normal reply after the reload')
  const routed = await request.result
  assert.ok(routed.ok && 'target' in routed.value, `MGEN-C-031.1: model_request ended ${request.describe()}`)
  assert.equal(rig.starts().length, startsWhileHeld + 1, 'MGEN-C-031.1: the held requests are served by the one reload')
})

test('MGEN-C-031.2 while a request is held the model wait state reads waiting with the queued count, dropping as jobs end', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await heldRig(t, 'MGEN-C-031.2')
  const jobs = await queueOf(rig, 3)
  const turn = rig.chatTurn()
  await assertChatHeld(turn, 'MGEN-C-031.2 chat_turn during the swap')
  const w1 = await rig.daemon.client.modelWait()
  rig.backend.release(jobs[0])
  await rig.ended(jobs[0])
  await rig.stage(jobs[1], 'rendering')
  const w2 = await rig.daemon.client.modelWait()

  assert.deepEqual(w1.body, { held: true, reads: 'mgen.chat.waiting_for_media', count: 2, model: null }, `MGEN-C-031.2: w1 ${w1.status}`)
  assert.deepEqual(w2.body, { held: true, reads: 'mgen.chat.waiting_for_media', count: 1, model: null }, `MGEN-C-031.2: w2 ${w2.status}`)
  const counts = rig.log.named('mgen.model_wait').map((e) => e.data.count)
  assert.ok(counts.includes(2) && counts.includes(1), `MGEN-C-031.2: a model-wait event at each change, got counts ${JSON.stringify(counts)}`)
  assert.equal(turn.settled, false, `MGEN-C-031.2: the turn stays held: ${turn.describe()}`)
  await drain(rig, jobs.slice(1))
  await turn.result
})

test('MGEN-C-031.3 a load of model X requested during the queue leaves X loaded after the drain, and M is not loaded', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await heldRig(t, 'MGEN-C-031.3')
  const jobs = await queueOf(rig, 2)
  const afterUnload = rig.starts().length
  const load = await rig.requestLoad(rig.models.X, 6_144)
  await rig.settleStarts()
  const whileQueued = await rig.engineStatus()
  await drain(rig, jobs)
  await rig.waitLoaded(rig.models.X)

  assert.equal(load.status, 202, `MGEN-C-031.3: the load of X answered ${load.status} ${await load.text()}`)
  assert.notEqual(whileQueued.state, 'error', `MGEN-C-031.3: the held load shows a failed-load state: ${JSON.stringify(whileQueued)}`)
  const loads = rig.starts().slice(afterUnload)
  assert.deepEqual(loads.map((s) => s.model), ['model-x'], 'MGEN-C-031.3: X loads in place of the reload, M is never loaded')
  assert.ok(startedWithCtx(loads[0], 6_144), 'MGEN-C-031.3: X has its requested options')
})

test('MGEN-C-031.4 a request held after the last job ended reads reloading naming the model until the model is loaded and it is answered', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await heldRig(t, 'MGEN-C-031.4', true)
  const jobs = await queueOf(rig, 1)
  const turn = rig.chatTurn()
  await assertChatHeld(turn, 'MGEN-C-031.4 chat_turn while the job renders')
  const whileRunning = await rig.daemon.client.modelWait()
  rig.engine.control({ holdLoads: true })
  await drain(rig, jobs)
  await rig.log.waitFor((e) => e.event === 'mgen.model_wait' && e.data.reads === 'mgen.stage.reloading', 'model wait switches to reloading')
  const whileReloading = await rig.daemon.client.modelWait()
  const heldThroughReload = !turn.settled
  rig.engine.control({ holdLoads: false })
  const answered = await turn.result

  assert.equal(whileRunning.body.reads, 'mgen.chat.waiting_for_media', `MGEN-C-031.4: while running ${JSON.stringify(whileRunning.body)}`)
  assert.deepEqual(whileReloading.body, { held: true, reads: 'mgen.stage.reloading', count: null, model: rig.models.M.name }, 'MGEN-C-031.4: while reloading')
  assert.ok(heldThroughReload, 'MGEN-C-031.4: the turn was answered before M finished loading')
  assert.ok(answered.ok && answered.value.reply === STAND_IN_REPLY, `MGEN-C-031.4: ${turn.describe()}`)
})

test('MGEN-C-031.6 during a gate-only hold a chat request for the unloaded model is held and answered after the release and reload', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await heldRig(t, 'MGEN-C-031.6', true)
  const before = rig.starts().length
  await (await rig.gateAcquire()).text()
  await rig.waitUnloaded()
  const turn = rig.chatTurn(rig.models.M.key)
  await assertChatHeld(turn, 'MGEN-C-031.6 chat_turn during the gate-only hold')
  const phaseDuring = await rig.daemon.client.queue()
  assert.equal(phaseDuring.body.phase, 'idle', `MGEN-C-031.6: queue snapshot ${phaseDuring.status} ${JSON.stringify(phaseDuring.body)}`)
  assert.equal(phaseDuring.body.hold_reason, 'gate_node')
  await rig.gateRelease()
  await rig.waitLoaded(rig.models.M)
  const answered = await turn.result

  assert.ok(answered.ok && answered.value.reply === STAND_IN_REPLY, `MGEN-C-031.6: ${turn.describe()}`)
  const reloads = rig.starts().slice(before)
  assert.ok(reloads.length === 1 && startedWithCtx(reloads[0], LOAD_OPTIONS_CTX), `MGEN-C-031.6: one reload of M with O: ${JSON.stringify(reloads)}`)
})

test('MGEN-C-031.7 during a gate-only hold a request naming another model is held and proceeds only after the release', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await heldRig(t, 'MGEN-C-031.7', true)
  const before = rig.starts().length
  await (await rig.gateAcquire()).text()
  await rig.waitUnloaded()
  const request = rig.modelRequest(rig.models.X)
  await assertHeld(request, rig.settleStarts(), 'MGEN-C-031.7 model_request for X during the gate-only hold')
  await rig.settleStarts()
  assert.equal(rig.starts().length, before, 'MGEN-C-031.7: X was loaded during the gate-only hold')
  await rig.gateRelease()
  const routed = await request.result

  assert.ok(routed.ok && 'target' in routed.value, `MGEN-C-031.7: ${request.describe()}`)
  assert.equal(rig.daemon.deps.manager.status().model?.key, rig.models.X.key, 'MGEN-C-031.7: X is loaded after the release')
})

test('MGEN-C-031.8 during a gate-only hold, also after the queue drained, a held request reads ComfyUI rendering and never reloading', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await heldRig(t, 'MGEN-C-031.8', true)
  await (await rig.gateAcquire()).text()
  await rig.waitUnloaded()
  const turn = rig.chatTurn()
  await assertChatHeld(turn, 'MGEN-C-031.8 chat_turn during the gate-only hold')
  const waitDuring = await rig.daemon.client.modelWait()
  await rig.gateRelease()
  await rig.waitLoaded(rig.models.M)
  await turn.result

  const j1 = await rig.submit('drains while the gate holds', { holdBeforeStep: 0 })
  await rig.stage(j1, 'rendering')
  await (await rig.gateAcquire()).text()
  const drainTurn = rig.chatTurn()
  rig.backend.release(j1)
  await rig.ended(j1)
  const waitAfterDrain = await rig.daemon.client.modelWait()
  const drained = await rig.daemon.client.queue()
  const stillHeld = !drainTurn.settled
  await rig.gateRelease()
  await rig.waitLoaded(rig.models.M)
  await drainTurn.result

  const gateOnly = { held: true, reads: 'mgen.status.comfyui_rendering', count: null, model: null }
  assert.deepEqual(waitDuring.body, gateOnly, 'MGEN-C-031.8: gate-only hold')
  assert.deepEqual(waitAfterDrain.body, gateOnly, 'MGEN-C-031.8: after the queue drained while the gate node holds')
  assert.equal(drained.body.phase, 'idle')
  assert.equal(drained.body.hold_reason, 'gate_node')
  assert.ok(stillHeld, `MGEN-C-031.8: the turn after the drain was not held: ${drainTurn.describe()}`)
  const heldEvents = rig.log.named('mgen.model_wait').filter((e) => e.data.reads === 'mgen.status.comfyui_rendering')
  assert.ok(heldEvents.length >= 2, 'MGEN-C-031.8: a model-wait event with ComfyUI rendering when each request was held')
})

/** flow:mgen-reload-failure: two jobs, a held chat turn, and M's next load made to fail after the unload. */
async function reloadFailureRun(t: TestContext, criterion: string) {
  const rig = await heldRig(t, criterion)
  const jobs = await queueOf(rig, 2)
  const turn = rig.chatTurn()
  await assertChatHeld(turn, `${criterion} chat_turn during the swap`)
  rig.engine.control({ failModels: ['model-m'] })
  await drain(rig, jobs)
  const answered = await turn.result
  await rig.waitUnloaded()
  return { rig, jobs, answered }
}

test('MGEN-C-033.1 a forced reload failure shows the existing failed-load state and the held chat request ends with reload_failed', { skip: SKIP_WINDOWS }, async (t) => {
  const { rig, answered } = await reloadFailureRun(t, 'MGEN-C-033.1')
  const engine = await rig.engineStatus()
  const after = await rig.daemon.client.queue()

  assert.equal(engine.state, 'error', `MGEN-C-033.1: no failed-load state after the reload failed: ${JSON.stringify(engine)}`)
  assert.ok(engine.error?.message, 'MGEN-C-033.1: the failed-load state carries its reason')
  const expected = specStrings()['mgen.error.reload_failed'].replace('{model}', rig.models.M.name)
  assert.ok(answered.ok && answered.value.error?.message === expected, `MGEN-C-033.1: the held turn ended ${JSON.stringify(answered)}`)
  assert.equal(after.body.phase, 'idle', 'MGEN-C-033.1: the queue phase returns to idle')
})

test('MGEN-C-033.2 after a failed reload the queue media items are all still readable', { skip: SKIP_WINDOWS }, async (t) => {
  const { rig, jobs } = await reloadFailureRun(t, 'MGEN-C-033.2')
  for (const job of jobs) {
    const status = await rig.daemon.client.status(job)
    const mediaIds = status.body.media_ids ?? []
    assert.equal(mediaIds.length, 1, `MGEN-C-033.2: ${job} has its media item: ${JSON.stringify(status.body)}`)
    const file = await rig.daemon.client.mediaFile(mediaIds[0])
    assert.equal(file.status, 200, `MGEN-C-033.2: media ${mediaIds[0]} is not readable`)
    assert.ok(file.bytes.length > 0)
  }
})
