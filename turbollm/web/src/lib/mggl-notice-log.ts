// The notices one stream has applied to the gallery's lists, applied again whenever a list's pages are replaced
// (MGGL-C-003.2, MGGL-C-005). A page read already under way when an item is added or deleted finishes with the pages
// as they were when it started, so without this an item added or deleted during a scroll would come back or go
// missing until the next full read.
import type { QueryClient, QueryKey } from '@tanstack/react-query'
import type { GalleryItem } from '@contract/media-gallery'
import { type LoadedPages, matchesFilters, withItemAdded, withItemRemoved } from '../media/gallery/gallery-list'
import type { GalleryFilters } from '../media/gallery/filter-state'

/** Added items remembered for reapplying; older ones are in every page read since. */
const ARRIVALS_KEPT = 200

export interface NoticeLog {
  added(record: GalleryItem): void
  deleted(id: string): void
  dispose(): void
}

export function filtersOf(key: QueryKey): GalleryFilters {
  const type = key[1] === 'image' || key[1] === 'video' ? key[1] : 'all'
  return { type, chat: typeof key[2] === 'string' ? key[2] : null }
}

/** Keeps every `mggl-items` list in `qc` true to the notices given to it. */
export function keepNoticesApplied(qc: QueryClient): NoticeLog {
  const arrivals = new Map<string, GalleryItem>()
  const gone = new Set<string>()
  const reapplied = (key: QueryKey, data: LoadedPages): LoadedPages => {
    let next = data
    for (const id of gone) next = withItemRemoved(next, id)
    for (const record of arrivals.values()) if (matchesFilters(record, filtersOf(key))) next = withItemAdded(next, record)
    return next
  }
  const unsubscribe = qc.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success' || event.query.queryKey[0] !== 'mggl-items') return
    const data = event.query.state.data as LoadedPages | undefined
    if (!data) return
    const next = reapplied(event.query.queryKey, data)
    if (next !== data) qc.setQueryData(event.query.queryKey, next)
  })
  return {
    added(record) {
      arrivals.set(record.id, record)
      if (arrivals.size > ARRIVALS_KEPT) arrivals.delete(arrivals.keys().next().value as string)
    },
    deleted(id) {
      gone.add(id)
      arrivals.delete(id)
    },
    dispose: unsubscribe,
  }
}
