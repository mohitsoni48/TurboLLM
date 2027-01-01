// The listing judge of the media generation checks (tools/reference/mgen_listing_judge.py, vector file
// mgen_listing_judge), ported so every listing a store test reads is judged the same way: newest first, complete, no
// duplicate, only items matching the filter, never a deleted item. The chat filter selects the items any message of
// that chat references (`chats`, the referencing chats the test recorded), whatever chat they were made in.
import assert from 'node:assert/strict'

export interface JudgedItem {
  id: string
  created_ms: number
  type: string
  origin: string
  chats?: string[]
  deleted?: boolean
}

export interface ListingFilter {
  type?: string
  origin?: string
  chat?: string
}

export interface Listing {
  items: JudgedItem[]
  filter: ListingFilter
  pages: string[][]
}

export type Violation = 'order' | 'duplicate' | 'missing' | 'foreign'

export interface Verdict {
  verdict: 'pass' | 'fail'
  violations: Violation[]
}

/** The judge's verdict on the pages of one listing. */
export function judgeListing(listing: Listing): Verdict {
  const items = new Map(listing.items.map((item) => [item.id, item]))
  const wanted = new Set(listing.items.filter((item) => matches(item, listing.filter)).map((item) => item.id))
  const listed = listing.pages.flat()
  const violations = new Set<Violation>()
  if (listed.length !== new Set(listed).size) violations.add('duplicate')
  if ([...wanted].some((id) => !listed.includes(id))) violations.add('missing')
  if (listed.some((id) => !wanted.has(id))) violations.add('foreign')
  const created = listed.flatMap((id) => {
    const item = items.get(id)
    return item ? [item.created_ms] : []
  })
  if (created.some((later, index) => index > 0 && later > created[index - 1])) violations.add('order')
  const sorted = [...violations].sort()
  return { verdict: sorted.length > 0 ? 'fail' : 'pass', violations: sorted }
}

/** Fails the test, naming `what` and the violations, unless the judge passes the listing. */
export function assertListingPasses(listing: Listing, what: string): void {
  const verdict = judgeListing(listing)
  assert.deepEqual(verdict, { verdict: 'pass', violations: [] }, `${what}: the listing judge found ${verdict.violations.join(', ')}`)
}

function matches(item: JudgedItem, filter: ListingFilter): boolean {
  if (item.deleted === true) return false
  return Object.entries(filter).every(([field, value]) => matchesField(item, field as keyof ListingFilter, value))
}

function matchesField(item: JudgedItem, field: keyof ListingFilter, value: string | undefined): boolean {
  if (field === 'chat') return (item.chats ?? []).includes(value ?? '')
  return item[field] === value
}
