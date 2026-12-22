// Bounds and checks on an untrusted with-media export (plan section 2, domain/import-check.ts): whole-file refusals and
// per-entry outcomes.
// Each case calls the planned pure function with the vector's input and compares its answer with the vector's expect.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { galleryCaseCriteria, galleryVectorTestName, loadGalleryVectors } from './test-support/gallery-vectors'

const vectors = loadGalleryVectors('mggl_import_check')

for (const entry of vectors.cases) {
  test(galleryVectorTestName(vectors, entry), async () => {
    const fn = await seamFunction<(input: unknown) => unknown>('media/gallery/domain/import-check.ts', 'importCheck', galleryCaseCriteria(vectors, entry))
    assert.deepEqual(fn(entry.input), entry.expect)
  })
}
