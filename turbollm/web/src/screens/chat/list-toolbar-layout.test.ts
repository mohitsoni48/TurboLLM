// The list toolbar reserves the search field's minimum width before placing buttons, and moves the buttons that do
// not fit, last first, into one More actions menu whose button takes a slot; the field's place and width depend only
// on the toolbar width, never on the mode (MGGL-W-005.1 to MGGL-W-005.4, MGGL-C-111). Vector mggl_list_toolbar against
// list-toolbar-layout.ts (plan section 2, new modules; section 2.4). MGGL-A-008.2 (case lt-008) is Android's and runs
// here only as a case of the shared rule.
//
// Interface this test fixes for the implementer:
//   listToolbarLayout({ innerWidth, gap, buttonWidth, searchMinWidth, buttons })
//     => { shown: string[]; more: string[]; search: { left: number; width: number } }
// `buttons` are the toolbar's buttons in order. Chat and Media pass the same four
// ('collapse', 'new_chat', 'new_folder', 'import'); Code and Routines pass ['collapse', 'new_chat'].
import { describe, expect, it } from 'vitest'
import { galleryVectorName, loadGalleryVectors } from '../../test/mggl-vectors'
import { listToolbarLayout } from './list-toolbar-layout'

interface ToolbarInput {
  mode: 'chat' | 'media'
  inner_width: number
  gap: number
  button_width: number
  search_min_width: number
}

interface ToolbarExpect {
  shown: string[]
  more: string[]
  search: { left: number; width: number }
}

const CHAT_AND_MEDIA_BUTTONS = ['collapse', 'new_chat', 'new_folder', 'import']
const vectors = loadGalleryVectors<ToolbarInput, ToolbarExpect>('mggl_list_toolbar')

function layoutOf(input: ToolbarInput, buttons = CHAT_AND_MEDIA_BUTTONS) {
  return listToolbarLayout({ innerWidth: input.inner_width, gap: input.gap, buttonWidth: input.button_width, searchMinWidth: input.search_min_width, buttons })
}

describe('mggl_list_toolbar', () => {
  for (const entry of vectors.cases) {
    it(galleryVectorName(vectors, entry), () => {
      const laid = layoutOf(entry.input)
      expect({ shown: laid.shown, more: laid.more }).toEqual({ shown: entry.expect.shown, more: entry.expect.more })
      expect(laid.search.left).toBeCloseTo(entry.expect.search.left, 1)
      expect(laid.search.width).toBeCloseTo(entry.expect.search.width, 1)
    })
  }

  it('MGGL-C-111 Code and Routines keep collapse and new beside the field at the narrowest sidebar, with no More menu', () => {
    const narrowest = vectors.cases.find((entry) => entry.id === 'lt-001')
    if (!narrowest) throw new Error('vector lt-001 is missing')
    const laid = layoutOf(narrowest.input, ['collapse', 'new_chat'])
    expect(laid.shown).toEqual(['collapse', 'new_chat'])
    expect(laid.more).toEqual([])
    expect(laid.search.width).toBeGreaterThanOrEqual(narrowest.input.search_min_width)
  })
})
