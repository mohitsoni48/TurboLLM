// The test-side layout judges (mggl-layout-judges.ts) agree with their reference vectors, so a layout check's verdict
// is the reference's. Test infrastructure: these pass before and after the implementation.
import { describe, expect, it } from 'vitest'
import { type Box, containFit, contrast, fitJudge, type Size, toolbarSplit } from './mggl-layout-judges'
import { galleryVectorName, loadGalleryVectors } from './mggl-vectors'

const containVectors = loadGalleryVectors<{ area: Size; item: Size }, { drawn: Box }>('mggl_contain_fit')
const fitVectors = loadGalleryVectors<
  { surface: 'tile' | 'viewer'; area: Box; drawn: Box; item: Size },
  { whole: boolean; undistorted: boolean; largest_bar: number; passes: boolean }
>('mggl_fit_judge')
const toolbarVectors = loadGalleryVectors<
  { inner_width: number; gap: number; button_width: number; search_min_width: number },
  { shown: string[]; more: string[]; search: { left: number; width: number } }
>('mggl_list_toolbar')
const contrastVectors = loadGalleryVectors<{ icon: string; behind: string }, { ratio: number; passes: boolean }>('mggl_contrast')

describe('test-side judges', () => {
  for (const entry of containVectors.cases) {
    it(`judge ${galleryVectorName(containVectors, entry)}`, () => {
      expect(containFit(entry.input.area, entry.input.item)).toEqual(entry.expect.drawn)
    })
  }
  for (const entry of fitVectors.cases) {
    it(`judge ${galleryVectorName(fitVectors, entry)}`, () => {
      const { surface, area, drawn, item } = entry.input
      const verdict = fitJudge(surface, area, drawn, item)
      expect(verdict).toEqual({ whole: entry.expect.whole, undistorted: entry.expect.undistorted, largestBar: entry.expect.largest_bar, passes: entry.expect.passes })
    })
  }
  for (const entry of toolbarVectors.cases) {
    it(`judge ${galleryVectorName(toolbarVectors, entry)}`, () => {
      const { inner_width, gap, button_width, search_min_width } = entry.input
      expect(toolbarSplit(inner_width, gap, button_width, search_min_width)).toEqual(entry.expect)
    })
  }
  for (const entry of contrastVectors.cases) {
    it(`judge ${galleryVectorName(contrastVectors, entry)}`, () => {
      expect(contrast(entry.input.icon, entry.input.behind)).toEqual(entry.expect)
    })
  }
})
