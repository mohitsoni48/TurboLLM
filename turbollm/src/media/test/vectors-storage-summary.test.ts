// mgen_storage_summary over the planned domain/storage-summary.ts: items the caller may read and not deleted, counted
// in total and per media type.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from './test-support/seam'
import { caseCriteria, vectorTestName } from './test-support/vector-cases'
import { loadVectors } from './test-support/vectors'

interface Caller {
  kind: 'owner' | 'remote' | 'link'
  identity: string
}

interface StoredItem {
  type: 'image' | 'video'
  bytes: number
  identity: string
  deleted: boolean
}

interface Tally {
  count: number
  bytes: number
}

interface StorageSummary {
  total: Tally
  image: Tally
  video: Tally
}

type SummariseStorage = (caller: Caller, items: StoredItem[]) => StorageSummary

const vectors = loadVectors<{ caller: Caller; items: StoredItem[] }, StorageSummary>('mgen_storage_summary')

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const storageSummary = await seamFunction<SummariseStorage>('media/domain/storage-summary.ts', 'storageSummary', caseCriteria(vectors, entry))

    assert.deepEqual(storageSummary(entry.input.caller, entry.input.items), entry.expect)
  })
}
