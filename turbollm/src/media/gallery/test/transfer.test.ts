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
