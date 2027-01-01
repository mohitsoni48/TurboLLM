// The image request flow (MGAP-C-030 to MGAP-C-032, MGAP-C-050.2, MGAP-C-104, MGAP-C-109): a repeated
// Idempotency-Key answers from the job it names before availability is read (SB-24); a retry identical to a request
// whose client left attaches to its job during the grace period; anything else is submitted through the parent's
// intake. The request then waits for its job's end with no time limit, and is answered from the job's record.
import type { MediaClock } from '../clock'
import type { MediaModule } from '../media-module'
import type { JobRecord } from '../queue/job-record'
import type { ReceivedImage } from '../queue/submission-intake'
import { OWNER } from '../http/credential'
import type { ApiCaller } from './api-caller'
import { type ApiFailure, apiFailure, parentFailure } from './api-failure'
import { ReattachBook } from './domain/reattach'
import { requestName } from './domain/request-fields'
import { JobEnds } from './job-ends'

/** value:mgap.disconnect_grace_s */
export const DISCONNECT_GRACE_MS = 60_000

export interface ImageRequest {
  id: string
  caller: ApiCaller
  endpoint: string
  submission: Record<string, unknown>
  image: ReceivedImage | null
  imageField: string
  fingerprint: string
  requestKey: string | null
  signal: AbortSignal
  /** Told the job ID as soon as the request has one. */
  onJob(id: string): void
}

export type ImageOutcome = { record: JobRecord } | { failure: ApiFailure } | { left: true }

export class ImageRequests {
  private readonly book: ReattachBook
  private readonly ends: JobEnds

  constructor(
    private readonly media: MediaModule,
    clock: MediaClock,
  ) {
    this.book = new ReattachBook({
      graceMs: DISCONNECT_GRACE_MS,
      timers: { set: (fn, ms) => clock.setTimeout(fn, ms), clear: (handle) => clock.clearTimeout(handle) },
      cancel: (jobId) => this.cancel(jobId),
    })
    this.ends = new JobEnds(media.events, (id) => media.queue.book.record(id), (id, state) => this.book.ended(id, state))
  }

  async run(request: ImageRequest): Promise<ImageOutcome> {
    const job = await this.jobOf(request)
    if ('failure' in job) return job
    request.onJob(job.id)
    this.book.openOn(request.id, { caller: request.caller.identity, fingerprint: request.fingerprint }, job.id)
    const record = await this.ends.wait(job.id, request.signal)
    if (!record) {
      this.book.close(request.id)
      return { left: true }
    }
    this.book.answered(request.id)
    return { record }
  }

  stop(): void {
    this.ends.stop()
  }

  /** The job the request answers from: the one its key names, the one it reattaches to, or a new one. */
  private async jobOf(request: ImageRequest): Promise<{ id: string } | { failure: ApiFailure }> {
    const keyed = request.requestKey === null ? null : this.media.queue.jobForKey(request.caller.identity, request.requestKey)
    const attached = keyed ?? (request.requestKey === null ? this.book.attachableJob(request.fingerprint) : null)
    if (attached) return { id: attached }
    const body = { ...request.submission, origin: { kind: 'api', request: request.endpoint } }
    const outcome = await this.media.intake.accept(body, request.image, request.caller.identity, (origin) => origin)
    if (outcome.ok) return { id: outcome.id }
    return { failure: parentFailure(outcome.category, { fields: outcome.fields, machine: outcome.machine }, (field) => requestName(field, request.imageField)) }
  }

  /** The grace period ended with nobody attached: the parent's cancel, as the owner's status view cancels. */
  private cancel(jobId: string): void {
    this.media.jobs.cancel(jobId, OWNER).catch((error: unknown) => console.warn(`[media-api] cancelling job ${jobId} failed: ${String(error)}`))
  }
}

/** The failure an image job that ended without images answers (MGAP-C-032). */
export function endedFailure(record: JobRecord): ApiFailure | null {
  if (record.state === 'done') return null
  if (record.state === 'cancelled') return apiFailure('cancelled')
  if (record.state === 'interrupted') return apiFailure('interrupted', {}, { reason: 'Interrupted when TurboLLM stopped' })
  return parentFailure(record.category ?? 'backend_failed', { reason: record.reason }, (field) => field)
}
