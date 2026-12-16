// Speech detection without a model, for when Silero cannot load: dictation's loudness rule (silence.ts) turned into
// the 1-or-0 speech probability the TurnDetector reads.
//
// The TurnDetector ends a turn VAD_STOP_MS + FALLBACK_SILENCE_MS after the probability drops, so the probability
// drops that much earlier than dictation would say 'finished': the two together end a turn after the same 1,600 ms
// of quiet. Dictation already demands 250 ms of speech before it hears any, so the TurnDetector is run with
// ENERGY_START_MS and starts on the first frame that says 1.
//
// Dictation takes back speech that turns out to be a steady sound (a fan switching on is, for its first half second,
// as sudden as a word). A probability cannot be taken back, so such a frame says `retracted`: the worker resets the
// TurnDetector and tells the page the clip was empty.
import { rms } from '../pcm'
import { SilenceDetector, type Hearing } from '../silence'
import { FALLBACK_SILENCE_MS, VAD_STOP_MS } from './turn-detector'

/** Dictation's silence before a recording is over (silence.ts). */
export const ENERGY_SILENCE_MS = 1600
/** Dictation's shortest speech (silence.ts). */
export const ENERGY_MIN_SPEECH_MS = 250
/** How long the probability stays 1 into the quiet: the TurnDetector's silence starts counting this much late. */
export const ENERGY_LAG_MS = ENERGY_SILENCE_MS - VAD_STOP_MS - FALLBACK_SILENCE_MS
/** The TurnDetector's startMs in energy mode: the loudness rule has already waited ENERGY_MIN_SPEECH_MS. */
export const ENERGY_START_MS = 0

export interface EnergyFrame {
  prob: 0 | 1
  rms: number
  /** What was heard as speech since the utterance began was a steady noise after all. */
  retracted: boolean
}

export class EnergyFallback {
  private detector: SilenceDetector
  private lastHearing: Hearing = 'waiting'

  constructor(private readonly sampleRate: number) {
    this.detector = this.freshDetector()
  }

  /** One frame of mono samples: 1 while the speaker is talking, 0 otherwise. */
  push(samples: Float32Array): EnergyFrame {
    const hearing = this.detector.push(samples)
    const retracted = this.lastHearing === 'speaking' && hearing === 'waiting'
    this.lastHearing = hearing
    return { prob: hearing === 'speaking' ? 1 : 0, rms: rms(samples), retracted }
  }

  /** Forget the last utterance (call it when a turn ends or is thrown away), so the next needs its own speech. */
  reset(): void {
    this.detector = this.freshDetector()
    this.lastHearing = 'waiting'
  }

  private freshDetector(): SilenceDetector {
    return new SilenceDetector(this.sampleRate, {
      silenceMs: ENERGY_LAG_MS,
      minSpeechMs: ENERGY_MIN_SPEECH_MS,
      noSpeechMs: Infinity,
    })
  }
}
