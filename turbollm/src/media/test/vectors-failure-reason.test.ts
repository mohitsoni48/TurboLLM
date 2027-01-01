// mgen_failure_reason over the planned domain/failure-reason.ts: one category, one reason key, detail cut to the cap.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from './test-support/seam'
import { caseCriteria, type VectorText, vectorTestName, vectorText } from './test-support/vector-cases'
import { loadVectors, specStrings } from './test-support/vectors'

type FailureReason = (category: string, detail: string | null) => { reasonKey: string; detail: string | null }

const vectors = loadVectors<{ category: string; detail?: VectorText }, { reason_key: string; detail_chars: number | null }>(
  'mgen_failure_reason',
)

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const failureReason = await seamFunction<FailureReason>('media/domain/failure-reason.ts', 'failureReason', caseCriteria(vectors, entry))
    const detail = entry.input.detail === undefined ? null : vectorText(entry.input.detail)

    const reason = failureReason(entry.input.category, detail)

    assert.deepEqual({ reason_key: reason.reasonKey, detail_chars: reason.detail?.length ?? null }, entry.expect)
    assert.ok(reason.reasonKey in specStrings(), `string:${reason.reasonKey} is in common.md's Strings table`)
    if (reason.detail !== null && detail !== null) assert.ok(detail.startsWith(reason.detail), 'the kept detail is the start of the backend text')
  })
}
