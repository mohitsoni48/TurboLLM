// The chat's only door to media generation (plan section 2): availability, intake and submission with their refusals,
// job status and cancel, the job event feed, the model wait, the media items a reply names and their bytes, and the
// reference rows a reply holds. Wraps `deps.media`; nothing else under chat/ imports the parent's internals.
import type { Readable } from 'node:stream'
import type { Context } from 'hono'
import type { SizePreset, WorkflowMode } from '../../contract/media-workflows'
import type { Deps } from '../../deps'
import { decideAccess, type MediaCredential } from '../../media/domain/access'
import type { MediaEvent } from '../../media/events/media-event-hub'
import { apiCredential, OWNER } from '../../media/http/credential'
import { failureBody } from '../../media/http/refusal'
import type { MediaWiring } from '../../media/http/register-media'
import type { SubmitOutcome } from '../../media/job-service'
import type { MediaItem } from '../../media/store/media-repository'
import { namesSizePreset, requestedWorkflow } from './domain/generation-fields'

/** A job's snapshot as the parent reads it (job-book.ts snapshot). */
export interface JobSnapshot {
  id: string
  state: string
  stage: string | null
  step: number
  total: number
  percent: number
  media_ids: string[]
  record: { state: string; mode: string; requested: Record<string, unknown>; resolved: Record<string, unknown>; workflow: { name: string; version: string }; ignored_fields: string[]; category: string | null; reason: string | null; origin: Record<string, unknown> }
  end?: Record<string, unknown>
}

/** One `mgen.job` event's data. */
export type JobEvent = Record<string, unknown> & { id: string; state: string }

export class ChatMediaPort {
  constructor(
    private readonly d: Deps,
    private readonly media: MediaWiring,
  ) {}

  /** The port of a daemon with media generation wired, or null. */
  static of(d: Deps): ChatMediaPort | null {
    return d.media ? new ChatMediaPort(d, d.media) : null
  }

  credentialOf(c: Context): MediaCredential {
    return apiCredential(c, this.d)
  }

  /** Whether the credential holds `media:generate`. */
  mayGenerate(credential: MediaCredential): boolean {
    return decideAccess({ credential, action: 'submit' }).result === 'allowed'
  }

  /** The parent's refusal body for `category` (its `error` object). */
  refusalBody(category: string, extra: Parameters<typeof failureBody>[1] = {}): ReturnType<typeof failureBody> {
    return failureBody(category, extra)
  }

  /** The size presets `given` (a send body or a tool call's arguments) needs: those of the workflow a job of `mode`
   *  runs, from the workflows capabilities read (MGWF-C-060, MGCH-C-101); none when its size names no preset, the
   *  workflow has none or the read is refused. */
  async sizePresets(mode: WorkflowMode, given: Record<string, unknown>): Promise<SizePreset[]> {
    if (!namesSizePreset(given)) return []
    const workflowId = requestedWorkflow(given)
    const read = await this.media.module.capabilities.read()
    if (!read.ok) return []
    const { active, workflows } = read.capabilities.modes[mode]
    return workflows.find((workflow) => workflow.id === (workflowId ?? active))?.presets ?? []
  }

  /** Checks, resolves against its workflow and submits one job under the parent's acceptance lock (MGWF-C-106); a
   *  field refusal answers `invalid_input` with its fields. */
  accept(body: Record<string, unknown>, image: Uint8Array | null, identity: string): Promise<SubmitOutcome> {
    const received = image ? { bytes: image, size: image.byteLength } : null
    return this.media.module.intake.accept(body, received, identity, (origin) => origin)
  }

  status(jobId: string): JobSnapshot | null {
    return this.media.module.jobs.status(jobId, OWNER) as JobSnapshot | null
  }

  cancel(jobId: string): Promise<string | null> {
    return this.media.module.jobs.cancel(jobId, OWNER)
  }

  /** How many jobs are live in the queue (running and queued), whoever submitted them. */
  liveJobCount(): number {
    const jobs = this.media.module.jobs.queueSnapshot(OWNER).jobs
    return Array.isArray(jobs) ? jobs.length : 0
  }

  /** The chat model the queue is loading again after a swap (its name, or '' when it names none), or null while it
   *  is not reloading. */
  reloadingModel(): string | null {
    const wait = this.media.module.status.modelWait()
    return wait.reads === 'mgen.stage.reloading' ? (wait.model ?? '') : null
  }

  /** Every media event from now until the returned function is called. */
  subscribe(listener: (event: MediaEvent) => void): () => void {
    return this.media.module.events.subscribe({ event: listener, preview: () => {} })
  }

  /** Every `mgen.job` event of `jobId` from now until the returned function is called. */
  followJob(jobId: string, listener: (event: JobEvent) => void): () => void {
    return this.subscribe((event) => {
      if (event.name === 'mgen.job' && event.data.id === jobId) listener(event.data as JobEvent)
    })
  }

  mediaItem(id: string): MediaItem | null {
    return this.media.store.get(id)
  }

  /** The item's bytes while it is live, or null. */
  liveMediaFile(id: string): Readable | null {
    return this.media.store.repo.isLive(id) ? this.media.store.file(id) : null
  }

  /** Whether a message of `convId` references media item `mediaId` (generated there, or copied into it by a fork). */
  chatReferencesMedia(convId: string, mediaId: string): boolean {
    const row = this.d.db.handle
      .prepare(`SELECT 1 FROM media_refs r JOIN messages m ON m.id = r.message_id WHERE r.kind = 'media' AND r.target_id = ? AND m.conv_id = ?`)
      .get(mediaId, convId)
    return row !== undefined
  }

  /** Message `messageId` references job `jobId` and the media items it already stored. */
  referenceJob(messageId: string, jobId: string, mediaIds: readonly string[]): void {
    this.media.store.repo.addRef(messageId, 'job', jobId)
    for (const id of mediaIds) this.media.store.repo.addRef(messageId, 'media', id)
  }
}
