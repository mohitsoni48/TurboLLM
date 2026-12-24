// The item count is on screen once (MGGL-C-063, MGGL-C-111): the storage figure always, the result count only while a
// filter narrows the list, and a selection as `mggl.selected_count`. Vector mggl_header_counts against
// header-counts.ts (plan section 2, new modules).
//
// Interface this test fixes for the implementer:
//   headerCounts({ total, filters: { type: 'all' | 'image' | 'video', chat: string | null }, matching, selected })
//     => { storage: CountShown; resultCount: CountShown | null; selectedCount: CountShown | null }
//   where CountShown = { key: string; count: number }
import { describe, expect, it } from 'vitest'
import { galleryVectorName, loadGalleryVectors } from '../../test/mggl-vectors'
import { headerCounts } from './header-counts'

interface CountShown {
  key: string
  count: number
}

interface HeaderInput {
  total: number
  filter: { type: 'all' | 'image' | 'video'; chat: string | null }
  matching: number
  selected: number
}

interface HeaderExpect {
  storage: CountShown
  result_count: CountShown | null
  selected_count: CountShown | null
  item_count_shown: number
}

const vectors = loadGalleryVectors<HeaderInput, HeaderExpect>('mggl_header_counts')

describe('mggl_header_counts', () => {
  for (const entry of vectors.cases) {
    it(galleryVectorName(vectors, entry), () => {
      const { total, filter, matching, selected } = entry.input
      const shown = headerCounts({ total, filters: filter, matching, selected })
      expect(shown).toEqual({ storage: entry.expect.storage, resultCount: entry.expect.result_count, selectedCount: entry.expect.selected_count })
      const itemCounts = [shown.storage, shown.resultCount].filter((count) => count !== null)
      expect(itemCounts).toHaveLength(entry.expect.item_count_shown)
    })
  }
})
