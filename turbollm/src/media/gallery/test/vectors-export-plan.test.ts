// Whether a with-media export may start and what its dialog counts (plan section 2, domain/export-plan.ts): items the shown
// branch references, done and not deleted, checked against the import limits.
// Each case calls the planned pure function with the vector's input and compares its answer with the vector's expect.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { galleryCaseCriteria, galleryVectorTestName, loadGalleryVectors } from './test-support/gallery-vectors'

const vectors = loadGalleryVectors('mggl_export_plan')

for (const entry of vectors.cases) {
  test(galleryVectorTestName(vectors, entry), async () => {
    const fn = await seamFunction<(input: unknown) => unknown>('media/gallery/domain/export-plan.ts', 'exportPlan', galleryCaseCriteria(vectors, entry))
    assert.deepEqual(fn(entry.input), entry.expect)
  })
}
