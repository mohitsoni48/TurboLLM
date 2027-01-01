// The forwarding device's connection to its media host's media event stream (MGEN-C-007, MGEN-C-107): opened at
// start, and opened again after every drop with Turbo Link's backoff and no time limit. Each event is handed on in
// the order it arrived; a drop and every successful (re)open are reported, so jobs can show `reconnecting` and then
// take the host's current state, and queued cancels and deletes can go out. The link's state is reported only when it
// changes (error surfacing ERRS-C-011, ERRS-C-105): a first attempt that fails reports the link down, with one warn
// line naming the host, and attempts that go on failing report nothing more.
import { errorText, type WarnLine } from '../../../observability/warn-line'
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
  /** The open stream dropped. */
  dropped(link: ChosenLink): void
  /** The stream could not be opened, and had not been since this connection started. */
  down(link: ChosenLink): void
}

/** The link's state as last reported, and the link it was reported for. */
type LinkState = { linkId: string; state: 'opened' | 'down' } | null

export class HostConnection {
  private attempt = 0
  private retryTimer: unknown = null
  private abort: AbortController | null = null
  private listening: string | null = null
  private readonly waiting = new Set<() => void>()
  private stopped = false
  private reported: LinkState = null

  constructor(
    private readonly link: ForwardLink,
    private readonly clock: MediaClock,
    private readonly listener: HostListener,
    private readonly warn: WarnLine,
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
      this.warn(`[media] the media host's event stream failed: ${errorText(error)}`)
      const chosen = this.link.chosen()
      if (chosen && !this.stopped) this.failed(chosen)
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
      else if (!this.stopped) this.failed(link)
    } finally {
      this.abort = null
    }
    if (!this.stopped) this.retryLater()
  }

  private async listen(link: ChosenLink, body: ReadableStream<Uint8Array>): Promise<void> {
    this.attempt = 0
    this.listening = link.id
    this.reported = { linkId: link.id, state: 'opened' }
    for (const wake of this.waiting) wake()
    this.listener.opened(link)
    try {
      for await (const event of serverSentEvents(body)) this.listener.event(event)
    } catch (error) {
      if (!isNetworkFailure(error)) throw error
    } finally {
      this.listening = null
    }
    if (!this.stopped) this.failed(link)
  }

  /** The stream to `link` is not open: reported once, as a drop of an open stream or as the link down, until it opens. */
  private failed(link: ChosenLink): void {
    const was = this.reported?.linkId === link.id ? this.reported.state : null
    if (was === 'down') return
    this.reported = { linkId: link.id, state: 'down' }
    if (was === 'opened') {
      this.listener.dropped(link)
      return
    }
    this.warn(`[media] the media host ${link.machine} cannot be reached; retrying`)
    this.listener.down(link)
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
