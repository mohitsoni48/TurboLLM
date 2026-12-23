// Jobs as the routes and the event channel see them (MGEN-C-002, MGEN-C-003, MGEN-C-010-013, MGEN-C-041,
// MGEN-C-043, MGEN-C-105): availability, submission with its refusals, status, cancel, the queue snapshot and the
// snapshot a subscriber gets first. Every read is filtered to what the reading credential may see.
import type { AvailabilityOwner } from './availability-owner'
import type { BackendSwitch } from './backend/backend-switch'
import type { MediaClock } from './clock'
import { maySee, type MediaCredential } from './domain/access'
import { REFUSING_STATES } from './domain/availability'
import type { MediaEventSink } from './events/media-event-hub'
import type { GenerationQueue } from './queue/generation-queue'
import type { LiveJob } from './queue/job-book'
import type { JobRecord } from './queue/job-record'
import type { JobRequest } from './queue/submission-intake'
import type { QueueStatus } from './queue/queue-status'
import type { MediaRepository } from './store/media-repository'
import type { AvailabilityView, JobService, SubmitOutcome } from './job-service'

export class MediaJobs implements JobService {
  constructor(
    private readonly deps: {
      /** The one availability owner: every probe and note reports to it, and it alone publishes (CHEF-C-108). */
      availability: AvailabilityOwner
      backend: BackendSwitch
      queue: GenerationQueue
      status: QueueStatus
      events: MediaEventSink
      media: MediaRepository
      clock: MediaClock
    },
  ) {}

  /** Probes the backend and reports the answer to the owner; answers what the owner then holds, so a probe that
   *  answers after a newer one answers the newer state (CHEF-C-082). */
  async availability(): Promise<AvailabilityView> {
    const owner = this.deps.availability
    const started = owner.probeStarted()
    const read = await this.deps.backend.availability()
    const view: AvailabilityView = { state: read.state, modes: read.state === 'ready' ? [...this.deps.backend.modes()] : [], ...(read.machine ? { machine: read.machine } : {}) }
    owner.observe(view, started)
    return owner.current() ?? view
  }

  /** Reports an availability state the daemon knows without asking the backend (a start under way). */
  noteAvailability(view: AvailabilityView): void {
    this.deps.availability.observe(view, this.deps.availability.probeStarted())
  }

  async submit(request: JobRequest, credential: string): Promise<SubmitOutcome> {
    const availability = await this.availability()
    if (REFUSING_STATES.includes(availability.state)) return { ok: false, category: availability.state, machine: availability.machine }
    if (availability.state === 'ready' && !availability.modes.includes(request.mode)) return { ok: false, category: 'mode_not_served' }
    const answer = this.deps.queue.submit(request, credential)
    if (!answer.ok) return answer
    if (request.origin.kind === 'chat' && answer.state === 'queued') this.referenceFromChat(answer.id, request.origin)
    return { ok: true, id: answer.id, state: answer.state, jobs_ahead: answer.jobsAhead }
  }

  status(id: string, viewer: MediaCredential): Record<string, unknown> | null {
    const record = this.visibleRecord(id, viewer)
    return record ? this.deps.queue.book.snapshot(record) : null
  }

  cancel(id: string, viewer: MediaCredential): Promise<string | null> {
    if (!this.visibleRecord(id, viewer)) return Promise.resolve(null)
    return Promise.resolve(this.deps.queue.cancel(id))
  }

  preview(id: string, viewer: MediaCredential): { mime: string; bytes: Uint8Array } | null {
    if (!this.visibleRecord(id, viewer)) return null
    return this.deps.queue.book.liveJob(id)?.progress.preview ?? null
  }

  queueSnapshot(viewer: MediaCredential): Record<string, unknown> {
    const book = this.deps.queue.book
    const live = this.deps.queue.order().flatMap((id) => {
      const job = book.liveJob(id)
      return job ? [job] : []
    })
    const runningId = this.deps.queue.runningId()
    const running = live.find((job) => job.record.id === runningId) ?? null
    const visible = live.filter((job) => maySee(viewer, job.record.credential))
    return {
      ...this.deps.status.view(),
      running: running && maySee(viewer, running.record.credential) ? runningView(running) : null,
      queued: live.length - (running ? 1 : 0),
      jobs: visible.map((job) => book.snapshot(job.record)),
    }
  }

  async snapshot(viewer: MediaCredential): Promise<Record<string, unknown>> {
    return { availability: await this.availability(), queue: this.queueSnapshot(viewer), model_wait: this.deps.status.modelWait() }
  }

  private visibleRecord(id: string, viewer: MediaCredential): JobRecord | null {
    const record = this.deps.queue.book.record(id)
    return record && maySee(viewer, record.credential) ? record : null
  }

  /** A job submitted from a chat message is referenced by it, so deleting the message cancels it (MGEN-C-053). */
  private referenceFromChat(jobId: string, origin: Record<string, unknown>): void {
    const message = typeof origin.message === 'string' ? origin.message : null
    if (message && this.deps.media.messageExists(message, String(origin.conversation ?? ''))) this.deps.media.addRef(message, 'job', jobId)
  }
}

function runningView(job: LiveJob): Record<string, unknown> {
  const { stage, step, total, percent } = job.progress
  return { id: job.record.id, stage: stage ?? job.record.state, step, total, percent }
}
