// The Video object (MGAP-C-040, MGAP-C-041, MGAP-C-105) of one API video: its status, progress and error through the
// Video status table, with progress never lower than the last value sent for the video, and the `turbollm` block.
import type { JobRecord } from '../queue/job-record'
import { videoStatus } from './domain/video-view'

/** The parent's status read of the job (JobBook.snapshot). */
export interface JobSnapshot {
  record: JobRecord
  stage?: unknown
  step?: unknown
  total?: unknown
  percent?: unknown
  jobs_ahead?: unknown
}

export class VideoObjects {
  /** The last progress sent per video, in memory only (MGAP-C-105). */
  private readonly floors = new Map<string, number>()

  /** The Video object of `snapshot`; `apiIgnored` are the request fields the API did not use. */
  of(snapshot: JobSnapshot, apiIgnored: readonly string[] = []): Record<string, unknown> {
    const { record } = snapshot
    const percent = typeof snapshot.percent === 'number' ? snapshot.percent : null
    const failure = { category: record.category ?? 'backend_failed', reason: record.reason ?? '' }
    const view = videoStatus({ state: record.state, percent, failure }, this.floors.get(record.id) ?? 0)
    this.floors.set(record.id, view.progress)
    const done = record.timestamps.done
    return {
      id: record.id,
      object: 'video',
      model: record.workflow?.id ?? 'default',
      status: view.status,
      progress: view.progress,
      created_at: Math.floor((record.timestamps.queued ?? 0) / 1000),
      completed_at: view.has_completed_at && done !== undefined ? Math.floor(done / 1000) : null,
      expires_at: null,
      seconds: String(record.resolved.length_s ?? ''),
      size: `${record.resolved.width}x${record.resolved.height}`,
      error: view.error,
      turbollm: {
        mode: record.mode,
        stage: snapshot.stage ?? null,
        step: snapshot.step ?? null,
        total: snapshot.total ?? null,
        jobs_ahead: snapshot.jobs_ahead ?? 0,
        seed: record.resolved.seed ?? null,
        media_ids: record.media_ids,
        ignored_fields: [...new Set([...apiIgnored, ...record.ignored_fields])],
      },
    }
  }

  forget(id: string): void {
    this.floors.delete(id)
  }
}
