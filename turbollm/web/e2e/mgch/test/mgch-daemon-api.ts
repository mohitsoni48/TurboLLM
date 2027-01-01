// What the media-generation/chat browser checks do to the daemon besides driving the page, all through the daemon's
// public routes on its own origin (the contract client and chat client of checks.md, Harness): make a chat, send a
// forced generation into it as the composer sends `/image` and `/video` (POST of the chat's messages with `output` and
// the generation fields of generation-fields.ts) and wait until its part ended done, send a text turn whose reply
// model-script gives, and read the parent's job status, the parent's media read and the part's Details read. Arming
// the Details route control goes to the web dev server (mgch-stack.ts).
import { randomUUID } from 'node:crypto'
import type { ScriptStep } from '../../../../src/chat/media/test/test-support/model-script'
import { DETAILS_CONTROL_PATH, type DetailsRouteAnswer } from './mgch-details-control'
import { MGCH_WEB_PORT } from './mgch-ports'

const CALL_DEADLINE_MS = 30_000
const JOB_DEADLINE_MS = 90_000
const POLL_MS = 100

function fromEnv(name: 'MGCH_DAEMON_ORIGIN' | 'MGCH_CONTROL_URL'): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is unset: run with playwright.mgch.config.ts`)
  return value
}

export function daemonOrigin(): string {
  return fromEnv('MGCH_DAEMON_ORIGIN')
}

/** One read of a daemon route: its status, its exact body text and that text parsed. */
export interface RawAnswer {
  status: number
  text: string
  json: unknown
}

async function call(method: string, path: string, body?: unknown): Promise<RawAnswer> {
  const res = await fetch(`${daemonOrigin()}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(CALL_DEADLINE_MS),
  })
  const text = await res.text()
  return { status: res.status, text, json: text ? (JSON.parse(text) as unknown) : null }
}

async function okJson<T>(method: string, path: string, body?: unknown): Promise<T> {
  const answer = await call(method, path, body)
  if (answer.status >= 300) throw new Error(`${method} ${path} answered ${answer.status} ${answer.text}`)
  return answer.json as T
}

/** Makes a chat titled `title`; answers its ID. */
export async function newChat(title: string): Promise<string> {
  return (await okJson<{ id: string }>('POST', '/api/v1/conversations', { title })).id
}

/** The fields a forced send gives (generation-fields.ts names): `size` is `<width>x<height>`. */
export interface ForcedFields {
  negative_prompt?: string
  seed?: number
  steps?: number
  size?: string
  length_s?: number
}

/** One done forced generation: the reply holding it, its part, its job and its media items. */
export interface DoneGeneration {
  messageId: string
  partId: string
  jobId: string
  mediaIds: string[]
}

interface StoredPart {
  partId: string
  jobId: string | null
  lastState: string
  mediaItems: { id: string }[]
}

interface StoredMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  generationParts?: StoredPart[]
}

/** Sends `prompt` into `chatId` as a forced `/<output>` send with `fields`, and waits until its part ended done. */
export async function generate(chatId: string, output: 'image' | 'video', prompt: string, fields: ForcedFields = {}): Promise<DoneGeneration> {
  const before = new Set((await messages(chatId)).map((message) => message.id))
  const res = await fetch(`${daemonOrigin()}/api/v1/conversations/${encodeURIComponent(chatId)}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: prompt, output, ...fields, requestKey: randomUUID() }),
    signal: AbortSignal.timeout(JOB_DEADLINE_MS),
  })
  if (!res.ok) throw new Error(`the forced send of /${output} ${prompt} answered ${res.status} ${await res.text()}`)
  await res.body?.cancel()
  const deadline = Date.now() + JOB_DEADLINE_MS
  while (Date.now() < deadline) {
    const reply = (await messages(chatId)).find((message) => message.role === 'assistant' && !before.has(message.id))
    const part = reply?.generationParts?.at(-1)
    if (reply && part?.jobId && part.lastState === 'done' && part.mediaItems.length > 0) {
      return { messageId: reply.id, partId: part.partId, jobId: part.jobId, mediaIds: part.mediaItems.map((item) => item.id) }
    }
    if (part && ['failed', 'cancelled', 'interrupted'].includes(part.lastState)) throw new Error(`/${output} ${prompt} ended ${part.lastState}`)
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
  throw new Error(`/${output} ${prompt} did not end done within ${JOB_DEADLINE_MS} ms`)
}

/** Scripts model-script's reply to the next engine request. */
export async function scriptNextReply(...steps: ScriptStep[]): Promise<void> {
  const res = await fetch(`${fromEnv('MGCH_CONTROL_URL')}/script`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ steps }),
    signal: AbortSignal.timeout(CALL_DEADLINE_MS),
  })
  if (!res.ok) throw new Error(`scripting model-script answered ${res.status} ${await res.text()}`)
}

/** Sends `content` as a text turn whose reply model-script gives as `reply`, and waits until the turn has ended. */
export async function textTurn(chatId: string, content: string, reply: string): Promise<void> {
  await scriptNextReply({ text: reply })
  const res = await fetch(`${daemonOrigin()}/api/v1/conversations/${encodeURIComponent(chatId)}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ content }),
    signal: AbortSignal.timeout(JOB_DEADLINE_MS),
  })
  if (!res.ok) throw new Error(`the text turn ${content} answered ${res.status} ${await res.text()}`)
  await res.text()
  const stored = (await messages(chatId)).at(-1)
  if (stored?.role !== 'assistant' || stored.content !== reply) throw new Error(`the text turn ${content} stored ${JSON.stringify(stored)}`)
}

/** The chat's stored messages in shown order. */
export async function messages(chatId: string): Promise<StoredMessage[]> {
  return (await okJson<{ messages?: StoredMessage[] }>('GET', `/api/v1/conversations/${encodeURIComponent(chatId)}`)).messages ?? []
}

/** The parent's job record (`GET /api/v1/media-generation/jobs/:id`, `record`). */
export async function jobRecord(jobId: string): Promise<Record<string, unknown>> {
  return (await okJson<{ record: Record<string, unknown> }>('GET', `/api/v1/media-generation/jobs/${encodeURIComponent(jobId)}`)).record
}

/** The parent's media read (`GET /api/v1/media/:id`). */
export function mediaRead(mediaId: string): Promise<Record<string, unknown>> {
  return okJson<Record<string, unknown>>('GET', `/api/v1/media/${encodeURIComponent(mediaId)}`)
}

/** The part's Details read as the daemon answers it, with its exact body text. */
export function partDetails(chatId: string, generation: DoneGeneration): Promise<RawAnswer> {
  return call('GET', detailsPath(chatId, generation))
}

export function detailsPath(chatId: string, generation: Pick<DoneGeneration, 'messageId' | 'partId'>): string {
  const ids = [chatId, generation.messageId, generation.partId].map(encodeURIComponent)
  return `/api/v1/conversations/${ids[0]}/messages/${ids[1]}/parts/${ids[2]}/details`
}

/** Arms the Details route control: the next Details read the page makes answers `next`. */
export async function armDetailsRoute(next: DetailsRouteAnswer): Promise<void> {
  const res = await fetch(`http://127.0.0.1:${MGCH_WEB_PORT}${DETAILS_CONTROL_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ next }),
    signal: AbortSignal.timeout(CALL_DEADLINE_MS),
  })
  if (!res.ok) throw new Error(`arming the Details route with ${next} answered ${res.status} ${await res.text()}`)
}
