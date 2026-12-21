// The storage summary (MGEN-C-058): items the caller may read and not deleted, counted in total and per media type.
import { maySee, type MediaCredential } from './access'

export interface Tally {
  count: number
  bytes: number
}

export interface StorageSummary {
  total: Tally
  image: Tally
  video: Tally
}

export interface SummarisedItem {
  type: 'image' | 'video'
  bytes: number
  identity: string
  deleted: boolean
}

export function emptySummary(): StorageSummary {
  return { total: { count: 0, bytes: 0 }, image: { count: 0, bytes: 0 }, video: { count: 0, bytes: 0 } }
}

export function storageSummary(caller: Pick<MediaCredential, 'kind' | 'identity'>, items: SummarisedItem[]): StorageSummary {
  const summary = emptySummary()
  const credential = { ...caller, grant: null }
  for (const item of items) {
    if (item.deleted || !maySee(credential, item.identity)) continue
    for (const tally of [summary.total, summary[item.type]]) {
      tally.count += 1
      tally.bytes += item.bytes
    }
  }
  return summary
}
