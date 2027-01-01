// measure:mgen-long-render-lease (MGEN-C-034.3): the gate's lease backstop shortened to 1 minute through its existing
// override (TURBOLLM_COMFY_LEASE_MIN, read when engines/comfy-guard.ts loads, so the daemon modules are imported only
// after it is set; this file runs in its own process). A 3-minute video render sends a progress event every 5 s on
// mocked timers. The control run's silent render lets the backstop fire, proving the shortened lease is in force.
import assert from 'node:assert/strict'
import { test } from 'node:test'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'
const STEP_MS = 5_000
const RENDER_STEPS = 36

test('MGEN-C-034.3 a video render longer than the gate lease backstop is not cut short by the backstop', { skip: SKIP_WINDOWS }, async (t) => {
  const leaseBefore = process.env.TURBOLLM_COMFY_LEASE_MIN
  process.env.TURBOLLM_COMFY_LEASE_MIN = '1'
  t.after(() => {
    if (leaseBefore === undefined) delete process.env.TURBOLLM_COMFY_LEASE_MIN
    else process.env.TURBOLLM_COMFY_LEASE_MIN = leaseBefore
  })
  const { eventually, GpuRig } = await import('./test-support/gpu-rig')
  const rig = await GpuRig.boot(t, { criterion: 'MGEN-C-034.3' })
  await rig.loadModel(rig.models.M)
  const before = rig.starts().length
  const video = { mode: 'text_to_video', length_s: 4 }
  const job = await rig.submit('a three minute video', { stepsPerPass: RENDER_STEPS, previews: 0, holdBeforeStep: 0 }, video)
  await rig.stage(job, 'rendering')
  const progress = () => rig.backend.emitted.filter((e) => e.jobId === job && e.type === 'progress').length

  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  for (let step = 1; step <= RENDER_STEPS; step++) {
    t.mock.timers.tick(STEP_MS)
    rig.backend.release(job, step)
    await eventually(() => progress() >= step, `MGEN-C-034.3: progress step ${step}`)
    assert.equal(rig.starts().length, before, `MGEN-C-034.3: the backstop reloaded the model ${(step * STEP_MS) / 1000} s into the render`)
  }
  t.mock.timers.reset()
  rig.backend.release(job)
  const end = await rig.ended(job)
  assert.equal(end.data.state, 'done', `MGEN-C-034.3: the render ended ${JSON.stringify(end.data)}`)
  await rig.waitLoaded(rig.models.M)

  // The queue arms its lease when it takes the GPU, before the render starts, so the clock is mocked from before the
  // submission: a lease armed on the real clock would not move with tick().
  const reloaded = rig.starts().length
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const silent = await rig.submit('silent for two minutes', { holdBeforeStep: 0 }, video)
  await rig.stage(silent, 'rendering')
  assert.equal(rig.starts().length, reloaded, 'control: no reload before the silent render has run past the lease')
  t.mock.timers.tick(2 * 60_000)
  t.mock.timers.reset()
  await rig.waitStarts(reloaded + 1)
  assert.equal(rig.starts().at(-1)?.model, 'model-m', 'control: the shortened backstop fires on a silent render')
})
