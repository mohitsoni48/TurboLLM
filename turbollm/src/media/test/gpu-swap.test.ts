// flow:mgen-swap-once-per-queue (MGEN-C-030.1 to .5), flow:mgen-no-swap-cases (MGEN-C-032.1, .2),
// contract:mgen-shares-gpu-default (MGEN-C-032.3) and the last-job cancel of flow:mgen-cancel (MGEN-C-043.4).
// The Settings > ComfyUI gate toggle stays off (its default), so a swap that depends on it fails these checks.
import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import { bootMediaDaemon } from './test-support/media-daemon'
import { GpuRig } from './test-support/gpu-rig'
import { LOAD_OPTIONS_CTX, startedWithCtx } from './test-support/gpu-stand-in'
import { TestBackend } from './test-support/test-backend'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'

/** Chat-model M loaded with options O, shares GPU on, gate toggle off. */
async function swapRig(t: TestContext, criterion: string, opts: { sharesGpu?: boolean; load?: boolean } = {}): Promise<GpuRig> {
  const rig = await GpuRig.boot(t, { criterion, gate: false, sharesGpu: opts.sharesGpu })
  if (opts.load ?? true) await rig.loadModel(rig.models.M)
  return rig
}

test('MGEN-C-030.1 the chat model is unloaded before the backend starts the first render of a queue', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await swapRig(t, 'MGEN-C-030.1')
  const j1 = await rig.submit('first of the queue', { holdBeforeStep: 0 })
  await rig.backend.waitForAccepted(1)

  const unloadEnded = rig.at('unload-end:model-m')
  const accepted = rig.at(`accept:${j1}`)
  assert.ok(unloadEnded >= 0, `MGEN-C-030.1: M was never unloaded; timeline ${JSON.stringify(rig.timeline)}`)
  assert.ok(unloadEnded < accepted, `MGEN-C-030.1: the render began before M's unload ended; timeline ${JSON.stringify(rig.timeline)}`)
  rig.backend.release(j1)
  await rig.ended(j1)
})

test('MGEN-C-030.2 three jobs queued back to back cause exactly one unload and one reload', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await swapRig(t, 'MGEN-C-030.2')
  const before = rig.starts().length
  const jobs = [await rig.submit('one'), await rig.submit('two'), await rig.submit('three')]
  for (const job of jobs) await rig.ended(job)
  await rig.waitLoaded(rig.models.M)
  await rig.settleStarts()

  assert.equal(rig.unloads.length, 1, `MGEN-C-030.2: unloads ${JSON.stringify(rig.unloads)}`)
  assert.equal(rig.starts().length - before, 1, `MGEN-C-030.2: model process starts after the queue ${JSON.stringify(rig.starts().slice(before))}`)
})

test('MGEN-C-030.3 a job accepted while the queue is still running runs before the reload', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await swapRig(t, 'MGEN-C-030.3')
  const before = rig.starts().length
  const j1 = await rig.submit('one')
  const j2 = await rig.submit('two', { holdBeforeStep: 0 })
  const j3 = await rig.submit('three')
  await rig.stage(j2, 'rendering')
  const j4 = await rig.submit('accepted during the run')
  rig.backend.release(j2)
  for (const job of [j1, j2, j3, j4]) await rig.ended(job)
  await rig.waitLoaded(rig.models.M)

  const j4Accepted = rig.timeline.find((entry) => entry.startsWith(`accept:${j4}`))
  assert.equal(j4Accepted, `accept:${j4}:starts=${before}`, `MGEN-C-030.3: j4 started after a reload; timeline ${JSON.stringify(rig.timeline)}`)
  assert.equal(rig.unloads.length, 1, `MGEN-C-030.3: unloads ${JSON.stringify(rig.unloads)}`)
  assert.equal(rig.starts().length - before, 1, 'MGEN-C-030.3: one reload after the queue')
})

test('MGEN-C-030.4 after the queue drains the loaded model is the one unloaded, with the same load options', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await swapRig(t, 'MGEN-C-030.4')
  const before = rig.starts().length
  const j1 = await rig.submit('one')
  const j2 = await rig.submit('two')
  await rig.ended(j1)
  await rig.ended(j2)
  await rig.waitLoaded(rig.models.M)

  const reloads = rig.starts().slice(before)
  assert.equal(reloads.length, 1, `MGEN-C-030.4: starts after the queue ${JSON.stringify(reloads)}`)
  assert.equal(reloads[0].model, 'model-m', 'MGEN-C-030.4: the reload is the model the queue unloaded')
  assert.ok(startedWithCtx(reloads[0], LOAD_OPTIONS_CTX), `MGEN-C-030.4: reload options differ from O: ${reloads[0].args.join(' ')}`)
})

test('MGEN-C-030.5 a steady stream of jobs keeps the model unloaded until the queue is empty, with no forced reload', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await swapRig(t, 'MGEN-C-030.5')
  const before = rig.starts().length
  let current = await rig.submit('stream 0', { holdBeforeStep: 0 })
  await rig.stage(current, 'rendering')
  for (let i = 1; i <= 20; i++) {
    const next = await rig.submit(`stream ${i}`, { holdBeforeStep: 0 })
    rig.backend.release(current)
    await rig.ended(current)
    await rig.stage(next, 'rendering')
    assert.equal(rig.starts().length, before, `MGEN-C-030.5: a model load happened during the stream, after job ${i}`)
    current = next
  }
  rig.backend.release(current)
  await rig.ended(current)
  await rig.waitLoaded(rig.models.M)

  assert.equal(rig.unloads.length, 1, `MGEN-C-030.5: unloads ${JSON.stringify(rig.unloads)}`)
  assert.equal(rig.starts().length - before, 1, 'MGEN-C-030.5: one reload once the stream drained')
})

test('MGEN-C-032.1 with no model loaded a queue runs with no load or unload', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await swapRig(t, 'MGEN-C-032.1', { load: false })
  const j1 = await rig.submit('one')
  const j2 = await rig.submit('two')
  await rig.ended(j1)
  await rig.ended(j2)
  await rig.settleStarts()

  assert.deepEqual(rig.starts(), [], 'MGEN-C-032.1: a model was loaded')
  assert.deepEqual(rig.unloads, [], 'MGEN-C-032.1: a model was unloaded')
  const freeing = rig.log.events.filter((e) => e.event === 'mgen.job' && e.data.stage === 'freeing_gpu')
  assert.deepEqual(freeing, [], 'MGEN-C-032.1: a job showed stage freeing_gpu')
})

test('MGEN-C-032.2 with shares GPU off the loaded model stays loaded during a render', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await swapRig(t, 'MGEN-C-032.2', { sharesGpu: false })
  const before = rig.starts().length
  const j1 = await rig.submit('one', { holdBeforeStep: 0 })
  await rig.stage(j1, 'rendering')
  const during = rig.daemon.deps.manager.status()
  rig.backend.release(j1)
  await rig.ended(j1)
  await rig.settleStarts()

  assert.equal(during.state, 'running', 'MGEN-C-032.2: M was not loaded during the render')
  assert.equal(during.model?.key, rig.models.M.key)
  assert.deepEqual(rig.unloads, [], 'MGEN-C-032.2: M was unloaded')
  assert.equal(rig.starts().length, before, 'MGEN-C-032.2: a model was loaded')
})

test('MGEN-C-032.3 on a fresh configuration the shares GPU setting reads on for 127.0.0.1 and off for another machine', async (t) => {
  // 192.0.2.40 (TEST-NET-1) stands for the method's other machine: an address no test run can reach.
  for (const [address, expected] of [
    ['http://127.0.0.1:8188', true],
    ['http://192.0.2.40:8188', false],
  ] as const) {
    const daemon = await bootMediaDaemon({ backends: { test: new TestBackend() }, sharesGpu: null, comfyui: { url: address, enabled: false } })
    t.after(() => daemon.stop())
    const settings = await daemon.client.settings()
    const media = (settings.body as { mediaGeneration?: { sharesGpu?: unknown } }).mediaGeneration
    assert.equal(media?.sharesGpu, expected, `MGEN-C-032.3: shares GPU for ${address} reads ${JSON.stringify(media)}`)
  }
})

test('MGEN-C-043.4 cancelling the only job of a queue loads the swapped-out model again', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await swapRig(t, 'MGEN-C-043.4')
  const before = rig.starts().length
  const n = await rig.submit('the only job', { holdBeforeStep: 0 })
  await rig.stage(n, 'rendering')
  const cancelled = await rig.daemon.client.cancel(n)
  assert.equal(cancelled.body.state, 'cancelled', `MGEN-C-043.4: cancel answered ${cancelled.status} ${JSON.stringify(cancelled.body)}`)
  await rig.ended(n)
  await rig.waitLoaded(rig.models.M)

  const reloads = rig.starts().slice(before)
  assert.equal(rig.unloads.length, 1, 'MGEN-C-043.4: one unload for the queue')
  assert.equal(reloads.length, 1, `MGEN-C-043.4: starts after the cancel ${JSON.stringify(reloads)}`)
  assert.equal(reloads[0].model, 'model-m')
  assert.ok(startedWithCtx(reloads[0], LOAD_OPTIONS_CTX), 'MGEN-C-043.4: M is loaded again with options O')
})
