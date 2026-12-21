// One forwarded job as the forwarding device shows it (MGEN-C-005.2, MGEN-C-007, MGEN-C-061): its record, and the
// latest stage, step, total, percent and position the media host sent, passed on to this device's subscribers
// unchanged under this device's credential. A link drop shows `reconnecting` naming the host.
import { isEnded, type JobState } from '../../domain/job-state'
import type { MediaEventSink } from '../../events/media-event-hub'
import type { ForwardedRecord } from './forwarded-repository'

/** The fields of a host job event or status read that describe where the job is. */
const VIEW_FIELDS = ['id', 'state', 'stage', 'step', 'total', 'percent', 'jobs_ahead', 'end'] as const

export interface HostEnd {
  mediaIds: string[]
  category: unknown
  reason: unknown
  at: number
}

export class MirroredJob {
  private view: Record<string, unknown>
  private latestPreview: { seq: number; mime: string; bytes: Uint8Array } | null = null

  constructor(public record: ForwardedRecord) {
    this.view = { id: record.id, state: record.state, stage: record.state, step: null, total: null, percent: null, jobs_ahead: 0 }
  }

  /** A job known from before this device restarted, as its record last stood. */
  static restored(record: ForwardedRecord): MirroredJob {
    return new MirroredJob(record)
  }

  get preview(): { mime: string; bytes: Uint8Array } | null {
    return this.latestPreview
  }

  /** Takes the host's view of the job; answers whether its state changed (and so its record must be saved). */
  take(state: JobState, data: Record<string, unknown>, end: HostEnd): boolean {
    this.view = Object.fromEntries(VIEW_FIELDS.filter((field) => field in data).map((field) => [field, data[field]]))
    this.view.id = this.record.id
    if (state === this.record.state) return false
    this.record = { ...this.record, state, timestamps: { ...this.record.timestamps, [state]: end.at } }
    if (isEnded(state)) {
      this.latestPreview = null
      this.record.mediaIds = state === 'done' ? end.mediaIds : []
      this.record.category = typeof end.category === 'string' ? end.category : null
      this.record.reason = typeof end.reason === 'string' ? end.reason : null
    }
    return true
  }

  reconnecting(machine: string, events: MediaEventSink): void {
    this.view = { ...this.view, stage: 'reconnecting', machine }
    this.publish(events)
  }

  hostPreview(data: Record<string, unknown>, events: MediaEventSink): void {
    if (isEnded(this.record.state) || typeof data.data !== 'string') return
    const frame = { seq: Number(data.seq ?? 0), mime: String(data.mime ?? 'image/png'), bytes: Buffer.from(data.data, 'base64') }
    this.latestPreview = frame
    events.publishPreview({ job: this.record.id, ...frame, credential: this.record.credential })
  }

  publish(events: MediaEventSink): void {
    events.publish({ name: 'mgen.job', credential: this.record.credential, data: { ...this.view } })
  }

  /** The job as a status read and a subscriber's snapshot show it (MGEN-C-041), naming the host. */
  snapshot(machine: string | null): Record<string, unknown> {
    const ended = isEnded(this.record.state)
    const preview = this.latestPreview ? `/api/v1/media-generation/jobs/${encodeURIComponent(this.record.id)}/preview?seq=${this.latestPreview.seq}` : null
    return {
      id: this.record.id,
      state: this.record.state,
      stage: ended ? null : (this.view.stage ?? this.record.state),
      step: this.view.step ?? null,
      total: this.view.total ?? null,
      percent: this.view.percent ?? null,
      jobs_ahead: ended ? 0 : (this.view.jobs_ahead ?? 0),
      preview,
      media_ids: this.record.mediaIds,
      record: this.recordView(),
      machine,
      ...(ended ? { end: this.endView() } : {}),
    }
  }

  runningView(): Record<string, unknown> {
    const { stage, step, total, percent } = this.view
    return { id: this.record.id, stage: stage ?? this.record.state, step: step ?? null, total: total ?? null, percent: percent ?? null }
  }

  private recordView(): Record<string, unknown> {
    const r = this.record
    return {
      id: r.id,
      origin: r.origin,
      credential: r.credential,
      request_key: r.requestKey,
      mode: r.mode,
      media_ids: r.mediaIds,
      category: r.category,
      reason: r.reason,
      timestamps: r.timestamps,
      state: r.state,
    }
  }

  private endView(): Record<string, unknown> {
    if (this.record.state === 'failed') return { category: this.record.category, reason: this.record.reason, media_ids: [] }
    return { media_ids: this.record.mediaIds }
  }
}
