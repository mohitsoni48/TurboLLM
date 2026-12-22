// Download manager (spec 10 §5–6, §8). Streams model files from Hugging Face or an
// arbitrary HTTP(S) URL into the effective primaryModelDir, with single-connection
// resume (.part + Range), max 2 concurrent, disk-space pre-check, manifest
// persistence across daemon restarts, and a scan trigger on completion. Fail-safe:
// a failed job sets status='error' with a message and never crashes the daemon.
import { createHash, type Hash } from 'node:crypto'
import {
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ConfigStore } from '../config/config'
import { DOWNLOAD_CONCURRENCY } from '../config/config-bounds'
import { ggufCutShort } from '../native/gguf'
import type { HfModelFiles } from '../hf/hf'
import { httpGet, type DownloadGet } from './http-get'
import { emitInvalidation } from '../events/bus'
import { bytesNeeded, fitsOnDisk } from '../media/workflows/domain/start-guard'

export type DownloadStatus = 'queued' | 'downloading' | 'paused' | 'done' | 'error' | 'cancelled'

export interface DownloadRecord {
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
  /** The server's strong validator (ETag, else Last-Modified) for the version of the file the
   *  .part holds — sent as If-Range on resume. */
  validator?: string
  /** What the reply the .part was started from said about its version: its ETag, weak or strong,
   *  and its Last-Modified. The change detector a 206 is checked against, kept apart from
   *  `validator` because If-Range may carry only a strong one, while a weak ETag or a date that
   *  differs still proves the file changed. Absent on a row from an older manifest. */
  fileVersion?: FileVersion
  createdAt: string
  /** When the record became 'done' (ISO), set in the same tick that requests the rescan. A
   *  models list whose lastScanAt is later has scanned this file: the web stops waiting for it
   *  to get a row then (a deleted model, an orphaned mmproj never will). */
  finishedAt?: string
  /** A file group enqueued together (`media-models:<mode>` for a media mode's default models); absent otherwise. */
  group?: string
  /** False for a file the model library does not list (a ComfyUI model): its finish requests no rescan. */
  rescan?: false
  /** `restart`: a source that reports another version on resume starts the file again from byte 0 instead of failing. */
  onSourceChange?: 'restart'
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

/** Persisted manifest shape (spec 10 §5). Live runtime fields (controller, timers)
 *  are not persisted — restored jobs come back as 'paused'. */
interface ManifestEntry {
  id: string
  name: string
  repo: string
  url: string
  dest: string
  total: number
  sha256?: string
  validator?: string
  fileVersion?: FileVersion
  createdAt: string
  group?: string
  rescan?: false
  onSourceChange?: 'restart'
}

/** Download provenance: a record of which HF repo + file a local model came from,
 *  kept permanently (the manifest drops completed jobs). Lets the Discover UI mark a
 *  quant "Downloaded" only for the SPECIFIC repo it was pulled from — the identical
 *  model+quant from a different repo (a different requant, different sha256) is
 *  correctly shown as not-downloaded. Keyed primarily by sha256 (exact file
 *  identity), with (repo, filename) as the fallback when no hash is known.
 *  `filename` is the destination BASENAME — a repo listing that disambiguates
 *  same-named files by full path must basename its side before comparing. */
export interface ProvenanceEntry {
  repo: string
  filename: string
  sha256?: string
  dest: string
  at: string
}

/** Files downloading at once when `downloadConcurrency` is unset (spec 10): the config default, config-bounds.ts. */
const MAX_CONCURRENT = DOWNLOAD_CONCURRENCY.default
/** Resume prefixes read from disk at once: resuming many paused rows would otherwise open a read stream per row. */
const MAX_PREFIX_HASHES = 2

/** While other files of a multi-file download are still in flight, a finished file's rescan of the model folders is
 *  held back this long (one rescan covers every file finished by then). The last file to finish rescans at once. */
export const RESCAN_INTERVAL_MS = 15_000

/** How long a downloading row may receive no bytes before {@link DownloadManager.list} reads its
 *  speed as 0. The speed is measured over at least 500 ms as bytes arrive, so a few seconds of
 *  nothing is a stall, not a slow chunk. */
const SPEED_STALE_MS = 3000

/** What run() requests a model file with: {@link httpGet} over node:http/https, never the global
 *  fetch, whose undici parser crashed the daemon on a server that closes the connection (see
 *  http-get.ts). */
let downloadGet: DownloadGet = httpGet

/** Test seam: run()'s requests go to `get` instead (the download tests point it at their
 *  globalThis.fetch doubles). */
export function setDownloadGetForTests(get: DownloadGet): void {
  downloadGet = get
}

/** Statuses whose record still owns its .part (writing it, or able to resume from it) — the
 *  same set {@link DownloadManager.liveAt} treats as live. */
const LIVE: DownloadStatus[] = ['queued', 'downloading', 'paused']

/** How many finished rows (done, cancelled) the manager keeps for the Downloads panel. Past it the oldest
 *  go when the next row is created; a daemon up for weeks otherwise held every download it ever ran, and
 *  list()/pump() walked them all on every poll. Queued, downloading and paused rows are never dropped. */
export const MAX_TERMINAL_RECORDS = 200

/** The most files a whole-folder download's `folder` may list. The web sends a model folder's
 *  own files (a repo's root components, or one checkpoint's): tens, or a few hundred for the
 *  most heavily sharded models. Any caller that may write downloads chooses the list, so it is
 *  capped well above that instead of walked whatever its length. */
export const MAX_FOLDER_FILES = 4096

/** The model file formats that make sense as a STANDALONE single-file download: a GGUF
 *  and a LiteRT-LM bundle each carry everything a load needs (weights, tokenizer, and
 *  for multimodal models the encoders) inside one file, so one URL/rfilename is a
 *  complete model. Safetensors weights are deliberately NOT here — they only work as a
 *  directory of component files (config.json + tokenizer + shards), which the HF repo
 *  path downloads file-by-file under a subdir; a lone .safetensors would land in the
 *  library as a file no engine can load. Shared by the raw-URL and repo-file guards so
 *  the two never drift apart; also imported by the Turbo Link façade's file guard
 *  (link/link-routes.ts) for the same reason, and mirrored client-side by the web's
 *  web/src/lib/single-file-model.ts (parity-tested there against this definition). */
export const SINGLE_FILE_MODEL_RE = /\.(gguf|litertlm)$/i

export interface EnqueueInput {
  repo?: string
  rfilename?: string
  url?: string
  size?: number
  sha256?: string
  /** Subdirectory under the primary model dir for the downloaded file. Used for
   *  MLX models whose component files must all land in the same directory. */
  subdir?: string
  /** With `subdir`: the whole folder download this file is one request of (a safetensors
   *  repo or checkpoint, which the web UI queues file by file): every file of it, each by
   *  where its own request puts it under the model dir (`<subdir>/<basename>`) and its size.
   *  The free-disk check is against the total of those no live row already holds, rather
   *  than this file's size, as a split GGUF drops its live shards and checks the rest as one
   *  total: a folder too big for the disk has none of its files queued. */
  folder?: { files: { path: string; size: number }[] }
  /** Drop any `mmproj`-flagged file the expansion would otherwise pull alongside the chosen
   *  GGUF (spec 25 §5.4 / ADR-338 Decision 6: "never pull mmproj-*.gguf — pure added download
   *  before first token"). Onboarding's blessed-catalog downloads are the only caller that
   *  sets this; Discover's own manual picks are unaffected — a user who explicitly browses
   *  and downloads a vision model there is choosing that, unlike onboarding's automatic pick. */
  excludeMmproj?: boolean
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

export class DownloadManager {
  /** Every row, in creation order (a Map iterates in insertion order and rows are only ever added at the end, so
   *  list() needs no sort). */
  private records = new Map<string, DownloadRecord>()
  /** The rows that are or were live (queued/downloading/paused) at each dest, keyed by {@link destKey}: liveAt's
   *  lookup, which a 4096-file folder download made once per file against every row. A dest can have several (an
   *  errored row resumed next to a paused one), so each is a set. Rows are added where they become live (commit,
   *  resume, restore) and removed by {@link forget}; one that stopped being live is checked for at lookup. */
  private liveByDest = new Map<string, Set<DownloadRecord>>()
  private controllers = new Map<string, AbortController>()
  /** Each row's run() until it has returned, which is after its write stream has closed the
   *  .part (pipeline() settles only once every stream has): what {@link dropPart} waits on. */
  private runs = new Map<string, Promise<void>>()
  private manifestPath: string
  private provenancePath: string
  private provenanceList: ProvenanceEntry[] = []
  private nextSeq = 0
  /** When each row being streamed last received body bytes (Date.now()), for list()'s stall check. */
  private lastDataAt = new Map<string, number>()
  /** Each queued resume's .part prefix, hashed while the row waits (see {@link startPrefixHash}): `done` flips when the
   *  hash has settled, `hash` is null when it could not be taken (run() then hashes the prefix itself). */
  private prefixHashes = new Map<string, { done: boolean; bytes: number; hash: Hash | null }>()
  /** The held-back rescan of {@link requestRescan}, or null when none is pending. */
  private rescanTimer: ReturnType<typeof setTimeout> | null = null
  /** Set by {@link stop}: the daemon is stopping, so no run starts and an ended run leaves its row as it was. */
  private stopped = false

  /** Optional observer for a download's terminal outcome, wired in cli.ts to
   *  the `model_downloaded` event (spec 23 §4 — promoted out of
   *  `onboarding_step: model_download`). Separate from `onComplete`, which
   *  fires only on success and exists to trigger a rescan — reusing it would
   *  have made a failed download indistinguishable from one that never
   *  started. The error string is deliberately not passed: the only consumer
   *  may never send text. */
  onSettled?: (outcome: 'ok' | 'fail' | 'cancelled') => void

  /** Called after every row state change (each persist): media model downloads follow their rows through it. */
  onRowsChanged?: () => void

  private settle(outcome: 'ok' | 'fail' | 'cancelled'): void {
    try {
      this.onSettled?.(outcome)
    } catch {
      // Observers are advisory — they must not affect a download.
    }
  }

  constructor(
    private store: ConfigStore,
    /** Called after a download completes so the model list picks up the new file. */
    private onComplete: () => void,
    private authHeaders: () => Record<string, string>,
    /** Expand a chosen HF GGUF into every concrete file to fetch — all split shards +
     *  the shared mmproj projector, plus the model's repo-relative directory (spec 10 §3).
     *  Injected from the HfClient so the download layer stays decoupled from HF discovery.
     *  Absent under tests that don't exercise repo downloads → those take the single-file
     *  path instead. */
    private expand?: (repo: string, rfilename: string, rev?: string) => Promise<HfModelFiles>,
  ) {
    const dir = join(store.dir(), 'downloads')
    mkdirSync(dir, { recursive: true })
    this.manifestPath = join(dir, 'manifest.json')
    this.provenancePath = join(dir, 'provenance.json')
    this.restore()
    this.loadProvenance()
  }

  /** Permanent record of which repo+file each downloaded model came from (spec 10 §3).
   *  Consumed by the repo-detail route to mark a quant "Downloaded" for the exact repo
   *  it was pulled from. */
  provenance(): ProvenanceEntry[] {
    return [...this.provenanceList]
  }

  /** Active (downloading) job count — surfaced on GET /status. */
  activeCount(): number {
    let n = 0
    for (const r of this.records.values()) if (r.status === 'downloading') n++
    return n
  }

  list(): DownloadRecord[] {
    // bytesPerSec is only updated when bytes arrive, so a transfer that stalled kept reporting its
    // last speed (the web panel, the Android notification) until bytes flowed again. Read here,
    // where every caller gets the rows, rather than by a timer per row.
    const now = Date.now()
    for (const r of this.records.values()) {
      if (r.status === 'downloading' && r.bytesPerSec > 0 && now - (this.lastDataAt.get(r.id) ?? 0) >= SPEED_STALE_MS) {
        r.bytesPerSec = 0
      }
    }
    return [...this.records.values()]
  }

  /** Enqueue a download. Validates the target + disk space, persists, then kicks the
   *  queue. Returns every record created — a single file for a raw non-HF URL, or the
   *  whole model (all split shards + the shared mmproj) for an HF repo file. Throws
   *  DownloadError for caller-actionable failures (no dir set, bad URL, insufficient
   *  disk).
   *
   *  A file a live row (downloading, queued or paused) already holds gets no second row; that
   *  row is pushed to `held`, so a caller can follow it. Returning nothing for it alone left
   *  the caller nothing to show: onboarding's "Download this" of a model a restart had left
   *  paused set no download to wait for and froze on "Downloading", and Import from URL closed
   *  without a word. */
  async enqueue(input: EnqueueInput, held: DownloadRecord[] = []): Promise<DownloadRecord[]> {
    const dir = this.primaryDir()
    if (!dir) throw new DownloadError('no_model_dir', 'Add a model folder in Settings before downloading.')

    let repo = (input.repo ?? '').trim()
    const explicitSubdir = safeRelativeSubdir(input.subdir)
    let rfilename = (input.rfilename ?? '').trim()
    let rev = 'main'

    if (input.url) {
      const u = normalizeHfBlobUrl(input.url.trim())
      if (!/^https?:\/\//i.test(u)) throw new DownloadError('invalid_url', 'URL must start with http:// or https://.')
      // An HF resolve URL carries a repo + revision + file path — recover them so the
      // import gets the same subfolder + split-shard + mmproj handling as a Discover
      // download, and targets the exact revision the user linked (not always `main`).
      const hf = parseHfResolveUrl(u)
      if (hf) {
        repo = hf.repo
        rfilename = hf.rfilename
        rev = hf.rev
      } else {
        // A non-HF host: a single flat file — its repo structure is unknowable.
        const path = safePathname(u)
        if (!explicitSubdir && !SINGLE_FILE_MODEL_RE.test(path)) {
          throw new DownloadError('invalid_url', 'URL must point to a .gguf or .litertlm model file.')
        }
        const filename = basename(path)
        if (!explicitSubdir && !SINGLE_FILE_MODEL_RE.test(filename)) {
          throw new DownloadError('invalid_url', 'Could not derive a .gguf or .litertlm filename from that URL.')
        }
        const destDir = explicitSubdir ? join(dir, explicitSubdir) : dir
        assertInsideModelDir(dir, destDir)
        mkdirSync(destDir, { recursive: true })
        if ((input.size ?? 0) > 0) this.assertDisk(dir, input.size!)
        const dest = join(destDir, filename)
        const live = this.liveAt(dest)
        if (live) {
          // A raw URL lands flat in the folder, so the row holding that file can be another URL's that saves the same
          // file name (two hosts' ggml-model-q4_0.gguf). Answered as this one's, the page resumed it and the other
          // URL's model landed in the library. Only the same URL is this download; another is refused, holding
          // nothing. The message names no host: DownloadError text reaches remote callers, while `existing` carries
          // no URL.
          if (live.url !== u) {
            throw new DownloadError('download_in_progress', `Another download is already saving ${filename} in this folder. Discard it in Downloads, or wait for it to finish.`)
          }
          held.push(live)
          return []
        }
        return this.commit([{ name: filename, repo: '', url: u, dest, total: input.size ?? 0, sha256: input.sha256 }])
      }
    }

    // HF repos are always `owner/name` — reject anything that can't be one (also stops a
    // degenerate `repo` from sanitising to an empty subfolder that lands in the root).
    if (!repo.includes('/') || !rfilename) throw new DownloadError('invalid_request', 'repo and rfilename are required.')
    // A `..` segment — raw in a request body, or `..%2F` decoded out of a resolve URL — would
    // climb out of the model folder, both in the fetched path and in the destination the
    // expander's fallback derives from it.
    if (rfilename.split(/[\\/]/).includes('..')) {
      throw new DownloadError('invalid_request', 'The file path must not contain ".." segments.')
    }
    if (!explicitSubdir && !SINGLE_FILE_MODEL_RE.test(rfilename)) {
      throw new DownloadError('invalid_url', 'The file must be a .gguf or .litertlm model file.')
    }

    // Safetensors/MLX pass an explicit subdir and enqueue each component file themselves
    // — no expansion. Place it (single file) directly under that subdir.
    if (explicitSubdir || !this.expand) {
      if (Array.isArray(input.folder?.files) && input.folder.files.length > MAX_FOLDER_FILES) {
        throw new DownloadError('invalid_request', `A folder download may list at most ${MAX_FOLDER_FILES} files.`)
      }
      const filename = basename(rfilename)
      const destDir = join(dir, explicitSubdir || repoSubdir(repo))
      assertInsideModelDir(dir, destDir)
      mkdirSync(destDir, { recursive: true })
      const dest = join(destDir, filename)
      const live = this.liveAt(dest)
      if (live) {
        held.push(live)
        return []
      }
      // A whole-folder download's files each check what is left of the folder, not their own
      // size: checked one by one, three 18 GB shards on a disk with 30 GB free all passed
      // (19.8 GB each) and the folder could never finish. Never less than this file's own size.
      const need = Math.max(input.size ?? 0, this.folderToFetch(dir, input.folder))
      if (need > 0) this.assertDisk(dir, need)
      return this.commit([
        { name: filename, repo, url: hfResolveUrl(repo, rev, rfilename), dest, total: input.size ?? 0, sha256: input.sha256 },
      ])
    }

    // Expand a single-file model into every concrete file to fetch. GGUF: all split
    // shards + the shared mmproj projector, each model in its own
    // <owner>/<repo>/<repo-subdir> folder (mirrors HF's layout and the primary library's
    // structure), so a model's shards + mmproj sit together for the scanner to group and
    // two quants that share a shard basename never collide. A .litertlm bundle is one
    // self-contained file with no siblings to group (handled inside the expander).
    const { dir: modelDir, files, commit } = await this.expand(repo, rfilename, rev)
    // The expander's dir is HF-derived (or, on its fallbacks, the caller's own rfilename) —
    // sanitised like the repo id so it can never leave the model folder.
    const destDir = join(dir, repoSubdir(repo), repoSubdir(modelDir))
    assertInsideModelDir(dir, destDir)
    mkdirSync(destDir, { recursive: true })

    const targets = files
      .map((f) => ({ f, dest: join(destDir, basename(f.rfilename)) }))
      .filter(({ f }) => !(input.excludeMmproj && f.mmproj))
      .filter(({ f, dest }) => {
        // An in-flight/queued job already owns this exact file — never enqueue a second
        // writer for the same .part (double-click, or two quants sharing one mmproj).
        const live = this.liveAt(dest)
        if (live) {
          held.push(live)
          return false
        }
        // A shared mmproj already on disk: keep it only if it looks incomplete (size
        // known and mismatched) — otherwise adding a second quant shouldn't re-pull it.
        if (f.mmproj && existsSync(dest)) {
          if (f.size <= 0) return false
          try {
            return statSync(dest).size !== f.size
          } catch {
            return true
          }
        }
        return true
      })
    if (targets.length === 0) return []

    const totalBytes = targets.reduce((s, { f }) => s + (f.size || 0), 0)
    if (totalBytes > 0) this.assertDisk(dir, totalBytes)

    return this.commit(
      targets.map(({ f, dest }) => ({
        name: basename(f.rfilename),
        repo,
        // From the commit the expander read the files at (sizes, sha256s), not the branch: a
        // Resume after the repo moved on then still gets the bytes it started.
        url: hfResolveUrl(repo, commit ?? rev, f.rfilename),
        dest,
        total: f.size || 0,
        sha256: f.sha256,
      })),
    )
  }

  /** The queued/downloading/paused record that already targets this dest (as the file
   *  system compares names, {@link sameDest}), if any — the guard against two concurrent writers
   *  corrupting one file. Terminal records (done/cancelled/error) don't block a fresh attempt. */
  /** Enqueue a group of files into `root`, a folder outside the model folders (ComfyUI's `models/`): every dest must
   *  be inside it, a dest a live row already holds gets no second row, and the files still to fetch are checked once,
   *  together, against the disk rule, so a refusal creates no row. Their rows carry the group, request no library
   *  rescan when they finish and restart from byte 0 when their source changes. Returns the rows created. */
  enqueueGroup(input: { root: string; group: string; files: readonly GroupFile[] }): DownloadRecord[] {
    const wanted = input.files.filter((file) => this.liveAt(file.dest) === undefined)
    if (wanted.length === 0) return []
    for (const file of wanted) assertInsideModelDir(input.root, dirname(file.dest))
    this.assertDisk(input.root, wanted.reduce((sum, file) => sum + file.bytes, 0))
    for (const file of wanted) mkdirSync(dirname(file.dest), { recursive: true })
    const created = this.commit(wanted.map((file) => ({ name: file.name, repo: '', url: file.url, dest: file.dest, total: file.bytes, sha256: file.sha256 })))
    for (const rec of created) Object.assign(rec, { group: input.group, rescan: false, onSourceChange: 'restart' } satisfies Partial<DownloadRecord>)
    this.persist()
    return created
  }

  private liveAt(dest: string): DownloadRecord | undefined {
    for (const r of this.liveByDest.get(destKey(dest)) ?? []) {
      if (LIVE.includes(r.status) && sameDest(r.dest, dest)) return r
    }
    return undefined
  }

  /** Record `rec` as holding its dest (see {@link liveByDest}). */
  private indexLive(rec: DownloadRecord): void {
    const key = destKey(rec.dest)
    const rows = this.liveByDest.get(key)
    if (rows) rows.add(rec)
    else this.liveByDest.set(key, new Set([rec]))
  }

  /** Drop the oldest done and cancelled rows beyond {@link MAX_TERMINAL_RECORDS}. An errored row stays: it still
   *  owns a .part that resume() can continue and that forget() would orphan on disk. */
  private trimTerminal(): void {
    const droppable = (r: DownloadRecord) => r.status === 'done' || r.status === 'cancelled'
    let excess = -MAX_TERMINAL_RECORDS
    for (const r of this.records.values()) if (droppable(r)) excess++
    if (excess <= 0) return
    for (const r of this.records.values()) {
      if (excess === 0) break
      if (!droppable(r)) continue
      this.forget(r)
      excess--
    }
  }

  /** What is left to fetch of the whole-folder download `folder` names: the total of its files
   *  that no live row already holds. Their own requests add nothing (liveAt), as the GGUF
   *  path drops its live shards before totalling them. Counted whole, a folder clicked again
   *  while some of its files are still downloading would be checked as if every byte were
   *  still to come: of three 10 GB shards with 1 and 3 still writing and 20 GB free, shard 2
   *  (errored) refused as needing ~33 GB. Matched file by file, never by the folder's path: a
   *  root checkpoint's folder is the repo's own, with every nested checkpoint inside it, yet
   *  its files are only the root's, so a nested one still downloading holds none of them.
   *  0 without one.
   *
   *  The live dests are collected once, keyed as {@link sameDest} compares them (exactly, or
   *  lowercased where the record's dest {@link foldsCase}), so each file is a lookup: calling
   *  liveAt per file scanned every record for every file, and one request listing 20000
   *  files against 2000 rows held the daemon's event loop for nearly 3 s. */
  private folderToFetch(dir: string, folder: EnqueueInput['folder']): number {
    const files = folder?.files
    if (!Array.isArray(files)) return 0
    const exact = new Set<string>()
    const folded = new Set<string>()
    for (const r of this.records.values()) {
      if (!LIVE.includes(r.status)) continue
      if (foldsCase(r.dest)) folded.add(r.dest.toLowerCase())
      else exact.add(r.dest)
    }
    let need = 0
    for (const f of files) {
      if (typeof f?.path !== 'string' || typeof f.size !== 'number' || !Number.isFinite(f.size) || f.size <= 0) continue
      const dest = join(dir, safeRelativeSubdir(f.path))
      if (!exact.has(dest) && !folded.has(dest.toLowerCase())) need += f.size
    }
    return need
  }

  /** True when ANOTHER record with one of `statuses` targets this record's dest. liveAt
   *  lets a fresh enqueue through while an errored row for the same file remains, so two rows
   *  can share one .part: the stale row must neither delete it under the live one (cancel /
   *  remove) nor start a second writer on it (resume). */
  private sharesDest(rec: DownloadRecord, statuses: DownloadStatus[]): boolean {
    for (const r of this.records.values()) {
      if (r.id !== rec.id && sameDest(r.dest, rec.dest) && statuses.includes(r.status)) return true
    }
    return false
  }

  /** Materialise queued records from resolved targets, persist once, and kick the queue. */
  private commit(
    targets: Array<{ name: string; repo: string; url: string; dest: string; total: number; sha256?: string }>,
  ): DownloadRecord[] {
    const created: DownloadRecord[] = []
    for (const t of targets) {
      const id = `dl-${Date.now().toString(36)}-${(this.nextSeq++).toString(36)}`
      const carried = this.takeOverPart(t)
      const rec: DownloadRecord = {
        id,
        name: t.name,
        repo: t.repo,
        // The errored rows' URL when their .part is taken over at another commit of the repo.
        url: carried?.url ?? t.url,
        dest: t.dest,
        total: carried?.total ?? t.total,
        received: 0,
        status: 'queued',
        error: null,
        bytesPerSec: 0,
        sha256: t.sha256,
        validator: carried?.validator,
        fileVersion: carried?.fileVersion,
        createdAt: new Date().toISOString(),
      }
      this.records.set(id, rec)
      this.indexLive(rec)
      created.push(rec)
    }
    this.trimTerminal()
    this.persist()
    this.pump()
    return created
  }

  /** What a new row for `t` may take over from a .part already on disk, or undefined after
   *  removing it. run() resumes any .part it finds, and a new row (the URL imported again, or a
   *  repo file downloaded again, while the failed attempt's row is still errored) had no
   *  validator or full length of its own: its bare Range took any 206, so a file changed
   *  upstream since the failure was spliced onto the old prefix and marked done. The .part is
   *  kept only under the checks Resume of the errored row would apply: every errored row for
   *  this file (one of them wrote it; no live row does, or the caller would not be here) has
   *  one URL and one strong validator, which the new row sends as If-Range and checks the 206
   *  against, with their full length when the new row knows none or the same one, and their
   *  fileVersion, which the new row checks the 206 against too: given the validator alone, a 206
   *  of a changed file that carried only its Last-Modified, where the .part was written under an
   *  ETag and a date, said nothing to it and was spliced. And only when the new row has no
   *  sha256, or the one they have: a .part written for another hash holds another version of the
   *  file than the new row wants, and one written for none (a repo file queued while its listing
   *  could not be read) a version its hash may not name, which could only be refused at its first
   *  206 or fail the checksum. Their URL is the new row's, or, for a Hugging Face file whose
   *  sha256 is the new row's, the same file of the repo at another revision: a repo row names the
   *  commit its branch was at when it was queued, so after any new commit to the repo (a README
   *  edit, another quant) the same file downloaded again from Discover names another URL for the
   *  same bytes, which would otherwise cost it the .part. The new row then fetches from their
   *  URL, as their Resume would. Anything else (no validator, another URL or sha256, rows that
   *  disagree, an orphan .part with no row) says nothing about which bytes the .part holds, or
   *  says they are not the new row's, so the new row starts from byte 0. Decided here, not in
   *  run(): a row left queued behind the concurrency cap comes back from a restart as paused and
   *  is resumed from whatever .part it finds. */
  private takeOverPart(t: {
    url: string
    dest: string
    total: number
    sha256?: string
  }): { url: string; validator: string; fileVersion?: FileVersion; total: number } | undefined {
    const part = `${t.dest}.part`
    if (!existsSync(part)) return undefined
    const errored = [...this.records.values()].filter((r) => r.status === 'error' && sameDest(r.dest, t.dest))
    const first = errored[0]
    if (
      first?.validator !== undefined &&
      (first.url === t.url || (t.sha256 !== undefined && first.sha256 === t.sha256 && sameHfFile(first.url, t.url))) &&
      errored.every(
        (r) =>
          r.url === first.url &&
          r.validator === first.validator &&
          r.total === first.total &&
          sameFileVersion(r.fileVersion, first.fileVersion) &&
          (t.sha256 === undefined || r.sha256 === t.sha256),
      ) &&
      (t.total <= 0 || first.total <= 0 || t.total === first.total)
    ) {
      return {
        url: first.url,
        validator: first.validator,
        fileVersion: first.fileVersion,
        total: t.total > 0 ? t.total : first.total,
      }
    }
    rmSync(part, { force: true })
    for (const r of errored) r.received = 0 // their Resume starts from byte 0 now too
    return undefined
  }

  /** Cancel an in-flight or queued job: abort the stream, delete the .part, mark
   *  cancelled. Keeps the record so the UI can show + clear it. */
  cancel(id: string): boolean {
    const rec = this.records.get(id)
    if (!rec) return false
    this.controllers.get(id)?.abort()
    this.controllers.delete(id)
    this.prefixHashes.delete(id)
    if (rec.status !== 'done') {
      rec.status = 'cancelled'
      rec.bytesPerSec = 0
      this.dropPart(rec)
    }
    this.persist()
    this.pump()
    return true
  }

  /** Pause a downloading or queued job: stop its transfer but keep the .part, the validator and
   *  the full length, so {@link resume} continues it with Range + If-Range, as it continues a
   *  row a restart brought back paused (a paused row stays in the manifest and restore() brings
   *  it back paused). A queued row becomes paused without starting. Until this existed the only
   *  way to stop a download was Cancel, which deletes the .part: a phone on metered data could
   *  only throw away the gigabytes it already had. False when there is no downloading or queued
   *  row with that id.
   *
   *  The aborted run() keeps the .part open until its last write has landed and the file is
   *  closed. Its controller stays until then (run() drops it), and pump() starts no run for a
   *  row that still has one, so a Resume pressed at once, here or from another client, starts
   *  the next writer only after that one has closed the file. */
  pause(id: string): boolean {
    const rec = this.records.get(id)
    if (!rec || (rec.status !== 'downloading' && rec.status !== 'queued')) return false
    // Set before the abort, so the run() it ends sees a paused row, not a cancelled one.
    rec.status = 'paused'
    rec.bytesPerSec = 0
    this.controllers.get(id)?.abort()
    this.persist()
    this.pump() // its slot is free for the next queued row
    return true
  }

  /** Pause every downloading and queued job at once, for a Settings restart: each keeps its .part,
   *  as {@link pause} keeps one, which is how the next start brings it back anyway (restore()), and
   *  nothing queued starts in its place. Resolves once every transfer it stopped has closed its
   *  .part. A restart from a terminal keeps the old process alive as its replacement's keeper
   *  (cli.ts becomeKeeper): left running, its downloads went on writing the .part files the
   *  replacement shows paused and resumes (onboarding does at once), two writers on one file. */
  pauseAll(): Promise<void> {
    let changed = false
    for (const rec of this.records.values()) {
      if (rec.status !== 'downloading' && rec.status !== 'queued') continue
      // Set before the abort, as pause() does, so the run() it ends sees a paused row.
      rec.status = 'paused'
      rec.bytesPerSec = 0
      changed = true
      this.controllers.get(rec.id)?.abort()
    }
    if (changed) this.persist()
    return this.runsEnded()
  }

  /** Stop every transfer for a daemon stop: nothing starts from here on, and each run is aborted. Resolves once every
   *  run has returned, which is after its body read was aborted and its write stream closed the .part (pipeline()
   *  settles only once every stream has). A row a run leaves keeps the status the manifest has for it, which
   *  restore() brings back paused. An in-process restart boots the next manager on the same folder as soon as the
   *  stop resolves: a writer still running there appended to the .part the next manager resumed from, so the resumed
   *  file failed its checksum (SF-50). */
  stop(): Promise<void> {
    this.stopped = true
    for (const controller of this.controllers.values()) controller.abort()
    return this.runsEnded()
  }

  /** True when stop() ended a run: its row stays as the manifest has it, not cancelled, and restore() brings it back
   *  paused. */
  private endedByStop(error: unknown): boolean {
    return this.stopped && error instanceof Error && error.name === 'AbortError'
  }

  /** Resolves once every run started so far has returned, a run of a row paused or cancelled earlier included: its
   *  aborted stream may still be closing the .part. */
  private runsEnded(): Promise<void> {
    const ending = [...this.runs.values()].map((run) => run.then(() => undefined, () => undefined))
    return Promise.all(ending).then(() => undefined)
  }

  /** Resume a paused or errored job (spec 10 §5): re-queue it so pump() picks it back
   *  up. run() already resumes from the .part file's byte offset via a Range request —
   *  this just flips the status so the queue actually starts it again. A restart-
   *  restored or paused job stays 'paused' with no automatic way back to 'downloading'
   *  until this is called. False when there is no paused or errored row with that id; throws
   *  DownloadError('download_in_progress') when the row exists but cannot start. */
  resume(id: string): boolean {
    const rec = this.records.get(id)
    if (!rec || (rec.status !== 'paused' && rec.status !== 'error')) return false
    // Another row is already (about to be) writing this .part — a second writer would interleave.
    if (this.sharesDest(rec, ['queued', 'downloading'])) {
      throw new DownloadError('download_in_progress', 'Another download is already writing this file.')
    }
    // Its unwritten bytes were claimed by nobody while it was paused: they must still fit beside the live rows.
    this.assertDisk(dirname(rec.dest), Math.max(0, rec.total - rec.received), rec)
    rec.status = 'queued'
    rec.error = null
    rec.failure = null
    this.indexLive(rec)
    this.persist()
    this.pump()
    return true
  }

  /** Remove a record entirely (and any lingering .part). */
  remove(id: string): boolean {
    const rec = this.records.get(id)
    if (!rec) return false
    this.controllers.get(id)?.abort()
    this.controllers.delete(id)
    if (rec.status !== 'done') this.dropPart(rec)
    this.forget(rec)
    this.persist()
    this.pump()
    return true
  }

  /** Drop a row and what indexes it. */
  private forget(rec: DownloadRecord): void {
    this.records.delete(rec.id)
    this.lastDataAt.delete(rec.id)
    this.prefixHashes.delete(rec.id)
    const key = destKey(rec.dest)
    const rows = this.liveByDest.get(key)
    if (rows?.delete(rec) && rows.size === 0) this.liveByDest.delete(key)
  }

  /** Delete the .part of a row being cancelled or removed, unless another live row holds the
   *  same file: at once, and again once the row's run(), if one is still ending, has returned.
   *  At once alone left an empty .part behind when the aborted run() had not opened it yet: the
   *  open waits in libuv's thread pool, which other file work (a resume hashing its prefix, a
   *  model scan) can keep busy, so the .part did not exist when it was deleted, and the
   *  destroyed write stream then created it and closed it empty, under a row that read cancelled
   *  (or no row at all) until the next import of that file. At once still keeps a run() that has
   *  yet to move the .part into place (its 416 path awaits before finish()) from finishing a
   *  cancelled row. The caller sets the row's status at once either way. */
  private dropPart(rec: DownloadRecord): void {
    const drop = (): void => {
      if (!this.sharesDest(rec, LIVE)) rmSync(`${rec.dest}.part`, { force: true })
    }
    drop()
    const run = this.runs.get(rec.id)
    if (!run) return
    const later = (): void => {
      try {
        drop()
      } catch {
        // Best effort, as nothing awaits it: the next import of this file replaces the .part.
      }
    }
    void run.then(later, later)
  }

  // ── internals ──────────────────────────────────────────────────────────────

  /** Effective primary download dir (spec 01 §3, ADR-035): the configured primary
   *  when still valid, else the first modelDir; '' when none configured. Mirrors
   *  the /modeldirs endpoint's resolution. */
  private primaryDir(): string {
    const cfg = this.store.snapshot()
    return cfg.primaryModelDir && cfg.modelDirs.includes(cfg.primaryModelDir)
      ? cfg.primaryModelDir
      : (cfg.modelDirs[0] ?? '')
  }

  /** Disk-space guard (spec 10 §6, media-generation/workflows MGWF-C-022, SB-9, SB-10): the free space of the volume
   *  must hold the bytes still to write of every unfinished download on it (queued, downloading, paused, and failed
   *  with a partial file) plus `size`, times the margin, which applies to the sum. `self` is the row being checked at
   *  run start or resume, counted through `size` only. A free space that cannot be read refuses: the guard exists so
   *  a download never fills the disk holding the config and the SQLite database. */
  private assertDisk(dir: string, size: number, self?: DownloadRecord): void {
    const free = freeBytesAt(dir)
    const toWrite = this.unwrittenOnVolume(dir, self) + size
    if (free !== null && fitsOnDisk(free, toWrite)) return
    const need = bytesNeeded(toWrite)
    if (free === null) console.warn(`[downloads] the free space at ${dir} cannot be read; the download is refused`)
    const message =
      free === null
        ? 'The free disk space at the destination cannot be read.'
        : `Not enough free disk space: need ~${gb(need)} GB, only ${gb(Math.max(0, free))} GB free.`
    throw new DownloadError('insufficient_disk', message, { need, free: free ?? 0 })
  }

  /** What the unfinished rows other than `self` still have to write to the volume holding `dir`: queued, downloading
   *  and paused rows, and errored rows that kept a partial file (their Resume writes the rest). */
  private unwrittenOnVolume(dir: string, self?: DownloadRecord): number {
    const volume = volumeOf(dir)
    const volumes = new Map<string, string>() // per folder: a 4096-file folder has a few folders, not 4096 stats
    let bytes = 0
    for (const r of this.records.values()) {
      const remaining = r === self ? 0 : remainingOf(r)
      if (remaining === 0) continue
      const folder = dirname(r.dest)
      let v = volumes.get(folder)
      if (v === undefined) volumes.set(folder, (v = volumeOf(folder)))
      if (v === volume) bytes += remaining
    }
    return bytes
  }

  /** Files downloading at once: `downloadConcurrency` (config-bounds.ts), read per pump so a changed value applies to the next start. */
  private maxConcurrent(): number {
    const n = this.store.read().downloadConcurrency
    return typeof n === 'number' && Number.isInteger(n) && n >= DOWNLOAD_CONCURRENCY.min && n <= DOWNLOAD_CONCURRENCY.max
      ? n
      : MAX_CONCURRENT
  }

  /** Start queued jobs up to the concurrency cap. */
  private pump(): void {
    if (this.stopped) return
    const cap = this.maxConcurrent()
    if (this.activeCount() >= cap) return
    for (const rec of this.records.values()) {
      if (this.activeCount() >= cap) break
      // Not while a run of this row is still ending (paused, then resumed before its aborted
      // stream closed the .part): two runs would append to one file. That run's own pump()
      // starts it once it has ended.
      if (rec.status === 'queued' && !this.controllers.has(rec.id)) {
        // A resume's checksum covers the prefix already on disk: hashed first, while the row waits, so a large .part
        // is not read while holding a slot. The row is picked up again when the hash settles.
        if (this.startPrefixHash(rec)) continue
        const run = this.run(rec)
        this.runs.set(rec.id, run)
        const ended = (): void => {
          if (this.runs.get(rec.id) === run) this.runs.delete(rec.id) // not a run started since
        }
        void run.then(ended, ended)
      }
    }
  }

  /** True while `rec`'s .part prefix is still being hashed (started here on the first call) and the row must wait: only a
   *  row with a sha256 and a non-empty .part has one. It hashes the first `bytes` of a file nothing writes while its row
   *  is queued; run() uses the hash only when the .part is still exactly that long. */
  private startPrefixHash(rec: DownloadRecord): boolean {
    if (!rec.sha256) return false
    const known = this.prefixHashes.get(rec.id)
    if (known) return !known.done
    if (this.hashingCount() >= MAX_PREFIX_HASHES) return true // waits its turn; the hash that ends pumps again
    const part = `${rec.dest}.part`
    let bytes = 0
    try {
      bytes = statSync(part).size
    } catch {
      return false
    }
    if (bytes === 0) return false
    const entry = { done: false, bytes, hash: null as Hash | null }
    this.prefixHashes.set(rec.id, entry)
    const hash = createHash('sha256')
    void (async () => {
      try {
        for await (const chunk of createReadStream(part, { end: bytes - 1 })) hash.update(chunk as Buffer)
        entry.hash = hash
      } catch {
        /* unreadable now: run() hashes (and reports) it itself */
      }
      entry.done = true
      this.pump()
    })()
    return true
  }

  private hashingCount(): number {
    let n = 0
    for (const h of this.prefixHashes.values()) if (!h.done) n++
    return n
  }

  private async run(rec: DownloadRecord): Promise<void> {
    rec.status = 'downloading'
    rec.error = null
    rec.failure = null
    const ac = new AbortController()
    this.controllers.set(rec.id, ac)
    const part = `${rec.dest}.part`

    try {
      // Resume from an existing .part via a Range request (spec 10 §5).
      let startAt = 0
      if (existsSync(part)) {
        try {
          startAt = statSync(part).size
        } catch {
          startAt = 0
        }
      }
      rec.received = startAt
      // The disk rule when a file starts, resumes or is retried (MGWF-C-022.4): its remaining bytes beside every other
      // unfinished download on the volume, before anything is requested.
      if (rec.total > 0) this.assertDisk(dirname(part), Math.max(0, rec.total - startAt), rec)

      // sha256 covers the whole file, so a resume first hashes the prefix already in the .part
      // (streamed, never buffered whole): a stale or corrupt prefix then fails the checksum
      // instead of being spliced onto the new bytes and accepted as done. Done BEFORE the
      // request so a large prefix never holds an open response idle.
      const prefix = this.prefixHashes.get(rec.id)
      this.prefixHashes.delete(rec.id)
      let hash = rec.sha256 ? createHash('sha256') : null
      if (hash && prefix?.hash && prefix.bytes === startAt) hash = prefix.hash // hashed while the row was queued
      else if (hash && startAt > 0) {
        for await (const chunk of createReadStream(part, { end: startAt - 1 })) {
          if (ac.signal.aborted) break // cancelled mid-hash: the GET below rejects with AbortError
          hash.update(chunk as Buffer)
        }
      }

      const headers: Record<string, string> = { ...this.authHeaders() }
      // The HF token is for Hugging Face alone: a raw-URL import can name any host, even over
      // plain http://, so only a request to the HF origin may carry it.
      if (!isHfOrigin(rec.url)) delete headers.Authorization
      if (startAt > 0) {
        headers.Range = `bytes=${startAt}-`
        // Only the rest of the SAME file: a server whose file changed since the .part was
        // written answers 200 with the whole new file, which the "ignored Range" path below
        // restarts from, instead of a 206 tail spliced onto the old prefix. A raw URL usually
        // has no sha256 to catch that splice.
        if (rec.validator) headers['If-Range'] = rec.validator
      }

      let res = await downloadGet(rec.url, { headers, signal: ac.signal })
      // A 416 to a resume: the .part is as long as the server's file or longer, so no byte of
      // `bytes=<.part size>-` exists (the file shrank on the server while paused, or the daemon
      // died after the last write but before the rename below). Thrown as a plain HTTP error with
      // the .part kept, every later Resume asked for the same range and got the same 416. A .part
      // that passes the same size and sha256 checks as a finished stream IS the file: finish it.
      // Anything else is dropped and fetched again from byte 0, once, without Range or If-Range;
      // a 416 to that request fails below like any other HTTP error, with no .part left behind.
      if (res.status === 416 && startAt > 0) {
        await res.body?.cancel().catch(() => {})
        if (hash && (rec.total <= 0 || startAt === rec.total) && hash.digest('hex') === rec.sha256) {
          this.finish(rec, part)
          return
        }
        rmSync(part, { force: true })
        startAt = 0
        rec.received = 0
        // The row's total is the length of the file the .part was written against, which this 416
        // says the server may no longer hold. Kept, a restart whose 200 has no Content-Length was
        // size-checked against it and failed "size did not match", removing the .part, and every
        // later Resume did the same. A 416 names the current length as `bytes */N` (RFC 9110
        // §15.5.17); without one it is unknown until the reply says it. Persisted at once: the
        // persist below runs only when the reply brings a validator or length other than the row's,
        // so a daemon killed during a restart that brings neither came back with the old length.
        rec.total = unsatisfiedRangeLength(res.headers.get('content-range'))
        this.persist()
        if (hash) hash = createHash('sha256')
        delete headers.Range
        delete headers['If-Range']
        res = await downloadGet(rec.url, { headers, signal: ac.signal })
      }
      if (res.status === 401) throw new DownloadError('hf_unauthorized', 'Your Hugging Face token was rejected.')
      if (res.status === 403) throw new DownloadError('hf_gated', 'This repository is gated — accept its license and add your token.')
      if (!res.ok && res.status !== 206) throw new DownloadError('download_failed', `Download failed (HTTP ${res.status}).`)
      if (!res.body) throw new DownloadError('download_failed', 'Empty response body.')

      // A row with a sha256 can only ever finish as the version of the file that hash names: the
      // one its first reply came from (fileVersion is this row's first reply's, or that of the
      // errored row whose .part it took over, which takeOverPart carries only between rows of one
      // sha256). A reply that names another version, 200 or 206, resumed or not, can never pass
      // the checksum. Taken as a restart, every Resume downloaded the whole new file and failed
      // "Checksum failed — the downloaded file was corrupt.", blaming the transfer for a file that
      // changed on the server (a repo updated on its branch while the download was paused).
      // Refused before its body is read, with the .part, which holds the old version, removed;
      // the row keeps its fileVersion, so a later Resume is refused the same way at once. A row
      // restored from an older manifest has no fileVersion to compare: the first reply it accepts
      // gives it one, the new file's when the file changed, and it still fails the checksum on
      // each Resume that downloads that file, as before. Seeded from the stored validator, it would
      // be stopped, but so would every Resume of an unchanged one whose CDN tag changed (a move to
      // another storage backend). Not for a row fetched from a Hugging Face commit: a commit's
      // bytes never change, so another ETag there (the CDN's own, after the file moved to another
      // storage backend) says nothing about them, and this would stop that row with a false
      // message on every Resume. Its 206 under another ETag is still refused by the checks below,
      // and the 200 after that is checked by the sha256.
      if (
        rec.sha256 &&
        rec.fileVersion !== undefined &&
        !isHfCommitUrl(rec.url) &&
        versionChanged(rec.fileVersion, res.headers)
      ) {
        await res.body.cancel().catch(() => {})
        rmSync(part, { force: true })
        rec.received = 0
        if (rec.onSourceChange === 'restart') {
          // A media model row restarts from byte 0 on the new version (MGWF-C-025.3): its checksum decides at the end.
          rec.fileVersion = undefined
          rec.validator = undefined
          this.persist()
          this.controllers.delete(rec.id)
          return this.run(rec)
        }
        throw new DownloadError(
          'file_changed',
          `The file changed on the server since this download started. ${rec.repo ? 'Download it again from Discover.' : 'Import it again.'}`,
        )
      }

      // A 200 (not 206) means the server ignored Range → restart from scratch.
      const resuming = res.status === 206
      if (!resuming && startAt > 0) {
        rmSync(part, { force: true })
        startAt = 0
        rec.received = 0
        if (hash) hash = createHash('sha256') // the hashed prefix is gone with the .part
      }
      // A server that ignores If-Range (Hugging Face's own CDN does), or a row with no validator
      // to send, can still return another file's tail as a 206. It shows when the 206 names
      // another strong validator than the one the .part was written under, another ETag (weak or
      // strong) or Last-Modified than the reply the .part was started from (fileVersion), or when
      // its Content-Range starts elsewhere, stops before the end of the file or names another full
      // length. The fileVersion check is the one that sees a same-length file replaced in place on
      // a server that sends a weak ETag and a date (Express, serve-static: no If-Range can be
      // sent, so its 206 of the new file was spliced onto the old prefix and marked done), and a
      // 206 that carries only a date where the .part was written under an ETag. Checked before
      // rec.total is overwritten with this reply's length, which would make the size check below
      // pass for any splice or truncation.
      const got = strongValidator(res.headers)
      if (
        resuming &&
        ((rec.validator !== undefined && validatorChanged(rec.validator, res.headers)) ||
          (rec.fileVersion !== undefined && versionChanged(rec.fileVersion, res.headers)) ||
          !rangeContinues(res.headers.get('content-range'), startAt, rec.total))
      ) {
        await res.body.cancel().catch(() => {})
        rmSync(part, { force: true })
        rec.received = 0
        if (rec.onSourceChange === 'restart') {
          rec.fileVersion = undefined
          rec.validator = undefined
          this.persist()
          this.controllers.delete(rec.id)
          return this.run(rec)
        }
        throw new DownloadError(
          'download_failed',
          "The server's reply does not continue the partial file (the file may have changed on the server since this download started). Removed the partial file: resume to download it again.",
        )
      }

      const clen = Number(res.headers.get('content-length') ?? 0)
      // A 206 names the full length itself; offset + content-length would take a body shorter
      // than its own Content-Range for the whole file.
      const rangeFull = resuming ? contentRangeFull(res.headers.get('content-range')) : 0
      const total = rangeFull > 0 ? rangeFull : clen > 0 ? (resuming ? startAt + clen : clen) : rec.total
      // Remember which version of the file the .part now holds (for If-Range and the checks
      // above) and its full length (for the Content-Range check), persisted at once: a daemon
      // restart mid-download is exactly when they are needed, and nothing else writes the
      // manifest until this run ends. A raw URL is enqueued with total 0. A 206 that passed those
      // checks continues the version the row already names (one with none yet, from an older
      // manifest, takes the 206's); a 200 starts the .part again under its own.
      const validator = got ?? (resuming ? rec.validator : undefined)
      const fileVersion = resuming ? (rec.fileVersion ?? fileVersionOf(res.headers)) : fileVersionOf(res.headers)
      if (validator !== rec.validator || total !== rec.total || !sameFileVersion(fileVersion, rec.fileVersion)) {
        rec.validator = validator
        rec.fileVersion = fileVersion
        rec.total = total
        this.persist()
      }

      // Disk guard at download time (spec 10 §6): content-length is often the FIRST real
      // size we see — a raw URL, or an HF expansion where the tree metadata was
      // unavailable (sizes 0), both skip the enqueue-time check. Verifying the remaining
      // bytes here fails a too-large download cleanly (status=error) before writing any,
      // instead of silently filling the disk.
      if (clen > 0) this.assertDisk(dirname(part), clen, rec)

      const verifyHash = hash !== null

      let lastTick = Date.now()
      let lastBytes = startAt
      this.lastDataAt.set(rec.id, lastTick)
      const body = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0])
      body.on('data', (chunk: Buffer) => {
        rec.received += chunk.length
        if (verifyHash) hash!.update(chunk)
        const now = Date.now()
        this.lastDataAt.set(rec.id, now)
        const dt = now - lastTick
        if (dt >= 500) {
          rec.bytesPerSec = ((rec.received - lastBytes) / dt) * 1000
          lastTick = now
          lastBytes = rec.received
        }
      })

      const out = createWriteStream(part, startAt > 0 ? { flags: 'a' } : { flags: 'w' })
      await pipeline(body, out, { signal: ac.signal })

      // Integrity: size (spec 10 §5/§8) + sha256 when fully streamed. Either failure removes the
      // .part, so the row counts none of its bytes any more, as every other path here that removes
      // it does: left at the bytes counted, the errored row read as that much downloaded (to the
      // Downloads panel, and to its question before a large partial is discarded) while nothing
      // was on disk and its Resume started from byte 0. Not in the manifest: restore() counts the
      // .part on disk.
      // A media model row whose body ended short kept a good prefix (a dropped connection, MGWF-C-025.1): Try again asks
      // for the rest, and its checksum decides at the end.
      if (rec.group !== undefined && rec.total > 0 && rec.received < rec.total) {
        throw new DownloadError('download_incomplete', 'The connection closed before the whole file arrived. Try again to download the rest.')
      }
      if (rec.total > 0 && rec.received !== rec.total) {
        rmSync(part, { force: true })
        rec.received = 0
        throw new DownloadError(
          'size_mismatch',
          'Download corrupt — size did not match. Removed the partial file: resume to download it again.',
        )
      }
      if (verifyHash && rec.sha256) {
        const got = hash!.digest('hex')
        if (got !== rec.sha256) {
          rmSync(part, { force: true })
          rec.received = 0
          throw new DownloadError(
            'checksum_failed',
            'Checksum failed — the downloaded file was corrupt. Removed the partial file: resume to download it again.',
          )
        }
      }
      // A reply that names no length (no Content-Length, not chunked) ends when the server closes
      // the connection, and so does one a proxy timed out or a server that died mid-body cut off:
      // with no length to check, the cut-off file was marked done and listed, and failed only at
      // load. A GGUF's header says how long the file must be (GgufMeta.dataEnd), so one whose
      // length was never known is checked before it is finished. The .part holds a good prefix and
      // is kept, so Resume asks for the rest. Other files of unknown length cannot be checked.
      if (rec.total <= 0 && /\.gguf$/i.test(rec.dest) && (await ggufCutShort(part, rec.received))) {
        throw new DownloadError(
          'download_incomplete',
          'The server closed the connection before the whole file arrived. Resume to download the rest.',
        )
      }

      this.finish(rec, part)
    } catch (e) {
      this.controllers.delete(rec.id)
      rec.bytesPerSec = 0
      // pause() ended this run (and a Resume may have queued the row again since): the row keeps
      // its status and its .part, and is not settled, as it has not ended. Its byte count becomes
      // what the closed .part holds, which can be less than what was counted on the way in.
      const now = rec.status as DownloadStatus // widened, as below
      if (now === 'paused' || now === 'queued') {
        try {
          rec.received = statSync(part, { throwIfNoEntry: false })?.size ?? 0
        } catch {
          rec.received = 0
        }
        this.persist()
        return
      }
      if (this.endedByStop(e)) return
      // A user cancel/remove already set a terminal status (and may have dropped the
      // record) — never clobber it back to 'error'. Aborts land here too.
      const terminal: DownloadStatus[] = ['cancelled', 'done']
      if (terminal.includes(rec.status) || (e as Error)?.name === 'AbortError') {
        // Widened: finish(), cancel() and remove() set the status where the narrowing from
        // run()'s own 'downloading' cannot see it.
        if ((rec.status as DownloadStatus) !== 'done') rec.status = 'cancelled'
      } else {
        rec.status = 'error'
        rec.error = errorText(e)
        rec.failure = failureOf(e)
      }
      this.persist()
      // A user who abandons a download is a different signal from one whose
      // download broke — 'cancelled' and 'fail' must not be conflated, or the
      // onboarding funnel reads a deliberate choice as a product defect.
      this.settle(rec.status === 'cancelled' ? 'cancelled' : 'fail')
    } finally {
      this.lastDataAt.delete(rec.id)
      this.prefixHashes.delete(rec.id)
      // The file that ends a group by failing or being cancelled still owes the rescan the finished ones held back.
      if (this.rescanTimer && !this.hasUnsettledWork()) this.flushRescan()
      this.pump()
    }
  }

  /** Move a verified .part into place and mark its row done: the end of a streamed download,
   *  and of a resume whose .part already held the whole file (run()'s 416 path). */
  private finish(rec: DownloadRecord, part: string): void {
    // Never over a file of the same name that appeared while this one downloaded (SB-12, MGWF-C-031.4): the user's.
    if (existsSync(rec.dest)) {
      rmSync(part, { force: true })
      rec.received = 0
      throw new DownloadError('dest_exists', 'A file with this name appeared in the folder while it downloaded; it was left as it is.')
    }
    renameSync(part, rec.dest) // atomic within the same dir
    rec.status = 'done'
    rec.finishedAt = new Date().toISOString()
    rec.bytesPerSec = 0
    this.controllers.delete(rec.id)
    this.recordProvenance(rec)
    this.persist()
    if (rec.rescan !== false) this.requestRescan()
    this.settle('ok')
  }

  /** Ask for the library rescan a finished file needs. Alone (no other file queued or downloading) it runs at once; mid
   *  way through a multi-file download (up to MAX_FOLDER_FILES files, or split shards) it is held back to one per
   *  {@link RESCAN_INTERVAL_MS}, and the last file to settle flushes it: a full walk of every model folder per file
   *  was O(files x library). */
  private requestRescan(): void {
    if (this.hasUnsettledWork()) this.rescanTimer ??= setTimeout(() => this.flushRescan(), RESCAN_INTERVAL_MS).unref()
    else this.flushRescan()
  }

  private flushRescan(): void {
    if (this.rescanTimer) clearTimeout(this.rescanTimer)
    this.rescanTimer = null
    try {
      this.onComplete()
    } catch {
      /* scan trigger is best-effort */
    }
  }

  private hasUnsettledWork(): boolean {
    for (const r of this.records.values()) if (r.status === 'queued' || r.status === 'downloading') return true
    return false
  }

  /** Append a completed download to the permanent provenance list, keyed by dest
   *  (re-downloading the same target replaces the old entry). Raw-URL imports carry
   *  an empty repo and so only ever match by sha256. */
  private recordProvenance(rec: DownloadRecord): void {
    const entry: ProvenanceEntry = {
      repo: rec.repo,
      filename: rec.name,
      sha256: rec.sha256,
      dest: rec.dest,
      at: new Date().toISOString(),
    }
    this.provenanceList = this.provenanceList.filter((p) => p.dest !== rec.dest)
    this.provenanceList.push(entry)
    this.saveProvenance()
  }

  private loadProvenance(): void {
    try {
      const parsed = JSON.parse(readFileSync(this.provenancePath, 'utf8')) as { entries?: ProvenanceEntry[] }
      this.provenanceList = parsed.entries ?? []
    } catch {
      /* no provenance yet */
    }
  }

  private saveProvenance(): void {
    try {
      writeFileAtomic(this.provenancePath, JSON.stringify({ version: 1, entries: this.provenanceList }, null, 2))
    } catch {
      /* provenance is a convenience — never fatal */
    }
  }

  /** Write the in-flight/queued manifest so jobs survive a daemon restart. Done
   *  rows are dropped from the manifest (the file is on disk and scanned). Every record state change
   *  persists, so this is also where the downloads list is announced as changed (review 4.14). */
  private persist(): void {
    emitInvalidation('downloads')
    this.notifyRowsChanged()
    const entries: ManifestEntry[] = []
    for (const r of this.records.values()) {
      if (r.status === 'done' || r.status === 'cancelled') continue
      entries.push({
        id: r.id,
        name: r.name,
        repo: r.repo,
        url: r.url,
        dest: r.dest,
        total: r.total,
        sha256: r.sha256,
        validator: r.validator,
        fileVersion: r.fileVersion,
        createdAt: r.createdAt,
        ...groupOptionsOf(r),
      })
    }
    try {
      writeFileAtomic(this.manifestPath, JSON.stringify({ version: 1, entries }, null, 2))
    } catch {
      /* manifest is a convenience — never fatal; the previous one stays whole */
    }
  }

  /** Tells the row observer; an observer's failure is logged and never affects a download. */
  private notifyRowsChanged(): void {
    try {
      this.onRowsChanged?.()
    } catch (error) {
      console.warn(`[downloads] the row observer failed: ${(error as Error).message}`)
    }
  }

  /** Restore queued/in-flight jobs from a prior run as 'paused' (spec 10 §5): the
   *  user resumes manually. The .part offset (if any) lets a resume continue. */
  private restore(): void {
    let parsed: { entries?: ManifestEntry[] }
    try {
      parsed = JSON.parse(readFileSync(this.manifestPath, 'utf8')) as { entries?: ManifestEntry[] }
    } catch {
      return
    }
    // The manifest is written in creation order; sorted once here so a hand-edited or old one still lists oldest first.
    const entries = [...(parsed.entries ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    for (const e of entries) {
      let received = 0
      try {
        const p = `${e.dest}.part`
        if (existsSync(p)) received = statSync(p).size
      } catch {
        /* ignore */
      }
      const rec: DownloadRecord = {
        id: e.id,
        name: e.name,
        repo: e.repo,
        url: e.url,
        dest: e.dest,
        total: e.total,
        received,
        status: 'paused',
        error: null,
        bytesPerSec: 0,
        sha256: e.sha256,
        validator: e.validator,
        fileVersion: e.fileVersion,
        createdAt: e.createdAt,
        ...groupOptionsOf(e),
      }
      this.records.set(e.id, rec)
      this.indexLive(rec)
    }
  }
}

/** The group options a row carries into the manifest and back: only those it has. */
function groupOptionsOf(r: Pick<DownloadRecord, 'group' | 'rescan' | 'onSourceChange'>): Pick<DownloadRecord, 'group' | 'rescan' | 'onSourceChange'> {
  return {
    ...(r.group ? { group: r.group } : {}),
    ...(r.rescan === false ? { rescan: false as const } : {}),
    ...(r.onSourceChange ? { onSourceChange: r.onSourceChange } : {}),
  }
}

/** The failure code of an error that ended a row (R1): ENOSPC/EDQUOT and a disk refusal are the disk, a wrong
 *  checksum is the checksum, a changed file is the source, an HTTP refusal or a name clash is other, and a transfer
 *  that broke off (a reset, a closed connection, a short body) is the network. */
function failureOf(e: unknown): DownloadFailure {
  const code = (e as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOSPC' || code === 'EDQUOT' || code === 'insufficient_disk') return 'insufficient_disk'
  if (code === 'checksum_failed') return 'checksum'
  if (code === 'file_changed') return 'source_changed'
  if (e instanceof DownloadError) return code === 'size_mismatch' || code === 'download_incomplete' ? 'network' : 'other'
  return 'network'
}

/** The bytes an unfinished row still has to write: none for a finished, cancelled or errored row without a partial file. */
function remainingOf(r: DownloadRecord): number {
  if (r.status === 'queued' || r.status === 'downloading' || r.status === 'paused') return Math.max(0, r.total - r.received)
  if (r.status !== 'error') return 0
  const part = statSync(`${r.dest}.part`, { throwIfNoEntry: false })
  return part ? Math.max(0, r.total - part.size) : 0
}

/** The free bytes of the volume holding `dir` (its nearest existing folder), or null when they cannot be read. */
export function freeBytesAt(dir: string): number | null {
  let probe = resolve(dir)
  while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe)
  try {
    const st = statfsSync(probe)
    return st.bavail * st.bsize
  } catch (error) {
    console.warn(`[downloads] reading the free space at ${probe} failed: ${(error as Error).message}`)
    return null
  }
}

/** The key {@link DownloadManager.liveAt}'s index holds a dest under: the name as {@link sameDest} compares it. */
function destKey(dest: string): string {
  return foldsCase(dest) ? dest.toLowerCase() : dest
}

/** True when two destinations name one file on this platform's file system. Windows and
 *  (by default) macOS ignore letter case, and Hugging Face serves a repo id in any casing
 *  (`GGML-ORG/MODELS/resolve/...` redirects to `ggml-org/models`), so a pasted URL can build a
 *  dest that differs from a live row's only in case yet opens the same .part. Compared exactly,
 *  both rows wrote it at once: one ended 'done' with a corrupt file in the library (its size and
 *  sha256 checks cover the bytes it streamed, not the file on disk), the other failed on the
 *  rename. On Android only shared storage ignores case ({@link onAndroidSharedStorage}).
 *  Elsewhere case is significant and names compare exactly. The platform is read per call, not
 *  at load, so a test can stand in for another one. */
function sameDest(a: string, b: string): boolean {
  return foldsCase(a) ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** Whether {@link sameDest} ignores letter case comparing against the dest `a`. */
function foldsCase(a: string): boolean {
  if (process.platform === 'win32' || process.platform === 'darwin') return true
  return process.platform === 'android' && onAndroidSharedStorage(a)
}

/** Android's shared storage ignores letter case (its FUSE layer, like the FAT/exFAT of an SD
 *  card), while app-private storage under /data, Termux's home included, does not. The rule is
 *  by path, with no file system probe: shared storage is /sdcard and /storage (the internal
 *  /storage/emulated/0 and SD cards under /storage), and Termux reaches it through the links
 *  `termux-setup-storage` makes in ~/storage (shared, downloads, external-1, ...). A model
 *  folder reached through any other link compares exactly, as before. */
function onAndroidSharedStorage(path: string): boolean {
  if (path.startsWith('/sdcard/') || path.startsWith('/storage/')) return true
  let home: string
  try {
    home = homedir()
  } catch {
    return false // os.homedir() throws when neither HOME nor the user database names one
  }
  return !!home && path.startsWith(`${join(home, 'storage')}/`)
}

/** The message a failed run leaves on its row. A full disk (or a used-up quota) came through as
 *  Node's own "ENOSPC: no space left on device, write", which says nothing of what to do; the
 *  .part is kept, so Resume continues once space is freed. */
function errorText(e: unknown): string {
  const code = (e as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'Storage is full. Free some space, then Resume.'
  return e instanceof Error ? e.message : String(e)
}

/** Writes `data` to `path` through a sibling temp file, fsynced and then renamed over it, as the
 *  chat database is flushed (chat/store/sql-js-database.ts). Rewritten in place, a manifest torn
 *  by a kill mid-write failed to parse, so restore() brought back no rows: every paused download
 *  was gone, its .part orphaned (and deleted by the next import of the file). A failed write
 *  leaves the previous file whole and throws, with the temp file removed; one a kill leaves
 *  behind is never read, and the next write replaces it. */
function writeFileAtomic(path: string, data: string): void {
  const tmp = `${path}.tmp`
  try {
    const fd = openSync(tmp, 'w')
    try {
      writeFileSync(fd, data)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(tmp, path)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
  // The rename is durable across a power loss only once the directory is synced. Best-effort:
  // Windows cannot open a directory this way, and the file is already in place.
  let dir: number | undefined
  try {
    dir = openSync(dirname(path), 'r')
    fsyncSync(dir)
  } catch {
    /* unsupported here */
  } finally {
    if (dir !== undefined) closeSync(dir)
  }
}

/** Which volume `path` is on: the device id of the nearest ancestor that exists (a folder not yet made, or one removed
 *  since, is on its parent's volume, and must compare equal to a folder there that does exist), else (nothing exists, a
 *  platform without device ids) the drive root, so two folders on one Windows drive still compare equal. */
function volumeOf(path: string): string {
  let current = resolve(path)
  for (;;) {
    try {
      const dev = statSync(current).dev
      if (dev) return String(dev)
    } catch {
      /* not there yet */
    }
    const parent = dirname(current)
    if (parent === current) return parse(current).root.toLowerCase()
    current = parent
  }
}

function gb(bytes: number): string {
  return (bytes / 1e9).toFixed(1)
}

/** The response's strong validator, usable in If-Range (RFC 9110 §13.1.5): a strong ETag, or
 *  Last-Modified when there is no ETag at all. A weak ETag may not be sent there, and with one
 *  present a date may not stand in for it, so that case yields none. */
function strongValidator(h: Headers): string | undefined {
  const etag = h.get('etag')?.trim()
  if (etag) return etag.startsWith('W/') ? undefined : etag
  return h.get('last-modified')?.trim() || undefined
}

/** True when a 206 names another version of the file than `stored` (the strongValidator the
 *  .part was written under). Only like is compared with like: a stored date with the 206's
 *  Last-Modified, a stored ETag with its strong ETag. A 206 that carries only the other kind (an
 *  ETag on the 200 and only a date on the 206, or the reverse) says nothing here and is left to
 *  {@link versionChanged}, which knows both of the first reply's, and the Content-Range check. */
function validatorChanged(stored: string, h: Headers): boolean {
  let theirs: string | undefined
  // An HTTP-date (any of RFC 9110's three forms) starts with a day name and has a time; an
  // ETag, quoted or not, has no space.
  if (/^[A-Za-z]{3,9},? .*\d{2}:\d{2}:\d{2}/.test(stored)) theirs = h.get('last-modified')?.trim()
  else {
    const etag = h.get('etag')?.trim()
    theirs = etag?.startsWith('W/') ? undefined : etag
  }
  return !!theirs && theirs !== stored
}

/** The {@link FileVersion} a reply names, or undefined when it carries neither header. */
function fileVersionOf(h: Headers): FileVersion | undefined {
  const etag = h.get('etag')?.trim()
  const lastModified = h.get('last-modified')?.trim()
  if (!etag && !lastModified) return undefined
  return { ...(etag ? { etag } : {}), ...(lastModified ? { lastModified } : {}) }
}

function sameFileVersion(a: FileVersion | undefined, b: FileVersion | undefined): boolean {
  return a?.etag === b?.etag && a?.lastModified === b?.lastModified
}

/** True when a 206 names another version of the file than `stored`, the {@link fileVersionOf}
 *  the reply the .part was started from: an ETag whose opaque-tag differs, compared weakly (RFC
 *  9110 §8.8.3.2: a W/ on either side does not matter), or another Last-Modified. Each is compared
 *  only when both sides carry it. Weak means "may not be byte-identical", so a weak ETag that
 *  matches lets nothing through that the other checks refuse; one that differs, like a date that
 *  differs, says the server's file is no longer the one the .part was started from. Two strong
 *  ETags that match are the exception: a strong ETag changes with every change of the bytes
 *  (§8.8.1), so they name the same file and the date is not compared. A server that dates every
 *  reply anew (Last-Modified: now, a dynamic endpoint) under one strong ETag still resumes. */
function versionChanged(stored: FileVersion, h: Headers): boolean {
  const etag = h.get('etag')?.trim()
  if (stored.etag && etag) {
    if (opaqueTag(stored.etag) !== opaqueTag(etag)) return true
    if (!stored.etag.startsWith('W/') && !etag.startsWith('W/')) return false
  }
  const lastModified = h.get('last-modified')?.trim()
  return !!stored.lastModified && !!lastModified && !sameHttpDate(stored.lastModified, lastModified)
}

/** An entity tag without its weakness indicator. */
function opaqueTag(etag: string): string {
  return etag.startsWith('W/') ? etag.slice(2) : etag
}

/** Two Last-Modified values name one time, compared as times when both parse (a server may
 *  format one date two ways), else as text. */
function sameHttpDate(a: string, b: string): boolean {
  const ta = Date.parse(a)
  const tb = Date.parse(b)
  return Number.isNaN(ta) || Number.isNaN(tb) ? a === b : ta === tb
}

/** True when a 206's Content-Range continues the .part to the end of the file: it starts at
 *  `startAt`, names the full length the row expects when both sides know it, and ends at the
 *  last byte when the full length is known (a server capping open-ended ranges sends less,
 *  which startAt + content-length would then take for the whole file). A 206 without the header
 *  (which the spec requires), or with one this cannot read, cannot be checked and is let
 *  through, as before: refusing it would throw away the .part on a merely sloppy server. */
function rangeContinues(contentRange: string | null, startAt: number, total: number): boolean {
  const m = contentRange === null ? null : /^bytes[\s=]+(\d+)-(\d+)\/(\d+|\*)$/i.exec(contentRange.trim())
  if (!m) return true
  if (Number(m[1]) !== startAt) return false
  const full = m[3] === '*' ? total : Number(m[3])
  if (total > 0 && full !== total) return false
  return full <= 0 || Number(m[2]) === full - 1
}

/** The full length a Content-Range names (`bytes a-b/N`), or 0 for `/*` or an unreadable header. */
function contentRangeFull(contentRange: string | null): number {
  const m = contentRange === null ? null : /^bytes[\s=]+\d+-\d+\/(\d+)$/i.exec(contentRange.trim())
  return m ? Number(m[1]) : 0
}

/** The current length a 416 names (`bytes *\/N`, RFC 9110 §14.4), or 0 when it names none. Apart
 *  from contentRangeFull: a 206 must not carry that form, and one that does stays unreadable
 *  there, as rangeContinues already treats it. */
function unsatisfiedRangeLength(contentRange: string | null): number {
  const m = contentRange === null ? null : /^bytes[\s=]+\*\/(\d+)$/i.exec(contentRange.trim())
  return m ? Number(m[1]) : 0
}

/** Rewrite HF blob viewer URLs to the direct-download resolve URL so raw HTTP
 *  clients receive the binary rather than the HTML file-viewer page. */
function normalizeHfBlobUrl(u: string): string {
  try {
    const parsed = new URL(u)
    if (parsed.hostname === 'huggingface.co') {
      parsed.pathname = parsed.pathname.replace(/\/blob\//, '/resolve/')
    }
    return parsed.toString()
  } catch {
    return u
  }
}

/** Extract the URL pathname without throwing on a malformed URL. */
function safePathname(u: string): string {
  try {
    return new URL(u).pathname
  } catch {
    return ''
  }
}

/** Where real HF resolve URLs are built/parsed against. Overridable ONLY via
 *  `TURBOLLM_HF_BASE` (set exclusively by docker-compose.test.yaml's E2E harness, never in
 *  production) so the Docker E2E suite's fixture HF server (test/fixtures/hf-server.mjs) is
 *  what "the real download and provision code paths run end to end against" — its own
 *  words. Found live: the env var was declared in the compose file and documented as doing
 *  this, but nothing in this file ever actually read it — every ModelStep "Download this"
 *  in that supposedly-isolated container was silently pulling real multi-GB files from
 *  real huggingface.co the entire time, which is both a real-network dependency the
 *  harness's own header comment explicitly disclaims and, at the tiny tmpfs sizes involved,
 *  functionally guaranteed to time out. */
function hfBaseUrl(): string {
  const override = process.env.TURBOLLM_HF_BASE?.trim()
  return override ? override.replace(/\/+$/, '') : 'https://huggingface.co'
}

/** True when `u` is on the HF origin (scheme, host and port of {@link hfBaseUrl}) — the only
 *  place the user's HF token may be sent. */
function isHfOrigin(u: string): boolean {
  try {
    return new URL(u).origin === new URL(hfBaseUrl()).origin
  } catch {
    return false
  }
}

/** True when `u` is a Hugging Face resolve URL at a commit (`<owner>/<repo>/resolve/<40 hex>/…`),
 *  as enqueue builds for a repo file whose commit the expander read: its bytes never change. */
function isHfCommitUrl(u: string): boolean {
  if (!isHfOrigin(u)) return false
  const parts = new URL(u).pathname.split('/').filter(Boolean)
  const ri = parts.indexOf('resolve')
  return ri >= 2 && /^[0-9a-f]{40}$/.test(parts[ri + 1] ?? '')
}

/** True when `a` and `b` are Hugging Face resolve URLs of one file of one repo, at any revisions
 *  (`<owner>/<repo>/resolve/<rev>/<path…>`), as rows queued at two commits of the repo name it. */
function sameHfFile(a: string, b: string): boolean {
  const file = (u: string): string | undefined => {
    if (!isHfOrigin(u)) return undefined
    const parts = new URL(u).pathname.split('/').filter(Boolean)
    const ri = parts.indexOf('resolve')
    if (ri < 2 || parts.length < ri + 3) return undefined
    // A space cannot occur in a URL's path, so it keeps the repo apart from the file path.
    return `${parts.slice(0, ri).join('/')} ${parts.slice(ri + 2).join('/')}`
  }
  const fa = file(a)
  return fa !== undefined && fa === file(b)
}

/** Recognise an HF resolve URL and pull out the repo + revision + repo-relative file
 *  path: `<hfBaseUrl()>/<owner>/<repo>/resolve/<rev>/<path…>.gguf|.litertlm`. Segments are
 *  URL-decoded (so a `%20` in the path becomes a real space). Returns null for any host that
 *  isn't the configured HF base or a URL that isn't a single-file model resolve link, so
 *  those stay raw imports. */
function parseHfResolveUrl(u: string): { repo: string; rev: string; rfilename: string } | null {
  let parsed: URL
  let base: URL
  try {
    parsed = new URL(u)
    base = new URL(hfBaseUrl())
  } catch {
    return null
  }
  // hf.co is Hugging Face's short domain: it only redirects to huggingface.co, a cross-origin hop
  // the token is dropped on, so as a raw import a gated file failed. Read as the link it stands for.
  const shortHf = parsed.hostname === 'hf.co' && base.hostname === 'huggingface.co'
  if (parsed.hostname !== base.hostname && !shortHf) return null
  const parts = parsed.pathname.split('/').filter(Boolean)
  const ri = parts.indexOf('resolve')
  // Need owner/repo before `resolve`, then a revision, then at least one path segment.
  if (ri < 2 || parts.length < ri + 3) return null
  const repo = parts.slice(0, ri).join('/')
  const rev = decodeURIComponent(parts[ri + 1])
  const rfilename = parts
    .slice(ri + 2)
    .map((s) => decodeURIComponent(s))
    .join('/')
  if (!repo.includes('/') || !rev || !rfilename || !SINGLE_FILE_MODEL_RE.test(rfilename)) return null
  return { repo, rev, rfilename }
}

/** Build an HF resolve URL for a repo-relative file, encoding each path segment (so a
 *  space or `#` in a filename survives) while leaving the `/` separators intact. */
function hfResolveUrl(repo: string, rev: string, rfilename: string): string {
  const enc = (p: string) => p.split('/').map(encodeURIComponent).join('/')
  return `${hfBaseUrl()}/${enc(repo)}/resolve/${encodeURIComponent(rev)}/${enc(rfilename)}`
}

/** Sanitise an HF repo id (`owner/name`) into a safe relative subdirectory: forward
 *  slashes only, no absolute/`..`/`.` segments that could escape the model dir. */
/** The subdir a caller asked for, reduced to a relative path that cannot leave the model
 *  folder: the same segment filter {@link repoSubdir} applies to a repo id. The checkpoint
 *  picker builds this from Hugging-Face-provided directory names (ADR-434 (h)), and the value
 *  is joined straight onto the library path — so `..` must never survive it. */
function safeRelativeSubdir(subdir: string | undefined): string {
  return repoSubdir((subdir ?? '').trim())
}

function repoSubdir(repo: string): string {
  return repo
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s && s !== '.' && s !== '..')
    .join('/')
}

/** Throw unless `destDir`, a folder below the model folder `dir` built from segments
 *  {@link repoSubdir} has already cleared of `..`, is inside it on disk as well. The segments
 *  only keep the path inside on paper: mkdirSync and the .part write follow a folder link, so
 *  with models/ext a link to a folder outside, a subdir of 'ext/deeper' wrote
 *  <outside>/deeper/<file>, for any caller. Each path's nearest existing part is resolved
 *  (mkdirSync makes whatever is still missing below it as real folders), and the destination
 *  must stay within the model folder's real path, as Scanner.delete holds a delete to its
 *  roots. A model folder that is itself a link, or a link that stays inside it, still works.
 *  Run before mkdirSync, which would otherwise make the folders out there first. */
function assertInsideModelDir(dir: string, destDir: string): void {
  let rel: string
  try {
    rel = relative(realOfNearest(dir), realOfNearest(destDir))
  } catch (e) {
    // A folder that cannot be resolved (an lstat refused with EACCES, a primary folder on a
    // Windows drive that is gone, where realOfNearest climbs to the root and finds nothing, a
    // dangling link): nothing proves it is inside, so it is still refused, but with its fs error,
    // as enqueue reports every other fs failure (toDownloadFailure: 500 internal, the
    // host-authored message kept off the Turbo Link facade). Reported as a link out of the model
    // folder, it sent the owner looking for a link that is not there.
    const fsErr = e as NodeJS.ErrnoException
    const message = String(fsErr.message ?? e)
    const detail = fsErr.code && !message.startsWith(fsErr.code) ? `${fsErr.code}: ${message}` : message
    throw new Error(`The download folder could not be checked: ${detail}`)
  }
  if (rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))) return
  throw new DownloadError('invalid_request', 'The download folder leads out of the model folder through a link.')
}

/** `p` with its nearest existing part resolved to its real path and the missing rest appended. */
function realOfNearest(p: string): string {
  let cur = resolve(p)
  const rest: string[] = []
  for (;;) {
    try {
      lstatSync(cur)
      break
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      const parent = dirname(cur)
      if ((code !== 'ENOENT' && code !== 'ENOTDIR') || parent === cur) throw e
      rest.unshift(basename(cur))
      cur = parent
    }
  }
  return join(realpathSync(cur), ...rest)
}
