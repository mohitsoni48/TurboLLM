// Media on a forwarding device (MGEN-C-005.5, MGEN-C-008, MGEN-C-053.5, MGEN-C-053.9, MGEN-C-055.4-.7, MGEN-C-057.7,
// MGEN-C-058.4, MGEN-C-107): the files live on the media host and this device keeps a record that references them,
// no copy. Reads and the storage summary go to the host and name it while it cannot be reached; a read the host
// answers with the item deleted deletes it here too (error surfacing ERRS-C-010); a registration is uploaded to the
// host with a request key and refused while it cannot be reached; a delete, made directly or once no message here
// references the item, is queued and sent by the one delete task (delete-flush.ts) when the host can be reached.
import { randomUUID } from 'node:crypto'
import type { Readable } from 'node:stream'
import type { MediaClock } from '../../clock'
import { sniffContentType } from '../../domain/content-type'
import type { MediaItem } from '../../store/media-repository'
import { drainSource, type MediaStore } from '../../store/media-store'
import { verdictFromFields } from '../../nsfw/domain/verdict'
import type { RegistrationDetails } from '../../http/registration-body'
import type { ForwardedRecord, ForwardedRepository } from './forwarded-repository'
import type { ChosenLink, ForwardLink } from './forward-link'
import type { FileAsk, HostAnswer, HostFile, HostStream } from './link-media-client'
import { DeleteFlush } from './delete-flush'
import { readHostRecord } from './host-record'
import type { WarnLine } from '../../../observability/warn-line'

/** A registration the forwarding device could not complete, with the category it is refused with. */
export class ForwardRefusal extends Error {
  constructor(
    readonly category: string,
    readonly machine: string | undefined,
  ) {
    super(`media registration refused: ${category}`)
  }
}

/** A read of the media host: the value, the host out of reach, the host refusing this device's token (SB-18), the
 *  item deleted on the host (and so now here, ERRS-C-010.2), or the item not there. */
export type HostRead<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'host_unreachable'; machine: string }
  | { kind: 'forward_forbidden'; machine: string }
  | { kind: 'deleted' }
  | { kind: 'not_found' }

/** A registration as this device sends it on: the caller's details and whether the chat message exists yet. */
export interface ForwardedRegistration extends RegistrationDetails {
  /** `deferred` while an import has not written its chat yet (MediaStore RegisterInput.refs). */
  refs?: 'now' | 'deferred'
}

export interface ForwardedMediaDeps {
  store: MediaStore
  repo: ForwardedRepository
  link: ForwardLink
  clock: MediaClock
  warn: WarnLine
}

export class ForwardedMedia {
  /** The one task sending queued deletes; at daemon stop it ends and queued deletes stay queued for the next start. */
  private readonly deletes: DeleteFlush

  constructor(private readonly deps: ForwardedMediaDeps) {
    this.deletes = new DeleteFlush({ repo: deps.repo, link: deps.link, warn: deps.warn })
  }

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
      items.push(localItem(answer.body, { origin: job.origin, credential: job.credential, jobId: job.id, mode: job.mode, now: this.deps.clock.now() }))
    }
    for (const item of items) this.adopt(item, job.linkId)
    return true
  }

  /** The item's record, once the host confirms it still has it. */
  async read(item: MediaItem): Promise<HostRead<MediaItem>> {
    return this.readRecord(item.id, item)
  }

  async file(mediaId: string, signal: AbortSignal): Promise<HostRead<ReadableStream<Uint8Array>>> {
    const read = await this.fileSpan(mediaId, signal)
    if (read.kind !== 'ok') return read
    return read.value.kind === 'file' ? { kind: 'ok', value: read.value.body } : { kind: 'not_found' }
  }

  /** The item's file as the host answers a read asking for `ask`'s span: the whole file (200), the span (206), or
   *  unsatisfiable (416) (downloads-safety DLSF-C-050). */
  async fileSpan(mediaId: string, signal: AbortSignal, ask: FileAsk = {}): Promise<HostRead<Extract<HostFile, { kind: 'file' | 'unsatisfiable' }>>> {
    const link = this.hostOf(mediaId)
    if (!link) return { kind: 'not_found' }
    const answer = await link.client.mediaFile(mediaId, signal, ask)
    if (answer.kind === 'unreachable') return { kind: 'host_unreachable', machine: link.machine }
    if (answer.kind === 'refused') return answer.status === 403 ? { kind: 'forward_forbidden', machine: link.machine } : { kind: 'not_found' }
    return { kind: 'ok', value: answer }
  }

  /** The item's thumbnail as the host makes it; never kept on this device (MGGL-C-050.6). */
  async thumbnail(mediaId: string, signal: AbortSignal): Promise<HostRead<ReadableStream<Uint8Array>>> {
    return this.stream(mediaId, (client) => client.mediaThumbnail(mediaId, signal))
  }

  /** Whether the host of the item can be reached now, for an address that streams from it later (MGGL-C-050.4). */
  async reachable(mediaId: string): Promise<HostRead<true>> {
    return this.readRecord(mediaId, true)
  }

  /** Whether the chosen link's host can store media now (an import checks before it creates anything, MGGL-C-053). */
  async storeAvailability(): Promise<{ state: string; machine?: string }> {
    const availability = await this.deps.link.availability()
    return { state: availability.state, machine: availability.machine }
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

  /** Uploads one registered file to the host and records it here (MGEN-C-055.4-.6). The caller's request key goes to
   *  the host, and a retry with it answers the item already made (SB-15); the record keeps the host's created time
   *  (SB-16). */
  async register(details: ForwardedRegistration, source: ReadableStream<Uint8Array> | Readable, credential: string): Promise<MediaItem> {
    const earlier = details.requestKey ? this.deps.store.repo.byRequestKey(credential, details.requestKey) : null
    const availability = earlier ? null : await this.deps.link.availability()
    const link = this.deps.link.chosen()
    if (earlier || !availability || availability.state !== 'ready' || !link) {
      await drainSource(source)
      if (earlier) return earlier
      throw new ForwardRefusal(availability?.state ?? 'forward_not_configured', availability?.machine)
    }
    const staged = await this.deps.store.stageUpload(source)
    try {
      const sent = { origin: { kind: 'forwarded' }, prompt: details.prompt, mode: details.mode, request_key: details.requestKey ?? randomUUID(), ...(details.createdAt === null ? {} : { created_at: details.createdAt }) }
      const upload = { path: staged.path, mediaType: sniffContentType(staged.head), details: sent }
      const answer = await this.deps.link.withRetries(() => link.client.register(upload))
      if (answer.kind === 'unreachable') throw new ForwardRefusal('forward_unreachable', link.machine)
      if (answer.status >= 300) throw new ForwardRefusal(refusedCategory(answer), link.machine)
      const item = localItem(answer.body, { origin: details.origin, credential, jobId: null, mode: details.mode, now: this.deps.clock.now() })
      this.adopt(item, link.id, details.requestKey, details.refs)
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
    if (items.length > 0) void this.deletes.request()
  }

  /** The host deleted one of this device's items: it is deleted here too and announced once (MGEN-C-057.7). */
  hostDeleted(mediaId: string): void {
    if (this.isOnHost(mediaId)) this.deps.store.delete(mediaId, 'by_sweep')
  }

  /** No delete is sent from now on; the one under way finishes and records its answer. */
  stop(): void {
    void this.deletes.stop()
  }

  /** Resolves once the delete task under way, if any, has ended (the daemon's stop waits for it, ERRS-C-006.6). */
  settled(): Promise<void> {
    return this.deletes.settled()
  }

  /** Sends every queued delete of the chosen link's host, in order, stopping while the host cannot be reached. */
  flushDeletes(): Promise<void> {
    return this.deletes.request()
  }

  /** The host's record of the item: `value` when it is live there; deleted there, it is deleted here too. */
  private async readRecord<T>(mediaId: string, value: T): Promise<HostRead<T>> {
    const link = this.hostOf(mediaId)
    if (!link) return { kind: 'not_found' }
    const record = await readHostRecord(link.client, mediaId)
    if (record === 'unreachable') return { kind: 'host_unreachable', machine: link.machine }
    if (record === 'forbidden') return { kind: 'forward_forbidden', machine: link.machine }
    if (record === 'deleted') {
      this.hostDeleted(mediaId)
      return { kind: 'deleted' }
    }
    return record === 'live' ? { kind: 'ok', value } : { kind: 'not_found' }
  }

  private adopt(item: MediaItem, linkId: string, requestKey: string | null = null, refs: 'now' | 'deferred' = 'now'): void {
    this.deps.repo.markOnHost(item.id, linkId)
    this.deps.store.adoptRemote(item, requestKey, refs)
  }

  private async stream(mediaId: string, open: (client: ChosenLink['client']) => Promise<HostStream>): Promise<HostRead<ReadableStream<Uint8Array>>> {
    const link = this.hostOf(mediaId)
    if (!link) return { kind: 'not_found' }
    const opened = await open(link.client)
    if (opened.kind === 'unreachable') return { kind: 'host_unreachable', machine: link.machine }
    if (opened.kind === 'refused' && opened.status === 403) return { kind: 'forward_forbidden', machine: link.machine }
    return opened.kind === 'stream' ? { kind: 'ok', value: opened.body } : { kind: 'not_found' }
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
  own: { origin: Record<string, unknown>; credential: string; jobId: string | null; mode: string | null; now: number },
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
    createdAt: typeof host.created_at === 'number' ? host.created_at : own.now,
    deletedAt: null,
    verdict: verdictFromFields(host),
  }
}
