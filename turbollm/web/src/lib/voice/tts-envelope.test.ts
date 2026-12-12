import { describe, expect, it } from 'vitest'
import { loudness } from './loudness'
import { TtsEnvelope } from './tts-envelope'
import type { SpeechProgress } from './tts'

/** An envelope on a clock the test moves by hand. */
function envelope() {
  let now = 0
  const env = new TtsEnvelope(() => now)
  const at = (ms: number, progress: SpeechProgress) => {
    now = ms
    env.feed(progress)
  }
  return { env, at }
}

const word = (text: string, over: Partial<{ rate: number; estimated: boolean }> = {}): SpeechProgress => ({
  readingId: 'r', kind: 'reply', word: text, at: 0, piece: text, rate: over.rate ?? 1, estimated: over.estimated ?? false,
})
const state = (s: 'start' | 'pause' | 'resume' | 'end'): SpeechProgress => ({ readingId: 'r', kind: 'reply', state: s })

describe('TtsEnvelope', () => {
  it('is silent before anything is said', () => {
    expect(envelope().env.sample(1_000)).toBe(0)
  })

  it('rises to its peak 30 ms after a word', () => {
    const { env, at } = envelope()
    at(0, state('start'))
    at(100, word('hello'))
    expect(env.sample(100)).toBe(0)
    expect(env.sample(115)).toBeCloseTo(0.5)
    expect(env.sample(129)).toBeLessThan(1)
    expect(env.sample(130)).toBe(1)
  })

  it('decays over chars × 55 / rate ms after the peak', () => {
    const { env, at } = envelope()
    at(0, state('start'))
    at(0, word('hello')) // 5 × 55 = 275 ms
    expect(env.sample(30 + 137.5)).toBeCloseTo(0.5)
    expect(env.sample(30 + 274)).toBeGreaterThan(0)
    expect(env.sample(30 + 275)).toBe(0)
  })

  it('decays faster at a faster rate', () => {
    const { env, at } = envelope()
    at(0, state('start'))
    at(0, word('hello', { rate: 2 })) // 137.5 ms
    expect(env.sample(30 + 137.5)).toBe(0)
  })

  it('decays over at least 120 ms, however short the word', () => {
    const { env, at } = envelope()
    at(0, state('start'))
    at(0, word('a')) // 55 ms, held to 120
    expect(env.sample(30 + 60)).toBeCloseTo(0.5)
    expect(env.sample(30 + 120)).toBe(0)
  })

  it('falls to 0 within 150 ms of a pause', () => {
    const { env, at } = envelope()
    at(0, state('start'))
    at(0, word('wonderful'))
    at(30, state('pause'))
    expect(env.sample(30)).toBe(1)
    expect(env.sample(30 + 75)).toBeCloseTo(0.5)
    expect(env.sample(30 + 150)).toBe(0)
    expect(env.sample(30 + 1_000)).toBe(0)
  })

  it('falls to 0 within 150 ms of the end, and a word after a resume pulses again', () => {
    const { env, at } = envelope()
    at(0, state('start'))
    at(0, word('wonderful'))
    at(30, state('end'))
    expect(env.sample(180)).toBe(0)
    at(500, state('start'))
    at(500, word('again'))
    expect(env.sample(530)).toBe(1)
  })

  it('without word boundaries, moves at 4 Hz like syllables from start to end', () => {
    const { env, at } = envelope()
    at(0, state('start'))
    at(100, word('Alpha', { estimated: true }))
    expect(env.sample(0)).toBe(0)
    expect(env.sample(125)).toBeCloseTo(1)
    expect(env.sample(250)).toBeCloseTo(0)
    expect(env.sample(375)).toBeCloseTo(1)
    at(400, state('end'))
    expect(env.sample(400 + 150)).toBe(0)
  })

  it('stays within 0..1 however many words pile up', () => {
    const { env, at } = envelope()
    at(0, state('start'))
    for (let t = 0; t < 300; t += 10) at(t, word('supercalifragilistic'))
    for (let t = 0; t < 2_000; t += 7) {
      const v = env.sample(t)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
    }
  })
})

describe('TtsEnvelope following a real voice (ADR-500 X-5)', () => {
  it('gives the loudness of the voice it follows, not the syllable pace', () => {
    const { env, at } = envelope()
    at(0, state('start'))
    env.followVoice(() => 0.25)
    expect(env.sample(0)).toBeCloseTo(loudness(0.25), 5)
  })

  it('is as quiet as the voice is, even mid-syllable', () => {
    const { env, at } = envelope()
    at(0, state('start'))
    env.followVoice(() => 0)
    expect(env.sample(125)).toBe(0)
  })

  it('falls back to its own pace while the voice has no level (another voice reads)', () => {
    const { env, at } = envelope()
    at(0, state('start'))
    env.followVoice(() => null)
    expect(env.sample(125)).toBeCloseTo(1, 5)
  })

  it('stops following once told to, and a later voice is not undone by an earlier stop', () => {
    const { env, at } = envelope()
    at(0, state('start'))
    const stopFirst = env.followVoice(() => 0)
    const stopSecond = env.followVoice(() => 0.04)
    stopFirst()
    expect(env.sample(125)).toBeCloseTo(loudness(0.04), 5)
    stopSecond()
    expect(env.sample(125)).toBeCloseTo(1, 5)
  })
})
