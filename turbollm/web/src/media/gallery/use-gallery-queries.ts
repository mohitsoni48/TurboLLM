// The gallery's reads, kept in the query cache that the stream's notices change in place (lib/mggl-stream.ts): the
// paged listing, one item for the viewer, the storage summary, the chat filter's options and an item's view address.
import { type InfiniteData, type QueryClient, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import type { GalleryItem, GalleryItemAnswer, GalleryPage } from '@contract/media-gallery'
import { listGalleryItems, readChatOptions, readGalleryItem, readStorageSummary, requestMediaAddress } from '../../lib/mggl-api'
import { mgglKeys } from '../../lib/mggl-stream'
import { type LoadedPages, listedItems, matchingCount } from './gallery-list'
import type { GalleryFilters } from './filter-state'

/** `value:mggl.page_size`: records per listing page. */
export const PAGE_SIZE = 60

/** `value:mggl.prefetch_screens`: thumbnails are loaded for tiles within this many screen heights of the view. */
export const PREFETCH_SCREENS = 1

/** How long a view address is used before a new one is asked for; well inside its lifetime (SF-4). */
const VIEW_ADDRESS_REUSE_MS = 5 * 60_000

export function pageTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

export function useGalleryItems(filters: GalleryFilters) {
  const query = useInfiniteQuery({
    queryKey: mgglKeys.itemsFor(filters),
    queryFn: ({ pageParam, signal }) => listGalleryItems(filters, pageParam, PAGE_SIZE, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page: GalleryPage) => page.next_cursor,
  })
  const data: InfiniteData<GalleryPage, unknown> | undefined = query.data
  return { query, items: listedItems(data), count: matchingCount(data) }
}

/** The item a viewer shows: from a loaded list at once, else read; kept current by the stream's notices. */
export function useGalleryItem(mediaId: string) {
  const qc = useQueryClient()
  return useQuery({
    queryKey: mgglKeys.item(mediaId),
    queryFn: ({ signal }) => readGalleryItem(mediaId, signal),
    initialData: () => listedRecord(qc, mediaId),
    staleTime: Number.POSITIVE_INFINITY,
  })
}

function listedRecord(qc: QueryClient, mediaId: string): GalleryItemAnswer | undefined {
  for (const [, data] of qc.getQueriesData<LoadedPages>({ queryKey: mgglKeys.items })) {
    const found: GalleryItem | undefined = listedItems(data).find((item) => item.id === mediaId)
    if (found) return found
  }
  return undefined
}

/** The parent storage summary under the page's credential; read again when the media host's link state changes.
 *  Read once the listing's first page is (`listed`), so the grid's first screen is asked for first. */
export function useStorageSummary(linkState: string | undefined, listed: boolean) {
  return useQuery({ queryKey: [...mgglKeys.summary, linkState ?? 'local'], queryFn: ({ signal }) => readStorageSummary(signal), enabled: listed })
}

export function useChatOptions() {
  return useQuery({ queryKey: mgglKeys.chatOptions, queryFn: ({ signal }) => readChatOptions(signal) })
}

/** The address an element plays or shows item `mediaId` from (SF-4, SB-20), so range requests reach the daemon and
 *  the page never holds the file. Null until asked for and answered, or when not wanted. */
export function useViewAddress(mediaId: string, wanted: boolean): string | null {
  const address = useQuery({
    queryKey: mgglKeys.viewAddress(mediaId),
    queryFn: () => requestMediaAddress(mediaId, 'view', pageTimeZone()),
    enabled: wanted,
    staleTime: VIEW_ADDRESS_REUSE_MS,
  })
  return wanted ? (address.data?.url ?? null) : null
}
