// Jobs as the routes and the event channel see them (MGEN-C-002, MGEN-C-003, MGEN-C-010-013, MGEN-C-041,
// MGEN-C-043, MGEN-C-105): availability, submission with its refusals, status, cancel, the queue snapshot and the
// snapshot a subscriber gets first. Every read is filtered to what the reading credential may see.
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

export interface AvailabilityView {
  state: string
  modes: string[]
  machine?: string
}

export type SubmitOutcome =
  | { ok: true; id: string; state: string; jobs_ahead: number }
  | { ok: false; category: string; machine?: string }

export class MediaJobs {
  private lastAvailability: string | null = null

  constructor(
    private readonly deps: {
      backend: BackendSwitch
      queue: GenerationQueue
      status: QueueStatus
      events: MediaEventSink
      media: MediaRepository
      clock: MediaClock
    },
  ) {}

  /** The selected backend's availability; a change from the last one read is sent to subscribers (MGEN-C-004.2). */
  async availability(): Promise<AvailabilityView> {
    const read = await this.deps.backend.availability()
    const view: AvailabilityView = { state: read.state, modes: read.state === 'ready' ? [...this.deps.backend.modes()] : [], ...(read.machine ? { machine: read.machine } : {}) }
    this.noteAvailability(view)
    return view
  }

  /** Sends an availability state the daemon knows without asking the backend (a start under way). */
  noteAvailability(view: AvailabilityView): void {
    if (view.state === this.lastAvailability) return
    this.lastAvailability = view.state
    this.deps.events.publish({ name: 'mgen.availability', credential: null, data: { ...view } })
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

  /** The job's snapshot, or null when it does not exist or the viewer may not see it. */
  status(id: string, viewer: MediaCredential): Record<string, unknown> | null {
    const record = this.visibleRecord(id, viewer)
    return record ? this.deps.queue.book.snapshot(record) : null
  }

  /** Cancels a job the viewer may see; answers its state afterwards, or null for not found. */
  cancel(id: string, viewer: MediaCredential): string | null {
    if (!this.visibleRecord(id, viewer)) return null
    return this.deps.queue.cancel(id)
  }

  /** The latest preview frame of a live job the viewer may see. */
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

  /** What a subscriber receives first (MGEN-C-041.2, MGEN-C-105). */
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
  return { id: job.record.id, stage: job.progress.stage ?? job.record.state, percent: job.progress.percent }
}
