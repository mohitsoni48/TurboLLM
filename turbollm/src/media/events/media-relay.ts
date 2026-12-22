// One subscriber's media events on the event channel (MGEN-C-004.2, MGEN-C-021, MGEN-C-040-042, MGEN-C-057,
// MGEN-C-105): a snapshot first, then every change in order, filtered to what the subscriber may see. Previews go
// through a per-subscriber throttle into a single latest-wins slot, so a subscriber that stops reading gets the
// newest frame when it resumes, never a backlog; one write is out at a time. A subscriber too far behind on ordered
// events gets a fresh snapshot instead of the backlog.
import type { MediaClock } from '../clock'
import { maySee, type MediaCredential } from '../domain/access'
import { PreviewThrottle } from '../domain/preview-throttle'
import { MGEN_LIMITS } from '../domain/values'
import type { MediaEvent, MediaEventListener, PreviewFrame } from './media-event-hub'

/** The part of hono's SSE stream a relay writes to. */
export interface MediaSink {
  writeSSE(message: { event: string; data: string }): Promise<void>
}

/** Ordered events one subscriber may hold unsent before it is resynced with a snapshot. */
export const MAX_PENDING_EVENTS = 1000

type Entry = { kind: 'event'; name: string; data: Record<string, unknown> } | { kind: 'preview' } | { kind: 'snapshot' }

export class MediaRelay implements MediaEventListener {
  private pending: Entry[] = [{ kind: 'snapshot' }]
  private latestPreview: PreviewFrame | null = null
  private writing = false
  private closed = false
  private readonly throttle: PreviewThrottle<PreviewFrame>

  constructor(
    private readonly sink: MediaSink,
    private readonly viewer: MediaCredential,
    clock: MediaClock,
    private readonly snapshot: (viewer: MediaCredential) => Promise<Record<string, unknown>>,
    /** Events sent right after every `mgen.snapshot`, such as `mgwf.capabilities { change: 'snapshot' }`. */
    private readonly afterSnapshot: () => Promise<{ event: string; data: Record<string, unknown> }[]> = async () => [],
  ) {
    this.throttle = new PreviewThrottle({ maxPerSecond: MGEN_LIMITS.previewMaxPerSecond, clock, deliver: (frame) => this.slot(frame) })
  }

  /** Sends the snapshot (queued first at construction); resolves once it is written. */
  start(): Promise<void> {
    return this.pump()
  }

  event(event: MediaEvent): void {
    if (this.closed || !this.visible(event.credential)) return
    if (event.name === 'mgen.job' && event.data.end !== undefined) this.dropPreviewOf(String(event.data.id))
    if (this.pending.length >= MAX_PENDING_EVENTS) this.pending = [{ kind: 'snapshot' }]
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
      for (let entry = this.pending.shift(); entry && !this.closed; entry = this.pending.shift()) {
        for (const message of await this.messages(entry)) await this.sink.writeSSE(message)
      }
    } catch {
      this.close()
    } finally {
      this.writing = false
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
