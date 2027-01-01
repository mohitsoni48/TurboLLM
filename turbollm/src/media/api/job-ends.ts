// When a job ends, as the media event hub announces it (MGEN-C-105): every image request waiting on the job is told,
// and so is anyone following every end (the reattach book). The end event is sent before the queue's reload, so an
// image request is answered without waiting for the chat model (MGAP-C-030.3).
import { isEnded, type JobState } from '../domain/job-state'
import type { MediaEventHub } from '../events/media-event-hub'
import type { JobRecord } from '../queue/job-record'

export class JobEnds {
  private readonly waiting = new Map<string, Set<() => void>>()
  private readonly unsubscribe: () => void

  constructor(
    hub: MediaEventHub,
    private readonly record: (id: string) => JobRecord | null,
    private readonly onEnd: (id: string, state: string) => void,
  ) {
    this.unsubscribe = hub.subscribe({
      event: (event) => {
        const data = event.data
        if (event.name === 'mgen.job' && typeof data.id === 'string' && isEnded(data.state as JobState)) this.ended(data.id, String(data.state))
      },
      preview: () => undefined,
    })
  }

  /** Resolves with the job's record once it has ended (at once when it already has), or null when `signal` aborts
   *  first or the job is unknown. */
  wait(id: string, signal: AbortSignal): Promise<JobRecord | null> {
    return new Promise<JobRecord | null>((resolve) => {
      const done = () => {
        this.waiting.get(id)?.delete(done)
        signal.removeEventListener('abort', done)
        const record = this.record(id)
        resolve(record && isEnded(record.state) ? record : null)
      }
      const current = this.record(id)
      if (!current || isEnded(current.state) || signal.aborted) {
        done()
        return
      }
      const set = this.waiting.get(id) ?? new Set()
      set.add(done)
      this.waiting.set(id, set)
      signal.addEventListener('abort', done, { once: true })
    })
  }

  stop(): void {
    this.unsubscribe()
  }

  private ended(id: string, state: string): void {
    this.onEnd(id, state)
    const set = this.waiting.get(id)
    this.waiting.delete(id)
    for (const done of set ?? []) done()
  }
}
