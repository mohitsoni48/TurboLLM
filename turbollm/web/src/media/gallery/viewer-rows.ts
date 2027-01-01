// The viewer's labelled detail rows (MGGL-C-006.1, MGGL-C-066, MGGL-C-109): each row is a `mggl.viewer.` label key
// and the item's value as the record gives it, in the spec's order; a row with no value is left out, and an item with
// no chat shows its origin on the Source row instead of a Chat row. ViewerDetails formats the values for the locale.
// Pure.
import type { GalleryItemAnswer } from '@contract/media-gallery'
import { isDeletedItem, kindOf } from './gallery-list'

export interface ItemSize {
  width: number
  height: number
}

export interface WorkflowName {
  name: string
  version: string
}

/** The origin label's key, and `device` when the item was forwarded. */
export interface OriginValue {
  key: string
  device?: string
}

/** One labelled row: the type and mode as their string keys, the prompt, negative prompt and chat title as text, the
 *  size, workflow and origin as records, and length, seed, steps, created time (epoch ms) and file size as numbers. */
export type ViewerRow =
  | { labelKey: 'mggl.viewer.type' | 'mggl.viewer.mode' | 'mggl.viewer.prompt' | 'mggl.viewer.negative_prompt' | 'mggl.viewer.chat'; value: string }
  | { labelKey: 'mggl.viewer.size'; value: ItemSize }
  | { labelKey: 'mggl.viewer.length' | 'mggl.viewer.seed' | 'mggl.viewer.steps' | 'mggl.viewer.created' | 'mggl.viewer.file_size'; value: number }
  | { labelKey: 'mggl.viewer.workflow'; value: WorkflowName }
  | { labelKey: 'mggl.viewer.origin'; value: OriginValue }

/** A row whose value the record may lack. */
type MaybeRow = { [Row in ViewerRow as Row['labelKey']]: { labelKey: Row['labelKey']; value: Row['value'] | null } }[ViewerRow['labelKey']]

export function viewerRows(item: GalleryItemAnswer): ViewerRow[] {
  const rows: MaybeRow[] = [
    { labelKey: 'mggl.viewer.type', value: `mggl.type.${kindOf(item)}` },
    { labelKey: 'mggl.viewer.mode', value: item.mode === null ? null : `mggl.mode.${item.mode}` },
    { labelKey: 'mggl.viewer.prompt', value: item.prompt },
    { labelKey: 'mggl.viewer.negative_prompt', value: resolvedText(item, 'negative_prompt') },
    { labelKey: 'mggl.viewer.size', value: sizeOf(item) },
    { labelKey: 'mggl.viewer.length', value: kindOf(item) === 'video' ? item.duration_s : null },
    { labelKey: 'mggl.viewer.seed', value: resolvedNumber(item, 'seed') },
    { labelKey: 'mggl.viewer.steps', value: resolvedNumber(item, 'steps') },
    { labelKey: 'mggl.viewer.workflow', value: item.workflow },
    whereFrom(item),
    { labelKey: 'mggl.viewer.created', value: item.created_at },
    { labelKey: 'mggl.viewer.file_size', value: item.bytes },
  ]
  return rows.filter((row): row is ViewerRow => row.value !== null)
}

function sizeOf(item: GalleryItemAnswer): ItemSize | null {
  return item.width === null || item.height === null ? null : { width: item.width, height: item.height }
}

function resolvedNumber(item: GalleryItemAnswer, field: string): number | null {
  const value = item.resolved?.[field]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function resolvedText(item: GalleryItemAnswer, field: string): string | null {
  const value = item.resolved?.[field]
  return typeof value === 'string' && value !== '' ? value : null
}

/** The chat row while the item has a chat, else the Source row with its origin label. */
function whereFrom(item: GalleryItemAnswer): MaybeRow {
  if (isDeletedItem(item)) return { labelKey: 'mggl.viewer.origin', value: null }
  if (item.chat !== null) return { labelKey: 'mggl.viewer.chat', value: item.chat.title }
  if (item.origin_label === null) return { labelKey: 'mggl.viewer.origin', value: null }
  return { labelKey: 'mggl.viewer.origin', value: { key: item.origin_label.origin_key, ...item.origin_label.origin_params } }
}
