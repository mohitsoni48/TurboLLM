// mgwf_download_plan over the planned domain/download-plan.ts: what each accepted confirmation starts, skipping
// present and already targeted files, ignoring a repeated key, and the disk rule on the set plus every unfinished
// download on the disk.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { loadMgwfVectors, mgwfCaseCriteria, mgwfVectorTestName } from './test-support/mgwf-spec'

type DownloadState = 'queued' | 'downloading' | 'paused' | 'failed_partial'

interface UnfinishedDownload {
  dest: string
  remaining: number
  state: DownloadState
}

interface VectorFile {
  name: string
  folder_kind: string
  bytes: number
}

interface DownloadPlanRequest {
  freeBytes: number
  present: string[]
  unfinished: UnfinishedDownload[]
  confirmations: { key: string; files: { name: string; folderKind: string; bytes: number }[] }[]
}

type ConfirmationResult = { started: string[] } | { started: []; repeat: true } | { started: []; refused: 'insufficient_disk' }

type PlanDownloads = (request: DownloadPlanRequest) => { results: ConfirmationResult[] }

interface VectorRequest {
  free_bytes: number
  present: string[]
  unfinished: UnfinishedDownload[]
  confirmations: { key: string; files: VectorFile[] }[]
}

const vectors = loadMgwfVectors<VectorRequest, { results: ConfirmationResult[] }>('mgwf_download_plan')

function requestOf(input: VectorRequest): DownloadPlanRequest {
  return {
    freeBytes: input.free_bytes,
    present: input.present,
    unfinished: input.unfinished,
    confirmations: input.confirmations.map(({ key, files }) => ({
      key,
      files: files.map((file) => ({ name: file.name, folderKind: file.folder_kind, bytes: file.bytes })),
    })),
  }
}

for (const entry of vectors.cases) {
  test(mgwfVectorTestName(vectors, entry), async () => {
    const planDownloads = await seamFunction<PlanDownloads>('media/workflows/domain/download-plan.ts', 'planDownloads', mgwfCaseCriteria(vectors, entry))
    assert.deepEqual(planDownloads(requestOf(entry.input)), entry.expect)
  })
}
