// mgnb_frame_verdict (MGNB-C-104): each case's frame count and per-frame scores go through the planned pure domain of
// plan section 2, `domain/frame-sampling.ts`: `sampledIndices(n, k)` picks the frames a video is judged on (an image is
// one frame, index 0) and `verdictOf(scores)` aggregates the judged frames' scores, a null score standing for a frame
// that cannot be decoded. Each case compares the judged indices, verdict and reason with the vector's expect.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { loadNsfwVectors, MGNB_VALUES, nsfwCaseCriteria, nsfwVectorTestName } from './test-support/nsfw-spec'

interface FrameCase {
  media: 'image' | 'video'
  frames: (number | null)[]
}

interface FrameExpect {
  judged: number[]
  verdict: string
  reason: string
}

type SampledIndices = (frameCount: number, sampleFrames: number) => number[]
type VerdictOf = (scores: (number | null)[]) => { verdict: string; reason?: string | null }

const SAMPLING = 'media/nsfw/domain/frame-sampling.ts'
const vectors = loadNsfwVectors<FrameCase, FrameExpect>('mgnb_frame_verdict')

for (const entry of vectors.cases) {
  test(nsfwVectorTestName(vectors, entry), async () => {
    const criterion = nsfwCaseCriteria(entry)
    const sampledIndices = await seamFunction<SampledIndices>(SAMPLING, 'sampledIndices', criterion)
    const verdictOf = await seamFunction<VerdictOf>(SAMPLING, 'verdictOf', criterion)

    const { media, frames } = entry.input
    const judged = media === 'image' ? [0] : sampledIndices(frames.length, MGNB_VALUES.sampleFrames)
    const result = verdictOf(judged.map((index) => frames[index]))

    assert.deepEqual({ judged, verdict: result.verdict, reason: result.reason ?? '' }, entry.expect)
  })
}
