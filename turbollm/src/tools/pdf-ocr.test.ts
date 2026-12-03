import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { test } from 'node:test'
import { dummyPdf } from '../test-support/dummy-pdf'
import { scannedPdf } from '../test-support/scanned-pdf'
import { imageToGrayPng } from './pdf-ocr'
import { loadOcrLangData, OCR_LANG_SHA256, OCR_LANG_URL } from './pdf-ocr-lang'
import { extractPdfText } from './pdf-text'

// GitHub #312: scanned PDFs have no text layer, so fetch_url used to return nothing for exactly
// the documents people most often need read. Pages with no text now fall back to OCR
// (tesseract.js-core, pure WASM) inside the same worker, with the English model fetched once.

test('imageToGrayPng: RGB, RGBA and 1-bit pixels become a valid 8-bit grayscale PNG', () => {
  // 2x2 RGB: white, black / red-ish, blue-ish
  const rgb = new Uint8Array([255, 255, 255, 0, 0, 0, 200, 0, 0, 0, 0, 200])
  const png = imageToGrayPng({ width: 2, height: 2, kind: 2, data: rgb })
  assert.ok(png)
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])
  assert.equal(png.readUInt32BE(16), 2) // width
  assert.equal(png.readUInt32BE(20), 2) // height
  assert.equal(png[24], 8) // bit depth
  assert.equal(png[25], 0) // colour type: grayscale
  // The IDAT payload inflates to (1 filter byte + 2 pixels) per row.
  const idatAt = png.indexOf('IDAT')
  const idatLen = png.readUInt32BE(idatAt - 4)
  const raw = inflateSync(png.subarray(idatAt + 4, idatAt + 4 + idatLen))
  assert.equal(raw.length, 6)
  assert.equal(raw[1], 255) // white stays white
  assert.equal(raw[2], 0) // black stays black
  const rgba = new Uint8Array([10, 10, 10, 255, 250, 250, 250, 255])
  assert.ok(imageToGrayPng({ width: 2, height: 1, kind: 3, data: rgba }))
  // 1-bit rows are packed and padded to a byte: width 3 -> 1 byte per row, 0b101_00000
  const bits = imageToGrayPng({ width: 3, height: 1, kind: 1, data: new Uint8Array([0b10100000]) })
  assert.ok(bits)
  const b = bits.indexOf('IDAT')
  const braw = inflateSync(bits.subarray(b + 4, b + 4 + bits.readUInt32BE(b - 4)))
  assert.deepEqual([...braw], [0, 255, 0, 255])
})

test('imageToGrayPng: refuses short data, an unknown kind and an oversized image', () => {
  assert.equal(imageToGrayPng({ width: 4, height: 4, kind: 2, data: new Uint8Array(5) }), null)
  assert.equal(imageToGrayPng({ width: 2, height: 2, kind: 9, data: new Uint8Array(64) }), null)
  assert.equal(imageToGrayPng({ width: 10_000, height: 10_000, kind: 2, data: new Uint8Array(3) }), null)
})

function modelStub(body: Uint8Array | null, status = 200) {
  const calls: string[] = []
  const fetchImpl = (async (input: string | URL | Request) => {
    calls.push(String(input))
    return new Response(body, { status })
  }) as typeof fetch
  return { calls, fetchImpl }
}

test('loadOcrLangData: a download that fails the hash is rejected and never cached', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ocr-lang-'))
  try {
    const stub = modelStub(new Uint8Array([1, 2, 3, 4]))
    assert.equal(await loadOcrLangData({ cacheDir: dir, fetchImpl: stub.fetchImpl }), null)
    assert.equal(stub.calls[0], OCR_LANG_URL)
    await assert.rejects(readFile(join(dir, 'eng.traineddata')))
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('loadOcrLangData: offline or an HTTP error means no model, not a throw', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ocr-lang-'))
  try {
    const offline = (async () => { throw new TypeError('fetch failed') }) as unknown as typeof fetch
    assert.equal(await loadOcrLangData({ cacheDir: dir, fetchImpl: offline }), null)
    assert.equal(await loadOcrLangData({ cacheDir: dir, fetchImpl: modelStub(null, 404).fetchImpl }), null)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('loadOcrLangData: a corrupt cached file is dropped, not trusted', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ocr-lang-'))
  try {
    await writeFile(join(dir, 'eng.traineddata'), 'corrupt')
    const stub = modelStub(null, 503)
    assert.equal(await loadOcrLangData({ cacheDir: dir, fetchImpl: stub.fetchImpl }), null)
    assert.equal(stub.calls.length, 1, 'a bad cache falls through to one fresh download attempt')
    await assert.rejects(readFile(join(dir, 'eng.traineddata')), 'the corrupt file was removed')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('extractPdfText: a scanned PDF with no model available reports scanned_offline, not unreadable', async () => {
  const outcome = await extractPdfText(new Uint8Array(scannedPdf), { loadLangData: async () => null })
  assert.deepEqual(outcome, { kind: 'scanned_offline' })
})

test('extractPdfText: ocr:false keeps the old behaviour for a scan', async () => {
  assert.deepEqual(await extractPdfText(new Uint8Array(scannedPdf), { ocr: false }), { kind: 'unreadable' })
})

test('extractPdfText: a text-layer PDF never asks for the OCR model', async () => {
  let asked = false
  const outcome = await extractPdfText(new Uint8Array(dummyPdf), { loadLangData: async () => { asked = true; return null } })
  assert.equal(outcome.kind, 'text')
  assert.equal(asked, false)
  if (outcome.kind === 'text') assert.equal(outcome.ocrPages, undefined)
})

// The real engine needs the 4 MB English model. CI and dev machines with network get it (hash
// pinned, cached in a temp dir); an offline machine skips instead of failing.
test('extractPdfText: a scanned PDF is read by OCR (real engine, real model)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ocr-e2e-'))
  try {
    const model = await loadOcrLangData({ cacheDir: dir })
    if (!model) return t.skip('OCR language data could not be downloaded (offline)')
    assert.equal(createHash('sha256').update(model).digest('hex'), OCR_LANG_SHA256)
    const outcome = await extractPdfText(new Uint8Array(scannedPdf), { loadLangData: async () => new Uint8Array(model) })
    assert.equal(outcome.kind, 'text')
    if (outcome.kind === 'text') {
      assert.match(outcome.text, /Statement of account/)
      assert.match(outcome.text, /1234\.56/)
      assert.deepEqual(outcome.ocrPages, [1])
    }
  } finally { await rm(dir, { recursive: true, force: true }) }
})
