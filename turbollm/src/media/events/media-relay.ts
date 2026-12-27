// One subscriber's media events on the event channel (MGEN-C-004.2, MGEN-C-021, MGEN-C-040-042, MGEN-C-057,
// MGEN-C-105): a snapshot first, then every change in order, filtered to what the subscriber may see. Previews go
// through a per-subscriber throttle into a single latest-wins slot, so a subscriber that stops reading gets the
// newest frame when it resumes, never a backlog; one write is out at a time. A subscriber too far behind on ordered
// events gets a fresh snapshot in place of the job and status events it missed, but every media.added and
// media.deleted notice still reaches it once, in order (SB-19: the gallery builds its grid from them); one so far
// behind that even the notices pass a hard bound is closed, and reconnects to a snapshot.
import { errorText, stderrWarn, type WarnLine } from '../../observability/warn-line'
import type { MediaClock } from '../clock'
import { maySee, maySeeItem, type MediaCredential } from '../domain/access'
import { PreviewThrottle } from '../domain/preview-throttle'
import { MGEN_LIMITS } from '../domain/values'
import type { MediaEvent, MediaEventListener, PreviewFrame } from './media-event-hub'

/** The part of hono's SSE stream a relay writes to. `aborted` and `closed` tell a write to a page that has gone from
 *  any other failure (ERRS-C-106); a sink without them is taken to be open. */
export interface MediaSink {
  readonly aborted?: boolean
  readonly closed?: boolean
  writeSSE(message: { event: string; data: string }): Promise<void>
}

/** Ordered events one subscriber may hold unsent before it is resynced with a snapshot. */
export const MAX_PENDING_EVENTS = 1000

/** Media notices one subscriber may hold unsent before it is closed (SB-19). */
export const MAX_PENDING_NOTICES = 50_000

// A verdict is a media notice too (media-generation/nsfw-blur MGNB-C-102): a resync must not lose it, as the snapshot
// does not carry it.
const NOTICES = new Set(['media.added', 'media.deleted', 'media.verdict'])

type Entry = { kind: 'event'; name: string; data: Record<string, unknown> } | { kind: 'preview' } | { kind: 'snapshot' }

export class MediaRelay implements MediaEventListener {
  private pending: Entry[] = [{ kind: 'snapshot' }]
  /** How many of `pending` are media notices, which a resync keeps. */
  private notices = 0
  /** Whether the write out is a job or status event: handed to a page that has stopped reading, it is unsent too. */
  private isSendingEvent = false
  private latestPreview: PreviewFrame | null = null
  private writing = false
  private closed = false
  private readonly throttle: PreviewThrottle<PreviewFrame>
  private markEnded: () => void = () => undefined
  /** Settles once the relay is closed, by its owner or on its own (a failed write, the notice bound): the event
   *  channel then ends the page's stream so the page reconnects to a snapshot (ERRS-C-014). */
  readonly ended = new Promise<void>((resolve) => {
    this.markEnded = resolve
  })

  constructor(
    private readonly sink: MediaSink,
    private readonly viewer: MediaCredential,
    clock: MediaClock,
    private readonly snapshot: (viewer: MediaCredential) => Promise<Record<string, unknown>>,
    /** Events sent right after every `mgen.snapshot`, such as `mgwf.capabilities { change: 'snapshot' }`. */
    private readonly afterSnapshot: () => Promise<{ event: string; data: Record<string, unknown> }[]> = async () => [],
    private readonly warn: WarnLine = stderrWarn,
    /** Whether a chat shows the media item, for a viewer narrowed to its own items and chat items. */
    private readonly isInChat: (mediaId: string) => boolean = () => false,
  ) {
    this.throttle = new PreviewThrottle({ maxPerSecond: MGEN_LIMITS.previewMaxPerSecond, clock, deliver: (frame) => this.slot(frame) })
  }

  /** Sends the snapshot (queued first at construction); resolves once it is written. */
  start(): Promise<void> {
    return this.pump()
  }

  event(event: MediaEvent): void {
    if (this.closed || !this.hears(event)) return
    if (event.name === 'mgen.job' && event.data.end !== undefined) this.dropPreviewOf(String(event.data.id))
    if (this.unsentEvents() >= MAX_PENDING_EVENTS) this.resync()
    if (NOTICES.has(event.name) && ++this.notices > MAX_PENDING_NOTICES) {
      this.closeWith(`[media] event stream closed: more than ${MAX_PENDING_NOTICES} media notices unsent`)
      return
    }
    this.pending.push({ kind: 'event', name: event.name, data: event.data })
    void this.pump()
  }

  preview(frame: PreviewFrame): void {
    if (this.closed || !this.visible(frame.credential)) return
    this.throttle.offer(frame)
  }

  close(): void {
    this.closed = true
    this.throttle.close()
    this.pending = []
    this.notices = 0
    this.markEnded()
  }

  /** Closes on a failure of the relay's own; a page that has already gone is not one, so that close is silent. */
  private closeWith(line: string): void {
    if (!this.sink.aborted && !this.sink.closed) this.warn(line)
    this.close()
  }

  private unsentEvents(): number {
    return this.pending.length - this.notices + (this.isSendingEvent ? 1 : 0)
  }

  /** Drops every unsent event but the media notices and queues one snapshot after them, which carries the state the
   *  dropped events moved to. */
  private resync(): void {
    const kept = this.pending.filter((entry) => entry.kind === 'event' && NOTICES.has(entry.name))
    this.pending = [...kept, { kind: 'snapshot' }]
    // The dropped preview slot goes too, so the next frame is queued again.
    this.latestPreview = null
  }

  /** A media notice is about an item (`maySeeItem`); any other event about a record (`maySee`). */
  private hears(event: MediaEvent): boolean {
    const { name, credential, data } = event
    if (!NOTICES.has(name) || credential === null) return this.visible(credential)
    const isInChat = () => (data.origin as { kind?: unknown } | undefined)?.kind === 'chat' || this.isInChat(String(data.id))
    return maySeeItem(this.viewer, { credential, get inChat() { return isInChat() } })
  }

  private visible(credential: string | null): boolean {
    return credential === null || maySee(this.viewer, credential)
  }

  /** A job's end is its last event: a frame of it not yet sent is dropped (MGEN-C-040.3). */
  private dropPreviewOf(jobId: string): void {
    this.throttle.close()
    if (this.latestPreview?.job !== jobId) return
    this.latestPreview = null
    this.pending = this.pending.filter((entry) => entry.kind !== 'preview')
  }

  private slot(frame: PreviewFrame): void {
    const queued = this.latestPreview !== null
    this.latestPreview = frame
    if (!queued) this.pending.push({ kind: 'preview' })
    void this.pump()
  }

  private async pump(): Promise<void> {
    if (this.writing) return
    this.writing = true
    try {
      for (let entry = this.pending.shift(); entry && !this.closed; entry = this.pending.shift()) await this.send(entry)
    } finally {
      this.writing = false
    }
  }

  /** Writes one entry's messages; a failure names the event being sent and its reason, never its data. */
  private async send(entry: Entry): Promise<void> {
    const isNotice = entry.kind === 'event' && NOTICES.has(entry.name)
    if (isNotice) this.notices--
    this.isSendingEvent = entry.kind === 'event' && !isNotice
    let sending = eventNameOf(entry)
    try {
      for (const message of await this.messages(entry)) {
        if (this.closed) return
        sending = message.event
        await this.sink.writeSSE(message)
      }
    } catch (error) {
      this.closeWith(`[media] event stream could not send ${sending}: ${errorText(error)}`)
    } finally {
      this.isSendingEvent = false
    }
  }

  private async messages(entry: Entry): Promise<{ event: string; data: string }[]> {
    if (entry.kind === 'snapshot') {
      const first = { event: 'mgen.snapshot', data: JSON.stringify(await this.snapshot(this.viewer)) }
      const following = (await this.afterSnapshot()).map((m) => ({ event: m.event, data: JSON.stringify(m.data) }))
      return [first, ...following]
    }
    if (entry.kind === 'event') return [{ event: entry.name, data: JSON.stringify(entry.data) }]
    const frame = this.latestPreview
    if (!frame) return []
    this.latestPreview = null
    const data = { job: frame.job, seq: frame.seq, mime: frame.mime, data: Buffer.from(frame.bytes).toString('base64') }
    return [{ event: 'mgen.preview', data: JSON.stringify(data) }]
  }
}

function eventNameOf(entry: Entry): string {
  if (entry.kind === 'event') return entry.name
  return entry.kind === 'snapshot' ? 'mgen.snapshot' : 'mgen.preview'
}
