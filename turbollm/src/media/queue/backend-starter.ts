// Makes sure the selected backend answers before the job at the front of the queue is handed to it (MGEN-C-002,
// MGEN-C-003): ready goes ahead; a stopped local ComfyUI is started once, with the job showing starting_backend; any
// other state fails the job with its category. A start that fails fails the job, and the queue then fails every job
// waiting on it.
import type { BackendSwitch } from '../backend/backend-switch'
import type { BackendAvailability } from './backend-availability'
import type { JobBook, LiveJob } from './job-book'

/** The failure category of a backend that cannot take a job in this availability state. */
const UNAVAILABLE: Record<string, string> = {
  not_configured: 'not_configured',
  unreachable: 'backend_unreachable',
  forward_not_configured: 'forward_not_configured',
  forward_unreachable: 'forward_unreachable',
  forward_forbidden: 'forward_forbidden',
}

/** `ready`: the job may run; `failed`: the job was failed or stopped; `start_failed`: a start failed the job. */
export type BackendReadiness = 'ready' | 'failed' | 'start_failed'

export class BackendStarter {
  constructor(
    private readonly backend: BackendSwitch,
    private readonly availability: BackendAvailability,
    private readonly book: JobBook,
  ) {}

  async ready(job: LiveJob): Promise<BackendReadiness> {
    const availability = await this.availability.read()
    if (availability.state === 'ready') return 'ready'
    if (availability.state === 'stopped_startable' || availability.state === 'starting') return this.start(job)
    this.book.apply(job, 'fail', { category: UNAVAILABLE[availability.state] ?? 'backend_unreachable' })
    return 'failed'
  }

  private async start(job: LiveJob): Promise<BackendReadiness> {
    this.book.stage(job, 'starting_backend')
    const started = this.backend.start(job.abort.signal)
    this.availability.note({ state: 'starting', modes: [] })
    const isStarted = await started
    await this.availability.read()
    if (isStarted) return 'ready'
    if (job.abort.signal.aborted) return 'failed'
    this.book.apply(job, 'fail', { category: 'backend_start_failed' })
    return 'start_failed'
  }
}
