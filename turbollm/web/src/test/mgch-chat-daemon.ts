// A fake TurboLLM daemon for the media-generation/chat web UI tests: the parent's fake media daemon
// (mgen-fake-daemon.ts: the one `/api/v1/events` stream, `mgen.*` events, media generation status, availability,
// queue, settings, the dropped connection) with the chat routes of the seam plan (docs/dexter/
// media-generation-chat-web-typescript-plan.md, section 5) answered in memory around it: conversations, the turn
// stream of a send (frames the test pushes as the daemon would), reattach, Stop, /continue, fork, tool approval,
// skills, job status reads, card Retry and Details, on the chat layer of the page's route table (fake-daemon-table.ts),
// which records every request the page makes. Media reads are answered from the one fake media store
// (mggl-gallery-store.ts), which this daemon owns and serves on the gallery layer; `seed` stores an item in it.
// Nothing reaches a real host.
//
// Assumed wire shapes the implementer binds to (plan section 5): a send body gains `output`, generation fields and
// `requestKey`; turn frames `part_added`, `job_progress`, `part_done`, `waiting` and, on attach, `parts`; a message
// gains `generationParts` and `parts`; a forced refusal is a JSON `{ error: { code, category, reason, fields? } }`.
import { act } from '@testing-library/react'
import { fakeDaemonTable, PAGE_ORIGIN, type RouteRequest } from './fake-daemon-table'
import { type FakeDaemon, type FakeDaemonOptions, installFakeDaemon, type RecordedRequest } from './mgen-fake-daemon'
import { type MediaRouteState, mediaRouteState, mediaStoreRoutes } from './mggl-gallery-routes'
import { type GalleryItem, GalleryItemStore } from './mggl-gallery-store'
const encoder = new TextEncoder()

/** The chat model the status reports loaded (null: none, or swapped out). */
export interface LoadedModel {
  key: string
  name: string
  ctx: number
}

export const CHAT_MODEL: LoadedModel = { key: 'qwen3-8b', name: 'Qwen3 8B', ctx: 8192 }

export interface GenerationPartWire {
  partId: string
  origin: 'forced' | 'tool'
  toolCallId?: string
  kind: 'owning' | 'reference'
  jobId: string | null
  lastState: string
  requested: Record<string, unknown>
  mediaItems: { id: string; type: 'image' | 'video'; width?: number; height?: number; durationS?: number | null }[]
  refusal?: { category: string; reason: string } | null
  source?: Record<string, unknown>
}

export interface MessageWire {
  id: string
  convId: string
  seq: number
  role: 'user' | 'assistant'
  content: string
  reasoning: string
  attachments: string[]
  textAttachments: string[]
  toolCalls: unknown[]
  stats: Record<string, unknown>
  createdAt: string
  variantGroup: string | null
  isActive: boolean
  edited: boolean
  generationParts?: GenerationPartWire[]
  parts?: Record<string, unknown>[]
  [key: string]: unknown
}

export interface ConversationWire {
  id: string
  title: string
  systemPrompt: string
  modelKey: string
  sampling: Record<string, unknown>
  expertMode: boolean
  preserveThinking: boolean
  skillIds: string[]
  createdAt: string
  updatedAt: string
  folderId: string | null
  messages: MessageWire[]
  runningReplyId: string | null
  compacting: boolean
  [key: string]: unknown
}

/** One turn frame as the daemon writes it. */
export interface TurnFrameWire {
  seq?: number
  event: string
  data: unknown
}

/** A turn stream the test writes frames into, as the daemon's run would, until it ends or drops. */
export class LiveTurn {
  private controller: ReadableStreamDefaultController<Uint8Array> | null = null
  private readonly early: string[] = []
  private closed = false
  aborted = false

  respond(signal?: AbortSignal | null): Response {
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.controller = controller
        for (const text of this.early) controller.enqueue(encoder.encode(text))
        this.early.length = 0
        if (this.closed) controller.close()
      },
    })
    signal?.addEventListener('abort', () => {
      this.aborted = true
      this.fail(new DOMException('The operation was aborted.', 'AbortError'))
    })
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }

  /** Writes frames and lets the page take them. */
  async push(...frames: TurnFrameWire[]): Promise<void> {
    await act(async () => {
      for (const frame of frames) {
        const text = `event: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n${frame.seq !== undefined ? `id: ${frame.seq}\n` : ''}\n`
        if (this.controller) this.controller.enqueue(encoder.encode(text))
        else this.early.push(text)
      }
      await settle()
    })
  }

  async end(): Promise<void> {
    await act(async () => {
      this.closed = true
      this.controller?.close()
      await settle()
    })
  }

  async drop(): Promise<void> {
    await act(async () => {
      this.fail(new TypeError('network error'))
      await settle()
    })
  }

  private fail(error: unknown): void {
    if (!this.controller || this.closed) return
    this.closed = true
    this.controller.error(error)
  }
}

/** What the daemon answers the next `POST .../messages` (or `/continue`) with: a live turn, or a JSON answer. */
export type SendAnswer = LiveTurn | { status: number; body: unknown }

export interface ChatDaemonOptions extends FakeDaemonOptions {
  /** The chat model loaded (default CHAT_MODEL); null: no model loaded. */
  model?: LoadedModel | null
  skills?: { id: string; name: string; description?: string; instructions?: string; tools?: string[]; builtin?: boolean }[]
}

export interface ChatDaemon {
  readonly media: FakeDaemon
  readonly requests: RecordedRequest[]
  readonly conversations: Map<string, ConversationWire>
  /** Job snapshots the status read `GET /api/v1/media-generation/jobs/:id` answers. */
  readonly jobs: Map<string, Record<string, unknown>>
  /** The one fake media store: `GET /api/v1/media/:id` answers its records (absent: 404 not found). */
  readonly store: GalleryItemStore
  /** The media routes' state besides the store (the credential's rule, a forwarding link, held listings). */
  readonly mediaRoutes: MediaRouteState
  /** Seeds an item in the media store without any notice (it existed before the page opened). */
  seed(item: Partial<GalleryItem> & { id: string }): GalleryItem
  /** Answers of the new Details route by part ID. */
  readonly details: Map<string, Record<string, unknown>>
  /** Adds a chat with `messages`. */
  addConversation(id: string, messages: MessageWire[], extra?: Partial<ConversationWire>): ConversationWire
  /** Queues the answer to the next send (`POST .../messages`). */
  answerNextSend(answer: SendAnswer): void
  /** Queues the answer to the next `POST .../continue`. */
  answerNextContinue(answer: SendAnswer): void
  /** Queues the answer to the next `GET .../stream` (a reattach); unqueued, it is an empty ended stream. */
  answerNextStream(answer: LiveTurn): void
  /** Queues the answer to the next part Retry (`POST .../parts/:partId/retry`); unqueued: `{ jobId: 'job-retry' }`. */
  answerNextRetry(answer: { status: number; body: unknown }): void
  /** Sets a job's snapshot and sends it as `mgen.job` on every open event stream. */
  publishJob(snapshot: Record<string, unknown>): Promise<void>
  /** Sends one named event on every open event stream. */
  emit(event: string, data: unknown): Promise<void>
  /** Changes the status's loaded model (null: swapped out or none). */
  setModel(model: LoadedModel | null): void
  /** Requests matching `method` and a path pattern. */
  requestsTo(method: string, path: RegExp): RecordedRequest[]
  /** The JSON bodies of every `POST .../messages`. */
  sends(): Record<string, unknown>[]
  uninstall(): void
}

/** A stored message as the daemon's conversation read returns it. */
export function messageWire(convId: string, id: string, seq: number, role: 'user' | 'assistant', content: string, extra: Partial<MessageWire> = {}): MessageWire {
  return {
    id,
    convId,
    seq,
    role,
    content,
    reasoning: '',
    attachments: [],
    textAttachments: [],
    toolCalls: [],
    stats: role === 'assistant' ? { totalMs: 10 } : {},
    createdAt: new Date().toISOString(),
    variantGroup: null,
    isActive: true,
    edited: false,
    ...extra,
  }
}

/** The model a reload-pending engine will load again: still in the library while it is unloaded for a render. */
function pendingReloadModel(engine: Record<string, unknown> | undefined): { key: string; name: string } | null {
  const pending = engine?.pendingReload as { modelKey?: unknown; modelName?: unknown } | undefined
  return typeof pending?.modelKey === 'string' && typeof pending.modelName === 'string' ? { key: pending.modelKey, name: pending.modelName } : null
}

/** Installs the chat daemon on the page's route table. Call `uninstall()` after the test. */
export function installChatDaemon(options: ChatDaemonOptions = {}): ChatDaemon {
  const media = installFakeDaemon(options)
  const table = fakeDaemonTable()
  const store = new GalleryItemStore((event, data) => media.emit(event, data))
  const mediaRoutes = mediaRouteState((options.credential ?? 'owner') !== 'remote_without_media')
  const conversations = new Map<string, ConversationWire>()
  const jobs = new Map<string, Record<string, unknown>>()
  const details = new Map<string, Record<string, unknown>>()
  const sendAnswers: SendAnswer[] = []
  const continueAnswers: SendAnswer[] = []
  const streamAnswers: LiveTurn[] = []
  const retryAnswers: { status: number; body: unknown }[] = []
  const skills = (options.skills ?? []).map((s) => ({ description: '', instructions: '', tools: [], ...s }))
  let model: LoadedModel | null = options.model === undefined ? CHAT_MODEL : options.model
  let nextChat = 1

  const answer = (a: SendAnswer | undefined, signal: AbortSignal | null | undefined): Response => {
    if (!a) return json(500, { error: { code: 'unscripted', message: 'the test queued no answer for this request' } })
    return a instanceof LiveTurn ? a.respond(signal) : json(a.status, a.body)
  }

  const chatRoute = async (request: RouteRequest, next: () => Promise<Response | null>): Promise<Response | null> => {
    const { method, path } = request
    const signal = request.init?.signal
    if (path === '/api/v1/status' && method === 'GET') {
      const inner = await next()
      if (!inner?.ok) return inner
      const status = (await inner.json()) as Record<string, unknown>
      const engine = status.engine as Record<string, unknown>
      // The model unloaded for a render reads reload pending, as the daemon's status read shows it (MGEN-C-036.9).
      const state = engine.state === 'reload_pending' ? 'reload_pending' : model ? 'running' : 'stopped'
      return json(200, { ...status, engine: { ...engine, state }, model })
    }
    if (path === '/api/v1/models' && method === 'GET') {
      const listed = model ?? pendingReloadModel(options.engine)
      return json(200, { models: listed ? [{ key: listed.key, name: listed.name, compatibleWithActiveEngine: true }] : [], scanning: false, lastScanAt: '' })
    }
    if (path === '/api/v1/folders' && method === 'GET') return json(200, { folders: [] })
    if (path === '/api/v1/skills' && method === 'GET') return json(200, skills)
    if (path === '/api/v1/conversations' && method === 'GET') {
      const rows = [...conversations.values()].map(({ messages: _m, runningReplyId, compacting: _c, ...row }) => ({ ...row, running: runningReplyId !== null }))
      return json(200, { conversations: rows, nextCursor: null })
    }
    if (path === '/api/v1/conversations' && method === 'POST') {
      const created = conversationWire(`new-${nextChat++}`, [])
      conversations.set(created.id, created)
      return json(201, created)
    }
    if (path === '/api/v1/chat/stop' && method === 'POST') return json(200, { ok: true, stopped: true })
    let m = /^\/api\/v1\/conversations\/([^/]+)\/messages$/.exec(path)
    if (m && method === 'POST') return answer(sendAnswers.shift(), signal)
    m = /^\/api\/v1\/conversations\/([^/]+)\/continue$/.exec(path)
    if (m && method === 'POST') return answer(continueAnswers.shift(), signal)
    m = /^\/api\/v1\/conversations\/([^/]+)\/stream$/.exec(path)
    if (m && method === 'GET') {
      const next = streamAnswers.shift()
      if (next) return next.respond(signal)
      return new Response('', { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
    m = /^\/api\/v1\/conversations\/([^/]+)\/messages\/([^/]+)\/parts\/([^/]+)\/retry$/.exec(path)
    if (m && method === 'POST') return answer(retryAnswers.shift() ?? { status: 200, body: { jobId: 'job-retry' } }, signal)
    m = /^\/api\/v1\/conversations\/([^/]+)\/messages\/([^/]+)\/parts\/([^/]+)\/details$/.exec(path)
    if (m && method === 'GET') {
      const found = details.get(decodeURIComponent(m[3]))
      return found ? json(200, found) : json(404, { error: { code: 'not_found', message: 'not found' } })
    }
    m = /^\/api\/v1\/conversations\/([^/]+)\/fork$/.exec(path)
    if (m && method === 'POST') {
      const source = conversations.get(decodeURIComponent(m[1]))
      if (!source) return json(404, { error: { code: 'not_found', message: 'Conversation not found.' } })
      const fork = conversationWire(`fork-${nextChat++}`, structuredClone(source.messages))
      conversations.set(fork.id, fork)
      return json(201, fork)
    }
    if (/\/tool-calls\/[^/]+\/approve$/.test(path) && method === 'POST') return json(200, { ok: true })
    m = /^\/api\/v1\/conversations\/([^/]+)$/.exec(path)
    if (m && method === 'GET') {
      const found = conversations.get(decodeURIComponent(m[1]))
      return found ? json(200, found) : json(404, { error: { code: 'not_found', message: 'Conversation not found.' } })
    }
    m = /^\/api\/v1\/media-generation\/jobs\/([^/]+)$/.exec(path)
    if (m && method === 'GET' && jobs.has(decodeURIComponent(m[1]))) return json(200, jobs.get(decodeURIComponent(m[1])))
    return null
  }

  table.route('chat', (request, next) => (request.url.origin === PAGE_ORIGIN ? chatRoute(request, next) : null))
  const serveMedia = mediaStoreRoutes(store, mediaRoutes)
  table.route('gallery', (request, next) => (request.url.origin === PAGE_ORIGIN ? serveMedia(request, next) : null))

  const conversationWire = (id: string, messages: MessageWire[], extra: Partial<ConversationWire> = {}): ConversationWire => {
    const now = new Date().toISOString()
    return {
      id,
      title: `Chat ${id}`,
      systemPrompt: '',
      modelKey: model?.key ?? CHAT_MODEL.key,
      sampling: {},
      expertMode: false,
      preserveThinking: true,
      skillIds: [],
      createdAt: now,
      updatedAt: now,
      folderId: null,
      messages,
      runningReplyId: null,
      compacting: false,
      ...extra,
    }
  }

  return {
    media,
    requests: media.requests,
    conversations,
    jobs,
    store,
    mediaRoutes,
    seed: (item) => store.seed(item),
    details,
    addConversation(id, messages, extra = {}) {
      const created = conversationWire(id, messages, extra)
      conversations.set(id, created)
      return created
    },
    answerNextSend: (a) => void sendAnswers.push(a),
    answerNextContinue: (a) => void continueAnswers.push(a),
    answerNextStream: (a) => void streamAnswers.push(a),
    answerNextRetry: (a) => void retryAnswers.push(a),
    async publishJob(snapshot) {
      jobs.set(String(snapshot.id), snapshot)
      await act(async () => {
        media.emit('mgen.job', snapshot)
        await settle()
      })
    },
    async emit(event, data) {
      await act(async () => {
        media.emit(event, data)
        await settle()
      })
    },
    setModel(next) {
      model = next
    },
    requestsTo: (method, path) => media.requests.filter((r) => r.method === method && path.test(r.path)),
    sends: () => media.requests.filter((r) => r.method === 'POST' && /\/api\/v1\/conversations\/[^/]+\/messages$/.test(r.path)).map((r) => (r.body ?? {}) as Record<string, unknown>),
    uninstall: () => media.uninstall(),
  }
}

/** A job snapshot as the parent's status read and `mgen.job` carry it (mgen-fake-daemon.ts). */
export function jobSnapshot(id: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, state: 'queued', stage: 'queued', step: null, total: null, percent: null, jobs_ahead: 0, preview: null, media_ids: [], ...fields }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 20))
}
