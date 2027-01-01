// A job record (MGEN-C-010.2, MGEN-C-013, MGEN-C-102): what was asked, what ran, how it ended, and when each state
// was entered. Persisted on every state change; the live progress of a running job is held beside it in memory.
import type { JobState } from '../domain/job-state'
import type { Mode } from '../domain/values'

export interface JobRecord {
  id: string
  origin: Record<string, unknown>
  /** The submitting credential's identity (MGEN-C-111). */
  credential: string
  request_key: string | null
  mode: Mode
  requested: Record<string, unknown>
  resolved: Record<string, unknown>
  /** The workflow that ran; `id` names a media-generation/workflows workflow (MGWF-C-047.3, MGWF-C-048.2). */
  workflow: { id?: string; name: string; version: string } | null
  ignored_fields: string[]
  media_ids: string[]
  category: string | null
  reason: string | null
  timestamps: Partial<Record<JobState, number>>
  state: JobState
}

/** The live part of a job that is not persisted: stage progress and the latest preview frame. */
export interface JobProgress {
  /** A stage within the state, when it has one of its own (`starting_backend`, `reconnecting`); else the state. */
  stage: string | null
  /** The chat model the job unloads, while it is freeing the GPU (MGEN-C-030.6); else null. */
  model: string | null
  step: number | null
  total: number | null
  percent: number | null
  previewSeq: number
  preview: { mime: string; bytes: Uint8Array } | null
}

export function emptyProgress(): JobProgress {
  return { stage: null, model: null, step: null, total: null, percent: null, previewSeq: 0, preview: null }
}

/** The end part of a job event and snapshot: media IDs when done, category and reason when failed. */
export function endOf(record: JobRecord): Record<string, unknown> | undefined {
  if (record.state === 'done') return { media_ids: record.media_ids }
  if (record.state === 'failed') return { category: record.category, reason: record.reason, media_ids: [] }
  if (record.state === 'cancelled' || record.state === 'interrupted') return { media_ids: [] }
  return undefined
}
