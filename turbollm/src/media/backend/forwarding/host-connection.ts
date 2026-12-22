// The forwarding device's connection to its media host's media event stream (MGEN-C-007, MGEN-C-107): opened at
// start, and opened again after every drop with Turbo Link's backoff and no time limit. Each event is handed on in
// the order it arrived; a drop and every successful (re)open are reported, so jobs can show `reconnecting` and then
// take the host's current state, and queued cancels and deletes can go out.
import type { MediaClock } from '../../clock'
import type { ChosenLink, ForwardLink } from './forward-link'
import { isNetworkFailure } from './link-media-client'
import { type HostEvent, serverSentEvents } from './server-sent-events'

/** Waits between attempts to open the stream: growing to Turbo Link's poll interval, then repeating it. */
const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 15_000]
/** How long a submission waits for the stream to be open before it goes ahead regardless. */
const LISTEN_WAIT_MS = 5000

export interface HostListener {
  event(event: HostEvent): void
  opened(link: ChosenLink): void
  dropped(link: ChosenLink): void
}

export class HostConnection {
  private attempt = 0
  private retryTimer: unknown = null
  private abort: AbortController | null = null
  private listening: string | null = null
  private readonly waiting = new Set<() => void>()
  private stopped = false

  constructor(
    private readonly link: ForwardLink,
    private readonly clock: MediaClock,
    private readonly listener: HostListener,
  ) {}

  start(): void {
    this.connectNow()
  }

  stop(): void {
    this.stopped = true
    if (this.retryTimer !== null) this.clock.clearTimeout(this.retryTimer)
    this.abort?.abort()
    for (const wake of this.waiting) wake()
  }

  /** Whether the stream to link `linkId` is open now. */
  isListening(linkId: string): boolean {
    return this.listening === linkId
  }

  /** Resolves once the stream to the chosen link is open, or after a short wait; an attempt waiting out its backoff
   *  is made at once. */
  whenListening(): Promise<void> {
    const chosen = this.link.chosen()
    if (this.stopped || !chosen || this.listening === chosen.id) return Promise.resolve()
    if (this.retryTimer !== null) this.connectNow()
    return new Promise<void>((resolve) => {
      const timer = this.clock.setTimeout(() => wake(), LISTEN_WAIT_MS)
      const wake = () => {
        this.clock.clearTimeout(timer)
        this.waiting.delete(wake)
        resolve()
      }
      this.waiting.add(wake)
    })
  }

  private connectNow(): void {
    if (this.retryTimer !== null) this.clock.clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.connect().catch((error: unknown) => {
      console.warn(`[media] the media host's event stream failed: ${String(error)}`)
      this.retryLater()
    })
  }

  private async connect(): Promise<void> {
    const link = this.link.chosen()
    if (this.stopped || this.abort !== null) return
    if (!link) {
      this.retryLater()
      return
    }
    const abort = new AbortController()
    this.abort = abort
    try {
      const opened = await link.client.events(abort.signal)
      if (opened.kind === 'stream') await this.listen(link, opened.body)
    } finally {
      this.abort = null
    }
    if (!this.stopped) this.retryLater()
  }

  private async listen(link: ChosenLink, body: ReadableStream<Uint8Array>): Promise<void> {
    this.attempt = 0
    this.listening = link.id
    for (const wake of this.waiting) wake()
    this.listener.opened(link)
    try {
      for await (const event of serverSentEvents(body)) this.listener.event(event)
    } catch (error) {
      if (!isNetworkFailure(error)) throw error
    } finally {
      this.listening = null
    }
    if (!this.stopped) this.listener.dropped(link)
  }

  private retryLater(): void {
    if (this.stopped || this.retryTimer !== null) return
    const delay = RECONNECT_DELAYS_MS[Math.min(this.attempt, RECONNECT_DELAYS_MS.length - 1)]
    this.attempt++
    this.retryTimer = this.clock.setTimeout(() => {
      this.retryTimer = null
      this.connectNow()
    }, delay)
  }
}
