// Thumbnails on a host with no ffmpeg (SF-1 accepted: videos are decoded by the host's ffmpeg, images by the daemon's
// own decoder): flow:mggl-thumbnail-unavailable for a video, and inspect:mggl-thumbnail-image still holding. PATH is
// emptied for the whole check, from boot to the last request, so the daemon cannot find ffmpeg however it looks.
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { galleryFixtureBytes } from './test-support/gallery-vectors'
import { bootGalleryWorld, smallVideo } from './test-support/gallery-world'
import { probePicture } from './test-support/thumbnail-probe'
import { withoutFfmpeg } from './test-support/video-tools'

const LARGE_IMAGE = { bytes: galleryFixtureBytes('image-2048x1024.png'), filename: 'image-2048x1024.png', declaredType: 'image/png' }

test('MGGL-C-004.4 MGGL-C-004.2 with no ffmpeg on the host a video’s thumbnail is unavailable, every time, and an image’s thumbnail is still made', async (t) => {
  await withoutFfmpeg(async () => {
    const w = await bootGalleryWorld(t, 'MGGL-C-004.4')
    const chat = await w.chat('Fox studies')
    const video = await w.itemInChat(chat, smallVideo(8192))
    const image = await w.itemInChat(chat, LARGE_IMAGE)

    const imageThumb = await w.gallery.thumbnail(image.record.id)
    assert.equal(imageThumb.status, 200, `the image thumbnail answered ${imageThumb.status}: images need no ffmpeg`)
    assert.equal(probePicture(imageThumb.bytes).width, 512)
    for (let n = 0; n < 2; n++) {
      const answer = await w.gallery.thumbnail(video.record.id)
      assert.equal(answer.status, 404, `video request ${n + 1} answers unavailable (404), not ${answer.status}`)
      assert.doesNotMatch(answer.headers.get('content-type') ?? '', /^image\//)
    }
    const dir = join(w.daemon.dataDir, 'gallery', 'thumbnails')
    assert.ok(existsSync(dir) && readdirSync(dir).includes(`${video.record.id}.failed`), 'the video’s failure is recorded under its media ID')
    assert.equal((await w.gallery.item(video.record.id)).status, 200, 'the video still opens in the viewer')
  })
})
