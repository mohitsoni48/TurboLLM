// vector:mgap_video_list through the planned pure seam `media/api/domain/video-list.ts` listVideos (plan section 2).
// A record is handed over as the vector states it: `{ id, created, origin, creator, deleted }` (the plan's
// VideoRecordView, whose fields it does not spell out; listed for the implementer in the report). The vector's caller
// kind `ungranted_key` is the plan's `ungranted`.
import assert from 'node:assert/strict'
import test from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { loadApiVectors, vectorTestName } from './test-support/jobs-api'

interface VideoRecordView {
  id: string
  created: number
  origin: string
  creator: string
  deleted: boolean
}

interface ListInput {
  generate?: { count: number; creator: string }
  records?: VideoRecordView[]
  caller: { kind: string; identity: string }
  query?: { limit?: number | string; after?: string; order?: string }
}

interface ListAnswer {
  object: string
  data: string[]
  first_id: string | null
  last_id: string | null
  has_more: boolean
}

type ListVideos = (
  records: VideoRecordView[],
  caller: { kind: 'loopback' | 'ungranted' | 'remote'; identity: string },
  query: { limit?: string; after?: string; order?: string },
) => ListAnswer

const vectors = loadApiVectors<ListInput, ListAnswer>('mgap_video_list')

/** Generated videos v001.. created at 1001.., so a higher number is newer (the vector file's description). */
function recordsOf(input: ListInput): VideoRecordView[] {
  if (input.records) return input.records
  const { count, creator } = input.generate as { count: number; creator: string }
  return Array.from({ length: count }, (_, index) => ({
    id: `v${String(index + 1).padStart(3, '0')}`,
    created: 1001 + index,
    origin: 'api',
    creator,
    deleted: false,
  }))
}

function queryOf(input: ListInput): { limit?: string; after?: string; order?: string } {
  const query = input.query ?? {}
  return Object.fromEntries(Object.entries(query).map(([name, value]) => [name, String(value)]))
}

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry, 'MGAP-C-043'), async () => {
    const listVideos = await seamFunction<ListVideos>('media/api/domain/video-list.ts', 'listVideos', 'MGAP-C-105')
    const kind = entry.input.caller.kind === 'ungranted_key' ? 'ungranted' : entry.input.caller.kind
    const records = recordsOf(entry.input)
    const shuffled = [...records].reverse()
    const answer = listVideos(shuffled, { kind: kind as 'loopback', identity: entry.input.caller.identity }, queryOf(entry.input))
    assert.deepEqual(answer, entry.expect)
  })
}
