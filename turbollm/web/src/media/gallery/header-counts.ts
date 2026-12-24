// Which counts the gallery header shows (MGGL-C-063, MGGL-C-111): the storage figure always carries the total item
// count, the result count only while a type or chat filter narrows the list, and a selection reads as
// `mggl.selected_count`, never as an item count. Unfiltered, the item count is on screen once. Pure.
import type { GalleryFilters } from './filter-state'

export interface CountShown {
  key: string
  count: number
}

export interface HeaderCountsInput {
  /** Items in the parent storage summary. */
  total: number
  filters: GalleryFilters
  /** Items the filters list. */
  matching: number
  /** Tiles selected. */
  selected: number
}

export interface HeaderCounts {
  storage: CountShown
  resultCount: CountShown | null
  selectedCount: CountShown | null
}

export function headerCounts({ total, filters, matching, selected }: HeaderCountsInput): HeaderCounts {
  return {
    storage: { key: 'mggl.storage', count: total },
    resultCount: isNarrowing(filters) ? { key: 'mggl.result_count', count: matching } : null,
    selectedCount: selected > 0 ? { key: 'mggl.selected_count', count: selected } : null,
  }
}

export function isNarrowing(filters: GalleryFilters): boolean {
  return filters.type !== 'all' || filters.chat !== null
}
