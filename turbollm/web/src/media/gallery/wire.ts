// The gallery's wire shapes (seam plan section 5), as the web side reads them. The daemon half owns the shared contract
// (`src/contract/media-gallery.ts`); until it lands these mirror the plan and the shapes the web tests' fake daemon
// answers (SPEC-FEEDBACK gallery SF-33), so the swap to the contract import changes only the import lines.

export type MediaKind = 'image' | 'video'

export type GalleryTypeFilter = 'all' | MediaKind

/** The gallery's two filters (MGGL-C-002). `chat` is a conversation ID, or null for every chat. */
export interface GalleryFilters {
  type: GalleryTypeFilter
  chat: string | null
}

/** The chat an item belongs to (MGGL-C-101): the origin message's chat while it exists, else the most recently updated
 *  referencing chat, with the message to open and the variant activations that show it. */
export interface ItemChat {
  id: string
  title: string
  message_id: string
  branch_path: string[]
}

export interface ReferencingChats {
  count: number
  title?: string
}

export type OriginLabel = { kind: 'api' } | { kind: 'forwarded'; device: string }

/** The parent's media view (media-views.ts), as far as the gallery reads it. */
export interface MediaView {
  id: string
  origin: { kind: string; [field: string]: unknown }
  mode: string
  prompt: string
  resolved: Record<string, unknown>
  workflow: { name: string; version: string | number } | null
  media_type: string
  bytes: number
  width: number | null
  height: number | null
  duration_s: number | null
  /** Milliseconds since the epoch. */
  created_at: number
}

/** One listed item: the parent's view plus what the gallery adds. */
export interface GalleryRecord extends MediaView {
  deleted?: false
  sha256?: string
  chat: ItemChat | null
  referencing_chats: ReferencingChats
  origin_label: OriginLabel | null
}

/** The parent's deleted view: what the item route answers once the item is gone. */
export interface DeletedRecord extends MediaView {
  deleted: true
  reason?: string
}

export type ItemRead = GalleryRecord | DeletedRecord

export interface GalleryPage {
  items: GalleryRecord[]
  next_cursor: string | null
  /** The number of items matching the filters, when the daemon reports it (SPEC-FEEDBACK gallery SF-36). */
  total?: number
}

export interface ResolvedChat {
  id: string
  chat: ItemChat | null
  referencing_chats: ReferencingChats
}

export interface ChatOption {
  id: string
  title: string
}

/** The parent storage summary (MGEN-C-058). */
export interface StorageSummary {
  total: { count: number; bytes: number }
  image: { count: number; bytes: number }
  video: { count: number; bytes: number }
}

export interface TransferAddress {
  url: string
  expires_at?: number
}

export type ExportDecision = 'allowed' | 'no_media' | 'too_large' | 'host_unreachable' | 'permission_denied'

export interface ExportPlan {
  files: number
  bytes: number
  entries: number
  archive_bytes: number | null
  decision: ExportDecision
  machine?: string
  max_bytes?: number
  max_entries?: number
}

/** A refusal in the parent's shape (`{ error: { code, category, reason, ... } }`), with the fields the gallery reads. */
export interface GalleryRefusalBody {
  code?: string
  category?: string
  reason?: string
  message?: string
  machine?: string
  max_bytes?: number
  max_entries?: number
}

export interface ImportCreated {
  id: string
  skipped: number
}
