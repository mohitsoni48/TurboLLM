// The stall timer of one forwarded file transfer (downloads-safety DLSF-C-051, DLSF-C-109, DLSF-SB-9): the read of the
// media host is ended when the host sends nothing (no answer, or no body bytes) for STALL_MS, restarting on the answer
// and on every chunk; a transfer that keeps moving has no total deadline, however long it takes. The timer runs on the
// media module's clock, one per transfer.
import type { MediaClock } from '../../clock'

/** How long a forwarded file transfer may hear nothing from the media host before it is ended. */
export const STALL_MS = 300_000

export class StallWatch {
  private readonly controller = new AbortController()
  private timer: unknown = null

  constructor(private readonly clock: MediaClock) {}

  /** Aborted when the transfer has stalled. */
  get signal(): AbortSignal {
    return this.controller.signal
  }

  /** (Re)starts the timer: the host just answered or sent bytes. */
  arm(): void {
    this.stop()
    this.timer = this.clock.setTimeout(() => this.controller.abort(new DOMException('the media host stopped sending', 'TimeoutError')), STALL_MS)
  }

  stop(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer)
    this.timer = null
  }

  /** `body` passed through, re-arming the timer on each chunk and stopping it once the body ends or is cancelled. */
  watch(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
    const reader = body.getReader()
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        try {
          const next = await reader.read()
          if (next.done) {
            this.stop()
            controller.close()
            return
          }
          this.arm()
          controller.enqueue(next.value)
        } catch (error) {
          this.stop()
          throw error
        }
      },
      cancel: (reason) => {
        this.stop()
        return reader.cancel(reason)
      },
    })
  }
}
