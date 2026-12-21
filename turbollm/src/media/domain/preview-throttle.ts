// Latest-wins preview delivery for one subscriber and one job (MGEN-C-042, MGEN-C-105): at most `maxPerSecond`
// frames, and a frame not yet sent is replaced by a newer one, so a slow subscriber never gets a backlog.
import type { MediaClock } from '../clock'

export class PreviewThrottle<F> {
  private readonly intervalMs: number
  private lastSentAt = Number.NEGATIVE_INFINITY
  private waiting: { frame: F } | null = null
  private timer: unknown = null

  constructor(
    private readonly options: { maxPerSecond: number; clock: MediaClock; deliver: (frame: F) => void },
  ) {
    this.intervalMs = 1000 / options.maxPerSecond
  }

  offer(frame: F): void {
    this.waiting = { frame }
    if (this.options.clock.now() - this.lastSentAt >= this.intervalMs) {
      this.flush()
      return
    }
    this.timer ??= this.options.clock.setTimeout(() => this.flush(), this.lastSentAt + this.intervalMs - this.options.clock.now())
  }

  /** Drops a frame not yet sent and any pending delivery (the job ended). */
  close(): void {
    if (this.timer !== null) this.options.clock.clearTimeout(this.timer)
    this.timer = null
    this.waiting = null
  }

  private flush(): void {
    if (this.timer !== null) this.options.clock.clearTimeout(this.timer)
    this.timer = null
    const waiting = this.waiting
    if (!waiting) return
    this.waiting = null
    this.lastSentAt = this.options.clock.now()
    this.options.deliver(waiting.frame)
  }
}
