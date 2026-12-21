// mgen_listing_judge: the judge's own cases fix what pass and fail mean. The judge has no domain counterpart; the
// store flows feed it the pages they read.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { vectorTestName } from './test-support/vector-cases'
import { loadVectors } from './test-support/vectors'
import { type JudgeVerdict, judgeListing, type Listing } from './test-support/vectors-judges'

const vectors = loadVectors<Listing, JudgeVerdict>('mgen_listing_judge')

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry, 'judge self-check'), () => {
    assert.deepEqual(judgeListing(entry.input), entry.expect)
  })
}
