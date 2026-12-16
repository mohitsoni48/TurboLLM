// The energy fallback (used when Silero cannot load) must end a turn where dictation's SilenceDetector says
// 'finished', on the same kinds of sound silence.test.ts uses (rebuilt here at the worker's 16 kHz).
import { describe, expect, it } from 'vitest'
import { SilenceDetector } from '../silence'
import { ENERGY_START_MS, EnergyFallback } from './energy-fallback'
import { TurnDetector, type TurnEvent } from './turn-detector'

const RATE = 16_000
/** The worker's frame: 512 samples, 32 ms. */
const CHUNK = 512
const CHUNK_MS = (CHUNK / RATE) * 1000
const samplesFor = (ms: number): number => Math.round((RATE * ms) / 1000)

function prng(seed: number): () => number {
  let s = seed
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 0x100000000
  }
}

const room = (ms: number, seed = 1): Float32Array => {
  const next = prng(seed)
  return Float32Array.from({ length: samplesFor(ms) }, () => (next() - 0.5) * 0.004)
}
const fan = (ms: number, seed = 2): Float32Array => {
  const next = prng(seed)
  return Float32Array.from({ length: samplesFor(ms) }, () => (next() - 0.5) * 0.1)
}
const speech = (ms: number): Float32Array =>
  Float32Array.from({ length: samplesFor(ms) }, (_, i) => {
    const t = i / RATE
    return 0.3 * (0.05 + 0.95 * Math.abs(Math.sin(Math.PI * 4 * t))) * Math.sin(2 * Math.PI * 220 * t)
  })
const tone = (ms: number): Float32Array =>
  Float32Array.from({ length: samplesFor(ms) }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 220 * i) / RATE))
const hum = (ms: number): Float32Array =>
  Float32Array.from({ length: samplesFor(ms) }, (_, i) => 0.2 * Math.sin((2 * Math.PI * 50 * i) / RATE))
const mix = (a: Float32Array, b: Float32Array): Float32Array => a.map((x, i) => x + (b[i] ?? 0))
const join = (...parts: Float32Array[]): Float32Array => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

function* chunksOf(signal: Float32Array) {
  for (let i = 0; i + CHUNK <= signal.length; i += CHUNK) yield signal.subarray(i, i + CHUNK)
}

/** Dictation's verdict: when it first said 'finished', and whether it ever heard speech. */
function silenceDetectorVerdict(signal: Float32Array) {
  const detector = new SilenceDetector(RATE)
  let at = 0
  let heardSpeech = false
  for (const chunk of chunksOf(signal)) {
    at += CHUNK_MS
    const hearing = detector.push(chunk)
    heardSpeech ||= hearing !== 'waiting' && hearing !== 'no-speech'
    if (hearing === 'finished') return { finishedAt: at, heardSpeech }
  }
  return { finishedAt: null, heardSpeech }
}

/** The fallback's verdict through the worker's own TurnDetector, with no turn model. A retracted start resets the
 *  detector, as the worker does (it tells the page clip-empty). */
function fallbackVerdict(signal: Float32Array) {
  const energy = new EnergyFallback(RATE)
  const events: TurnEvent[] = []
  const turns = new TurnDetector({ startMs: ENERGY_START_MS, onEvent: (e) => events.push(e) })
  let at = 0
  for (const chunk of chunksOf(signal)) {
    at += CHUNK_MS
    const frame = energy.push(chunk)
    if (frame.retracted) turns.reset()
    turns.push({ ...frame, at })
    const end = events.find((e) => e.type === 'turn-end')
    if (end) return { finishedAt: end.at, heardSpeech: true }
  }
  return { finishedAt: null, heardSpeech: events.some((e) => e.type === 'speech-start') }
}

const scenarios: Array<[string, Float32Array]> = [
  ['a quiet room', room(3000)],
  ['speech, then quiet', join(room(300), speech(1000), room(2500))],
  ['two utterances with a short pause, then quiet', join(room(300), speech(800), room(400), speech(800), room(2500))],
  ['a 100 ms click', join(room(300), speech(100), room(3000))],
  ['two clicks far apart', join(room(300), speech(150), room(2000), speech(150), room(2000))],
  ['steady noise from the start', fan(4000)],
  ['steady noise starting after a quiet room', join(room(300), fan(5000))],
  ['speech, then a steady noise', join(room(300), speech(1000), fan(3000))],
  ['a loud held tone', join(room(300), tone(3000))],
  ['speech from the first sample', join(speech(1200), room(2500))],
  ['speech over a steady noisy room', join(fan(500), mix(fan(1000, 3), speech(1000)), fan(2500, 4))],
  ['mains hum with a DC offset', hum(3000).map((x) => x + 0.2)],
  ['mains hum alone', hum(3000)],
]

describe('EnergyFallback parity with SilenceDetector', () => {
  it.each(scenarios)('agrees on %s', (_, signal) => {
    const expected = silenceDetectorVerdict(signal)
    const actual = fallbackVerdict(signal)

    expect(actual.heardSpeech).toBe(expected.heardSpeech)
    if (expected.finishedAt === null) expect(actual.finishedAt).toBeNull()
    else expect(Math.abs(actual.finishedAt! - expected.finishedAt)).toBeLessThanOrEqual(CHUNK_MS)
  })

  it('ends speech-then-quiet about 1,600 ms after the speech stops', () => {
    const { finishedAt } = fallbackVerdict(join(room(300), speech(1000), room(2500)))

    expect(finishedAt).toBeGreaterThanOrEqual(1300 + 1600 - CHUNK_MS)
    expect(finishedAt).toBeLessThanOrEqual(1300 + 1600 + 2 * CHUNK_MS)
  })
})

describe('EnergyFallback frames', () => {
  it('retracts a start that turns out to be a steady noise, once', () => {
    const energy = new EnergyFallback(RATE)

    const frames = [...chunksOf(join(room(300), fan(3000)))].map((chunk) => energy.push(chunk))

    expect(frames.some((f) => f.prob === 1)).toBe(true)
    expect(frames.filter((f) => f.retracted)).toHaveLength(1)
    expect(frames.at(-1)!.prob).toBe(0)
  })


  it('says 1 or 0, with the frame loudness', () => {
    const energy = new EnergyFallback(RATE)
    const quiet = energy.push(room(32))

    expect(quiet.prob).toBe(0)
    expect(quiet.rms).toBeGreaterThan(0)
    expect(quiet.rms).toBeLessThan(0.01)
  })

  it('after reset(), a click does not reopen a finished utterance', () => {
    const energy = new EnergyFallback(RATE)
    for (const chunk of chunksOf(join(speech(1000), room(2000)))) energy.push(chunk)

    energy.reset()
    const probs = [...chunksOf(join(speech(100), room(500)))].map((chunk) => energy.push(chunk).prob)

    expect(probs).not.toContain(1)
  })
})
