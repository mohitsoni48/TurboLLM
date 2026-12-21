// flow:mgen-preview-delivery (MGEN-C-042.2, MGEN-C-042.3) and inspect:mgen-preview-not-stored (MGEN-C-042.4).
//
// Delivery runs on the test-backend with the media module's manual clock (plan section 5, boot seam): the backend
// sends a numbered 2 MiB frame every 100 ms of manual time for 17 s while the job is held rendering. After each frame
// a progress event serves as a barrier: the test waits until p1 has it before moving time on, so every frame p1
// receives is attributed to the 100 ms tick in which the daemon sent it. p2 reads normally for 5 s, stops reading for
// 10 s, then resumes. The 2 MiB frames keep the loopback socket buffers from hiding a backlog: they hold at most a
// few frames, while a backlog of 10 s at the rate limit is 20 frames.
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { ComfyStub } from './test-support/comfy-stub'
import { EventLog } from './test-support/event-log'
import { bootMediaDaemon, ManualClock, textToImage } from './test-support/media-daemon'
import { framesOf, isPng, numberedFrame, readPreviewReference } from './test-support/progress-frames'
import { acceptedJobId, sharedRun, Teardown } from './test-support/progress-jobs'
import { filesHolding } from './test-support/progress-storage'
import { TestBackend } from './test-support/test-backend'
import { fixtureBytes, MGEN_VALUES } from './test-support/vectors'

const TICK_MS = 100
const TICKS_PER_SECOND = 1000 / TICK_MS
const STALL_FROM_TICK = 50
const STALL_UNTIL_TICK = 150
const LAST_TICK = 170
/** Frames a stalled reader may still get from before the daemon saw it stall (socket and stream buffers) plus the
 *  newest one: four 2.8 MB base64 frames fill the 4 MiB send and receive buffers macOS and Linux grow to. */
const STALL_FRAMES_ALLOWED = 5

describe('flow:mgen-preview-delivery', () => {
  const teardown = new Teardown()
  after(() => teardown.run())

  const run = sharedRun(async () => {
    const clock = new ManualClock()
    const backend = new TestBackend().next({ holdBeforeStep: 0, previews: 0 })
    const daemon = await bootMediaDaemon({ backends: { test: backend }, clock })
    teardown.add(() => daemon.stop())
    const p1 = new EventLog(`${daemon.origin}/api/v1/events`, {}, () => clock.now())
    const p2 = new EventLog(`${daemon.origin}/api/v1/events`, {}, () => clock.now())
    teardown.add(() => p1.close())
    teardown.add(() => p2.close())
    assert.equal(await p1.opened, 200)
    assert.equal(await p2.opened, 200)
    const job = acceptedJobId(await daemon.client.submit(textToImage('previews')), 'job')
    await backend.waitForAccepted(1)
    const atBarrier: number[] = [p1.events.length]
    for (let tick = 1; tick <= LAST_TICK; tick++) {
      clock.advance(TICK_MS)
      backend.emitLate({ jobId: job, type: 'preview', mime: 'image/png', data: numberedFrame(tick) })
      backend.emitLate({ jobId: job, type: 'progress', step: tick, total: 1000, nodesDone: tick, nodesTotal: 1000 })
      const isMarker = (e: { event: string; data: Record<string, unknown> }) => e.event === 'mgen.job' && e.data.id === job && e.data.step === tick
      await p1.waitFor(isMarker, `p1 barrier at tick ${tick}`)
      if (tick <= STALL_FROM_TICK) await p2.waitFor(isMarker, `p2 barrier at tick ${tick}`)
      atBarrier.push(p1.events.length)
      if (tick === STALL_FROM_TICK) p2.stall()
      if (tick === STALL_UNTIL_TICK) p2.resumeReading()
    }
    await p2.waitFor((e) => e.event === 'mgen.job' && e.data.id === job && e.data.step === LAST_TICK, 'p2 caught up', 120_000)
    const p1Ticks = atBarrier.slice(1).map((end, i) => framesOf(p1.events.slice(atBarrier[i], end), job))
    return { daemon, backend, job, p1, p2, p1Ticks }
  })

  it('MGEN-C-042.2 a subscriber receives at most value:mgen.preview.max_per_s preview frames per second, each the newest', async () => {
    const { p1Ticks } = await run()
    const delivered = p1Ticks.flat()
    assert.ok(delivered.length > 0, 'p1 received preview frames')
    for (let first = 0; first + TICKS_PER_SECOND <= p1Ticks.length; first++) {
      const inSecond = p1Ticks.slice(first, first + TICKS_PER_SECOND).flat()
      assert.ok(
        inSecond.length <= MGEN_VALUES.previewMaxPerS,
        `p1 got ${inSecond.length} frames (${inSecond.join(', ')}) in the second from ${first * TICK_MS} ms`,
      )
    }
    p1Ticks.forEach((frames, index) => {
      const tick = index + 1
      for (const frame of frames) {
        assert.ok(frame === tick || frame === tick - 1, `p1 got frame ${frame} in tick ${tick}, when the newest was ${tick - 1} or ${tick}`)
      }
    })
  })

  it('MGEN-C-042.3 a subscriber that stalls for ten seconds then resumes gets the latest frame, not the ones it missed', async () => {
    const { p2, job } = await run()
    const latest = await p2.waitFor(
      (e) => e.event === 'mgen.preview' && e.data.job === job && (framesOf([e], job)[0] ?? 0) >= STALL_UNTIL_TICK,
      'p2 receives the newest frame after resuming',
      60_000,
    )
    assert.ok(latest, 'p2 received the newest frame')
    const frames = framesOf(p2.events, job)
    for (let i = 1; i < frames.length; i++) assert.ok(frames[i] > frames[i - 1], `p2's frames go back or repeat: ${frames.join(', ')}`)
    const missed = frames.filter((f) => f > STALL_FROM_TICK && f <= STALL_UNTIL_TICK)
    assert.ok(
      missed.length <= STALL_FRAMES_ALLOWED,
      `p2 got ${missed.length} of the frames sent while it stalled (${missed.join(', ')}): a backlog, not the latest frame`,
    )
  })
})

describe('inspect:mgen-preview-not-stored', () => {
  const teardown = new Teardown()
  after(() => teardown.run())

  it('MGEN-C-042.4 after a job ends no preview frame of it remains in storage or can be read', async () => {
    const stub = await new ComfyStub().start()
    teardown.add(() => stub.stop())
    const daemon = await bootMediaDaemon({ comfyui: { url: stub.url } })
    teardown.add(() => daemon.stop())
    const log = daemon.subscribe()
    assert.equal(await log.opened, 200)
    stub.next({ stepsPerPass: 6, previews: 4, holdBeforeStep: 2 })
    const job = acceptedJobId(await daemon.client.submit(textToImage('preview then end')), 'job')
    await log.waitFor((e) => e.event === 'mgen.job' && e.data.id === job && e.data.step === 2, 'job at step 2', 30_000)

    const during = await daemon.client.status(job)
    assert.equal(during.status, 200, `status read answered ${during.status}`)
    const reference = during.body.preview
    assert.equal(typeof reference, 'string', 'the status read references the latest preview during the render')
    const frameDuring = await readPreviewReference(daemon.origin, reference as string)
    assert.equal(frameDuring.status, 200)
    assert.ok(isPng(frameDuring.bytes), 'the preview reads as an image while the job renders')

    const promptId = stub.prompts[0]?.id
    assert.ok(promptId, 'comfy-stub received the prompt')
    stub.release(promptId)
    const end = await log.waitForEnd(job, 30_000)
    assert.equal(end.data.state, 'done')

    assert.equal((await readPreviewReference(daemon.origin, reference as string)).status, 404, 'the preview reference is gone once the job ended')
    assert.equal((await daemon.client.preview(job)).status, 404, 'the preview route answers not found once the job ended')
    assert.deepEqual(filesHolding(daemon.dataDir, [fixtureBytes('input-4x4.png')]), [], 'no file in the data directory holds a preview frame')
  })
})
