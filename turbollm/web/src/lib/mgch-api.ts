// The requests media-generation/chat makes (plan section 5): a forced send and its turn, a part's Retry and Details,
// a job's Cancel and status read, the model wait read, and a media item's view and file. Everything goes to the
// daemon; nothing here addresses ComfyUI (MGCH-W-003).
import { type PartDetailsAnswer, readDetailsAnswer } from '../media/chat/details-answer'
import type { JobSnapshot, MediaRecord, ModelWait } from '../media/chat/generation-types'
import { ApiError, authHeaders } from './api'
import { chatSseEvents } from './chat-api'
import type { ChatFrame } from './chat-types'

/** How long a single read or action may take before the page gives up on it. */
const READ_DEADLINE_MS = 15_000

/** One field a refusal names (`invalid_input`). */
export interface RefusedField {
  field: string
  rule?: string
  reason: string
}

/** A send, Retry or Cancel the daemon refused: the parent's failure category and reason (MGCH-C-023). */
export class GenerationRefusal extends ApiError {
  readonly category: string
  readonly reason: string
  readonly fields: RefusedField[]
  constructor(status: number, category: string, reason: string, fields: RefusedField[]) {
    super(category, reason, status)
    this.name = 'GenerationRefusal'
    this.category = category
    this.reason = reason
    this.fields = fields
  }
}

interface ErrorEnvelope {
  error?: { code?: string; category?: string; reason?: string; message?: string; fields?: RefusedField[] }
}

async function refusalOf(res: Response): Promise<GenerationRefusal> {
  const text = await res.text()
  let envelope: ErrorEnvelope = {}
  try {
    envelope = text ? (JSON.parse(text) as ErrorEnvelope) : {}
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  const error = envelope.error ?? {}
  const reason = error.reason ?? error.message ?? `Request failed with status ${res.status}.`
  return new GenerationRefusal(res.status, error.category ?? error.code ?? 'http_error', reason, error.fields ?? [])
}

async function readJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const res = await fetch(url, { headers: { Accept: 'application/json', ...authHeaders() }, signal })
  if (!res.ok) throw await refusalOf(res)
  return (await res.json()) as T
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...authHeaders() },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(READ_DEADLINE_MS),
  })
  if (!res.ok) throw await refusalOf(res)
  return (await res.json()) as T
}

function withDeadline(signal?: AbortSignal): AbortSignal {
  const deadline = AbortSignal.timeout(READ_DEADLINE_MS)
  return signal ? AbortSignal.any([signal, deadline]) : deadline
}

/** The body of a forced send (`output` image or video): the message as typed, the generation fields, and the request
 *  key every retry of the same send carries (MGCH-C-016). */
export interface ForcedSendBody {
  content: string
  output: 'image' | 'video'
  requestKey: string
  images?: string[]
  input_image?: string
  size?: string
  length_s?: number
  seed?: number
  steps?: number
  negative_prompt?: string
  workflow?: string
}

/** Posts a forced send. Resolves once the daemon accepted it, to the frames of its turn; a refusal before anything was
 *  stored is a GenerationRefusal. */
export async function sendForcedMessage(convId: string, body: ForcedSendBody, signal: AbortSignal): Promise<AsyncGenerator<ChatFrame>> {
  const res = await fetch(`/api/v1/conversations/${encodeURIComponent(convId)}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(body),
    signal,
  })
  if (!res.ok || !res.body) throw await refusalOf(res)
  return chatSseEvents(res.body)
}

function partUrl(convId: string, messageId: string, partId: string): string {
  return `/api/v1/conversations/${encodeURIComponent(convId)}/messages/${encodeURIComponent(messageId)}/parts/${encodeURIComponent(partId)}`
}

/** Submits a part again under a new request key (MGCH-C-034); the part names the new job. */
export function retryPart(convId: string, messageId: string, partId: string): Promise<{ jobId: string }> {
  return postJson(`${partUrl(convId, messageId, partId)}/retry`, {})
}

/** A Details read answered 200 with a body that does not hold the job record and the media records (MGCH-C-094.2). */
export class DetailsUnreadable extends Error {
  constructor() {
    super('The details answer holds no job record and media records.')
    this.name = 'DetailsUnreadable'
  }
}

/** A part's Details: the job record and media records, checked; any other body fails the read like an error does. */
export async function readPartDetails(convId: string, messageId: string, partId: string, signal?: AbortSignal): Promise<PartDetailsAnswer> {
  const answer = readDetailsAnswer(await readJson<unknown>(`${partUrl(convId, messageId, partId)}/details`, withDeadline(signal)))
  if (!answer) throw new DetailsUnreadable()
  return answer
}

/** Asks the parent to cancel a job; answers the state it reports (MGCH-C-033). */
export function cancelJob(jobId: string): Promise<{ state: string }> {
  return postJson(`/api/v1/media-generation/jobs/${encodeURIComponent(jobId)}/cancel`, {})
}

export function readJob(jobId: string, signal?: AbortSignal): Promise<JobSnapshot> {
  return readJson(`/api/v1/media-generation/jobs/${encodeURIComponent(jobId)}`, withDeadline(signal))
}

export function readModelWait(signal?: AbortSignal): Promise<ModelWait> {
  return readJson('/api/v1/media-generation/model-wait', withDeadline(signal))
}

export function readMedia(mediaId: string, signal?: AbortSignal): Promise<MediaRecord> {
  return readJson(`/api/v1/media/${encodeURIComponent(mediaId)}`, withDeadline(signal))
}

/** A media item's bytes, with the auth header an element's own request cannot send. No deadline: a video may be large,
 *  and the result that asked lets go of the read (`signal`) when it goes. */
export async function readMediaFile(mediaId: string, signal: AbortSignal): Promise<Blob> {
  const res = await fetch(`/api/v1/media/${encodeURIComponent(mediaId)}/file`, { headers: authHeaders(), signal })
  if (!res.ok) throw await refusalOf(res)
  return res.blob()
}

/** Whether a read failed because the credential may not use media generation (MGEN-C-070, SF-24). */
export function isPermissionDenied(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403
}
