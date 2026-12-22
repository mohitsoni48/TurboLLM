// Whether a with-media export may start and what its dialog counts (MGGL-C-030, MGGL-C-031): the items the shown
// branch references, done and not deleted, held to the import limits so every export can be imported again (SF-6).
import { GALLERY_VALUES } from './gallery-values'

export interface PlannedItem {
  bytes: number
  job: string
  deleted: boolean
  shown_branch: boolean
}

export interface ExportPlanInput {
  items: PlannedItem[]
  archive_bytes: number | null
}

export interface ExportPlanAnswer {
  option: 'available' | 'no_media'
  files: number
  bytes: number
  entries: number
  decision: 'allowed' | 'not_applicable' | 'too_large'
  limits?: { bytes: number; entries: number }
}

/** Whether an item goes into the archive. */
export function isExported(item: PlannedItem): boolean {
  return item.job === 'done' && !item.deleted && item.shown_branch
}

export function exportPlan(input: ExportPlanInput): ExportPlanAnswer {
  const exported = input.items.filter(isExported)
  if (exported.length === 0) return { option: 'no_media', files: 0, bytes: 0, entries: 0, decision: 'not_applicable' }
  const files = exported.length
  const bytes = exported.reduce((sum, item) => sum + item.bytes, 0)
  const entries = files + 1
  const tooLarge = (input.archive_bytes ?? 0) > GALLERY_VALUES.importMaxBytes || entries > GALLERY_VALUES.importMaxEntries
  if (!tooLarge) return { option: 'available', files, bytes, entries, decision: 'allowed' }
  const limits = { bytes: GALLERY_VALUES.importMaxBytes, entries: GALLERY_VALUES.importMaxEntries }
  return { option: 'available', files, bytes, entries, decision: 'too_large', limits }
}
