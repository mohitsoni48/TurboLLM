// A fake TurboLLM daemon for the media-generation/gallery web tests: the chat daemon (mgch-chat-daemon.ts, itself the
// parent's fake media daemon with its one event stream) with the gallery's routes of the seam plan
// (docs/dexter/media-generation-gallery-web-typescript-plan.md, section 5) answered in memory from one store of media
// items, chats and the messages that reference them. It sends the parent's `media.added` and `media.deleted` notices
// and the `invalidate ["conversations"]` key a chat change sends, records every request the page makes (fetch and
// XMLHttpRequest alike), and answers nothing from a real host.
//
// Assumed wire shapes the implementer binds to (plan section 5 names the routes, not every field):
// - gallery listing `GET /api/v1/media-generation/gallery/items?type=&chat=&cursor=&limit=` answers
//   `{ items: GalleryRecord[], next_cursor: string | null }`. A GalleryRecord is the parent's media view
//   (media-views.ts: id, origin, job_id, mode, resolved, prompt, workflow, media_type, bytes, width, height, duration_s,
//   created_at in ms) plus `sha256`, `chat: { id, title, message_id, branch_path } | null`,
//   `referencing_chats: { count, title? }` and `origin_label: { kind: 'api' } | { kind: 'forwarded', device } | null`.
//   `resolved` carries `seed`, `steps` and `negative_prompt`.
// - one item `GET /api/v1/media-generation/gallery/items/:id`: the GalleryRecord, or the parent's deleted view
//   (`deleted: true`, `reason`) with status 200.
// - item chats re-resolved `POST /api/v1/media-generation/gallery/chats { ids }` answers
//   `{ items: [{ id, chat, referencing_chats }] }`.
// - chat filter options `GET /api/v1/media-generation/gallery/chat-options` answers `{ chats: [{ id, title }] }`: chats
//   with at least one listed item, most recently updated first (SF-15).
// - thumbnail `GET /api/v1/media/:id/thumbnail`: image bytes; 404 `not_found` when unavailable or deleted; 503
//   `host_unreachable { machine }` on a forwarding device whose link is cut.
// - address `POST /api/v1/media/:id/address { purpose: 'download' | 'view', tz }` answers
//   `{ url: '/api/v1/media-transfer/<token>', expires_at }`, or 410 `deleted` (reason `mgen.media.deleted`), 503
//   `host_unreachable`, 403 `permission_denied`.
// - export plan `GET /api/v1/conversations/:id/export-plan` answers `{ files, bytes, entries, archive_bytes, decision,
//   machine?, max_bytes?, max_entries? }`; export address `POST /api/v1/conversations/:id/export-address
//   { include_media, tz }` answers `{ url }` or 409 `too_large { max_bytes, max_entries }`, 503 `host_unreachable
//   { machine }`, 403 `permission_denied`.
// - import `POST /api/v1/conversations/import` (`?media=skip` for without media) answers `201 { id, skipped }`,
//   `413 too_large { max_bytes, max_entries }`, `400 invalid`, or `409 forward_unreachable | forward_not_configured |
//   forward_forbidden { machine? }`.
// Refusals are `{ error: { code, category, message, reason, ... } }`, as the parent's are.
import { act } from '@testing-library/react'
import { vi } from 'vitest'
import { type ChatDaemon, type ChatDaemonOptions, installChatDaemon, type MessageWire } from './mgch-chat-daemon'
import { galleryText } from './mggl-spec'

const PAGE_ORIGIN = 'http://localhost:3000'
const GALLERY = '/api/v1/media-generation/gallery'
const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13])

export type MediaKind = 'image' | 'video'

export interface MessageRef {
  chatId: string
  messageId: string
  /** The variant activations that show the message (empty when it is on the shown branch). */
  branchPath?: string[]
}

export interface GalleryItem {
  id: string
  type: MediaKind
  mode: string
  prompt: string
  createdAt: number
  bytes: number
  width: number
  height: number
  durationS: number | null
  origin: Record<string, unknown>
  /** Every message that references the item; a chat item is listed while any does (the parent's rule). */
  refs: MessageRef[]
  resolved: Record<string, unknown>
  workflow: { name: string; version: string } | null
  thumbnail: 'ok' | 'unavailable'
  deleted: boolean
}

export interface GalleryChat {
  id: string
  title: string
  updatedAt: number
}

export interface ExportPlan {
  files: number
  bytes: number
  entries: number
  archive_bytes: number
  decision: 'allowed' | 'no_media' | 'too_large' | 'host_unreachable' | 'permission_denied'
  machine?: string
  max_bytes?: number
  max_entries?: number
}

export interface Answer {
  status: number
  body: unknown
}

/** One request the page made, with the body as sent (a File stays a File). */
export interface GalleryRequest {
  method: string
  path: string
  query: URLSearchParams
  body: unknown
  transport: 'fetch' | 'xhr'
}

export interface GalleryDaemonOptions extends ChatDaemonOptions {
  /** A forwarding device whose media host is `machine`. */
  forwarding?: { machine: string }
  /** Extra top-level status fields (`textClassification`, for example). */
  statusExtra?: Record<string, unknown>
  /** Extra library entries for `GET /api/v1/models`. */
  extraModels?: Record<string, unknown>[]
}

export interface GalleryDaemon extends ChatDaemon {
  readonly items: Map<string, GalleryItem>
  readonly chats: Map<string, GalleryChat>
  readonly galleryRequests: GalleryRequest[]
  readonly exportPlans: Map<string, ExportPlan>
  /** Adds a chat (with its messages in the chat daemon) without any notice. */
  addChat(id: string, title: string, updatedAt: number, messages?: MessageWire[]): GalleryChat
  /** Seeds an item without any notice (it existed before the page opened). */
  seed(item: Partial<GalleryItem> & { id: string }): GalleryItem
  /** Stores an item and sends `media.added` on every open stream, as a finished job or an import does. */
  add(item: Partial<GalleryItem> & { id: string }): Promise<GalleryItem>
  /** Deletes an item from another client: `media.deleted` once, then the summary reads lower. */
  deleteElsewhere(id: string): Promise<void>
  /** Deletes a chat from another client: its messages' references go, items no other chat references are deleted. */
  deleteChatElsewhere(chatId: string): Promise<void>
  /** Deletes one message from another client. */
  deleteMessageElsewhere(chatId: string, messageId: string): Promise<void>
  /** Sends one named event on every open stream and lets the page take it. */
  send(event: string, data: unknown): Promise<void>
  /** Holds every gallery listing answer after the `count`th until `releaseListAnswers`. */
  holdListAnswersAfter(count: number): void
  releaseListAnswers(): Promise<void>
  /** Queues the answer to the next import (default: a new empty chat, `201 { id, skipped: 0 }`). */
  answerNextImport(answer: Answer | ((request: GalleryRequest) => Answer)): void
  /** Cuts or restores the forwarding device's link to its media host. */
  cutLink(): Promise<void>
  restoreLink(): Promise<void>
  /** Answers the storage summary with `body` from now on (null: computed from the live items again), as the parent's
   *  summary under another credential's visibility rule would. */
  setSummary(body: Record<string, unknown> | null): void
  /** Requests whose method matches and whose path matches `path`. */
  galleryRequestsTo(method: string, path: RegExp): GalleryRequest[]
  /** The body of an XHR-sent File, read the way jsdom 25 supports (it has no `File.text()`). */
  textOf(file: Blob): Promise<string>
}

/** A media item with defaults: an image made in a chat, created at `createdAt`. */
export function galleryItem(fields: Partial<GalleryItem> & { id: string }): GalleryItem {
  const type = fields.type ?? 'image'
  return {
    type,
    mode: type === 'image' ? 'text_to_image' : 'text_to_video',
    prompt: `prompt of ${fields.id}`,
    createdAt: Date.UTC(2026, 11, 1, 10, 0, 0),
    bytes: 1_000_000,
    width: 1024,
    height: 768,
    durationS: type === 'video' ? 4 : null,
    origin: fields.refs?.[0] ? { kind: 'chat', conversation: fields.refs[0].chatId, message: fields.refs[0].messageId } : { kind: 'api', credential: 'remote' },
    refs: [],
    resolved: { seed: 42, steps: 20, negative_prompt: 'blurry', width: fields.width ?? 1024, height: fields.height ?? 768 },
    workflow: { name: 'sdxl-basic', version: '1' },
    thumbnail: 'ok',
    deleted: false,
    ...fields,
  }
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function refusal(status: number, code: string, extra: Record<string, unknown> = {}): Response {
  return json(status, { error: { code, category: code, message: code, reason: code, ...extra } })
}

function hostUnreachable(machine: string): Response {
  const reason = galleryText('mgen.media.host_unreachable', { machine })
  return json(503, { error: { category: 'host_unreachable', code: 'mgen.media.host_unreachable', message: reason, reason, machine }, host_unreachable: { machine, reason } })
}

/** Installs the gallery daemon as the page's `fetch` and `XMLHttpRequest`. Call `uninstall()` after the test. */
export function installGalleryDaemon(options: GalleryDaemonOptions = {}): GalleryDaemon {
  const forwarding = options.forwarding
  const chat = installChatDaemon({
    ...options,
    scene: forwarding ? { backend: 'forward', link: { machine: forwarding.machine, state: 'reachable' }, ...options.scene } : options.scene,
  })
  const chatFetch = globalThis.fetch
  const mediaAllowed = (options.credential ?? 'owner') !== 'remote_without_media'
  const items = new Map<string, GalleryItem>()
  const chats = new Map<string, GalleryChat>()
  const exportPlans = new Map<string, ExportPlan>()
  const galleryRequests: GalleryRequest[] = []
  const importAnswers: (Answer | ((request: GalleryRequest) => Answer))[] = []
  const held: { after: number | null; served: number; waiting: (() => void)[] } = { after: null, served: 0, waiting: [] }
  let linkUp = true
  let summaryBody: Record<string, unknown> | null = null
  let nextToken = 1
  let nextImport = 1

  const isLive = (item: GalleryItem) => !item.deleted && (item.origin.kind !== 'chat' || item.refs.length > 0)
  const newestFirst = (a: GalleryItem, b: GalleryItem) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
  const liveItems = () => [...items.values()].filter(isLive).sort(newestFirst)

  const refChats = (item: GalleryItem) => [...new Set(item.refs.map((ref) => ref.chatId))].filter((id) => chats.has(id))
  const itemChat = (item: GalleryItem): Record<string, unknown> | null => {
    const originChat = item.origin.kind === 'chat' ? String(item.origin.conversation) : null
    const originRef = item.refs.find((ref) => ref.chatId === originChat && ref.messageId === item.origin.message && chats.has(ref.chatId))
    const chosen =
      originRef ??
      [...item.refs].filter((ref) => chats.has(ref.chatId)).sort((a, b) => (chats.get(b.chatId)?.updatedAt ?? 0) - (chats.get(a.chatId)?.updatedAt ?? 0))[0]
    if (!chosen) return null
    return { id: chosen.chatId, title: chats.get(chosen.chatId)?.title ?? '', message_id: chosen.messageId, branch_path: chosen.branchPath ?? [] }
  }
  const referencingChats = (item: GalleryItem) => {
    const ids = refChats(item)
    return ids.length === 1 ? { count: 1, title: chats.get(ids[0])?.title } : { count: ids.length }
  }
  const originLabel = (item: GalleryItem) => {
    if (item.origin.kind === 'api') return { kind: 'api' }
    if (item.origin.kind === 'forwarded') return { kind: 'forwarded', device: String(item.origin.link_name ?? '').replace(/^link:/, '') }
    return null
  }
  const mediaView = (item: GalleryItem): Record<string, unknown> => ({
    id: item.id,
    origin: item.origin,
    job_id: `job-${item.id}`,
    mode: item.mode,
    resolved: item.resolved,
    prompt: item.prompt,
    workflow: item.workflow,
    media_type: item.type === 'image' ? 'image/png' : 'video/mp4',
    bytes: item.bytes,
    width: item.width,
    height: item.height,
    duration_s: item.durationS,
    created_at: item.createdAt,
  })
  const deletedView = (item: GalleryItem) => ({ ...mediaView(item), deleted: true, reason: galleryText('mgen.media.deleted') })
  const galleryRecord = (item: GalleryItem) => ({
    ...mediaView(item),
    sha256: `sha-${item.id}`,
    chat: itemChat(item),
    referencing_chats: referencingChats(item),
    origin_label: originLabel(item),
  })
  const summary = () => {
    const live = liveItems()
    const of = (list: GalleryItem[]) => ({ count: list.length, bytes: list.reduce((sum, item) => sum + item.bytes, 0) })
    return { total: of(live), image: of(live.filter((i) => i.type === 'image')), video: of(live.filter((i) => i.type === 'video')) }
  }

  const listing = (query: URLSearchParams) => {
    const type = query.get('type')
    const chatId = query.get('chat')
    const limit = Number(query.get('limit') ?? 60)
    const cursor = query.get('cursor')
    let list = liveItems()
    if (type === 'image' || type === 'video') list = list.filter((item) => item.type === type)
    if (chatId) list = list.filter((item) => item.refs.some((ref) => ref.chatId === chatId))
    if (cursor) {
      const [createdAt, id] = cursor.split('|')
      const after = { createdAt: Number(createdAt), id }
      list = list.filter((item) => item.createdAt < after.createdAt || (item.createdAt === after.createdAt && item.id < after.id))
    }
    const page = list.slice(0, limit)
    const last = page[page.length - 1]
    return { items: page.map(galleryRecord), next_cursor: list.length > limit && last ? `${last.createdAt}|${last.id}` : null }
  }

  const deleteNow = (item: GalleryItem): boolean => {
    if (item.deleted) return false
    item.deleted = true
    chat.media.emit('media.deleted', { id: item.id, origin: item.origin })
    return true
  }

  const dropRefs = (keep: (ref: MessageRef) => boolean) => {
    for (const item of items.values()) {
      if (item.deleted || item.origin.kind !== 'chat') continue
      const before = item.refs.length
      item.refs = item.refs.filter(keep)
      if (before > 0 && item.refs.length === 0) deleteNow(item)
    }
  }

  const route = async (request: GalleryRequest): Promise<Response | null> => {
    const { method, path, query } = request
    const isGalleryPath = path.startsWith(GALLERY) || /^\/api\/v1\/media(\/|$)/.test(path) || path.startsWith('/api/v1/media-transfer/')
    if (isGalleryPath && !mediaAllowed && !path.startsWith('/api/v1/media-transfer/')) {
      return refusal(403, 'permission_denied', { capability: 'media:generate', reason: galleryText('mgen.error.permission_denied', { capability: 'media:generate' }) })
    }
    if (method === 'GET' && path === `${GALLERY}/items`) {
      const answerNumber = ++held.served
      if (held.after !== null && answerNumber > held.after) await new Promise<void>((resolve) => held.waiting.push(resolve))
      return json(200, listing(query))
    }
    let m = new RegExp(`^${GALLERY}/items/([^/]+)$`).exec(path)
    if (m && method === 'GET') {
      const item = items.get(decodeURIComponent(m[1]))
      if (!item) return refusal(404, 'not_found')
      return json(200, isLive(item) ? galleryRecord(item) : deletedView(item))
    }
    if (method === 'POST' && path === `${GALLERY}/chats`) {
      const ids = ((request.body as { ids?: string[] } | null)?.ids ?? []).filter((id) => items.has(id))
      return json(200, { items: ids.map((id) => ({ id, chat: itemChat(items.get(id) as GalleryItem), referencing_chats: referencingChats(items.get(id) as GalleryItem) })) })
    }
    if (method === 'GET' && path === `${GALLERY}/chat-options`) {
      const listed = new Set(liveItems().flatMap((item) => item.refs.map((ref) => ref.chatId)))
      const options = [...chats.values()].filter((c) => listed.has(c.id)).sort((a, b) => b.updatedAt - a.updatedAt)
      return json(200, { chats: options.map((c) => ({ id: c.id, title: c.title })) })
    }
    if (method === 'GET' && path === '/api/v1/media/summary') {
      if (forwarding && !linkUp) return hostUnreachable(forwarding.machine)
      return json(200, summaryBody ?? summary())
    }
    m = /^\/api\/v1\/media\/([^/]+)\/thumbnail$/.exec(path)
    if (m && method === 'GET') {
      const item = items.get(decodeURIComponent(m[1]))
      if (forwarding && !linkUp) return hostUnreachable(forwarding.machine)
      if (!item || !isLive(item) || item.thumbnail === 'unavailable') return refusal(404, 'not_found')
      return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/jpeg' } })
    }
    m = /^\/api\/v1\/media\/([^/]+)\/address$/.exec(path)
    if (m && method === 'POST') {
      const item = items.get(decodeURIComponent(m[1]))
      if (!item) return refusal(404, 'not_found')
      if (!isLive(item)) return json(410, { error: { code: 'deleted', category: 'deleted', message: galleryText('mgen.media.deleted'), reason: galleryText('mgen.media.deleted') } })
      if (forwarding && !linkUp) return hostUnreachable(forwarding.machine)
      return json(200, { url: `/api/v1/media-transfer/tok-${nextToken++}`, expires_at: Date.now() + 60_000 })
    }
    m = /^\/api\/v1\/media\/([^/]+)\/file$/.exec(path)
    if (m && method === 'GET') {
      const item = items.get(decodeURIComponent(m[1]))
      return item && isLive(item) ? new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } }) : refusal(404, 'not_found')
    }
    m = /^\/api\/v1\/media\/([^/]+)$/.exec(path)
    if (m && (method === 'GET' || method === 'DELETE')) {
      const item = items.get(decodeURIComponent(m[1]))
      if (!item) return refusal(404, 'not_found')
      if (method === 'DELETE') {
        deleteNow(item)
        return json(200, deletedView(item))
      }
      return json(200, isLive(item) ? mediaView(item) : deletedView(item))
    }
    if (path.startsWith('/api/v1/media-transfer/')) return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'application/octet-stream' } })
    m = /^\/api\/v1\/conversations\/([^/]+)\/export-plan$/.exec(path)
    if (m && method === 'GET') return json(200, exportPlans.get(decodeURIComponent(m[1])) ?? { files: 0, bytes: 0, entries: 1, archive_bytes: 0, decision: 'no_media' })
    m = /^\/api\/v1\/conversations\/([^/]+)\/export-address$/.exec(path)
    if (m && method === 'POST') return exportAddress(decodeURIComponent(m[1]), request.body as { include_media?: boolean } | null)
    if (method === 'POST' && path === '/api/v1/conversations/import') return importAnswer(request)
    if (method === 'DELETE') {
      m = /^\/api\/v1\/conversations\/([^/]+)$/.exec(path)
      if (m) {
        removeChat(decodeURIComponent(m[1]))
        return json(200, { ok: true })
      }
    }
    return branchRoute(method, path)
  }

  /** The shown branch and the existing branch switch (chat-routes.ts activate, variants): a conversation read holds
   *  its active messages only, as `getMessages` does. */
  const branchRoute = (method: string, path: string): Response | null => {
    let m = /^\/api\/v1\/conversations\/([^/]+)$/.exec(path)
    if (m && method === 'GET') {
      const conversation = chat.conversations.get(decodeURIComponent(m[1]))
      if (!conversation) return null
      return json(200, { ...conversation, messages: conversation.messages.filter((message) => message.isActive !== false) })
    }
    m = /^\/api\/v1\/conversations\/([^/]+)\/messages\/([^/]+)\/(variants|activate)$/.exec(path)
    if (!m) return null
    const conversation = chat.conversations.get(decodeURIComponent(m[1]))
    const target = conversation?.messages.find((message) => message.id === decodeURIComponent(m[2]))
    if (!conversation || !target) return refusal(404, 'not_found')
    const group = conversation.messages.filter((message) => target.variantGroup !== null && message.variantGroup === target.variantGroup)
    if (m[3] === 'variants' && method === 'GET') return json(200, { variants: group.length > 0 ? group : [target] })
    if (m[3] === 'activate' && method === 'POST') {
      for (const message of group) message.isActive = message.id === target.id
      chat.media.emit('invalidate', [`conversation:${conversation.id}`])
      return json(200, { messages: conversation.messages.filter((message) => message.isActive !== false) })
    }
    return null
  }

  const exportAddress = (chatId: string, body: { include_media?: boolean } | null): Response => {
    const plan = exportPlans.get(chatId)
    if (body?.include_media) {
      if (!mediaAllowed || plan?.decision === 'permission_denied') {
        return refusal(403, 'permission_denied', { capability: 'media:generate', reason: galleryText('mgen.error.permission_denied', { capability: 'media:generate' }) })
      }
      if (plan?.decision === 'too_large') return refusal(409, 'too_large', { max_bytes: plan.max_bytes, max_entries: plan.max_entries })
      if (plan?.decision === 'host_unreachable') return hostUnreachable(plan.machine ?? 'unknown')
      if (plan?.decision === 'no_media') return refusal(409, 'no_media')
    }
    return json(200, { url: `/api/v1/media-transfer/export-${nextToken++}` })
  }

  const importAnswer = (request: GalleryRequest): Response => {
    const scripted = importAnswers.shift()
    if (scripted) {
      const answer = typeof scripted === 'function' ? scripted(request) : scripted
      return json(answer.status, answer.body)
    }
    const id = `imported-${nextImport++}`
    chat.addConversation(id, [], { title: `Imported ${id}` })
    return json(201, { id, skipped: 0 })
  }

  const removeChat = (chatId: string) => {
    chats.delete(chatId)
    chat.conversations.delete(chatId)
    dropRefs((ref) => ref.chatId !== chatId)
    chat.media.emit('invalidate', ['conversations', `conversation:${chatId}`])
  }

  const record = async (method: string, href: URL, body: unknown, transport: 'fetch' | 'xhr'): Promise<GalleryRequest> => {
    let parsed: unknown = body ?? null
    if (typeof body === 'string' && body.length > 0) {
      try {
        parsed = JSON.parse(body)
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
      }
    }
    const request = { method, path: href.pathname, query: href.searchParams, body: parsed, transport }
    galleryRequests.push(request)
    return request
  }

  const galleryFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, PAGE_ORIGIN)
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    if (href.origin !== PAGE_ORIGIN) throw new TypeError(`the fake daemon answers only the page's own origin, not ${href.origin}`)
    if (href.pathname === '/api/v1/status' && options.statusExtra) {
      const inner = await chatFetch(input, init)
      if (!inner.ok) return inner
      return json(200, { ...((await inner.json()) as Record<string, unknown>), ...options.statusExtra })
    }
    if (href.pathname === '/api/v1/models' && options.extraModels && method === 'GET') {
      const inner = (await (await chatFetch(input, init)).json()) as { models: unknown[] }
      return json(200, { ...inner, models: [...inner.models, ...options.extraModels] })
    }
    const request = await record(method, href, init?.body ?? null, 'fetch')
    const handled = await route(request)
    if (handled) {
      chat.media.requests.push({ method, href: href.href, path: href.pathname, body: request.body })
      return handled
    }
    galleryRequests.pop()
    return chatFetch(input, init)
  })
  vi.stubGlobal('fetch', galleryFetch)
  vi.stubGlobal('XMLHttpRequest', fakeXhrClass(async (method, url, body) => {
    const href = new URL(url, PAGE_ORIGIN)
    const request = await record(method, href, body, 'xhr')
    chat.media.requests.push({ method, href: href.href, path: href.pathname, body: request.body })
    return (await route(request)) ?? refusal(404, 'not_found')
  }))

  const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
  const send = async (event: string, data: unknown) => {
    await act(async () => {
      chat.media.emit(event, data)
      await settle()
    })
  }

  return Object.assign(chat, {
    items,
    chats,
    galleryRequests,
    exportPlans,
    addChat(id: string, title: string, updatedAt: number, messages: MessageWire[] = []) {
      const created = { id, title, updatedAt }
      chats.set(id, created)
      chat.addConversation(id, messages, { title, updatedAt: new Date(updatedAt).toISOString() })
      return created
    },
    seed(fields: Partial<GalleryItem> & { id: string }) {
      const item = galleryItem(fields)
      items.set(item.id, item)
      return item
    },
    async add(fields: Partial<GalleryItem> & { id: string }) {
      const item = galleryItem(fields)
      items.set(item.id, item)
      await send('media.added', { id: item.id, origin: item.origin })
      return item
    },
    async deleteElsewhere(id: string) {
      const item = items.get(id)
      if (!item) throw new Error(`no item ${id}`)
      await act(async () => {
        deleteNow(item)
        await settle()
      })
    },
    async deleteChatElsewhere(chatId: string) {
      await act(async () => {
        removeChat(chatId)
        await settle()
      })
    },
    async deleteMessageElsewhere(chatId: string, messageId: string) {
      await act(async () => {
        const conversation = chat.conversations.get(chatId)
        if (conversation) conversation.messages = conversation.messages.filter((message) => message.id !== messageId)
        dropRefs((ref) => !(ref.chatId === chatId && ref.messageId === messageId))
        chat.media.emit('invalidate', [`conversation:${chatId}`])
        await settle()
      })
    },
    send,
    holdListAnswersAfter(count: number) {
      held.after = count
    },
    async releaseListAnswers() {
      await act(async () => {
        held.after = null
        for (const resolve of held.waiting.splice(0)) resolve()
        await settle()
      })
    },
    answerNextImport(answer: Answer | ((request: GalleryRequest) => Answer)) {
      importAnswers.push(answer)
    },
    async cutLink() {
      if (!forwarding) throw new Error('cutLink needs a forwarding device')
      linkUp = false
      await act(async () => {
        chat.media.apply({ availability: 'forward_unreachable', link: { machine: forwarding.machine, state: 'unreachable' } })
        await settle()
      })
    },
    async restoreLink() {
      if (!forwarding) throw new Error('restoreLink needs a forwarding device')
      linkUp = true
      await act(async () => {
        chat.media.apply({ availability: 'ready', link: { machine: forwarding.machine, state: 'reachable' } })
        await settle()
      })
    },
    setSummary(body: Record<string, unknown> | null) {
      summaryBody = body
    },
    galleryRequestsTo: (method: string, path: RegExp) => galleryRequests.filter((r) => r.method === method && path.test(r.path)),
    textOf: readBlobText,
  })
}

/** jsdom 25 gives `File` no `text()`, so an uploaded body is read the way jsdom supports. */
function readBlobText(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('could not read the upload'))
    reader.readAsText(file)
  })
}

type XhrHandler = (method: string, url: string, body: unknown) => Promise<Response>

/** Upload progress steps the fake reports for a sent body, in fractions of its size. */
export const UPLOAD_STEPS = [0, 0.2, 0.4, 0.6, 0.8, 1]

/** An XMLHttpRequest that answers from the fake daemon: upload progress in UPLOAD_STEPS, then the answer. It sends
 *  nothing anywhere. */
function fakeXhrClass(handle: XhrHandler): typeof XMLHttpRequest {
  class FakeUpload extends EventTarget {
    onprogress: ((event: ProgressEvent) => void) | null = null
    onload: ((event: ProgressEvent) => void) | null = null
    onloadend: ((event: ProgressEvent) => void) | null = null
  }
  class FakeXhr extends EventTarget {
    static readonly UNSENT = 0
    static readonly OPENED = 1
    static readonly HEADERS_RECEIVED = 2
    static readonly LOADING = 3
    static readonly DONE = 4
    readyState = 0
    status = 0
    statusText = ''
    responseText = ''
    response: unknown = ''
    responseType: XMLHttpRequestResponseType = ''
    responseURL = ''
    timeout = 0
    withCredentials = false
    readonly upload = new FakeUpload()
    onload: ((event: ProgressEvent) => void) | null = null
    onerror: ((event: ProgressEvent) => void) | null = null
    onabort: ((event: ProgressEvent) => void) | null = null
    onloadend: ((event: ProgressEvent) => void) | null = null
    ontimeout: ((event: ProgressEvent) => void) | null = null
    onreadystatechange: ((event: Event) => void) | null = null
    private method = 'GET'
    private url = ''
    private aborted = false
    private headers = new Headers()

    open(method: string, url: string | URL) {
      this.method = method.toUpperCase()
      this.url = String(url)
      this.readyState = 1
      this.fire(this, 'readystatechange', new Event('readystatechange'))
    }
    setRequestHeader(_name: string, _value: string) {}
    overrideMimeType(_type: string) {}
    getResponseHeader(name: string) {
      return this.headers.get(name)
    }
    getAllResponseHeaders() {
      return [...this.headers.entries()].map(([k, v]) => `${k}: ${v}`).join('\r\n')
    }
    abort() {
      this.aborted = true
      this.fire(this, 'abort', new ProgressEvent('abort'))
    }
    send(body?: Document | XMLHttpRequestBodyInit | null) {
      const total = body instanceof Blob ? body.size : typeof body === 'string' ? body.length : 0
      void (async () => {
        for (const step of UPLOAD_STEPS) {
          await new Promise((resolve) => setTimeout(resolve, 25))
          if (this.aborted) return
          const event = new ProgressEvent('progress', { lengthComputable: true, loaded: Math.round(total * step), total })
          this.fire(this.upload, 'progress', event)
        }
        this.fire(this.upload, 'load', new ProgressEvent('load', { lengthComputable: true, loaded: total, total }))
        const answer = await handle(this.method, this.url, body ?? null)
        if (this.aborted) return
        const text = await answer.text()
        this.headers = answer.headers
        this.status = answer.status
        this.responseText = text
        this.response = this.responseType === 'json' ? safeParse(text) : text
        this.readyState = 4
        this.fire(this, 'readystatechange', new Event('readystatechange'))
        this.fire(this, 'load', new ProgressEvent('load'))
        this.fire(this, 'loadend', new ProgressEvent('loadend'))
      })()
    }
    private fire(target: EventTarget, type: string, event: Event) {
      const handler = (target as unknown as Record<string, unknown>)[`on${type}`]
      if (typeof handler === 'function') act(() => (handler as (e: Event) => void).call(target, event))
      act(() => {
        target.dispatchEvent(event)
      })
    }
  }
  return FakeXhr as unknown as typeof XMLHttpRequest
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}
