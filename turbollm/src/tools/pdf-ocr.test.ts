import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { test } from 'node:test'
import { dummyPdf } from '../test-support/dummy-pdf'
import { tmpDir } from '../test-support/tmp'
import { scannedPdf } from '../test-support/scanned-pdf'
import { imageToGrayPng } from './pdf-ocr'
import { loadOcrLangData, ocrCacheDir, OCR_LANG_SHA256, OCR_LANG_URL } from './pdf-ocr-lang'
import { extractPdfText } from './pdf-text'
import { parsePdfPages } from './pdf-text-extract'
import { pathToFileURL } from 'node:url'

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
  const dir = tmpDir('ocr-lang-')
  try {
    const stub = modelStub(new Uint8Array([1, 2, 3, 4]))
    assert.equal(await loadOcrLangData({ cacheDir: dir, fetchImpl: stub.fetchImpl }), null)
    assert.equal(stub.calls[0], OCR_LANG_URL)
    await assert.rejects(readFile(join(dir, 'eng.traineddata')))
  } finally { /* tmpDir() removes the folder itself */ }
})

test('loadOcrLangData: offline or an HTTP error means no model, not a throw', async () => {
  const dir = tmpDir('ocr-lang-')
  try {
    const offline = (async () => { throw new TypeError('fetch failed') }) as unknown as typeof fetch
    assert.equal(await loadOcrLangData({ cacheDir: dir, fetchImpl: offline }), null)
    assert.equal(await loadOcrLangData({ cacheDir: dir, fetchImpl: modelStub(null, 404).fetchImpl }), null)
  } finally { /* tmpDir() removes the folder itself */ }
})

test('loadOcrLangData: a corrupt cached file is dropped, not trusted', async () => {
  const dir = tmpDir('ocr-lang-')
  try {
    await writeFile(join(dir, 'eng.traineddata'), 'corrupt')
    const stub = modelStub(null, 503)
    assert.equal(await loadOcrLangData({ cacheDir: dir, fetchImpl: stub.fetchImpl }), null)
    assert.equal(stub.calls.length, 1, 'a bad cache falls through to one fresh download attempt')
    await assert.rejects(readFile(join(dir, 'eng.traineddata')), 'the corrupt file was removed')
  } finally { /* tmpDir() removes the folder itself */ }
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
  const dir = tmpDir('ocr-e2e-')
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
  } finally { /* tmpDir() removes the folder itself */ }
})

/** A two-page PDF: page 1 has a text layer, page 2 is blank (no text, no image), as in a text document with a figure-only page. */
function mixedPdf(): Uint8Array {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 7 0 R >> >> >>',
    '<< /Length 44 >>\nstream\nBT /F1 18 Tf 20 100 Td (Mixed page one) Tj ET\nendstream',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 6 0 R >>',
    '<< /Length 0 >>\nstream\n\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const offs: number[] = []
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new Uint8Array(Buffer.from(out, 'latin1'))
}

test('extractPdfText: a text PDF with one blank page keeps its text when OCR is off, offline, or the model is unusable', async () => {
  const unreadable = new Uint8Array([1, 2, 3])
  for (const [label, opts] of [
    ['ocr:false', { ocr: false }],
    ['offline', { loadLangData: async () => null }],
    ['unusable model', { loadLangData: async () => unreadable }],
  ] as const) {
    const out = await extractPdfText(mixedPdf(), opts)
    assert.equal(out.kind, 'text', label)
    if (out.kind === 'text') {
      assert.match(out.text, /Mixed page one/, label)
      assert.deepEqual(out.skippedPages, [2], label)
    }
  }
})

// On a network that drops the download, the fetch can take its full 60 s. It must not hold one of the two parse slots.
test('extractPdfText: the OCR model fetch does not hold a parse slot', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  let bothWaiting!: () => void
  const started = new Promise<void>((resolve) => { bothWaiting = resolve })
  let waiting = 0
  const loadLangData = async () => { if (++waiting === 2) bothWaiting(); await gate; return null }
  const scans = [0, 1].map(() => extractPdfText(new Uint8Array(scannedPdf), { loadLangData }))
  try {
    await started
    const other = await extractPdfText(new Uint8Array(dummyPdf), { queueTimeoutMs: 2000 })
    assert.equal(other.kind, 'text')
  } finally {
    release()
  }
  assert.deepEqual(await Promise.all(scans), [{ kind: 'scanned_offline' }, { kind: 'scanned_offline' }])
})

test('loadOcrLangData: a download that fails at once is tried again by the next load', async () => {
  const dir = tmpDir('ocr-lang-')
  const stub = modelStub(null, 503)
  const load = () => loadOcrLangData({ cacheDir: dir, fetchImpl: stub.fetchImpl })
  assert.equal(await load(), null)
  assert.equal(await load(), null)
  assert.equal(stub.calls.length, 2, 'a quick failure costs nothing to try again')
})

test('loadOcrLangData: a slow failed download is not tried again for five minutes', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const dir = tmpDir('ocr-lang-')
  let calls = 0
  // A network that drops the connection: fetch gives up by itself after about 10 s.
  const fetchImpl = (async () => {
    calls++
    t.mock.timers.tick(10_000)
    throw new TypeError('fetch failed')
  }) as unknown as typeof fetch
  const load = () => loadOcrLangData({ cacheDir: dir, fetchImpl })
  assert.equal(await load(), null)
  assert.equal(await load(), null)
  assert.equal(calls, 1, 'the next scan does not wait for the same failing download')
  t.mock.timers.tick(5 * 60_000)
  assert.equal(await load(), null)
  assert.equal(calls, 2, 'after the wait it tries again')
})

test('ocrCacheDir: follows the data dir it is given', () => {
  assert.equal(ocrCacheDir('/data/tl'), join('/data/tl', 'ocr'))
})

/** An image-only PDF of `count` pages, each painting its own small gray scan. */
function scannedPages(count: number): Uint8Array {
  const pixels = '\xff'.repeat(60 * 40)
  const content = 'q 300 0 0 200 0 0 cm /I Do Q'
  const image = `<< /Type /XObject /Subtype /Image /Width 60 /Height 40 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${pixels.length} >>\nstream\n${pixels}\nendstream`
  const page = (i: number) =>
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 3 0 R /Resources << /XObject << /I ${4 + i} 0 R >> >> >>`
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${Array.from({ length: count }, (_, i) => `${4 + count + i} 0 R`).join(' ')}] /Count ${count} >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ...Array.from({ length: count }, () => image),
    ...Array.from({ length: count }, (_, i) => page(i)),
  ]
  let out = '%PDF-1.4\n'
  const offs: number[] = []
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new Uint8Array(Buffer.from(out, 'latin1'))
}

// OCR blocks the worker thread, so the host's watchdog can only kill it, and every page already read went with it.
test('parsePdfPages: no OCR page starts after the deadline, and the pages already read are kept', async () => {
  let clock = 0
  const createEngine = async () => ({ recognize: () => `scan ${(clock += 10) / 10}`, dispose() {} })
  const result = await parsePdfPages(scannedPages(3), new Uint8Array([0]), { deadline: 15, now: () => clock, createEngine })
  assert.deepEqual(result?.ocrPages, [1, 2])
  assert.deepEqual(result?.skippedPages, [3])
  assert.equal(result?.text, 'scan 1\nscan 2')
})

test('extractPdfText: the worker gets a deadline that leaves time before the watchdog', async () => {
  const worker = join(tmpDir('ocr-deadline-'), 'echo-worker.mjs')
  await writeFile(worker, "import { parentPort, workerData } from 'node:worker_threads'\nparentPort.postMessage({ text: String(workerData.deadline - Date.now()) })\n")
  const outcome = await extractPdfText(new Uint8Array(dummyPdf), { workerPath: pathToFileURL(worker), timeoutMs: 20_000 })
  assert.equal(outcome.kind, 'text')
  const left = outcome.kind === 'text' ? Number(outcome.text) : NaN
  assert.ok(left > 5_000 && left <= 15_000, `the worker had ${left} ms`)
})


/** A PDF of `count` pages that all paint the same image object. */
function sharedImagePages(count: number, image: string): Uint8Array {
  const content = 'q 300 0 0 200 0 0 cm /I Do Q'
  const page = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 3 0 R /Resources << /XObject << /I 4 0 R >> >> >>'
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${Array.from({ length: count }, (_, i) => `${5 + i} 0 R`).join(' ')}] /Count ${count} >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    image,
    ...Array.from({ length: count }, () => page),
  ]
  let out = '%PDF-1.4\n'
  const offs: number[] = []
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new Uint8Array(Buffer.from(out, 'latin1'))
}

function imageObject(filter: string, bits: number, data: string): string {
  return `<< /Type /XObject /Subtype /Image /Width 64 /Height 64 /ColorSpace /DeviceGray /BitsPerComponent ${bits}${filter} /Length ${data.length} >>\nstream\n${data}\nendstream`
}

const countingEngine = async () => ({ recognize: () => 'scan', dispose() {} })

// Black-and-white office scans and faxes are CCITT compressed, which pdfjs decodes with a WASM file it has to be told
// where to find. In Group 4 an all-white line under an all-white line is the single bit 1.
test('parsePdfPages: a CCITT (fax) scan reaches OCR', async () => {
  const fax = '\xff'.repeat(8) + '\x00\x10\x01'
  const image = imageObject(' /Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns 64 /Rows 64 >>', 1, fax)
  const result = await parsePdfPages(sharedImagePages(1, image), new Uint8Array([0]), { createEngine: countingEngine })
  assert.deepEqual(result?.ocrPages, [1])
})

// pdfjs moves an image used on several pages out of the page's own objects.
test('parsePdfPages: one image painted on several pages is read on each of them', async () => {
  const image = imageObject('', 8, '\xff'.repeat(64 * 64))
  const result = await parsePdfPages(sharedImagePages(4, image), new Uint8Array([0]), { createEngine: countingEngine })
  assert.deepEqual(result?.ocrPages, [1, 2, 3, 4])
})
