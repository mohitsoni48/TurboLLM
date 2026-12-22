// Downloads and view addresses (plan section 5: `POST /api/v1/media/:id/address` and the auth-exempt
// `GET /api/v1/media-transfer/:token`; MGGL-C-104, SF-4 and SF-5 accepted): flow:mggl-download-exact,
// flow:mggl-download-deleted, flow:mggl-web-addresses and flow:mggl-viewer-video (the daemon half: a reusable,
// range-capable view address). A download address lives value:mggl.download_address_s (60 s), is used once and is
// bound to the credential that asked for it; a view address lives 10 minutes and may be reused. The address clock is
// the gallery boot seam's manual clock.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { revokeRemoteKeys } from '../../../auth'
import { ManualClock } from '../../test/test-support/media-daemon'
import { IngressCaller } from '../../test/test-support/store-access'
import { sha256 } from '../../test/test-support/store-fixture'
import { specStrings } from '../../test/test-support/vectors'
import { GalleryClient } from './test-support/gallery-client'
import { galleryFixtureBytes, GALLERY_VALUES } from './test-support/gallery-vectors'
import { at, bootGalleryWorld, smallVideo } from './test-support/gallery-world'
import { probePicture } from './test-support/thumbnail-probe'

const PROMPT_IMAGE = { bytes: galleryFixtureBytes('image-2048x1024.png'), filename: 'image-2048x1024.png', declaredType: 'image/png' }
const CREATED = at('2026-12-21T09:05:07Z')

async function downloadWorld(t: Parameters<typeof bootGalleryWorld>[0], criterion: string, clock?: ManualClock) {
  const w = await bootGalleryWorld(t, criterion, clock ? { gallery: { clock } } : {})
  const item = await w.itemInChat(await w.chat('Fox studies'), PROMPT_IMAGE, { mode: 'text_to_image', prompt: 'a red fox in snow', createdAt: CREATED })
  return { w, item }
}

test('MGGL-C-020.1 a downloaded file’s bytes equal the stored file’s bytes', async (t) => {
  const { w, item } = await downloadWorld(t, 'MGGL-C-020.1')
  const address = await w.gallery.address(item.record.id, { purpose: 'download', tz: 'UTC' })
  assert.equal(address.status, 200, `the download address answered ${address.status} ${JSON.stringify(address.body).slice(0, 200)}`)
  const file = await w.gallery.transfer(address.body.url)
  assert.equal(file.status, 200, `the transfer answered ${file.status}`)
  assert.equal(sha256(file.bytes), sha256(PROMPT_IMAGE.bytes))
  assert.equal(file.headers.get('content-type'), 'image/png', 'served with the item’s content type')
})

test('MGGL-C-020.2 a downloaded image still holds the prompt and workflow metadata it was made with', async (t) => {
  const { w, item } = await downloadWorld(t, 'MGGL-C-020.2')
  const address = await w.gallery.address(item.record.id, { purpose: 'download', tz: 'UTC' })
  assert.equal(address.status, 200, `the download address answered ${address.status}`)
  const file = await w.gallery.transfer(address.body.url)
  const metadata = probePicture(file.bytes).metadata
  assert.ok(metadata.length >= 2, `the prompt and workflow chunks are kept, found ${metadata.join(', ')}`)
})

test('MGGL-C-020.3 the downloaded file is named by value:mggl.download.name in the time zone the page sends', async (t) => {
  const { w, item } = await downloadWorld(t, 'MGGL-C-020.3')
  const id8 = item.record.id.slice(0, 8)
  for (const [tz, stamp] of [
    ['UTC', '20261221-090507'],
    ['America/New_York', '20261221-040507'],
    ['Pacific/Kiritimati', '20261221-230507'],
  ]) {
    const address = await w.gallery.address(item.record.id, { purpose: 'download', tz })
    assert.equal(address.status, 200, `the download address for ${tz} answered ${address.status}`)
    const file = await w.gallery.transfer(address.body.url)
    const disposition = file.headers.get('content-disposition') ?? ''
    assert.match(disposition, /^attachment/, 'served as an attachment')
    assert.ok(disposition.includes(`turbollm-text_to_image-${stamp}-${id8}.png`), `${tz}: ${disposition}`)
    assert.ok(!disposition.includes('fox'), 'no prompt text reaches the name')
  }
})

test('MGGL-C-020.4 downloading an item deleted after the viewer opened answers deleted and serves no bytes', async (t) => {
  const { w, item } = await downloadWorld(t, 'MGGL-C-020.4')
  const early = await w.gallery.address(item.record.id, { purpose: 'download', tz: 'UTC' })
  assert.equal(early.status, 200, `the download address answered ${early.status}`)
  await w.daemon.client.deleteMedia(item.record.id)

  const late = await w.gallery.address(item.record.id, { purpose: 'download', tz: 'UTC' })
  assert.equal(late.status, 404, `an address for a deleted item answers 404, not ${late.status}`)
  assert.equal(late.failure?.reason, specStrings()['mgen.media.deleted'], 'with string:mgen.media.deleted')
  assert.equal(late.body.url, undefined, 'and no address')
  const used = await w.gallery.transfer(early.body.url)
  assert.deepEqual({ status: used.status, bytes: used.bytes.length > 0 && used.bytes.includes(PROMPT_IMAGE.bytes.subarray(0, 64)) }, { status: 404, bytes: false })
})

test('MGGL-W-002.1 a remote browser gets a download address with its credential and saves the stored bytes through it without one', async (t) => {
  const { w, item } = await downloadWorld(t, 'MGGL-W-002.1')
  const remote = IngressCaller.open(w.daemon, ['models:use', 'media:generate'])
  t.after(() => remote.close())
  const browser = GalleryClient.ingress(remote)
  const address = await browser.address(item.record.id, { purpose: 'download', tz: 'Europe/Berlin' })
  assert.equal(address.status, 200, `the remote download address answered ${address.status} ${JSON.stringify(address.body).slice(0, 200)}`)
  const file = await browser.transfer(address.body.url)
  assert.equal(file.status, 200, `the transfer on the remote socket answered ${file.status}`)
  assert.equal(sha256(file.bytes), sha256(PROMPT_IMAGE.bytes))
})

test('MGGL-W-002.3 a download address used once answers not found with no bytes', async (t) => {
  const { w, item } = await downloadWorld(t, 'MGGL-W-002.3')
  const address = await w.gallery.address(item.record.id, { purpose: 'download', tz: 'UTC' })
  assert.equal(address.status, 200, `the download address answered ${address.status}`)
  assert.equal((await w.gallery.transfer(address.body.url)).status, 200, 'the first use serves the file')
  const again = await w.gallery.transfer(address.body.url)
  assert.deepEqual({ status: again.status, bytes: again.bytes.length }, { status: 404, bytes: 0 })
})

test('MGGL-W-002.3 a download address expires after value:mggl.download_address_s and then answers not found with no bytes', async (t) => {
  const clock = new ManualClock(Date.UTC(2026, 11, 22, 12))
  const { w, item } = await downloadWorld(t, 'MGGL-W-002.3', clock)
  const fresh = await w.gallery.address(item.record.id, { purpose: 'download', tz: 'UTC' })
  const stale = await w.gallery.address(item.record.id, { purpose: 'download', tz: 'UTC' })
  assert.equal(stale.status, 200, `the download address answered ${stale.status}`)
  assert.equal(stale.body.expires_at, clock.now() + GALLERY_VALUES.downloadAddressS * 1000, 'it expires 60 s after it was given')
  clock.advance(GALLERY_VALUES.downloadAddressS * 1000 - 1)
  assert.equal((await w.gallery.transfer(fresh.body.url)).status, 200, 'still served just before it expires')
  clock.advance(2)
  const expired = await w.gallery.transfer(stale.body.url)
  assert.deepEqual({ status: expired.status, bytes: expired.bytes.length }, { status: 404, bytes: 0 })
})

test('MGGL-W-002.3 a download address is bound to the credential that asked for it: once that credential is revoked the address serves nothing', async (t) => {
  const { w, item } = await downloadWorld(t, 'MGGL-W-002.3')
  const remote = IngressCaller.open(w.daemon, ['models:use', 'media:generate'])
  t.after(() => remote.close())
  const browser = GalleryClient.ingress(remote)
  const address = await browser.address(item.record.id, { purpose: 'download', tz: 'UTC' })
  assert.equal(address.status, 200, `the remote download address answered ${address.status}`)
  const revoked = revokeRemoteKeys(w.daemon.deps)
  assert.equal(revoked, 1, 'the remote credential is revoked (control)')
  const used = await browser.transfer(address.body.url)
  assert.deepEqual({ status: used.status, bytes: used.bytes.length }, { status: 404, bytes: 0 })
})

test('MGGL-C-006.2 a view address of a video plays inline, answers byte ranges, may be reused, and answers not found once the item is deleted', async (t) => {
  const clock = new ManualClock(Date.UTC(2026, 11, 22, 12))
  const w = await bootGalleryWorld(t, 'MGGL-C-006.2', { gallery: { clock } })
  const video = smallVideo(64 * 1024)
  const item = await w.itemInChat(await w.chat('Fox studies'), video)
  const address = await w.gallery.address(item.record.id, { purpose: 'view', tz: 'UTC' })
  assert.equal(address.status, 200, `the view address answered ${address.status} ${JSON.stringify(address.body).slice(0, 200)}`)
  assert.equal(address.body.expires_at, clock.now() + GALLERY_VALUES.viewAddressS * 1000, 'a view address lives 10 minutes')

  const part = await w.gallery.transfer(address.body.url, { range: 'bytes=100-199' })
  assert.equal(part.status, 206, `a range request answers 206, not ${part.status}`)
  assert.equal(part.headers.get('content-range'), `bytes 100-199/${video.bytes.length}`)
  assert.deepEqual(part.bytes, video.bytes.subarray(100, 200))
  const whole = await w.gallery.transfer(address.body.url)
  assert.equal(whole.status, 200, 'the same view address is served again')
  assert.match(whole.headers.get('content-disposition') ?? 'inline', /^inline/, 'inline, not an attachment')
  assert.equal(sha256(whole.bytes), sha256(video.bytes))

  await w.daemon.client.deleteMedia(item.record.id)
  const gone = await w.gallery.transfer(address.body.url)
  assert.deepEqual({ status: gone.status, bytes: gone.bytes.length }, { status: 404, bytes: 0 })
})

// Resuming a download (MGGL-C-104 "a download can resume"; SF-61): a download address honours `Range` like a view
// address, with a strong ETag so a browser's download manager may resume with `If-Range`. The address is spent once a
// response has delivered the file's last byte, or when it expires; a download interrupted before its last byte
// resumes by `Range` on the same address while it lives, and on a fresh address after it expires. A video of a few
// MiB with a non-repeating byte pattern stands in for the 1 GiB measure, so a wrong offset shows in the bytes.
const RESUMABLE_BYTES = 12 * 1024 * 1024
const INTERRUPT_AFTER_BYTES = 1024 * 1024

function patternedVideo(): { bytes: Buffer; filename: string; declaredType: string } {
  const video = smallVideo(RESUMABLE_BYTES)
  const bytes = Buffer.from(video.bytes)
  for (let offset = 64; offset < bytes.length; offset++) bytes[offset] = offset % 251
  return { ...video, bytes }
}

/** Starts a download as the browser's download manager does and drops the connection after `atLeast` bytes. */
async function interruptedDownload(gallery: GalleryClient, url: string, atLeast: number) {
  const response = await gallery.transferResponse(url)
  const etag = response.headers.get('etag')
  const reader = (response.body as ReadableStream<Uint8Array>).getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  while (received < atLeast) {
    const next = await reader.read()
    if (next.done) break
    chunks.push(next.value)
    received += next.value.length
  }
  await reader.cancel()
  return { status: response.status, etag, received: Buffer.concat(chunks) }
}

async function resumableWorld(t: Parameters<typeof bootGalleryWorld>[0], criterion: string, clock?: ManualClock) {
  const w = await bootGalleryWorld(t, criterion, clock ? { gallery: { clock } } : {})
  const video = patternedVideo()
  const item = await w.itemInChat(await w.chat('Fox studies'), video)
  return { w, video, item }
}

test('MGGL-C-020.5 MGGL-C-104 a download address answers a byte range with 206, its content-range and exactly those bytes', async (t) => {
  const { w, video, item } = await resumableWorld(t, 'MGGL-C-020.5')
  const address = await w.gallery.address(item.record.id, { purpose: 'download', tz: 'UTC' })
  assert.equal(address.status, 200, `the download address answered ${address.status} ${JSON.stringify(address.body).slice(0, 200)}`)

  const part = await w.gallery.transfer(address.body.url, { range: 'bytes=1048576-2097151' })
  assert.equal(part.status, 206, `a range request on a download address answers 206, not ${part.status} with ${part.bytes.length} bytes`)
  assert.equal(part.headers.get('content-range'), `bytes 1048576-2097151/${video.bytes.length}`)
  assert.equal(part.headers.get('accept-ranges'), 'bytes')
  assert.equal(part.headers.get('content-length'), String(1024 * 1024))
  assert.match(part.headers.get('content-disposition') ?? '', /^attachment/, 'still served as an attachment')
  assert.ok(part.bytes.equals(video.bytes.subarray(1048576, 2097152)), 'exactly the asked bytes')
})

test('MGGL-C-020.5 MGGL-C-104 SF-61 a download interrupted midway resumes by Range on the same address, and the address is spent once the last byte is delivered', async (t) => {
  const { w, video, item } = await resumableWorld(t, 'MGGL-C-020.5')
  const address = await w.gallery.address(item.record.id, { purpose: 'download', tz: 'UTC' })
  assert.equal(address.status, 200, `the download address answered ${address.status}`)

  const first = await interruptedDownload(w.gallery, address.body.url, INTERRUPT_AFTER_BYTES)
  assert.equal(first.status, 200, 'the download starts whole')
  assert.ok(first.received.length >= INTERRUPT_AFTER_BYTES && first.received.length < video.bytes.length, `interrupted midway, after ${first.received.length} bytes`)

  const from = first.received.length
  const rest = await w.gallery.transfer(address.body.url, { range: `bytes=${from}-`, ...(first.etag ? { 'if-range': first.etag } : {}) })
  assert.equal(rest.status, 206, `resuming on the same address answers 206, not ${rest.status} with ${rest.bytes.length} bytes`)
  assert.ok(first.etag && !first.etag.startsWith('W/'), `a strong ETag lets the download manager resume with If-Range, got ${first.etag}`)
  assert.equal(rest.headers.get('content-range'), `bytes ${from}-${video.bytes.length - 1}/${video.bytes.length}`)
  assert.equal(rest.headers.get('etag'), first.etag, 'the same validator on the resumed response')
  assert.equal(sha256(Buffer.concat([first.received, rest.bytes])), sha256(video.bytes), 'the resumed file equals the stored file')

  const again = await w.gallery.transfer(address.body.url)
  assert.deepEqual({ status: again.status, bytes: again.bytes.length }, { status: 404, bytes: 0 }, 'spent once the last byte was delivered')
})

test('MGGL-W-002.3 SF-61 an interrupted download’s address still expires after value:mggl.download_address_s, and a fresh address resumes by Range', async (t) => {
  const clock = new ManualClock(Date.UTC(2026, 11, 22, 12))
  const { w, video, item } = await resumableWorld(t, 'MGGL-W-002.3', clock)
  const address = await w.gallery.address(item.record.id, { purpose: 'download', tz: 'UTC' })
  assert.equal(address.status, 200, `the download address answered ${address.status}`)
  const first = await interruptedDownload(w.gallery, address.body.url, INTERRUPT_AFTER_BYTES)
  assert.ok(first.received.length < video.bytes.length, `interrupted midway, after ${first.received.length} bytes`)

  clock.advance(GALLERY_VALUES.downloadAddressS * 1000 + 1)
  const from = first.received.length
  const expired = await w.gallery.transfer(address.body.url, { range: `bytes=${from}-` })
  assert.deepEqual({ status: expired.status, bytes: expired.bytes.length }, { status: 404, bytes: 0 }, 'the expired address serves nothing')

  const fresh = await w.gallery.address(item.record.id, { purpose: 'download', tz: 'UTC' })
  assert.equal(fresh.status, 200, `a fresh download address answered ${fresh.status}`)
  const rest = await w.gallery.transfer(fresh.body.url, { range: `bytes=${from}-` })
  assert.equal(rest.status, 206, `resuming on a fresh address answers 206, not ${rest.status} with ${rest.bytes.length} bytes`)
  assert.equal(rest.headers.get('content-range'), `bytes ${from}-${video.bytes.length - 1}/${video.bytes.length}`)
  assert.equal(sha256(Buffer.concat([first.received, rest.bytes])), sha256(video.bytes), 'the resumed file equals the stored file')
})
