// The video endpoints (MGAP-C-040 to MGAP-C-046, MGAP-C-105, MGAP-C-106, MGAP-C-112): create answers at once with
// the Video object; retrieve, list, content and delete read the parent's job and media through the API's own record
// of which caller made each video. A video another remote credential made, a chat job and an unknown ID all read as
// not found. Delete marks the video first, then cancels its job and deletes its media, so a delete the daemon stopped
// during is finished at the next boot.
import type { MediaClock } from '../clock'
import { type MediaCredential, maySee } from '../domain/access'
import { OWNER } from '../http/credential'
import type { MediaModule } from '../media-module'
import type { ReceivedImage } from '../queue/submission-intake'
import type { ApiCaller } from './api-caller'
import { type ApiFailure, apiFailure, parentFailure } from './api-failure'
import type { ApiVideoRepository, ApiVideoRow } from './api-video-repository'
import { requestName } from './domain/request-fields'
import { listVideos } from './domain/video-list'
import { type JobSnapshot, VideoObjects } from './video-object'

export type VideoAnswer = { body: Record<string, unknown> } | { failure: ApiFailure }

export interface VideoCreate {
  caller: ApiCaller
  submission: Record<string, unknown>
  ignored: string[]
  image: ReceivedImage | null
  imageField: string
  requestKey: string | null
}

export interface VideoFound {
  row: ApiVideoRow
  snapshot: JobSnapshot
}

export class Videos {
  private readonly objects = new VideoObjects()

  constructor(
    private readonly deps: { media: MediaModule; repo: ApiVideoRepository; clock: MediaClock },
  ) {}

  async create(request: VideoCreate): Promise<VideoAnswer> {
    const { media, repo } = this.deps
    const keyed = request.requestKey === null ? null : media.queue.jobForKey(request.caller.identity, request.requestKey)
    const keyedRow = keyed ? repo.get(keyed) : null
    if (keyedRow) return this.answerOf(keyedRow, request.caller.credential)
    const body = { ...request.submission, origin: { kind: 'api', request: 'videos.create' } }
    const outcome = await media.intake.accept(body, request.image, request.caller.identity, (origin) => origin)
    if (!outcome.ok) {
      const name = (field: string) => requestName(field, request.imageField)
      return { failure: parentFailure(outcome.category, { fields: outcome.fields, machine: outcome.machine }, name) }
    }
    const record = media.queue.book.record(outcome.id)
    repo.add({
      id: outcome.id,
      credential: request.caller.identity,
      callerKind: request.caller.kind,
      createdAt: record?.timestamps.queued ?? this.deps.clock.now(),
      request: { ignored: request.ignored },
    })
    const row = repo.get(outcome.id)
    return row ? this.answerOf(row, request.caller.credential) : { failure: apiFailure('not_found', { id: outcome.id }) }
  }

  retrieve(id: string, caller: ApiCaller): VideoAnswer {
    const found = this.visible(id, caller)
    return found ? { body: this.objectOf(found) } : { failure: notFound(id) }
  }

  list(caller: ApiCaller, query: { limit?: string; after?: string; order?: string }): VideoAnswer {
    const rows = this.deps.repo.listed()
    const records = rows.map((row) => ({ id: row.id, created: row.createdAt, origin: 'api', creator: row.credential, deleted: false }))
    const page = listVideos(records, caller, query)
    const data = page.data.flatMap((id) => {
      const found = this.visible(id, caller)
      return found ? [this.objectOf(found)] : []
    })
    return { body: { ...page, data } }
  }

  /** The video `id` when `caller` may see it, with its job's status read. */
  visible(id: string, caller: ApiCaller): VideoFound | null {
    const row = this.deps.repo.get(id)
    if (!row || row.deletedAt !== null || !maySee(caller.credential, row.credential, 'own_records')) return null
    const snapshot = this.deps.media.jobs.status(id, caller.credential) as JobSnapshot | null
    return snapshot ? { row, snapshot } : null
  }

  /** The Video object of a found video. */
  objectOf(found: VideoFound): Record<string, unknown> {
    return this.objects.of(found.snapshot, ignoredOf(found.row))
  }

  async delete(id: string, caller: ApiCaller): Promise<VideoAnswer> {
    if (!this.visible(id, caller)) return { failure: notFound(id) }
    this.deps.repo.markDeleted(id, this.deps.clock.now())
    await this.finishDelete(id, caller.credential)
    this.objects.forget(id)
    return { body: { id, object: 'video.deleted', deleted: true } }
  }

  /** Finishes every delete the daemon stopped during: no caller asks, so it acts as the owner, a system action that
   *  sees every job (MSTI-SF-4). */
  async completeInterruptedDeletes(): Promise<void> {
    for (const row of this.deps.repo.deleted()) await this.finishDelete(row.id, OWNER)
  }

  /** Cancels the video's job, waits until its outputs are no longer being saved (a save the cancel stopped keeps
   *  nothing, MSTI-C-008), and deletes its media items with their files now (MGAP-C-106); each step does nothing when
   *  already done. */
  private async finishDelete(id: string, reader: MediaCredential): Promise<void> {
    const { media } = this.deps
    await media.jobs.cancel(id, reader)
    await media.queue.saved(id)
    const record = media.queue.book.record(id)
    for (const mediaId of record?.media_ids ?? []) media.store.delete(mediaId, 'now')
  }

  private answerOf(row: ApiVideoRow, reader: MediaCredential): VideoAnswer {
    const snapshot = this.deps.media.jobs.status(row.id, reader) as JobSnapshot | null
    return snapshot ? { body: this.objects.of(snapshot, ignoredOf(row)) } : { failure: notFound(row.id) }
  }
}

function ignoredOf(row: ApiVideoRow): string[] {
  const ignored = row.request.ignored
  return Array.isArray(ignored) ? ignored.map(String) : []
}

export function notFound(id: string): ApiFailure {
  return apiFailure('not_found', { id })
}
