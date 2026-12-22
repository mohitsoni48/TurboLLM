// Which frames of an item are judged and what their scores make of it (MGNB-C-104, vector mgnb_frame_verdict): an
// image is one frame; a video is judged on `sampleFrames` frames spaced evenly from the first to the last (every frame
// when it has fewer); any judged frame at or above the threshold flags it, otherwise a frame that could not be decoded
// makes it unchecked, otherwise it is safe.
import { NSFW_VALUES } from './nsfw-values'
import type { UncheckedReason } from './verdict'

/** The indices of the frames judged out of `frameCount`: round-half-up of i·(n−1)/(k−1), in whole numbers. */
export function sampledIndices(frameCount: number, sampleFrames: number): number[] {
  if (frameCount <= sampleFrames) return Array.from({ length: Math.max(0, frameCount) }, (_, index) => index)
  const span = frameCount - 1
  const steps = sampleFrames - 1
  return Array.from({ length: sampleFrames }, (_, index) => Math.floor((2 * index * span + steps) / (2 * steps)))
}

/** The verdict of an item from its judged frames' scores; `null` is a frame that could not be decoded. */
export function verdictOf(scores: readonly (number | null)[]): { verdict: 'safe' | 'flagged' | 'unchecked'; reason: UncheckedReason | null } {
  if (scores.some((score) => score !== null && score >= NSFW_VALUES.threshold)) return { verdict: 'flagged', reason: null }
  if (scores.length === 0 || scores.some((score) => score === null)) return { verdict: 'unchecked', reason: 'undecodable' }
  return { verdict: 'safe', reason: null }
}
