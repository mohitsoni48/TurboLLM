// When the user starts speaking and when their turn is over, decided from per-frame speech probabilities.
//
// Speech starts after a voiced run of `startMs`; the frames are voiced with hysteresis (on at POS, off below NEG), so
// a probability wobbling between the two does not chop a word in half. Once the voice stops for VAD_STOP_MS, the turn
// model is asked, once per pause, whether the utterance sounds finished: yes ends the turn at once; no waits, and the
// turn ends anyway after `patienceMs` of silence. Without a turn model, the turn ends after VAD_STOP_MS +
// FALLBACK_SILENCE_MS of silence. An utterance never runs past MAX_RECORDING_MS.
//
// PURE: fed frames with their own audio-clock time; no clock, no audio API, no model runtime.
import { MAX_RECORDING_MS } from '../recorder'

export const POS = 0.5
export const NEG = 0.35
export const VAD_STOP_MS = 200
export const FALLBACK_SILENCE_MS = 800
export const PRE_ROLL_MS = 300
export const DEFAULT_START_MS = 250
export const DEFAULT_PATIENCE_MS = 3000
/** A turn model's answer at or above this means the utterance is complete. */
export const TURN_COMPLETE = 0.5

export interface VadFrame {
  /** Speech probability, 0 to 1. */
  prob: number
  rms: number
  /** Audio-clock time at the end of this frame, in ms. */
  at: number
}

export type TurnEndReason = 'turn-model' | 'patience' | 'silence' | 'max-length'

export type TurnEvent =
  /** [at]: where the speech began; [clipFrom]: where the utterance clip starts, PRE_ROLL_MS earlier. */
  | { type: 'speech-start'; at: number; clipFrom: number }
  | { type: 'turn-end'; at: number; speechMs: number; reason: TurnEndReason }
  /** The turn model threw; from now on the silence rule decides. */
  | { type: 'turn-model-failed' }

export interface TurnDetectorOptions {
  onEvent: (event: TurnEvent) => void
  /** The probability that the utterance so far is a finished turn. Absent: the silence rule decides. */
  askTurn?: () => Promise<number>
  startMs?: number
  patienceMs?: number
  /** Without a turn model: the silence after the voice stops that ends the turn (default VAD_STOP_MS + FALLBACK_SILENCE_MS). */
  fallbackSilenceMs?: number
}

export class TurnDetector {
  private readonly onEvent: (event: TurnEvent) => void
  private askTurn: (() => Promise<number>) | undefined
  private readonly startMs: number
  private readonly patienceMs: number
  private readonly fallbackSilenceMs: number
  private voiced = false
  private lastAt = 0
  private runStart: number | null = null
  private utteranceStart: number | null = null
  private speechMs = 0
  private silenceStart: number | null = null
  private askedThisPause = false
  /** Bumped whenever a pause ends, so a turn-model answer about an earlier pause is ignored. */
  private pause = 0

  constructor(opts: TurnDetectorOptions) {
    this.onEvent = opts.onEvent
    this.askTurn = opts.askTurn
    this.startMs = opts.startMs ?? DEFAULT_START_MS
    this.patienceMs = opts.patienceMs ?? DEFAULT_PATIENCE_MS
    this.fallbackSilenceMs = opts.fallbackSilenceMs ?? VAD_STOP_MS + FALLBACK_SILENCE_MS
  }

  push(frame: VadFrame): void {
    this.voiced = this.voiced ? frame.prob >= NEG : frame.prob >= POS
    if (this.utteranceStart === null) this.waitForSpeech(frame.at)
    else this.followUtterance(frame.at)
    this.lastAt = frame.at
  }

  /** Forget the utterance in progress (it was used, thrown away, or ended by a tap). */
  reset(): void {
    this.voiced = false
    this.runStart = null
    this.utteranceStart = null
    this.speechMs = 0
    this.endPause()
  }

  /** Stop asking the turn model; the silence rule decides from now on. */
  dropTurnModel(): void {
    this.askTurn = undefined
  }

  private waitForSpeech(at: number): void {
    if (!this.voiced) {
      this.runStart = null
      return
    }
    this.runStart ??= this.lastAt
    if (at - this.runStart < this.startMs) return
    this.utteranceStart = this.runStart
    this.speechMs = at - this.runStart
    this.onEvent({ type: 'speech-start', at: this.runStart, clipFrom: Math.max(0, this.runStart - PRE_ROLL_MS) })
  }

  private followUtterance(at: number): void {
    if (this.voiced) this.hearSpeech(at)
    else this.hearSilence(at)
    if (this.utteranceStart !== null && at - this.utteranceStart >= MAX_RECORDING_MS) this.endTurn(at, 'max-length')
  }

  private hearSpeech(at: number): void {
    if (this.silenceStart !== null) this.endPause()
    this.speechMs += at - this.lastAt
  }

  private hearSilence(at: number): void {
    this.silenceStart ??= this.lastAt
    const silenceMs = at - this.silenceStart
    if (silenceMs >= VAD_STOP_MS && !this.askedThisPause) this.askAboutThisPause()
    if (this.askTurn && silenceMs >= this.patienceMs) this.endTurn(at, 'patience')
    else if (!this.askTurn && silenceMs >= this.fallbackSilenceMs) this.endTurn(at, 'silence')
  }

  private askAboutThisPause(): void {
    this.askedThisPause = true
    if (!this.askTurn) return
    const pause = this.pause
    this.askTurn().then(
      (probability) => {
        if (pause === this.pause && probability >= TURN_COMPLETE) this.endTurn(this.lastAt, 'turn-model')
      },
      () => {
        this.dropTurnModel()
        this.onEvent({ type: 'turn-model-failed' })
      },
    )
  }

  private endTurn(at: number, reason: TurnEndReason): void {
    const speechMs = this.speechMs
    this.reset()
    this.onEvent({ type: 'turn-end', at, speechMs, reason })
  }

  private endPause(): void {
    this.silenceStart = null
    this.askedThisPause = false
    this.pause++
  }
}
