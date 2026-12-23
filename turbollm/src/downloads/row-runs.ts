// The transfers the download manager runs (DLSF-C-007, DLSF-C-020, DLSF-C-101): one per row at a time, each with its
// own abort controller, ending in the row's outcome. A row paused or stopped keeps its .part and is not settled; a
// cancelled or removed row's .part is removed at once and again once its transfer has closed the file. A verified
// .part takes its final name without ever replacing a file in its place.
import { rmSync } from 'node:fs'
import { partSizeOf } from './destinations'
import type { DiskRule } from './disk-guard'
import type { DownloadRows } from './download-rows'
import type { DownloadSeams } from './download-seams'
import { DownloadError, type DownloadFailure, type DownloadRecord, type DownloadStatus, LIVE } from './download-types'
import { reportFailure } from './download-warnings'
import { type TransferDeps, transferRow } from './file-transfer'
import { takeFinalName } from './final-name'
import type { LibraryRescan } from './library-rescan'
import type { PrefixHashes } from './prefix-hashes'

export interface RowRunDeps {
  /** Each running row's abort controller, and its transfer until it has returned, by row ID (owned by the manager). */
  controllers: Map<string, AbortController>
  runs: Map<string, Promise<void>>
  rows: DownloadRows
  seams: DownloadSeams
  authHeaders(): Record<string, string>
  disk: DiskRule
  prefixes: PrefixHashes
  rescan: LibraryRescan
  recordProvenance(rec: DownloadRecord): void
  persist(): void
  settle(rec: DownloadRecord, outcome: 'ok' | 'fail' | 'cancelled'): void
  pump(): void
}

export class RowRuns {
  private readonly controllers: Map<string, AbortController>
  /** Each row's transfer until it has returned, which is after its write stream closed the .part. */
  private readonly runs: Map<string, Promise<void>>
  /** When each row being streamed last received body bytes, on the manager's clock. */
  private readonly dataAt = new Map<string, number>()
  private readonly transfer: TransferDeps
  private stopped = false

  constructor(private readonly deps: RowRunDeps) {
    this.controllers = deps.controllers
    this.runs = deps.runs
    this.transfer = {
      get: deps.seams.get,
      clock: deps.seams.clock,
      authHeaders: deps.authHeaders,
      disk: deps.disk,
      persist: deps.persist,
      noteData: (id, at) => this.dataAt.set(id, at),
    }
  }

  /** Set by {@link stop}: the daemon is stopping, so no transfer starts and an ended one leaves its row as it was. */
  get isStopped(): boolean {
    return this.stopped
  }

  lastDataAt(id: string): number {
    return this.dataAt.get(id) ?? 0
  }

  /** Starts the queued row `rec`, unless a transfer of it is still ending (paused, then resumed before its aborted
   *  stream closed the .part: two would append to one file) or its prefix is still being hashed. */
  start(rec: DownloadRecord): void {
    if (this.controllers.has(rec.id) || this.deps.prefixes.mustWait(rec)) return
    const run = this.run(rec)
    this.runs.set(rec.id, run)
    const ended = (): void => {
      if (this.runs.get(rec.id) === run) this.runs.delete(rec.id) // not a run started since
    }
    void run.then(ended, ended)
  }

  /** Ends the row's transfer for good (cancel, remove). */
  abort(id: string): void {
    this.controllers.get(id)?.abort()
    this.controllers.delete(id)
    this.deps.prefixes.forget(id)
  }

  /** Ends the row's transfer, which keeps its controller until it has closed the .part (pause). */
  interrupt(id: string): void {
    this.controllers.get(id)?.abort()
  }

  forget(id: string): void {
    this.dataAt.delete(id)
    this.deps.prefixes.forget(id)
  }

  stop(): Promise<void> {
    this.stopped = true
    for (const controller of this.controllers.values()) controller.abort()
    return this.allEnded()
  }

  /** Resolves once every transfer started so far has returned, one of a row paused or cancelled earlier included. */
  allEnded(): Promise<void> {
    const ending = [...this.runs.values()].map((run) => run.then(() => undefined, () => undefined))
    return Promise.all(ending).then(() => undefined)
  }

  /** Deletes the .part of a row being cancelled or removed, unless another live row holds the same file: at once, and
   *  again once its transfer has returned (the open may still be waiting in libuv's pool, and the destroyed write
   *  stream would then create the .part empty). A failing later removal is reported (DLSF-C-021.3). */
  dropPart(rec: DownloadRecord): void {
    const drop = (): void => {
      if (!this.deps.rows.sharesDest(rec, LIVE)) rmSync(`${rec.dest}.part`, { force: true })
    }
    drop()
    const run = this.runs.get(rec.id)
    if (!run) return
    const later = (): void => {
      try {
        drop()
      } catch (error) {
        reportFailure(this.deps.seams.warn, { downloadId: rec.id, operation: 'partial file removal', error })
      }
    }
    void run.then(later, later)
  }

  private async run(rec: DownloadRecord): Promise<void> {
    rec.status = 'downloading'
    rec.error = null
    rec.failure = null
    const controller = new AbortController()
    this.controllers.set(rec.id, controller)
    try {
      await transferRow(rec, this.transfer, controller.signal, this.deps.prefixes.take(rec.id))
      this.finish(rec)
    } catch (error) {
      this.ended(rec, error)
    } finally {
      this.dataAt.delete(rec.id)
      this.deps.prefixes.forget(rec.id)
      // The file that ends a group by failing or being cancelled still owes the rescan the finished ones held back.
      if (this.deps.rescan.isHeld && !this.deps.rows.hasUnsettledWork()) this.deps.rescan.flush()
      this.deps.pump()
    }
  }

  /** The verified .part takes its final name and the row is done; a file in its place leaves the row `dest_exists`
   *  with that file untouched, no provenance and no rescan (DLSF-C-020). */
  private finish(rec: DownloadRecord): void {
    const part = `${rec.dest}.part`
    if (takeFinalName(part, rec.dest) === 'occupied') {
      rmSync(part, { force: true })
      rec.received = 0
      throw new DownloadError('dest_exists', 'A file with this name appeared in the folder while it downloaded; it was left as it is.')
    }
    rec.status = 'done'
    rec.finishedAt = new Date(this.deps.seams.clock.now()).toISOString()
    rec.bytesPerSec = 0
    this.controllers.delete(rec.id)
    this.deps.recordProvenance(rec)
    this.deps.persist()
    if (rec.rescan !== false) this.deps.rescan.request(rec.id, this.deps.rows.hasUnsettledWork())
    this.deps.settle(rec, 'ok')
  }

  /** The row's outcome after its transfer ended without a finish. */
  private ended(rec: DownloadRecord, error: unknown): void {
    this.controllers.delete(rec.id)
    rec.bytesPerSec = 0
    // pause() ended it (and a Resume may have queued it again since): it keeps its status and .part and is not settled.
    const now = rec.status as DownloadStatus // widened: pause() and cancel() set it where this narrowing cannot see
    if (now === 'paused' || now === 'queued') {
      rec.received = partSizeOf(rec.dest)
      this.deps.persist()
      return
    }
    const aborted = (error as Error | undefined)?.name === 'AbortError'
    if (this.stopped && aborted && error instanceof Error) return
    // A cancel or remove already set a terminal status: never clobbered back to 'error'.
    if (now === 'cancelled' || now === 'done' || aborted) {
      if (now !== 'done') rec.status = 'cancelled'
    } else {
      rec.status = 'error'
      rec.error = errorText(error)
      rec.failure = failureOf(error)
    }
    this.deps.persist()
    // A user who abandons a download is a different signal from one whose download broke.
    this.deps.settle(rec, rec.status === 'cancelled' ? 'cancelled' : 'fail')
  }
}

/** The failure code of an error that ended a row (R1): ENOSPC/EDQUOT and a disk refusal are the disk, a wrong checksum
 *  is the checksum, a changed file is the source, an HTTP refusal or a name clash is other, and a transfer that broke
 *  off is the network. */
function failureOf(e: unknown): DownloadFailure {
  const code = (e as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOSPC' || code === 'EDQUOT' || code === 'insufficient_disk') return 'insufficient_disk'
  if (code === 'checksum_failed') return 'checksum'
  if (code === 'file_changed') return 'source_changed'
  if (e instanceof DownloadError) return code === 'size_mismatch' || code === 'download_incomplete' ? 'network' : 'other'
  return 'network'
}

/** The message a failed transfer leaves on its row; a full disk says what to do, as the .part is kept for Resume. */
function errorText(e: unknown): string {
  const code = (e as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'Storage is full. Free some space, then Resume.'
  return e instanceof Error ? e.message : String(e)
}
