// The media host's own media file read honours byte ranges (downloads-safety DLSF-C-050.12, DLSF-C-050.13,
// DLSF-C-108; checks.md contract:dlsf-host-media-file-ranges, vector dlsf_forwarded_range fr-001, fr-008 to fr-010).
// H is read directly, on its API (`/api/v1/media/:id/file`, the owner on loopback) and on the Turbo Link façade
// (`/api/link/v1/media/:id/file`, the paired device's link token). The items were registered through the paired
// device, so the façade's token reaches them.
//
// DLSF-C-108 supersedes MSTI-C-004.2 (a ranged media file read answering 200 with the whole file); that feature's
// test for MSTI-C-004.2 (characterisation/msti-char-serve.test.ts) now expects the ranged answer.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { answerSeen, askOf, assertCaseAnswer, forwardedRangeCase } from './test-support/dlsf-range-judge'
import { bootForwardedTransferWorld, type ForwardedTransferWorld, type StoredItem } from './test-support/forwarded-transfer-world'
import { TransferReading, type TransferAsk, type TransferOutcome } from './test-support/transfer-reading'

type Mount = 'api' | 'facade'
const MOUNTS: Mount[] = ['api', 'facade']
const world = bootForwardedTransferWorld({ after })

function hostMediaRead(w: ForwardedTransferWorld, mount: Mount, item: StoredItem, ask: TransferAsk = {}): Promise<TransferOutcome> {
  const path = mount === 'api' ? `/api/v1/media/${item.id}/file` : `/api/link/v1/media/${item.id}/file`
  return TransferReading.fetch(w.pair.host.origin, path, mount === 'api' ? ask : { ...ask, bearer: w.pair.token })
}

for (const mount of MOUNTS) {
  test(`DLSF-C-050.12 the media host's media file read of a video on the ${mount} mount asked for bytes 100-199 answers 206, content-range bytes 100-199/5000000 and exactly those bytes`, async () => {
    const w = await world
    const c = forwardedRangeCase('fr-001')
    const ranged = await hostMediaRead(w, mount, w.video, askOf(c, w.video))
    assertCaseAnswer(c, w.video, ranged, `H ${mount}`)
    assert.equal(ranged.headers?.get('content-length'), '100', 'content-length 100')
    const sameVersion = await hostMediaRead(w, mount, w.video, { ...askOf(c, w.video), ifRange: `"${w.video.id}"` })
    assertCaseAnswer(c, w.video, sameVersion, `H ${mount} with If-Range naming the item's ETag`)
  })

  test(`DLSF-C-050.13 the media host's media file read on the ${mount} mount asked with no Range answers 200 with the whole file, accept-ranges bytes and ETag "<media id>"`, async () => {
    const w = await world
    const c = forwardedRangeCase('fr-010')
    for (const item of [w.video, w.image]) {
      const whole = await hostMediaRead(w, mount, item)
      assert.deepEqual(answerSeen(whole), { ...answerSeen(whole), status: 200, contentRange: null, acceptRanges: 'bytes', etag: `"${item.id}"` }, `H ${mount}: the ${item.mediaType} item`)
      assert.ok(whole.bytes.equals(item.bytes), `H ${mount}: the whole stored ${item.mediaType} file`)
    }
    assertCaseAnswer(c, w.video, await hostMediaRead(w, mount, w.video, askOf(c, w.video)), `H ${mount}`)
  })

  for (const id of ['fr-008', 'fr-009']) {
    const c = forwardedRangeCase(id)
    test(`DLSF-C-108 dlsf_forwarded_range ${id} on the media host's ${mount} mount: ${c.note}`, async () => {
      const w = await world
      assertCaseAnswer(c, w.video, await hostMediaRead(w, mount, w.video, askOf(c, w.video)), `H ${mount}`)
    })
  }
}
