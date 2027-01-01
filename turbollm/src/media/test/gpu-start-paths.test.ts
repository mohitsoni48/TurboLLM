// Every model start path waits on the GPU hold (MGEN-C-035, suspected bug SB-1): flow:mgen-restart-waits-on-hold
// (035.1, .2, .3) and flow:mgen-restart-failure (035.4); and the start after a restart mid-swap,
// flow:mgen-restart-reloads-swapped-model (MGEN-C-060.3, .5, .6). Model process starts are read from the stand-in's
// starts.log (the process probe); "Load the last model at startup" is `autoLoadOnStart`.
import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import type { ModelEntry } from '../../models/scanner'
import { ENGINE_B_ID, GpuRig } from './test-support/gpu-rig'
import { LOAD_OPTIONS_CTX, startedWithCtx } from './test-support/gpu-stand-in'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'

async function startRig(t: TestContext, criterion: string, opts: { engineB?: boolean; autoLoadOnStart?: boolean } = {}): Promise<GpuRig> {
  const rig = await GpuRig.boot(t, { criterion, gate: true, ...opts })
  await rig.loadModel(rig.models.M)
  return rig
}

test('MGEN-C-035.1 a same-engine Restart during a queue render starts no model process until the last job ends, then loads M once', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await startRig(t, 'MGEN-C-035.1')
  const j1 = await rig.submit('one', { holdBeforeStep: 0 })
  const j2 = await rig.submit('two', { holdBeforeStep: 0 })
  await rig.stage(j1, 'rendering')
  const before = rig.starts().length
  const restart = await rig.restartEngine()
  assert.equal(restart.status, 202)
  await rig.settleStarts()
  assert.equal(rig.starts().length, before, 'MGEN-C-035.1: Restart started a model process during the render')
  rig.backend.release(j1)
  await rig.ended(j1)
  await rig.stage(j2, 'rendering')
  await rig.settleStarts()
  assert.equal(rig.starts().length, before, 'MGEN-C-035.1: a model process started after j1 although j2 still renders')
  rig.backend.release(j2)
  await rig.ended(j2)
  await rig.waitLoaded(rig.models.M)
  await rig.settleStarts()

  const loads = rig.starts().slice(before)
  assert.equal(loads.length, 1, `MGEN-C-035.1: the restart took the place of the reload: ${JSON.stringify(loads)}`)
  assert.ok(loads[0].model === 'model-m' && startedWithCtx(loads[0], LOAD_OPTIONS_CTX), 'MGEN-C-035.1: M loaded once with O')
  assert.notEqual((await rig.engineStatus()).state, 'error', 'MGEN-C-035.1: the Engines card shows a failed load')
})

test('MGEN-C-035.2 a same-engine Restart during a gate-only hold starts no model process until the gate node releases', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await startRig(t, 'MGEN-C-035.2')
  await (await rig.gateAcquire()).text()
  await rig.waitUnloaded()
  const before = rig.starts().length
  const restart = await rig.restartEngine()
  assert.equal(restart.status, 202)
  await rig.settleStarts()
  assert.equal(rig.starts().length, before, 'MGEN-C-035.2: Restart started a model process while the gate node holds the GPU')
  await rig.gateRelease()
  await rig.waitLoaded(rig.models.M)

  assert.deepEqual(rig.starts().slice(before).map((s) => s.model), ['model-m'], 'MGEN-C-035.2: one start of M after the release')
})

/** One path of run each_path_during_queue: started during a render, still held after the job ends while the gate
 *  node holds, and started only after the gate release, loading `expected`. */
async function pathWaitsOnHold(rig: GpuRig, label: string, start: () => Promise<Response>, expected: ModelEntry): Promise<void> {
  const job = await rig.submit(`render during ${label}`, { holdBeforeStep: 0 })
  await rig.stage(job, 'rendering')
  const before = rig.starts().length
  assert.equal((await start()).status, 202, `MGEN-C-035.3 ${label}: refused`)
  await rig.settleStarts()
  assert.equal(rig.starts().length, before, `MGEN-C-035.3 ${label}: a model process started while the job renders`)
  await (await rig.gateAcquire()).text()
  rig.backend.release(job)
  await rig.ended(job)
  await rig.settleStarts()
  assert.equal(rig.starts().length, before, `MGEN-C-035.3 ${label}: a model process started while the gate node still holds`)
  await rig.gateRelease()
  await rig.waitLoaded(expected)
  assert.deepEqual(rig.starts().slice(before).map((s) => s.model), [expected.name], `MGEN-C-035.3 ${label}: one start after the release`)
}

test('MGEN-C-035.3 while the queue holds, a load, a restart on another engine and a same-engine restart start nothing before the last release', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await startRig(t, 'MGEN-C-035.3', { engineB: true })
  const { M, X } = rig.models
  await pathWaitsOnHold(rig, 'load of X', () => rig.requestLoad(X), X)
  await rig.loadModel(M)
  rig.daemon.deps.store.update((c) => {
    c.activeEngineId = ENGINE_B_ID
  })
  await pathWaitsOnHold(rig, 'restart on engine B', () => rig.restartEngine(), M)
  assert.equal(rig.daemon.deps.manager.currentOpts()?.engine.id, ENGINE_B_ID, 'MGEN-C-035.3: M runs on engine B')
  await pathWaitsOnHold(rig, 'restart on the same engine', () => rig.restartEngine(), M)
})

test('MGEN-C-035.4 a same-engine restart that fails, with no hold or after being held, shows the failed-load state and never success', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await startRig(t, 'MGEN-C-035.4')
  rig.engine.control({ failModels: ['model-m'] })
  const noHoldStarts = rig.starts().length
  assert.equal((await rig.restartEngine()).status, 202)
  await rig.waitStarts(noHoldStarts + 1)
  await rig.waitUnloaded()
  const afterNoHold = await rig.engineStatus()
  assert.equal(afterNoHold.state, 'error', `MGEN-C-035.4 no_hold: ${JSON.stringify(afterNoHold)}`)
  assert.ok(afterNoHold.error?.message, 'MGEN-C-035.4 no_hold: the failed-load state carries its reason')

  rig.engine.control({})
  await rig.loadModel(rig.models.M)
  const job = await rig.submit('held restart', { holdBeforeStep: 0 })
  await rig.stage(job, 'rendering')
  rig.engine.control({ failModels: ['model-m'] })
  const heldStarts = rig.starts().length
  assert.equal((await rig.restartEngine()).status, 202)
  await rig.settleStarts()
  const whileHeld = await rig.engineStatus()
  assert.equal(rig.starts().length, heldStarts, 'MGEN-C-035.4 held: the restart started a model process during the render')
  assert.deepEqual(
    { state: whileHeld.state, error: whileHeld.error ?? null },
    { state: 'reload_pending', error: null },
    `MGEN-C-035.4 MGEN-C-036.9 held: while held the status reports neither a failed load nor a loaded model, and reads reload pending, never Stopped: ${JSON.stringify(whileHeld)}`,
  )
  rig.backend.release(job)
  await rig.ended(job)
  await rig.waitStarts(heldStarts + 1)
  await rig.waitUnloaded()
  await rig.settleStarts()
  const afterHeld = await rig.engineStatus()

  assert.equal(afterHeld.state, 'error', `MGEN-C-035.4 held: ${JSON.stringify(afterHeld)}`)
  assert.ok(afterHeld.error?.message, 'MGEN-C-035.4 held: the failed-load state carries its reason')
  assert.equal(rig.starts().length, heldStarts + 1, 'MGEN-C-035.4 held: the swapped-out model was loaded in place of the failed restart')
})

/** Swaps M out for a held render, then stops the daemon mid-render (its real stop) and starts it again. */
async function restartDuringSwap(rig: GpuRig, beforeStart?: () => void): Promise<GpuRig> {
  const job = await rig.submit('rendering at the stop', { holdBeforeStep: 0 })
  await rig.stage(job, 'rendering')
  assert.ok(rig.swapRecordExists(), `${rig.opts.criterion}: no swap record at ${rig.swapRecordPath} while M is swapped out`)
  await rig.stop()
  beforeStart?.()
  return rig.reboot()
}

test('MGEN-C-060.3 after a restart during a swap with Load the last model at startup off, the pre-swap model is loaded again with its options', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await startRig(t, 'MGEN-C-060.3', { autoLoadOnStart: false })
  const before = rig.starts().length
  const next = await restartDuringSwap(rig)
  await next.waitLoaded(next.models.M)
  await next.watchStarts()

  const loads = next.starts().slice(before)
  assert.equal(loads.length, 1, `MGEN-C-060.3: loads at the start ${JSON.stringify(loads)}`)
  assert.ok(startedWithCtx(loads[0], LOAD_OPTIONS_CTX), 'MGEN-C-060.3: M is loaded with options O')
  assert.equal(next.swapRecordExists(), false, 'MGEN-C-060.3: the swap record is cleared')
  const clean = await next.reboot()
  await clean.watchStarts()
  assert.equal(clean.starts().length, before + 1, 'MGEN-C-060.3: a clean restart afterwards loads nothing')
})

test('MGEN-C-060.5 after a restart during a swap with Load the last model at startup on, the pre-swap model is loaded exactly once', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await startRig(t, 'MGEN-C-060.5', { autoLoadOnStart: true })
  const before = rig.starts().length
  const next = await restartDuringSwap(rig, () => {
    rig.daemon.deps.store.update((c) => {
      c.lastLoaded = { modelKey: rig.models.X.key, engineId: 'stand-in' }
    })
  })
  await next.waitLoaded(next.models.M)
  await next.watchStarts()

  const loads = next.starts().slice(before)
  assert.deepEqual(loads.map((s) => s.model), ['model-m'], 'MGEN-C-060.5: one load at the start, of M, and none of X')
  assert.ok(startedWithCtx(loads[0], LOAD_OPTIONS_CTX), 'MGEN-C-060.5: M is loaded with options O')
})

test('MGEN-C-060.6 after a clean restart with no swap in progress and Load the last model at startup off, no model is loaded at start', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await startRig(t, 'MGEN-C-060.6', { autoLoadOnStart: false })
  const job = await rig.submit('a finished swap')
  await rig.ended(job)
  await rig.waitLoaded(rig.models.M)
  const before = rig.starts().length
  const next = await rig.reboot()
  await next.watchStarts()

  assert.equal(next.starts().length, before, `MGEN-C-060.6: a model was loaded at start: ${JSON.stringify(next.starts().slice(before))}`)
  assert.equal(next.daemon.deps.manager.status().state, 'stopped', 'MGEN-C-060.6: the status reads no model loaded')
})
