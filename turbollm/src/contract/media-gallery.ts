// The wire contract of media-generation/gallery (docs/dexter/media-generation-gallery-web-typescript-plan.md,
// section 5): the gallery listing and item reads, the item chats re-resolve, the chat filter options, thumbnails,
// transfer addresses, the export plan and export address, the import answers and refusals, and the media
// descriptions a chat export carries. The daemon (src/media/gallery) answers these shapes and the web app
// (web/src/media/gallery, through the `@contract/*` alias) reads them. Types only: contract.test.ts rejects a runtime
// import here.
//
// Routes (all under the daemon's API; the thumbnail and address routes are also on the Turbo Link façade
// `/api/link/v1`):
// - `GET  /api/v1/media-generation/gallery/items?type=&chat=&cursor=&limit=` → GalleryPage (60 per page by default)
// - `GET  /api/v1/media-generation/gallery/items/:id` → GalleryItem, or DeletedGalleryItem with status 200; 404 unknown
// - `POST /api/v1/media-generation/gallery/chats` ItemChatsRequest → ItemChatsAnswer
// - `GET  /api/v1/media-generation/gallery/chat-options` → ChatOptionsAnswer
// - `GET  /api/v1/media/:id/thumbnail` → image bytes (JPEG); 404 GalleryRefusal when unavailable or deleted; 503
//   `host_unreachable` with `machine` on a forwarding device whose media host cannot be reached
// - `POST /api/v1/media/:id/address` AddressRequest → TransferAddress; 404 `deleted` (reason `mgen.media.deleted`) for a
//   deleted item; 503 `host_unreachable`; 403 `permission_denied`
// - `GET  /api/v1/media-transfer/:token` → the bytes (no credential: the token is it). A download address is used
//   once and lives 60 s; a view address lives 10 minutes, may be reused and answers `Range` with 206. Both are bound to
//   the credential that asked and answer 404 with an empty body once used up, expired, revoked or deleted.
// - `GET  /api/v1/conversations/:id/export-plan` → ExportPlan
// - `POST /api/v1/conversations/:id/export-address` ExportAddressRequest → TransferAddress; 413 `too_large` with
//   `max_bytes` and `max_entries`; 503 `host_unreachable`; 403 `permission_denied` (with media only)
// - `POST /api/v1/conversations/import` (`?media=skip` imports without media): a JSON chat file or a with-media
//   archive, told apart by content → 201 ImportAnswer; 413 `too_large`; 400 `invalid`; 409 `forward_unreachable`,
//   `forward_not_configured` or `forward_forbidden` (with `machine` where known)

import type { NsfwRecordFields } from './media-nsfw'

export type MediaKind = 'image' | 'video'

/** The parent's media record (media-views.ts) as the gallery serves it, plus its content hash. Times are epoch ms. The
 *  NSFW verdict fields are media-generation/nsfw-blur's (absent from a daemon before it). */
export interface GalleryMediaRecord extends Partial<NsfwRecordFields> {
  id: string
  origin: Record<string, unknown>
  job_id: string | null
  mode: string | null
  /** The job's resolved fields (`prompt`, `negative_prompt`, `seed`, `steps`, ...), or null for a registered item. */
  resolved: Record<string, unknown> | null
  prompt: string | null
  workflow: { name: string; version: string } | null
  media_type: string
  bytes: number
  width: number | null
  height: number | null
  duration_s: number | null
  created_at: number
  /** SHA-256 of the stored file, hex; null for an item stored before hashes were recorded and not yet backfilled. */
  sha256: string | null
}

/** The item's chat: its origin message's chat while that exists, else the most recently updated referencing chat;
 *  `message_id` is the referencing message there and `branch_path` the messages to activate, in order, so it shows. */
export interface ItemChat {
  id: string
  title: string
  message_id: string
  branch_path: string[]
}

/** How many chats reference the item; `title` is set when exactly one does (the delete dialog names it). */
export interface ReferencingChats {
  count: number
  title?: string
}

/** The origin label of an item with no chat: `mggl.origin.api`, or `mggl.origin.forwarded` with `{ device }`. */
export interface OriginLabel {
  origin_key: 'mggl.origin.api' | 'mggl.origin.forwarded'
  origin_params: Record<string, string>
}

export interface GalleryItem extends GalleryMediaRecord {
  chat: ItemChat | null
  referencing_chats: ReferencingChats
  origin_label: OriginLabel | null
}

export interface GalleryPage {
  items: GalleryItem[]
  next_cursor: string | null
}

/** A deleted item as the item route answers it (status 200), as Media read does. */
export interface DeletedGalleryItem extends GalleryMediaRecord {
  deleted: true
  /** The English text of `mgen.media.deleted`. */
  reason: string
}

export type GalleryItemAnswer = GalleryItem | DeletedGalleryItem

export interface ItemChatsRequest {
  ids: string[]
}

export interface ItemChatsAnswer {
  items: { id: string; chat: ItemChat | null; referencing_chats: ReferencingChats }[]
}

/** Chats with at least one listed item, most recently updated first (SF-15). */
export interface ChatOptionsAnswer {
  chats: { id: string; title: string }[]
}

export type TransferPurpose = 'download' | 'view'

export interface AddressRequest {
  purpose: TransferPurpose
  /** The page's IANA time zone; the download name uses its local time (SF-5). */
  tz: string
}

export interface TransferAddress {
  /** `/api/v1/media-transfer/<token>`, to hand to the browser (a download link, or a media element's source). */
  url: string
  /** Epoch ms. */
  expires_at: number
}

export type ExportDecision = 'allowed' | 'no_media' | 'too_large' | 'host_unreachable' | 'permission_denied'

/** What the export dialog shows before an export with media: the items the shown branch references, done and not
 *  deleted, and whether an archive of them may be written. */
export interface ExportPlan {
  files: number
  bytes: number
  /** Archive entries: the chat file plus one per file. */
  entries: number
  /** The exact archive size, or null when there is nothing to export or it cannot be computed. */
  archive_bytes: number | null
  decision: ExportDecision
  /** The media host's machine name, with `host_unreachable`. */
  machine?: string
  /** The import limits every export is held to (`value:mggl.import.max_bytes`, `value:mggl.import.max_entries`). */
  max_bytes: number
  max_entries: number
}

export interface ExportAddressRequest {
  include_media: boolean
  /** The page's IANA time zone; the export name uses its local date (SF-5, SB-21). */
  tz: string
}

export interface ImportAnswer {
  id: string
  /** Media entries left out (not media, too large, missing, outside the export, hash or size mismatch). */
  skipped: number
}

export type GalleryRefusalCategory =
  | 'not_found'
  | 'deleted'
  | 'permission_denied'
  | 'host_unreachable'
  | 'too_large'
  | 'invalid'
  | 'forward_unreachable'
  | 'forward_not_configured'
  | 'forward_forbidden'

/** Every gallery refusal: the parent's failure body, plus the import limits on `too_large` and the machine on a
 *  forwarding refusal. */
export interface GalleryRefusal {
  error: {
    category: GalleryRefusalCategory | string
    /** The string key of the reason (`mggl.import.too_large`, `mgen.media.deleted`, ...). */
    code: string
    /** The reason in English. */
    reason: string
    machine?: string
    capability?: string
  }
  max_bytes?: number
  max_entries?: number
  machine?: string
}

/** A generated item as a chat export describes it in its message's `media` list. The with-media form adds the
 *  archive entry, its byte size and its SHA-256; a deleted item is a description marked deleted, with no entry. */
export interface ExportedMediaDescription {
  type: MediaKind
  mode: string | null
  prompt: string | null
  /** ISO 8601. */
  created: string
  deleted?: true
  entry?: string
  bytes?: number
  sha256?: string
}

/** A media description an import could not bring (a text-only export, a left-out entry, or "Import without media"),
 *  kept on its message's imported generation part as `notIncluded` (SF-8); shown as `mggl.import.not_included`. */
export interface NotIncludedMedia {
  type: MediaKind
  mode: string | null
  prompt: string | null
  /** ISO 8601. */
  createdAt: string | null
}
