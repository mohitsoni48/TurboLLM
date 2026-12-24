// The list toolbar beside the chat list (MGGL-W-005.1 to .4, MGGL-C-111): collapse, the search field, then the other
// buttons. The field keeps its minimum width first; buttons that do not fit beside it move, last first, into one More
// actions menu whose button takes a slot. The field's place and width depend only on the toolbar's width. Pure.

export interface ListToolbarInput {
  /** The toolbar's inner width, in CSS pixels. */
  innerWidth: number
  gap: number
  buttonWidth: number
  /** The field's minimum width: its placeholder drawn whole, plus padding and border. */
  searchMinWidth: number
  /** The toolbar's buttons in order, the collapse button first. */
  buttons: readonly string[]
}

export interface ListToolbarLayout {
  /** Buttons beside the field, in order. */
  shown: string[]
  /** Buttons in the More actions menu, in order; empty when every button fits. */
  more: string[]
  /** The field's place relative to the toolbar's inner left edge. */
  search: { left: number; width: number }
}

export const COLLAPSE_BUTTON = 'collapse'

export function listToolbarLayout(input: ListToolbarInput): ListToolbarLayout {
  const { buttons, searchMinWidth, buttonWidth, gap } = input
  let kept = buttons.length
  while (kept > 0 && searchWidth(input, kept) < searchMinWidth) kept -= 1
  const shown = buttons.slice(0, kept)
  const left = shown.includes(COLLAPSE_BUTTON) ? buttonWidth + gap : 0
  return { shown, more: buttons.slice(kept), search: { left, width: searchWidth(input, kept) } }
}

/** The field's width with the first `kept` buttons beside it, and the More button when any button is left out. */
function searchWidth({ innerWidth, gap, buttonWidth, buttons }: ListToolbarInput, kept: number): number {
  const slots = kept + (kept < buttons.length ? 1 : 0)
  return innerWidth - slots * (buttonWidth + gap)
}
