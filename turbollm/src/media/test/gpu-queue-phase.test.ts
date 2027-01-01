// flow:mgen-queue-phase (MGEN-C-021.4, MGEN-C-030.6, .7, .8): the queue phase idle, running, reloading as the queue,
// not a job, holds it. Gate toggle on, the gate node not holding until gate_holds_at_drain acquires. Every load of M
// is held by the stand-in until the test lets it finish, so the reloading phase lasts long enough to read.
import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import { GpuRig, phaseChanges } from './test-support/gpu-rig'
import { LOAD_OPTIONS_CTX, startedWithCtx } from './test-support/gpu-stand-in'
import { specStrings } from './test-support/vectors'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'
const END_STATES = new Set(['done', 'failed', 'cancelled', 'interrupted'])

async function phaseRig(t: TestContext, criterion: string): Promise<GpuRig> {
  const rig = await GpuRig.boot(t, { criterion, gate: true })
  await rig.loadModel(rig.models.M)
  return rig
}

/** Submits j1 (held), waits for its freeing_gpu stage, then j2 and j3 (held), with every load of M held. */
async function threeHeldJobs(rig: GpuRig): Promise<string[]> {
  rig.engine.control({ holdLoads: true })
  const j1 = await rig.submit('one', { holdBeforeStep: 0 })
  await rig.stage(j1, 'freeing_gpu')
  return [j1, await rig.submit('two', { holdBeforeStep: 0 }), await rig.submit('three', { holdBeforeStep: 0 })]
}

async function releaseInOrder(rig: GpuRig, jobs: string[]): Promise<void> {
  for (const job of jobs) {
    await rig.stage(job, 'rendering')
    rig.backend.release(job)
    await rig.ended(job)
  }
}

test('MGEN-C-021.4 the queue phase reads running, then reloading until the model is loaded, then idle, each change sent', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await phaseRig(t, 'MGEN-C-021.4')
  const before = await rig.daemon.client.queue()
  assert.equal(before.body.phase, 'idle', `MGEN-C-021.4: before the first job the queue snapshot reads ${before.status} ${JSON.stringify(before.body)}`)
  const from = rig.log.events.length
  const jobs = await threeHeldJobs(rig)
  const running = await rig.daemon.client.queue()
  await releaseInOrder(rig, jobs)
  const atEnd = await rig.daemon.client.queue()
  rig.engine.control({ holdLoads: false })
  await rig.waitLoaded(rig.models.M)
  await rig.log.waitFor((e) => e.event === 'mgen.queue' && e.data.phase === 'idle' && rig.log.events.indexOf(e) > from, 'phase idle after the reload')
  const after = await rig.daemon.client.queue()

  assert.equal(running.body.phase, 'running', 'MGEN-C-021.4: running while jobs are queued or running')
  assert.equal(atEnd.body.phase, 'reloading', 'MGEN-C-021.4: reloading from the last end until M is loaded')
  assert.equal(after.body.phase, 'idle', 'MGEN-C-021.4: idle once M is loaded')
  assert.deepEqual(phaseChanges(rig.log, from), ['running', 'reloading', 'idle'], 'MGEN-C-021.4: the phase changes sent, once each')
})

test('MGEN-C-030.6 the first job reports freeing_gpu while unloading and the last job ends done before the model is loaded again', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await phaseRig(t, 'MGEN-C-030.6')
  const finishUnload = rig.holdUnloads()
  rig.engine.control({ holdLoads: true })
  const j1 = await rig.submit('one', { holdBeforeStep: 0 })
  await rig.stage(j1, 'freeing_gpu')
  assert.deepEqual(rig.unloads, [{ model: 'model-m', ended: false }], 'MGEN-C-030.6: freeing_gpu is sent while the unload of M is under way')
  finishUnload()
  await rig.stage(j1, 'rendering')
  assert.equal(rig.unloads[0].ended, true, 'MGEN-C-030.6: rendering is sent only after the unload ended')
  const j2 = await rig.submit('two', { holdBeforeStep: 0 })
  const j3 = await rig.submit('three', { holdBeforeStep: 0 })
  const jobs = [j1, j2, j3]
  rig.backend.release(j1)
  await rig.ended(j1)
  await releaseInOrder(rig, [j2, j3])

  const last = await rig.ended(j3)
  assert.equal((last.data.end as { media_ids?: unknown[] } | undefined)?.media_ids?.length, 1, 'MGEN-C-030.6: j3 ends done with its media item')
  assert.notEqual(rig.daemon.deps.manager.status().state, 'running', 'MGEN-C-030.6: j3 ended before M finished loading again')
  const ended = await Promise.all(jobs.map((job) => rig.daemon.client.status(job)))
  assert.deepEqual(ended.map((s) => s.body.state), ['done', 'done', 'done'], 'MGEN-C-030.6: every job reads done while M loads')
  const seen = rig.log.events.length
  rig.engine.control({ holdLoads: false })
  await rig.waitLoaded(rig.models.M)
  await rig.log.waitFor((e) => e.event === 'mgen.queue' && e.data.phase === 'idle' && rig.log.events.indexOf(e) >= seen, 'phase idle')
  const later = rig.log.events.slice(seen).filter((e) => e.event === 'mgen.job' && jobs.includes(String(e.data.id)))
  assert.deepEqual(later, [], 'MGEN-C-030.6: no job event after the jobs ended')
})

test('MGEN-C-030.7 while the swapped-out model loads again the phase reads reloading naming the model and no job reads a non-end state', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await phaseRig(t, 'MGEN-C-030.7')
  const jobs = await threeHeldJobs(rig)
  await releaseInOrder(rig, jobs)
  const atEnd = await rig.daemon.client.queue()
  const wait = await rig.daemon.client.modelWait()
  rig.engine.control({ holdLoads: false })
  await rig.waitLoaded(rig.models.M)

  assert.equal(atEnd.body.phase, 'reloading', `MGEN-C-030.7: queue snapshot ${atEnd.status} ${JSON.stringify(atEnd.body)}`)
  assert.equal(atEnd.body.model, rig.models.M.name, 'MGEN-C-030.7: reloading names the swapped-out model')
  const live = (atEnd.body.jobs ?? []).filter((job) => !END_STATES.has(job.state))
  assert.deepEqual(live, [], 'MGEN-C-030.7: no job reads a non-end state while reloading')
  assert.equal(wait.body.reads, 'mgen.stage.reloading', `MGEN-C-030.7: model wait state ${JSON.stringify(wait.body)}`)
  assert.equal(wait.body.model, rig.models.M.name)
  assert.ok(specStrings()['mgen.stage.reloading'].includes('{model}'), 'the reloading text names the model')
})

test('MGEN-C-030.8 when the last job ends while the gate node holds, the phase reads idle, no load starts, and reloading follows the release', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await phaseRig(t, 'MGEN-C-030.8')
  const before = rig.starts().length
  const from = rig.log.events.length
  const j5 = await rig.submit('gate holds at the drain', { holdBeforeStep: 0 })
  await rig.stage(j5, 'rendering')
  await (await rig.gateAcquire()).text()
  rig.backend.release(j5)
  const end = await rig.ended(j5)
  const drained = await rig.daemon.client.queue()
  await rig.settleStarts()
  const startsWhileGateHolds = rig.starts().length - before
  rig.engine.control({ holdLoads: true })
  await rig.gateRelease()
  await rig.log.waitFor((e) => e.event === 'mgen.queue' && e.data.phase === 'reloading' && rig.log.events.indexOf(e) > from, 'phase reloading after the gate release')
  const released = await rig.daemon.client.queue()
  rig.engine.control({ holdLoads: false })
  await rig.waitLoaded(rig.models.M)
  await rig.log.waitFor((e) => e.event === 'mgen.queue' && e.data.phase === 'idle' && rig.log.events.indexOf(e) > rig.log.events.indexOf(end), 'phase idle after the reload')
  const reloaded = await rig.daemon.client.queue()

  assert.equal(drained.body.phase, 'idle', `MGEN-C-030.8: at the drain ${drained.status} ${JSON.stringify(drained.body)}`)
  assert.equal(drained.body.hold_reason, 'gate_node', 'MGEN-C-030.8: the gate node alone holds after the drain')
  assert.equal(startsWhileGateHolds, 0, 'MGEN-C-030.8: no model load starts while the gate node holds')
  assert.equal(released.body.phase, 'reloading')
  assert.equal(released.body.model, rig.models.M.name, 'MGEN-C-030.8: reloading names the swapped-out model')
  assert.equal(reloaded.body.phase, 'idle')
  const reloads = rig.starts().slice(before)
  assert.ok(reloads.length === 1 && startedWithCtx(reloads[0], LOAD_OPTIONS_CTX), `MGEN-C-030.8: one reload of M with O: ${JSON.stringify(reloads)}`)
  assert.deepEqual(phaseChanges(rig.log, from), ['running', 'idle', 'reloading', 'idle'], 'MGEN-C-030.8: the phase changes sent')
})
