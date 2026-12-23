// Byte ranges on a forwarding device's download and view addresses (downloads-safety DLSF-C-050, DLSF-C-108;
// checks.md contract:dlsf-forwarded-ranges and contract:dlsf-forwarded-resume, vector dlsf_forwarded_range). F is the
// forwarding device, H the media host holding the items; every request goes to F's transfer route
// (`GET /api/v1/media-transfer/:token`, an address minted by `POST .../media/:id/address` on F). The transfer tap on
// F's link shows the `Range` F asked H for and the bytes the link carried. The older host of DLSF-C-050.5 is the tap
// dropping `Range` and `If-Range` from F's media file read, so H answers the whole file 200 (DLSF-SF-12).
// One link pair serves the whole file: each test mints its own addresses.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { askOf, assertCaseAnswer, forwardedRangeCase, forwardedRangeCases } from './test-support/dlsf-range-judge'
import { sha256 } from './test-support/forward-storage'
import { bootForwardedTransferWorld, type ForwardedTransferWorld, type StoredItem, VIDEO_BYTES } from './test-support/forwarded-transfer-world'
import { TransferReading, type TransferAsk, type TransferOutcome } from './test-support/transfer-reading'

const MIB = 1_048_576
const world = bootForwardedTransferWorld({ after })

async function viaForwarder(w: ForwardedTransferWorld, address: string, ask: TransferAsk = {}): Promise<TransferOutcome> {
  return TransferReading.fetch(w.pair.forwarder.origin, address, ask)
}

async function forwardedCase(id: string, item: (w: ForwardedTransferWorld) => StoredItem = (w) => w.video): Promise<void> {
  const w = await world
  const c = forwardedRangeCase(id)
  const address = await w.forwardedAddress(item(w), 'download')
  assertCaseAnswer(c, item(w), await viaForwarder(w, address, askOf(c, item(w))), 'on F')
}

test('DLSF-C-050.1 a forwarded download address asked for bytes 100-199 answers 206, content-range bytes 100-199/5000000 and exactly those bytes of the host file', async () => {
  await forwardedCase('fr-001')
})

test('DLSF-C-050.3 a forwarded ranged request whose If-Range names another ETag answers 200 with the whole file', async () => {
  await forwardedCase('fr-003')
})

test('DLSF-C-050.4 a forwarded range starting at or past the file size answers 416 with content-range bytes */5000000 and no body', async () => {
  await forwardedCase('fr-004')
  await forwardedCase('fr-005')
})

test('DLSF-C-050.5 when the media host answers a ranged read with the whole file, the forwarding device answers 200 with the whole file and no content-range', async (t) => {
  const w = await world
  w.tap.stripRange = true
  t.after(() => {
    w.tap.stripRange = false
  })
  const c = forwardedRangeCase('fr-006')
  const address = await w.forwardedAddress(w.video, 'download')
  const readsBefore = w.tap.fileReads().length
  const answer = await viaForwarder(w, address, askOf(c, w.video))
  const hostRead = w.tap.fileReads().slice(readsBefore)
  assert.deepEqual(
    hostRead.map((r) => ({ askedRange: r.range, hostStatus: r.status })),
    [{ askedRange: 'bytes=100-199', hostStatus: 200 }],
    'F passed the browser’s Range to the host, which (ignoring it) answered 200',
  )
  assertCaseAnswer(c, w.video, answer, 'on F behind an older host')
})

test('DLSF-C-050.6 a forwarded view address asked for the last megabyte of a video answers 206 without the host sending the bytes before it', async () => {
  const w = await world
  const c = forwardedRangeCase('fr-007')
  const address = await w.forwardedAddress(w.video, 'view')
  const readsBefore = w.tap.fileReads().length
  const answer = await viaForwarder(w, address, askOf(c, w.video))
  assertCaseAnswer(c, w.video, answer, 'on F')
  const hostRead = w.tap.fileReads().slice(readsBefore)
  assert.equal(hostRead.length, 1, 'one media file read of H')
  assert.ok(hostRead[0].range !== null, 'F asked H for a span')
  assert.ok(hostRead[0].bytesRelayed < 1.1 * MIB, `the link carried ${hostRead[0].bytesRelayed} bytes for the last megabyte, fewer than 1.1 MiB expected`)
})

test('DLSF-C-050.7 forwarded and local answers for the same item carry the same content type, disposition, nosniff, no-store, accept-ranges bytes and ETag', async () => {
  const w = await world
  const names = ['content-type', 'content-disposition', 'x-content-type-options', 'cache-control', 'accept-ranges', 'etag']
  for (const item of [w.image, w.video]) {
    const forwarded = await viaForwarder(w, await w.forwardedAddress(item, 'download'))
    const local = await TransferReading.fetch(w.pair.host.origin, await w.hostAddress(item, 'download'))
    const headersOf = (answer: TransferOutcome) => Object.fromEntries(names.map((name) => [name, answer.headers?.get(name) ?? null]))
    assert.deepEqual(headersOf(local), { ...headersOf(local), 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'accept-ranges': 'bytes', etag: `"${item.id}"` }, `H's own answer for ${item.mediaType}`)
    assert.deepEqual(headersOf(forwarded), headersOf(local), `F's answer for the ${item.mediaType} item carries H's own headers`)
    assert.equal(sha256(forwarded.bytes), sha256(item.bytes), 'and the whole file')
  }
})

test('DLSF-C-050.2 a forwarded download interrupted midway resumes by Range on the same address, and the joined file bytes equal the host file', async () => {
  const w = await world
  const address = await w.forwardedAddress(w.video, 'download')
  const half = VIDEO_BYTES / 2
  const part = await viaForwarder(w, address, { abortAfterBytes: half })
  assert.equal(part.bytes.length, half, `the interrupted download kept ${half} bytes`)
  const etag = part.headers?.get('etag')
  const rest = await viaForwarder(w, address, { range: `bytes=${half}-`, ...(etag ? { ifRange: etag } : {}) })
  assert.deepEqual(
    { status: rest.status, contentRange: rest.headers?.get('content-range') ?? null },
    { status: 206, contentRange: `bytes ${half}-${VIDEO_BYTES - 1}/${VIDEO_BYTES}` },
    'the resumed request answers 206 from the received length (fr-002)',
  )
  assert.equal(sha256(Buffer.concat([part.bytes, rest.bytes])), sha256(w.video.bytes), 'the joined file is the host’s file')
})

test('DLSF-C-050.10 a forwarded download address answers not found once a response has delivered the last byte, and not before', async () => {
  const w = await world
  const address = await w.forwardedAddress(w.video, 'download')
  const early = await viaForwarder(w, address, { range: 'bytes=0-99' })
  assert.deepEqual({ status: early.status, length: early.bytes.length }, { status: 206, length: 100 }, 'the first hundred bytes, not the last byte')
  const last = await viaForwarder(w, address, { range: `bytes=${VIDEO_BYTES - 100}-` })
  assert.deepEqual({ status: last.status, length: last.bytes.length }, { status: 206, length: 100 }, 'the address still works and delivers the last hundred bytes')
  assert.equal((await viaForwarder(w, address)).status, 404, 'spent once the last byte was delivered')

  const whole = await w.forwardedAddress(w.video, 'download')
  assert.equal((await viaForwarder(w, whole)).status, 200)
  assert.equal((await viaForwarder(w, whole)).status, 404, 'a whole-file answer spends the address too')
})

for (const c of forwardedRangeCases()) {
  test(`DLSF-C-108 dlsf_forwarded_range ${c.id} on a forwarding device: ${c.note}`, async (t) => {
    const w = await world
    if (!c.input.host_honours_range) {
      w.tap.stripRange = true
      t.after(() => {
        w.tap.stripRange = false
      })
    }
    const purpose = c.id === 'fr-007' ? 'view' : 'download'
    const answer = await viaForwarder(w, await w.forwardedAddress(w.video, purpose), askOf(c, w.video))
    assertCaseAnswer(c, w.video, answer, 'on F')
  })
}
