// Entry point for the fetch_url PDF worker thread — see extractPdfText in pdf-text.ts for why
// parsing runs in a dedicated node:worker_threads Worker rather than on the daemon's main
// thread. Intentionally tiny: read the bytes out of workerData, parse, post the text (or null)
// back. No other logic belongs here.
import { parentPort, workerData } from 'node:worker_threads'

// Computed sibling import: a spawned worker cannot rely on tsx's loader hook resolving a
// `.js` specifier to the sibling `.ts` source (see pdf-text-extract.ts's header). This file's
// own extension says which sibling is real: `.ts` under tsx, `.js` in the built package.
const EXTRACT_EXT = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
const EXTRACT_URL = new URL(`./pdf-text-extract${EXTRACT_EXT}`, import.meta.url)
if (!parentPort) {
  throw new Error('pdf-text-worker.ts must be run as a worker_threads Worker, not imported directly.')
}

// Loading the reader is the one step that can fail because of the INSTALL (pdfjs-dist missing,
// or its platform binary absent), not because of the document: say so, separately from a bad
// PDF, so a broken install is never reported as an unreadable file.
type PagesResult = { text: string; blankPages: number[]; ocrPages: number[]; skippedPages: number[] }
let parsePdfPages: ((data: Uint8Array, langData?: Uint8Array, limits?: { deadline?: number }) => Promise<PagesResult | null>) | null = null
try {
  parsePdfPages = (await import(EXTRACT_URL.href) as typeof import('./pdf-text-extract.js')).parsePdfPages
} catch {
  parsePdfPages = null
}

if (!parsePdfPages) {
  parentPort.postMessage({ unavailable: true })
} else {
  const wd = workerData as { data?: unknown; langData?: unknown; deadline?: unknown } | undefined
  const data = wd?.data instanceof Uint8Array ? wd.data : undefined
  const langData = wd?.langData instanceof Uint8Array ? wd.langData : undefined
  const deadline = typeof wd?.deadline === 'number' ? wd.deadline : undefined
  const result = data ? await parsePdfPages(data, langData, { deadline }) : null
  if (!result) {
    parentPort.postMessage({ text: null })
  } else if (result.blankPages.length > 0 && !langData && data) {
    // Some pages are scans and no OCR model was supplied: the host may fetch it and ask again,
    // so hand the (still intact) bytes back instead of making it keep a second copy of up to 10 MB.
    parentPort.postMessage({ ...result, data }, [data.buffer as ArrayBuffer])
  } else {
    parentPort.postMessage(result)
  }
}
