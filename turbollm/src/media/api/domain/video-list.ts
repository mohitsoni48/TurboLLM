// The video list (MGAP-C-043, MGAP-C-046): API videos not deleted, newest first by creation time then ID, or oldest
// first with `order=asc`, paged by `after` and `limit`. A remote credential sees only the videos it created.

export interface VideoRecordView {
  id: string
  created: number
  origin: string
  creator: string
  deleted: boolean
}

export interface VideoListCaller {
  kind: 'loopback' | 'ungranted' | 'remote'
  identity: string
}

export interface VideoListAnswer {
  object: 'list'
  data: string[]
  first_id: string | null
  last_id: string | null
  has_more: boolean
}

export const VIDEO_LIST_LIMIT = { default: 20, max: 100 } as const

function limitOf(raw: string | undefined): number {
  const n = raw === undefined ? Number.NaN : Number.parseInt(raw, 10)
  if (!Number.isFinite(n) || n < 1) return VIDEO_LIST_LIMIT.default
  return Math.min(n, VIDEO_LIST_LIMIT.max)
}

function newestFirst(a: VideoRecordView, b: VideoRecordView): number {
  if (a.created !== b.created) return b.created - a.created
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
}

/** One page of the videos `caller` may see. */
export function listVideos(
  records: readonly VideoRecordView[],
  caller: VideoListCaller,
  query: { limit?: string; after?: string; order?: string },
): VideoListAnswer {
  const visible = records.filter((r) => r.origin === 'api' && !r.deleted && (caller.kind !== 'remote' || r.creator === caller.identity))
  const sorted = [...visible].sort(newestFirst)
  if (query.order === 'asc') sorted.reverse()
  const start = query.after === undefined ? 0 : sorted.findIndex((r) => r.id === query.after) + 1
  const limit = limitOf(query.limit)
  const page = sorted.slice(start, start + limit).map((r) => r.id)
  return {
    object: 'list',
    data: page,
    first_id: page[0] ?? null,
    last_id: page.at(-1) ?? null,
    has_more: start + limit < sorted.length,
  }
}
