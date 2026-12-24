// The model unloaded for a render is running again afterwards, or the user is told why not (MGEN-C-036, MGEN-C-116),
// over the real daemon (GpuRig): flow:mgen-reload-after-queue, -after-gate, -refused-kept and -failure-notice of
// checks.md, plus the owner's clarify decisions on revision 48 (SF-5: load again after the engine is gone; SF-6: a
// reload under way while the daemon stops reports nothing; SF-7: the notice reaches any credential holding
// models:load) and SB-5 (fix now under MGEN-C-030 and GPGS-C-003: a job accepted before the reload spawns takes the GPU
// hold, so the chat model never starts during its render).
//
// The reload's start is paused before its spawn with the Manager's existing start listener seam
// (Manager.addStartListener, plan 11.5), so a gate node acquire or a new job lands exactly there. Engine state samples
// are the status read's `engine.state`, read back to back from the unload until the model runs or the reload fails.
// Planned wire names this file binds (plan 11.3 D to F): `engine.state: 'reload_pending'`, the event
// `engine.reload_failed` `{ model, model_key, options, reason }`, and `POST /api/v1/engine/reload-again` (202).
import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import type { ComfyGuard } from '../../engines/comfy-guard'
import { BusyError, Manager } from '../../engines/manager'
import { Signal } from './test-support/deadline'
import { EventLog, type ReceivedEvent } from './test-support/event-log'
import { ENGINE_B_ID, ENGINE_ID, eventually, GpuRig, turn } from './test-support/gpu-rig'
import { LOAD_OPTIONS_CTX, startedWithCtx } from './test-support/gpu-stand-in'
import { IngressCaller } from './test-support/store-access'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'
const RELOAD_FAILED_EVENT = 'engine.reload_failed'
const FAILURE_LINE = /reload after ComfyUI failed: (.*)$/
const ANNOUNCE_LINE = /\[comfy-guard\] ComfyUI released the GPU — reloading model-m\.$/
const REFUSED_LINE = /\[comfy-guard\] reload of model-m refused: /
const LOADED_LINE = /\[comfy-guard\] reloaded model-m\.$/
/** GPGS-C-005.9's existing shutdown warning (vectors gg-041, gg-072): it names no model and reports no outcome. */
const STOPPING_WARNING = '[comfy-guard] reload after ComfyUI failed: the daemon is stopping'

/** Chat-model M loaded with options O (a non-default context size), shares GPU on. */
async function reloadRig(t: TestContext, criterion: string, opts: { gate?: boolean; engineB?: boolean } = {}): Promise<GpuRig> {
  const rig = await GpuRig.boot(t, { criterion, gate: opts.gate ?? false, engineB: opts.engineB })
  await rig.loadModel(rig.models.M)
  return rig
}

/** The status read's engine state, sampled back to back until `stop` is called; repeats collapsed. */
function sampleEngineState(rig: GpuRig): { samples: string[]; stop: () => Promise<string[]> } {
  const samples: string[] = []
  let isSampling = true
  const loop = (async () => {
    while (isSampling) {
      const state = (await rig.engineStatus()).state
      if (samples.at(-1) !== state) samples.push(state)
      await turn()
    }
  })()
  return {
    samples,
    stop: async () => {
      isSampling = false
      await loop
      return samples
    },
  }
}

/** Every `[comfy-guard]` line the daemon logs (console.log and console.warn), in order. */
function guardLog(t: TestContext): string[] {
  const lines: string[] = []
  for (const level of ['log', 'warn'] as const) {
    t.mock.method(console, level, (...args: unknown[]) => {
      const line = args.map(String).join(' ')
      if (line.includes('[comfy-guard]')) lines.push(line)
    })
  }
  return lines
}

/** Pauses the next engine start before its spawn (the start listener runs after the load gate and before the guard's
 *  pre-spawn check), until `resume`. Only the first start after `arm` waits. */
function pauseNextStart(t: TestContext): { arm: () => void; isWaiting: () => boolean; resume: () => void } {
  const resumed = new Signal('pause_before_spawn', 'the paused start was not resumed by the test')
  let isArmed = false
  let isWaiting = false
  const remove = Manager.addStartListener(async () => {
    if (!isArmed) return
    isArmed = false
    isWaiting = true
    await resumed.wait()
    isWaiting = false
  })
  t.after(remove)
  return {
    arm: () => {
      isArmed = true
    },
    isWaiting: () => isWaiting,
    resume: () => resumed.fire(),
  }
}

/** j1 renders and ends with the start of M's reload paused before its spawn. */
async function oneJobWithReloadPaused(rig: GpuRig, pause: ReturnType<typeof pauseNextStart>): Promise<void> {
  pause.arm()
  const j1 = await rig.submit('j1', { holdBeforeStep: 0 })
  await rig.stage(j1, 'rendering')
  rig.backend.release(j1)
  await rig.ended(j1)
  await eventually(pause.isWaiting, `${rig.opts.criterion}: the start of M waits before its spawn`)
}

function assertNeverStopped(samples: string[], criterion: string): void {
  assert.ok(!samples.includes('stopped'), `${criterion}: an engine state sample read stopped while the reload was pending; samples ${JSON.stringify(samples)}`)
}

function assertRunsWithOptions(rig: GpuRig, from: number, criterion: string): void {
  const reload = rig.starts().slice(from).at(-1)
  assert.ok(reload, `${criterion}: M was never started again`)
  assert.equal(reload.model, 'model-m', `${criterion}: the model started again is ${reload.model}`)
  assert.ok(startedWithCtx(reload, LOAD_OPTIONS_CTX), `${criterion}: M was started again without options O: ${reload.args.join(' ')}`)
}

/** The daemon's ComfyUI GPU guard, which every rig boots. */
function guardOf(rig: GpuRig): ComfyGuard {
  const guard = rig.daemon.deps.comfy
  assert.ok(guard, `${rig.opts.criterion}: the daemon booted no ComfyUI guard`)
  return guard
}

/** `POST /api/v1/engine/reload-again`, the request the notice's load again sends (plan 11.3 F). */
function loadAgain(rig: GpuRig): Promise<Response> {
  return fetch(`${rig.daemon.origin}/api/v1/engine/reload-again`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
}

function reloadFailures(rig: GpuRig, from = 0): ReceivedEvent[] {
  return rig.log.events.slice(from).filter((event) => event.event === RELOAD_FAILED_EVENT)
}

test('MGEN-C-036.1 MGEN-C-036.9 after a queue of two jobs M runs again with options O and answers, and no engine state sample reads stopped', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await reloadRig(t, 'MGEN-C-036.1')
  const before = rig.starts().length
  const sampler = sampleEngineState(rig)
  const j1 = await rig.submit('j1', { holdBeforeStep: 0 })
  const j2 = await rig.submit('j2')
  await rig.stage(j1, 'rendering')
  await eventually(() => sampler.samples.length > 1, 'MGEN-C-036.9: a sample after the unload')
  rig.backend.release(j1)
  await rig.ended(j1)
  await rig.ended(j2)
  await rig.waitLoaded(rig.models.M)
  const samples = await sampler.stop()

  const after = await rig.engineStatus()
  assert.equal(after.state, 'running', 'MGEN-C-036.1: the engine reads running after the queue')
  assertRunsWithOptions(rig, before, 'MGEN-C-036.1')
  const answer = await rig.modelRequest(rig.models.M).result
  assert.ok(answer.ok, 'MGEN-C-036.1: M answers a request after the reload')
  assertNeverStopped(samples, 'MGEN-C-036.9')
  assert.ok(samples.includes('reload_pending'), `MGEN-C-036.9: no sample read reload pending while the queue held the GPU; samples ${JSON.stringify(samples)}`)
})

test('MGEN-C-036.2 MGEN-C-036.9 a gate node render unloads M and its release loads M again with options O, never reading stopped', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await reloadRig(t, 'MGEN-C-036.2', { gate: true })
  const before = rig.starts().length
  const sampler = sampleEngineState(rig)
  assert.equal((await rig.gateAcquire()).status, 200, 'MGEN-C-036.2: gate acquire')
  await rig.waitUnloaded()
  await eventually(() => sampler.samples.length > 1, 'MGEN-C-036.9: a sample during the gate hold')
  assert.equal((await rig.gateRelease()).status, 200, 'MGEN-C-036.2: gate release')
  await rig.waitLoaded(rig.models.M)
  const samples = await sampler.stop()

  assertRunsWithOptions(rig, before, 'MGEN-C-036.2')
  assertNeverStopped(samples, 'MGEN-C-036.9')
  assert.ok(samples.includes('reload_pending'), `MGEN-C-036.9: no sample read reload pending during the gate hold; samples ${JSON.stringify(samples)}`)
})

test('MGEN-C-036.3 MGEN-C-036.9 a gate node acquire landing before M spawns refuses the reload with no failure, reads reload pending, and M runs after the release', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await reloadRig(t, 'MGEN-C-036.3', { gate: true })
  const log = guardLog(t)
  const pause = pauseNextStart(t)
  const before = rig.starts().length
  const sampler = sampleEngineState(rig)
  await oneJobWithReloadPaused(rig, pause)

  const acquired = rig.gateAcquire()
  await eventually(() => guardOf(rig).gpuClaimed(), 'MGEN-C-036.3: the gate node holds the GPU')
  pause.resume()
  assert.equal((await acquired).status, 200, 'MGEN-C-036.3: gate acquire')
  await rig.settleStarts()
  const whileHeld = await rig.engineStatus()
  assert.equal(rig.starts().length, before, 'MGEN-C-036.3: M was spawned while the gate node held the GPU')
  assert.equal((await rig.gateRelease()).status, 200, 'MGEN-C-036.3: gate release')
  await rig.waitLoaded(rig.models.M)
  const samples = await sampler.stop()

  assert.equal(whileHeld.state, 'reload_pending', `MGEN-C-036.3: while the gate node holds, the engine reads ${JSON.stringify(whileHeld)}`)
  assert.deepEqual(log.filter((line) => FAILURE_LINE.test(line)), [], 'MGEN-C-036.3: the refused reload was logged as a failure')
  assert.deepEqual(reloadFailures(rig), [], 'MGEN-C-036.3: a reload failure event was sent for a refusal')
  assertRunsWithOptions(rig, before, 'MGEN-C-036.3')
  assertNeverStopped(samples, 'MGEN-C-036.9')
})

test('MGEN-C-036.3 MGEN-C-030 GPGS-C-003 (SB-5) a job accepted before the reload spawns takes the GPU hold, so M never starts during its render', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await reloadRig(t, 'MGEN-C-036.3 SB-5')
  const log = guardLog(t)
  const pause = pauseNextStart(t)
  const before = rig.starts().length
  await oneJobWithReloadPaused(rig, pause)

  const j2 = await rig.submit('j2 lands before the spawn', { holdBeforeStep: 0 })
  await rig.backend.waitForAccepted(2)
  pause.resume()
  await rig.settleStarts()
  const startsDuringRender = rig.starts().slice(before)
  const whileHeld = await rig.engineStatus()
  const queue = await rig.daemon.client.queue()
  rig.backend.release(j2)
  await rig.ended(j2)
  await rig.waitLoaded(rig.models.M)

  assert.deepEqual(startsDuringRender, [], 'SB-5 (MGEN-C-030, GPGS-C-003): the chat model was started while j2 rendered')
  assert.equal(queue.body.hold_reason, 'queue', `SB-5: j2 rendered without the queue's GPU hold; queue snapshot ${JSON.stringify(queue.body)}`)
  assert.equal(whileHeld.state, 'reload_pending', `MGEN-C-036.3: while j2 renders the engine reads ${JSON.stringify(whileHeld)}`)
  assert.deepEqual(log.filter((line) => FAILURE_LINE.test(line)), [], 'MGEN-C-036.3: the refused reload was logged as a failure')
  assert.deepEqual(reloadFailures(rig), [], 'MGEN-C-036.3: a reload failure event was sent for a refusal')
  assertRunsWithOptions(rig, before, 'MGEN-C-036.3')
})

test('MGEN-C-036.4 a hold released before the refusal settles starts M again at once (pr-005)', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await reloadRig(t, 'MGEN-C-036.4', { gate: true })
  const pause = pauseNextStart(t)
  const before = rig.starts().length
  let releaseWhileRefusalTravels = false
  const start = rig.daemon.deps.manager.start.bind(rig.daemon.deps.manager)
  t.mock.method(rig.daemon.deps.manager, 'start', async (...args: Parameters<Manager['start']>) => {
    try {
      return await start(...args)
    } catch (error) {
      if (releaseWhileRefusalTravels) {
        releaseWhileRefusalTravels = false
        assert.equal((await rig.gateRelease()).status, 200, 'MGEN-C-036.4: gate release')
      }
      throw error
    }
  })
  await oneJobWithReloadPaused(rig, pause)

  const acquired = rig.gateAcquire()
  await eventually(() => guardOf(rig).gpuClaimed(), 'MGEN-C-036.4: the gate node holds the GPU')
  releaseWhileRefusalTravels = true
  pause.resume()
  assert.equal((await acquired).status, 200, 'MGEN-C-036.4: gate acquire')

  await eventually(() => rig.daemon.deps.manager.status().state === 'running', 'MGEN-C-036.4: M runs again once no holder remains (the refused reload was dropped)', 10_000)
  assertRunsWithOptions(rig, before, 'MGEN-C-036.4')
})

// SF-6 (MGEN-R48-SF-6): a reload whose start meets another start is refused, not failed, and started again when the GPU
// is free. The engine's start throws BusyError only when another start holds the engine, which no daemon route makes
// happen on cue, so the reload's start is made to meet it: the guard's checks run as in a real start, then the engine
// answers busy. With no holder left the GPU is free at once, so the refused reload must start again right away.
test('MGEN-C-036.3 MGEN-C-036.5 (SF-6) a reload whose start meets another start is refused, logged as refused, kept pending and loaded again once the GPU is free', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await reloadRig(t, 'MGEN-C-036.3 SF-6')
  const log = guardLog(t)
  const manager = rig.daemon.deps.manager
  const start = manager.start.bind(manager)
  let isNextStartBusy = false
  let busyStarts = 0
  t.mock.method(manager, 'start', async (...args: Parameters<Manager['start']>) => {
    if (!isNextStartBusy) return start(...args)
    isNextStartBusy = false
    busyStarts++
    await args[1]?.beforeStart?.()
    throw new BusyError()
  })
  const before = rig.starts().length
  const j1 = await rig.submit('j1', { holdBeforeStep: 0 })
  await rig.stage(j1, 'rendering')
  const fromLine = log.length
  const sampler = sampleEngineState(rig)
  isNextStartBusy = true
  rig.backend.release(j1)
  await rig.ended(j1)
  await eventually(() => manager.status().state === 'running', 'SF-6: M runs again once the GPU is free (the busy reload was dropped)', 10_000)
  const samples = await sampler.stop()

  const outcomes = log.slice(fromLine).filter((line) => [ANNOUNCE_LINE, REFUSED_LINE, LOADED_LINE, FAILURE_LINE].some((pattern) => pattern.test(line)))
  assert.equal(busyStarts, 1, 'SF-6: the reload never met the busy engine')
  assert.deepEqual(
    outcomes.map((line) => [ANNOUNCE_LINE, REFUSED_LINE, LOADED_LINE].findIndex((pattern) => pattern.test(line))),
    [0, 1, 0, 2],
    `MGEN-C-036.5: the busy reload is not announced, refused, announced again and loaded: ${JSON.stringify(outcomes)}`,
  )
  assert.deepEqual(reloadFailures(rig), [], 'MGEN-C-036.3: a reload failure event was sent for a busy refusal')
  assertRunsWithOptions(rig, before, 'MGEN-C-036.3')
  assertNeverStopped(samples, 'MGEN-C-036.9')
  assert.ok(!samples.includes('error'), `MGEN-C-036.3: the busy refusal showed the failed-load state; samples ${JSON.stringify(samples)}`)
})

test('MGEN-C-036.6 MGEN-C-036.7 MGEN-C-036.9 a failed reload logs one line naming M and the reason, shows the failed-load state and sends the failure with M, O and the reason', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await reloadRig(t, 'MGEN-C-036.6')
  const log = guardLog(t)
  const sampler = sampleEngineState(rig)
  rig.engine.control({ failModels: ['model-m'] })
  const j1 = await rig.submit('j1')
  await rig.ended(j1)
  await eventually(() => rig.daemon.deps.manager.status().state === 'error', 'MGEN-C-036.6: the failed-load state')
  await rig.settleStarts()
  const samples = await sampler.stop()

  const lines = log.filter((line) => FAILURE_LINE.test(line))
  assert.equal(lines.length, 1, `MGEN-C-036.6: failure lines ${JSON.stringify(log)}`)
  assert.ok(lines[0].includes('model-m'), `MGEN-C-036.6: the failure line does not name M: ${lines[0]}`)
  const reason = FAILURE_LINE.exec(lines[0])?.[1] ?? ''
  assert.notEqual(reason.trim(), '', 'MGEN-C-036.6: the failure line has no reason')
  assert.equal((await rig.engineStatus()).state, 'error', 'MGEN-C-036.6: the existing failed-load state')
  const failure = await rig.log.waitFor((event) => event.event === RELOAD_FAILED_EVENT, 'MGEN-C-036.7: the reload failure event')
  assert.equal(failure.data.model, 'model-m', `MGEN-C-036.7: failure event ${JSON.stringify(failure.data)}`)
  assert.equal(failure.data.model_key, rig.models.M.key)
  assert.equal(failure.data.reason, reason, 'MGEN-C-036.7: the event carries the reason the log names')
  assert.ok(JSON.stringify(failure.data.options).includes(String(LOAD_OPTIONS_CTX)), `MGEN-C-036.7: the event's options are not O: ${JSON.stringify(failure.data.options)}`)
  assertNeverStopped(samples, 'MGEN-C-036.9')
})

test('MGEN-C-036.6 an engine switched during the render reports a failure naming M and the reason, never leaving M unloaded silently (pr-012)', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await reloadRig(t, 'MGEN-C-036.6', { engineB: true })
  const log = guardLog(t)
  const j1 = await rig.submit('j1', { holdBeforeStep: 0 })
  await rig.stage(j1, 'rendering')
  rig.daemon.deps.store.update((c) => {
    c.activeEngineId = ENGINE_B_ID
  })
  rig.backend.release(j1)
  await rig.ended(j1)
  const failure = await rig.log.waitFor((event) => event.event === RELOAD_FAILED_EVENT, 'MGEN-C-036.6: the reload failure event for the switched engine')

  const lines = log.filter((line) => FAILURE_LINE.test(line))
  assert.equal(lines.length, 1, `MGEN-C-036.6: failure lines ${JSON.stringify(log)}`)
  assert.ok(lines[0].includes('model-m'), `MGEN-C-036.6: the failure line does not name M: ${lines[0]}`)
  assert.equal(failure.data.model, 'model-m')
  assert.equal((await rig.engineStatus()).state, 'error', 'MGEN-C-036.6: the existing failed-load state')
})

test('MGEN-C-036.8 load again starts M with options O through the model start path and clears the failure once M runs (pr-008)', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await reloadRig(t, 'MGEN-C-036.8')
  rig.engine.control({ failModels: ['model-m'] })
  const j1 = await rig.submit('j1')
  await rig.ended(j1)
  await rig.log.waitFor((event) => event.event === RELOAD_FAILED_EVENT, 'MGEN-C-036.8: the reload failure')
  rig.engine.control({})
  const before = rig.starts().length

  const answer = await loadAgain(rig)
  assert.equal(answer.status, 202, 'MGEN-C-036.8: load again is accepted')
  await rig.waitLoaded(rig.models.M)
  assertRunsWithOptions(rig, before, 'MGEN-C-036.8')
  const status = (await (await fetch(`${rig.daemon.origin}/api/v1/status`)).json()) as { engine: { reloadFailure?: unknown } }
  assert.equal(status.engine.reloadFailure ?? null, null, 'MGEN-C-036.8: the failure is still reported once M runs')
})

test('MGEN-C-036.8 load again while the gate node holds waits reading reload pending, then loads M after the release (pr-013)', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await reloadRig(t, 'MGEN-C-036.8', { gate: true })
  rig.engine.control({ failModels: ['model-m'] })
  const j1 = await rig.submit('j1')
  await rig.ended(j1)
  await rig.log.waitFor((event) => event.event === RELOAD_FAILED_EVENT, 'MGEN-C-036.8: the reload failure')
  rig.engine.control({})
  assert.equal((await rig.gateAcquire()).status, 200, 'MGEN-C-036.8: gate acquire')
  const before = rig.starts().length

  const answer = await loadAgain(rig)
  assert.equal(answer.status, 202, 'MGEN-C-036.8: load again during the hold is accepted')
  await rig.settleStarts()
  assert.equal(rig.starts().length, before, 'MGEN-C-036.8: load again spawned M while the gate node held the GPU')
  assert.equal((await rig.engineStatus()).state, 'reload_pending', 'MGEN-C-036.8: load again waiting on the hold reads reload pending')
  assert.equal((await rig.gateRelease()).status, 200, 'MGEN-C-036.8: gate release')
  await rig.waitLoaded(rig.models.M)
  assertRunsWithOptions(rig, before, 'MGEN-C-036.8')
})

test('MGEN-C-036.8 (SF-5) load again after M\'s engine is gone fails with the engine gone text pointing to Models and starts nothing', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await reloadRig(t, 'MGEN-C-036.8 SF-5', { engineB: true })
  const j1 = await rig.submit('j1', { holdBeforeStep: 0 })
  await rig.stage(j1, 'rendering')
  rig.daemon.deps.store.update((c) => {
    c.engines = c.engines.filter((engine) => engine.id !== ENGINE_ID)
    c.activeEngineId = ENGINE_B_ID
  })
  rig.backend.release(j1)
  await rig.ended(j1)
  const first = await rig.log.waitFor((event) => event.event === RELOAD_FAILED_EVENT, 'SF-5: the reload failure')
  const before = rig.starts().length
  const from = rig.log.events.indexOf(first) + 1

  const answer = await loadAgain(rig)
  assert.equal(answer.status, 202, 'SF-5: load again is accepted')
  const again = await rig.log.waitFor((event) => event.event === RELOAD_FAILED_EVENT && rig.log.events.indexOf(event) >= from, 'SF-5: load again fails')
  await rig.settleStarts()

  assert.equal(again.data.model, 'model-m', 'SF-5: load again loads the same model')
  assert.match(String(again.data.reason), /Models/, `SF-5: the reason does not point to Models: ${String(again.data.reason)}`)
  assert.equal(rig.starts().length, before, 'SF-5: a model process was started on an engine that is gone')
})

// SF-6 read with GPGS-C-010.9 and gg-041/gg-072 (MGEN-R48-IMPL-SF-2): the guard's existing stopping warning, which names
// no model, may appear once; no outcome line naming the model, failed-load state, reload failure or notice may.
test('MGEN-C-036.5 (SF-6) GPGS-C-010.9 a reload under way while the daemon stops reports no outcome line and no notice', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await reloadRig(t, 'MGEN-C-036.5 SF-6')
  const log = guardLog(t)
  const pause = pauseNextStart(t)
  const guardStopped = new Signal('daemon stop', 'the daemon never stopped the guard')
  const guard = guardOf(rig)
  const stopGuard = guard.stop.bind(guard)
  t.mock.method(guard, 'stop', () => {
    stopGuard()
    guardStopped.fire()
  })
  await oneJobWithReloadPaused(rig, pause)
  const announced = log.length
  const startsBefore = rig.starts().length

  const stopping = rig.stop()
  await guardStopped.wait()
  pause.resume()
  await stopping
  await eventually(() => !Manager.anyStarting(), 'SF-6: the reload stopped by the shutdown settles')

  const afterAnnounce = log.slice(announced)
  const unexpected = afterAnnounce.filter((line) => line !== STOPPING_WARNING)
  assert.deepEqual(unexpected, [], 'SF-6: the daemon logged an outcome for a reload stopped by its shutdown')
  assert.ok(afterAnnounce.length <= 1, `GPGS-C-010.9: the stopping warning was logged more than once: ${JSON.stringify(afterAnnounce)}`)
  assert.equal(rig.starts().length, startsBefore, 'GPGS-C-010.9: a model process was started after the daemon stopped')
  assert.notEqual(rig.daemon.deps.manager.status().state, 'error', 'SF-6: the shutdown left the failed-load state')
  assert.equal(guard.reloadFailure(), null, 'SF-6: the guard recorded a reload failure during the shutdown')
  assert.deepEqual(reloadFailures(rig), [], 'SF-6: a reload failure notice was sent during the shutdown')
})

test('MGEN-C-036.7 (SF-7) the reload failure reaches a remote credential holding models:load, and never one without it', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await reloadRig(t, 'MGEN-C-036.7 SF-7')
  const subscribe = (capabilities: string[]): EventLog => {
    const caller = IngressCaller.open(rig.daemon, capabilities)
    const log = new EventLog((signal) => caller.response('GET', '/api/v1/events', { headers: { accept: 'text/event-stream' }, signal }))
    t.after(() => {
      log.close()
      caller.close()
    })
    return log
  }
  const loader = subscribe(['models:use', 'models:load'])
  const generator = subscribe(['models:use', 'media:generate'])
  assert.equal(await loader.opened, 200, 'SF-7: a credential holding models:load opens the event channel')
  assert.equal(await generator.opened, 200, 'the media credential opens the event channel')

  rig.engine.control({ failModels: ['model-m'] })
  const j1 = await rig.submit('j1')
  await rig.ended(j1)
  const failure = await loader.waitFor((event) => event.event === RELOAD_FAILED_EVENT, 'SF-7: the failure on the models:load credential')
  // A later job's end on the media credential's channel: had the failure been sent to it, it came before this.
  const j2 = await rig.submit('j2')
  await generator.waitForEnd(j2)

  assert.equal(failure.data.model, 'model-m')
  assert.deepEqual(generator.named(RELOAD_FAILED_EVENT), [], 'MGEN-C-036.7: a credential that cannot load models received the reload failure')
})
