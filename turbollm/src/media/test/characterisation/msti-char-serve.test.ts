// Characterisation suite of media-store-integrity (MSTI-C-001.1, MSTI-C-107): today's answers of the three serve
// routes (the parent's media file read, the gallery's transfer address, the API's video content), pinned against the
// `msti_serve_answer` vectors before the routes share one serve step (MSTI-C-104). The API content's two `Assumption:`
// details (stored type, nosniff; MSTI-C-004.9, .10) change and are not pinned here.
//
// base: 4b04a399 (see msti-char-suite.ts for pinned)
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 src/media/test/characterisation/msti-char-serve.test.ts
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { assertRefused, bootApiWorld, HELD } from '../../api/test/test-support/jobs-api'
import { GalleryClient } from '../../gallery/test/test-support/gallery-client'
import { ContractClient } from '../test-support/contract-client'
import type { MediaFile } from '../test-support/store-fixture'
import { FIXTURE_FILES } from '../integrity/test-support/msti-fixtures'
import { apiVideoScript, completedVideo, createdVideo, webmVideoScript } from '../integrity/test-support/msti-api'
import { apiContent, assertServed, galleryTransfer, parentFile, serveCase } from '../integrity/test-support/serve-answers'

const LONG = { timeout: 120_000 }
const DOWNLOAD_NAME = fileURLToPath(new URL('../../../../../tools/reference/mggl_download_name.py', import.meta.url))

async function registered(origin: string, file: MediaFile): Promise<string> {
  const answer = await new ContractClient(origin).register(file, { origin: { kind: 'api', request: `serve-${file.filename}` } })
  assert.equal(answer.status, 201, `registering ${file.filename} answered ${answer.status}`)
  return answer.body.id
}

test('MSTI-C-004.1 characterisation contract:msti-parent-file-read the parent file read with no Range answers 200 with the stored bytes, type, size and nosniff (sa-001)', LONG, async (t) => {
  const world = await bootApiWorld(t)
  const image = FIXTURE_FILES.image4096()
  const i = await registered(world.daemon.origin, image)
  assertServed(await parentFile(world.daemon.origin, i, null), serveCase('sa-001'), image.bytes, i)
})

// DLSF-C-108 (downloads-safety, owner decision DLSF-SF-1) supersedes MSTI-C-004.2: the parent file read honours one byte
// range with the validator "<media id>", so the `msti_serve_answer` cases sa-002 and sa-003 (a ranged read answered
// with the whole file) no longer hold. Their other points stay: the stored type, nosniff, and the whole file when no
// Range is sent. Only the status and content-range of a 416 are judged here (DLSF-SF-21 leaves its other headers open).
test('MSTI-C-004.2 superseded by DLSF-C-108 contract:msti-parent-file-read the parent file read of a video asked for bytes 100-199 answers 206 with those bytes, type, nosniff, content-range and ETag, past the end 416, and with no Range the whole file', LONG, async (t) => {
  const world = await bootApiWorld(t)
  const video = FIXTURE_FILES.apiVideo()
  const v = await registered(world.daemon.origin, video)
  const size = video.bytes.length

  const ranged = await parentFile(world.daemon.origin, v, serveCase('sa-002').input.range)
  assert.equal(ranged.status, 206, 'a single range answers 206')
  assert.equal(ranged.headers.get('content-type'), 'video/mp4', 'the stored type')
  assert.equal(ranged.headers.get('x-content-type-options'), 'nosniff', 'nosniff')
  assert.equal(ranged.headers.get('content-range'), `bytes 100-199/${size}`, 'content-range of the span')
  assert.equal(ranged.headers.get('content-length'), '100', 'content-length of the span')
  assert.equal(ranged.headers.get('accept-ranges'), 'bytes', 'accept-ranges')
  assert.equal(ranged.headers.get('etag'), `"${v}"`, 'the media ID validator')
  assert.ok(ranged.bytes.equals(Buffer.from(video.bytes).subarray(100, 200)), `exactly bytes 100 to 199 (got ${ranged.bytes.length} bytes)`)

  const pastEnd = await parentFile(world.daemon.origin, v, serveCase('sa-003').input.range)
  assert.equal(pastEnd.status, 416, 'a range starting past the end answers 416')
  assert.equal(pastEnd.headers.get('content-range'), `bytes */${size}`, 'content-range bytes */<size>')

  const whole = await parentFile(world.daemon.origin, v, null)
  assert.equal(whole.status, 200, 'no Range answers 200')
  assert.equal(whole.headers.get('content-type'), 'video/mp4', 'the stored type')
  assert.equal(whole.headers.get('x-content-type-options'), 'nosniff', 'nosniff')
  assert.equal(whole.headers.get('content-length'), String(size), 'the whole size')
  assert.equal(whole.headers.get('content-range'), null, 'no content-range')
  assert.ok(whole.bytes.equals(Buffer.from(video.bytes)), 'the whole stored file')
})

test('MSTI-C-004.3 MSTI-C-004.4 MSTI-C-004.5 MSTI-C-004.6 characterisation contract:msti-gallery-ranges a view address answers a single range, 416 past the end, the validator, accept-ranges and no-store, and the whole file for another If-Range', LONG, async (t) => {
  const world = await bootApiWorld(t)
  const video = FIXTURE_FILES.apiVideo()
  const v = await registered(world.daemon.origin, video)
  for (const id of ['sa-004', 'sa-005', 'sa-006', 'sa-007', 'sa-008', 'sa-009', 'sa-010', 'sa-013', 'sa-014']) {
    const entry = serveCase(id)
    const ifRange = entry.input.if_range?.replaceAll(entry.input.media_id, v) ?? null
    await t.test(`${id} ${entry.note}`, async () => assertServed(await galleryTransfer(world.daemon.origin, v, 'view', entry.input.range, ifRange), entry, video.bytes, v))
  }
})

test('MSTI-C-004.7 characterisation contract:msti-gallery-disposition a download address answers an attachment named by value:mggl.download.name in the page’s time zone, a view address an inline disposition (sa-011, sa-008)', LONG, async (t) => {
  const world = await bootApiWorld(t)
  const video = await completedVideo(world, world.loopback)
  const record = (await world.daemon.client.mediaRead(video.mediaId)).body
  const gallery = GalleryClient.owner(world.daemon.origin)
  const download = await gallery.address(video.mediaId, { purpose: 'download', tz: 'Europe/Berlin' })
  const downloaded = await gallery.transfer(download.body.url)
  const view = await gallery.address(video.mediaId, { purpose: 'view', tz: 'Europe/Berlin' })
  const viewed = await gallery.transfer(view.body.url)
  const expected = downloadName({ mode: String(record.mode), created: record.created_at, mediaId: video.mediaId, contentType: record.media_type, tz: 'Europe/Berlin' })
  assert.match(downloaded.headers.get('content-disposition') ?? '', /^attachment\b/, 'the download is an attachment')
  assert.ok((downloaded.headers.get('content-disposition') ?? '').includes(expected), `named ${expected}: ${downloaded.headers.get('content-disposition')}`)
  assert.match(viewed.headers.get('content-disposition') ?? '', /^inline\b/, 'the view is inline')
  const stored = FIXTURE_FILES.apiVideo().bytes
  assert.ok(downloaded.bytes.equals(Buffer.from(stored)) && viewed.bytes.equals(Buffer.from(stored)), 'both bodies equal the stored file')
})

test('MSTI-C-004.8 characterisation contract:msti-download-spend a download address still serves after a response that ended before the last byte, and answers 404 once a response delivered the last byte (sa-012)', LONG, async (t) => {
  const world = await bootApiWorld(t)
  const video = FIXTURE_FILES.apiVideo()
  const v = await registered(world.daemon.origin, video)
  const gallery = GalleryClient.owner(world.daemon.origin)
  const download = await gallery.address(v, { purpose: 'download', tz: 'UTC' })
  // A response that ends before the last byte: the first 8000 bytes, asked as a range so the end is exact whatever the
  // socket buffers (a client closing early cannot be timed against a 16 KiB file).
  const partial = await gallery.transfer(download.body.url, { range: 'bytes=0-7999' })
  assert.equal(partial.status, 206, 'the first response ends at byte 7999, before the last byte')
  const resumed = await gallery.transfer(download.body.url, { range: 'bytes=8000-' })
  assertServed(resumed, serveCase('sa-012'), video.bytes, v)
  const afterLastByte = await gallery.transfer(download.body.url)
  assert.equal(afterLastByte.status, 404, 'once the last byte was delivered the address answers 404')
})

test('MSTI-C-004.12 characterisation contract:msti-deleted-serve a gallery address of an item deleted after it was issued answers 404, the parent file read not_found, and a deleted API video’s content not_found (sa-018, sa-019, sa-020)', LONG, async (t) => {
  const world = await bootApiWorld(t)
  const video = await completedVideo(world, world.loopback)
  const gallery = GalleryClient.owner(world.daemon.origin)
  const view = await gallery.address(video.mediaId, { purpose: 'view', tz: 'UTC' })
  await world.daemon.client.deleteMedia(video.mediaId)
  const stored = FIXTURE_FILES.apiVideo().bytes
  assertServed(await gallery.transfer(view.body.url), serveCase('sa-018'), stored, video.mediaId)
  assertServed(await parentFile(world.daemon.origin, video.mediaId, null), serveCase('sa-019'), stored, video.mediaId)
  const other = await completedVideo(world, world.loopback)
  await world.loopback.delete(`/v1/videos/${other.videoId}`)
  assertServed(await apiContent(world.loopback, other.videoId, null), serveCase('sa-020'), stored, other.mediaId)
})

test('MSTI-C-004.11 MSTI-C-004.14 characterisation contract:msti-unsatisfiable-form a 416 of the gallery view, gallery download and API content is an empty body with only content-range bytes */<size>, and a download answered 416 still serves (sa-005, sa-006, sa-021, sa-017, sa-022)', LONG, async (t) => {
  const world = await bootApiWorld(t)
  const mp4 = FIXTURE_FILES.apiVideo()
  const v = await registered(world.daemon.origin, mp4)
  const p = await completedVideo(world, world.loopback, apiVideoScript())
  const webm = await completedVideo(world, world.loopback, webmVideoScript())
  for (const id of ['sa-005', 'sa-006', 'sa-021']) {
    const entry = serveCase(id)
    const purpose = entry.input.route === 'gallery_download' ? 'download' : 'view'
    await t.test(`${id} ${entry.note}`, async () => assertServed(await galleryTransfer(world.daemon.origin, v, purpose, entry.input.range, null), entry, mp4.bytes, v))
  }
  await t.test('sa-017 API content past the end', async () => assertServed(await apiContent(world.loopback, p.videoId, serveCase('sa-017').input.range), serveCase('sa-017'), mp4.bytes, p.mediaId))
  await t.test('sa-022 API content of a 4096-byte WebM past the end', async () => {
    assertServed(await apiContent(world.loopback, webm.videoId, serveCase('sa-022').input.range), serveCase('sa-022'), FIXTURE_FILES.videoSmall().bytes, webm.mediaId)
  })
  await t.test('a download address answered 416 still serves a later whole-file request', async () => {
    const gallery = GalleryClient.owner(world.daemon.origin)
    const download = await gallery.address(v, { purpose: 'download', tz: 'UTC' })
    assert.equal((await gallery.transfer(download.body.url, { range: 'bytes=16707-' })).status, 416)
    const whole = await gallery.transfer(download.body.url)
    assert.equal(whole.status, 200)
    assert.ok(whole.bytes.equals(Buffer.from(mp4.bytes)), 'the whole file')
  })
})

test('MGAP-C-042.1 MGAP-C-042.2 MGAP-C-042.3 characterisation a completed video’s content is the stored item byte for byte with a video type, a range answers 206 with exactly those bytes, and a video in progress answers 409 video_not_ready', LONG, async (t) => {
  const world = await bootApiWorld(t)
  const ungranted = world.ungranted().client
  const done = await completedVideo(world, ungranted)
  const whole = await apiContent(ungranted, done.videoId, null)
  const stored = (await world.daemon.client.mediaFile(done.mediaId)).bytes
  assert.equal(whole.status, 200)
  assert.match(whole.headers.get('content-type') ?? '', /^video\//, 'MGAP-C-042.1 a video content type')
  assert.ok(whole.bytes.equals(stored), 'MGAP-C-042.1 byte-identical to the stored item, metadata included')
  const ranged = await apiContent(ungranted, done.videoId, 'bytes=1000-1999')
  assert.equal(ranged.status, 206, 'MGAP-C-042.2 206')
  assert.ok(ranged.bytes.equals(stored.subarray(1000, 2000)), 'MGAP-C-042.2 exactly bytes 1000 to 1999')
  const rendering = await createdVideo(world, ungranted, HELD)
  assertRefused(await ungranted.get(`/v1/videos/${rendering}/content`), { status: 409, code: 'video_not_ready' }, 'MGAP-C-042.3 the content of a video in progress')
  world.backend.release(rendering)
})

/** `value:mggl.download.name` for a record, from the approved reference (tools/reference/mggl_download_name.py). */
function downloadName(record: { mode: string; created: number; mediaId: string; contentType: string; tz: string }): string {
  const offset = utcOffsetMinutes(record.tz, record.created)
  const input = { mode: record.mode, created_utc: new Date(record.created).toISOString().replace(/\.\d{3}Z$/, 'Z'), utc_offset_minutes: offset, media_id: record.mediaId, content_type: record.contentType, prompt: '', backend_name: '' }
  const script = ['import json, sys, importlib.util', `spec = importlib.util.spec_from_file_location('dn', ${JSON.stringify(DOWNLOAD_NAME)})`, 'm = importlib.util.module_from_spec(spec)', 'spec.loader.exec_module(m)', 'print(json.dumps(m.evaluate(json.loads(sys.argv[1]))))'].join('\n')
  const run = spawnSync('python3', ['-B', '-c', script, JSON.stringify(input)], { encoding: 'utf8', timeout: 30_000 })
  assert.equal(run.status, 0, `mggl_download_name.py failed: ${run.stderr}`)
  return (JSON.parse(run.stdout) as { name: string }).name
}

function utcOffsetMinutes(timeZone: string, at: number): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(at).map((p) => [p.type, p.value]))
  const local = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second))
  return Math.round((local - Math.floor(at / 1000) * 1000) / 60_000)
}
