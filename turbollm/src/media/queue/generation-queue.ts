// The generation queue (MGEN-C-012, MGEN-C-020-022, MGEN-C-030, MGEN-C-043, MGEN-C-103): one FIFO across every
// origin and credential, one job on the backend at a time. The queue takes the GPU hold before its first render and
// gives it back once it has drained, so a run of jobs costs one unload and one reload (MGEN-C-030.2).
import { randomUUID } from 'node:crypto'
import type { BackendInputs, MediaBackend } from '../backend/contract'
import type { MediaClock } from '../clock'
import type { QueueModel } from '../domain/queue-model'
import type { BackendReadiness } from './backend-starter'
import type { JobBook, LiveJob } from './job-book'
import type { JobRecord } from './job-record'
import type { JobRunner } from './job-runner'
import type { JobRequest } from './submission-intake'

/** The GPU hold as the queue uses it (implemented over the ComfyUI guard's counted holders). */
export interface QueueGpuHold {
  /** Takes the queue's hold; `freeing` is called with the chat model's name when this takes its GPU memory. Resolves
   *  once free. */
  acquire(freeing: (model: string) => void): Promise<void>
  /** Gives the queue's hold back (the queue drained). */
  release(): void
  /** A sign of life from a render, renewing the hold's lease. */
  renew(): void
  /** The daemon is stopping: the hold is kept as it is, so the swapped-out model is loaded at the next start from the
   *  swap record, not now (MGEN-C-060.3). */
  stop(): void
}

/** Brings a stopped backend up before a job runs on it (MGEN-C-003). */
export type BackendStart = (job: LiveJob) => Promise<BackendReadiness>

export type SubmitResult =
  | { ok: true; id: string; state: string; jobsAhead: number }
  | { ok: false; category: 'queue_full' }

export interface QueueListener {
  /** A job joined the queue. */
  submitted(): void
  /** A job left the queue (it ended). */
  ended(): void
  /** The next job started, so one fewer job waits. */
  started(): void
}

/** How many jobs wait in `model`, the running one not counted (the model-wait count, MGEN-C-031.2). */
export function waitingJobs(model: QueueModel, book: JobBook): number {
  return model.jobs().filter((id) => book.liveJob(id)?.record.state === 'queued').length
}

export class GenerationQueue {
  readonly book: JobBook
  private readonly model: QueueModel
  private readonly runner: JobRunner
  private readonly inputs = new Map<string, { inputs: BackendInputs; workflow: unknown }>()
  private readonly unlisten: () => void
  private draining: Promise<void> | null = null
  private stopped = false
  /** The job the queue has taken from the waiting line: starting the backend, freeing the GPU or rendering. */
  private current: LiveJob | null = null

  constructor(
    private readonly deps: {
      backend: MediaBackend
      book: JobBook
      model: QueueModel
      runner: JobRunner
      hold: QueueGpuHold
      clock: MediaClock
      startBackend: BackendStart
      listener: QueueListener
    },
  ) {
    this.book = deps.book
    this.model = deps.model
    this.runner = deps.runner
    this.unlisten = this.runner.listen()
  }

  /** Remembers the request keys of stored records, so a key stays taken for its record's life (MGEN-C-012). */
  rememberKey(id: string, credential: string, requestKey: string): void {
    this.model.remember(id, credential, requestKey)
  }

  /** The job a credential's request key names, if any (MGEN-C-012): read before availability by a repeat that must be
   *  answered from the job it already made (media-generation/api SB-24). */
  jobForKey(credential: string, requestKey: string): string | null {
    return this.model.existing(credential, requestKey)
  }

  submit(request: JobRequest, credential: string): SubmitResult {
    const repeat = this.model.existing(credential, request.requestKey ?? undefined)
    if (repeat !== null) {
      const state = this.book.record(repeat)?.state ?? 'queued'
      return { ok: true, id: repeat, state, jobsAhead: this.model.aheadOf(repeat) }
    }
    const id = randomUUID()
    const answer = this.model.submit(id, credential, request.requestKey ?? undefined)
    if ('refused' in answer) return { ok: false, category: answer.refused }
    const record: JobRecord = {
      id,
      origin: request.origin,
      credential,
      request_key: request.requestKey,
      mode: request.mode,
      requested: request.requested,
      resolved: request.resolved,
      workflow: { ...(request.workflow.id ? { id: request.workflow.id } : {}), name: request.workflow.name, version: request.workflow.version },
      ignored_fields: request.ignored,
      media_ids: [],
      category: null,
      reason: null,
      timestamps: { queued: this.deps.clock.now() },
      state: 'queued',
    }
    this.inputs.set(id, { inputs: { image: request.inputImage }, workflow: request.workflow })
    this.book.add(record)
    this.deps.listener.submitted()
    this.pump()
    return { ok: true, id, state: 'queued', jobsAhead: answer.ahead }
  }

  /** Cancels a job (MGEN-C-043, MGEN-C-044): answers the state it is in afterwards, or null for an unknown job. */
  cancel(id: string): string | null {
    const job = this.book.liveJob(id)
    if (!job) return this.book.record(id)?.state ?? null
    // Read before the cancel: ending the job settles the runner, which then no longer names it.
    const running = this.runner.runningJob() === job
    const saving = this.runner.savingOf(id)
    const step = saving === null ? this.book.apply(job, 'cancel') : this.book.cancelAfterSave(job, saving)
    if (step.interruptBackend && running) {
      this.deps.backend.interrupt(id).catch((error: unknown) => console.warn(`[media] interrupting job ${id} failed: ${String(error)}`))
    }
    this.removeEnded(id)
    return job.record.state
  }

  /** Ends every job still waiting in the queue with `category`: a backend start that failed fails the jobs that were
   *  waiting on it, after one attempt (MGEN-C-003.4). */
  failWaiting(category: string): void {
    for (const id of [...this.model.jobs()]) {
      const job = this.book.liveJob(id)
      if (job?.record.state !== 'queued') continue
      this.book.apply(job, 'fail', { category })
      this.removeEnded(id)
    }
  }

  /** Resolves once the job's outputs are no longer being saved: stored, or rolled back after a cancel or failure. */
  saved(id: string): Promise<void> {
    return this.runner.savingOf(id) ?? Promise.resolve()
  }

  /** IDs of the jobs queued or running, in order. */
  order(): readonly string[] {
    return this.model.jobs()
  }

  /** The job the queue is working on, from its start (backend start included) to its end; never counted as waiting. */
  runningId(): string | null {
    return this.current?.record.id ?? null
  }

  /** Jobs waiting behind the running one: the one count the snapshot, the status and the queue event share. */
  waitingCount(): number {
    return waitingJobs(this.model, this.book)
  }

  /** Stops taking work: the running job's backend work and saving end, and nothing more starts. */
  stop(): void {
    this.stopped = true
    this.deps.hold.stop()
    this.unlisten()
    this.book.close()
  }

  private pump(): void {
    if (this.draining || this.stopped) return
    this.draining = this.drain().finally(() => {
      this.draining = null
    })
  }

  private async drain(): Promise<void> {
    let held = false
    try {
      for (let next = this.nextJob(); next && !this.stopped; next = this.nextJob()) {
        held = (await this.runOne(next, held)) || held
      }
    } finally {
      if (held) this.deps.hold.release()
    }
  }

  private nextJob(): LiveJob | null {
    for (const id of this.model.jobs()) {
      const job = this.book.liveJob(id)
      if (job) return job
      this.removeEnded(id)
    }
    return null
  }

  /** Runs one job to its end; answers whether the queue now holds the GPU. */
  private async runOne(job: LiveJob, held: boolean): Promise<boolean> {
    const id = job.record.id
    this.current = job
    this.book.apply(job, 'start')
    this.deps.listener.started()
    let holds = held
    try {
      const readiness = await this.deps.startBackend(job)
      if (readiness === 'start_failed') this.failWaiting('backend_start_failed')
      if (readiness !== 'ready') return holds
      if (!holds && this.deps.backend.sharesGpu()) {
        await this.deps.hold.acquire((model) => this.book.freeGpu(job, model))
        holds = true
      }
      const prepared = this.inputs.get(id)
      await this.runner.run({ job, inputs: prepared?.inputs ?? {}, workflow: prepared?.workflow ?? null })
      return holds
    } finally {
      this.current = null
      this.removeEnded(id)
    }
  }

  private removeEnded(id: string): void {
    if (this.book.liveJob(id)) return
    const position = this.model.jobs().indexOf(id)
    if (position < 0) return
    this.model.remove(id)
    this.inputs.delete(id)
    this.book.aheadChanged(this.model.jobs().slice(position))
    this.deps.listener.ended()
  }
}
