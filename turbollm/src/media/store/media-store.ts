// The media store (MGEN-C-050-058, MGEN-C-108): stores a job's outputs, registers files from outside a job, reads,
// lists, deletes and sums items, follows chat deletes through the reference index, and removes the files of deleted
// items once the orphan grace has passed. Every change is announced after it is committed (MGEN-C-057).
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { finished } from 'node:stream/promises'
import type { ConversationStore } from '../../chat/db'
import type { MediaClock } from '../clock'
import type { MediaCredential } from '../domain/access'
import { isAcceptedContent, mediaKind, sniffContentType } from '../domain/content-type'
import { emptySummary, type StorageSummary } from '../domain/storage-summary'
import { MGEN_LIMITS } from '../domain/values'
import { PENDING } from '../nsfw/domain/verdict'
import type { MediaEventSink } from '../events/media-event-hub'
import { type ByteReader, imageDimensions } from './image-dimensions'
import { videoFacts } from './video-facts'
import { type MediaFiles, MediaTooLargeError, type StagedFile } from './media-files'
import { MediaPins } from './media-pins'
import { type ListQuery, type MediaItem, MediaRepository } from './media-repository'

/** Why a file was not stored: not an image or video, past the per-file cap, or under a chat message that does not
 *  exist (SB-17). */
export class MediaRejectedError extends Error {
  constructor(readonly reason: 'unsupported' | 'too_large' | 'no_message') {
    super(REJECTIONS[reason])
  }
}

const REJECTIONS = {
  unsupported: 'the file is not an image or video',
  too_large: 'the file is larger than the allowed size',
  no_message: 'the origin message does not exist in that chat',
}

/** The job facts a stored output carries (MGEN-C-050.3). */
export interface JobFacts {
  id: string
  origin: Record<string, unknown>
  credential: string
  mode: string
  resolved: Record<string, unknown>
  workflow: { name: string; version: string } | null
}

export interface RegisterInput {
  source: ReadableStream<Uint8Array> | Readable
  origin: Record<string, unknown>
  credential: string
  prompt: string | null
  mode: string | null
  /** A retried registration with the same key from the same credential answers the item already made (MGEN-C-055.5). */
  requestKey?: string | null
  /** The created time to record (SF-3, epoch ms), held between 0 and now; now when absent. */
  createdAt?: number | null
  /** `deferred`: the chat origin's message is written later (an import writes its chat last, in one unit), so no
   *  reference is made now and the message need not exist yet; the item is held from the orphan follow until then. */
  refs?: 'now' | 'deferred'
}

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
  private readonly db: ConversationStore

  constructor(
    db: ConversationStore,
    private readonly files: MediaFiles,
    private readonly clock: MediaClock,
    private readonly events: MediaEventSink,
  ) {
    this.db = db
    this.repo = new MediaRepository(db.handle)
  }

  /** Stages every output, and only when each is an image or video within the cap moves them all into place and
   *  records them, referenced by every message that references the job. Nothing is kept on any failure or abort. */
  async storeOutputs(job: JobFacts, sources: (() => Promise<ReadableStream<Uint8Array>>)[], signal: AbortSignal): Promise<MediaItem[]> {
    const staged: StagedFile[] = []
    try {
      for (const open of sources) staged.push(await this.stageMedia(await open(), signal))
      signal.throwIfAborted()
      const items = await Promise.all(staged.map((file) => this.describe(file, job.origin, job.credential, { job, prompt: promptOf(job.resolved), mode: job.mode })))
      for (const [index, item] of items.entries()) await this.files.commit(staged[index], item.id)
      this.db.transaction(() => {
        for (const item of items) this.repo.insert(item)
        this.repo.refsFollowJob(job.id, items.map((item) => item.id))
      })
      for (const item of items) this.announce('media.added', item)
      return items
    } catch (error) {
      await Promise.all(staged.map((file) => this.files.discard(file)))
      throw error
    }
  }

  /** Registers one file under an origin (MGEN-C-055); a chat origin's message then references it. */
  async register(input: RegisterInput, signal?: AbortSignal): Promise<MediaItem> {
    const earlier = input.requestKey ? this.repo.byRequestKey(input.credential, input.requestKey) : null
    const refNow = input.origin.kind === 'chat' && input.refs !== 'deferred'
    if (earlier || (refNow && !this.repo.messageExists(String(input.origin.message), String(input.origin.conversation)))) {
      await drainSource(input.source)
      if (earlier) return earlier
      throw new MediaRejectedError('no_message')
    }
    const staged = await this.stageMedia(input.source, signal)
    try {
      const createdAt = heldCreatedAt(input.createdAt, this.clock.now())
      const item = await this.describe(staged, input.origin, input.credential, { job: null, prompt: input.prompt, mode: input.mode, createdAt })
      await this.files.commit(staged, item.id)
      if (!refNow && input.origin.kind === 'chat') this.held.add(item.id)
      this.db.transaction(() => {
        this.repo.insert(item, input.requestKey ?? null)
        if (refNow) this.repo.addRef(String(input.origin.message), 'media', item.id)
      })
      this.announce('media.added', item)
      return item
    } catch (error) {
      await this.files.discard(staged)
      throw error
    }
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
    return this.stageMedia(source, signal)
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
    return this.files.exists(id) ? this.files.pathOf(id) : null
  }

  /** Deletes one item (MGEN-C-054); deleting an item already deleted changes nothing. */
  delete(id: string): boolean {
    const item = this.repo.get(id)
    if (!item) return false
    if (this.repo.markDeleted(id, this.clock.now())) this.announce('media.deleted', item)
    return true
  }

  /** Deletes one item and removes its file at once (media-generation/api MGAP-C-044.3), unless an export pins it. */
  async deleteNow(id: string): Promise<boolean> {
    if (!this.delete(id)) return false
    if (this.pins.has(id)) return true
    await this.files.remove(id)
    this.repo.markFileGone(id)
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

  summary(viewer: MediaCredential): StorageSummary {
    const summary = emptySummary()
    for (const row of this.repo.summary(viewer.kind === 'link' ? viewer.identity : undefined)) {
      const kind = row.kind === 'video' ? summary.video : summary.image
      kind.count += Number(row.count)
      kind.bytes += Number(row.bytes)
      summary.total.count += Number(row.count)
      summary.total.bytes += Number(row.bytes)
    }
    return summary
  }

  /** After a chat write that can drop references: marks every chat item no message references deleted and
   *  announces it (MGEN-C-053, MGEN-C-057.4). */
  afterChatWrite(): MediaItem[] {
    const now = this.clock.now()
    const deleted = this.repo.unreferencedChatItems().filter((item) => !this.held.has(item.id) && this.repo.markDeleted(item.id, now))
    for (const item of deleted) this.announce('media.deleted', item)
    return deleted
  }

  /** The media step of the orphan sweep (chat/attachment-janitor.ts): removes the file of every item deleted at least
   *  `graceMs` ago, and every file in place that no record names. */
  async sweepOrphans(graceMs: number): Promise<number> {
    const before = this.clock.now() - graceMs
    let removed = 0
    for (const id of this.repo.deletedWithFiles(before).filter((each) => !this.pins.has(each))) {
      await this.files.remove(id)
      this.repo.markFileGone(id)
      removed++
    }
    const stored = this.files.storedIds()
    const known = this.repo.knownIds(stored)
    for (const id of stored.filter((each) => !known.has(each))) {
      await this.files.remove(id)
      removed++
    }
    return removed
  }

  private async stageMedia(source: ReadableStream<Uint8Array> | Readable, signal?: AbortSignal): Promise<StagedFile> {
    let staged: StagedFile
    try {
      staged = await this.files.stage(source, MGEN_LIMITS.mediaMaxBytes, signal)
    } catch (error) {
      if (error instanceof MediaTooLargeError) throw new MediaRejectedError('too_large')
      throw error
    }
    if (!isAcceptedContent(sniffContentType(staged.head), 'output')) {
      await this.files.discard(staged)
      throw new MediaRejectedError('unsupported')
    }
    return staged
  }

  private async describe(
    staged: StagedFile,
    origin: Record<string, unknown>,
    credential: string,
    from: { job: JobFacts | null; prompt: string | null; mode: string | null; createdAt?: number },
  ): Promise<MediaItem> {
    const mediaType = sniffContentType(staged.head)
    const size = await this.files.withReader(staged.path, (read) => sizeAndDuration(mediaType, read))
    return {
      id: randomUUID(),
      origin,
      credential,
      jobId: from.job?.id ?? null,
      mode: from.mode,
      resolved: from.job?.resolved ?? null,
      prompt: from.prompt,
      workflow: from.job?.workflow ?? null,
      mediaType,
      bytes: staged.bytes,
      width: size?.width ?? null,
      height: size?.height ?? null,
      durationS: size?.durationS ?? null,
      createdAt: from.createdAt ?? this.clock.now(),
      deletedAt: null,
      sha256: staged.sha256,
      verdict: PENDING,
    }
  }

  private announce(name: 'media.added' | 'media.deleted', item: MediaItem): void {
    this.events.publish({ name, data: { id: item.id, origin: item.origin }, credential: item.credential })
  }
}

/** Width and height of an image, or width, height and duration of a video (MGEN-C-050.3), or null when unreadable. */
async function sizeAndDuration(mediaType: string, read: ByteReader): Promise<{ width: number; height: number; durationS: number | null } | null> {
  if (mediaKind(mediaType) === 'video') return videoFacts(mediaType, read)
  const size = await imageDimensions(mediaType, read)
  return size ? { ...size, durationS: null } : null
}

/** Reads an upload to its end without keeping it, so the request that carried it completes. */
export async function drainSource(source: ReadableStream<Uint8Array> | Readable): Promise<void> {
  if (source instanceof Readable) {
    source.resume()
    await finished(source)
    return
  }
  await source.pipeTo(new WritableStream())
}

/** A created time a registration gave, held between 0 and now (P3); now when none was given. */
function heldCreatedAt(given: number | null | undefined, now: number): number {
  return typeof given === 'number' && Number.isFinite(given) ? Math.min(now, Math.max(0, Math.round(given))) : now
}

function promptOf(resolved: Record<string, unknown>): string | null {
  return typeof resolved.prompt === 'string' ? resolved.prompt : null
}

function encodeCursor(item: MediaItem): string {
  return Buffer.from(JSON.stringify([item.createdAt, item.id])).toString('base64url')
}

function decodeCursor(cursor: string): { createdAt: number; id: string } | undefined {
  try {
    const [createdAt, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as [number, string]
    return typeof createdAt === 'number' && typeof id === 'string' ? { createdAt, id } : undefined
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}
