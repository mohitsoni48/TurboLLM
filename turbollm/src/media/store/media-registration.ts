// Registration and staging (MGEN-C-051, MGEN-C-055, MGEN-C-113, MSTI-C-106): a file from outside a job is checked
// against its request key and its chat message, staged in the temporary folder with the content check (an image or
// video within the cap), described, and placed through the record-then-file sequence (media-placement.ts). A job's
// outputs are staged and described here too.
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { finished } from 'node:stream/promises'
import type { MediaClock } from '../clock'
import { isAcceptedContent, mediaKind, sniffContentType } from '../domain/content-type'
import { MGEN_LIMITS } from '../domain/values'
import { PENDING } from '../nsfw/domain/verdict'
import { type ByteReader, imageDimensions } from './image-dimensions'
import { type MediaFiles, MediaTooLargeError, type StagedFile } from './media-files'
import type { MediaPlacement } from './media-placement'
import type { MediaItem, MediaRepository } from './media-repository'
import { videoFacts } from './video-facts'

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

/** What a stored item says about where it came from: the job, its prompt and mode, and when it was made. */
export interface ItemSource {
  job: { id: string; resolved: Record<string, unknown>; workflow: { name: string; version: string } | null } | null
  prompt: string | null
  mode: string | null
  createdAt?: number
}

export class MediaRegistration {
  constructor(
    private readonly repo: MediaRepository,
    private readonly files: MediaFiles,
    private readonly placement: MediaPlacement,
    private readonly clock: MediaClock,
  ) {}

  /** Registers one file under an origin (MGEN-C-055): the item already made under its request key, or a new item
   *  placed with its chat reference; `whenVisible` runs once it is visible, before it is announced. */
  async register(input: RegisterInput, whenVisible: (item: MediaItem) => void, signal?: AbortSignal): Promise<MediaItem> {
    const earlier = input.requestKey ? this.repo.byRequestKey(input.credential, input.requestKey) : null
    const refNow = input.origin.kind === 'chat' && input.refs !== 'deferred'
    if (earlier || (refNow && !this.repo.messageExists(String(input.origin.message), String(input.origin.conversation)))) {
      await drainSource(input.source)
      if (earlier) return earlier
      throw new MediaRejectedError('no_message')
    }
    const staged = await this.stage(input.source, signal)
    const item = await this.describeOrDiscard(staged, input.origin, input.credential, { job: null, prompt: input.prompt, mode: input.mode, createdAt: heldCreatedAt(input.createdAt, this.clock.now()) })
    await this.placement.place({
      entries: [{ item, staged }],
      requestKey: input.requestKey ?? null,
      withVisibility: () => {
        if (refNow) this.repo.addRef(String(input.origin.message), 'media', item.id)
        return () => whenVisible(item)
      },
    })
    return item
  }

  /** Streams a file into the temporary folder and keeps it only when it is an image or video within the cap. */
  async stage(source: ReadableStream<Uint8Array> | Readable, signal?: AbortSignal): Promise<StagedFile> {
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

  /** The record of a staged file, or the staged file discarded when it cannot be read. */
  async describeOrDiscard(staged: StagedFile, origin: Record<string, unknown>, credential: string, from: ItemSource): Promise<MediaItem> {
    try {
      return await this.describe(staged, origin, credential, from)
    } catch (error) {
      await this.files.discard(staged)
      throw error
    }
  }

  private async describe(staged: StagedFile, origin: Record<string, unknown>, credential: string, from: ItemSource): Promise<MediaItem> {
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
