// The grid's selection for a delete (MGGL-C-008.4, MGGL-W-004): Select mode or Ctrl/Cmd-click toggles a tile, Shift-
// click picks a range, Space toggles the focused tile while selecting, and a tile no longer listed leaves the selection.
import { type MouseEvent, useState } from 'react'
import type { GalleryItem } from '@contract/media-gallery'
import { keptIn, NO_SELECTION, ranged, type Selection, toggled } from './selection'

export interface GallerySelection {
  ids: ReadonlySet<string>
  selecting: boolean
  toggleSelecting(): void
  /** Handles a click on a tile; false when the click is not a selection gesture (it opens the tile). */
  click(item: GalleryItem, event: MouseEvent<HTMLElement>): boolean
  /** Space on a tile; false when not selecting. */
  space(item: GalleryItem): boolean
  clear(): void
}

export function useGallerySelection(order: readonly string[]): GallerySelection {
  const [stored, setStored] = useState<Selection>(NO_SELECTION)
  const [selecting, setSelecting] = useState(false)
  const selection = keptIn(stored, order)
  const active = selecting || selection.ids.size > 0
  return {
    ids: selection.ids,
    selecting,
    toggleSelecting: () => setSelecting((on) => !on),
    click(item, event) {
      if (event.shiftKey && (active || selection.anchor !== null)) setStored(ranged(selection, order, item.id))
      else if (event.ctrlKey || event.metaKey || selecting) setStored(toggled(selection, item.id))
      else return false
      return true
    },
    space(item) {
      if (!active) return false
      setStored(toggled(selection, item.id))
      return true
    },
    clear() {
      setStored(NO_SELECTION)
      setSelecting(false)
    },
  }
}
