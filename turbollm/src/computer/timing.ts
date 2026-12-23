// Working time (all but the time spent waiting for the user) and the length of one model reply.
export const TIME_LIMIT_MS = 60 * 60_000
export const REPLY_LIMIT_MS = 10 * 60_000

export interface Clock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
}

export type TimeLimit = 'reply-limit' | 'time-limit'

export class RunTimer {
  private readonly startedAt: number
  private waited = 0
  private waitingSince: number | null = null
  private replySince: number | null = null

  constructor(private readonly clock: Pick<Clock, 'now'>) {
    this.startedAt = clock.now()
  }

  startReply(): void {
    this.replySince = this.clock.now()
  }

  endReply(): void {
    this.replySince = null
  }

  startWaiting(): void {
    this.waitingSince ??= this.clock.now()
  }

  endWaiting(): void {
    if (this.waitingSince === null) return
    this.waited += this.clock.now() - this.waitingSince
    this.waitingSince = null
  }

  /** The limit that has been reached, the earlier one when both have. */
  ended(): TimeLimit | null {
    const next = this.deadline()
    return next && this.clock.now() >= next.at ? next.reason : null
  }

  /** When the next limit is reached if nothing changes. Null while waiting for the user. */
  deadline(): { at: number; reason: TimeLimit } | null {
    if (this.waitingSince !== null) return null
    const work = { at: this.startedAt + this.waited + TIME_LIMIT_MS, reason: 'time-limit' as const }
    if (this.replySince === null) return work
    // "Longer than" the reply limit: a reply of exactly the limit is still in time.
    const reply = { at: this.replySince + REPLY_LIMIT_MS + 1, reason: 'reply-limit' as const }
    return reply.at < work.at ? reply : work
  }
}
