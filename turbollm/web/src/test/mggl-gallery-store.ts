// The one fake media store of the web fake daemon (test-support TSUP-C-041, TSUP-C-043.2): the media items, the chats
// that reference them and the export plans a test seeds, with the views the daemon's media and gallery reads answer
// (src/contract/media-gallery.ts through the `@contract/*` alias, and the nsfw verdict fields of mgnb-wire.ts). The
// chat daemon owns one store per test; the gallery daemon and every media read by ID answer from it. It answers no
// request itself: the routes modules do.
import type {
  DeletedGalleryItem,
  ExportPlan,
  GalleryMediaRecord,
  GalleryPage,
  ItemChat,
  OriginLabel,
  ReferencingChats,
  GalleryItem as WireGalleryItem,
} from '@contract/media-gallery'
import { galleryText } from './mggl-spec'
import type { NsfwRecordFields, NsfwUncheckedReason, NsfwVerdict } from './mgnb-wire'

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
  /** The job that made the item (its record's `job_id`). */
  jobId: string
  verdict: NsfwVerdict
  verdictReason: NsfwUncheckedReason | ''
  classifierVersion: string | null
  judgedAt: number | null
}

export interface GalleryChat {
  id: string
  title: string
  updatedAt: number
}

/** A chat's export plan as a test seeds it; the import limits default to the spec's values. */
export type ExportPlanSeed = Omit<ExportPlan, 'max_bytes' | 'max_entries'> & Partial<Pick<ExportPlan, 'max_bytes' | 'max_entries'>>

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
    jobId: `job-${fields.id}`,
    verdict: 'pending',
    verdictReason: '',
    classifierVersion: null,
    judgedAt: null,
    ...fields,
  }
}

/** A media record as `GET /api/v1/media/:id` answers it, with the item's verdict fields. */
export type MediaRecordView = Omit<GalleryMediaRecord, 'sha256'> & NsfwRecordFields

/** Tells the page's open event streams about a change (the parent daemon's `emit`). */
export type Notify = (event: string, data: unknown) => void

const newestFirst = (a: GalleryItem, b: GalleryItem) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)

export class GalleryItemStore {
  readonly items = new Map<string, GalleryItem>()
  readonly chats = new Map<string, GalleryChat>()
  readonly exportPlans = new Map<string, ExportPlanSeed>()

  constructor(private readonly notify: Notify) {}

  /** Stores an item without any notice (it existed before the page opened); a seed of a stored ID replaces it. */
  seed(fields: Partial<GalleryItem> & { id: string }): GalleryItem {
    const item = galleryItem(fields)
    this.items.set(item.id, item)
    return item
  }

  /** The item `id`; a test naming an item it never seeded is a test mistake. */
  item(id: string): GalleryItem {
    const item = this.items.get(id)
    if (!item) throw new Error(`the fake media store has no item ${id}`)
    return item
  }

  isLive(item: GalleryItem): boolean {
    return !item.deleted && (item.origin.kind !== 'chat' || item.refs.length > 0)
  }

  liveItems(): GalleryItem[] {
    return [...this.items.values()].filter((item) => this.isLive(item)).sort(newestFirst)
  }

  /** Deletes the item and sends `media.deleted`; false when it was already deleted. */
  delete(item: GalleryItem): boolean {
    if (item.deleted) return false
    item.deleted = true
    this.notify('media.deleted', { id: item.id, origin: item.origin })
    return true
  }

  /** Keeps the references `keep` accepts; a chat item left with none is deleted, as the parent does. */
  dropRefs(keep: (ref: MessageRef) => boolean): void {
    for (const item of this.items.values()) {
      if (item.deleted || item.origin.kind !== 'chat') continue
      const before = item.refs.length
      item.refs = item.refs.filter(keep)
      if (before > 0 && item.refs.length === 0) this.delete(item)
    }
  }

  itemChat(item: GalleryItem): ItemChat | null {
    const originChat = item.origin.kind === 'chat' ? String(item.origin.conversation) : null
    const originRef = item.refs.find((ref) => ref.chatId === originChat && ref.messageId === item.origin.message && this.chats.has(ref.chatId))
    const chosen =
      originRef ??
      [...item.refs]
        .filter((ref) => this.chats.has(ref.chatId))
        .sort((a, b) => (this.chats.get(b.chatId)?.updatedAt ?? 0) - (this.chats.get(a.chatId)?.updatedAt ?? 0))[0]
    if (!chosen) return null
    return { id: chosen.chatId, title: this.chats.get(chosen.chatId)?.title ?? '', message_id: chosen.messageId, branch_path: chosen.branchPath ?? [] }
  }

  referencingChats(item: GalleryItem): ReferencingChats {
    const ids = [...new Set(item.refs.map((ref) => ref.chatId))].filter((id) => this.chats.has(id))
    const title = this.chats.get(ids[0])?.title
    return ids.length === 1 && title !== undefined ? { count: 1, title } : { count: ids.length }
  }

  mediaView(item: GalleryItem): MediaRecordView {
    return {
      id: item.id,
      origin: item.origin,
      job_id: item.jobId,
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
      nsfw_verdict: item.verdict,
      nsfw_reason: item.verdictReason,
      nsfw_classifier_version: item.classifierVersion,
      nsfw_judged_at: item.judgedAt,
    }
  }

  /** What a media read by ID answers: the record, marked deleted once the item is not live. */
  readView(item: GalleryItem): MediaRecordView | (MediaRecordView & { deleted: true; reason: string }) {
    return this.isLive(item) ? this.mediaView(item) : this.deletedView(item)
  }

  deletedView(item: GalleryItem): MediaRecordView & { deleted: true; reason: string } {
    return { ...this.mediaView(item), deleted: true, reason: galleryText('mgen.media.deleted') }
  }

  galleryRecord(item: GalleryItem): WireGalleryItem | DeletedGalleryItem {
    const record: GalleryMediaRecord = { ...this.mediaView(item), sha256: `sha-${item.id}` }
    if (!this.isLive(item)) return { ...record, deleted: true, reason: galleryText('mgen.media.deleted') }
    return { ...record, chat: this.itemChat(item), referencing_chats: this.referencingChats(item), origin_label: originLabel(item) }
  }

  summary(): Record<string, unknown> {
    const live = this.liveItems()
    const of = (list: GalleryItem[]) => ({ count: list.length, bytes: list.reduce((sum, item) => sum + item.bytes, 0) })
    return { total: of(live), image: of(live.filter((i) => i.type === 'image')), video: of(live.filter((i) => i.type === 'video')) }
  }

  /** One gallery page: live items newest first, filtered by type and chat, after the cursor. */
  listing(query: URLSearchParams): GalleryPage {
    const type = query.get('type')
    const chatId = query.get('chat')
    const limit = Number(query.get('limit') ?? 60)
    const cursor = query.get('cursor')
    let list = this.liveItems()
    if (type === 'image' || type === 'video') list = list.filter((item) => item.type === type)
    if (chatId) list = list.filter((item) => item.refs.some((ref) => ref.chatId === chatId))
    if (cursor) {
      const [createdAt, id] = cursor.split('|')
      const after = { createdAt: Number(createdAt), id }
      list = list.filter((item) => item.createdAt < after.createdAt || (item.createdAt === after.createdAt && item.id < after.id))
    }
    const page = list.slice(0, limit)
    const last = page[page.length - 1]
    return { items: page.map((item) => this.galleryRecord(item) as WireGalleryItem), next_cursor: list.length > limit && last ? `${last.createdAt}|${last.id}` : null }
  }

  /** The chats that show any live item, most recently updated first. */
  chatOptions(): GalleryChat[] {
    const listed = new Set(this.liveItems().flatMap((item) => item.refs.map((ref) => ref.chatId)))
    return [...this.chats.values()].filter((c) => listed.has(c.id)).sort((a, b) => b.updatedAt - a.updatedAt)
  }
}

function originLabel(item: GalleryItem): OriginLabel | null {
  if (item.origin.kind === 'api') return { origin_key: 'mggl.origin.api', origin_params: {} }
  if (item.origin.kind === 'forwarded') {
    return { origin_key: 'mggl.origin.forwarded', origin_params: { device: String(item.origin.link_name ?? '').replace(/^link:/, '') } }
  }
  return null
}
