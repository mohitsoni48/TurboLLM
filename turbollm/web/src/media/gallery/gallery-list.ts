// The gallery's loaded pages as notices change them (MGGL-C-003.2, MGGL-C-005): an added item goes in by created time
// and media ID only where the loaded range covers it, a deleted one leaves, and an item never shows twice. Pure: the
// query cache holds the pages, these functions say what the next pages are.
import type { GalleryFilters, GalleryPage, GalleryRecord, MediaKind, MediaView, ResolvedChat } from './wire'

/** The loaded pages and the cursors that read them, as the infinite query keeps them. */
export interface LoadedPages {
  pages: GalleryPage[]
  pageParams: unknown[]
}

/** Image or video: what the item's mode makes (`*_to_image`, `*_to_video`), else its stored media type. The mode is
 *  read first as the gallery names an item by its mode too, so the two never disagree on a tile (gallery
 *  SPEC-FEEDBACK SF-40). */
export function kindOf(item: Pick<MediaView, 'media_type'> & { mode?: string }): MediaKind {
  if (item.mode?.endsWith('_to_video')) return 'video'
  if (item.mode?.endsWith('_to_image')) return 'image'
  return item.media_type.startsWith('video/') ? 'video' : 'image'
}

/** Negative when `a` is listed before `b`: newest first, then the larger media ID first (the listing's cursor order). */
export function listOrder(a: MediaView, b: MediaView): number {
  if (a.created_at !== b.created_at) return b.created_at - a.created_at
  if (a.id === b.id) return 0
  return a.id < b.id ? 1 : -1
}

/** Every loaded item once, in list order of the pages. */
export function listedItems(data: LoadedPages | undefined): GalleryRecord[] {
  const seen = new Set<string>()
  const items: GalleryRecord[] = []
  for (const page of data?.pages ?? []) {
    for (const item of page.items) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      items.push(item)
    }
  }
  return items
}

/** The number of matching items: the daemon's total when it reports one, else the items loaded. */
export function matchingCount(data: LoadedPages | undefined): number {
  return data?.pages[0]?.total ?? listedItems(data).length
}

export function matchesFilters(item: GalleryRecord, filters: GalleryFilters): boolean {
  if (filters.type !== 'all' && kindOf(item) !== filters.type) return false
  return filters.chat === null || item.chat?.id === filters.chat
}

function holds(data: LoadedPages, id: string): boolean {
  return data.pages.some((page) => page.items.some((item) => item.id === id))
}

function withTotal(pages: GalleryPage[], change: number): GalleryPage[] {
  const first = pages[0]
  if (first?.total === undefined) return pages
  return [{ ...first, total: Math.max(0, first.total + change) }, ...pages.slice(1)]
}

/** The page `item` belongs on: the first whose last item comes after it, or the last page once the list has no more.
 *  -1 when it lies beyond the loaded range, where the next page read brings it. */
function pageFor(pages: GalleryPage[], item: GalleryRecord): number {
  const covering = pages.findIndex((page) => page.items.length > 0 && listOrder(item, page.items[page.items.length - 1]) < 0)
  if (covering >= 0) return covering
  return pages.length > 0 && pages[pages.length - 1].next_cursor === null ? pages.length - 1 : -1
}

/** The pages with `item` added in list order; unchanged when it is already listed. */
export function withItemAdded(data: LoadedPages, item: GalleryRecord): LoadedPages {
  if (holds(data, item.id)) return data
  const at = pageFor(data.pages, item)
  const pages = data.pages.map((page, index) => (index === at ? { ...page, items: [...page.items, item].sort(listOrder) } : page))
  return { ...data, pages: withTotal(pages, 1) }
}

/** The pages without item `id`; unchanged when it is not listed. */
export function withItemRemoved(data: LoadedPages, id: string): LoadedPages {
  if (!holds(data, id)) return data
  const pages = data.pages.map((page) => ({ ...page, items: page.items.filter((item) => item.id !== id) }))
  return { ...data, pages: withTotal(pages, -1) }
}

/** The pages with each listed item's chat replaced by its re-resolved one. */
export function withChatsResolved(data: LoadedPages, resolved: ResolvedChat[]): LoadedPages {
  const byId = new Map(resolved.map((entry) => [entry.id, entry]))
  const pages = data.pages.map((page) => ({
    ...page,
    items: page.items.map((item) => {
      const entry = byId.get(item.id)
      return entry ? { ...item, chat: entry.chat, referencing_chats: entry.referencing_chats } : item
    }),
  }))
  return { ...data, pages }
}
