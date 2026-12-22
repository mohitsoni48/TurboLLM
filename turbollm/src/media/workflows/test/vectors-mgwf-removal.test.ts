// mgwf_removal over the planned domain/removal.ts: when removal is offered, the recorded files it lists (still as
// downloaded) with their shared marks, the busy refusal, and the freed sum of the files actually deleted. The test
// plays the service: the user's answer and the files that vanish before deletion come from the vector.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { loadMgwfVectors, type Mode, mgwfCaseCriteria, mgwfVectorTestName } from './test-support/mgwf-spec'

interface RecordedFile {
  path: string
  bytes: number
  mtimeMs: number
  usedBy: Mode[]
}

interface ListedFile {
  path: string
  bytes: number
  sharedWith: Mode[]
}

interface RemovalRequest {
  mode: Mode
  comfyLocal: boolean
  setDownloading: boolean
  record: RecordedFile[]
  disk: Record<string, { bytes: number; mtimeMs: number }>
}

type RemovalOffer = (request: RemovalRequest) => { offered: false } | { offered: true; listed: ListedFile[]; total: number }
type IsRemovalBusy = (listed: ListedFile[], jobPaths: string[]) => boolean
type FreedBytes = (deleted: ListedFile[]) => number

interface VectorRequest {
  mode: Mode
  comfy_local: boolean
  set_downloading: boolean
  record: { path: string; bytes: number; mtime: number; used_by: Mode[] }[]
  disk: Record<string, { bytes: number; mtime: number }>
  job_paths: string[]
  accept: boolean
  vanish_before_delete: string[]
}

const vectors = loadMgwfVectors<VectorRequest, Record<string, unknown>>('mgwf_removal')
const SEAM = 'media/workflows/domain/removal.ts'

function requestOf(input: VectorRequest): RemovalRequest {
  return {
    mode: input.mode,
    comfyLocal: input.comfy_local,
    setDownloading: input.set_downloading,
    record: input.record.map((file) => ({ path: file.path, bytes: file.bytes, mtimeMs: file.mtime, usedBy: file.used_by })),
    disk: Object.fromEntries(Object.entries(input.disk).map(([path, file]) => [path, { bytes: file.bytes, mtimeMs: file.mtime }])),
  }
}

function outcome(input: VectorRequest, listed: ListedFile[], isBusy: IsRemovalBusy, freed: FreedBytes): Record<string, unknown> {
  if (!input.accept) return { result: 'declined', deleted: [], freed: 0 }
  if (isBusy(listed, input.job_paths)) return { result: 'busy', deleted: [], freed: 0 }
  const deleted = listed.filter((file) => !input.vanish_before_delete.includes(file.path))
  return { result: 'removed', deleted: deleted.map((file) => file.path), freed: freed(deleted) }
}

for (const entry of vectors.cases) {
  test(mgwfVectorTestName(vectors, entry), async () => {
    const criteria = mgwfCaseCriteria(vectors, entry)
    const removalOffer = await seamFunction<RemovalOffer>(SEAM, 'removalOffer', criteria)
    const isRemovalBusy = await seamFunction<IsRemovalBusy>(SEAM, 'isRemovalBusy', criteria)
    const freedBytes = await seamFunction<FreedBytes>(SEAM, 'freedBytes', criteria)
    const offer = removalOffer(requestOf(entry.input))
    if (!offer.offered) {
      assert.deepEqual(offer, entry.expect)
      return
    }
    const listed = offer.listed.map((file) => ({ path: file.path, bytes: file.bytes, shared_with: file.sharedWith }))
    const shown = { offered: true, listed, total: offer.total }
    assert.deepEqual({ ...shown, ...outcome(entry.input, offer.listed, isRemovalBusy, freedBytes) }, entry.expect)
  })
}
