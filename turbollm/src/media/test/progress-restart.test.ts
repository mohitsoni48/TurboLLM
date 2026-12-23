// flow:mgen-media-survives-restart (MGEN-C-052.1) and flow:mgen-restart-mid-queue (MGEN-C-060.1, .2, .4), on the
// test-backend. Each run covers both restarts of checks.md: the daemon's real stop, and a crash, modelled by booting
// on a copy of the data directory taken while the daemon ran (progress-restart.ts says why).
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import type { CallResult, JobSnapshot, MediaRecord } from './test-support/contract-client'
import { bootMediaDaemon, textToImage } from './test-support/media-daemon'
import { HeldOutput } from './test-support/progress-frames'
import { acceptedJobId, endOf, onlyOnce, sharedRun, Teardown, withDeadline } from './test-support/progress-jobs'
import { crashImageOf, type RebootedDaemon, rebootOnDataDir } from './test-support/progress-restart'
import { mediaStorageFiles, sha256, waitForPartialFile } from './test-support/progress-storage'
import { TestBackend } from './test-support/test-backend'
import { fixtureBytes } from './test-support/vectors'

const MP4_HEAD = Buffer.from('000000186674797069736f6d0000020069736f6d6d703431', 'hex')
const SMALL_VIDEO = Buffer.concat([MP4_HEAD, Buffer.alloc(4096)])
const STOP_DEADLINE_MS = 30_000

interface StoredItem {
  status: number
  record: MediaRecord
  sha: string
}

async function readItems(client: RebootedDaemon['client'], ids: string[]): Promise<Record<string, StoredItem>> {
  const entries = await Promise.all(
    ids.map(async (id) => {
      const [record, file] = await Promise.all([client.mediaRead(id), client.mediaFile(id)])
      return [id, { status: Math.max(record.status, file.status), record: record.body, sha: sha256(file.bytes) }] as const
    }),
  )
  return Object.fromEntries(entries)
}

describe('flow:mgen-media-survives-restart', () => {
  const teardown = new Teardown()
  after(() => teardown.run())

  it('MGEN-C-052.1 after a clean restart and after a crash each media item reads with the same bytes and record', async () => {
    const backend = new TestBackend()
      .next({ outputs: [{ name: 'ComfyUI_00001_.png', declaredType: 'image/png', bytes: fixtureBytes('output-with-metadata.png') }] })
      .next({ outputs: [{ name: 'ComfyUI_00002_.png', declaredType: 'image/png', bytes: fixtureBytes('output-second.png') }] })
      .next({ outputs: [{ name: 'ComfyUI_00003_.mp4', declaredType: 'video/mp4', bytes: SMALL_VIDEO }] })
    const first = await bootMediaDaemon({ backends: { test: backend } })
    const stopFirst = onlyOnce(() => first.stop())
    teardown.add(stopFirst)
    const log = first.subscribe()
    assert.equal(await log.opened, 200)
    const jobs = [
      acceptedJobId(await first.client.submit(textToImage('image one')), 'image one'),
      acceptedJobId(await first.client.submit(textToImage('image two')), 'image two'),
      acceptedJobId(await first.client.submit({ ...textToImage('video'), mode: 'text_to_video' }), 'video'),
    ]
    const ends = await Promise.all(jobs.map((job) => log.waitForEnd(job, 30_000)))
    const ids = ends.flatMap((end) => endOf(end).media_ids ?? [])
    assert.equal(ids.length, 3, `three done jobs with one item each: ${JSON.stringify(ends.map((e) => e.data))}`)
    const before = await readItems(first.client, ids)
    for (const item of Object.values(before)) assert.equal(item.status, 200, 'every item reads before the restart')

    await stopFirst()
    const restarted = await rebootOnDataDir(first.dataDir, { backends: { test: new TestBackend() } })
    teardown.add(() => restarted.stop())
    assert.deepEqual(await readItems(restarted.client, ids), before, 'after a clean restart')

    const image = crashImageOf(restarted.dataDir)
    await restarted.stop()
    const afterCrash = await rebootOnDataDir(image, { backends: { test: new TestBackend() } })
    teardown.add(() => afterCrash.stop())
    assert.deepEqual(await readItems(afterCrash.client, ids), before, 'after a crash')
  })
})

interface RestartOutcome {
  /** The data directory the restarted daemon found had a partial output in it. */
  partialFilesBefore: string[]
  early: CallResult<{ id: string; state: string; jobs_ahead: number }>
  statuses: Record<string, CallResult<JobSnapshot>>
  acceptedAfter: string[]
  filesAfter: string[]
  itemsOfOldJobs: string[]
}

describe('flow:mgen-restart-mid-queue', () => {
  const teardown = new Teardown()
  after(() => teardown.run())

  // One job writing its output (held half-sent), two queued; then a crash and, separately, a clean stop.
  const run = sharedRun(async () => {
    const backend = new TestBackend().next({ holdBeforeStep: 0 })
    const daemon = await bootMediaDaemon({ backends: { test: backend } })
    const stopDaemon = onlyOnce(() => daemon.stop())
    teardown.add(stopDaemon)
    const rendering = acceptedJobId(await daemon.client.submit(textToImage('rendering job')), 'rendering job')
    const queued = [
      acceptedJobId(await daemon.client.submit(textToImage('queued one')), 'queued one'),
      acceptedJobId(await daemon.client.submit(textToImage('queued two')), 'queued two'),
    ]
    await backend.waitForAccepted(1)
    const output = new HeldOutput('ComfyUI_00001_.png', 'image/png', Buffer.concat([fixtureBytes('output-with-metadata.png').subarray(0, 64), Buffer.alloc(256 * 1024)]))
    backend.emitLate({ jobId: rendering, type: 'stage', stage: 'saving' })
    backend.emitLate({ jobId: rendering, type: 'outputs', outputs: [output] })
    await withDeadline(output.pulled(), 15_000, 'the daemon reading the output')
    await waitForPartialFile(daemon.dataDir)
    const acceptedBefore = backend.accepted.map((a) => a.job.id)

    const image = crashImageOf(daemon.dataDir)
    const crashPartials = mediaStorageFiles(image)
    await withDeadline(stopDaemon(), STOP_DEADLINE_MS, 'the daemon stopping mid-write')
    const cleanPartials = mediaStorageFiles(daemon.dataDir)
    const oldJobs = [rendering, ...queued]
    const afterCrash = await restartAndRead(image, crashPartials, oldJobs, teardown)
    const afterStop = await restartAndRead(daemon.dataDir, cleanPartials, oldJobs, teardown)
    return { rendering, queued, acceptedBefore, outcomes: { 'after a crash': afterCrash, 'after a clean stop': afterStop } }
  })

  it('MGEN-C-060.1 after a restart a job that was rendering reads interrupted', async () => {
    const { rendering, outcomes } = await run()
    for (const [when, outcome] of Object.entries(outcomes)) {
      const status = outcome.statuses[rendering]
      assert.equal(status.status, 200, `${when}: status read answered ${status.status}`)
      assert.equal(status.body.state, 'interrupted', `${when}: the rendering job`)
    }
  })

  it('MGEN-C-060.2 after a restart a job that was queued reads interrupted and is not run', async () => {
    const { queued, acceptedBefore, rendering, outcomes } = await run()
    assert.deepEqual(acceptedBefore, [rendering], 'before the restart only the rendering job reached the backend')
    for (const [when, outcome] of Object.entries(outcomes)) {
      for (const job of queued) {
        assert.equal(outcome.statuses[job].body.state, 'interrupted', `${when}: queued job ${job}`)
        assert.ok(!outcome.acceptedAfter.includes(job), `${when}: queued job ${job} was run after the restart`)
      }
      assert.ok(outcome.early.status >= 200 && outcome.early.status < 300, `${when}: the early submission was refused (${outcome.early.status})`)
      assert.deepEqual(outcome.acceptedAfter, [outcome.early.body.id], `${when}: only the new submission reached the backend`)
    }
  })

  it('MGEN-C-060.4 no media item or partial output file exists for an interrupted job', async () => {
    const { rendering, queued, outcomes } = await run()
    for (const [when, outcome] of Object.entries(outcomes)) {
      if (when === 'after a crash') assert.ok(outcome.partialFilesBefore.length > 0, 'the crash left a partial output to clean up')
      assert.deepEqual(outcome.filesAfter, [], `${when}: storage holds no media, partial or temporary file`)
      assert.deepEqual(outcome.itemsOfOldJobs, [], `${when}: no media item belongs to an interrupted job`)
      for (const job of [rendering, ...queued]) assert.deepEqual(outcome.statuses[job].body.media_ids, [], `${when}: ${job} lists no media`)
    }
  })
})

/** Boots on `dataDir`, submits at once, then reads the old jobs and the storage. The new backend holds every job, so
 *  the early submission writes no file of its own. */
async function restartAndRead(dataDir: string, partialFilesBefore: string[], oldJobs: string[], teardown: Teardown): Promise<RestartOutcome> {
  const backend = new TestBackend().next({ holdBeforeStep: 0 })
  const daemon = await rebootOnDataDir(dataDir, { backends: { test: backend } })
  teardown.add(() => daemon.stop())
  const early = await daemon.client.submit(textToImage('early after restart'))
  const statuses = Object.fromEntries(await Promise.all(oldJobs.map(async (job) => [job, await daemon.client.status(job)] as const)))
  if (early.status < 300) await withDeadline(backend.waitForAccepted(1), 15_000, 'the early submission reaching the backend')
  const listing = await daemon.client.list()
  const itemsOfOldJobs = (listing.body.items ?? []).filter((item) => item.job_id !== null && oldJobs.includes(item.job_id)).map((item) => item.id)
  const outcome: RestartOutcome = {
    partialFilesBefore,
    early,
    statuses,
    acceptedAfter: backend.accepted.map((a) => a.job.id),
    filesAfter: mediaStorageFiles(dataDir),
    itemsOfOldJobs,
  }
  await withDeadline(daemon.stop(), STOP_DEADLINE_MS, 'the restarted daemon stopping')
  return outcome
}
