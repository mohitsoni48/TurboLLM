// The actual PDF parse for fetch_url, run ONLY inside the pdf-text worker thread (see
// pdf-text.ts for why the daemon's main thread never does this). Kept in its own module so
// the worker can pull it in through a computed same-directory URL — a freshly spawned
// worker_threads Worker does not reliably inherit tsx's loader hook for nested `.js`-specifier
// resolution (confirmed live on Linux CI for run-code-sandbox; same failure shape applies
// here), so resolution must depend only on a real file existing beside the worker entry, in
// dev/tsx (.ts) and the built package (.js) alike. tsup.config.ts gives this file its own
// build entry for exactly that reason.
//
// Nothing in here may touch the network or the daemon's state: bytes in, text out. The only
// files read are pdfjs's own image decoders.

import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { createOcrEngine, OCR_MAX_PIXELS, type OcrEngine, type OcrImage } from './pdf-ocr.js'

/** Pages read before stopping. fetch_url's own character ceiling applies to the result, so
 *  this only bounds pdfjs work on a hostile or enormous file. */
export const PDF_MAX_PAGES = 40

/** Scanned pages OCR'd per document. OCR costs ~0.3-1 s a page, so this keeps a long scan
 *  inside the host's 20 s watchdog; pages past it are named in the result, not silently dropped.
 *  The host (pdf-text.ts) does not need this value. */
export const PDF_OCR_MAX_PAGES = 10

/** Where pdfjs finds the WASM decoders for CCITT (fax), JBIG2 and JPEG 2000 images; without it such a scan has no
 *  image to OCR. It joins file names onto this, so it needs forward slashes and the trailing one. */
function pdfjsWasmDir(): string {
  const pdfjsRoot = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
  return `${join(pdfjsRoot, 'wasm').replaceAll('\\', '/')}/`
}

export interface PdfPagesResult {
  /** The document text: text-layer pages, plus OCR'd scanned pages when language data was given. */
  text: string
  /** Pages (1-based, within the page cap) with no text layer. */
  blankPages: number[]
  /** Blank pages that were OCR'd and produced text. */
  ocrPages: number[]
  /** Blank pages not OCR'd: over the OCR page cap, no readable image, or OCR found nothing. */
  skippedPages: number[]
}

/** The largest image painted on a page, decoded, or null when the page paints none. */
async function largestPageImage(page: Awaited<ReturnType<Awaited<ReturnType<typeof getDocument>['promise']>['getPage']>>): Promise<OcrImage | null> {
  const ops = await page.getOperatorList()
  let best: OcrImage | null = null
  for (let i = 0; i < ops.fnArray.length; i++) {
    if (ops.fnArray[i] !== OPS.paintImageXObject) continue
    const id = (ops.argsArray[i] as unknown[])[0]
    if (typeof id !== 'string') continue
    const img = await new Promise<OcrImage | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), 5_000)
      // pdfjs keeps an image used on several pages with the document's objects, under a `g_` id.
      const store = id.startsWith('g_') ? page.commonObjs : page.objs
      // get calls back once the image is decoded; a missing object would never call back.
      ;(store as { get(id: string, cb: (v: OcrImage | null) => void): void }).get(id, (v) => {
        clearTimeout(timer)
        resolve(v)
      })
    })
    if (!img?.data || !(img.width > 0) || !(img.height > 0) || img.width * img.height > OCR_MAX_PIXELS) continue
    if (!best || img.width * img.height > best.width * best.height) best = img
  }
  return best
}

export interface OcrLimits {
  /** Epoch ms after which no further page is OCR'd. OCR blocks the worker thread, so the host's watchdog can only kill
   *  it, and every page already read is lost; stopping first keeps them. */
  deadline?: number
  /** Tests replace the engine and the clock. */
  createEngine?: typeof createOcrEngine
  now?: () => number
}

/** The text of the first PDF_MAX_PAGES pages, or null when the bytes are not a readable PDF
 *  (truncated by the byte cap, encrypted, corrupt, not a PDF at all). Never throws: a tool
 *  result must stay a string the model can use.
 *
 *  A page with no text layer is a scan. With `langData` (the English Tesseract model) its
 *  embedded image is OCR'd, up to PDF_OCR_MAX_PAGES pages; without it the page is only
 *  reported in blankPages so the host can fetch the model and ask again. */
export async function parsePdfPages(data: Uint8Array, langData?: Uint8Array, limits: OcrLimits = {}): Promise<PdfPagesResult | null> {
  const { deadline = Infinity, createEngine = createOcrEngine, now = Date.now } = limits
  let engine: OcrEngine | null = null
  try {
    // pdfjs takes ownership of the bytes it is given (the buffer is detached afterwards). The
    // text-layer pass hands it a copy so the original can go back to the host if the document
    // turns out to be a scan and needs a second, OCR pass; the OCR pass has no later use for them.
    const loadingTask = getDocument({
      data: langData ? data : data.slice(),
      useWorkerFetch: false,
      isEvalSupported: false,
      // A fetch_url reply is one-shot: no caching, no worker, no fonts fetched.
      disableFontFace: true,
      // No console output from pdfjs: warnings about fonts/canvas would land in the daemon log.
      verbosity: 0,
      // pdfjs skips an image above this many pixels BEFORE decoding it; the cap checked later in the OCR step
      // would only apply after the memory was already spent (decoded images sit outside the worker's heap limit).
      maxImageSize: OCR_MAX_PIXELS,
      wasmUrl: pdfjsWasmDir(),
    } as Parameters<typeof getDocument>[0])
    const doc = await loadingTask.promise
    try {
      const pages = Math.min(doc.numPages, PDF_MAX_PAGES)
      const parts: string[] = []
      const blankPages: number[] = []
      const ocrPages: number[] = []
      const skippedPages: number[] = []
      for (let p = 1; p <= pages; p++) {
        const page = await doc.getPage(p)
        const tc = await page.getTextContent()
        const text = (tc.items as Array<{ str?: string }>)
          .map((i) => (typeof i.str === 'string' ? i.str : ''))
          .join(' ')
          .trim()
        if (text) {
          parts.push(text)
          continue
        }
        blankPages.push(p)
        if (!langData) continue
        if (ocrPages.length + skippedPages.length >= PDF_OCR_MAX_PAGES || now() >= deadline) {
          skippedPages.push(p)
          continue
        }
        const image = await largestPageImage(page)
        if (image && !engine) engine = await createEngine(langData)
        const recognised = image && engine ? engine.recognize(image) : null
        if (recognised) {
          parts.push(recognised)
          ocrPages.push(p)
        } else {
          skippedPages.push(p)
        }
      }
      return { text: parts.filter(Boolean).join('\n').trim(), blankPages, ocrPages, skippedPages }
    } finally {
      engine?.dispose()
      await loadingTask.destroy()
    }
  } catch {
    return null
  }
}

/** Text-layer-only read, kept for callers that never OCR: the text, or null when empty or unreadable. */
export async function parsePdfText(data: Uint8Array): Promise<string | null> {
  const r = await parsePdfPages(data)
  return r?.text || null
}
