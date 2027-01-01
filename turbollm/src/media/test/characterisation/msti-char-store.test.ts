// Characterisation suite of media-store-integrity (MSTI-C-001.1, MSTI-C-107, MSTI-SF-1): today's outcomes of storing,
// registering, reading, announcing and summing media items, pinned before the store is refactored. Every check drives
// the booted daemon through its public routes, its event channel and the harness hooks checks.md names (chat fixture,
// sweeps on demand, storage probe, crash image); none imports the media store, its parts or the media module.
// An expected value here changes only when the spec names the behaviour change first (MSTI-C-001.2).
//
// base: 4b04a399 (dexter/media-store-integrity-web-typescript before this feature's first change)
// (see msti-char-suite.ts for pinned)
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 src/media/test/characterisation/
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tmpDir } from '../../../test-support/tmp'
import { HeldOutput } from '../test-support/progress-frames'
import { crashImageOf } from '../test-support/progress-restart'
import { DiskOutputBackend, hashFile, readStreamed, registerStreamed, writeSizeLimitFiles } from '../test-support/store-upload'
import { bootMediaDaemon } from '../test-support/media-daemon'
import { ContractClient, type MediaRecord } from '../test-support/contract-client'
import { enableTurboLink, mintLinkToken } from '../test-support/store-access'
import { paddedMp4, paddedPng } from '../test-support/store-fixture'
import { TestBackend } from '../test-support/test-backend'
import { fixtureBytes, MGEN_VALUES, specStrings } from '../test-support/vectors'
import { backendOutput, FIXTURE_FILES, twoImageOutputs } from '../integrity/test-support/msti-fixtures'
import { bootMstiWorld, startFromImage } from '../integrity/test-support/msti-world'
import { storedFileIds, tempNames } from '../integrity/test-support/store-probe'
import { pngSize, recordOf, stored } from './test-support/char-checks'

const BIG = { timeout: 600_000 }
const LONG = { timeout: 120_000 }

test('MGEN-C-050.1 MGEN-C-050.2 MGEN-C-050.3 MGEN-C-056.1 MGEN-C-057.1 characterisation a job with two outputs ends done with two byte-identical items carrying their full records, each announced once and readable on arrival', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MGEN-C-050.1')
  const job = await w.submit({ outputs: twoImageOutputs() }, { prompt: 'two foxes', seed: 7 })
  const first = await w.events.waitFor((e) => e.event === 'media.added', 'the first media.added')
  const firstRead = await w.daemon.client.mediaFile(String(first.data.id))
  const second = await w.events.waitFor((e) => e.event === 'media.added' && e.data.id !== first.data.id, 'the second media.added')
  const secondRead = await w.daemon.client.mediaFile(String(second.data.id))
  const end = await w.jobEnd(job)

  assert.equal(end.state, 'done', 'the job ends done')
  assert.equal(end.media_ids.length, 2, 'MGEN-C-050.2 two media items on one job')
  assert.deepEqual([firstRead.status, secondRead.status], [200, 200], 'MGEN-C-057.1 each file read made on arrival of its notice succeeds')
  assert.deepEqual(new Set([first.data.id, second.data.id]), new Set(end.media_ids), 'MGEN-C-057.1 the notices name the two items')
  const expected = [FIXTURE_FILES.outputWithMetadata().bytes, FIXTURE_FILES.outputSecond().bytes]
  for (const [index, id] of end.media_ids.entries()) {
    assert.equal(w.events.named('media.added').filter((e) => e.data.id === id).length, 1, `${id} announced once`)
    const file = await w.daemon.client.mediaFile(id)
    assert.equal(file.status, 200)
    assert.equal(file.type, 'image/png', 'MGEN-C-056.1 an image content type')
    assert.ok(file.bytes.equals(Buffer.from(expected[index])), `MGEN-C-050.1 output ${index + 1} reads byte-identical, metadata included`)
    const record = await recordOf(w.daemon.client, id)
    const size = pngSize(expected[index])
    assert.deepEqual(
      { job_id: record.job_id, mode: record.mode, workflow: record.workflow, media_type: record.media_type, bytes: record.bytes, width: record.width, height: record.height, duration_s: record.duration_s },
      { job_id: job, mode: 'text_to_image', workflow: end.record.workflow, media_type: 'image/png', bytes: expected[index].length, width: size.width, height: size.height, duration_s: null },
      'MGEN-C-050.3 the record holds the job, mode, workflow, type, size, dimensions and no duration for an image',
    )
    assert.equal(record.origin.kind, 'chat', 'MGEN-C-050.3 and its origin')
    assert.equal((record.resolved as { seed?: number } | null)?.seed, 7, 'MGEN-C-050.3 and its resolved parameters')
    assert.ok(Number.isFinite(record.created_at), 'MGEN-C-050.3 and its created time')
  }
})

test('MGEN-C-050.4 characterisation a done job is observed only after all of its media items can be read', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MGEN-C-050.4')
  const job = await w.submit({ holdBeforeStep: 0 })
  await w.backend.waitForAccepted(1)
  const secondBytes = FIXTURE_FILES.outputSecond().bytes
  const first = new HeldOutput('ComfyUI_00001_.png', 'image/png', FIXTURE_FILES.outputWithMetadata().bytes)
  first.finish(new Uint8Array())
  const held = new HeldOutput('ComfyUI_00002_.png', 'image/png', secondBytes.subarray(0, 40))
  w.backend.emitLate({ jobId: job, type: 'stage', stage: 'saving' })
  w.backend.emitLate({ jobId: job, type: 'outputs', outputs: [first, held] })
  await held.pulled()
  assert.notEqual((await w.daemon.client.status(job)).body.state, 'done', 'not done while the second output is still being stored')
  held.finish(secondBytes.subarray(40))
  await w.events.waitFor((e) => e.event === 'mgen.job' && e.data.id === job && e.data.state === 'done', 'the job reads done')
  const ids = (await w.daemon.client.status(job)).body.media_ids
  const reads = await Promise.all(ids.map((id) => w.daemon.client.mediaFile(id)))
  assert.deepEqual(reads.map((read) => read.status), [200, 200], 'every item reads at once when done is observed')
})

test('MGEN-C-051.1 characterisation a backend output whose content is text ends the job failed with output_unsupported and stores nothing', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MGEN-C-051.1')
  const filesBefore = storedFileIds(w.daemon.dataDir)
  const job = await w.submit({ outputs: [{ name: 'ComfyUI_00001_.png', declaredType: 'image/png', bytes: fixtureBytes('output-text-named.png') }] })
  const end = await w.jobEnd(job)
  assert.deepEqual({ state: end.state, category: end.record.category, media: end.media_ids }, { state: 'failed', category: 'output_unsupported', media: [] })
  assert.equal(end.record.reason, specStrings()['mgen.error.output_unsupported'])
  assert.deepEqual(storedFileIds(w.daemon.dataDir), filesBefore, 'no file was kept')
  assert.deepEqual(tempNames(w.daemon.dataDir), [], 'no partial file')
})

test('MGEN-C-051.2 characterisation a backend output over value:mgen.output.max_bytes ends failed with output_too_large and leaves no partial file', BIG, async (t) => {
  const sizes = writeSizeLimitFiles(tmpDir('msti-size-'))
  const daemon = await bootMediaDaemon({ backends: { test: new DiskOutputBackend(new TestBackend(), sizes.overLimit, 'video/mp4') } })
  t.after(() => daemon.stop())
  const events = daemon.subscribe()
  const submitted = await daemon.client.submit({ mode: 'text_to_video', prompt: 'too long', length_s: 4, origin: { kind: 'api', request: 'msti-over' } })
  await events.waitForEnd(submitted.body.id, 500_000)
  const end = (await daemon.client.status(submitted.body.id)).body
  assert.deepEqual({ state: end.state, category: end.record.category }, { state: 'failed', category: 'output_too_large' })
  assert.deepEqual((await daemon.client.list()).body.items, [], 'no media item was stored')
  assert.deepEqual([...storedFileIds(daemon.dataDir), ...tempNames(daemon.dataDir)], [], 'no file and no partial file')
})

test('MGEN-C-052.1 characterisation after a restart each media item reads with the same bytes and record', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MGEN-C-052.1')
  const job = await w.jobEnd(await w.submit({ outputs: [backendOutput(FIXTURE_FILES.videoSmall())] }, { mode: 'text_to_video', length_s: 2 }))
  const registered = stored(await w.register(FIXTURE_FILES.image4096()), 'the registration')
  const ids = [...job.media_ids, registered.id]
  const before = await Promise.all(ids.map(async (id) => ({ record: await recordOf(w.daemon.client, id), file: (await w.daemon.client.mediaFile(id)).bytes })))
  await w.stop()
  const again = await startFromImage(t, w.daemon.dataDir)
  for (const [index, id] of ids.entries()) {
    assert.deepEqual(await recordOf(again.client, id), before[index].record, `${id} reads the same record`)
    assert.ok((await again.client.mediaFile(id)).bytes.equals(before[index].file), `${id} reads the same bytes`)
  }
})

test('MGEN-C-055.1 MGEN-C-057.2 characterisation registering a PNG under a chat message creates an item with a new ID that reads byte-identical, announced once', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MGEN-C-055.1')
  const file = FIXTURE_FILES.outputWithMetadata()
  const record = stored(await w.register(file), 'the registration')
  await w.events.waitFor((e) => e.event === 'media.added' && e.data.id === record.id, 'its media.added')
  assert.match(record.id, /^[0-9a-f-]{36}$/, 'a new media ID')
  assert.equal(record.job_id, null, 'no job')
  const read = await w.daemon.client.mediaFile(record.id)
  assert.equal(read.status, 200)
  assert.ok(read.bytes.equals(Buffer.from(file.bytes)), 'it reads byte-identical')
  assert.equal(w.events.named('media.added').filter((e) => e.data.id === record.id).length, 1, 'MGEN-C-057.2 one media.added names it')
  assert.ok((await w.daemon.client.listAllPages()).flat().includes(record.id), 'it is listed')
})

test('MGEN-C-055.2 characterisation registering a file that is not an image or video, or larger than value:mgen.register.max_bytes, is refused and stores nothing', BIG, async (t) => {
  const w = await bootMstiWorld(t, 'MGEN-C-055.2')
  const filesBefore = storedFileIds(w.daemon.dataDir)
  const text = await w.register({ bytes: fixtureBytes('output-text-named.png'), filename: 'output-text-named.png', declaredType: 'image/png' })
  assert.ok(text.status >= 400 && text.status < 500, `the text file is refused (answered ${text.status})`)
  const sizes = writeSizeLimitFiles(tmpDir('msti-size-'))
  const over = await registerStreamed(w.daemon.origin, sizes.overLimit, 'video/mp4', { origin: { kind: 'chat', ...w.message() } })
  assert.ok(over.status >= 400 && over.status < 500, `the file over the limit is refused (answered ${over.status})`)
  assert.deepEqual(storedFileIds(w.daemon.dataDir), filesBefore, 'no media file was stored')
  assert.deepEqual(tempNames(w.daemon.dataDir), [], 'no partial file is left')
  assert.deepEqual((await w.daemon.client.listAllPages()).flat(), [], 'nothing is listed')
})

test('MGEN-C-055.3 characterisation a registered video and a backend output of exactly value:mgen.media.max_bytes are both accepted', BIG, async (t) => {
  const sizes = writeSizeLimitFiles(tmpDir('msti-size-'))
  const daemon = await bootMediaDaemon({ backends: { test: new DiskOutputBackend(new TestBackend(), sizes.atLimit, 'video/mp4') } })
  t.after(() => daemon.stop())
  const events = daemon.subscribe()
  const expected = await hashFile(sizes.atLimit)
  const origin = { kind: 'api', request: 'msti-at-limit' }
  const registered = await registerStreamed(daemon.origin, sizes.atLimit, 'video/mp4', { origin })
  assert.equal(registered.status, 201, `the registration of exactly the limit answered ${registered.status}`)
  const submitted = await daemon.client.submit({ mode: 'text_to_video', prompt: 'waves', length_s: 4, origin })
  await events.waitForEnd(submitted.body.id, 500_000)
  const job = (await daemon.client.status(submitted.body.id)).body
  assert.equal(job.state, 'done', 'the job streaming exactly the limit ends done')
  for (const id of [String(registered.body.id), job.media_ids[0]]) {
    const read = await readStreamed(daemon.origin, id)
    assert.deepEqual({ status: read.status, bytes: read.bytes, sha256: read.sha256 }, { status: 200, bytes: MGEN_VALUES.mediaMaxBytes, sha256: expected }, `${id} reads byte-identical`)
  }
})

test('MGEN-C-057.6 characterisation no media.added or media.deleted notice contains prompt text, parameters or file bytes', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MGEN-C-057.6')
  const canary = 'MSTI-CANARY-4e1d'
  const job = await w.jobEnd(await w.submit({ outputs: twoImageOutputs() }, { prompt: canary, seed: 424242 }))
  const registered = stored(await w.register(FIXTURE_FILES.image4096(), { prompt: canary }), 'the registration')
  for (const id of [registered.id, job.media_ids[0]]) await w.daemon.client.deleteMedia(id)
  await w.events.waitFor((e) => e.event === 'media.deleted' && e.data.id === job.media_ids[0], 'the last media.deleted')
  const notices = [...w.events.named('media.added'), ...w.events.named('media.deleted')]
  assert.equal(notices.length, 5, 'three added and two deleted notices')
  const forbidden = [canary, '424242', ...[FIXTURE_FILES.outputWithMetadata(), FIXTURE_FILES.image4096()].map((f) => Buffer.from(f.bytes).toString('base64').slice(0, 40))]
  for (const notice of notices) {
    assert.deepEqual(Object.keys(notice.data).sort(), ['id', 'origin'], `${notice.event} holds only the item ID and its origin`)
    assert.deepEqual(forbidden.filter((value) => JSON.stringify(notice.data).includes(value)), [], `${notice.event} carries no prompt, parameter or bytes`)
  }
})

test('MGEN-C-058.1 characterisation with images of 1, 2 and 3 MB and a 10 MB video stored, the summary reads 4 items and 16 MB, 3 images and 6 MB, 1 video and 10 MB', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MGEN-C-058.1')
  for (const file of [paddedPng(1_000_000, '1.png'), paddedPng(2_000_000, '2.png'), paddedPng(3_000_000, '3.png'), paddedMp4(10_000_000)]) stored(await w.register(file), file.filename)
  const summary = (await w.daemon.client.summary()).body
  assert.deepEqual(
    { total: summary.total, image: summary.image, video: summary.video },
    { total: { count: 4, bytes: 16_000_000 }, image: { count: 3, bytes: 6_000_000 }, video: { count: 1, bytes: 10_000_000 } },
  )
})

test('MGEN-C-058.2 characterisation right after an item is deleted, before the orphan sweep removes its file, the summary no longer counts it', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MGEN-C-058.2')
  const kept = stored(await w.register(FIXTURE_FILES.outputSecond()), 'the kept item')
  const deleted = stored(await w.register(FIXTURE_FILES.image4096()), 'the deleted item')
  await w.daemon.client.deleteMedia(deleted.id)
  const summary = (await w.daemon.client.summary()).body
  assert.deepEqual(summary.total, { count: 1, bytes: kept.bytes }, 'only the kept item is counted')
  assert.ok(storedFileIds(w.daemon.dataDir).includes(deleted.id), 'the deleted item’s file is still on disk')
})

test('MGEN-C-060.4 characterisation after a hard stop while a job renders and while it writes its output, the next start keeps no media item and no partial output file of it', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MGEN-C-060.4')
  const rendering = await w.submit({ holdBeforeStep: 2 })
  await w.backend.waitForAccepted(1)
  await w.events.waitFor((e) => e.event === 'mgen.job' && e.data.id === rendering && e.data.step === 1, 'the render reached step 1')
  const renderingImage = crashImageOf(w.daemon.dataDir)
  w.backend.release(rendering)
  await w.jobEnd(rendering)
  const saving = await w.submit({ holdBeforeStep: 0 })
  await w.backend.waitForAccepted(2)
  const half = new HeldOutput('ComfyUI_00001_.png', 'image/png', FIXTURE_FILES.outputWithMetadata().bytes.subarray(0, 64))
  w.backend.emitLate({ jobId: saving, type: 'stage', stage: 'saving' })
  w.backend.emitLate({ jobId: saving, type: 'outputs', outputs: [half] })
  await half.pulled()
  // The bytes are pulled before the write of them has opened the file.
  for (let waited = 0; tempNames(w.daemon.dataDir).length === 0 && waited < 5_000; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(tempNames(w.daemon.dataDir).length, 1, 'precondition: a partial output file is in the temporary folder')
  const savingImage = crashImageOf(w.daemon.dataDir)
  half.finish(new Uint8Array())
  for (const [image, jobId] of [[renderingImage, rendering], [savingImage, saving]] as const) {
    const again = await startFromImage(t, image)
    const status = (await again.client.status(jobId)).body
    assert.deepEqual({ state: status.state, media: status.media_ids }, { state: 'interrupted', media: [] }, `${jobId} reads interrupted with no item`)
    const listed = (await again.client.list()).body.items
    assert.deepEqual(listed.filter((item) => item.job_id === jobId), [], `no item of ${jobId} is listed`)
    assert.deepEqual(storedFileIds(image), listed.map((item) => item.id).sort(), 'no file in place beyond the listed items')
    assert.deepEqual(tempNames(image), [], 'no partial output file')
    await again.stop()
  }
})

test('MGEN-C-071.1 characterisation a Turbo Link token reading a media item made by the host’s own chat gets not found', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MGEN-C-071.1', { configure: enableTurboLink })
  const { token } = await mintLinkToken(w.daemon.origin, 'L1', ['media:generate'])
  const link = ContractClient.linkFacade(w.daemon.origin, token)
  const hostItem: MediaRecord = stored(await w.register(FIXTURE_FILES.image4096()), 'the host item')
  assert.equal((await link.mediaRead(hostItem.id)).status, 404, 'the read is not found')
  assert.equal((await link.mediaFile(hostItem.id)).status, 404, 'the file is not found')
  assert.equal((await link.list()).body.items.some((item) => item.id === hostItem.id), false, 'the link listing omits it')
})
