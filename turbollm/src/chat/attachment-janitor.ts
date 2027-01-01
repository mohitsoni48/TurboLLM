// The background half of chat images as files (scalability review 2.7, attachments.ts). Two minutes after startup
// (never during boot) and then once a day, it:
//  - moves images still stored inline in messages.attachments (rows written before 2.7) into files, in the app's own
//    (local) rows only: an External Chat API row keeps what its client wrote. Per row: the
//    files are written first, then the row is swapped to references only if it still holds what was read
//    (replaceMessageAttachments). A crash in between leaves the row inline and a file no row names; the next run
//    converts the row again and reuses that file (same bytes, same name).
//  - deletes files no message names any more: a deleted chat or message (by the user, the retention sweep, a Code
//    session delete) leaves its images behind, and one picture can be named by many rows. Only files older than the
//    grace period go, so an image saved for a row not yet written survives.
// Desktop runs node:sqlite synchronously on the event loop, so both walk messages in windows of rowids with a yield to
// the event loop between windows, and the backfill holds at most one row's images in memory at a time.
// A row whose attachments value cannot be read (error surfacing ERRS-C-005) is left as it is and named in one warn line
// per run, and a run that met one deletes no attachment file: the files it may name cannot be told from orphans.
import { stderrWarn, type WarnLine } from '../observability/warn-line'
import { daemonTick } from '../util/daemon-ticks'
import { readAttachmentList } from './attachment-list'
import { attachmentRefId } from './attachments'
import type { ConversationStore } from './db'
import type { FolderFileService } from './folder-files/folder-file-service'
import { LOCAL_SCOPE } from './store/chat-store'

const FIRST_RUN_DELAY_MS = 2 * 60_000
const RUN_INTERVAL_MS = 24 * 60 * 60_000
const DEFAULT_SCAN_WINDOW = 500
const DEFAULT_GRACE_MS = 60 * 60_000
const INLINE_IMAGE = '"data:image/'
const REFERENCE = '"attachment:'

export interface AttachmentJanitorDeps {
  db: ConversationStore
  /** What a run did (standard output in the daemon). */
  log: (line: string) => void
  /** A row the run could not read: standard error (ERRS-W-001) unless the caller passes its own. */
  warn?: WarnLine
  /** How old an unreferenced file must be before it is deleted. */
  graceMs?: number
  /** Message rowids per scan window. */
  scanWindow?: number
  /** Chat folder files (GitHub #341): their orphaned blobs are swept after the attachment collection. */
  folderFiles?: Pick<FolderFileService, 'sweepOrphans'>
  /** Generated and registered media (MGEN-C-053, MGEN-C-054): the files of items deleted longer ago than the grace
   *  period, and files no item names, are removed after the attachment collection. */
  media?: { sweepOrphans(graceMs: number): Promise<number> }
  /** The gallery's thumbnails (media-generation/gallery MGGL-C-102): a thumbnail goes with its item, after the media
   *  step. */
  thumbnails?: { sweepOrphans(graceMs: number): Promise<number> }
}

export interface AttachmentJanitorSummary {
  converted: number
  deleted: number
  batches: number
}

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve))

/** One run's state: its summary and the rows it could not read, each warned once (ERRS-C-005.8). */
interface JanitorRun {
  summary: AttachmentJanitorSummary
  unreadable: Set<string>
}

export class AttachmentJanitor {
  private inFlight: Promise<AttachmentJanitorSummary | null> | null = null
  private firstRun: ReturnType<typeof setTimeout> | null = null
  private daily: ReturnType<typeof setInterval> | null = null
  private readonly warn: WarnLine

  constructor(private readonly d: AttachmentJanitorDeps) {
    this.warn = d.warn ?? stderrWarn
  }

  /** Neither timer keeps the process alive; the daily one is a daemonTick, which the restart keeper stops. */
  start(): void {
    this.firstRun = setTimeout(() => void this.run(), FIRST_RUN_DELAY_MS)
    this.firstRun.unref()
    this.daily = daemonTick(() => void this.run(), RUN_INTERVAL_MS)
  }

  stop(): void {
    if (this.firstRun) clearTimeout(this.firstRun)
    if (this.daily) clearInterval(this.daily)
    this.firstRun = this.daily = null
  }

  /** Runs the backfill and the collection, or joins the run already under way. Null when it failed (logged). */
  run(): Promise<AttachmentJanitorSummary | null> {
    this.inFlight ??= this.work().finally(() => { this.inFlight = null })
    return this.inFlight
  }

  private async work(): Promise<AttachmentJanitorSummary | null> {
    const summary: AttachmentJanitorSummary = { converted: 0, deleted: 0, batches: 0 }
    if (!this.d.db.attachments.enabled) {
      await this.sweepMedia()
      return summary
    }
    const run: JanitorRun = { summary, unreadable: new Set() }
    try {
      await this.backfill(run)
      await this.collect(run)
      if (summary.converted || summary.deleted) {
        this.d.log(`[attachments] moved images of ${summary.converted} messages into files; deleted ${summary.deleted} unused files`)
      }
      return summary
    } catch (e) {
      this.d.log(`[attachments] attachment cleanup failed: ${e instanceof Error ? e.message : String(e)}`)
      return null
    } finally {
      await this.sweepFolderFiles()
      await this.sweepMedia()
      await this.sweepThumbnails()
    }
  }

  /** Its own failure is logged and never fails the attachment run. */
  private async sweepMedia(): Promise<void> {
    if (!this.d.media) return
    try {
      const deleted = await this.d.media.sweepOrphans(this.d.graceMs ?? DEFAULT_GRACE_MS)
      if (deleted) this.d.log(`[media] deleted ${deleted} media files no item keeps`)
    } catch (e) {
      this.d.log(`[media] orphan sweep failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /** The gallery's thumbnails of items now gone; after the media step, and its own failure is logged the same way. */
  private async sweepThumbnails(): Promise<void> {
    if (!this.d.thumbnails) return
    try {
      const deleted = await this.d.thumbnails.sweepOrphans(this.d.graceMs ?? DEFAULT_GRACE_MS)
      if (deleted) this.d.log(`[gallery] deleted ${deleted} thumbnails no item keeps`)
    } catch (e) {
      this.d.log(`[gallery] thumbnail sweep failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /** Its own failure is logged and never fails the attachment run. */
  private async sweepFolderFiles(): Promise<void> {
    if (!this.d.folderFiles) return
    try {
      const deleted = await this.d.folderFiles.sweepOrphans(this.d.graceMs ?? DEFAULT_GRACE_MS)
      if (deleted) this.d.log(`[folder-files] deleted ${deleted} files no folder names`)
    } catch (e) {
      this.d.log(`[folder-files] orphan sweep failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  private async backfill(run: JanitorRun): Promise<void> {
    await this.eachMessageWith(INLINE_IMAGE, LOCAL_SCOPE.tenant, run.summary, async (id) => {
      const json = this.d.db.messageAttachmentsJson(id)
      if (json === null) return
      const list = this.readRow(run, id, json)
      if (list === null) return
      const stored = await this.d.db.attachments.save(list)
      if (stored.every((a, i) => a === list[i])) return
      if (this.d.db.replaceMessageAttachments(id, json, stored)) run.summary.converted++
    })
  }

  /** Deletes the files no row names, unless the run met a row it could not read (ERRS-C-107). */
  private async collect(run: JanitorRun): Promise<void> {
    const referenced = new Set<string>()
    await this.eachMessageWith(REFERENCE, undefined, run.summary, async (id) => {
      for (const attachment of this.readRow(run, id, this.d.db.messageAttachmentsJson(id) ?? '[]') ?? []) {
        const fileId = attachmentRefId(attachment)
        if (fileId) referenced.add(fileId)
      }
    })
    if (run.unreadable.size > 0) return
    run.summary.deleted = await this.d.db.attachments.collectGarbage(referenced, this.d.graceMs ?? DEFAULT_GRACE_MS)
  }

  /** The row's attachments, or null when its value cannot be read: the row is then named once in this run, by its ID
   *  only, as the value may hold a user's content. */
  private readRow(run: JanitorRun, id: string, json: string): string[] | null {
    const list = readAttachmentList(json)
    if (list.kind === 'list') return list.attachments
    if (!run.unreadable.has(id)) this.warn(`[attachments] message ${id} has unreadable attachments; nothing collected`)
    run.unreadable.add(id)
    return null
  }

  /** Each message (of `tenant` only, when given) whose attachments contain `needle`. */
  private async eachMessageWith(needle: string, tenant: string | undefined, summary: AttachmentJanitorSummary, fn: (id: string) => Promise<void>): Promise<void> {
    let after: number | null = 0
    while (after !== null) {
      const window = this.d.db.messagesWithAttachment(needle, after, this.d.scanWindow ?? DEFAULT_SCAN_WINDOW, tenant)
      for (const id of window.ids) await fn(id)
      summary.batches++
      after = window.next
      await yieldToEventLoop()
    }
  }
}
