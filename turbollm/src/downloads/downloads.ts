// The model download manager's public module (spec 10 §5-6, §8): every caller imports the manager, its types and
// limits from here. The manager itself is split by reason to change across this folder (downloads-safety DLSF-RP-1).
// A manager made without seams gets the system's: HTTP through httpGet over node:http/https (never the global fetch,
// whose undici parser crashed the daemon on a server that closes the connection, see http-get.ts), the volume's free
// space, the system clock and console.warn.
import type { ConfigStore } from '../config/config'
import { SeamedDownloadManager } from './download-manager'
import { type DownloadSeams, systemSeams } from './download-seams'
import type { ExpandModel } from './enqueue-targets'
import { type DownloadGet, httpGet } from './http-get'

export { freeBytesAt } from './download-seams'
export type { DownloadClock, DownloadSeams, FreeSpace, Warn } from './download-seams'
export {
  DownloadError,
  MAX_FOLDER_FILES,
  MAX_TERMINAL_RECORDS,
  RESCAN_INTERVAL_MS,
  SINGLE_FILE_MODEL_RE,
} from './download-types'
export type { DownloadFailure, DownloadRecord, DownloadStatus, EnqueueInput, FileVersion, GroupFile, ProvenanceEntry, RowOptions } from './download-types'

/** The source of a manager made without one. Test seam only, while tests still use it (DLSF-RP-3 removes it). */
let downloadGet: DownloadGet = httpGet

/** Test seam: requests of managers made without their own source go to `get` instead. Returns the source it replaced,
 *  so a nested replacement restores the outer one when it stops (DLSF-C-103). */
export function setDownloadGetForTests(get: DownloadGet): DownloadGet {
  const replaced = downloadGet
  downloadGet = get
  return replaced
}

export class DownloadManager extends SeamedDownloadManager {
  constructor(
    store: ConfigStore,
    /** Called after a download completes so the model list picks up the new file. */
    onComplete: () => void,
    authHeaders: () => Record<string, string>,
    /** Expands a chosen HF GGUF into every concrete file to fetch (spec 10 §3), injected from the HfClient. */
    expand?: ExpandModel,
    /** What the manager reaches outside itself through; the system's where absent (DLSF-C-103). */
    seams: Partial<DownloadSeams> = {},
  ) {
    super(store, onComplete, authHeaders, expand, { ...systemSeams((url, init) => downloadGet(url, init)), ...seams })
  }
}
