// Host side of fetch_url's PDF OCR (GitHub #312): the English Tesseract model is downloaded once,
// on the first scanned document, and cached under the data dir. The worker that runs OCR never
// touches the network or disk (see pdf-text-extract.ts), so this runs on the daemon side and
// hands the bytes over.
//
// Model: tessdata_fast `eng` (about 4 MB, LSTM), pinned by SHA-256 so a tampered or truncated
// download is rejected and never cached. Offline, blocked or corrupt means no OCR for that call,
// reported as a static note; text-layer PDFs never reach this module.

import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defaultDataDir } from '../config/config.js'

export const OCR_LANG_URL = 'https://github.com/tesseract-ocr/tessdata_fast/raw/4.1.0/eng.traineddata'
export const OCR_LANG_SHA256 = '7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2'
const OCR_LANG_MAX_BYTES = 8 * 1024 * 1024
const OCR_LANG_DOWNLOAD_TIMEOUT_MS = 60_000

function sha256(b: Uint8Array): string {
  return createHash('sha256').update(b).digest('hex')
}

/** Cache folder: `<data dir>/ocr`. The daemon passes its own data dir (so a `--config` override is honoured); without one it is the default `~/.turbollm`. */
export function ocrCacheDir(dataDir?: string): string {
  return join(dataDir ?? defaultDataDir(), 'ocr')
}

let inflight: Promise<Uint8Array | null> | null = null

/** After a slow failed download, how long to wait before the next try. Without this, each scanned PDF on a network that
 *  drops the download waits for the same failure again. A model that appears in the cache is still read at once. */
const OCR_LANG_RETRY_AFTER_MS = 5 * 60_000
/** A failure that took at least this long is slow. A quicker one (offline, an HTTP error) can be tried again at once. */
const OCR_LANG_SLOW_FAILURE_MS = 5_000
/** When the last slow download failure for each cache folder happened. */
const failedAt = new Map<string, number>()

/** The English model bytes, from the cache when it verifies, else downloaded and cached once.
 *  A cached file that fails the hash is dropped and re-downloaded once. Never throws; null when
 *  the model is unavailable. Concurrent callers share one download. */
export function loadOcrLangData(opts?: { cacheDir?: string; fetchImpl?: typeof fetch }): Promise<Uint8Array | null> {
  if (inflight) return inflight.then((b) => (b ? new Uint8Array(b) : null))
  const run = (async () => {
    const dir = opts?.cacheDir ?? ocrCacheDir()
    const file = join(dir, 'eng.traineddata')
    try {
      const cached = new Uint8Array(await readFile(file))
      if (sha256(cached) === OCR_LANG_SHA256) return cached
      await rm(file, { force: true }) // corrupt cache: drop it and fetch a fresh copy
    } catch {
      /* no cache yet */
    }
    if (Date.now() - (failedAt.get(dir) ?? -Infinity) < OCR_LANG_RETRY_AFTER_MS) return null
    const startedAt = Date.now()
    const failed = () => {
      // A quick failure costs nothing to try again, so only a slow one is remembered.
      if (Date.now() - startedAt >= OCR_LANG_SLOW_FAILURE_MS) failedAt.set(dir, Date.now())
      return null
    }
    try {
      const res = await (opts?.fetchImpl ?? fetch)(OCR_LANG_URL, {
        signal: AbortSignal.timeout(OCR_LANG_DOWNLOAD_TIMEOUT_MS),
      })
      if (!res.ok) return failed()
      // Refuse an oversized body before reading it all.
      const declared = Number(res.headers.get('content-length'))
      if (Number.isFinite(declared) && declared > OCR_LANG_MAX_BYTES) return failed()
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (bytes.length === 0 || bytes.length > OCR_LANG_MAX_BYTES || sha256(bytes) !== OCR_LANG_SHA256) return failed()
      try {
        await mkdir(dir, { recursive: true })
        const tmp = `${file}.${process.pid}.tmp`
        await writeFile(tmp, bytes)
        await rename(tmp, file)
      } catch {
        /* a read-only data dir still lets this call OCR; it just downloads again next time */
      }
      return bytes
    } catch {
      return failed()
    }
  })()
  inflight = run
  const clear = () => {
    if (inflight === run) inflight = null
  }
  void run.then(clear, clear)
  return run.then((b) => (b ? new Uint8Array(b) : null))
}
