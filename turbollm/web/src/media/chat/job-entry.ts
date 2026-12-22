// What a card knows of its job: the latest snapshot from the status read or the `mgen.job` events, and the highest
// whole percent seen (MGCH-C-104). Events arrive in order and always apply; a status read may answer after a newer
// event, so it applies only when it is not behind what the page already has. A job's end is final.
import { isEndState } from './announcements'
import { type CardPercent, nextCardPercent } from './card-percent'
import type { JobSnapshot } from './generation-types'

export interface JobEntry {
  snapshot: JobSnapshot
  percent: CardPercent | null
}

const STATE_RANK: Record<string, number> = { queued: 0, starting: 1, freeing_gpu: 2, rendering: 3, saving: 4 }

/** Whether snapshot `a` of a job is further along than `b`. */
function ahead(a: JobSnapshot, b: JobSnapshot): boolean {
  if (isEndState(a.state)) return !isEndState(b.state)
  if (isEndState(b.state)) return false
  const rankA = STATE_RANK[a.state] ?? 0
  const rankB = STATE_RANK[b.state] ?? 0
  if (rankA !== rankB) return rankA > rankB
  if (a.state === 'queued') return (a.jobs_ahead ?? 0) < (b.jobs_ahead ?? 0)
  return (a.step ?? 0) > (b.step ?? 0)
}

/** The entry once `snapshot` is applied: an event always applies, except over an end; a read only when it is not
 *  behind the entry. */
export function withSnapshot(entry: JobEntry | undefined, snapshot: JobSnapshot, source: 'event' | 'read'): JobEntry {
  if (entry && isEndState(entry.snapshot.state) && !isEndState(snapshot.state)) return entry
  if (entry && source === 'read' && ahead(entry.snapshot, snapshot)) return entry
  const percent = typeof snapshot.percent === 'number' ? nextCardPercent(entry?.percent ?? null, snapshot.percent) : (entry?.percent ?? null)
  return { snapshot, percent }
}

/** Whether `value` reads as a job snapshot. */
export function isJobSnapshot(value: unknown): value is JobSnapshot {
  const candidate = value as Partial<JobSnapshot> | null
  return typeof candidate === 'object' && candidate !== null && typeof candidate.id === 'string' && typeof candidate.state === 'string'
}
