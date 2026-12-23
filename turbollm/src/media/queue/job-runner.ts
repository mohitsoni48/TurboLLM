// Runs one job on the backend (MGEN-C-013, MGEN-C-040-043, MGEN-C-050, MGEN-C-051, MGEN-C-101): hands it over,
// follows its ordered events, stores its outputs, and ends it once. Events for any other job, or for this job after it
// ended, are dropped: an ended job absorbs them (MGEN-C-013.5).
import { BackendRefused, BackendUnreachable, type BackendEvent, type BackendInputs, type MediaBackend } from '../backend/contract'
import { isEnded } from '../domain/job-state'
import { MediaRejectedError, type MediaStore } from '../store/media-store'
import type { JobBook, LiveJob } from './job-book'

export interface RunningJob {
  job: LiveJob
  inputs: BackendInputs
  workflow: unknown
}

export class JobRunner {
  private current: { job: LiveJob; finished: () => void; saving: boolean } | null = null
  /** Each job whose outputs are being saved, until its store has finished or rolled back. */
  private readonly saves = new Map<string, Promise<void>>()

  constructor(
    private readonly book: JobBook,
    private readonly store: MediaStore,
    private readonly backend: MediaBackend,
    /** Renews the GPU hold's lease on every sign of life from a render (MGEN-C-034.3). */
    private readonly renew: () => void,
  ) {}

  /** Follows the backend's events; returns the unsubscribe. */
  listen(): () => void {
    return this.backend.subscribe((event) => this.hear(event))
  }

  /** Hands the job to the backend and resolves once the job has ended. */
  run(running: RunningJob): Promise<void> {
    const { job } = running
    return new Promise<void>((finished) => {
      this.current = { job, finished, saving: false }
      job.abort.signal.addEventListener('abort', () => this.settle(job), { once: true })
      if (isEnded(job.record.state)) {
        this.settle(job)
        return
      }
      const { id, mode } = job.record
      this.backend.accept({ id, mode, resolved: job.record.resolved }, running.inputs, running.workflow).catch((error: unknown) => this.notAccepted(job, error))
    })
  }

  /** The save of `id`'s outputs while it runs: it resolves once they are stored or rolled back; null when none runs. */
  savingOf(id: string): Promise<void> | null {
    return this.saves.get(id) ?? null
  }

  /** The backend did not take the job: unreachable, refused, or an error of neither kind, which is logged with its
   *  stack (CHEF-C-060 to CHEF-C-063). */
  private notAccepted(job: LiveJob, error: unknown): void {
    if (error instanceof BackendUnreachable) {
      this.book.apply(job, 'fail', { category: 'backend_unreachable', detail: error.message })
      return
    }
    if (!(error instanceof BackendRefused)) console.error(`[media] handing job ${job.record.id} to the backend failed:`, error)
    this.book.apply(job, 'fail', { category: 'backend_failed', detail: error instanceof Error ? error.message : String(error) })
  }

  /** The job the backend is working on, if any. */
  runningJob(): LiveJob | null {
    return this.current?.job ?? null
  }

  private hear(event: BackendEvent): void {
    const current = this.current
    if (!current || current.job.record.id !== event.jobId || isEnded(current.job.record.state)) return
    const { job } = current
    this.renew()
    if (event.type === 'stage') this.stage(job, event.stage)
    else if (event.type === 'progress') {
      this.book.apply(job, 'render')
      this.book.progress(job, event)
    } else if (event.type === 'preview') this.book.preview(job, event.mime, event.data)
    else if (event.type === 'failure') this.book.apply(job, 'fail', { category: event.category ?? 'backend_failed', detail: event.detail })
    else if (!current.saving) {
      current.saving = true
      this.follow(job.record.id, this.save(job, event))
    }
  }

  private stage(job: LiveJob, stage: 'starting' | 'rendering' | 'saving'): void {
    if (stage === 'rendering') this.book.apply(job, 'render')
    if (stage === 'saving') {
      this.book.apply(job, 'render')
      this.book.apply(job, 'save')
    }
  }

  private async save(job: LiveJob, event: Extract<BackendEvent, { type: 'outputs' }>): Promise<void> {
    this.book.apply(job, 'render')
    this.book.apply(job, 'save')
    if (event.resolved) job.record = { ...job.record, resolved: { ...job.record.resolved, ...event.resolved } }
    const facts = { ...job.record, workflow: job.record.workflow }
    try {
      const opens = event.outputs.map((output) => () => output.open())
      await this.store.storeOutputs(facts, opens, job.abort.signal, (mediaIds) => this.book.saveDone(job, mediaIds))
    } catch (error) {
      if (job.abort.signal.aborted) return
      if (error instanceof MediaRejectedError) {
        this.book.apply(job, 'fail', { category: error.reason === 'too_large' ? 'output_too_large' : 'output_unsupported' })
        return
      }
      this.book.apply(job, 'fail', { category: 'backend_failed', detail: error instanceof Error ? error.message : String(error) })
    }
  }

  private follow(id: string, saving: Promise<void>): void {
    this.saves.set(id, saving)
    saving.finally(() => this.saves.delete(id)).catch((error: unknown) => console.error(`[media] saving the outputs of job ${id} failed: ${String(error)}`))
  }

  /** The job ended (any way): the runner is free for the next one. */
  private settle(job: LiveJob): void {
    const current = this.current
    if (!current || current.job !== job) return
    this.current = null
    current.finished()
  }
}
