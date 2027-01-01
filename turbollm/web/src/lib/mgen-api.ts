// The media generation reads the page makes (MGEN-C-080, MGEN-C-112, MGEN-W-002, MGEN-W-004): the status, open to every
// credential holding `media:generate`, so a remote browser shows the same chip as a local one, and one job's status,
// for a job that ended while the page was away. The page follows changes through the `mgen.*` events of the one event
// stream (live-events.ts); nothing here addresses ComfyUI.
import type { MediaGenerationStatus } from '@contract/media-status'
import { ApiError, authHeaders } from './api'

export const MEDIA_STATUS_URL = '/api/v1/media-generation/status'

/** How long a job read may take before the page gives up on it. */
const JOB_READ_DEADLINE_MS = 15_000

export function getMediaGenerationStatus(signal: AbortSignal): Promise<MediaGenerationStatus> {
  return readJson<MediaGenerationStatus>(MEDIA_STATUS_URL, signal)
}

/** One job's status read (`GET /api/v1/media-generation/jobs/:id`), in the shape of its `mgen.job` event. */
export function getMediaGenerationJob(jobId: string): Promise<Record<string, unknown>> {
  return readJson<Record<string, unknown>>(`/api/v1/media-generation/jobs/${encodeURIComponent(jobId)}`, AbortSignal.timeout(JOB_READ_DEADLINE_MS))
}

async function readJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const res = await fetch(url, { headers: { Accept: 'application/json', ...authHeaders() }, signal })
  const text = await res.text()
  const data: unknown = text ? JSON.parse(text) : undefined
  if (!res.ok) {
    const error = (data as { error?: { code?: string; message?: string } } | undefined)?.error
    throw new ApiError(error?.code ?? 'http_error', error?.message ?? `Request failed with status ${res.status}.`, res.status)
  }
  return data as T
}
