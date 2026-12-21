// The `mgen.*` events of the one event stream (GET /api/v1/events, live-events.ts) applied to the media generation
// status query (MGEN-C-105, MGEN-W-002): kept apart from mgen-queries.ts, which imports live-events.ts.
import type { MediaGenerationStatus } from '@contract/media-status'
import type { QueryClient } from '@tanstack/react-query'
import { withMgenEvent } from '../media/mgen-events'

export const mgenKeys = { status: ['mgen-status'] as const }

/** Whether a message of the event stream is one of media generation's. */
export function isMgenEvent(event: string): boolean {
  return event.startsWith('mgen.')
}

/** Applies one `mgen.*` event of the event stream to the status query. */
export function applyMgenEvent(qc: QueryClient, event: string, data: string): void {
  const parsed = parseData(data)
  if (parsed === undefined) return
  qc.setQueryData<MediaGenerationStatus>(mgenKeys.status, (status) => withMgenEvent(status, event, parsed))
}

function parseData(data: string): unknown {
  try {
    return JSON.parse(data)
  } catch {
    return undefined
  }
}
