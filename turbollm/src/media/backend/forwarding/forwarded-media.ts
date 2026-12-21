// Media on a forwarding device (MGEN-C-005.5, MGEN-C-008, MGEN-C-053.5, MGEN-C-053.9, MGEN-C-055.4-.7, MGEN-C-057.7,
// MGEN-C-058.4, MGEN-C-107): the files live on the media host and this device keeps a record that references them,
// no copy. Reads and the storage summary go to the host and name it while it cannot be reached; a registration is
// uploaded to the host with a request key and refused while it cannot be reached; a delete, made directly or once no
// message here references the item, is queued and sent when the host can be reached.
import { randomUUID } from 'node:crypto'
import type { Readable } from 'node:stream'
import type { MediaClock } from '../../clock'
import { sniffContentType } from '../../domain/content-type'
import type { MediaItem } from '../../store/media-repository'
import type { MediaStore } from '../../store/media-store'
import type { RegistrationDetails } from '../../http/registration-body'
import type { ForwardedRecord, ForwardedRepository } from './forwarded-repository'
import type { ForwardLink } from './forward-link'
import type { HostAnswer, HostStream } from './link-media-client'

/** A registration the forwarding device could not complete, with the category it is refused with. */
export class ForwardRefusal extends Error {
  constructor(
    readonly category: string,
    readonly machine: string | undefined,
  ) {
    super(`media registration refused: ${category}`)
  }
}

export type HostRead<T> = { kind: 'ok'; value: T } | { kind: 'host_unreachable'; machine: string } | { kind: 'not_found' }

export class ForwardedMedia {
  private flushing = false
  /** Set at daemon stop: the database closes, and queued deletes stay queued for the next start. */
  private stopped = false

  constructor(
    private readonly deps: { store: MediaStore; repo: ForwardedRepository; link: ForwardLink; clock: MediaClock },
  ) {}

  isOnHost(mediaId: string): boolean {
    return this.deps.repo.hostLinkOf(mediaId) !== null
  }

  /** Records a finished forwarded job's items on this device from the host's records; false when the host could not
   *  be read, so the job's end is taken again on the next resync. */
  async adoptOutputs(job: ForwardedRecord, mediaIds: readonly string[]): Promise<boolean> {
    const link = this.deps.link.byId(job.linkId)
    if (!link) return false
    const items: MediaItem[] = []
    for (const id of mediaIds) {
      const answer = await link.client.mediaRecord(id)
      if (answer.kind === 'unreachable' || answer.status >= 300) return false
      items.push(localItem(answer.body, { origin: job.origin, credential: job.credential, jobId: job.id, mode: job.mode, createdAt: this.deps.clock.now() }))
    }
    for (const item of items) this.adopt(item, job.linkId)
    return true
  }

  /** The item's record, once the host confirms it still has it. */
  async read(item: MediaItem): Promise<HostRead<MediaItem>> {
    const link = this.hostOf(item.id)
    if (!link) return { kind: 'not_found' }
    const answer = await link.client.mediaRecord(item.id)
    if (answer.kind === 'unreachable') return { kind: 'host_unreachable', machine: link.machine }
    return answer.status < 300 ? { kind: 'ok', value: item } : { kind: 'not_found' }
  }

  async file(mediaId: string, signal: AbortSignal): Promise<HostRead<ReadableStream<Uint8Array>>> {
    const link = this.hostOf(mediaId)
    if (!link) return { kind: 'not_found' }
    const opened: HostStream = await link.client.mediaFile(mediaId, signal)
    if (opened.kind === 'unreachable') return { kind: 'host_unreachable', machine: link.machine }
    return opened.kind === 'stream' ? { kind: 'ok', value: opened.body } : { kind: 'not_found' }
  }

  /** The machine name of the link chosen for media generation, or null when none is chosen. */
  chosenMachine(): string | null {
    return this.deps.link.chosen()?.machine ?? null
  }

  /** The host's storage summary for this device's link (MGEN-C-058.4). */
  async summary(): Promise<HostRead<HostAnswer & { kind: 'answer' }>> {
    const link = this.deps.link.chosen()
    if (!link) return { kind: 'not_found' }
    const answer = await link.client.summary()
    return answer.kind === 'unreachable' ? { kind: 'host_unreachable', machine: link.machine } : { kind: 'ok', value: answer }
  }

  /** Uploads one registered file to the host and records it here (MGEN-C-055.4-.6). */
  async register(details: RegistrationDetails, source: ReadableStream<Uint8Array> | Readable, credential: string): Promise<MediaItem> {
    const availability = await this.deps.link.availability()
    const link = this.deps.link.chosen()
    if (availability.state !== 'ready' || !link) throw new ForwardRefusal(availability.state, availability.machine)
    const staged = await this.deps.store.stageUpload(source)
    try {
      const sent = { origin: { kind: 'forwarded' }, prompt: details.prompt, mode: details.mode, request_key: randomUUID() }
      const upload = { path: staged.path, mediaType: sniffContentType(staged.head), details: sent }
      const answer = await this.deps.link.withRetries(() => link.client.register(upload))
      if (answer.kind === 'unreachable') throw new ForwardRefusal('forward_unreachable', link.machine)
      if (answer.status >= 300) throw new ForwardRefusal(refusedCategory(answer), link.machine)
      const item = localItem(answer.body, { origin: details.origin, credential, jobId: null, mode: details.mode, createdAt: this.deps.clock.now() })
      this.adopt(item, link.id)
      return item
    } finally {
      await this.deps.store.discardUpload(staged)
    }
  }

  /** Items this device deleted (directly, or once no message here references them): the host ones are queued for
   *  the host and sent now when it can be reached (MGEN-C-053.5, MGEN-C-053.9). */
  followDeleted(items: readonly MediaItem[]): void {
    for (const item of items) {
      const linkId = this.deps.repo.hostLinkOf(item.id)
      if (linkId) this.deps.repo.queueDelete(item.id, linkId, this.deps.clock.now())
    }
    if (items.length > 0) this.flushDeletes().catch((error: unknown) => console.warn(`[media] sending queued deletes failed: ${String(error)}`))
  }

  /** The host deleted one of this device's items: it is deleted here too and announced once (MGEN-C-057.7). */
  hostDeleted(mediaId: string): void {
    if (this.isOnHost(mediaId)) this.deps.store.delete(mediaId)
  }

  stop(): void {
    this.stopped = true
  }

  /** Sends every queued delete of the chosen link's host, in order, stopping while the host cannot be reached. */
  async flushDeletes(): Promise<void> {
    const link = this.deps.link.chosen()
    if (!link || this.flushing || this.stopped) return
    this.flushing = true
    try {
      for (let next = this.nextDelete(link.id); next; next = this.nextDelete(link.id)) {
        const answer = await link.client.deleteMedia(next)
        if (answer.kind === 'unreachable' || this.stopped) return
        this.deps.repo.deleteSent(next)
      }
    } finally {
      this.flushing = false
    }
  }

  private nextDelete(linkId: string): string | undefined {
    return this.stopped ? undefined : this.deps.repo.queuedDeletes(linkId)[0]
  }

  private adopt(item: MediaItem, linkId: string): void {
    this.deps.repo.markOnHost(item.id, linkId)
    this.deps.store.adoptRemote(item)
  }

  private hostOf(mediaId: string): ReturnType<ForwardLink['byId']> {
    const linkId = this.deps.repo.hostLinkOf(mediaId)
    return linkId ? this.deps.link.byId(linkId) : null
  }
}

/** The category a host refusal is passed on with: a token without `media:generate` is `forward_forbidden`. */
export function refusedCategory(answer: HostAnswer & { kind: 'answer' }): string {
  if (answer.status === 403) return 'forward_forbidden'
  const error = answer.body.error as { category?: unknown } | undefined
  return typeof error?.category === 'string' ? error.category : 'forward_unreachable'
}

/** This device's record of an item the host stores, from the host's record and this device's own origin. */
function localItem(
  host: Record<string, unknown>,
  own: { origin: Record<string, unknown>; credential: string; jobId: string | null; mode: string | null; createdAt: number },
): MediaItem {
  const numberOrNull = (value: unknown) => (typeof value === 'number' ? value : null)
  return {
    id: String(host.id),
    origin: own.origin,
    credential: own.credential,
    jobId: own.jobId,
    mode: typeof host.mode === 'string' ? host.mode : own.mode,
    resolved: (host.resolved as Record<string, unknown> | null) ?? null,
    prompt: typeof host.prompt === 'string' ? host.prompt : null,
    workflow: (host.workflow as { name: string; version: string } | null) ?? null,
    mediaType: String(host.media_type),
    bytes: Number(host.bytes),
    width: numberOrNull(host.width),
    height: numberOrNull(host.height),
    durationS: numberOrNull(host.duration_s),
    createdAt: own.createdAt,
    deletedAt: null,
  }
}
