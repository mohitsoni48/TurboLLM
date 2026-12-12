// When the user starts speaking and when their turn is over, decided from per-frame speech probabilities.
//
// Speech starts after a voiced run of `startMs`; the frames are voiced with hysteresis (on at POS, off below NEG), so
// a probability wobbling between the two does not chop a word in half. Once the voice stops for VAD_STOP_MS, the turn
// model is asked, once per pause, whether the utterance sounds finished: yes ends the turn at once; no waits, and the
// turn ends anyway after `patienceMs` of silence. Without a turn model, the turn ends after VAD_STOP_MS +
// FALLBACK_SILENCE_MS of silence. While a reply is held for the user's speech over it (the short-silence end rule), the
// turn ends HELD_REPLY_TURN_END_MS after the voice stops, unjudged: the page judges what was said, and the reading
// waits. An utterance never runs past MAX_RECORDING_MS.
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
/** While a reply is held, how long after the voice stops (VAD_STOP_MS) the user's turn ends (e2e F-C: a held
 *  "mm-hmm" waited for Smart Turn and the patience, 3.6 s, before the reading went on). */
export const HELD_REPLY_TURN_END_MS = 300
/** A turn model's answer at or above this means the utterance is complete. */
export const TURN_COMPLETE = 0.5
/** How many of the latest frames heard while a reply is read make its echo floor: about 3 s of 32 ms frames. */
export const ECHO_FLOOR_FRAMES = 94

/** How speech may start. Over a reply being read (arch §1.5): sooner or later than usual (DUCK_MIN_MS), only on frames
 *  loud enough over the reply's echo (outcome B), or never (outcome C). */
export type StartRule = { startMs: number; echoGate?: EchoGate } | 'never'

/** Outcome B: a frame counts toward a speech start only when it is [marginDb] over the echo [floor]. */
export interface EchoGate {
  floor: EchoFloor
  marginDb: number
}

export interface VadFrame {
  /** Speech probability, 0 to 1. */
  prob: number
  rms: number
  /** Audio-clock time at the end of this frame, in ms. */
  at: number
}

export type TurnEndReason = 'turn-model' | 'patience' | 'silence' | 'short-silence' | 'max-length'

/** How a turn ends: `judged` by the turn model with the patience as its ceiling (or the silence rule without one), or
 *  on a `short-silence` while a reply is held for the user. */
export type EndRule = 'judged' | 'short-silence'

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
  private startRule: StartRule
  private endRule: EndRule = 'judged'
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
  /** The utterance whose turn last ended, as it stood in the pause that ended it: what resumeEndedUtterance takes back. */
  private lastEnded: EndedUtterance | null = null

  constructor(opts: TurnDetectorOptions) {
    this.onEvent = opts.onEvent
    this.askTurn = opts.askTurn
    this.startRule = { startMs: opts.startMs ?? DEFAULT_START_MS }
    this.patienceMs = opts.patienceMs ?? DEFAULT_PATIENCE_MS
    this.fallbackSilenceMs = opts.fallbackSilenceMs ?? VAD_STOP_MS + FALLBACK_SILENCE_MS
  }

  push(frame: VadFrame): void {
    this.voiced = this.voiced ? frame.prob >= NEG : frame.prob >= POS
    if (this.utteranceStart === null) this.waitForSpeech(frame)
    else this.followUtterance(frame.at)
    this.lastAt = frame.at
  }

  /** Forget the utterance in progress (it was used, thrown away, or ended by a tap). */
  reset(): void {
    this.voiced = false
    this.runStart = null
    this.utteranceStart = null
    this.speechMs = 0
    this.lastEnded = null
    this.endPause()
  }

  /** Take the last turn end back: its words over a held reply are the user's own turn (review CR-2), so that utterance
   *  goes on from the pause it ended in. False when there is nothing to take back: a reset since, or speech that has
   *  already started a new utterance. */
  resumeEndedUtterance(): boolean {
    const ended = this.lastEnded
    if (ended === null) return false
    this.lastEnded = null
    this.runStart = null
    this.utteranceStart = ended.utteranceStart
    this.speechMs = ended.speechMs
    this.silenceStart = ended.silenceStart
    return true
  }

  /** How speech may start from now on; an utterance already under way goes on. */
  setStartRule(rule: StartRule): void {
    this.startRule = rule
    this.runStart = null
  }

  /** How turns end from now on, the utterance under way included. */
  setEndRule(rule: EndRule): void {
    this.endRule = rule
  }

  /** Stop asking the turn model; the silence rule decides from now on. */
  dropTurnModel(): void {
    this.askTurn = undefined
  }

  private waitForSpeech({ at, rms }: VadFrame): void {
    const rule = this.startRule
    if (rule === 'never' || !this.voiced || !passesEchoGate(rule.echoGate, rms)) {
      this.runStart = null
      return
    }
    this.runStart ??= this.lastAt
    if (at - this.runStart < rule.startMs) return
    this.utteranceStart = this.runStart
    this.speechMs = at - this.runStart
    this.lastEnded = null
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
    if (this.endRule === 'short-silence') this.endOnShortSilence(at, silenceMs)
    else this.endWhenJudged(at, silenceMs)
  }

  private endOnShortSilence(at: number, silenceMs: number): void {
    if (silenceMs >= VAD_STOP_MS + HELD_REPLY_TURN_END_MS) this.endTurn(at, 'short-silence')
  }

  private endWhenJudged(at: number, silenceMs: number): void {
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
    const ended = this.endedHere(at)
    this.reset()
    this.lastEnded = ended
    this.onEvent({ type: 'turn-end', at, speechMs: ended.speechMs, reason })
  }

  private endedHere(at: number): EndedUtterance {
    return { utteranceStart: this.utteranceStart ?? at, speechMs: this.speechMs, silenceStart: this.silenceStart ?? at }
  }

  private endPause(): void {
    this.silenceStart = null
    this.askedThisPause = false
    this.pause++
  }
}

interface EndedUtterance {
  utteranceStart: number
  speechMs: number
  silenceStart: number
}

function passesEchoGate(gate: EchoGate | undefined, rms: number): boolean {
  return gate === undefined || gate.floor.passes(rms, gate.marginDb)
}

/** The level of the reply's echo at the mic: the median frame RMS of the latest frames heard while it was read, so a
 *  few frames of the user's own voice among them do not raise it. */
export class EchoFloor {
  private levels: number[] = []

  constructor(private readonly windowFrames = ECHO_FLOOR_FRAMES) {}

  hear(rms: number): void {
    this.levels.push(rms)
    if (this.levels.length > this.windowFrames) this.levels.shift()
  }

  /** Whether a frame is [marginDb] or more over the floor; before any of the reading was heard, every frame is. */
  passes(rms: number, marginDb: number): boolean {
    if (this.levels.length === 0) return true
    return rms >= this.median() * 10 ** (marginDb / 20)
  }

  private median(): number {
    const sorted = [...this.levels].sort((a, b) => a - b)
    return sorted[Math.floor(sorted.length / 2)]
  }
}
