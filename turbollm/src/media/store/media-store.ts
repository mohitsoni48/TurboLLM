// The media store (MGEN-C-050-058, MGEN-C-108): stores a job's outputs, registers files from outside a job, reads,
// lists, deletes and sums items, follows chat deletes through the reference index, and removes the files of deleted
// items once the orphan grace has passed. An item exists only with both its record and its file (MSTI-C-101): every
// store goes through the record-then-file placement, and every change is announced after it is committed
// (MGEN-C-057). Registration and staging, the placement, the orphan sweep and the file layout are parts of their own.
import { itemView, maySeeItem } from '../domain/access'
import type { Readable } from 'node:stream'
import type { ConversationStore } from '../../chat/db'
import type { MediaClock } from '../clock'
import type { MediaCredential } from '../domain/access'
import { emptySummary, type StorageSummary } from '../domain/storage-summary'
import type { MediaEventSink } from '../events/media-event-hub'
import { decodeCursor, encodeCursor } from './media-cursor'
import type { MediaFiles, StagedFile } from './media-files'
import { MediaPins } from './media-pins'
import { MediaPlacement } from './media-placement'
import { MediaRegistration, type RegisterInput } from './media-registration'
import { type ListQuery, type MediaItem, MediaRepository } from './media-repository'
import { OrphanSweep } from './orphan-sweep'

export { drainSource, MediaRejectedError, type RegisterInput } from './media-registration'

/** The job facts a stored output carries (MGEN-C-050.3). */
export interface JobFacts {
  id: string
  origin: Record<string, unknown>
  credential: string
  mode: string
  resolved: Record<string, unknown>
  workflow: { name: string; version: string } | null
}

/** Writes a job's `done` state naming its items, inside the transaction that makes them visible (MSTI-C-108);
 *  answers what makes it the job's state once that transaction has committed. */
export type DoneWrite = (mediaIds: readonly string[]) => () => void

/** Whether a delete removes the item's file before it answers, or leaves it to the orphan sweep (MSTI-C-103). */
export type FileRemoval = 'by_sweep' | 'now'

export interface ListPage {
  items: MediaItem[]
  nextCursor: string | null
}

const DEFAULT_PAGE = 50
const MAX_PAGE = 200

export class MediaStore {
  readonly repo: MediaRepository
  /** Items an import registered whose messages it has not written yet: a chat write meanwhile does not delete them. */
  readonly held = new Set<string>()
  /** Items an export is streaming: the orphan sweep keeps their files until it ends (P4). */
  readonly pins = new MediaPins()
  private readonly placement: MediaPlacement
  private readonly registration: MediaRegistration
  private readonly orphans: OrphanSweep

  constructor(
    private readonly db: ConversationStore,
    private readonly files: MediaFiles,
    private readonly clock: MediaClock,
    private readonly events: MediaEventSink,
    /** The daemon log, for a failure the store absorbs (a file removal left to the sweep). */
    private readonly log: (line: string) => void,
  ) {
    this.repo = new MediaRepository(db.handle)
    this.placement = new MediaPlacement(db, this.repo, files, (item) => this.announce('media.added', item))
    this.registration = new MediaRegistration(this.repo, files, this.placement, clock)
    this.orphans = new OrphanSweep(this.repo, files, this.pins, clock)
  }

  /** Stages every output, and only when each is an image or video within the cap places them all, referenced by every
   *  message that references the job, with the job's `done` state written in the same transaction. Nothing is kept on
   *  any failure, or on a cancel before the items are visible. */
  async storeOutputs(job: JobFacts, sources: (() => Promise<ReadableStream<Uint8Array>>)[], signal: AbortSignal, writeDone: DoneWrite): Promise<MediaItem[]> {
    const staged: StagedFile[] = []
    let entries: { item: MediaItem; staged: StagedFile }[]
    try {
      for (const open of sources) staged.push(await this.registration.stage(await open(), signal))
      signal.throwIfAborted()
      const from = { job, prompt: promptOf(job.resolved), mode: job.mode }
      entries = await Promise.all(staged.map(async (file) => ({ item: await this.registration.describeOrDiscard(file, job.origin, job.credential, from), staged: file })))
    } catch (error) {
      await Promise.all(staged.map((file) => this.files.discard(file)))
      throw error
    }
    const ids = entries.map((entry) => entry.item.id)
    await this.placement.place({
      entries,
      requestKey: null,
      signal,
      withVisibility: () => {
        this.repo.refsFollowJob(job.id, ids)
        return writeDone(ids)
      },
    })
    return entries.map((entry) => entry.item)
  }

  /** Registers one file under an origin (MGEN-C-055); a chat origin's message then references it, or, deferred, the
   *  item is held from the orphan follow once it is visible (MSTI-C-108). */
  register(input: RegisterInput, signal?: AbortSignal): Promise<MediaItem> {
    const isHeld = input.origin.kind === 'chat' && input.refs === 'deferred'
    return this.registration.register(input, (item) => (isHeld ? this.held.add(item.id) : undefined), signal)
  }

  /** Records an item whose file another machine stores (a forwarded item on its media host, MGEN-C-107), referenced
   *  by the messages that reference its job or, for a chat registration, by its message; announced when new. */
  adoptRemote(item: MediaItem, requestKey: string | null = null, refs: 'now' | 'deferred' = 'now'): boolean {
    const added = this.db.transaction(() => {
      if (this.repo.get(item.id)) return false
      this.repo.insert(item, requestKey)
      if (item.jobId) this.repo.refsFollowJob(item.jobId, [item.id])
      else if (item.origin.kind === 'chat' && refs === 'now') this.repo.addRef(String(item.origin.message), 'media', item.id)
      else if (item.origin.kind === 'chat') this.held.add(item.id)
      return true
    })
    if (added) this.announce('media.added', item)
    return added
  }

  /** Stages an upload as a media file (an image or video within the cap) without storing it, for a forwarding device
   *  that sends it on to its media host. */
  stageUpload(source: ReadableStream<Uint8Array> | Readable, signal?: AbortSignal): Promise<StagedFile> {
    return this.registration.stage(source, signal)
  }

  discardUpload(staged: StagedFile): Promise<void> {
    return this.files.discard(staged)
  }

  get(id: string): MediaItem | null {
    return this.repo.get(id)
  }

  /** The item as a reader sees it: listed, or deleted (with its remaining details), or unknown. */
  view(id: string): { item: MediaItem; deleted: boolean } | null {
    const item = this.repo.get(id)
    if (!item) return null
    return { item, deleted: !this.repo.isLive(id) }
  }

  file(id: string, range?: { start: number; end: number }): Readable | null {
    return this.repo.isLive(id) && this.files.exists(id) ? this.files.read(id, range) : null
  }

  /** The stored file's path when it is in place, whether the item is listed or not (a thumbnail, a pinned export). */
  storedPath(id: string): string | null {
    return this.files.exists(id) ? this.files.layout.pathOf(id) : null
  }

  /** The one delete operation (MGEN-C-054, MSTI-C-103): marks the item deleted once and announces it after the mark
   *  commits; with `now`, also removes its file before returning unless an export pins it. A removal that fails is
   *  logged and left to the orphan sweep, and the item still reads deleted. Deleting an item already deleted changes
   *  nothing but a file still to remove now. False for an unknown item. */
  delete(id: string, fileRemoval: FileRemoval): boolean {
    const item = this.repo.get(id)
    if (!item) return false
    if (this.repo.markDeleted(id, this.clock.now())) this.announce('media.deleted', item)
    if (fileRemoval === 'now' && !this.pins.has(id) && this.removedOrLogged(id, 'of deleted media item')) this.repo.markFileGone(id)
    return true
  }

  list(query: Omit<ListQuery, 'after' | 'limit'> & { cursor?: string; limit?: number }): ListPage {
    const limit = Math.min(MAX_PAGE, Math.max(1, query.limit ?? DEFAULT_PAGE))
    const after = query.cursor ? decodeCursor(query.cursor) : undefined
    const items = this.repo.list({ ...query, after, limit: limit + 1 })
    const page = items.slice(0, limit)
    const last = page.at(-1)
    return { items: page, nextCursor: items.length > limit && last ? encodeCursor(last) : null }
  }

  /** Whether `viewer` may reach the item (`itemView`). */
  reaches(viewer: MediaCredential, item: { id: string; credential: string }): boolean {
    const isInChat = () => this.repo.isInChat(item.id)
    return maySeeItem(viewer, { credential: item.credential, get inChat() { return isInChat() } })
  }

  summary(viewer: MediaCredential): StorageSummary {
    const summary = emptySummary()
    for (const row of this.repo.summary(itemView(viewer))) {
      const kind = row.kind === 'video' ? summary.video : summary.image
      kind.count += Number(row.count)
      kind.bytes += Number(row.bytes)
      summary.total.count += Number(row.count)
      summary.total.bytes += Number(row.bytes)
    }
    return summary
  }

  /** After a chat write that can drop references: deletes every chat item no message references, leaving its file to
   *  the orphan sweep (MGEN-C-053, MGEN-C-057.4); answers the items it deleted. */
  afterChatWrite(): MediaItem[] {
    const now = this.clock.now()
    const deleted = this.repo.unreferencedChatItems().filter((item) => !this.held.has(item.id) && this.repo.markDeleted(item.id, now))
    for (const item of deleted) this.announce('media.deleted', item)
    return deleted
  }

  /** The media step of the orphan sweep (chat/attachment-janitor.ts). */
  sweepOrphans(graceMs: number): Promise<number> {
    return this.orphans.sweep(graceMs)
  }

  /** Boot recovery (MSTI-C-102): removes every record a store the daemon stopped during left not visible, with its
   *  file, and sends no notice. Files go first, so a stop during this repeats it at the next start; a record whose file
   *  cannot be removed now is logged and stays not visible until a later start removes it. */
  recoverStopped(): void {
    const removed = this.repo.storingIds().filter((id) => this.removedOrLogged(id, 'left by a stopped store'))
    if (removed.length > 0) this.db.transaction(() => this.repo.removeStoring(removed))
  }

  /** Removes `id`'s file now; a removal that fails is written to the log and the file is left to a later sweep or
   *  start (MSTI-C-103, MSTI-SF-5). */
  private removedOrLogged(id: string, whose: string): boolean {
    try {
      this.files.removeNow(id)
      return true
    } catch (error) {
      this.log(`[media] the file ${whose} ${id} could not be removed now, left for later: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  private announce(name: 'media.added' | 'media.deleted', item: MediaItem): void {
    this.events.publish({ name, data: { id: item.id, origin: item.origin }, credential: item.credential })
  }
}

function promptOf(resolved: Record<string, unknown>): string | null {
  return typeof resolved.prompt === 'string' ? resolved.prompt : null
}
