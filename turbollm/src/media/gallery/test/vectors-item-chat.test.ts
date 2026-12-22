// The item's chat (plan section 2, domain/item-chat.ts): the origin message's chat while it exists, else the most recently
// updated referencing chat, and where Open in chat goes; API and forwarded items on the media host have none and an
// origin label instead.
// Each case calls the planned pure function with the vector's input and compares its answer with the vector's expect.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { galleryCaseCriteria, galleryVectorTestName, loadGalleryVectors } from './test-support/gallery-vectors'

const vectors = loadGalleryVectors('mggl_item_chat')

for (const entry of vectors.cases) {
  test(galleryVectorTestName(vectors, entry), async () => {
    const fn = await seamFunction<(input: unknown) => unknown>('media/gallery/domain/item-chat.ts', 'itemChat', galleryCaseCriteria(vectors, entry))
    assert.deepEqual(fn(entry.input), entry.expect)
  })
}
