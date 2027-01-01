// The two judge vectors of the media generation parent, ported line by line from tools/reference/mgen_preview_judge.py
// and tools/reference/mgen_listing_judge.py. The flows feed captured logs to these judges; each judge's own vector
// cases fix what pass and fail mean (vectors-preview-judge.test.ts, vectors-listing-judge.test.ts).
import { MGEN_VALUES } from './vectors'

export interface JudgeVerdict {
  verdict: 'pass' | 'fail'
  violations: string[]
}

export interface PreviewEntry {
  frame: number
  at_ms: number
}

export interface PreviewLog {
  arrived: PreviewEntry[]
  delivered: PreviewEntry[]
}

const WINDOW_MS = 1000

/** Judges one subscriber's preview delivery log (MGEN-C-042): rate, stale, unknown and duplicate violations. */
export function judgePreviewLog(log: PreviewLog): JudgeVerdict {
  const arrivals = new Map(log.arrived.map((entry) => [entry.frame, entry.at_ms]))
  const delivered = [...log.delivered].sort((a, b) => a.at_ms - b.at_ms)
  const violations = new Set<string>()
  if (exceedsRate(delivered.map((entry) => entry.at_ms), MGEN_VALUES.previewMaxPerS)) violations.add('rate')
  const seen = new Set<number>()
  for (const entry of delivered) {
    for (const violation of deliveryViolations(entry, arrivals, seen)) violations.add(violation)
    seen.add(entry.frame)
  }
  return verdictOf(violations)
}

function exceedsRate(times: number[], maxPerWindow: number): boolean {
  return times.some((start) => times.filter((other) => start <= other && other < start + WINDOW_MS).length > maxPerWindow)
}

function deliveryViolations(entry: PreviewEntry, arrivals: Map<number, number>, seen: Set<number>): string[] {
  if (seen.has(entry.frame)) return ['duplicate']
  const arrivedAt = arrivals.get(entry.frame)
  if (arrivedAt === undefined || arrivedAt > entry.at_ms) return ['unknown']
  const arrivedBefore = [...arrivals.values()].filter((at) => at <= entry.at_ms)
  return Math.max(...arrivedBefore) === arrivedAt ? [] : ['stale']
}

export interface ListedItem {
  id: string
  created_ms: number
  type: string
  origin: string
  chats?: string[]
  deleted?: boolean
}

export interface Listing {
  items: ListedItem[]
  filter: { type?: string; origin?: string; chat?: string }
  pages: string[][]
}

/** Judges the pages of a media listing (MGEN-C-053, MGEN-C-054, MGEN-C-056): order, duplicate, missing, foreign. */
export function judgeListing(listing: Listing): JudgeVerdict {
  const items = new Map(listing.items.map((item) => [item.id, item]))
  const wanted = new Set(listing.items.filter((item) => matchesFilter(item, listing.filter)).map((item) => item.id))
  const listed = listing.pages.flat()
  const listedOnce = new Set(listed)
  const violations = new Set<string>()
  if (listed.length !== listedOnce.size) violations.add('duplicate')
  if ([...wanted].some((id) => !listedOnce.has(id))) violations.add('missing')
  if ([...listedOnce].some((id) => !wanted.has(id))) violations.add('foreign')
  const created = listed.flatMap((id) => {
    const item = items.get(id)
    return item ? [item.created_ms] : []
  })
  if (created.some((earlier, index) => index + 1 < created.length && created[index + 1] > earlier)) violations.add('order')
  return verdictOf(violations)
}

function matchesFilter(item: ListedItem, filter: Listing['filter']): boolean {
  if (item.deleted) return false
  return Object.entries(filter).every(([field, value]) =>
    field === 'chat' ? (item.chats ?? []).includes(value) : item[field as 'type' | 'origin'] === value,
  )
}

function verdictOf(violations: Set<string>): JudgeVerdict {
  return { verdict: violations.size > 0 ? 'fail' : 'pass', violations: [...violations].sort() }
}
