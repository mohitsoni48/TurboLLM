// The daemon's availability watch (SF-33, SB-8, MGWF-C-011.1): while at least one event-channel subscriber is
// connected, the selected backend's availability is read every 5 s, so a ComfyUI started or stopped outside TurboLLM
// is published (`mgen.availability`) and the ready transition refreshes readiness with no client reading anything.
// With no subscriber nothing is sent to the backend.
import type { MediaClock } from '../clock'

export const WATCH_INTERVAL_MS = 5000

export class AvailabilityWatch {
  private subscribers = 0
  private timer: unknown = null
  private stopped = false

  constructor(
    private readonly clock: MediaClock,
    private readonly tick: () => Promise<void>,
    private readonly log: (line: string) => void,
  ) {}

  /** A subscriber connected; the returned function is called once when it leaves. */
  join(): () => void {
    this.subscribers++
    this.schedule()
    const state = { left: false }
    return () => {
      if (state.left) return
      state.left = true
      this.subscribers--
      if (this.subscribers === 0) this.cancel()
    }
  }

  stop(): void {
    this.stopped = true
    this.cancel()
  }

  private schedule(): void {
    if (this.timer !== null || this.subscribers === 0 || this.stopped) return
    this.timer = this.clock.setTimeout(() => {
      this.timer = null
      if (this.subscribers === 0) return
      this.tick()
        .catch((error: unknown) => this.log(`[workflows] the availability watch could not read the backend: ${String(error)}`))
        .finally(() => this.schedule())
    }, WATCH_INTERVAL_MS)
  }

  private cancel(): void {
    if (this.timer === null) return
    this.clock.clearTimeout(this.timer)
    this.timer = null
  }
}
