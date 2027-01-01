// The video list (MGAP-C-043, MGAP-C-046): API videos not deleted, newest first by creation time then ID, or oldest
// first with `order=asc`, paged by `after` and `limit`. Who sees a video is the parent's rule asked for own records
// only (MSTI-C-105): a remote credential sees only the videos it created.
import { type MediaCredential, maySee } from '../../domain/access'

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

/** The caller as the parent's access rule reads it: this computer and an ungranted key act as the owner. */
function readerOf(caller: VideoListCaller): MediaCredential {
  return { kind: caller.kind === 'remote' ? 'remote' : 'owner', grant: null, identity: caller.identity }
}

/** One page of the videos `caller` may see. */
export function listVideos(
  records: readonly VideoRecordView[],
  caller: VideoListCaller,
  query: { limit?: string; after?: string; order?: string },
): VideoListAnswer {
  const reader = readerOf(caller)
  const visible = records.filter((r) => r.origin === 'api' && !r.deleted && maySee(reader, r.creator, 'own_records'))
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
