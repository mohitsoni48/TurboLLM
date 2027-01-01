// mgch_result_frame over the planned web/src/media/chat/result-frame.ts (plan section 2): the frame of a done result
// keeps the media's own ratio and is scaled down, never up, to `value:mgch.result.max_height_px` by `resultFrame`; the
// column bound is applied in CSS (`min(100%, <frame width>px)`), so the shown width is the smaller of the frame's
// largest width and the column, and the height follows the ratio. Compared to one decimal, as the vector is.
import { describe, expect, it } from 'vitest'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from '../../test/mgch-spec'

/** `value:mgch.result.max_height_px` of common.md's Values table. */
const MAX_HEIGHT_PX = 512

interface Frame {
  width: number
  aspectRatio: number
}

type ResultFrameModule = {
  resultFrame?: (media: { width: number; height: number }, maxHeightPx: number) => Frame
  MGCH_RESULT_MAX_HEIGHT_PX?: number
}

const PLANNED_MODULES = import.meta.glob<ResultFrameModule>('./result-frame.ts')
const vectors = loadChatVectors<{ media: { width: number; height: number }; column_px: number }, { width: number; height: number }>('mgch_result_frame')

async function plannedSeam(criteria: string): Promise<Required<ResultFrameModule>> {
  const load = PLANNED_MODULES['./result-frame.ts']
  expect(load, `${criteria}: the planned seam web/src/media/chat/result-frame.ts is missing`).toBeDefined()
  const seam = await load()
  expect(seam.resultFrame, `${criteria}: result-frame.ts has no exported function resultFrame`).toBeTypeOf('function')
  return seam as Required<ResultFrameModule>
}

const oneDecimal = (value: number) => Math.round(value * 10) / 10

describe('mgch_result_frame (web)', () => {
  it('MGCH-C-093.1 MGCH-C-093.2 the shown height bound is value:mgch.result.max_height_px', async () => {
    const seam = await plannedSeam('MGCH-C-093.1 MGCH-C-093.2')

    expect(seam.MGCH_RESULT_MAX_HEIGHT_PX).toBe(MAX_HEIGHT_PX)
  })

  for (const entry of vectors.cases) {
    it(chatVectorTestName(vectors, entry), async () => {
      const seam = await plannedSeam(chatCaseCriteria(vectors, entry))
      const { media, column_px: columnPx } = entry.input

      const frame = seam.resultFrame(media, MAX_HEIGHT_PX)
      const shownWidth = Math.min(columnPx, frame.width)

      expect(frame.aspectRatio).toBeCloseTo(media.width / media.height, 6)
      expect({ width: oneDecimal(shownWidth), height: oneDecimal(shownWidth / frame.aspectRatio) }).toEqual(entry.expect)
    })
  }
})
