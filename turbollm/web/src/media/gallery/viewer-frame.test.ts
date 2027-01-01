// The viewer sizes its media area from the item's width and height (MGGL-C-067, MGGL-C-111): its width is capped at
// the item scaled to the height the viewer offers, its shape is the item's, and the column bound stays in CSS
// (`min(100%, cap)`). viewer-frame.ts (plan section 2, new modules) judged by the test-side mggl_fit_judge: the area
// it gives, with the item drawn inside it by contain, leaves no bar wider than `value:mggl.viewer.max_bar_px`.
// The real browser run of flow:mggl-viewer-fit is e2e/mggl/mggl-viewer-fit.e2e.ts.
//
// Interface this test fixes for the implementer:
//   viewerFrame(size: { width: number; height: number }, maxHeightPx: number) => { widthCapPx: number; aspectRatio: number }
// `aspectRatio` is width / height; `widthCapPx` is width × min(1, maxHeightPx / height).
import { describe, expect, it } from 'vitest'
import { containFit, fitJudge } from '../../test/mggl-layout-judges'
import { viewerFrame } from './viewer-frame'

/** The media area a frame gives in a column `columnWidth` wide: `width: min(100%, cap)`, `aspect-ratio`. */
function areaIn(columnWidth: number, frame: { widthCapPx: number; aspectRatio: number }) {
  const width = Math.min(columnWidth, frame.widthCapPx)
  return { x: 0, y: 0, width, height: width / frame.aspectRatio }
}

const BAND_ITEMS = [
  { width: 1024, height: 1024 },
  { width: 1280, height: 720 },
  { width: 768, height: 1344 },
  { width: 2048, height: 1024 },
]

describe('the viewer frame', () => {
  it('MGGL-C-067.1 MGGL-C-111 a 1024 by 1024 image in a 1440 by 900 viewer gets a square area no wider than the height allows', () => {
    const frame = viewerFrame({ width: 1024, height: 1024 }, 760)
    expect(frame.widthCapPx).toBeCloseTo(760, 1)
    expect(frame.aspectRatio).toBeCloseTo(1, 5)
  })

  it('MGGL-C-067.2 MGGL-C-111 a 1280 by 720 video and a 768 by 1344 image keep their own shape and height bound', () => {
    expect(viewerFrame({ width: 1280, height: 720 }, 760)).toEqual({ widthCapPx: 1280, aspectRatio: 1280 / 720 })
    const portrait = viewerFrame({ width: 768, height: 1344 }, 760)
    expect(portrait.widthCapPx).toBeCloseTo((768 * 760) / 1344, 1)
    expect(portrait.aspectRatio).toBeCloseTo(768 / 1344, 5)
  })

  it('MGGL-C-067.3 MGGL-C-111 at every column width the item drawn in the area is whole, undistorted and leaves no bar over the limit', () => {
    for (const item of BAND_ITEMS) {
      for (const columnWidth of [1100, 700, 340]) {
        const area = areaIn(columnWidth, viewerFrame(item, 760))
        const drawn = containFit(area, item)
        const verdict = fitJudge('viewer', area, { ...drawn, x: area.x + drawn.x, y: area.y + drawn.y }, item)
        expect(verdict.passes, `${item.width}x${item.height} in ${columnWidth}`).toBe(true)
        expect(area.height).toBeLessThanOrEqual(760 + 0.5)
      }
    }
  })
})
