// The client's blur decision (MGNB-C-103, MGNB-C-108) against every case of vector mgnb_blur_decision: blurred exactly
// when the setting is on, the verdict is not safe and neither the item nor its job is revealed; a preview frame is
// blurred as a whole while the setting is on unless its job is revealed. Drives the pure `blurDecision` of the seam
// plan (section 2, blur-decision.ts), which every blur wrapper renders from.
import { describe, expect, it } from 'vitest'
import { loadVectors, vectorTestName } from '../../test/mgnb-spec'
import { blurDecision } from './blur-decision'

interface DecisionInput {
  surface: 'item' | 'preview'
  setting: boolean
  verdict?: 'pending' | 'safe' | 'flagged' | 'unchecked'
  media?: 'image' | 'video'
  item_revealed?: boolean
  job_revealed: boolean
}

interface DecisionExpect {
  blurred: boolean
  overlay: string | null
  offers: string[]
  plays?: boolean
}

const vectors = loadVectors<DecisionInput, DecisionExpect>('mgnb_blur_decision')

describe('vector mgnb_blur_decision', () => {
  it('loads all 17 cases', () => {
    expect(vectors.cases.map((entry) => entry.id)).toEqual(Array.from({ length: 17 }, (_, index) => `bd-${String(index + 1).padStart(3, '0')}`))
  })

  for (const entry of vectors.cases) {
    it(vectorTestName(vectors, entry), () => {
      const { input } = entry
      const decision = blurDecision({
        surface: input.surface,
        setting: input.setting,
        verdict: input.verdict,
        media: input.media,
        itemRevealed: input.item_revealed ?? false,
        jobRevealed: input.job_revealed,
      })
      const expected: Record<string, unknown> = { blurred: entry.expect.blurred, overlay: entry.expect.overlay, offers: entry.expect.offers }
      if (entry.expect.plays !== undefined) expected.plays = entry.expect.plays
      const actual: Record<string, unknown> = { blurred: decision.blurred, overlay: decision.overlay, offers: decision.offers }
      if (entry.expect.plays !== undefined) actual.plays = decision.plays
      expect(actual).toEqual(expected)
    })
  }
})
