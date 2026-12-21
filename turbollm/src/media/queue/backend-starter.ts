// Makes sure the selected backend answers before the job at the front of the queue is handed to it (MGEN-C-002,
// MGEN-C-003): ready goes ahead; a stopped local ComfyUI is started once, with the job showing starting_backend; any
// other state fails the job with its category, and a start that fails fails every job waiting on it.
import type { BackendSwitch } from '../backend/backend-switch'
import type { MediaJobs } from '../media-jobs'
import type { GenerationQueue } from './generation-queue'
import type { LiveJob } from './job-book'

/** The failure category of a backend that cannot take a job in this availability state. */
const UNAVAILABLE: Record<string, string> = {
  not_configured: 'not_configured',
  unreachable: 'backend_unreachable',
  forward_not_configured: 'forward_not_configured',
  forward_unreachable: 'forward_unreachable',
  forward_forbidden: 'forward_forbidden',
}

export class BackendStarter {
  constructor(
    private readonly backend: BackendSwitch,
    private readonly jobs: () => MediaJobs,
    private readonly queue: () => GenerationQueue,
  ) {}

  /** Resolves true once the backend can take `job`; false after the job was failed. */
  async ready(job: LiveJob): Promise<boolean> {
    const book = this.queue().book
    const availability = await this.jobs().availability()
    if (availability.state === 'ready') return true
    if (availability.state === 'stopped_startable' || availability.state === 'starting') return this.start(job)
    book.apply(job, 'fail', { category: UNAVAILABLE[availability.state] ?? 'backend_unreachable' })
    return false
  }

  private async start(job: LiveJob): Promise<boolean> {
    this.queue().book.stage(job, 'starting_backend')
    const started = this.backend.start(job.abort.signal)
    this.jobs().noteAvailability({ state: 'starting', modes: [] })
    if (await started) {
      await this.jobs().availability()
      return true
    }
    await this.jobs().availability()
    if (job.abort.signal.aborted) return false
    this.queue().book.apply(job, 'fail', { category: 'backend_start_failed' })
    this.queue().failWaiting('backend_start_failed')
    return false
  }
}
