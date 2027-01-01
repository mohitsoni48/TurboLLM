// flow:mgen-progress-events (MGEN-C-040.1-.3) and flow:mgen-snapshot-on-subscribe (MGEN-C-041.1-.3), with
// MGEN-C-042.1 of flow:mgen-preview-delivery, on the real daemon with the ComfyUI backend against comfy-stub.
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { ComfyStub } from './test-support/comfy-stub'
import type { EventLog, ReceivedEvent } from './test-support/event-log'
import { bootMediaDaemon, type MediaDaemon, textToImage } from './test-support/media-daemon'
import { isPng, previewBytes, readPreviewReference } from './test-support/progress-frames'
import { acceptedJobId, endEvents, endOf, jobEventsAfter, jobInSnapshot, progressFields, sharedRun, Teardown } from './test-support/progress-jobs'
import { fixtureBytes, specStrings } from './test-support/vectors'

const BACKEND_MESSAGE = 'CUDA error: out of memory while sampling'
const END_DEADLINE_MS = 60_000

async function bootOnStub(teardown: Teardown): Promise<{ stub: ComfyStub; daemon: MediaDaemon; log: EventLog }> {
  const stub = await new ComfyStub().start()
  teardown.add(() => stub.stop())
  const daemon = await bootMediaDaemon({ comfyui: { url: stub.url } })
  teardown.add(() => daemon.stop())
  const log = daemon.subscribe()
  assert.equal(await log.opened, 200, 'the event channel answers the owner')
  return { stub, daemon, log }
}

describe('flow:mgen-progress-events', () => {
  const teardown = new Teardown()
  after(() => teardown.run())

  // Two sampling passes of 20 steps whose step count restarts at 1, then a run that fails after step 5, then a
  // third job whose end proves the log holds everything sent before it.
  const run = sharedRun(async () => {
    const { stub, daemon, log } = await bootOnStub(teardown)
    stub.next({ stepsPerPass: 20, passes: 2, previews: 0 })
    stub.next({ stepsPerPass: 5, passes: 1, previews: 0, outputs: [], error: BACKEND_MESSAGE })
    stub.next({ stepsPerPass: 2, passes: 1, previews: 0 })
    const ok = acceptedJobId(await daemon.client.submit(textToImage('two passes')), 'job ok')
    const bad = acceptedJobId(await daemon.client.submit(textToImage('fails after step 5')), 'job bad')
    await log.waitForEnd(ok, END_DEADLINE_MS)
    await log.waitForEnd(bad, END_DEADLINE_MS)
    const barrier = acceptedJobId(await daemon.client.submit(textToImage('barrier')), 'barrier job')
    await log.waitForEnd(barrier, END_DEADLINE_MS)
    return { stub, log, ok, bad }
  })

  it('MGEN-C-040.1 a rendering job sends events carrying step, total and percent', async () => {
    const { log, ok } = await run()
    const rendering = log.forJob(ok).filter((e) => e.data.stage === 'rendering' && e.data.end == null)
    const firstStep = rendering.findIndex((e) => e.data.step != null)
    assert.ok(firstStep >= 0, `no rendering event of job ok carries a step: ${JSON.stringify(log.forJob(ok).map((e) => e.data))}`)
    for (const event of rendering.slice(firstStep)) {
      const { step, total, percent } = event.data
      assert.equal(typeof step, 'number', `step is a number: ${JSON.stringify(event.data)}`)
      assert.equal(typeof total, 'number', `total is a number: ${JSON.stringify(event.data)}`)
      assert.ok((total as number) >= (step as number) && (step as number) >= 1, `1 <= step <= total: ${JSON.stringify(event.data)}`)
      assert.equal(typeof percent, 'number', `percent is a number: ${JSON.stringify(event.data)}`)
    }
  })

  it('MGEN-C-040.2 the percent sent never decreases across a second sampling pass and never passes 100', async () => {
    const { stub, log, ok } = await run()
    assert.equal(stub.prompts[0]?.step, 40, 'comfy-stub ran both passes of job ok')
    const percents = log
      .forJob(ok)
      .map((e) => e.data.percent)
      .filter((p): p is number => typeof p === 'number')
    assert.ok(percents.length >= 2, `job ok sent ${percents.length} percent values`)
    for (let i = 1; i < percents.length; i++) {
      assert.ok(percents[i] >= percents[i - 1], `percent went down from ${percents[i - 1]} to ${percents[i]} at event ${i}: ${percents.join(', ')}`)
    }
    assert.ok(Math.max(...percents) <= 100, `percent passed 100: ${percents.join(', ')}`)
  })

  it('MGEN-C-040.3 each job sends exactly one end event, with its media item IDs when done or category and reason when failed', async () => {
    const { log, ok, bad } = await run()
    const okEnds = endEvents(log, ok)
    const badEnds = endEvents(log, bad)
    assert.equal(okEnds.length, 1, 'job ok sends one end event')
    assert.equal(badEnds.length, 1, 'job bad sends one end event')
    assert.equal(okEnds[0].data.state, 'done')
    const mediaIds = endOf(okEnds[0]).media_ids
    assert.ok(Array.isArray(mediaIds) && mediaIds.length === 1 && typeof mediaIds[0] === 'string', `ok's end carries its media item ID: ${JSON.stringify(okEnds[0].data)}`)
    assert.equal(badEnds[0].data.state, 'failed')
    assert.equal(endOf(badEnds[0]).category, 'backend_failed')
    const expected = specStrings()['mgen.error.backend_failed'].replace('{detail}', BACKEND_MESSAGE)
    assert.equal(endOf(badEnds[0]).reason, expected, 'bad ends with the backend_failed reason carrying ComfyUI\'s message')
    for (const [id, end] of [
      [ok, okEnds[0]],
      [bad, badEnds[0]],
    ] as const) {
      const later = jobEventsAfter(log, id, end)
      assert.deepEqual(later.map((e) => e.event), [], `no event for ${id} follows its end event`)
    }
  })
})

describe('flow:mgen-snapshot-on-subscribe', () => {
  const teardown = new Teardown()
  after(() => teardown.run())

  // 40 steps with a preview for each of the first 9; held before step 11 so the state stands still while it is read.
  const run = sharedRun(async () => {
    const { stub, daemon, log: first } = await bootOnStub(teardown)
    stub.next({ stepsPerPass: 40, passes: 1, previews: 9, holdBeforeStep: 10 })
    const job = acceptedJobId(await daemon.client.submit(textToImage('forty steps')), 'job')
    await first.waitFor((e) => e.event === 'mgen.job' && e.data.id === job && e.data.step === 10, 'job at step 10', 30_000)
    const [read, late] = await Promise.all([daemon.client.status(job), Promise.resolve(daemon.subscribe())])
    const second = daemon.subscribe()
    for (const log of [late, second]) {
      assert.equal(await log.opened, 200)
      await log.waitFor((e) => e.event === 'mgen.snapshot', 'the snapshot')
    }
    const promptId = stub.prompts[0]?.id
    assert.ok(promptId, 'comfy-stub received the job\'s prompt')
    return { daemon, stub, job, read, first, late, second, promptId }
  })

  it('MGEN-C-041.1 a status read mid-render returns stage, step, percent and a latest preview reference that reads as an image', async () => {
    const { daemon, read } = await run()
    assert.equal(read.status, 200, `status read answered ${read.status} ${JSON.stringify(read.body).slice(0, 200)}`)
    assert.equal(read.body.state, 'rendering')
    assert.equal(read.body.stage, 'rendering')
    assert.equal(read.body.step, 10)
    assert.equal(typeof read.body.percent, 'number')
    assert.ok((read.body.percent as number) > 0, 'percent has moved by step 10')
    assert.equal(typeof read.body.preview, 'string', 'the status read references the latest preview')
    const preview = await readPreviewReference(daemon.origin, read.body.preview as string)
    assert.equal(preview.status, 200)
    assert.ok(isPng(preview.bytes), 'the preview reference reads as a PNG image')
    assert.deepEqual(preview.bytes, fixtureBytes('input-4x4.png'), 'the latest preview is the frame comfy-stub sent')
  })

  it('MGEN-C-041.2 a client subscribing mid-render first receives a snapshot equal to the status read', async () => {
    const { late, read, job } = await run()
    assert.equal(late.events[0]?.event, 'mgen.snapshot', `first event: ${late.events[0]?.event}`)
    const inSnapshot = jobInSnapshot(late.events[0].data, job)
    assert.ok(inSnapshot, `the snapshot lists the running job: ${JSON.stringify(late.events[0].data).slice(0, 400)}`)
    assert.deepEqual(progressFields(inSnapshot), progressFields(read.body as unknown as Record<string, unknown>))
  })

  it('MGEN-C-041.3 three clients following one job report the same stage and step at each event', async () => {
    const { stub, first, late, second, job, promptId } = await run()
    const latest = (log: EventLog): { stage: unknown; step: unknown } => {
      const events = log.forJob(job)
      const last: ReceivedEvent | undefined = events[events.length - 1]
      const snapshotJob = jobInSnapshot(log.events[0]?.data, job)
      const source = last?.data ?? snapshotJob ?? {}
      return { stage: source.stage, step: source.step }
    }
    for (let step = 11; step <= 15; step++) {
      stub.release(promptId, step)
      await Promise.all(
        [first, late, second].map((log) =>
          log.waitFor((e) => e.event === 'mgen.job' && e.data.id === job && e.data.step === step, `step ${step}`),
        ),
      )
      const views = [first, late, second].map(latest)
      assert.deepEqual(views[1], views[0], `late subscriber agrees with the first at step ${step}`)
      assert.deepEqual(views[2], views[0], `second subscriber agrees with the first at step ${step}`)
      assert.deepEqual(views[0], { stage: 'rendering', step })
    }
  })

  it('MGEN-C-042.1 a subscriber receives a preview frame after the backend sends one', async () => {
    const { first, job } = await run()
    const frame = await first.waitFor((e) => e.event === 'mgen.preview' && e.data.job === job, 'a preview frame')
    assert.equal(frame.data.mime, 'image/png')
    assert.deepEqual(previewBytes(frame.data.data), fixtureBytes('input-4x4.png'), 'the frame holds the image comfy-stub sent')
  })
})
