// A registration as it arrives (MGEN-C-055): multipart with the JSON `details` part first and the `file` part after
// it. The file is handed on as a stream while it arrives, so a 2 GiB file is never held in memory.
import type { Readable } from 'node:stream'
import type { FieldFailure } from '../domain/submission'
import type { MediaItem } from '../store/media-repository'
import { MultipartError, multipartBoundary, readMultipart } from '../../http/multipart'

export interface RegistrationDetails {
  origin: Record<string, unknown>
  prompt: string | null
  mode: string | null
  requestKey: string | null
  /** `created_at` (SF-3, epoch ms): the created time to record, held between 0 and now by the store. */
  createdAt: number | null
}

export type Registration = { ok: true; item: MediaItem } | { ok: false; fields: FieldFailure[] }

const DETAILS_MAX_BYTES = 64 * 1024

export async function readRegistration(request: Request, store: (details: RegistrationDetails, file: Readable) => Promise<MediaItem>): Promise<Registration> {
  const boundary = multipartBoundary(request.headers.get('content-type') ?? undefined)
  if (boundary === null || !request.body) return refused('file', 'must be sent as multipart/form-data with details and file parts')
  const state: { details: RegistrationDetails | null; item: MediaItem | null; failure: FieldFailure | null } = { details: null, item: null, failure: null }
  try {
    await readMultipart(request.body, boundary, async (head, part) => {
      if (head.name === 'details') {
        state.details = parseDetails(await text(part))
        if (!state.details) state.failure = { field: 'details', rule: 'must be a JSON object with an origin' }
      } else if (head.name === 'file' && state.details && !state.item) state.item = await store(state.details, part)
      else part.resume()
    })
  } catch (error) {
    if (error instanceof MultipartError) return refused('file', 'must be sent as multipart/form-data with details and file parts')
    throw error
  }
  if (state.failure) return { ok: false, fields: [state.failure] }
  return state.item ? { ok: true, item: state.item } : refused('file', 'is required after the details')
}

function refused(field: string, rule: string): Registration {
  return { ok: false, fields: [{ field, rule }] }
}

function parseDetails(raw: string): RegistrationDetails | null {
  try {
    const value = JSON.parse(raw) as { origin?: unknown; prompt?: unknown; mode?: unknown; request_key?: unknown; created_at?: unknown }
    const origin = value.origin
    if (origin === null || typeof origin !== 'object' || typeof (origin as { kind?: unknown }).kind !== 'string') return null
    return {
      origin: origin as Record<string, unknown>,
      prompt: typeof value.prompt === 'string' ? value.prompt : null,
      mode: typeof value.mode === 'string' ? value.mode : null,
      requestKey: typeof value.request_key === 'string' && value.request_key !== '' ? value.request_key : null,
      createdAt: typeof value.created_at === 'number' && Number.isFinite(value.created_at) ? value.created_at : null,
    }
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

async function text(part: Readable): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of part) {
    size += (chunk as Buffer).length
    if (size <= DETAILS_MAX_BYTES) chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}
