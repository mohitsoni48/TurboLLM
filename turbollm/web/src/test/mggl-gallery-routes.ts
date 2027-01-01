// The media and gallery routes of the web fake daemon (test-support TSUP-C-041, TSUP-C-043.2), answered from the one
// fake media store (mggl-gallery-store.ts) on the route table's gallery layer: the media read by ID and its file,
// thumbnail, address and delete, the storage summary, the gallery listing, item and chat reads, and, for the gallery
// daemon, the shown branch, the branch switch and a chat delete. The chat daemon serves the media routes from its store,
// so a chat-only test and a gallery test read the same records.
import type { ChatOptionsAnswer, GalleryRefusal, ItemChatsAnswer, TransferAddress } from '@contract/media-gallery'
import type { FakeDaemonTable, ReleaseHold, RouteHandler, RouteRequest } from './fake-daemon-table'
import type { ConversationWire } from './mgch-chat-daemon'
import type { GalleryItemStore, Notify } from './mggl-gallery-store'
import { galleryText } from './mggl-spec'

export const GALLERY = '/api/v1/media-generation/gallery'
export const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13])

/** One request a gallery route answered, with the body as sent (a File stays a File). */
export interface GalleryRequest {
  method: string
  path: string
  query: URLSearchParams
  body: unknown
  transport: 'fetch' | 'xhr'
}

/** What the media routes answer besides the store: the credential's rule, a forwarding device's link, a summary a
 *  test sets, the held listing answers and the transfer token counter. */
export interface MediaRouteState {
  mediaAllowed: boolean
  forwarding: { machine: string } | null
  linkUp: boolean
  /** The storage summary answer a test set (null: computed from the live items). */
  summary: Record<string, unknown> | null
  /** Listing answers after the `after`th wait on `hold` until it is released. */
  listHold: { after: number; hold: ReleaseHold } | null
  listingsServed: number
  nextToken: number
}

export function mediaRouteState(mediaAllowed: boolean): MediaRouteState {
  return { mediaAllowed, forwarding: null, linkUp: true, summary: null, listHold: null, listingsServed: 0, nextToken: 1 }
}

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

export function refusal(status: number, category: string, extra: Partial<GalleryRefusal['error']> = {}, top: Omit<GalleryRefusal, 'error'> = {}): Response {
  const body: GalleryRefusal = { error: { category, code: category, reason: category, ...extra }, ...top }
  return json(status, body)
}

export function permissionDenied(): Response {
  return refusal(403, 'permission_denied', { capability: 'media:generate', reason: galleryText('mgen.error.permission_denied', { capability: 'media:generate' }) })
}

export function hostUnreachable(machine: string): Response {
  const reason = galleryText('mgen.media.host_unreachable', { machine })
  return json(503, { error: { category: 'host_unreachable', code: 'mgen.media.host_unreachable', message: reason, reason, machine }, host_unreachable: { machine, reason } })
}

/** The request as the gallery's request log shows it. */
export function galleryRequest(table: FakeDaemonTable, request: RouteRequest['entry']): GalleryRequest {
  const url = new URL(request.href)
  return { method: request.method, path: request.path, query: url.searchParams, body: request.body, transport: table.transportOf(request) }
}

/** The media reads and the gallery's own reads, answered from `store`. */
export function mediaStoreRoutes(store: GalleryItemStore, state: MediaRouteState): RouteHandler {
  return async (request) => {
    const { method, path } = request
    if (path.startsWith(GALLERY) || /^\/api\/v1\/media(\/|$)/.test(path)) {
      if (!state.mediaAllowed) return permissionDenied()
    } else {
      return null
    }
    const unreachable = () => (state.forwarding && !state.linkUp ? hostUnreachable(state.forwarding.machine) : null)
    if (method === 'GET' && path === `${GALLERY}/items`) {
      const answerNumber = ++state.listingsServed
      const held = state.listHold
      if (held && answerNumber > held.after) await held.hold.wait()
      return json(200, store.listing(request.url.searchParams))
    }
    let m = new RegExp(`^${GALLERY}/items/([^/]+)$`).exec(path)
    if (m && method === 'GET') {
      const item = store.items.get(decodeURIComponent(m[1]))
      return item ? json(200, store.galleryRecord(item)) : refusal(404, 'not_found')
    }
    if (method === 'POST' && path === `${GALLERY}/chats`) {
      const ids = ((request.body as { ids?: string[] } | null)?.ids ?? []).filter((id) => store.items.has(id))
      const answer: ItemChatsAnswer = {
        items: ids.map((id) => ({ id, chat: store.itemChat(store.item(id)), referencing_chats: store.referencingChats(store.item(id)) })),
      }
      return json(200, answer)
    }
    if (method === 'GET' && path === `${GALLERY}/chat-options`) {
      const answer: ChatOptionsAnswer = { chats: store.chatOptions().map((c) => ({ id: c.id, title: c.title })) }
      return json(200, answer)
    }
    if (method === 'GET' && path === '/api/v1/media/summary') return unreachable() ?? json(200, state.summary ?? store.summary())
    m = /^\/api\/v1\/media\/([^/]+)\/thumbnail$/.exec(path)
    if (m && method === 'GET') {
      const item = store.items.get(decodeURIComponent(m[1]))
      const down = unreachable()
      if (down) return down
      if (!item || !store.isLive(item) || item.thumbnail === 'unavailable') return refusal(404, 'not_found')
      return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/jpeg' } })
    }
    m = /^\/api\/v1\/media\/([^/]+)\/address$/.exec(path)
    if (m && method === 'POST') {
      const item = store.items.get(decodeURIComponent(m[1]))
      if (!item) return refusal(404, 'not_found')
      if (!store.isLive(item)) return refusal(404, 'deleted', { code: 'mgen.media.deleted', reason: galleryText('mgen.media.deleted') })
      const down = unreachable()
      if (down) return down
      const address: TransferAddress = { url: `/api/v1/media-transfer/tok-${state.nextToken++}`, expires_at: Date.now() + 60_000 }
      return json(200, address)
    }
    m = /^\/api\/v1\/media\/([^/]+)\/file$/.exec(path)
    if (m && method === 'GET') {
      const item = store.items.get(decodeURIComponent(m[1]))
      return item && store.isLive(item) ? new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } }) : refusal(404, 'not_found')
    }
    m = /^\/api\/v1\/media\/([^/]+)$/.exec(path)
    if (m && (method === 'GET' || method === 'DELETE')) {
      const item = store.items.get(decodeURIComponent(m[1]))
      if (!item) return refusal(404, 'not_found')
      if (method === 'GET') return json(200, store.readView(item))
      store.delete(item)
      return json(200, store.deletedView(item))
    }
    return null
  }
}

/** The chat daemon's conversations, as the gallery's branch and delete routes change them. */
export interface ChatConversations {
  readonly conversations: Map<string, ConversationWire>
}

/** Removes chat `chatId` as a delete does: its messages' references go, and the page is told. */
export function removeChat(store: GalleryItemStore, chat: ChatConversations, notify: Notify, chatId: string): void {
  store.chats.delete(chatId)
  chat.conversations.delete(chatId)
  store.dropRefs((ref) => ref.chatId !== chatId)
  notify('invalidate', ['conversations', `conversation:${chatId}`])
}

/** The shown branch and the existing branch switch (chat-routes.ts activate, variants): a conversation read holds its
 *  active messages only, as `getMessages` does; and a chat delete. */
export function galleryChatRoutes(store: GalleryItemStore, chat: ChatConversations, notify: Notify): RouteHandler {
  return (request) => {
    const { method, path } = request
    let m = /^\/api\/v1\/conversations\/([^/]+)$/.exec(path)
    if (m && method === 'DELETE') {
      removeChat(store, chat, notify, decodeURIComponent(m[1]))
      return json(200, { ok: true })
    }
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
      notify('invalidate', [`conversation:${conversation.id}`])
      return json(200, { messages: conversation.messages.filter((message) => message.isActive !== false) })
    }
    return null
  }
}
