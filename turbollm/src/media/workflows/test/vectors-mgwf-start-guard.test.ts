// mgwf_start_guard over the planned domain/start-guard.ts: a file starts, resumes or is retried only when free space
// covers the remaining bytes of every unfinished download on the disk times the margin; unreadable free space refuses.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { loadMgwfVectors, mgwfCaseCriteria, mgwfVectorTestName } from './test-support/mgwf-spec'

interface UnfinishedDownload {
  dest: string
  remaining: number
  state: 'queued' | 'downloading' | 'paused' | 'failed_partial'
}

type StartDecision = { proceeds: true } | { proceeds: false; message: 'mgwf.download.insufficient_disk' }

type MayStart = (request: { freeBytes: number | null; unfinished: UnfinishedDownload[]; file: string }) => StartDecision

interface VectorRequest {
  free_bytes: number
  unfinished: UnfinishedDownload[]
  file: string
}

const vectors = loadMgwfVectors<VectorRequest, StartDecision>('mgwf_start_guard')
const SEAM = 'media/workflows/domain/start-guard.ts'

for (const entry of vectors.cases) {
  test(mgwfVectorTestName(vectors, entry), async () => {
    const mayStart = await seamFunction<MayStart>(SEAM, 'mayStart', mgwfCaseCriteria(vectors, entry))
    const { free_bytes: freeBytes, unfinished, file } = entry.input
    assert.deepEqual(mayStart({ freeBytes, unfinished, file }), entry.expect)
  })
}

test('MGWF-C-022.4 SB-9 SF-30 unreadable free space refuses the start', async () => {
  const mayStart = await seamFunction<MayStart>(SEAM, 'mayStart', 'MGWF-C-022.4')
  const unfinished: UnfinishedDownload[] = [{ dest: 'checkpoints/mgwf_base_xl.safetensors', remaining: 1, state: 'queued' }]
  assert.deepEqual(mayStart({ freeBytes: null, unfinished, file: 'checkpoints/mgwf_base_xl.safetensors' }), {
    proceeds: false,
    message: 'mgwf.download.insufficient_disk',
  })
})
