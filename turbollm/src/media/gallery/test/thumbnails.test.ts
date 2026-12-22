// Thumbnails on the media host (plan section 5: `GET /api/v1/media/:id/thumbnail`; MGGL-C-102):
// inspect:mggl-thumbnail-image, flow:mggl-thumbnail-video-frame, flow:mggl-thumbnail-unavailable and
// inspect:mggl-thumbnail-cache (checks.md), read through the thumbnail probe and the storage probe. Images decode in
// the daemon's own worker pool and videos through the host's ffmpeg (SF-1 accepted); the video check runs only where
// ffmpeg is found, and thumbnails-no-ffmpeg.test.ts checks a host without one.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { AttachmentJanitor, type AttachmentJanitorDeps } from '../../../chat/attachment-janitor'
import { tmpDir } from '../../../test-support/tmp'
import type { MediaDaemon } from '../../test/test-support/media-daemon'
import { mediaDir, sha256 } from '../../test/test-support/store-fixture'
import { galleryFixtureBytes, GALLERY_VALUES } from './test-support/gallery-vectors'
import { bootGalleryWorld } from './test-support/gallery-world'
import { probePicture } from './test-support/thumbnail-probe'
import { centreColour, hasFfmpeg, redFirstVideo } from './test-support/video-tools'

const LARGE_IMAGE = { bytes: galleryFixtureBytes('image-2048x1024.png'), filename: 'image-2048x1024.png', declaredType: 'image/png' }
const UNDECODABLE = { bytes: galleryFixtureBytes('image-undecodable.png'), filename: 'image-undecodable.png', declaredType: 'image/png' }

/** The thumbnail cache of plan section 4: `<data>/gallery/thumbnails/<mediaId>.<ext>` and `<mediaId>.failed`. */
function thumbnailFiles(daemon: MediaDaemon): string[] {
  const dir = join(daemon.dataDir, 'gallery', 'thumbnails')
  return existsSync(dir) ? readdirSync(dir).sort() : []
}

/** The text of every PNG text chunk of `png` (the fixture's prompt and workflow metadata). */
function pngTexts(png: Buffer): string[] {
  const texts: string[] = []
  for (let at = 8; at + 8 <= png.length; ) {
    const length = png.readUInt32BE(at)
    if (png.subarray(at + 4, at + 8).toString('latin1') === 'tEXt') texts.push(png.subarray(at + 8, at + 8 + length).toString('latin1'))
    at += 12 + length
  }
  return texts
}

test('MGGL-C-004.1 the thumbnail of a 2048 by 1024 image is 512 by 256, longest side at most value:mggl.thumb.max_side, aspect 2 to 1', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-004.1')
  const item = await w.itemInChat(await w.chat('Fox studies'), LARGE_IMAGE)

  const thumb = await w.gallery.thumbnail(item.record.id)
  assert.equal(thumb.status, 200, `the thumbnail answered ${thumb.status} ${thumb.bytes.toString('utf8', 0, 200)}`)
  assert.match(thumb.headers.get('content-type') ?? '', /^image\//)
  const picture = probePicture(thumb.bytes)
  assert.deepEqual({ width: picture.width, height: picture.height }, { width: GALLERY_VALUES.thumbMaxSide, height: GALLERY_VALUES.thumbMaxSide / 2 })
  assert.notEqual(sha256(thumb.bytes), sha256(LARGE_IMAGE.bytes), 'the thumbnail is not the original')
})

test('MGGL-C-004.5 a thumbnail carries no embedded prompt or workflow metadata', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-004.5')
  const item = await w.itemInChat(await w.chat('Fox studies'), LARGE_IMAGE)
  const texts = pngTexts(LARGE_IMAGE.bytes)
  assert.ok(texts.length >= 2, 'the fixture holds its prompt and workflow chunks (control)')

  const thumb = await w.gallery.thumbnail(item.record.id)
  assert.equal(thumb.status, 200, `the thumbnail answered ${thumb.status}`)
  assert.deepEqual(probePicture(thumb.bytes).metadata, [], 'no text chunk, metadata segment or box')
  const body = thumb.bytes.toString('latin1')
  for (const text of texts) assert.ok(!body.includes(text.slice(text.indexOf('\0') + 1, text.indexOf('\0') + 41)), 'none of the fixture’s metadata text')
})

test("MGGL-C-004.3 after its thumbnail is made the item's stored file is byte-identical, with its modification time unchanged", async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-004.3')
  const item = await w.itemInChat(await w.chat('Fox studies'), LARGE_IMAGE)
  const stored = join(mediaDir(w.daemon), item.record.id)
  const before = { sha256: sha256(readFileSync(stored)), mtime: statSync(stored).mtimeMs }
  assert.equal(before.sha256, sha256(LARGE_IMAGE.bytes), 'the stored file holds the registered bytes (control)')

  const thumb = await w.gallery.thumbnail(item.record.id)
  assert.equal(thumb.status, 200, `the thumbnail answered ${thumb.status}`)
  assert.deepEqual({ sha256: sha256(readFileSync(stored)), mtime: statSync(stored).mtimeMs }, before)
  const read = await w.daemon.client.mediaFile(item.record.id)
  assert.equal(sha256(read.bytes), before.sha256, 'Media read still answers the original bytes')
})

test('MGGL-C-004.4 an item whose file cannot be decoded answers unavailable on every request, the failure is recorded once, and the item still reads', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-004.4')
  const item = await w.itemInChat(await w.chat('Fox studies'), UNDECODABLE)

  const first = await w.gallery.thumbnail(item.record.id)
  const second = await w.gallery.thumbnail(item.record.id)
  for (const [n, answer] of [first, second].entries()) {
    assert.equal(answer.status, 404, `request ${n + 1} answers unavailable (404), not ${answer.status}`)
    assert.doesNotMatch(answer.headers.get('content-type') ?? '', /^image\//, 'no image bytes are served')
  }
  assert.deepEqual(thumbnailFiles(w.daemon), [`${item.record.id}.failed`], 'the decode failure is recorded under the media ID')
  const read = await w.gallery.item(item.record.id)
  assert.equal(read.status, 200, 'the item still opens in the viewer')
})

test('MGGL-C-004.4 a file that failed to decode is decoded once only, however often its thumbnail is asked for (MGGL-C-102)', async (t) => {
  const calls: { file: string; kind: string }[] = []
  const thumbnailMaker = {
    async makeThumbnail(file: string, kind: string) {
      calls.push({ file, kind })
      return 'unavailable'
    },
  }
  const w = await bootGalleryWorld(t, 'MGGL-C-004.4', { gallery: { thumbnailMaker } })
  const item = await w.itemInChat(await w.chat('Fox studies'), UNDECODABLE)

  for (let n = 0; n < 3; n++) assert.equal((await w.gallery.thumbnail(item.record.id)).status, 404, `request ${n + 1} answers unavailable`)
  assert.equal(calls.length, 1, `the maker ran once, not ${calls.length} times`)
  assert.equal(calls[0]?.kind, 'image')
})

test('MGGL-C-004.2 a video’s thumbnail is its first frame, 512 by 288 for a 1280 by 720 video', { skip: hasFfmpeg() ? false : 'this host has no ffmpeg; thumbnails-no-ffmpeg.test.ts covers that case' }, async (t) => {
  const dir = tmpDir('mggl-video-')
  const video = readFileSync(redFirstVideo(dir))
  const w = await bootGalleryWorld(t, 'MGGL-C-004.2')
  const item = await w.itemInChat(await w.chat('Fox studies'), { bytes: video, filename: 'video-red-first.mp4', declaredType: 'video/mp4' })

  const thumb = await w.gallery.thumbnail(item.record.id)
  assert.equal(thumb.status, 200, `the video thumbnail answered ${thumb.status} ${thumb.bytes.toString('utf8', 0, 200)}`)
  const picture = probePicture(thumb.bytes)
  assert.deepEqual({ width: picture.width, height: picture.height }, { width: 512, height: 288 })
  const [red, green, blue] = centreColour(thumb.bytes)
  assert.ok(red > 200 && green < 60 && blue < 60, `the centre is red (the first frame), not a later blue frame: rgb(${red}, ${green}, ${blue})`)
})

test('MGGL-C-004.1 inspect:mggl-thumbnail-cache the thumbnail is kept under the media ID in private storage, answers deleted after a delete, and goes with the file in the orphan sweep', async (t) => {
  const w = await bootGalleryWorld(t, 'inspect:mggl-thumbnail-cache')
  const item = await w.itemInChat(await w.chat('Fox studies'), LARGE_IMAGE)
  assert.equal((await w.gallery.thumbnail(item.record.id)).status, 200, 'the thumbnail is served first')
  const before = thumbnailFiles(w.daemon)
  assert.equal(before.length, 1, `one cached thumbnail, found ${before.join(', ')}`)
  assert.ok(before[0]?.startsWith(`${item.record.id}.`), `named by the media ID: ${before[0]}`)

  await w.daemon.client.deleteMedia(item.record.id)
  const afterDelete = await w.gallery.thumbnail(item.record.id)
  assert.equal(afterDelete.status, 404, `a deleted item's thumbnail answers deleted, not ${afterDelete.status}`)
  assert.doesNotMatch(afterDelete.headers.get('content-type') ?? '', /^image\//, 'with no image bytes')

  await runSweepWithThumbnails(w.daemon)
  assert.equal(existsSync(join(mediaDir(w.daemon), item.record.id)), false, 'the media file is swept (control)')
  assert.deepEqual(thumbnailFiles(w.daemon), [], 'the thumbnail is swept with it')
})

/** The existing orphan sweep with the media step and the gallery's thumbnail step beside it (plan section 3,
 *  attachment-janitor.ts), at grace period 0. The thumbnail step is the gallery module's thumbnail cache, which the
 *  daemon holds at `deps.media.gallery.thumbnails` (the planned seam this check needs). */
async function runSweepWithThumbnails(daemon: MediaDaemon): Promise<void> {
  const media = (daemon.deps as unknown as { media?: { store?: unknown; gallery?: { thumbnails?: unknown } } }).media
  const thumbnails = media?.gallery?.thumbnails as { sweepOrphans?: unknown } | undefined
  assert.equal(typeof thumbnails?.sweepOrphans, 'function', 'the gallery has no thumbnail sweep step (deps.media.gallery.thumbnails.sweepOrphans, plan section 3)')
  const deps = { db: daemon.deps.db, log: () => undefined, graceMs: 0, media: media?.store, thumbnails }
  await new AttachmentJanitor(deps as unknown as AttachmentJanitorDeps).run()
}
