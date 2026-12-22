// A forwarding device's import whose media the host cannot store (plan section 2, domain/import-refusal.ts): the dialog by
// refusal category, its choices, and the items already registered on the host to delete there.
// Each case calls the planned pure function with the vector's input and compares its answer with the vector's expect.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { galleryCaseCriteria, galleryVectorTestName, loadGalleryVectors } from './test-support/gallery-vectors'

const vectors = loadGalleryVectors('mggl_import_refusal')

for (const entry of vectors.cases) {
  test(galleryVectorTestName(vectors, entry), async () => {
    const fn = await seamFunction<(input: unknown) => unknown>('media/gallery/domain/import-refusal.ts', 'importRefusal', galleryCaseCriteria(vectors, entry))
    assert.deepEqual(fn(entry.input), entry.expect)
  })
}
