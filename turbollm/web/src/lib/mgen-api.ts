// The media generation status read (MGEN-C-080, MGEN-C-112, MGEN-W-004): `GET /api/v1/media-generation/status`, open to
// every credential holding `media:generate`, so a remote browser shows the same chip as a local one. The page follows
// changes through the `mgen.*` events of the one event stream (live-events.ts); nothing here addresses ComfyUI.
import type { MediaGenerationStatus } from '@contract/media-status'
import { ApiError, authHeaders } from './api'

export const MEDIA_STATUS_URL = '/api/v1/media-generation/status'

export async function getMediaGenerationStatus(signal: AbortSignal): Promise<MediaGenerationStatus> {
  const res = await fetch(MEDIA_STATUS_URL, { headers: { Accept: 'application/json', ...authHeaders() }, signal })
  const text = await res.text()
  const data: unknown = text ? JSON.parse(text) : undefined
  if (!res.ok) {
    const error = (data as { error?: { code?: string; message?: string } } | undefined)?.error
    throw new ApiError(error?.code ?? 'http_error', error?.message ?? `Request failed with status ${res.status}.`, res.status)
  }
  return data as MediaGenerationStatus
}
