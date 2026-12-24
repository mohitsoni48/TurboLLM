// The one owner of job records and their transitions (MGEN-C-013, MGEN-C-044, MGEN-C-102): every state change goes
// through `apply`, which ignores events an ended job absorbs, stamps the time, persists the record, sends the job
// event and writes the log line. Progress and previews of a running job are held here in memory only.
import type { MediaClock } from '../clock'
import { applyJobEvent, isEnded, type JobEvent } from '../domain/job-state'
import { failureReason } from '../domain/failure-reason'
import { clampPercent, workflowPercent } from '../domain/percent'
import type { MediaEventSink } from '../events/media-event-hub'
import type { JobLog } from '../job-log'
import { fillString } from '../strings'
import { emptyProgress, endOf, type JobProgress, type JobRecord } from './job-record'
import type { JobRepository } from './job-repository'

export interface LiveJob {
  record: JobRecord
  progress: JobProgress
  /** Ends the job's backend work and saving when it is cancelled or the daemon stops. */
  abort: AbortController
}

export interface JobEnd {
  category?: string
  detail?: string | null
  mediaIds?: string[]
}

/** A state change worked out and not yet made the live job's state. */
interface JobStepTaken {
  record: JobRecord
  previousAt: number | null
  at: number
  interruptBackend: boolean
}

export class JobBook {
  private readonly live = new Map<string, LiveJob>()
  /** Set at daemon stop: the database closes, and the next boot records every unfinished job as interrupted. */
  private closed = false

  constructor(
    private readonly deps: {
      repo: JobRepository
      clock: MediaClock
      events: MediaEventSink
      log: JobLog
      /** Jobs ahead of a job in the queue. */
      aheadOf(id: string): number
    },
  ) {}

  add(record: JobRecord): LiveJob {
    const job: LiveJob = { record, progress: emptyProgress(), abort: new AbortController() }
    this.live.set(record.id, job)
    this.deps.repo.save(record)
    this.deps.log.stateChanged(record, null, this.deps.clock.now())
    this.publish(job)
    return job
  }

  liveJob(id: string): LiveJob | null {
    return this.live.get(id) ?? null
  }

  /** The record of a job, live or ended. */
  record(id: string): JobRecord | null {
    return this.live.get(id)?.record ?? this.deps.repo.get(id)
  }

  /** Applies one state event; returns whether it changed the state and whether the backend must be interrupted. */
  apply(job: LiveJob, event: JobEvent, end: JobEnd = {}): { changed: boolean; interruptBackend: boolean } {
    const step = this.stepOf(job, event, end)
    if (!step) return { changed: false, interruptBackend: false }
    this.deps.repo.save(step.record)
    this.enact(job, step)
    return { changed: true, interruptBackend: step.interruptBackend }
  }

  /** Cancels a job whose outputs are being saved (MSTI-C-008): its state is saved and made live at once, and its event
   *  is sent once `saving` has settled, so a subscriber that sees the job end finds nothing of its outputs left. */
  cancelAfterSave(job: LiveJob, saving: Promise<void>): { changed: boolean; interruptBackend: boolean } {
    const step = this.stepOf(job, 'cancel', {})
    if (!step) return { changed: false, interruptBackend: false }
    this.deps.repo.save(step.record)
    this.enact(job, step, saving)
    return { changed: true, interruptBackend: step.interruptBackend }
  }

  /** Writes `job`'s `done` record naming `mediaIds` without changing the live job, for the transaction that makes its
   *  items visible (MSTI-C-108); answers the step that makes it the job's state once that transaction has committed.
   *  Throws when the job can no longer end done (it ended, or the daemon is stopping). */
  saveDone(job: LiveJob, mediaIds: readonly string[]): () => void {
    const step = this.stepOf(job, 'done', { mediaIds: [...mediaIds] })
    if (!step) throw new Error(`job ${job.record.id} can no longer end done`)
    this.deps.repo.save(step.record)
    return () => this.enact(job, step)
  }

  /** Moves the job to freeing_gpu, naming the chat model it unloads in its event and snapshot (MGEN-C-030.6). */
  freeGpu(job: LiveJob, model: string): void {
    job.progress = { ...job.progress, model }
    this.apply(job, 'free_gpu')
  }

  /** A rendering job's step; the percent sent never goes down (MGEN-C-040.2). */
  progress(job: LiveJob, p: { step: number; total: number; nodesDone: number; nodesTotal: number }): void {
    if (job.record.state !== 'rendering') return
    const percent = clampPercent(job.progress.percent ?? 0, workflowPercent(p))
    job.progress = { ...job.progress, step: p.step, total: p.total, percent }
    this.publish(job)
  }

  /** Shows a stage of its own within the job's state (MGEN-C-003.1 starting_backend, MGEN-C-007.1 reconnecting). */
  stage(job: LiveJob, stage: string | null): void {
    if (isEnded(job.record.state) || job.progress.stage === stage) return
    job.progress = { ...job.progress, stage }
    this.publish(job)
  }

  preview(job: LiveJob, mime: string, bytes: Uint8Array): void {
    if (isEnded(job.record.state)) return
    const seq = job.progress.previewSeq + 1
    job.progress = { ...job.progress, previewSeq: seq, preview: { mime, bytes } }
    this.deps.events.publishPreview({ job: job.record.id, seq, mime, bytes, credential: job.record.credential })
  }

  /** Sends each queued job's event again after the jobs ahead of it changed (MGEN-C-021.1, .2). */
  aheadChanged(ids: readonly string[]): void {
    for (const id of ids) {
      const job = this.live.get(id)
      if (job?.record.state === 'queued') this.publish(job)
    }
  }

  /** Stops recording: work still settling after the daemon stop changes nothing. */
  close(): void {
    this.closed = true
    for (const job of this.live.values()) job.abort.abort()
  }

  liveJobs(): LiveJob[] {
    return [...this.live.values()]
  }

  /** The job as a status read and a subscriber's snapshot show it (MGEN-C-041). */
  snapshot(record: JobRecord): Record<string, unknown> {
    const job = this.live.get(record.id)
    const progress = job?.progress ?? emptyProgress()
    const ended = isEnded(record.state)
    return {
      id: record.id,
      state: record.state,
      stage: ended ? null : (progress.stage ?? record.state),
      model: progress.model,
      step: progress.step,
      total: progress.total,
      percent: progress.percent,
      jobs_ahead: ended ? 0 : this.deps.aheadOf(record.id),
      preview: progress.preview ? `/api/v1/media-generation/jobs/${encodeURIComponent(record.id)}/preview?seq=${progress.previewSeq}` : null,
      media_ids: record.media_ids,
      record,
      ...(ended ? { end: endOf(record) } : {}),
    }
  }

  /** The record `event` moves the job to, or null when the event changes nothing or the book is closed. */
  private stepOf(job: LiveJob, event: JobEvent, end: JobEnd): JobStepTaken | null {
    const before = job.record.state
    const step = applyJobEvent(before, event)
    if (!step.changed || this.closed) return null
    const now = this.deps.clock.now()
    const record: JobRecord = { ...job.record, state: step.state, timestamps: { ...job.record.timestamps, [step.state]: now } }
    if (step.state === 'done') record.media_ids = end.mediaIds ?? []
    if (step.state === 'failed' && end.category) {
      const reason = failureReason(end.category, end.detail ?? null)
      record.category = end.category
      record.reason = fillString(reason.reasonKey, { detail: reason.detail ?? '' })
    }
    return { record, previousAt: job.record.timestamps[before] ?? null, at: now, interruptBackend: step.interruptBackend }
  }

  /** Makes a saved step the live job's state: progress, the end of its work, the log line and the job event, sent at
   *  once or after `publishAfter` settles. */
  private enact(job: LiveJob, step: JobStepTaken, publishAfter?: Promise<void>): void {
    job.record = step.record
    const model = step.record.state === 'freeing_gpu' ? job.progress.model : null
    job.progress = { ...job.progress, stage: null, model }
    if (isEnded(step.record.state)) {
      job.progress = { ...job.progress, preview: null }
      job.abort.abort()
      this.live.delete(job.record.id)
    }
    this.deps.log.stateChanged(job.record, step.previousAt, step.at)
    const publish = () => this.publish(job)
    if (publishAfter === undefined) publish()
    else void publishAfter.then(publish, publish)
  }

  private publish(job: LiveJob): void {
    const { record, progress } = job
    const ended = isEnded(record.state)
    this.deps.events.publish({
      name: 'mgen.job',
      credential: record.credential,
      data: {
        id: record.id,
        state: record.state,
        stage: ended ? null : (progress.stage ?? record.state),
        model: progress.model,
        step: progress.step,
        total: progress.total,
        percent: progress.percent,
        jobs_ahead: ended ? 0 : this.deps.aheadOf(record.id),
        ...(ended ? { end: endOf(record) } : {}),
      },
    })
  }
}
