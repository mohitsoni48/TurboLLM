// The forwarding device's one task that sends its queued deletes to the media host (MGEN-C-053.5, MGEN-C-053.9; error
// surfacing ERRS-C-006, ERRS-C-016, ERRS-C-103). At most one runs at a time: a delete queued while it runs is sent by
// that task, which reads the queue again before each send, so the deletes reach the host once each and in the order
// they were made. The host out of reach ends the task with everything unsent still queued; a refusal (any answer but
// success or not found) keeps that delete queued, is written as one warn line, and the task goes on to the next. Stop
// lets the send under way finish and record its answer, sends nothing more, and resolves once the task has ended.
import { errorText, type WarnLine } from '../../../observability/warn-line'
import type { ChosenLink, ForwardLink } from './forward-link'
import type { ForwardedRepository } from './forwarded-repository'

const NOT_FOUND = 404

export interface DeleteFlushDeps {
  repo: ForwardedRepository
  link: ForwardLink
  warn: WarnLine
}

export class DeleteFlush {
  private running: Promise<void> | null = null
  /** A request arrived while the task was running: it reads the queue once more before it ends. */
  private isRequestedAgain = false
  private isStopped = false

  constructor(private readonly deps: DeleteFlushDeps) {}

  /** Starts the task, or has the one running send what was queued meanwhile; resolves when that task has ended. */
  request(): Promise<void> {
    if (this.isStopped) return Promise.resolve()
    if (this.running !== null) {
      this.isRequestedAgain = true
      return this.running
    }
    this.running = this.run().finally(() => {
      this.running = null
    })
    return this.running
  }

  /** No send starts from now on; resolves once the task under way, if any, has ended. */
  stop(): Promise<void> {
    this.isStopped = true
    return this.settled()
  }

  settled(): Promise<void> {
    return this.running ?? Promise.resolve()
  }

  private async run(): Promise<void> {
    const link = this.deps.link.chosen()
    if (!link) return
    const attempted = new Set<string>()
    try {
      do {
        this.isRequestedAgain = false
        if (!(await this.sendQueued(link, attempted))) return
      } while (this.isRequestedAgain)
    } catch (error) {
      if (!this.isStopped) this.deps.warn(`[media] sending queued deletes failed: ${errorText(error)}`)
    }
  }

  /** Sends each queued delete of `link` not yet attempted by this task, in queue order; false once the host cannot be
   *  reached or the task is stopped. */
  private async sendQueued(link: ChosenLink, attempted: Set<string>): Promise<boolean> {
    for (let next = this.nextDelete(link.id, attempted); next !== undefined; next = this.nextDelete(link.id, attempted)) {
      attempted.add(next)
      const answer = await link.client.deleteMedia(next)
      if (answer.kind === 'unreachable') return false
      if (isDone(answer.status)) this.deps.repo.deleteSent(next)
      else this.deps.warn(`[media] the media host refused to delete ${next} (status ${answer.status}); it stays queued`)
    }
    return !this.isStopped
  }

  private nextDelete(linkId: string, attempted: ReadonlySet<string>): string | undefined {
    if (this.isStopped) return undefined
    return this.deps.repo.queuedDeletes(linkId).find((mediaId) => !attempted.has(mediaId))
  }
}

/** Deleted on the host, or already gone from it. */
function isDone(status: number): boolean {
  return (status >= 200 && status < 300) || status === NOT_FOUND
}
