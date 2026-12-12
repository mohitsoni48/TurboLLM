import { describe, expect, it } from 'vitest'
import { MEL_BINS, MEL_FRAMES, WINDOW_SAMPLES, logMelFeatures } from './whisper-features'

const RATE = 16_000
const TOLERANCE = 1e-3

/** One second of a 440 Hz tone at half scale, built exactly as the golden values' Python script built it. */
function toneSecond(): Float32Array {
  return Float32Array.from({ length: RATE }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / RATE))
}

const at = (features: Float32Array, mel: number, frame: number) => features[mel * MEL_FRAMES + frame]

/**
 * [mel, frame, value] from Python transformers 5.17 `WhisperFeatureExtractor(chunk_length=8)` called the way Smart
 * Turn v3's inference.py calls it (padding="max_length", max_length=128000, truncation, do_normalize=True) on
 * toneSecond() zero-padded at the start to 8 s, as Smart Turn's truncate_audio_to_last_n_seconds pads it.
 * Computed once on 2026-12-12; the tone starts at frame 700.
 */
const GOLDEN: Array<[number, number, number]> = [
  [0, 0, -0.110252],
  [0, 799, 0.929244],
  [10, 750, 1.800282],
  [11, 750, 1.889748],
  [12, 750, 1.745068],
  [11, 700, 1.744466],
  [11, 699, 0.802597],
  [20, 799, 0.788328],
  [40, 760, -0.110252],
]

describe('logMelFeatures', () => {
  it('is 80 mel bins by 800 frames for the last 8 s', () => {
    const features = logMelFeatures(toneSecond())

    expect(WINDOW_SAMPLES).toBe(8 * RATE)
    expect(features).toHaveLength(MEL_BINS * MEL_FRAMES)
    expect([MEL_BINS, MEL_FRAMES]).toEqual([80, 800])
  })

  it.each(GOLDEN)('matches transformers at mel %i, frame %i within 1e-3', (mel, frame, expected) => {
    const features = logMelFeatures(toneSecond())

    expect(Math.abs(at(features, mel, frame) - expected)).toBeLessThanOrEqual(TOLERANCE)
  })

  it('zero-pads a shorter input at the start, so the audio sits at the end', () => {
    const short = logMelFeatures(toneSecond())
    const padded = new Float32Array(WINDOW_SAMPLES)
    padded.set(toneSecond(), WINDOW_SAMPLES - RATE)

    expect(logMelFeatures(padded)).toEqual(short)
  })

  it('keeps only the last 8 s of a longer input', () => {
    const long = new Float32Array(WINDOW_SAMPLES + 3 * RATE)
    long.set(toneSecond(), long.length - RATE)
    long.fill(0.9, 0, 3 * RATE)

    expect(logMelFeatures(long)).toEqual(logMelFeatures(toneSecond()))
  })

  it('gives the normalised floor, -1.5, for silence', () => {
    const features = logMelFeatures(new Float32Array(RATE))

    expect(new Set(features)).toEqual(new Set([-1.5]))
  })
})
