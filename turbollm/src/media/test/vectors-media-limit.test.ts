// mgen_media_limit over the planned domain/media-limit.ts: one per-file cap for backend outputs and registered files.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from './test-support/seam'
import { caseCriteria, vectorTestName } from './test-support/vector-cases'
import { loadVectors } from './test-support/vectors'

type MediaSizeVerdict = { accepted: boolean; failure: null | 'output_too_large' | 'refused' }
type CheckMediaSize = (purpose: 'output' | 'register', bytes: number) => MediaSizeVerdict

const vectors = loadVectors<{ purpose: 'output' | 'register'; bytes: number }, MediaSizeVerdict>('mgen_media_limit')

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const checkMediaSize = await seamFunction<CheckMediaSize>('media/domain/media-limit.ts', 'checkMediaSize', caseCriteria(vectors, entry))

    assert.deepEqual(checkMediaSize(entry.input.purpose, entry.input.bytes), entry.expect)
  })
}
