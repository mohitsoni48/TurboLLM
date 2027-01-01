// The scenes of the media-generation/chat card, result, setup card and waiting checks (checks.md flow:mgch-card-*,
// flow:mgch-inline-results, flow:mgch-result-details, flow:mgch-setup-card, flow:mgch-wait-*, flow:mgch-web-*), on the
// shared chat daemon (mgch-chat-daemon.ts): a chat whose reply holds generation parts, the media records and Details
// answers behind them, and the parent routes the shared daemon does not answer (job cancel, the model wait read) put
// in front of it. Every request the page makes is still recorded in `daemon.requests`; nothing reaches a real host.
//
// Assumed wire shapes, beyond the shared ones of mgch-chat-daemon.ts (the implementer binds to these):
// - job cancel `POST /api/v1/media-generation/jobs/:id/cancel` answers `{ state }`, the parent's job-routes.ts.
// - the model wait read `GET /api/v1/media-generation/model-wait` answers the parent's ModelWait
//   `{ held, reads, count, model }` (src/media/domain/model-wait.ts), as does the `mgen.model_wait` event.
// - a media read answers the parent's media view (src/media/http/media-views.ts), `deleted: true` once deleted.
// - Details `GET .../parts/:partId/details` answers `{ job, media }`: the parent's job record and the media views.
// - a reply's part order is its `timeline` (`{ type: 'generation', id: partId }` beside text blocks, plan section 4).
import { act, screen, waitFor, within } from '@testing-library/react'
import { expect } from 'vitest'
import { fakeDaemonTable, PAGE_ORIGIN } from './fake-daemon-table'
import { chatText } from './mgch-spec'
import type { GalleryItem } from './mggl-gallery-store'
import { type ChatDaemon, type GenerationPartWire, LiveTurn, type MessageWire, messageWire, type TurnFrameWire } from './mgch-chat-daemon'

export const CHAT_ID = 'c1'
export const USER_ID = 'u1'
export const REPLY_ID = 'a1'
export const PART_ID = 'p1'
export const JOB_ID = 'job-1'
export const FOX = 'a red fox'
export const MODEL_NAME = 'qwen3-8b'

/** One generation part of a reply: by default the owning part of `/image a red fox`'s queued job. */
export function generationPart(fields: Partial<GenerationPartWire> = {}): GenerationPartWire {
  return {
    partId: PART_ID,
    origin: 'forced',
    kind: 'owning',
    jobId: JOB_ID,
    lastState: 'queued',
    requested: { mode: 'text_to_image', prompt: FOX },
    mediaItems: [],
    ...fields,
  }
}

export type ReplyBlock = { text: string } | { part: GenerationPartWire }

/** An assistant reply holding `blocks` in order: its content, timeline, generation parts and parts view. */
export function replyWire(convId: string, id: string, seq: number, blocks: ReplyBlock[], extra: Partial<MessageWire> = {}): MessageWire {
  const parts = blocks.flatMap((block) => ('part' in block ? [block.part] : []))
  return messageWire(convId, id, seq, 'assistant', blocks.map((block) => ('text' in block ? block.text : '')).join(''), {
    generationParts: parts,
    timeline: blocks.map((block) => ('text' in block ? { type: 'text', text: block.text } : { type: 'generation', id: block.part.partId })),
    parts: blocks.map((block) => ('text' in block ? { type: 'text', text: block.text } : partView(block.part))),
    ...extra,
  })
}

function partView(part: GenerationPartWire): Record<string, unknown> {
  const media = part.mediaItems[0]
  if (part.lastState === 'done' && media) return { type: media.type, partId: part.partId, job_id: part.jobId, media_id: media.id }
  return { type: 'generation', partId: part.partId, job_id: part.jobId, state: part.lastState }
}

/** Adds chat `convId` holding the user's `/image <prompt>` and a forced reply with `parts`, one block each. */
export function forcedChat(daemon: ChatDaemon, parts: GenerationPartWire[], options: { convId?: string; prompt?: string; replyId?: string } = {}): void {
  const convId = options.convId ?? CHAT_ID
  daemon.addConversation(convId, [
    messageWire(convId, USER_ID, 1, 'user', `/image ${options.prompt ?? FOX}`),
    replyWire(convId, options.replyId ?? REPLY_ID, 2, parts.map((part) => ({ part }))),
  ])
}

/** Adds chat `convId` where each of `parts` is the forced reply to its own `/image <prompt>` message, in order. */
export function chatOfForcedReplies(daemon: ChatDaemon, parts: GenerationPartWire[], convId = CHAT_ID): void {
  daemon.addConversation(
    convId,
    parts.flatMap((part, index) => [
      messageWire(convId, `u${index + 1}`, 2 * index + 1, 'user', `/image ${String(part.requested.prompt ?? FOX)}`),
      replyWire(convId, `a${index + 1}`, 2 * index + 2, [{ part }]),
    ]),
  )
}

/** Adds chat `convId` whose last reply (`REPLY_ID`, to `userText`) the daemon is still running after `earlier`, and
 *  returns the turn a page attaching to it follows (`GET .../stream`). */
export function runningChat(daemon: ChatDaemon, userText: string, earlier: MessageWire[] = [], convId = CHAT_ID): LiveTurn {
  const seq = earlier.length
  daemon.addConversation(
    convId,
    [...earlier, messageWire(convId, USER_ID, seq + 1, 'user', userText), messageWire(convId, REPLY_ID, seq + 2, 'assistant', '', { stats: { aborted: false } })],
    { runningReplyId: REPLY_ID },
  )
  const turn = new LiveTurn()
  daemon.answerNextStream(turn)
  return turn
}

/** Waits until the page attached to the running reply (`GET .../stream`), so a reply that shows nothing is not a
 *  page that never followed the turn. */
export async function pageAttached(daemon: ChatDaemon): Promise<void> {
  await waitFor(() => expect(daemon.requestsTo('GET', /^\/api\/v1\/conversations\/[^/]+\/stream$/).length, 'the page attached to the running reply').toBeGreaterThan(0), { timeout: 5_000 })
}

/** The frames an attaching page gets first: the daemon's meta, then the run's frame 0. */
export function attachFrames(): TurnFrameWire[] {
  const meta = { userMessageId: USER_ID, assistantMessageId: REPLY_ID }
  return [
    { event: 'meta', data: meta },
    { seq: 0, event: 'meta', data: meta },
  ]
}

/** The fields a test gives a chat media item: the item `chatMediaItem` seeds and `mediaRecord` writes. */
export interface ChatMediaFields {
  type?: 'image' | 'video'
  width?: number
  height?: number
  durationS?: number | null
  prompt?: string
  jobId?: string
  deleted?: boolean
}

/** A media item made by the forced reply of the card scene, as the one fake media store seeds it (`daemon.seed`): the
 *  parent's media read answers it as `mediaRecord` writes it. */
export function chatMediaItem(id: string, fields: ChatMediaFields = {}): Partial<GalleryItem> & { id: string } {
  const type = fields.type ?? 'image'
  return {
    id,
    type,
    origin: { kind: 'chat', conversation: CHAT_ID, message: REPLY_ID },
    refs: [{ chatId: CHAT_ID, messageId: REPLY_ID }],
    jobId: fields.jobId ?? JOB_ID,
    resolved: {},
    prompt: fields.prompt ?? FOX,
    bytes: 4096,
    width: fields.width ?? 1024,
    height: fields.height ?? 768,
    durationS: fields.durationS ?? (type === 'video' ? 2 : null),
    createdAt: Date.parse('2026-12-22T10:00:00.000Z'),
    deleted: fields.deleted ?? false,
  }
}

/** A media item as the parent's media read answers it (a Details answer's `media`). */
export function mediaRecord(id: string, fields: ChatMediaFields = {}): Record<string, unknown> {
  const type = fields.type ?? 'image'
  return {
    id,
    origin: { kind: 'chat', conversation: CHAT_ID, message: REPLY_ID },
    job_id: fields.jobId ?? JOB_ID,
    mode: type === 'image' ? 'text_to_image' : 'text_to_video',
    resolved: {},
    prompt: fields.prompt ?? FOX,
    workflow: { name: 'sdxl-basic', version: '1' },
    media_type: type === 'image' ? 'image/png' : 'video/mp4',
    bytes: 4096,
    width: fields.width ?? 1024,
    height: fields.height ?? 768,
    duration_s: fields.durationS ?? (type === 'video' ? 2 : null),
    created_at: '2026-12-22T10:00:00.000Z',
    ...(fields.deleted ? { deleted: true, reason: chatText('mgen.media.deleted') } : {}),
  }
}

/** A job's end snapshot, as the parent sends it on `mgen.job` and answers the status read (job-book.ts). */
export function endedJob(id: string, state: 'done' | 'failed' | 'cancelled' | 'interrupted', end: { mediaIds?: string[]; category?: string; reason?: string } = {}): Record<string, unknown> {
  const mediaIds = end.mediaIds ?? []
  const endPart = state === 'failed' ? { category: end.category ?? 'backend_failed', reason: end.reason ?? '', media_ids: [] } : { media_ids: mediaIds }
  return { id, state, stage: null, step: null, total: null, percent: state === 'done' ? 100 : null, jobs_ahead: 0, preview: null, media_ids: mediaIds, end: endPart }
}

/** A rendering job's snapshot at `step` of `total`. */
export function renderingJob(id: string, step: number, total: number, percent: number): Record<string, unknown> {
  return { id, state: 'rendering', stage: 'rendering', step, total, percent, jobs_ahead: 0, preview: null, media_ids: [] }
}

/** The parent's model wait state (src/media/domain/model-wait.ts). */
export interface ModelWait {
  held: boolean
  reads: string | null
  count: number | null
  model: string | null
}

export function waitingFor(count: number): ModelWait {
  return { held: true, reads: 'mgen.chat.waiting_for_media', count, model: null }
}

export function reloading(model = MODEL_NAME): ModelWait {
  return { held: true, reads: 'mgen.stage.reloading', count: null, model }
}

export const NOT_HELD: ModelWait = { held: false, reads: null, count: null, model: null }

export interface CancelAnswer {
  status: number
  body: unknown
}

export interface CardRoutes {
  /** The model wait read's current answer. */
  modelWait: ModelWait
  /** When each model wait read was made (`Date.now()`, so fake time when Date is faked). */
  readonly modelWaitReadsAt: number[]
  /** Answers the next cancel with `answer`; unqueued, a cancel answers `{ state: 'cancelled' }` at once. */
  answerNextCancel(answer: CancelAnswer): void
  /** Holds the next cancel unanswered until the returned function is called with its answer. */
  holdNextCancel(): (answer: CancelAnswer) => Promise<void>
  /** Runs `onRetry` when a part Retry is posted, before the shared daemon answers it. */
  onRetry(handler: (partId: string) => void): void
  /** Cuts the page's whole connection (every request fails, open streams drop) until `restoreConnection`. */
  cutConnection(): void
  restoreConnection(): void
}

/** Puts the parent's job cancel and model wait routes on the route table's cards layer, in front of the shared
 *  daemon, the credential rule of a media read for a credential without `media:generate` (403 `permission_denied`,
 *  MGEN-C-070), and a connection cut that fails every request. Call it from `openChatApp`'s `prepare`. */
export function installCardRoutes(daemon: ChatDaemon, options: { credential?: 'owner' | 'remote_with_media' | 'remote_without_media' } = {}): CardRoutes {
  const table = fakeDaemonTable()
  const cancelAnswers: (CancelAnswer | Promise<CancelAnswer>)[] = []
  const retryHandlers: ((partId: string) => void)[] = []
  let offline = false
  const routes: CardRoutes = {
    modelWait: NOT_HELD,
    modelWaitReadsAt: [],
    answerNextCancel: (answer) => void cancelAnswers.push(answer),
    holdNextCancel() {
      const gate = table.gate('the cancel held by holdNextCancel')
      let given: CancelAnswer | undefined
      cancelAnswers.push(gate.wait().then(() => given as CancelAnswer))
      return async (answer) => {
        await act(async () => {
          given = answer
          gate.release()
          await new Promise((resolve) => setTimeout(resolve, 20))
        })
      }
    },
    onRetry: (handler) => void retryHandlers.push(handler),
    cutConnection() {
      offline = true
      daemon.media.dropConnection()
    },
    restoreConnection() {
      offline = false
      daemon.media.restoreConnection()
    },
  }

  table.route('cards', async (request, next) => {
    const { method, url } = request
    if (offline) throw new TypeError('Failed to fetch')
    if (url.origin !== PAGE_ORIGIN) return null
    if (options.credential === 'remote_without_media' && url.pathname.startsWith('/api/v1/media')) {
      return json(403, { error: { code: 'permission_denied', category: 'permission_denied', capability: 'media:generate', reason: chatText('mgen.error.permission_denied', { capability: 'media:generate' }) } })
    }
    if (method === 'POST' && /^\/api\/v1\/media-generation\/jobs\/[^/]+\/cancel$/.test(url.pathname)) {
      const answer = await (cancelAnswers.shift() ?? { status: 200, body: { state: 'cancelled' } })
      return json(answer.status, answer.body)
    }
    if (method === 'GET' && url.pathname === '/api/v1/media-generation/model-wait') {
      routes.modelWaitReadsAt.push(Date.now())
      return json(200, routes.modelWait)
    }
    const fork = /^\/api\/v1\/conversations\/([^/]+)\/fork$/.exec(url.pathname)
    if (method === 'POST' && fork) {
      const answer = await next()
      return answer && copyAsReferences(daemon, decodeURIComponent(fork[1]), answer)
    }
    const retry = /^\/api\/v1\/conversations\/[^/]+\/messages\/[^/]+\/parts\/([^/]+)\/retry$/.exec(url.pathname)
    if (method === 'POST' && retry) for (const handler of retryHandlers) handler(decodeURIComponent(retry[1]))
    return null
  })
  return routes
}

/** What the daemon's fork does to generation parts (copy-parts.ts, MGCH-C-111): every owning part of the copy becomes a
 *  reference to the same job and media items, naming its source. The shared daemon copies messages as they are. */
async function copyAsReferences(daemon: ChatDaemon, sourceId: string, answer: Response): Promise<Response> {
  if (!answer.ok) return answer
  const fork = (await answer.json()) as { id: string; messages: MessageWire[] }
  const messages = fork.messages.map((message) => ({
    ...message,
    convId: fork.id,
    generationParts: message.generationParts?.map((part) =>
      part.kind === 'owning' ? { ...part, kind: 'reference' as const, source: { conversation: sourceId, message: message.id, partId: part.partId } } : part,
    ),
  }))
  const copied = { ...fork, messages }
  const stored = daemon.conversations.get(fork.id)
  if (stored) stored.messages = messages
  return json(answer.status, copied)
}

/** What the daemon does on a part's Retry (MGCH-C-104): the part names the new job `job-retry`, queued, and drops its
 *  refusal; the shared daemon answers the Retry itself with `{ jobId: 'job-retry' }`. */
export function retryStartsNewJob(daemon: ChatDaemon, routes: CardRoutes): void {
  routes.onRetry((partId) => {
    for (const message of daemon.conversations.get(CHAT_ID)?.messages ?? []) {
      message.generationParts = message.generationParts?.map((part) => (part.partId === partId ? { ...part, jobId: 'job-retry', lastState: 'queued', refusal: null } : part))
    }
    daemon.jobs.set('job-retry', { id: 'job-retry', state: 'queued', stage: 'queued', step: null, total: null, percent: null, jobs_ahead: 0, preview: null, media_ids: [] })
  })
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/** Every address the page reached for, by request or by an element that loads by itself, outside the page's
 *  origin or at the ComfyUI address (MGEN-W-003). */
export function foreignDestinations(daemon: ChatDaemon, comfyAddress: string): string[] {
  const comfy = new URL(comfyAddress)
  const attributes = [...document.querySelectorAll('[src], [srcset], [poster], [href]')].flatMap((node) =>
    ['src', 'srcset', 'poster', 'href'].map((name) => node.getAttribute(name) ?? '').filter((value) => value !== ''),
  )
  const addresses = [...daemon.requests.map((request) => request.href), ...attributes]
  return addresses.filter((address) => {
    if (address.startsWith('data:') || address.startsWith('blob:') || address.startsWith('#') || address.startsWith('mailto:')) return false
    const resolved = new URL(address, PAGE_ORIGIN)
    return resolved.origin !== PAGE_ORIGIN || resolved.host === comfy.host
  })
}

/** The text of an element as a reader sees it: whitespace collapsed and trimmed. */
export function shownText(element: Element | null | undefined): string {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/** The value and maximum a progress indicator exposes: a `<progress>` element's, or `role="progressbar"`'s ARIA. */
export function progressValue(element: Element): { value: number | null; max: number | null } {
  if (element instanceof HTMLProgressElement) return { value: element.value, max: element.max }
  const indicator = element.matches('[role="progressbar"]') ? element : element.querySelector('[role="progressbar"], progress')
  if (indicator instanceof HTMLProgressElement) return { value: indicator.value, max: indicator.max }
  if (!indicator) return { value: null, max: null }
  const number = (name: string) => {
    const raw = indicator.getAttribute(name)
    return raw === null ? null : Number(raw)
  }
  return { value: number('aria-valuenow'), max: number('aria-valuemax') }
}

/** The width over height an element declares for itself: its CSS aspect-ratio, else its width and height attributes. */
export function declaredAspect(element: HTMLElement): number | null {
  const ratio = element.style.aspectRatio.trim()
  if (ratio) {
    const [width, height] = ratio.split('/').map((side) => Number(side.trim()))
    return height === undefined ? width : width / height
  }
  const width = Number(element.getAttribute('width'))
  const height = Number(element.getAttribute('height'))
  return width > 0 && height > 0 ? width / height : null
}

/** Every progress card on the page, in document order. */
export function cards(): HTMLElement[] {
  return screen.queryAllByTestId('mgch.card')
}

/** The progress card at `index` (document order), waiting up to `timeout` ms for it. */
export async function findCard(index = 0, timeout = 3_000): Promise<HTMLElement> {
  const found = await screen.findAllByTestId('mgch.card', undefined, { timeout })
  const card = found[index]
  if (!card) throw new Error(`there are ${found.length} progress cards, not ${index + 1}`)
  return card
}

/** The element with test ID `id` inside `card`, or null. */
export function inCard(card: HTMLElement, id: string): HTMLElement | null {
  return within(card).queryByTestId(id)
}

/** The stage or end text a card shows. */
export function stageOf(card: HTMLElement): string {
  return shownText(inCard(card, 'mgch.card.stage'))
}

/** Waits until the open chat shows `userText`, the user's own message, so a missing card is not a chat that never
 *  loaded. User content, not a label, so it is found by its text. */
export async function chatShows(userText: string): Promise<void> {
  await screen.findAllByText(userText, undefined, { timeout: 10_000 })
}
