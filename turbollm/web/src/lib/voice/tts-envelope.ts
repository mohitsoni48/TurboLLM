// A "how loud is the assistant now" signal for the voice overlay's rings (arch §2.5).
//
// The browser's speechSynthesis plays through the operating system's speech engine: the page never sees its audio, so
// there is nothing to measure. What the page does see is the speaker's progress (tts.ts onProgress): which word is
// being said, and when a piece starts, pauses and ends. This turns that into a level between 0 and 1 that rises and
// falls with the words, which is what a listener sees in a real waveform.
//
// - A word is a pulse: it rises over 30 ms, then falls over about as long as the word takes to say.
// - Words that are only estimated (an engine that reports none) say nothing about when a syllable lands, so the
//   level moves at an even 4 Hz, the pace of syllables, for as long as the piece is being said.
// - A pause or an end lets the level fall to 0 within 150 ms, from wherever it was.
//
// A reply the stream player plays (a pure-voice reply, ADR-500 X-5) is real audio the page holds, so the envelope can
// follow that voice's own level instead: whenever the followed voice has a level, that is the envelope's level.
import { loudness } from './loudness'
import type { SpeechProgress } from './tts'

/** A voice's level now (the RMS of what it plays), or null when it is not the voice reading. */
export type VoiceLevel = () => number | null

const ATTACK_MS = 30
const MIN_DECAY_MS = 120
const DECAY_MS_PER_CHAR = 55
const RELEASE_MS = 150
const SYLLABLES_PER_SECOND = 4

interface Pulse {
  at: number
  decayMs: number
}

export class TtsEnvelope {
  private pulses: Pulse[] = []
  /** When the piece being said started, while it is being said (not paused, not ended). */
  private sayingSince: number | null = null
  /** The engine reported a real word in this piece: pulses show it, not the even syllable pace. */
  private wordsReported = false
  /** The level is falling to 0 from `from` since `at` (a pause or an end). */
  private release: { at: number; from: number } | null = null
  /** The real voice followed, if any. */
  private voice: VoiceLevel | null = null

  constructor(private readonly clock: () => number = () => performance.now()) {}

  /** Follow a voice that can tell its own level; returns the function that stops following it. */
  followVoice(level: VoiceLevel): () => void {
    this.voice = level
    return () => {
      if (this.voice === level) this.voice = null
    }
  }

  /** Give it the speaker's progress: `speaker.onProgress(p => envelope.feed(p))`. */
  feed(progress: SpeechProgress): void {
    const now = this.clock()
    if ('word' in progress) this.heardWord(now, progress.word.length, progress.rate, progress.estimated)
    else if (progress.state === 'start') this.startSaying(now, false)
    else if (progress.state === 'resume') this.startSaying(now, true)
    else this.stopSaying(now)
  }

  /** The level at `now` (the same clock as the constructor's), between 0 and 1. */
  sample(now: number): number {
    const heard = this.voice?.() ?? null
    if (heard !== null) return loudness(heard)
    if (this.release) return this.release.from * Math.max(0, 1 - (now - this.release.at) / RELEASE_MS)
    return clamp(Math.max(this.pulseLevel(now), this.syllableLevel(now)))
  }

  private heardWord(now: number, chars: number, rate: number, estimated: boolean): void {
    if (estimated) return
    this.wordsReported = true
    this.pulses = this.pulses.filter((p) => now - p.at < ATTACK_MS + p.decayMs)
    this.pulses.push({ at: now, decayMs: Math.max(MIN_DECAY_MS, (chars * DECAY_MS_PER_CHAR) / rate) })
  }

  private startSaying(now: number, resumed: boolean): void {
    this.release = null
    this.sayingSince = now
    if (!resumed) this.wordsReported = false
  }

  private stopSaying(now: number): void {
    if (this.release) return
    this.release = { at: now, from: this.sample(now) }
    this.sayingSince = null
    this.pulses = []
  }

  private pulseLevel(now: number): number {
    return this.pulses.reduce((level, pulse) => Math.max(level, pulseAt(pulse, now - pulse.at)), 0)
  }

  /** The even syllable pace, for a piece whose engine reports no words. */
  private syllableLevel(now: number): number {
    if (this.sayingSince === null || this.wordsReported) return 0
    const seconds = (now - this.sayingSince) / 1000
    return 0.5 - 0.5 * Math.cos(2 * Math.PI * SYLLABLES_PER_SECOND * seconds)
  }
}

function pulseAt(pulse: Pulse, sinceWord: number): number {
  if (sinceWord < 0) return 0
  if (sinceWord < ATTACK_MS) return sinceWord / ATTACK_MS
  return Math.max(0, 1 - (sinceWord - ATTACK_MS) / pulse.decayMs)
}

function clamp(level: number): number {
  return Math.min(1, Math.max(0, level))
}
