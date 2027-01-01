// The workspace mode control lays out its work segments and Media in one row of equal widths, with text
// classification as a full-width row below, or alone during a takeover; when any label does not fit its share, every
// segment shows its icon only (MGGL-W-001.5 to MGGL-W-001.9, MGGL-C-111). Vector mggl_mode_row against
// mode-row-layout.ts (plan section 2, new modules). MGGL-A-008.1 (case mr-009) is Android's and runs here only as a
// case of the shared rule, under the engineering criterion.
//
// Interface this test fixes for the implementer:
//   modeRowLayout({ innerWidth, segments, textClassification, labelNeeds })
//     => { mode: string; width: number; labelShown: boolean }[][]   (rows, top to bottom)
// `segments` are the work modes before Media ('chat', 'code', 'routines'); Media is appended by the layout;
// `textClassification` is 'none' | 'present' | 'takeover'; the text classification segment's mode is
// 'text_classification'; `labelNeeds` maps a mode to the width its icon, gap and whole label need.
import { describe, expect, it } from 'vitest'
import { galleryVectorName, loadGalleryVectors } from '../test/mggl-vectors'
import { modeRowLayout } from './mode-row-layout'

interface RowInput {
  inner_width: number
  segments: string[]
  text_classification: 'none' | 'present' | 'takeover'
  label_needs: Record<string, number>
}

interface Segment {
  mode: string
  width: number
  label_shown: boolean
}

const vectors = loadGalleryVectors<RowInput, { rows: Segment[][] }>('mggl_mode_row')

describe('mggl_mode_row', () => {
  for (const entry of vectors.cases) {
    it(galleryVectorName(vectors, entry), () => {
      const rows = modeRowLayout({
        innerWidth: entry.input.inner_width,
        segments: entry.input.segments,
        textClassification: entry.input.text_classification,
        labelNeeds: entry.input.label_needs,
      })
      const laid: { mode: string; width: number; labelShown: boolean }[][] = rows
      expect(laid.map((row) => row.map(({ mode, labelShown }) => ({ mode, labelShown })))).toEqual(
        entry.expect.rows.map((row) => row.map(({ mode, label_shown }) => ({ mode, labelShown: label_shown }))),
      )
      for (const [r, row] of entry.expect.rows.entries()) {
        for (const [s, segment] of row.entries()) {
          expect(laid[r][s].width).toBeCloseTo(segment.width, 1)
        }
      }
    })
  }
})
