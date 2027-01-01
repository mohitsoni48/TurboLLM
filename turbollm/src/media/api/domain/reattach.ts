// Open requests per image job, the disconnect grace period and reattaching by identical request (MGAP-C-031,
// MGAP-C-104, MGAP-C-109). When the last open request of a job that has not ended closes, the period starts: a retry
// with the same fingerprint attaches to the job and stops it; when it ends with nobody attached, the job is cancelled.
// A job that ended during the period can still be attached until the period ends. Key repeats are the parent's request
// key (GenerationQueue.jobForKey), so a keyed request always names its job through `jobOf`.

export interface GraceTimers {
  set(fn: () => void, ms: number): unknown
  clear(handle: unknown): void
}

export interface ReattachRequest {
  caller: string
  fingerprint: string
  key?: string
}

interface BookedJob {
  open: Set<string>
  fingerprint: string
  ended: string | null
  /** The grace timer, while the job awaits reattach or has ended within its period. */
  timer: unknown
  timing: boolean
}

export class ReattachBook {
  private readonly jobs = new Map<string, BookedJob>()
  private readonly requestJob = new Map<string, string>()
  /** Fingerprints a retry may attach to: of jobs awaiting reattach, or ended within their period. */
  private readonly attachable = new Map<string, string>()

  constructor(private readonly deps: { graceMs: number; timers: GraceTimers; cancel(jobId: string): void }) {}

  /** The job a retry with `fingerprint` attaches to, if any. */
  attachableJob(fingerprint: string): string | null {
    return this.attachable.get(fingerprint) ?? null
  }

  /** Opens `requestId` on the job it attaches to, else on the job `jobOf` names (made or found by key). */
  open(requestId: string, request: ReattachRequest, jobOf: () => string): { job: string; newJob: boolean } {
    const attached = request.key === undefined ? this.attachableJob(request.fingerprint) : null
    if (attached !== null) {
      this.openOn(requestId, request, attached)
      return { job: attached, newJob: false }
    }
    const job = jobOf()
    const newJob = !this.jobs.has(job)
    this.openOn(requestId, request, job)
    return { job, newJob }
  }

  /** Opens `requestId` on `jobId`, which the caller already knows; stops its grace period. */
  openOn(requestId: string, request: ReattachRequest, jobId: string): void {
    let job = this.jobs.get(jobId)
    if (!job) {
      job = { open: new Set(), fingerprint: request.fingerprint, ended: null, timer: null, timing: false }
      this.jobs.set(jobId, job)
    }
    if (job.ended === null) this.stopPeriod(jobId, job)
    job.open.add(requestId)
    this.requestJob.set(requestId, jobId)
  }

  /** The client of `requestId` went away before its answer. */
  close(requestId: string): void {
    const jobId = this.requestJob.get(requestId)
    this.requestJob.delete(requestId)
    const job = jobId === undefined ? undefined : this.jobs.get(jobId)
    if (!job || jobId === undefined || !job.open.delete(requestId)) return
    if (job.open.size === 0 && job.ended === null) this.startPeriod(jobId, job)
  }

  /** `requestId` received its answer. */
  answered(requestId: string): void {
    const jobId = this.requestJob.get(requestId)
    this.requestJob.delete(requestId)
    const job = jobId === undefined ? undefined : this.jobs.get(jobId)
    job?.open.delete(requestId)
    if (job && jobId !== undefined) this.forgetIfDone(jobId, job)
  }

  /** The job ended in `state`. Its fingerprint stays attachable until a running period ends. */
  ended(jobId: string, state: string): void {
    const job = this.jobs.get(jobId)
    if (!job || job.ended !== null) return
    job.ended = state
    this.forgetIfDone(jobId, job)
  }

  awaitingReattach(jobId: string): boolean {
    const job = this.jobs.get(jobId)
    return !!job && job.ended === null && job.timing
  }

  private startPeriod(jobId: string, job: BookedJob): void {
    this.stopPeriod(jobId, job)
    job.timing = true
    this.attachable.set(job.fingerprint, jobId)
    job.timer = this.deps.timers.set(() => this.periodEnded(jobId, job), this.deps.graceMs)
  }

  private stopPeriod(jobId: string, job: BookedJob): void {
    if (job.timing) this.deps.timers.clear(job.timer)
    job.timing = false
    job.timer = null
    if (this.attachable.get(job.fingerprint) === jobId) this.attachable.delete(job.fingerprint)
  }

  private periodEnded(jobId: string, job: BookedJob): void {
    job.timing = false
    job.timer = null
    if (this.attachable.get(job.fingerprint) === jobId) this.attachable.delete(job.fingerprint)
    if (job.ended === null) this.deps.cancel(jobId)
    this.forgetIfDone(jobId, job)
  }

  private forgetIfDone(jobId: string, job: BookedJob): void {
    if (job.ended !== null && job.open.size === 0 && !job.timing && this.jobs.get(jobId) === job) this.jobs.delete(jobId)
  }
}
