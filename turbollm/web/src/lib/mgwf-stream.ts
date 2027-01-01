// The `mgwf.*` events of the one event stream (GET /api/v1/events, live-events.ts) applied to the workflow queries
// (MGWF-C-060.4): a capabilities event carries the whole read and replaces it, a download event replaces its mode's
// download progress. Kept apart from mgwf-queries.ts, which reads the stream's liveness from live-events.ts.
import type { DownloadEvent, WorkflowCapabilities, WorkflowMode } from '@contract/media-workflows'
import type { QueryClient } from '@tanstack/react-query'

export const mgwfKeys = { capabilities: ['mgwf-capabilities'] as const, downloads: ['mgwf-downloads'] as const }

/** The latest `mgwf.download` event per mode. */
export type DownloadsByMode = Partial<Record<WorkflowMode, DownloadEvent>>

export function isMgwfEvent(event: string): boolean {
  return event.startsWith('mgwf.')
}

/** Applies one `mgwf.*` event; a damaged one leaves every query as it was. */
export function applyMgwfEvent(qc: QueryClient, event: string, data: string): void {
  const parsed = parseData(data)
  if (parsed === null) return
  if (event === 'mgwf.capabilities' && isObject(parsed.capabilities)) {
    qc.setQueryData<WorkflowCapabilities>(mgwfKeys.capabilities, parsed.capabilities as unknown as WorkflowCapabilities)
  }
  if (event === 'mgwf.download' && typeof parsed.mode === 'string') {
    const download = parsed as unknown as DownloadEvent
    qc.setQueryData<DownloadsByMode>(mgwfKeys.downloads, (current) => ({ ...current, [download.mode]: download }))
  }
}

function parseData(data: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(data)
    return isObject(value) ? value : null
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
