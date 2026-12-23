// The download manager's public shapes and limits (spec 10 §5-6, media-generation/workflows R1, downloads-safety).
// Re-exported unchanged by downloads.ts, the module every caller imports.
import { DOWNLOAD_CONCURRENCY } from '../config/config-bounds'

export type DownloadStatus = 'queued' | 'downloading' | 'paused' | 'done' | 'error' | 'cancelled'

/** What a row was created with that decides how it ends (DLSF-C-101): recorded on the row and in the download list. */
export interface RowOptions {
  /** A file group enqueued together (`media-models:<mode>` for a media mode's default models); absent otherwise. */
  group?: string
  /** False for a file the model library does not list (a ComfyUI model): its finish requests no rescan. */
  rescan?: false
  /** `restart`: a source that reports another version on resume starts the file again from byte 0 instead of failing. */
  onSourceChange?: 'restart'
}

export interface DownloadRecord extends RowOptions {
  id: string
  /** Display name = the destination filename. */
  name: string
  /** Source HF repo ("owner/name"), or '' for a raw-URL import. */
  repo: string
  url: string
  dest: string
  total: number
  received: number
  status: DownloadStatus
  error: string | null
  /** Best-effort instantaneous bytes/sec, updated while downloading. */
  bytesPerSec: number
  /** HF LFS sha256 to verify against when known (spec 10 §5). */
  sha256?: string
  /** The server's strong validator (ETag, else Last-Modified) for the version of the file the .part holds, sent as
   *  If-Range on resume. */
  validator?: string
  /** What the reply the .part was started from said about its version: its ETag, weak or strong, and its
   *  Last-Modified. The change detector a 206 is checked against, kept apart from `validator` because If-Range may
   *  carry only a strong one, while a weak ETag or a date that differs still proves the file changed. Absent on a row
   *  from an older download list. */
  fileVersion?: FileVersion
  createdAt: string
  /** When the record became 'done' (ISO), set in the same tick that requests the rescan. A models list whose
   *  lastScanAt is later has scanned this file. */
  finishedAt?: string
  /** Why the row failed, as a code a client can translate; null or absent while it has not failed. */
  failure?: DownloadFailure | null
}

/** The failure codes of a row (media-generation/workflows R1): a dropped transfer, a wrong checksum, a full disk, a
 *  source that changed, anything else. */
export type DownloadFailure = 'network' | 'checksum' | 'insufficient_disk' | 'source_changed' | 'other'

/** One file of {@link DownloadManager.enqueueGroup}: where it comes from and goes, its size and its checksum. */
export interface GroupFile {
  name: string
  url: string
  dest: string
  bytes: number
  sha256: string
}

/** The ETag and Last-Modified a reply named, each only when it carried one. */
export interface FileVersion {
  etag?: string
  lastModified?: string
}

/** Which HF repo + file a local model came from, kept permanently (the download list drops completed rows), so
 *  Discover marks a quant "Downloaded" only for the repo it was pulled from. `filename` is the destination basename. */
export interface ProvenanceEntry {
  repo: string
  filename: string
  sha256?: string
  dest: string
  at: string
}

export interface EnqueueInput {
  repo?: string
  rfilename?: string
  url?: string
  size?: number
  sha256?: string
  /** Subdirectory under the primary model dir for the downloaded file (MLX and safetensors component files). */
  subdir?: string
  /** With `subdir`: the whole folder download this file is one request of, each file by where its own request puts
   *  it under the model dir (`<subdir>/<basename>`) and its size. The disk rule checks the total no live row holds. */
  folder?: { files: { path: string; size: number }[] }
  /** Drop any `mmproj`-flagged file the expansion would otherwise pull (onboarding's blessed-catalog downloads). */
  excludeMmproj?: boolean
}

/** A new row before it exists: where it comes from and goes, and the options it is made with. */
export interface RowTarget extends RowOptions {
  name: string
  repo: string
  url: string
  dest: string
  total: number
  sha256?: string
}

export class DownloadError extends Error {
  constructor(
    public code: string,
    message: string,
    /** Numbers a client shows with the code (`insufficient_disk`: `need` and `free` in bytes). */
    public params: Record<string, number> = {},
  ) {
    super(message)
    this.name = 'DownloadError'
  }
}

/** Files downloading at once when `downloadConcurrency` is unset (spec 10): the config default. */
export const DEFAULT_CONCURRENCY = DOWNLOAD_CONCURRENCY.default

/** While other files of a multi-file download are still in flight, a finished file's rescan of the model folders is
 *  held back this long (one rescan covers every file finished by then). The last file to settle rescans at once. */
export const RESCAN_INTERVAL_MS = 15_000

/** How many finished rows (done, cancelled) the manager keeps for the Downloads panel; past it the oldest go when the
 *  next row is created. Queued, downloading, paused and failed rows are never dropped. */
export const MAX_TERMINAL_RECORDS = 200

/** The most files a whole-folder download's `folder` may list. */
export const MAX_FOLDER_FILES = 4096

/** The model file formats that make sense as a standalone single-file download: a GGUF and a LiteRT-LM bundle each
 *  carry everything a load needs. Shared by the raw-URL and repo-file guards, the Turbo Link façade's file guard, and
 *  mirrored by web/src/lib/single-file-model.ts. */
export const SINGLE_FILE_MODEL_RE = /\.(gguf|litertlm)$/i

/** Statuses whose row still owns its .part (writing it, or able to resume from it). */
export const LIVE: readonly DownloadStatus[] = ['queued', 'downloading', 'paused']

/** The options a row carries into the download list and back: only those it has. */
export function rowOptionsOf(r: RowOptions): RowOptions {
  return {
    ...(r.group ? { group: r.group } : {}),
    ...(r.rescan === false ? { rescan: false as const } : {}),
    ...(r.onSourceChange ? { onSourceChange: r.onSourceChange } : {}),
  }
}
