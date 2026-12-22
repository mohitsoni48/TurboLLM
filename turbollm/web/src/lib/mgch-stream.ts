// The parent's `mgen.*` events (live-events.ts, mgen-stream.ts) applied to what the chat's cards and waiting replies
// show: each job's snapshot, its latest preview, the model wait state, and the jobs that failed (MGCH-C-104,
// MGCH-C-106). Kept in the query cache, which every card of the same job shares.
import type { QueryClient } from '@tanstack/react-query'
import { isEndState } from '../media/chat/announcements'
import type { JobSnapshot, ModelWait } from '../media/chat/generation-types'
import { isJobSnapshot, type JobEntry, withSnapshot } from '../media/chat/job-entry'

export const mgchKeys = {
  job: (jobId: string) => ['mgch-job', jobId] as const,
  preview: (jobId: string) => ['mgch-preview', jobId] as const,
  modelWait: ['mgch-model-wait'] as const,
  failures: ['mgch-job-failures'] as const,
  /** A result's media record (MGCH-C-037), which the gallery's delete notices mark deleted (MGGL-C-008.3). */
  media: (mediaId: string) => ['mgch-media', mediaId] as const,
}

/** The latest preview frame of a running job, as an image source. Only the latest is held (MGCH-C-032). */
export interface JobPreview {
  seq: number
  src: string
}

/** A job that ended failed, with when the page heard of it. */
export interface JobFailure {
  jobId: string
  reason: string
  at: number
}

/** The failures a page keeps for its waiting replies: enough for any queue a reply waits behind. */
const FAILURES_KEPT = 50

/** Applies one parsed `mgen.*` event to the chat's caches. */
export function applyMgchEvent(qc: QueryClient, event: string, data: unknown): void {
  if (event === 'mgen.job' && isJobSnapshot(data)) applyJob(qc, data)
  else if (event === 'mgen.preview') applyPreview(qc, data)
  else if (event === 'mgen.model_wait' && isModelWait(data)) qc.setQueryData<ModelWait>(mgchKeys.modelWait, data)
}

function applyJob(qc: QueryClient, snapshot: JobSnapshot): void {
  qc.setQueryData<JobEntry>(mgchKeys.job(snapshot.id), (entry) => withSnapshot(entry, snapshot, 'event'))
  if (!isEndState(snapshot.state)) return
  qc.setQueryData<JobPreview | null>(mgchKeys.preview(snapshot.id), null)
  if (snapshot.state === 'failed') {
    const failure = { jobId: snapshot.id, reason: snapshot.end?.reason ?? '', at: Date.now() }
    qc.setQueryData<JobFailure[]>(mgchKeys.failures, (failures = []) => [...failures, failure].slice(-FAILURES_KEPT))
  }
}

function applyPreview(qc: QueryClient, data: unknown): void {
  const frame = data as { job?: unknown; seq?: unknown; mime?: unknown; data?: unknown } | null
  if (typeof frame?.job !== 'string' || typeof frame.data !== 'string' || typeof frame.mime !== 'string') return
  const ended = qc.getQueryData<JobEntry>(mgchKeys.job(frame.job))
  if (ended && isEndState(ended.snapshot.state)) return
  const seq = typeof frame.seq === 'number' ? frame.seq : 0
  qc.setQueryData<JobPreview | null>(mgchKeys.preview(frame.job), (shown) => (shown && shown.seq > seq ? shown : { seq, src: `data:${frame.mime};base64,${frame.data}` }))
}

function isModelWait(value: unknown): value is ModelWait {
  return typeof value === 'object' && value !== null && typeof (value as { held?: unknown }).held === 'boolean'
}
