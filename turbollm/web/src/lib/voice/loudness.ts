// How loud a sound looks in the voice overlay, from the root mean square of its samples. Speech RMS sits far below 1
// (a soft voice is near 0.01, ordinary speech near 0.1 to 0.3), so a linear scale would barely move the orb.

/** The square root lifts quiet speech the most, the way the ear hears it. */
const PERCEIVED_CURVE = Math.sqrt
/** Brings ordinary speech (RMS about 0.3) to the top of the scale. */
const SPEECH_GAIN = 1.8

/** PURE: a level between 0 and 1 for a signal whose RMS is `rms`. */
export function loudness(rms: number): number {
  return Math.min(1, PERCEIVED_CURVE(Math.max(0, rms)) * SPEECH_GAIN)
}
