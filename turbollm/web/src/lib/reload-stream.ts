// The reload events of the one event stream (GET /api/v1/events, live-events.ts): `engine.reload_failed` with the
// model, its key, the load options and the reason, and `engine.reload_cleared` once the model runs (MGEN-C-036.7,
// .8). The daemon sends them only to a credential that may load models (SF-7). Each is kept, with when it came, for
// the reload-failed notice, which weighs it against the status read's `engine.reloadFailure`.
import type { QueryClient } from '@tanstack/react-query'

export const RELOAD_FAILED_EVENT = 'engine.reload_failed'
export const RELOAD_CLEARED_EVENT = 'engine.reload_cleared'

export const reloadEventKey = ['reload-event'] as const

/** A failed reload as the notice shows it. */
export interface ShownReloadFailure {
  modelKey: string
  modelName: string
  reason: string
}

/** The last reload event: the failure it reported (null once cleared) and when it came. */
export interface ReloadEventState {
  failure: ShownReloadFailure | null
  at: number
}

export function isReloadEvent(event: string): boolean {
  return event === RELOAD_FAILED_EVENT || event === RELOAD_CLEARED_EVENT
}

export function applyReloadEvent(qc: QueryClient, event: string, data: string, now = Date.now()): void {
  const failure = event === RELOAD_FAILED_EVENT ? failureOf(data) : null
  if (event === RELOAD_FAILED_EVENT && !failure) return
  qc.setQueryData<ReloadEventState>(reloadEventKey, { failure, at: now })
}

function failureOf(data: string): ShownReloadFailure | null {
  try {
    const parsed = JSON.parse(data) as Record<string, unknown>
    if (typeof parsed.model !== 'string' || typeof parsed.reason !== 'string') return null
    return { modelKey: String(parsed.model_key ?? ''), modelName: parsed.model, reason: parsed.reason }
  } catch {
    return null
  }
}
