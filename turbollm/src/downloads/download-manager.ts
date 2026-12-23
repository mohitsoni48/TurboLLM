// The model download manager (spec 10 §5-6, §8, downloads-safety): queues rows, runs at most the concurrency setting
// at once, pauses, resumes, cancels and stops them, takes each verified file's final name, records provenance, asks
// for the library rescan and keeps the download list so rows survive a restart as paused. Everything outside it (the
// HTTP source, the free space, the clock, the log) comes through the seams it is made with (DLSF-C-103). A failed row
// ends `error` with a message and never crashes the daemon; failures that used to be dropped are reported
// (DLSF-C-021).
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ConfigStore } from '../config/config'
import { DOWNLOAD_CONCURRENCY } from '../config/config-bounds'
import { emitInvalidation } from '../events/bus'
import { assertInsideModelDir, partSizeOf } from './destinations'
import { DiskGuard } from './disk-guard'
import { DownloadList } from './download-list'
import { DownloadRows } from './download-rows'
import type { DownloadSeams } from './download-seams'
import { DEFAULT_CONCURRENCY, DownloadError, type DownloadRecord, type EnqueueInput, type GroupFile, type ProvenanceEntry, type RowTarget, rowOptionsOf } from './download-types'
import { reportFailure } from './download-warnings'
import { EnqueueTargets, type ExpandModel } from './enqueue-targets'
import { LibraryRescan } from './library-rescan'
import { takeOverPart } from './part-takeover'
import { type PrefixHash, PrefixHashes } from './prefix-hashes'
import { ProvenanceBook } from './provenance'
import { RowRuns } from './row-runs'

/** How long a downloading row may receive no bytes before {@link SeamedDownloadManager.list} reads its speed as 0. */
const SPEED_STALE_MS = 3000

export type SettledOutcome = 'ok' | 'fail' | 'cancelled'

export class SeamedDownloadManager {
  // The state below is owned here and shared with the collaborators that work on it. Its names are the ones the
  // manager had before the split, which tests written against that build still reach (REFACTOR-PROPOSALS DLSF-RP-24).
  /** Every row by ID, in creation order. */
  private readonly records = new Map<string, DownloadRecord>()
  /** Each running row's abort controller. */
  private readonly controllers = new Map<string, AbortController>()
  /** Each row's transfer until it has returned, which is after its write stream closed the .part. */
  private readonly runs = new Map<string, Promise<void>>()
  /** Each queued resume's prefix hash. */
  private readonly prefixHashes = new Map<string, PrefixHash>()
  private readonly rows: DownloadRows
  private readonly downloadList: DownloadList
  private readonly provenanceBook: ProvenanceBook
  private readonly disk: DiskGuard
  private readonly targets: EnqueueTargets
  private readonly transfers: RowRuns
  private nextSeq = 0

  /** Observer of a download's terminal outcome (the `model_downloaded` event); its failure is reported, never
   *  affects a download. */
  onSettled?: (outcome: SettledOutcome) => void

  /** Called after every row state change (each persist): media model downloads follow their rows through it. */
  onRowsChanged?: () => void

  constructor(
    private readonly store: ConfigStore,
    /** Called after a download completes so the model list picks up the new file. */
    onComplete: () => void,
    authHeaders: () => Record<string, string>,
    /** Expands a chosen HF GGUF into every concrete file to fetch; absent, repo files take the single-file path. */
    expand: ExpandModel | undefined,
    private readonly seams: DownloadSeams,
  ) {
    const dir = join(store.dir(), 'downloads')
    mkdirSync(dir, { recursive: true })
    this.rows = new DownloadRows(this.records)
    this.downloadList = new DownloadList(join(dir, 'manifest.json'), seams.clock, seams.warn)
    this.provenanceBook = new ProvenanceBook(join(dir, 'provenance.json'), seams.clock, seams.warn)
    this.disk = new DiskGuard(seams.freeSpace, seams.warn, () => this.rows.values())
    const diskRule = { assertFits: (dir: string, size: number, self?: DownloadRecord) => this.assertDisk(dir, size, self) }
    this.targets = new EnqueueTargets(this.rows, diskRule, expand)
    this.transfers = new RowRuns({
      controllers: this.controllers,
      runs: this.runs,
      rows: this.rows,
      seams,
      authHeaders,
      disk: diskRule,
      prefixes: new PrefixHashes(this.prefixHashes, () => this.pump()),
      rescan: new LibraryRescan(onComplete, seams.clock, seams.warn),
      recordProvenance: (rec) => {
        this.provenanceBook.add(rec)
        this.saveProvenance(rec.id)
      },
      persist: () => this.persist(),
      settle: (rec, outcome) => this.settle(rec, outcome),
      pump: () => this.pump(),
    })
    this.restore()
  }

  /** Which repo and file each downloaded model came from (spec 10 §3). */
  provenance(): ProvenanceEntry[] {
    return [...this.provenanceList]
  }

  /** The live provenance list. */
  private get provenanceList(): ProvenanceEntry[] {
    return this.provenanceBook.entries
  }

  private saveProvenance(downloadId: string | null = null): void {
    this.provenanceBook.save(downloadId)
  }

  /** The disk rule every check of the manager and its collaborators goes through. */
  private assertDisk(dir: string, size: number, self?: DownloadRecord): void {
    this.disk.assertFits(dir, size, self)
  }

  /** Downloading row count, surfaced on GET /status. */
  activeCount(): number {
    return this.rows.count('downloading')
  }

  list(): DownloadRecord[] {
    // The speed is only updated when bytes arrive, so a stalled transfer kept its last speed: read here, where every
    // caller gets the rows, rather than by a timer per row.
    const now = this.seams.clock.now()
    for (const r of this.rows.values()) {
      if (r.status === 'downloading' && r.bytesPerSec > 0 && now - this.transfers.lastDataAt(r.id) >= SPEED_STALE_MS) r.bytesPerSec = 0
    }
    return [...this.rows.values()]
  }

  /** Enqueues a download and returns every row created: one file for a raw URL, or the whole model (split shards and
   *  the shared mmproj) for an HF repo file. A file a live row already holds gets no second row; that row is pushed to
   *  `held`, so a caller can follow it. Throws DownloadError for caller-actionable failures. */
  async enqueue(input: EnqueueInput, held: DownloadRecord[] = []): Promise<DownloadRecord[]> {
    const dir = this.primaryDir()
    if (!dir) throw new DownloadError('no_model_dir', 'Add a model folder in Settings before downloading.')
    const targets = await this.targets.resolve(dir, input, held)
    return targets.length === 0 ? [] : this.commit(targets)
  }

  /** Enqueues a group of files into `root`, a folder outside the model folders (ComfyUI's `models/`): every dest must
   *  be inside it, a dest a live row holds gets no second row, and the files still to fetch are checked together
   *  against the disk rule, so a refusal creates no row. Their rows carry the group, request no rescan and restart
   *  from byte 0 when their source changes, recorded on each row before it is first written or started (DLSF-C-101). */
  enqueueGroup(input: { root: string; group: string; files: readonly GroupFile[] }): DownloadRecord[] {
    const wanted = input.files.filter((file) => this.rows.liveAt(file.dest) === undefined)
    if (wanted.length === 0) return []
    for (const file of wanted) assertInsideModelDir(input.root, dirname(file.dest))
    this.assertDisk(input.root, wanted.reduce((sum, file) => sum + file.bytes, 0))
    for (const file of wanted) mkdirSync(dirname(file.dest), { recursive: true })
    const options = { group: input.group, rescan: false, onSourceChange: 'restart' } as const
    return this.commit(wanted.map((file) => ({ name: file.name, repo: '', url: file.url, dest: file.dest, total: file.bytes, sha256: file.sha256, ...options })))
  }

  /** Cancels an in-flight or queued row: its transfer stops, its .part is deleted, it reads cancelled. */
  cancel(id: string): boolean {
    const rec = this.rows.get(id)
    if (!rec) return false
    this.transfers.abort(id)
    if (rec.status !== 'done') {
      rec.status = 'cancelled'
      rec.bytesPerSec = 0
      this.transfers.dropPart(rec)
    }
    this.persist()
    this.pump()
    return true
  }

  /** Pauses a downloading or queued row: its transfer stops but its .part, validator and full length are kept, so
   *  {@link resume} continues it with Range and If-Range. The aborted transfer keeps the .part open until its last
   *  write has landed; the queue starts no new transfer of the row until then. */
  pause(id: string): boolean {
    const rec = this.rows.get(id)
    if (!rec || (rec.status !== 'downloading' && rec.status !== 'queued')) return false
    // Set before the abort, so the transfer it ends sees a paused row, not a cancelled one.
    rec.status = 'paused'
    rec.bytesPerSec = 0
    this.transfers.interrupt(id)
    this.persist()
    this.pump()
    return true
  }

  /** Pauses every downloading and queued row for a Settings restart; resolves once every transfer it stopped has
   *  closed its .part, so the replacement process never shares a writer with this one. */
  pauseAll(): Promise<void> {
    let changed = false
    for (const rec of this.rows.values()) {
      if (rec.status !== 'downloading' && rec.status !== 'queued') continue
      rec.status = 'paused'
      rec.bytesPerSec = 0
      changed = true
      this.transfers.interrupt(rec.id)
    }
    if (changed) this.persist()
    return this.transfers.allEnded()
  }

  /** Stops every transfer for a daemon stop: nothing starts from here on, and each resolves once its write stream has
   *  closed the .part (SF-50). A row a transfer leaves keeps the status the download list has for it. */
  stop(): Promise<void> {
    return this.transfers.stop()
  }

  /** Resumes a paused or errored row: queued again, its transfer continues from the .part. False when there is no such
   *  row; throws `download_in_progress` when another row is writing its file, or `insufficient_disk`. */
  resume(id: string): boolean {
    const rec = this.rows.get(id)
    if (!rec || (rec.status !== 'paused' && rec.status !== 'error')) return false
    if (this.rows.sharesDest(rec, ['queued', 'downloading'])) {
      throw new DownloadError('download_in_progress', 'Another download is already writing this file.')
    }
    // Its unwritten bytes were claimed by nobody while it was paused: they must still fit beside the live rows.
    this.assertDisk(dirname(rec.dest), Math.max(0, rec.total - rec.received), rec)
    rec.status = 'queued'
    rec.error = null
    rec.failure = null
    this.rows.indexLive(rec)
    this.persist()
    this.pump()
    return true
  }

  /** Removes a row entirely, with any lingering .part. */
  remove(id: string): boolean {
    const rec = this.rows.get(id)
    if (!rec) return false
    this.transfers.abort(id)
    if (rec.status !== 'done') this.transfers.dropPart(rec)
    this.forget(rec)
    this.persist()
    this.pump()
    return true
  }

  /** Materialises queued rows from resolved targets, persists once, and kicks the queue. */
  private commit(targets: readonly RowTarget[]): DownloadRecord[] {
    const created = targets.map((t) => this.newRow(t))
    for (const old of this.rows.terminalExcess()) this.forget(old)
    this.persist()
    this.pump()
    return created
  }

  private newRow(t: RowTarget): DownloadRecord {
    const now = this.seams.clock.now()
    const carried = takeOverPart(this.rows.values(), t)
    const rec: DownloadRecord = {
      id: `dl-${now.toString(36)}-${(this.nextSeq++).toString(36)}`,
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
      createdAt: new Date(now).toISOString(),
      ...rowOptionsOf(t),
    }
    this.rows.add(rec)
    return rec
  }

  private forget(rec: DownloadRecord): void {
    this.rows.forget(rec)
    this.transfers.forget(rec.id)
  }

  /** Effective primary download dir (spec 01 §3): the configured primary when still valid, else the first model dir;
   *  '' when none is configured. */
  private primaryDir(): string {
    const cfg = this.store.snapshot()
    return cfg.primaryModelDir && cfg.modelDirs.includes(cfg.primaryModelDir) ? cfg.primaryModelDir : (cfg.modelDirs[0] ?? '')
  }

  /** Files downloading at once: `downloadConcurrency`, read per pump so a changed value applies to the next start. */
  private maxConcurrent(): number {
    const n = this.store.read().downloadConcurrency
    return typeof n === 'number' && Number.isInteger(n) && n >= DOWNLOAD_CONCURRENCY.min && n <= DOWNLOAD_CONCURRENCY.max ? n : DEFAULT_CONCURRENCY
  }

  /** Starts queued rows up to the concurrency cap. */
  private pump(): void {
    if (this.transfers.isStopped) return
    const cap = this.maxConcurrent()
    for (const rec of this.rows.values()) {
      if (this.activeCount() >= cap) break
      if (rec.status === 'queued') this.transfers.start(rec)
    }
  }

  /** Writes the download list of unfinished rows; every row change does, so the list is also announced as changed. */
  private persist(): void {
    emitInvalidation('downloads')
    this.notifyRowsChanged()
    const entries = [...this.rows.values()]
      .filter((r) => r.status !== 'done' && r.status !== 'cancelled')
      .map((r) => ({ id: r.id, name: r.name, repo: r.repo, url: r.url, dest: r.dest, total: r.total, sha256: r.sha256, validator: r.validator, fileVersion: r.fileVersion, createdAt: r.createdAt, ...rowOptionsOf(r) }))
    this.downloadList.write(entries)
  }

  private notifyRowsChanged(): void {
    try {
      this.onRowsChanged?.()
    } catch (error) {
      this.seams.warn(`[downloads] the row observer failed: ${(error as Error).message}`)
    }
  }

  /** Tells the settled observer; its failure is reported naming the row and never changes the row (DLSF-C-021.2). */
  private settle(rec: DownloadRecord, outcome: SettledOutcome): void {
    try {
      this.onSettled?.(outcome)
    } catch (error) {
      reportFailure(this.seams.warn, { downloadId: rec.id, operation: 'settled observer', error })
    }
  }

  /** Brings back the unfinished rows of a previous run as paused (spec 10 §5), counting the .part each has. */
  private restore(): void {
    for (const e of this.downloadList.read()) {
      this.rows.add({
        id: e.id,
        name: e.name,
        repo: e.repo,
        url: e.url,
        dest: e.dest,
        total: e.total,
        received: partSizeOf(e.dest),
        status: 'paused',
        error: null,
        bytesPerSec: 0,
        sha256: e.sha256,
        validator: e.validator,
        fileVersion: e.fileVersion,
        createdAt: e.createdAt,
        ...rowOptionsOf(e),
      })
    }
  }
}

