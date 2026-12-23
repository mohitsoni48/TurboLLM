// inspect:mgen-media-bytes-and-record (MGEN-C-050.1-.4) and flow:mgen-output-rejection (MGEN-C-051.1, MGEN-C-051.2).
// Outputs come from comfy-stub through the real ComfyUI backend; MGEN-C-050.4 holds the second output of a job
// half-sent on the test-backend, so "done before every item is stored" cannot hide in a race.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { tmpDir } from '../../test-support/tmp'
import { ComfyStub } from './test-support/comfy-stub'
import type { MediaRecord } from './test-support/contract-client'
import { bootMediaDaemon, textToImage } from './test-support/media-daemon'
import { HeldOutput } from './test-support/progress-frames'
import { acceptedJobId, endOf, sharedRun, Teardown, withDeadline } from './test-support/progress-jobs'
import { freeDiskBytes, mediaStorageFiles, sha256, writeSizeLimitFiles } from './test-support/progress-storage'
import { TestBackend } from './test-support/test-backend'
import { fixtureBytes, fixturePath, MGEN_VALUES, specStrings } from './test-support/vectors'

const MANIFEST = JSON.parse(readFileSync(fixturePath('manifest.json'), 'utf8')) as { sha256: Record<string, string> }
const METADATA_PNG = 'output-with-metadata.png'
/** A 16x8 H.264 MP4 of 2.000 s (4 frames at 2 fps, 1 622 bytes), made with
 *  `ffmpeg -f lavfi -i color=c=black:s=16x8:d=2:r=2 -c:v libx264 -pix_fmt yuv420p -movflags +faststart`; the
 *  validation fixtures hold no video. Its size differs from the 8x8 images so a dimension read from an image cannot
 *  pass for it. */
const VIDEO_FIXTURE = fileURLToPath(new URL('./fixtures/video-16x8-2s.mp4', import.meta.url))
const VIDEO_WIDTH = 16
const VIDEO_HEIGHT = 8
const VIDEO_DURATION_S = 2
const SECOND_PNG = 'output-second.png'
/** The over-limit run may write up to the cap to a temporary file before abandoning it. */
const DISK_NEEDED_FOR_OVER_LIMIT = MGEN_VALUES.mediaMaxBytes + 512 * 1024 * 1024

describe('inspect:mgen-media-bytes-and-record', () => {
  const teardown = new Teardown()
  after(() => teardown.run())

  const run = sharedRun(async () => {
    const stub = await new ComfyStub().start()
    teardown.add(() => stub.stop())
    const daemon = await bootMediaDaemon({ comfyui: { url: stub.url } })
    teardown.add(() => daemon.stop())
    const log = daemon.subscribe()
    assert.equal(await log.opened, 200)
    stub.next({ outputs: [{ filename: 'ComfyUI_00001_.png', declaredType: 'image/png', bytes: fixtureBytes(METADATA_PNG) }] })
    stub.next({
      outputs: [
        { filename: 'ComfyUI_00002_.png', declaredType: 'image/png', bytes: fixtureBytes(METADATA_PNG) },
        { filename: 'ComfyUI_00003_.png', declaredType: 'image/png', bytes: fixtureBytes(SECOND_PNG) },
      ],
    })
    const oneSubmission = textToImage('job one', { seed: 42 })
    const one = acceptedJobId(await daemon.client.submit(oneSubmission), 'job one')
    const two = acceptedJobId(await daemon.client.submit(textToImage('job two')), 'job two')
    const oneEnd = await log.waitForEnd(one, 30_000)
    const twoEnd = await log.waitForEnd(two, 30_000)
    const read = async (id: string) => ({ id, record: await daemon.client.mediaRead(id), file: await daemon.client.mediaFile(id) })
    const oneItems = await Promise.all((endOf(oneEnd).media_ids ?? []).map(read))
    const twoItems = await Promise.all((endOf(twoEnd).media_ids ?? []).map(read))
    return { one, oneSubmission, oneEnd, twoEnd, oneItems, twoItems }
  })

  it("MGEN-C-050.1 a done job's media file is byte-identical to ComfyUI's file, embedded prompt and workflow included", async () => {
    const { oneEnd, oneItems } = await run()
    assert.equal(oneEnd.data.state, 'done')
    assert.equal(oneItems.length, 1, 'job one has one media item')
    const [item] = oneItems
    assert.equal(item.file.status, 200)
    assert.equal(sha256(item.file.bytes), MANIFEST.sha256[METADATA_PNG], 'stored bytes hash equal to the fixture')
    assert.ok(item.file.bytes.includes(Buffer.from('tEXtprompt')) && item.file.bytes.includes(Buffer.from('tEXtworkflow')), 'prompt and workflow chunks kept')
  })

  it('MGEN-C-050.2 a workflow that writes two images yields two media items on one job', async () => {
    const { twoEnd, twoItems } = await run()
    assert.equal(twoEnd.data.state, 'done')
    assert.equal(twoItems.length, 2, 'job two has two media items')
    assert.notEqual(twoItems[0].id, twoItems[1].id)
    const hashes = twoItems.map((item) => sha256(item.file.bytes)).sort()
    assert.deepEqual(hashes, [MANIFEST.sha256[METADATA_PNG], MANIFEST.sha256[SECOND_PNG]].sort())
  })

  it('MGEN-C-050.3 each media item record holds job, origin, mode, resolved parameters, workflow, type, size, dimensions and created time', async () => {
    const { one, oneSubmission, oneItems } = await run()
    assert.equal(oneItems.length, 1, 'job one has one media item')
    const { record } = oneItems[0]
    assert.equal(record.status, 200)
    const body: MediaRecord = record.body
    assert.equal(body.job_id, one)
    assert.deepEqual(body.origin, oneSubmission.origin)
    assert.equal(body.mode, 'text_to_image')
    assert.equal(typeof body.resolved, 'object')
    assert.equal(body.resolved?.seed, 42, 'resolved parameters hold the seed the job ran with')
    assert.equal(typeof body.workflow?.name, 'string')
    assert.ok((body.workflow?.name ?? '').length > 0, 'workflow name')
    assert.equal(typeof body.workflow?.version, 'string')
    assert.ok((body.workflow?.version ?? '').length > 0, 'workflow version')
    assert.equal(body.media_type, 'image/png')
    assert.equal(body.bytes, fixtureBytes(METADATA_PNG).length)
    assert.equal(body.width, 8)
    assert.equal(body.height, 8)
    assert.equal(body.duration_s, null, 'an image has no duration')
    assert.equal(typeof body.created_at, 'number')
    assert.ok(body.created_at > 0)
  })

  it('MGEN-C-050.3 a video media item record holds its width, height and duration', async () => {
    const stub = await new ComfyStub().start()
    teardown.add(() => stub.stop())
    const daemon = await bootMediaDaemon({ comfyui: { url: stub.url } })
    teardown.add(() => daemon.stop())
    const log = daemon.subscribe()
    assert.equal(await log.opened, 200)
    const video = readFileSync(VIDEO_FIXTURE)
    stub.next({ outputs: [{ filename: 'TurboLLM_00001_.mp4', declaredType: 'video/mp4', bytes: video }] })
    const job = acceptedJobId(await daemon.client.submit({ ...textToImage('a fox running'), mode: 'text_to_video', length_s: 2 }), 'video job')
    const end = await log.waitForEnd(job, 30_000)
    assert.equal(end.data.state, 'done', `the video job ended ${JSON.stringify(end.data).slice(0, 300)}`)
    const ids = endOf(end).media_ids ?? []
    assert.equal(ids.length, 1, 'the video job has one media item')
    const record = await daemon.client.mediaRead(ids[0])
    assert.equal(record.status, 200)
    const body: MediaRecord = record.body
    assert.equal(body.job_id, job)
    assert.equal(body.mode, 'text_to_video')
    assert.equal(body.media_type, 'video/mp4')
    assert.equal(body.bytes, video.length)
    assert.equal(body.width, VIDEO_WIDTH, 'the video width is recorded')
    assert.equal(body.height, VIDEO_HEIGHT, 'the video height is recorded')
    assert.equal(typeof body.duration_s, 'number', `the video duration is recorded, got ${String(body.duration_s)}`)
    assert.ok(Math.abs((body.duration_s as number) - VIDEO_DURATION_S) < 0.05, `duration ${String(body.duration_s)} s, expected ${VIDEO_DURATION_S} s`)
  })

  it('MGEN-C-050.4 a done job is observed only after all of its media items can be read', async () => {
    const backend = new TestBackend().next({ holdBeforeStep: 0 })
    const daemon = await bootMediaDaemon({ backends: { test: backend } })
    teardown.add(() => daemon.stop())
    const job = acceptedJobId(await daemon.client.submit(textToImage('two outputs')), 'job')
    await backend.waitForAccepted(1)
    const second = fixtureBytes(SECOND_PNG)
    const held = new HeldOutput('ComfyUI_00002_.png', 'image/png', second.subarray(0, 40))
    const first = new HeldOutput('ComfyUI_00001_.png', 'image/png', fixtureBytes(METADATA_PNG))
    first.finish(new Uint8Array())
    backend.emitLate({ jobId: job, type: 'stage', stage: 'saving' })
    backend.emitLate({ jobId: job, type: 'outputs', outputs: [first, held] })
    await withDeadline(held.pulled(), 15_000, 'the daemon reading the second output')
    const whileHeld = await daemon.client.status(job)
    assert.equal(whileHeld.status, 200)
    assert.notEqual(whileHeld.body.state, 'done', 'not done while the second output is still being stored')

    held.finish(second.subarray(40))
    const deadline = Date.now() + 30_000
    let observed = whileHeld
    while (observed.body.state !== 'done') {
      assert.ok(Date.now() < deadline, `job never read done: ${JSON.stringify(observed.body).slice(0, 300)}`)
      assert.notEqual(observed.body.state, 'failed', `job failed: ${JSON.stringify(observed.body).slice(0, 300)}`)
      observed = await daemon.client.status(job)
    }
    const ids = observed.body.media_ids
    assert.equal(ids.length, 2, 'the done job lists both items')
    const files = await Promise.all(ids.map((id) => daemon.client.mediaFile(id)))
    for (const file of files) assert.equal(file.status, 200, 'every item reads at the first done observation')
    assert.deepEqual(files.map((f) => sha256(f.bytes)).sort(), [MANIFEST.sha256[METADATA_PNG], MANIFEST.sha256[SECOND_PNG]].sort())
  })
})

describe('flow:mgen-output-rejection', () => {
  const teardown = new Teardown()
  after(() => teardown.run())

  const boot = sharedRun(async () => {
    const stub = await new ComfyStub().start()
    teardown.add(() => stub.stop())
    const daemon = await bootMediaDaemon({ comfyui: { url: stub.url } })
    teardown.add(() => daemon.stop())
    const log = daemon.subscribe()
    assert.equal(await log.opened, 200)
    return { stub, daemon, log }
  })

  it('MGEN-C-051.1 a backend output whose content is text ends the job failed with output_unsupported, whatever its name or type', async () => {
    const { stub, daemon, log } = await boot()
    stub.next({ outputs: [{ filename: 'ComfyUI_00001_.png', declaredType: 'image/png', bytes: fixtureBytes('output-text-named.png') }] })
    const one = acceptedJobId(await daemon.client.submit(textToImage('text output')), 'job one')
    const end = await log.waitForEnd(one, 30_000)
    assert.equal(end.data.state, 'failed')
    assert.equal(endOf(end).category, 'output_unsupported')
    assert.equal(endOf(end).reason, specStrings()['mgen.error.output_unsupported'])
    assert.deepEqual(endOf(end).media_ids ?? [], [])
    assert.deepEqual((await daemon.client.list()).body.items, [], 'no media item was stored')
    assert.deepEqual(mediaStorageFiles(daemon.dataDir), [], 'no file was kept')
  })

  it('MGEN-C-051.2 a backend output over value:mgen.output.max_bytes ends failed with output_too_large and leaves no partial file', async () => {
    const { stub, daemon, log } = await boot()
    const free = freeDiskBytes(daemon.dataDir)
    assert.ok(free >= DISK_NEEDED_FOR_OVER_LIMIT, `the over-limit run needs ${DISK_NEEDED_FOR_OVER_LIMIT} free bytes for the daemon's temporary file; ${free} are free`)
    const { overLimit } = writeSizeLimitFiles(tmpDir('mgen-size-limit-'))
    stub.next({ outputs: [{ filename: 'ComfyUI_00001_.mp4', declaredType: 'video/mp4', path: overLimit }] })
    const two = acceptedJobId(await daemon.client.submit({ ...textToImage('over the limit'), mode: 'text_to_video' }), 'job two')
    const end = await log.waitForEnd(two, 240_000)
    assert.equal(end.data.state, 'failed')
    assert.equal(endOf(end).category, 'output_too_large')
    assert.equal(endOf(end).reason, specStrings()['mgen.error.output_too_large'])
    assert.deepEqual((await daemon.client.list()).body.items, [], 'no media item was stored')
    assert.deepEqual(mediaStorageFiles(daemon.dataDir), [], 'no media, partial or temporary file was kept')
  })
})
