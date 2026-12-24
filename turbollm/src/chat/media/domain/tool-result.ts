// The structured tool result a generate call returns to the model (MGCH-C-003, MGCH-C-005, MGCH-C-040.3, MGCH-C-101),
// built from the parent's job record with its media items, or from a refusal (no job). Spelled in snake_case: it is
// the JSON the model reads.
import { SHOWN_NOTE } from './shown-note'

export interface EndedJobMedia {
  id: string
  type: string
  width: number
  height: number
  duration_s?: number
}

/** A job that ended, as the parent's job record and media reads describe it. */
export interface EndedJob {
  id: string
  state: 'done' | 'failed' | 'cancelled' | 'interrupted'
  workflow?: { name: string; version: string } | null
  resolved?: Record<string, unknown>
  media?: EndedJobMedia[]
  category?: string | null
  reason?: string | null
}

export interface GenerateRefusal {
  category: string
  reason: string
  fields?: string[]
}

export type GenerateOutcome = { job: EndedJob } | { refusal: GenerateRefusal }

export function toolResultFor(outcome: GenerateOutcome): Record<string, unknown> {
  if ('refusal' in outcome) return refusedResult(outcome.refusal)
  const job = outcome.job
  if (job.state === 'done') return doneResult(job)
  if (job.state === 'failed') return { status: 'failed', job_id: job.id, category: job.category ?? null, reason: job.reason ?? null }
  if (job.state === 'cancelled') return { status: 'cancelled', job_id: job.id, cancelled_by: 'user' }
  return { status: 'interrupted', job_id: job.id }
}

function refusedResult(refusal: GenerateRefusal): Record<string, unknown> {
  const result: Record<string, unknown> = { status: 'refused', category: refusal.category, reason: refusal.reason }
  if (refusal.fields) result.fields = [...refusal.fields]
  return result
}

function doneResult(job: EndedJob): Record<string, unknown> {
  const resolved = job.resolved ?? {}
  return {
    status: 'done',
    job_id: job.id,
    media_items: (job.media ?? []).map(mediaItem),
    seed: resolved.seed ?? null,
    steps: resolved.steps ?? null,
    size: { width: resolved.width ?? null, height: resolved.height ?? null },
    length_s: resolved.length_s ?? null,
    workflow: job.workflow ?? null,
    shown_to_user: true,
    note: SHOWN_NOTE,
  }
}

function mediaItem(item: EndedJobMedia): EndedJobMedia {
  const shown: EndedJobMedia = { id: item.id, type: item.type, width: item.width, height: item.height }
  if (item.duration_s !== undefined) shown.duration_s = item.duration_s
  return shown
}
