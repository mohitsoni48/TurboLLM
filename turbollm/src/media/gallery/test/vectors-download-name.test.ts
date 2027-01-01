// The download file name (plan section 2, domain/download-name.ts): `turbollm-{mode}-{yyyyMMdd-HHmmss}-{id8}.{ext}` from the
// record only, in the page's local time (SF-5), the extension from the content type; never prompt text or a backend name.
// Each case calls the planned pure function with the vector's input and compares its answer with the vector's expect.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { galleryCaseCriteria, galleryVectorTestName, loadGalleryVectors } from './test-support/gallery-vectors'

const vectors = loadGalleryVectors('mggl_download_name')

for (const entry of vectors.cases) {
  test(galleryVectorTestName(vectors, entry), async () => {
    const fn = await seamFunction<(input: unknown) => unknown>('media/gallery/domain/download-name.ts', 'downloadName', galleryCaseCriteria(vectors, entry))
    assert.equal(fn(entry.input), (entry.expect as { name: string }).name)
  })
}
