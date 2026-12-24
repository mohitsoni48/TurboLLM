// flow:mgen-queue-phase and flow:mgen-snapshot-on-subscribe for the freeing stage (MGEN-C-030.6, MGEN-C-040,
// MGEN-C-041.1, MGEN-C-041.2): while a job is freeing the GPU, the stage `string:mgen.stage.freeing_gpu` reads
// "Freeing the GPU (unloading {model})", so every place a client reads the job from names the chat model being
// unloaded: the job's event, its status read, the running job of the media generation status and a late
// subscriber's snapshot. A real-app run showed "Freeing the GPU (unloading )" because none of them carries the model.
// Each job snapshot carries it as `model`, the field the chat's job snapshot reads (web media/chat/generation-types.ts).
import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import { GpuRig } from './test-support/gpu-rig'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'

/** Chat-model M loaded, shares GPU on; M's unload held, so the job stays in freeing_gpu until the test lets it go. */
async function freeingJob(t: TestContext, criterion: string): Promise<{ rig: GpuRig; jobId: string; finishUnload: () => void }> {
  const rig = await GpuRig.boot(t, { criterion, gate: false })
  await rig.loadModel(rig.models.M)
  const finishUnload = rig.holdUnloads()
  const jobId = await rig.submit('a small red lighthouse on a cliff', { holdBeforeStep: 0 })
  await rig.stage(jobId, 'freeing_gpu')
  return { rig, jobId, finishUnload }
}

async function renderToEnd(rig: GpuRig, jobId: string, finishUnload: () => void): Promise<void> {
  finishUnload()
  await rig.stage(jobId, 'rendering')
  rig.backend.release(jobId)
  await rig.ended(jobId)
}

test('MGEN-C-030.6 MGEN-C-040 the freeing_gpu job event names the chat model being unloaded', { skip: SKIP_WINDOWS }, async (t) => {
  const { rig, jobId, finishUnload } = await freeingJob(t, 'MGEN-C-030.6')
  const freeing = rig.log.forJob(jobId).filter((e) => e.event === 'mgen.job' && e.data.state === 'freeing_gpu')

  assert.equal(freeing.length, 1, `MGEN-C-030.6: one freeing_gpu event; got ${JSON.stringify(freeing.map((e) => e.data))}`)
  assert.equal(freeing[0].data.model, rig.models.M.name, `MGEN-C-030.6: the freeing_gpu event names the unloaded model; got ${JSON.stringify(freeing[0].data)}`)
  await renderToEnd(rig, jobId, finishUnload)
})

test('MGEN-C-041.1 a job status read and the media generation status during freeing_gpu name the chat model being unloaded', { skip: SKIP_WINDOWS }, async (t) => {
  const { rig, jobId, finishUnload } = await freeingJob(t, 'MGEN-C-041.1')
  const job = await rig.daemon.client.status(jobId)
  const status = await rig.daemon.client.generationStatus()
  const running = (status.body as { running?: Record<string, unknown> | null }).running

  assert.equal(job.body.state, 'freeing_gpu', `MGEN-C-041.1: the job reads freeing_gpu; got ${JSON.stringify(job.body)}`)
  assert.equal((job.body as { model?: unknown }).model, rig.models.M.name, `MGEN-C-041.1: the job status read names the unloaded model; got ${JSON.stringify(job.body)}`)
  assert.equal(running?.stage, 'freeing_gpu', `MGEN-C-041.1: the status's running job reads freeing_gpu; got ${JSON.stringify(running)}`)
  assert.equal(running?.model, rig.models.M.name, `MGEN-C-041.1: the status's running job names the unloaded model; got ${JSON.stringify(running)}`)
  await renderToEnd(rig, jobId, finishUnload)
})

test('MGEN-C-041.2 a client that subscribes during freeing_gpu receives a snapshot naming the chat model being unloaded', { skip: SKIP_WINDOWS }, async (t) => {
  const { rig, jobId, finishUnload } = await freeingJob(t, 'MGEN-C-041.2')
  const late = rig.daemon.subscribe()
  t.after(() => late.close())
  const snapshot = await late.waitFor((e) => e.event === 'mgen.snapshot', 'the late subscriber snapshot')
  const queue = snapshot.data.queue as { jobs?: Record<string, unknown>[]; running?: Record<string, unknown> | null }
  const job = queue.jobs?.find((entry) => entry.id === jobId)

  assert.equal(job?.state, 'freeing_gpu', `MGEN-C-041.2: the snapshot's job reads freeing_gpu; got ${JSON.stringify(queue)}`)
  assert.equal(job?.model, rig.models.M.name, `MGEN-C-041.2: the snapshot's job names the unloaded model; got ${JSON.stringify(job)}`)
  assert.equal(queue.running?.model, rig.models.M.name, `MGEN-C-041.2: the snapshot's running job names the unloaded model; got ${JSON.stringify(queue.running)}`)
  await renderToEnd(rig, jobId, finishUnload)
})
