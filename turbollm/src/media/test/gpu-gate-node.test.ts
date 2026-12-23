// One hold shared by the queue and the ComfyUI gate node (MGEN-C-034): flow:mgen-gate-node-shared-hold (034.1, .2),
// flow:mgen-release-during-unload at the guard level (034.4, .5; plan section 7.1, suspected bug SB-2) and
// flow:mgen-own-prompts-skip-gate (034.6). TurboLLM marks its own ComfyUI prompts with
// `extra_data.turbollm = { job: <job id> }`, the marker the gate node of this release skips.
import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import { ComfyStub } from './test-support/comfy-stub'
import { GateCallRecorder, type QueueItem, runGateNode } from './test-support/gpu-gate-node'
import { guardWithSlowUnload, MODEL_M } from './test-support/gpu-guard-double'
import { eventually, GpuRig } from './test-support/gpu-rig'
import { LOAD_OPTIONS_CTX, startedWithCtx } from './test-support/gpu-stand-in'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'

async function gateRig(t: TestContext, criterion: string): Promise<GpuRig> {
  const rig = await GpuRig.boot(t, { criterion, gate: true })
  await rig.loadModel(rig.models.M)
  return rig
}

test('MGEN-C-034.1 a job starting while the gate node holds causes no unload, and the model is reloaded only after both release', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await gateRig(t, 'MGEN-C-034.1')
  const before = rig.starts().length
  await (await rig.gateAcquire()).text()
  assert.equal(rig.unloads.length, 1, 'MGEN-C-034.1: the gate acquire unloads M')
  const job = await rig.submit('while the gate node holds')
  await rig.ended(job)
  await rig.settleStarts()
  const startsAfterJob = rig.starts().length - before
  await rig.gateRelease()
  await rig.waitLoaded(rig.models.M)

  assert.equal(rig.unloads.length, 1, 'MGEN-C-034.1: the job start caused a second unload')
  assert.equal(startsAfterJob, 0, 'MGEN-C-034.1: M was loaded while the gate node still held')
  const reloads = rig.starts().slice(before)
  assert.ok(reloads.length === 1 && startedWithCtx(reloads[0], LOAD_OPTIONS_CTX), `MGEN-C-034.1: one reload of M with O: ${JSON.stringify(reloads)}`)
})

test('MGEN-C-034.2 a gate node acquire during a running queue causes no unload and the drain does not reload while it holds', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await gateRig(t, 'MGEN-C-034.2')
  const before = rig.starts().length
  const job = await rig.submit('queue first', { holdBeforeStep: 0 })
  await rig.stage(job, 'rendering')
  await (await rig.gateAcquire()).text()
  const unloadsAfterGate = rig.unloads.length
  rig.backend.release(job)
  await rig.ended(job)
  const drained = await rig.daemon.client.queue()
  await rig.settleStarts()
  const startsAtDrain = rig.starts().length - before
  await rig.gateRelease()
  await rig.waitLoaded(rig.models.M)

  assert.equal(unloadsAfterGate, 1, 'MGEN-C-034.2: one unload, from the queue, none at the gate acquire')
  assert.equal(drained.body.hold_reason, 'gate_node', `MGEN-C-034.2: at the drain ${drained.status} ${JSON.stringify(drained.body)}`)
  assert.equal(startsAtDrain, 0, 'MGEN-C-034.2: the drain reloaded M while the gate node held')
  assert.equal(rig.starts().length - before, 1, 'MGEN-C-034.2: one load after the gate release')
})

test('MGEN-C-034.4 a gate node release arriving while its own acquire is still unloading leaves no holder and the model is loaded again', async () => {
  const { guard, unloadBegun, finishUnload, starts } = guardWithSlowUnload()
  try {
    const acquiring = guard.acquire('gateNode')
    await unloadBegun()
    const releasing = guard.release('gateNode')
    finishUnload()
    await Promise.all([acquiring, releasing])

    assert.equal(guard.isBlocked(), false, 'MGEN-C-034.4: loads stay blocked after the release (a hold left with no holder)')
    assert.equal(guard.gpuClaimed(), false, 'MGEN-C-034.4: the GPU stays claimed')
    await eventually(() => starts.length > 0, 'MGEN-C-034.4: M is loaded again once the unload ends', 5_000)
    assert.deepEqual(starts, [MODEL_M], 'MGEN-C-034.4: exactly one reload, of M with its options')
    assert.doesNotThrow(() => guard.refuseLoadWhileHeld(), 'MGEN-C-034.4: a later model load is held')
    assert.deepEqual(guard.snapshot().holders, [], 'MGEN-C-034.4: no holder remains')
  } finally {
    guard.stop()
  }
})

test('MGEN-C-034.5 a gate node release arriving while the queue acquire is still unloading leaves the queue the only holder', async () => {
  const { guard, unloadBegun, finishUnload, starts } = guardWithSlowUnload()
  try {
    const acquiring = guard.acquire('queue')
    await unloadBegun()
    const stray = guard.release('gateNode')
    finishUnload()
    await Promise.all([acquiring, stray])

    assert.deepEqual(guard.snapshot().holders, ['queue'], `MGEN-C-034.5: holders after the stray release ${JSON.stringify(guard.snapshot())}`)
    assert.equal(guard.isBlocked(), true, 'MGEN-C-034.5: the queue still holds the GPU')
    assert.deepEqual(starts, [], 'MGEN-C-034.5: a reload started while the queue holds')
    await guard.release('queue')
    await eventually(() => starts.length > 0, 'MGEN-C-034.5: the queue release loads M again', 5_000)
    assert.deepEqual(starts, [MODEL_M], 'MGEN-C-034.5: exactly one reload, of M with its options')
  } finally {
    guard.stop()
  }
})

test('MGEN-C-034.6 a TurboLLM job makes the installed gate node send no acquire and no release, and the hold reason reads queue only', { skip: SKIP_WINDOWS }, async (t) => {
  const stub = await new ComfyStub().start()
  const recorder = await new GateCallRecorder().start()
  t.after(async () => {
    await stub.stop()
    await recorder.stop()
  })
  // Control first: a prompt a user posts to ComfyUI directly passes the node's hooks and takes the GPU.
  await runGateNode(recorder, [[1, 'user-prompt', {}, { client_id: 'comfyui-user' }, ['9']]])
  assert.deepEqual([recorder.count('acquire'), recorder.count('release')], [1, 1], 'control: the gate node holds for a direct prompt')
  recorder.calls.length = 0

  const rig = await GpuRig.boot(t, { criterion: 'MGEN-C-034.6', gate: true, comfyUrl: stub.url })
  await rig.loadModel(rig.models.M)
  const j1 = await rig.submit('own prompt one')
  const j2 = await rig.submit('own prompt two')
  await rig.ended(j1)
  await rig.ended(j2)
  await rig.waitLoaded(rig.models.M)
  const prompts = await stub.waitForPrompts(2)
  const items: QueueItem[] = prompts.map((p, i) => [i + 2, p.id, p.graph, p.extraData, ['9']])
  await runGateNode(recorder, items)

  assert.deepEqual(prompts.map((p) => p.extraData.turbollm), [{ job: j1 }, { job: j2 }], 'MGEN-C-034.6: TurboLLM marks its own prompts')
  assert.deepEqual(recorder.calls, [], 'MGEN-C-034.6: the gate node called acquire or release for TurboLLM prompts')
  const reasons = rig.log.named('mgen.queue').map((e) => e.data.hold_reason)
  assert.ok(reasons.includes('queue'), `MGEN-C-034.6: the queue held the GPU for the jobs: ${JSON.stringify(reasons)}`)
  assert.deepEqual(reasons.filter((r) => r === 'gate_node' || r === 'both'), [], 'MGEN-C-034.6: the hold reason named the gate node')
})
