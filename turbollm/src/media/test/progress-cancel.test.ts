// flow:mgen-cancel (MGEN-C-043.1-.3) and contract:mgen-ended-job-absorbs (MGEN-C-044.1, MGEN-C-044.2), on the real
// daemon with the ComfyUI backend against comfy-stub; the cancel-while-saving variant runs on the test-backend, whose
// output the test holds open half-written.
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { ComfyStub } from './test-support/comfy-stub'
import type { EventLog } from './test-support/event-log'
import { bootMediaDaemon, type MediaDaemon, textToImage } from './test-support/media-daemon'
import { HeldOutput } from './test-support/progress-frames'
import { acceptedJobId, endEvents, endOf, sharedRun, Teardown } from './test-support/progress-jobs'
import { mediaStorageFiles, waitForPartialFile } from './test-support/progress-storage'
import { TestBackend } from './test-support/test-backend'
import { fixtureBytes } from './test-support/vectors'

async function bootOnStub(teardown: Teardown): Promise<{ stub: ComfyStub; daemon: MediaDaemon; log: EventLog }> {
  const stub = await new ComfyStub().start()
  teardown.add(() => stub.stop())
  const daemon = await bootMediaDaemon({ comfyui: { url: stub.url } })
  teardown.add(() => daemon.stop())
  const log = daemon.subscribe()
  assert.equal(await log.opened, 200, 'the event channel answers the owner')
  return { stub, daemon, log }
}

function atStep(log: EventLog, job: string, step: number) {
  return log.waitFor((e) => e.event === 'mgen.job' && e.data.id === job && e.data.step === step, `${job} at step ${step}`, 30_000)
}

describe('flow:mgen-cancel', () => {
  const teardown = new Teardown()
  after(() => teardown.run())

  // r renders 30 steps and is held after step 10; q waits behind it; n is held after its first step.
  const run = sharedRun(async () => {
    const { stub, daemon, log } = await bootOnStub(teardown)
    stub.next({ stepsPerPass: 30, previews: 0, holdBeforeStep: 10 })
    stub.next({ stepsPerPass: 30, previews: 0, holdBeforeStep: 1 })
    const r = acceptedJobId(await daemon.client.submit(textToImage('job r')), 'job r')
    const q = acceptedJobId(await daemon.client.submit(textToImage('job q')), 'job q')
    const n = acceptedJobId(await daemon.client.submit(textToImage('job n')), 'job n')
    const cancelQ = await daemon.client.cancel(q)
    const qEnd = await log.waitForEnd(q)
    const queueAfterQ = await daemon.client.queue()
    await atStep(log, r, 10)
    const interruptsBeforeR = stub.requestsTo('/interrupt').length
    const cancelR = await daemon.client.cancel(r)
    const rEnd = await log.waitForEnd(r)
    await atStep(log, n, 1)
    const cancelN = await daemon.client.cancel(n)
    const nEnd = await log.waitForEnd(n)
    const statuses = await Promise.all([r, n].map((id) => daemon.client.status(id)))
    const listing = await daemon.client.list()
    return { stub, daemon, log, r, q, n, cancelQ, qEnd, queueAfterQ, interruptsBeforeR, cancelR, rEnd, cancelN, nEnd, statuses, listing }
  })

  it('MGEN-C-043.1 cancelling a queued job removes it from the queue, it ends cancelled and its prompt never reaches ComfyUI', async () => {
    const { stub, q, cancelQ, qEnd, queueAfterQ } = await run()
    assert.equal(cancelQ.status, 200)
    assert.equal(cancelQ.body.state, 'cancelled')
    assert.equal(qEnd.data.state, 'cancelled')
    assert.equal(queueAfterQ.status, 200)
    assert.ok(Array.isArray(queueAfterQ.body.jobs), 'the queue snapshot lists its jobs')
    const listed = queueAfterQ.body.jobs.map((job) => job.id)
    assert.ok(!listed.includes(q), `the queue snapshot still lists q: ${listed.join(', ')}`)
    assert.equal(stub.prompts.length, 2, 'comfy-stub received the prompts of r and n only')
  })

  it('MGEN-C-043.2 cancelling a running job interrupts the backend render and the next queued job starts', async () => {
    const { stub, cancelR, rEnd, interruptsBeforeR, log, n } = await run()
    assert.equal(cancelR.status, 200)
    assert.equal(rEnd.data.state, 'cancelled')
    assert.equal(interruptsBeforeR, 0, 'nothing interrupted ComfyUI before r was cancelled')
    assert.ok(stub.prompts[0]?.interrupted, "comfy-stub's render of r was interrupted")
    const nRendering = log.events.findIndex((e) => e.event === 'mgen.job' && e.data.id === n && e.data.stage === 'rendering')
    assert.ok(nRendering > log.events.indexOf(rEnd), 'n started rendering after r ended cancelled')
    assert.equal(stub.prompts.length, 2, 'n reached comfy-stub after r')
  })

  it('MGEN-C-043.3 a cancelled job leaves no media item and no output file, also when cancelled while saving', async () => {
    const { daemon, rEnd, nEnd, statuses, listing } = await run()
    for (const end of [rEnd, nEnd]) assert.deepEqual(endOf(end).media_ids ?? [], [], `a cancelled job's end carries no media: ${JSON.stringify(end.data)}`)
    for (const status of statuses) {
      assert.equal(status.status, 200)
      assert.equal(status.body.state, 'cancelled')
      assert.deepEqual(status.body.media_ids, [])
    }
    assert.equal(listing.status, 200)
    assert.deepEqual(listing.body.items, [], 'no media item was stored')
    assert.deepEqual(mediaStorageFiles(daemon.dataDir), [], 'storage holds no output or temporary file')

    const saving = await cancelWhileSaving(teardown)
    assert.equal(saving.cancel.status, 200)
    assert.equal(saving.end.data.state, 'cancelled', 'a job cancelled while saving ends cancelled')
    assert.ok(saving.partialBeforeCancel.length > 0, 'the output was being written when the cancel came')
    assert.deepEqual(saving.listing, [], 'no media item was stored for the job cancelled while saving')
    assert.deepEqual(saving.filesAfter, [], 'the partial output file is gone')
  })
})

/** The interruption variant: the test-backend's output is half sent when the job is cancelled. */
async function cancelWhileSaving(teardown: Teardown) {
  const backend = new TestBackend().next({ holdBeforeStep: 0 })
  const daemon = await bootMediaDaemon({ backends: { test: backend } })
  teardown.add(() => daemon.stop())
  const log = daemon.subscribe()
  assert.equal(await log.opened, 200)
  const job = acceptedJobId(await daemon.client.submit(textToImage('cancel while saving')), 'saving job')
  await backend.waitForAccepted(1)
  const output = new HeldOutput('ComfyUI_00001_.png', 'image/png', fixtureBytes('output-with-metadata.png').subarray(0, 200))
  backend.emitLate({ jobId: job, type: 'stage', stage: 'saving' })
  backend.emitLate({ jobId: job, type: 'outputs', outputs: [output] })
  await output.pulled()
  const partialBeforeCancel = await waitForPartialFile(daemon.dataDir)
  const cancel = await daemon.client.cancel(job)
  const end = await log.waitForEnd(job)
  output.finish(fixtureBytes('output-with-metadata.png').subarray(200))
  const listing = (await daemon.client.list()).body.items ?? []
  return { cancel, end, partialBeforeCancel, listing, filesAfter: mediaStorageFiles(daemon.dataDir) }
}

describe('contract:mgen-ended-job-absorbs', () => {
  const teardown = new Teardown()
  after(() => teardown.run())

  const run = sharedRun(async () => {
    const { stub, daemon, log } = await bootOnStub(teardown)
    stub.next({ stepsPerPass: 30, previews: 0, holdBeforeStep: 4 })
    const a = acceptedJobId(await daemon.client.submit(textToImage('job a')), 'job a')
    await atStep(log, a, 4)
    const cancels = await Promise.all([daemon.client.cancel(a), daemon.client.cancel(a)])
    await log.waitForEnd(a)
    const b = acceptedJobId(await daemon.client.submit(textToImage('job b')), 'job b')
    const bEnd = await log.waitForEnd(b, 30_000)
    const bMedia = endOf(bEnd).media_ids ?? []
    const cancelB = await daemon.client.cancel(b)
    const statusB = await daemon.client.status(b)
    const bReads = await Promise.all(bMedia.map(async (id) => ({ record: await daemon.client.mediaRead(id), file: await daemon.client.mediaFile(id) })))
    const statusA = await daemon.client.status(a)
    return { stub, log, a, b, cancels, bEnd, bMedia, cancelB, statusB, bReads, statusA }
  })

  it('MGEN-C-044.1 cancel on a done job leaves it done with its media and answers done', async () => {
    const { bEnd, bMedia, cancelB, statusB, bReads, log, b } = await run()
    assert.equal(bEnd.data.state, 'done')
    assert.equal(bMedia.length, 1, 'b has its media item')
    assert.equal(cancelB.status, 200, `cancel answered ${cancelB.status}`)
    assert.equal(cancelB.body.state, 'done', 'the cancel answer states the actual end state')
    assert.equal(statusB.body.state, 'done')
    assert.deepEqual(statusB.body.media_ids, bMedia)
    for (const read of bReads) {
      assert.equal(read.record.status, 200)
      assert.notEqual(read.record.body.deleted, true)
      assert.equal(read.file.status, 200)
      assert.deepEqual(read.file.bytes, fixtureBytes('output-with-metadata.png'))
    }
    assert.equal(endEvents(log, b).length, 1, 'the cancel sent no second end event for b')
  })

  it('MGEN-C-044.2 two cancels of one running job produce one cancelled state and one backend interrupt', async () => {
    const { stub, log, a, cancels, statusA } = await run()
    for (const answer of cancels) {
      assert.equal(answer.status, 200)
      assert.equal(answer.body.state, 'cancelled')
    }
    assert.equal(endEvents(log, a).length, 1, 'one cancelled transition')
    assert.equal(endEvents(log, a)[0].data.state, 'cancelled')
    assert.equal(statusA.body.state, 'cancelled')
    assert.equal(stub.requestsTo('/interrupt').length, 1, 'comfy-stub received one interrupt')
  })
})
