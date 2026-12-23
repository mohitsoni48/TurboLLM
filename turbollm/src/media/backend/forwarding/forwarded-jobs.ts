// Jobs on a forwarding device (MGEN-C-005, MGEN-C-006, MGEN-C-007, MGEN-C-043.5, MGEN-C-061, MGEN-C-107): a
// submission goes to the media host's queue with a request key, and the host's answer (its job ID, position or
// refusal) is this device's answer. The host's job events are mirrored into a local record under the host's job ID
// and sent on to this device's own subscribers unchanged; while the link is down the job shows `reconnecting`, and on
// reconnect it takes the host's current state. A cancel that cannot reach the host is delivered once it can.
import { createHash, randomUUID } from 'node:crypto'
import type { AvailabilityOwner } from '../../availability-owner'
import type { MediaClock } from '../../clock'
import { maySee, type MediaCredential } from '../../domain/access'
import { isEnded, JOB_STATES, type JobState } from '../../domain/job-state'
import type { FieldFailure } from '../../domain/submission'
import type { MediaEventSink } from '../../events/media-event-hub'
import type { AvailabilityView, JobService, SubmitOutcome } from '../../job-service'
import type { QueueStatus } from '../../queue/queue-status'
import type { JobRequest } from '../../queue/submission-intake'
import type { MediaRepository } from '../../store/media-repository'
import type { ForwardedMedia } from './forwarded-media'
import { refusedCategory } from './forwarded-media'
import type { ForwardedRecord, ForwardedRepository } from './forwarded-repository'
import type { ChosenLink, ForwardLink } from './forward-link'
import { MirroredJob } from './mirrored-job'
import type { HostEvent } from './server-sent-events'

/** Host job IDs whose events arrived before the submission's answer, kept until it does. */
const EARLY_JOBS_KEPT = 64

export interface ForwardedJobsDeps {
  link: ForwardLink
  repo: ForwardedRepository
  media: ForwardedMedia
  references: MediaRepository
  events: MediaEventSink
  /** The one availability owner (CHEF-C-108). */
  availability: AvailabilityOwner
  status: QueueStatus
  clock: MediaClock
  /** Runs `work` after every host event and resync step already taken, so a job's changes apply in order. */
  inOrder<T>(work: () => Promise<T> | T): Promise<T>
  /** Resolves once the host's event stream is open (or the wait gives up), so a job's first events are heard. */
  whenListening(): Promise<void>
}

export class ForwardedJobs implements JobService {
  private readonly live = new Map<string, MirroredJob>()
  private readonly early = new Map<string, HostEvent[]>()

  constructor(private readonly deps: ForwardedJobsDeps) {
    for (const record of deps.repo.unfinished()) this.live.set(record.id, MirroredJob.restored(record))
  }

  /** Asks the media host through the link and reports the answer to the availability owner (CHEF-C-081.3). */
  async availability(): Promise<AvailabilityView> {
    const owner = this.deps.availability
    const started = owner.probeStarted()
    const view = await this.deps.link.availability()
    owner.observe(view, started)
    return owner.current() ?? view
  }

  async submit(request: JobRequest, credential: string): Promise<SubmitOutcome> {
    const availability = await this.availability()
    const link = this.deps.link.chosen()
    if (availability.state !== 'ready' || !link) return { ok: false, category: availability.state, machine: availability.machine }
    await this.deps.whenListening()
    const requestKey = forwardKey(credential, request.requestKey)
    const body = { mode: request.mode, ...request.requested, origin: { kind: 'forwarded' }, request_key: requestKey }
    const answer = await this.deps.link.withRetries(() => link.client.submit(body, request.inputImage))
    if (answer.kind === 'unreachable') return { ok: false, category: 'forward_unreachable', machine: link.machine }
    if (answer.status >= 300) return { ok: false, category: refusedCategory(answer), machine: link.machine, fields: hostFields(answer.body) }
    const id = String(answer.body.id)
    const record = this.newRecord(id, link, request, credential, requestKey)
    await this.deps.inOrder(() => this.adopt(record))
    return { ok: true, id, state: String(answer.body.state), jobs_ahead: Number(answer.body.jobs_ahead ?? 0) }
  }

  status(id: string, viewer: MediaCredential): Record<string, unknown> | null {
    const job = this.live.get(id) ?? this.endedJob(id)
    if (!job || !maySee(viewer, job.record.credential)) return null
    return job.snapshot(this.deps.link.byId(job.record.linkId)?.machine ?? null)
  }

  async cancel(id: string, viewer: MediaCredential): Promise<string | null> {
    const job = this.live.get(id) ?? this.endedJob(id)
    if (!job || !maySee(viewer, job.record.credential)) return null
    if (isEnded(job.record.state)) return job.record.state
    const link = this.deps.link.byId(job.record.linkId)
    const answer = link ? await link.client.cancel(id) : { kind: 'unreachable' as const }
    if (answer.kind === 'unreachable') {
      this.deps.repo.setCancelPending(id, true)
      return job.record.state
    }
    return typeof answer.body.state === 'string' ? answer.body.state : job.record.state
  }

  preview(id: string, viewer: MediaCredential): { mime: string; bytes: Uint8Array } | null {
    const job = this.live.get(id)
    return job && maySee(viewer, job.record.credential) ? job.preview : null
  }

  queueSnapshot(viewer: MediaCredential): Record<string, unknown> {
    const live = [...this.live.values()]
    const running = live.find((job) => job.record.state !== 'queued') ?? null
    const visible = live.filter((job) => maySee(viewer, job.record.credential))
    return {
      ...this.deps.status.view(),
      running: running && maySee(viewer, running.record.credential) ? running.runningView() : null,
      queued: live.filter((job) => job.record.state === 'queued').length,
      jobs: visible.map((job) => job.snapshot(this.deps.link.byId(job.record.linkId)?.machine ?? null)),
    }
  }

  async snapshot(viewer: MediaCredential): Promise<Record<string, unknown>> {
    return { availability: await this.availability(), queue: this.queueSnapshot(viewer), model_wait: this.deps.status.modelWait() }
  }

  /** One event of the host's stream, taken in order (MGEN-C-005.2, MGEN-C-057.7). */
  async hostEvent(event: HostEvent): Promise<void> {
    const id = String(event.data.id ?? event.data.job ?? '')
    if (event.name === 'media.deleted') this.deps.media.hostDeleted(id)
    if (event.name === 'mgen.preview') this.live.get(id)?.hostPreview(event.data, this.deps.events)
    if (event.name !== 'mgen.job') return
    const job = this.live.get(id)
    if (job) await this.update(job, event.data)
    else if (!this.deps.repo.get(id)) this.keepEarly(id, event)
  }

  /** The link dropped: every job it carries shows `reconnecting` naming the host (MGEN-C-007.1). */
  linkDropped(linkId: string, machine: string): void {
    for (const job of this.live.values()) if (job.record.linkId === linkId) job.reconnecting(machine, this.deps.events)
  }

  /** The link is back: cancels made meanwhile are delivered, then every job takes the host's current state
   *  (MGEN-C-007.2, MGEN-C-043.5, MGEN-C-061.1). Stops at the first call the host does not answer. */
  async linkRestored(link: ChosenLink): Promise<void> {
    for (const id of this.deps.repo.pendingCancels(link.id)) {
      const answer = await link.client.cancel(id)
      if (answer.kind === 'unreachable') return
      this.deps.repo.setCancelPending(id, false)
    }
    for (const job of [...this.live.values()].filter((each) => each.record.linkId === link.id)) {
      const answer = await link.client.job(job.record.id)
      if (answer.kind === 'unreachable') return
      if (answer.status < 300) await this.update(job, answer.body)
    }
  }

  /** Cancels every chat job of this device that no message references any more (MGEN-C-053.7 on a forwarding
   *  device). */
  async cancelUnreferenced(): Promise<void> {
    for (const job of [...this.live.values()]) {
      if (job.record.origin.kind !== 'chat' || this.deps.references.isReferenced('job', job.record.id)) continue
      await this.cancel(job.record.id, { kind: 'owner', grant: null, identity: 'owner' })
    }
  }

  private async update(job: MirroredJob, data: Record<string, unknown>): Promise<void> {
    const state = data.state as JobState
    if (!JOB_STATES.includes(state) || isEnded(job.record.state)) return
    const end = (data.end ?? {}) as { media_ids?: unknown; category?: unknown; reason?: unknown }
    const mediaIds = Array.isArray(end.media_ids) ? end.media_ids.map(String) : []
    if (state === 'done' && !(await this.deps.media.adoptOutputs(job.record, mediaIds))) return
    const changed = job.take(state, data, { mediaIds, category: end.category, reason: end.reason, at: this.deps.clock.now() })
    if (changed) this.deps.repo.save(job.record, isEnded(state))
    if (isEnded(state)) this.live.delete(job.record.id)
    job.publish(this.deps.events)
  }

  private async adopt(record: ForwardedRecord): Promise<void> {
    if (this.live.has(record.id) || this.deps.repo.get(record.id)) return
    const job = new MirroredJob(record)
    this.live.set(record.id, job)
    this.deps.repo.save(record, false)
    const message = record.origin.kind === 'chat' ? record.origin.message : undefined
    if (typeof message === 'string' && this.deps.references.messageExists(message, String(record.origin.conversation ?? ''))) {
      this.deps.references.addRef(message, 'job', record.id)
    }
    const early = this.early.get(record.id) ?? []
    this.early.delete(record.id)
    for (const event of early) await this.hostEvent(event)
  }

  private keepEarly(id: string, event: HostEvent): void {
    const kept = this.early.get(id) ?? []
    kept.push(event)
    this.early.set(id, kept)
    if (this.early.size > EARLY_JOBS_KEPT) this.early.delete(this.early.keys().next().value as string)
  }

  private endedJob(id: string): MirroredJob | null {
    const record = this.deps.repo.get(id)
    return record ? MirroredJob.restored(record) : null
  }

  private newRecord(id: string, link: ChosenLink, request: JobRequest, credential: string, requestKey: string): ForwardedRecord {
    return {
      id,
      linkId: link.id,
      credential,
      origin: request.origin,
      mode: request.mode,
      requestKey,
      state: 'queued',
      mediaIds: [],
      category: null,
      reason: null,
      timestamps: { queued: this.deps.clock.now() },
    }
  }
}

/** The request key sent to the host: one derived from the caller's own key, so the caller's retry is one host job
 *  too (MGEN-C-012), or a new one per submission; a retry after a lost answer reuses it (MGEN-C-007.3). */
function forwardKey(credential: string, requestKey: string | null): string {
  if (requestKey === null) return randomUUID()
  return createHash('sha256').update(`${credential}\u0000${requestKey}`).digest('hex')
}

function hostFields(body: Record<string, unknown>): FieldFailure[] | undefined {
  const fields = (body.error as { fields?: unknown } | undefined)?.fields
  if (!Array.isArray(fields)) return undefined
  return fields.map((f: { field?: unknown; rule?: unknown }) => ({ field: String(f.field ?? ''), rule: String(f.rule ?? '') }))
}
