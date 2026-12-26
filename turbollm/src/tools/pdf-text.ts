// fetch_url's PDF support, host side: response detection plus the orchestration that runs the
// actual parse OFF the daemon's main thread. pdfjs-dist is imported only by the worker-side
// module (pdf-text-extract.ts), never here — the daemon's own process does not load it at all.
//
// Why a worker: a 2.8 MB real-world PDF raised the parsing process's RSS by ~200 MB for ~1 s
// on desktop Linux when parsed in-process. On the daemon's only thread that stalls the whole
// HTTP API and streaming for every client, and Android is a first-class target with far less
// headroom. run_code had the same shape of problem; this mirrors its answer (a real
// node:worker_threads Worker, a concurrency slot cap, a watchdog terminate) with one honest
// difference spelled out below.

import { Worker } from 'node:worker_threads'
import { loadOcrLangData, ocrCacheDir } from './pdf-ocr-lang.js'

/** Pages read before stopping. The worker side (pdf-text-extract.ts) holds its own copy of
 *  this value — the worker thread does not import this module — so keep the two in sync. */
export const PDF_MAX_PAGES = 40

/** True for a reply whose bytes should be parsed as a PDF: the header says so, or a
 *  missing/generic one names a .pdf in the URL path (many static hosts serve octet-stream
 *  for everything). A real content type always wins over the path. */
export function isPdfResponse(contentType: string, url: string): boolean {
  if (contentType.toLowerCase().includes('application/pdf')) return true
  if (contentType && !contentType.toLowerCase().includes('octet-stream')) return false
  try {
    return new URL(url).pathname.toLowerCase().endsWith('.pdf')
  } catch {
    return false
  }
}

/** Wall-clock budget for one parse before the worker is terminated. A normal document parses
 *  in well under a second; this exists for the adversarial case — a malformed object graph
 *  that sends pdfjs into quadratic or looping work, which no byte or page cap can bound. */
export const PDF_PARSE_TIMEOUT_MS = 20_000

/** Share of the watchdog after which the worker starts no new OCR page. The rest is for the page in hand and the reply. */
const OCR_DEADLINE_SHARE = 0.75

/** Parses allowed in flight at once. Each worker is a real OS thread plus pdfjs's allocation
 *  footprint; run_code caps its (lighter) workers at 4, PDFs get fewer for the same reason. */
export const PDF_MAX_CONCURRENT_WORKERS = 2

/** Longest a parse may QUEUE behind busy workers before giving up. The watchdog bounds one
 *  parse; without this bound a caller could wait behind a whole queue of 20 s parses and the
 *  end-to-end budget would mean nothing. */
export const PDF_PARSE_QUEUE_TIMEOUT_MS = 30_000

let activePdfWorkers = 0
const pdfWaiters: Array<() => void> = []

/** Resolves true with a slot held, or false when the wait ran over budget (the waiter is
 *  removed, so a lapsed caller never takes a slot it walked away from). */
function acquirePdfSlot(waitMs: number): Promise<boolean> {
  if (activePdfWorkers < PDF_MAX_CONCURRENT_WORKERS) {
    activePdfWorkers++
    return Promise.resolve(true)
  }
  return new Promise((resolve) => {
    const waiter = () => {
      clearTimeout(timer)
      activePdfWorkers++
      resolve(true)
    }
    const timer = setTimeout(() => {
      const i = pdfWaiters.indexOf(waiter)
      if (i >= 0) pdfWaiters.splice(i, 1)
      resolve(false)
    }, waitMs)
    pdfWaiters.push(waiter)
  })
}

function releasePdfSlot(): void {
  activePdfWorkers--
  pdfWaiters.shift()?.()
}

export type PdfParseOutcome =
  /** `ocrPages`: scanned pages whose text came from OCR (so numbers may be misread);
   *  `skippedPages`: scanned pages that were not read (over the OCR page cap or unreadable). */
  | { kind: 'text'; text: string; ocrPages?: number[]; skippedPages?: number[] }
  | { kind: 'unreadable' }
  | { kind: 'timeout' }
  | { kind: 'busy' }
  /** The PDF has scanned pages with no text layer and the OCR language data could not be
   *  fetched (offline, blocked, or corrupt), so nothing could be read. */
  | { kind: 'scanned_offline' }
  /** The PDF reader itself could not be loaded in this install (pdfjs-dist or its native canvas
   *  addon missing, e.g. a platform without the prebuilt binary). Distinct from 'unreadable' so a
   *  broken install is never reported as a bad document. */
  | { kind: 'unavailable' }

/** Error codes Node raises when the worker file, or a module it imports, cannot be found. */
const MISSING_WORKER_CODES = new Set(['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'ERR_WORKER_PATH'])

const WORKER_EXT = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
const WORKER_PATH = new URL(`./pdf-text-worker${WORKER_EXT}`, import.meta.url)

interface WorkerMessage {
  text?: string | null
  unavailable?: boolean
  blankPages?: number[]
  ocrPages?: number[]
  skippedPages?: number[]
  data?: Uint8Array
}

type WorkerRun = { outcome: PdfParseOutcome; scanned?: { data: Uint8Array; text: string; blankPages: number[] } }

/** One worker run. A text-layer pass over a document with scanned pages and no `langData`
 *  resolves with `scanned` (the bytes handed back by the worker) so the caller can retry with OCR. */
async function runPdfWorker(
  owned: Uint8Array,
  langData: Uint8Array | undefined,
  timeoutMs: number,
  workerPath: URL,
): Promise<WorkerRun> {
  let worker: Worker
  const transfer: ArrayBuffer[] = [owned.buffer as ArrayBuffer]
  if (langData) transfer.push(langData.buffer as ArrayBuffer)
  try {
    worker = new Worker(workerPath, {
      workerData: { data: owned, langData, deadline: Date.now() + Math.floor(timeoutMs * OCR_DEADLINE_SHARE) },
      transferList: transfer,
      // 10 MB in, and a heap ceiling that lets pdfjs work while keeping a runaway document
      // from growing the JS heap without limit. External (ArrayBuffer) memory is NOT covered
      // — see the header comment.
      resourceLimits: { maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 64 },
    })
  } catch {
    // `new Worker(...)` can throw SYNCHRONOUSLY (ERR_WORKER_INIT_FAILED under thread or
    // memory pressure).
    return { outcome: { kind: 'unreadable' } }
  }
  return await new Promise<WorkerRun>((resolve) => {
    let settled = false
    const finish = (run: WorkerRun) => {
      if (settled) return
      settled = true
      clearTimeout(watchdog)
      void worker.terminate()
      resolve(run)
    }
    const watchdog = setTimeout(() => finish({ outcome: { kind: 'timeout' } }), timeoutMs)
    worker.once('message', (m: WorkerMessage) => {
      if (m?.unavailable === true) return finish({ outcome: { kind: 'unavailable' } })
      const text = typeof m?.text === 'string' ? m.text : ''
      const blank = Array.isArray(m?.blankPages) ? m.blankPages : []
      if (!langData && blank.length > 0 && m.data instanceof Uint8Array) {
        // Scanned pages and no OCR model yet. Pages WITH text are not lost: the retry re-reads them.
        return finish({ outcome: { kind: 'unreadable' }, scanned: { data: m.data, text, blankPages: blank } })
      }
      if (!text) return finish({ outcome: { kind: 'unreadable' } })
      const outcome: PdfParseOutcome = { kind: 'text', text }
      if (m.ocrPages?.length) outcome.ocrPages = m.ocrPages
      if (m.skippedPages?.length) outcome.skippedPages = m.skippedPages
      finish({ outcome })
    })
    // A worker (or a module it imports) that is not in this install is a broken install, not a bad document.
    worker.once('error', (e: NodeJS.ErrnoException) => finish({ outcome: { kind: MISSING_WORKER_CODES.has(e?.code ?? '') ? 'unavailable' : 'unreadable' } }))
    // An exit with no message means the worker died before posting (OOM at its own heap
    // ceiling reports as an exit code, not necessarily an 'error' event). finish() is a
    // no-op once a message settled, so classifying EVERY exit as unreadable is safe -
    // and a clean-but-silent exit is reported promptly instead of waiting out the watchdog.
    worker.once('exit', () => finish({ outcome: { kind: 'unreadable' } }))
  })
}

/** Parse a PDF's text layer in a dedicated worker thread, and OCR its scanned pages. Returns the
 *  extracted text, or a failure kind execFetchUrl turns into a static, content-free note. Never throws.
 *
 *  A page with no text layer is a scan. When a document has any, the English OCR model is
 *  fetched once and cached (pdf-ocr-lang.ts) and the document is read again with OCR on; each
 *  pass has its own watchdog. `opts.ocr: false` skips OCR; `opts.loadLangData` replaces the model
 *  loader (tests).
 *
 *  resourceLimits below bounds the worker's V8 OLD-GENERATION heap only: pdfjs's big
 *  allocations are typed-array/ArrayBuffer backing stores, which are EXTERNAL memory the V8
 *  heap limit does not cover — so this is NOT a process-RSS bound and is never claimed as
 *  one. The actual hard bounds here are the 10 MB input cap (caller's), the page cap
 *  (worker's), the wall-clock watchdog (terminate reclaims the thread), and the concurrency
 *  cap (at most two such spikes at once). */
export async function extractPdfText(
  data: Uint8Array,
  opts?: {
    timeoutMs?: number
    queueTimeoutMs?: number
    workerPath?: URL
    ocr?: boolean
    loadLangData?: () => Promise<Uint8Array | null>
    /** The daemon's data dir; the OCR model is cached under `<dataDir>/ocr`. */
    dataDir?: string
  },
): Promise<PdfParseOutcome> {
  const timeoutMs = opts?.timeoutMs ?? PDF_PARSE_TIMEOUT_MS
  const workerPath = opts?.workerPath ?? WORKER_PATH
  const queueTimeoutMs = opts?.queueTimeoutMs ?? PDF_PARSE_QUEUE_TIMEOUT_MS
  if (!(await acquirePdfSlot(queueTimeoutMs))) {
    return { kind: 'busy' }
  }
  let holdsSlot = true
  try {
    // The bytes are TRANSFERRED to the worker rather than structured-cloned (a clone of a 10 MB
    // PDF is a second 10 MB copy plus the parse). A view that does not own its whole buffer
    // (a pooled Buffer slice) is copied first so the transfer cannot detach someone else's memory.
    const owned = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength ? data : data.slice()
    const first = await runPdfWorker(owned, undefined, timeoutMs, workerPath)
    if (!first.scanned) return first.outcome
    // Some pages have no text layer. The pages that DO have text are already read: whenever OCR
    // cannot finish, return them with the unread pages listed, rather than dropping the whole document.
    const keepText = (fallback: PdfParseOutcome): PdfParseOutcome =>
      first.scanned!.text ? { kind: 'text', text: first.scanned!.text, skippedPages: first.scanned!.blankPages } : fallback
    if (opts?.ocr === false) return keepText(first.outcome)
    // The second pass needs the OCR model. Give the slot back while it is fetched: a download that the network drops
    // runs for its full 60 s, and two of those left every other PDF reporting busy.
    releasePdfSlot()
    holdsSlot = false
    const langData = await (opts?.loadLangData ?? (() => loadOcrLangData({ cacheDir: ocrCacheDir(opts?.dataDir) })))()
    if (!langData) return keepText({ kind: 'scanned_offline' })
    if (!(await acquirePdfSlot(queueTimeoutMs))) return keepText({ kind: 'busy' })
    holdsSlot = true
    const second = await runPdfWorker(first.scanned.data, langData, timeoutMs, workerPath)
    return second.outcome.kind === 'text' ? second.outcome : keepText(second.outcome)
  } finally {
    if (holdsSlot) releasePdfSlot()
  }
}
