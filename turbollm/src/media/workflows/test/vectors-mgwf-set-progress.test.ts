// mgwf_set_progress over the planned domain/set-progress.ts: a mode's set percent from its files' received bytes,
// never decreasing when a file restarts from zero.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { loadMgwfVectors, mgwfCaseCriteria, mgwfVectorTestName } from './test-support/mgwf-spec'

type CreateSetProgress = (totals: Record<string, number>) => { report(file: string, received: number): number }

interface VectorRequest {
  totals: Record<string, number>
  reports: { file: string; received: number }[]
}

const vectors = loadMgwfVectors<VectorRequest, { percents: number[] }>('mgwf_set_progress')

for (const entry of vectors.cases) {
  test(mgwfVectorTestName(vectors, entry), async () => {
    const createSetProgress = await seamFunction<CreateSetProgress>('media/workflows/domain/set-progress.ts', 'createSetProgress', mgwfCaseCriteria(vectors, entry))
    const progress = createSetProgress(entry.input.totals)
    const percents = entry.input.reports.map(({ file, received }) => progress.report(file, received))
    assert.deepEqual({ percents }, entry.expect)
  })
}
