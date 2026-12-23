// A fake TurboLLM daemon for the media-generation/gallery web tests: the chat daemon (mgch-chat-daemon.ts, itself the
// parent's fake media daemon with its one event stream, and the owner of the one fake media store) with the gallery's
// routes of the seam plan (docs/dexter/media-generation-gallery-web-typescript-plan.md, section 5) on the route table's
// gallery layer. It only wires the parts together (test-support TSUP-C-043.2): the item store (mggl-gallery-store.ts),
// the media and gallery routes (mggl-gallery-routes.ts), the transfer routes (mggl-transfer-routes.ts) and the fake
// upload transport (fake-xhr.ts). It sends the parent's `media.added` and `media.deleted` notices and the
// `invalidate ["conversations"]` key a chat change sends, and answers nothing from a real host.
//
// The gallery routes answer the wire contract the daemon answers (src/contract/media-gallery.ts, through the
// `@contract/*` alias): its types are imported there so the compiler holds every answer to them (SPEC-FEEDBACK gallery
// SF-56). Imports are answered as the test scripts them (`answerNextImport`), by default `201 ImportAnswer`.
//
// media-generation/nsfw-blur (its seam plan, section 5): every media read and listing carries the item's verdict
// fields (mgnb-wire.ts), `judge` writes a final verdict and sends `media.verdict` as the media host does after its
// commit, and `setNsfw` changes the status's `nsfw` block and sends `mgnb.state`.
import { act } from '@testing-library/react'
import { fakeDaemonTable, PAGE_ORIGIN, type RouteHandler } from './fake-daemon-table'
import { installFakeXhr } from './fake-xhr'
import { type ChatDaemon, type ChatDaemonOptions, installChatDaemon, type MessageWire } from './mgch-chat-daemon'
import { type GalleryRequest, galleryChatRoutes, galleryRequest, json, removeChat } from './mggl-gallery-routes'
import type { ExportPlanSeed, GalleryChat, GalleryItem } from './mggl-gallery-store'
import { type ImportReply, transferRoutes } from './mggl-transfer-routes'
import type { NsfwStatusWire, NsfwUncheckedReason, NsfwVerdict, VerdictNotice } from './mgnb-wire'

export { UPLOAD_STEPS } from './fake-xhr'
export type { GalleryRequest } from './mggl-gallery-routes'
export type { ExportPlanSeed, GalleryChat, GalleryItem, MediaKind, MessageRef } from './mggl-gallery-store'
export { galleryItem } from './mggl-gallery-store'
export type { ImportReply } from './mggl-transfer-routes'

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
  readonly exportPlans: Map<string, ExportPlanSeed>
  /** Adds a chat (with its messages in the chat daemon) to the media store without any notice. */
  addChat(id: string, title: string, updatedAt: number, messages?: MessageWire[]): GalleryChat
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
  answerNextImport(answer: ImportReply | ((request: GalleryRequest) => ImportReply)): void
  /** Cuts or restores the forwarding device's link to its media host. */
  cutLink(): Promise<void>
  restoreLink(): Promise<void>
  /** Answers the storage summary with `body` from now on (null: computed from the live items again), as the parent's
   *  summary under another credential's visibility rule would. */
  setSummary(body: Record<string, unknown> | null): void
  /** Requests a gallery route answered (or is answering) whose method matches and whose path matches `path`. */
  galleryRequestsTo(method: string, path: RegExp): GalleryRequest[]
  /** The body of an XHR-sent File, read the way jsdom 25 supports (it has no `File.text()`). */
  textOf(file: Blob): Promise<string>
  /** Writes item `id`'s final verdict (classifier `fake-1`) and sends `media.verdict` on every open stream. */
  judge(id: string, verdict: Exclude<NsfwVerdict, 'pending'>, reason?: NsfwUncheckedReason | ''): Promise<void>
  /** Changes the status's `nsfw` block and sends `mgnb.state` on every open stream. */
  setNsfw(nsfw: NsfwStatusWire): Promise<void>
}

/** Installs the gallery daemon on the page's route table, and its upload transport as `XMLHttpRequest`. Call
 *  `uninstall()` after the test. */
export function installGalleryDaemon(options: GalleryDaemonOptions = {}): GalleryDaemon {
  const forwarding = options.forwarding
  const chat = installChatDaemon({
    ...options,
    scene: forwarding ? { backend: 'forward', link: { machine: forwarding.machine, state: 'reachable' }, ...options.scene } : options.scene,
  })
  const table = fakeDaemonTable()
  const store = chat.store
  const state = chat.mediaRoutes
  state.forwarding = forwarding ?? null
  const notify = (event: string, data: unknown) => chat.media.emit(event, data)
  const transfer = transferRoutes(table, store, state, chat)

  const statusAndModels: RouteHandler = async (request, next) => {
    if (request.path === '/api/v1/status' && options.statusExtra) {
      const inner = await next()
      if (!inner?.ok) return inner
      return json(200, { ...((await inner.json()) as Record<string, unknown>), ...options.statusExtra })
    }
    if (request.path === '/api/v1/models' && options.extraModels && request.method === 'GET') {
      const inner = await next()
      if (!inner) return inner
      const answer = (await inner.json()) as { models: unknown[] }
      return json(200, { ...answer, models: [...answer.models, ...options.extraModels] })
    }
    return null
  }
  const chatRoutes = galleryChatRoutes(store, chat, notify)
  const pageOnly =
    (handler: RouteHandler): RouteHandler =>
    (request, next) =>
      request.url.origin === PAGE_ORIGIN ? handler(request, next) : null
  table.route('gallery', pageOnly(chatRoutes))
  table.route('gallery', pageOnly(transfer.handler))
  table.route('gallery', pageOnly(statusAndModels))
  const uninstallChat = chat.uninstall
  const restoreXhr = installFakeXhr((method, url, body) => table.answer(method, url, body, 'xhr'))

  const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
  const send = async (event: string, data: unknown) => {
    await act(async () => {
      notify(event, data)
      await settle()
    })
  }

  return Object.assign(chat, {
    items: store.items,
    chats: store.chats,
    exportPlans: store.exportPlans,
    addChat(id: string, title: string, updatedAt: number, messages: MessageWire[] = []) {
      const created: GalleryChat = { id, title, updatedAt }
      store.chats.set(id, created)
      chat.addConversation(id, messages, { title, updatedAt: new Date(updatedAt).toISOString() })
      return created
    },
    async add(fields: Partial<GalleryItem> & { id: string }) {
      const item = store.seed(fields)
      await send('media.added', { id: item.id, origin: item.origin })
      return item
    },
    async deleteElsewhere(id: string) {
      const item = store.item(id)
      await act(async () => {
        store.delete(item)
        await settle()
      })
    },
    async deleteChatElsewhere(chatId: string) {
      await act(async () => {
        removeChat(store, chat, notify, chatId)
        await settle()
      })
    },
    async deleteMessageElsewhere(chatId: string, messageId: string) {
      await act(async () => {
        const conversation = chat.conversations.get(chatId)
        if (conversation) conversation.messages = conversation.messages.filter((message) => message.id !== messageId)
        store.dropRefs((ref) => !(ref.chatId === chatId && ref.messageId === messageId))
        notify('invalidate', [`conversation:${chatId}`])
        await settle()
      })
    },
    send,
    holdListAnswersAfter(count: number) {
      state.listHold = { after: count, hold: table.gate('the gallery listing answers held by holdListAnswersAfter') }
    },
    async releaseListAnswers() {
      await act(async () => {
        state.listHold?.hold.release()
        state.listHold = null
        await settle()
      })
    },
    answerNextImport(answer: ImportReply | ((request: GalleryRequest) => ImportReply)) {
      transfer.answerNext(answer)
    },
    async cutLink() {
      if (!forwarding) throw new Error('cutLink needs a forwarding device')
      state.linkUp = false
      await act(async () => {
        chat.media.apply({ availability: 'forward_unreachable', link: { machine: forwarding.machine, state: 'unreachable' } })
        await settle()
      })
    },
    async restoreLink() {
      if (!forwarding) throw new Error('restoreLink needs a forwarding device')
      state.linkUp = true
      await act(async () => {
        chat.media.apply({ availability: 'ready', link: { machine: forwarding.machine, state: 'reachable' } })
        await settle()
      })
    },
    setSummary(body: Record<string, unknown> | null) {
      state.summary = body
    },
    galleryRequestsTo: (method: string, path: RegExp) =>
      table.requests
        .filter((entry) => table.answeredBy(entry) === 'gallery' && entry.method === method && path.test(entry.path))
        .map((entry) => galleryRequest(table, entry)),
    textOf: readBlobText,
    async judge(id: string, verdict: Exclude<NsfwVerdict, 'pending'>, reason: NsfwUncheckedReason | '' = '') {
      const item = store.item(id)
      Object.assign(item, { verdict, verdictReason: reason, classifierVersion: 'fake-1', judgedAt: Date.now() })
      const notice: VerdictNotice = { id, verdict, reason }
      await send('media.verdict', notice)
    },
    async setNsfw(nsfw: NsfwStatusWire) {
      await act(async () => {
        chat.media.apply({ nsfw })
        await settle()
      })
    },
    uninstall() {
      restoreXhr()
      uninstallChat()
    },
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
