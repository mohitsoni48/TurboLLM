// The gallery's two filters (MGGL-C-002), as the page holds them and sends them as the listing's `type` and `chat`
// query parameters (`@contract/media-gallery`).
import type { MediaKind } from '@contract/media-gallery'

export type GalleryTypeFilter = 'all' | MediaKind

/** `chat` is a conversation ID, or null for every chat. */
export interface GalleryFilters {
  type: GalleryTypeFilter
  chat: string | null
}
