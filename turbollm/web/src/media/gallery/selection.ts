// The tiles picked for a delete (MGGL-W-004): Ctrl or Cmd toggles one, Shift picks the range from the last toggled
// tile, and in select mode a click or Space toggles. Pure.

export interface Selection {
  ids: ReadonlySet<string>
  /** The tile a Shift range starts from: the last one toggled. */
  anchor: string | null
}

export const NO_SELECTION: Selection = { ids: new Set(), anchor: null }

export function toggled(selection: Selection, id: string): Selection {
  const ids = new Set(selection.ids)
  if (ids.has(id)) ids.delete(id)
  else ids.add(id)
  return { ids, anchor: id }
}

/** The tiles from the anchor to `id` in list `order`, both included, in place of what was picked. */
export function ranged(selection: Selection, order: readonly string[], id: string): Selection {
  const from = selection.anchor === null ? -1 : order.indexOf(selection.anchor)
  const to = order.indexOf(id)
  if (from < 0 || to < 0) return toggled(selection, id)
  const [start, end] = from <= to ? [from, to] : [to, from]
  return { ids: new Set(order.slice(start, end + 1)), anchor: selection.anchor }
}

/** The selection without tiles that are no longer listed. */
export function keptIn(selection: Selection, order: readonly string[]): Selection {
  const listed = new Set(order)
  if ([...selection.ids].every((id) => listed.has(id))) return selection
  return { ids: new Set([...selection.ids].filter((id) => listed.has(id))), anchor: selection.anchor !== null && listed.has(selection.anchor) ? selection.anchor : null }
}
