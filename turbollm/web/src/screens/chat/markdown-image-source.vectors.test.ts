// mgch_markdown_image over the planned web/src/screens/chat/markdown-image-source.ts (plan section 2): only an absolute
// http or https URL may become an image in a chat reply (MGCH-C-095, MGCH-C-112); every other source is shown as its
// alt text, or nothing for an empty alt, and loads nothing. The rendering half is MessageBubble.markdown-image.test.tsx.
import { describe, expect, it } from 'vitest'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from '../../test/mgch-spec'

type SourceModule = { isLoadableImageSource?: (src: string) => boolean }

const PLANNED_MODULES = import.meta.glob<SourceModule>('./markdown-image-source.ts')
const vectors = loadChatVectors<{ src: string; alt: string }, { render: 'image' | 'alt_text' | 'nothing'; text: string | null; loads: boolean }>('mgch_markdown_image')

async function plannedSeam(criteria: string): Promise<(src: string) => boolean> {
  const load = PLANNED_MODULES['./markdown-image-source.ts']
  expect(load, `${criteria}: the planned seam web/src/screens/chat/markdown-image-source.ts is missing`).toBeDefined()
  const { isLoadableImageSource } = await load()
  expect(isLoadableImageSource, `${criteria}: markdown-image-source.ts has no exported function isLoadableImageSource`).toBeTypeOf('function')
  return isLoadableImageSource as (src: string) => boolean
}

describe('mgch_markdown_image (web)', () => {
  for (const entry of vectors.cases) {
    it(chatVectorTestName(vectors, entry), async () => {
      const isLoadableImageSource = await plannedSeam(chatCaseCriteria(vectors, entry))

      expect(isLoadableImageSource(entry.input.src)).toBe(entry.expect.loads)
    })
  }
})
