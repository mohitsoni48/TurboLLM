// The messages between the page and the speech worker (voice-worker.ts). Times are milliseconds on the worker's own
// audio clock: samples received since `init`, so they never depend on when a message is delivered.
import type { EchoOutcome, EchoProfile } from '../echo-policy'

/** Where the worker loads its runtime and models from: same-origin URLs only (assets.ts). A model is null when its
 *  file was never fetched into this build (a dev server without prebuild); the worker then degrades as if it failed. */
export interface VoiceAssets {
  sileroUrl: string | null
  smartTurnUrl: string | null
  ortWasmUrl: string
  ortMjsUrl: string
}

/** `open`: speech is detected and captured. `barge-in`: the assistant is speaking; speech starts only by the
 *  profile's rule (arch §1.5). `closed`: frames are dropped (the assistant is speaking, no barge-in). */
export type MicGate = 'open' | 'barge-in' | 'closed'

/** How speech over a reply is told from the reply's own sound (arch §1.5): outcome A starts on speech of
 *  [duckMinMs]; B also needs it [marginDb] over the echo floor; C never starts. */
export interface BargeInProfile {
  profile: EchoProfile
  outcome: EchoOutcome
  marginDb: number
  duckMinMs: number
}

export type ToWorker =
  | { type: 'init'; assets: VoiceAssets; sampleRate: number; patienceMs: number }
  | { type: 'gate'; gate: MicGate }
  | ({ type: 'profile' } & BargeInProfile)
  /** A reply is being read aloud (and is not ducked): its echo floor is learned from what the mic hears meanwhile. */
  | { type: 'reading'; on: boolean }
  /** The utterance was used: clear it. */
  | { type: 'commit' }
  /** The utterance is thrown away: clear it. */
  | { type: 'discard' }
  /** Speech came back while the last utterance was being transcribed: keep appending to it. */
  | { type: 'resumeCapture' }
  /** The user tapped over a held reply: what was heard over it is their own turn now, its end judged as usual again
   *  (Smart Turn and the patience), no longer on a short silence. */
  | { type: 'ownTurn' }
  /** Words were heard over the held reply in a cut-in its short end sent to be judged: that same utterance is the
   *  user's own turn and goes on from the pause it ended in, its end judged as usual, so it is sent whole, once. */
  | { type: 'continueTurn' }
  /** End the turn now (the user tapped). */
  | { type: 'forceTurnEnd' }
  | { type: 'dispose' }

export type VadKind = 'silero' | 'energy'
export type TurnKind = 'smart-turn' | 'silence'
export type DegradedPart = 'vad' | 'turn-model'

export type FromWorker =
  | { type: 'ready'; vad: VadKind; turn: TurnKind }
  | { type: 'degraded'; what: DegradedPart }
  | { type: 'speech-start'; at: number }
  /** [clip] is a 16 kHz mono WAV of the utterance, pre-roll included. */
  | { type: 'turn-end'; clip: ArrayBuffer; speechMs: number; at: number }
  | { type: 'clip-empty' }
  /** [vadMs]: mean time per VAD frame since the last stats; [turnMs]: the last turn-model call, null without one. */
  | { type: 'stats'; vadMs: number; turnMs: number | null }

type Fields = Record<string, unknown>

const VALIDATORS: Record<FromWorker['type'], (m: Fields) => boolean> = {
  ready: (m) => oneOf(m.vad, ['silero', 'energy']) && oneOf(m.turn, ['smart-turn', 'silence']),
  degraded: (m) => oneOf(m.what, ['vad', 'turn-model']),
  'speech-start': (m) => isNumber(m.at),
  'turn-end': (m) => m.clip instanceof ArrayBuffer && isNumber(m.speechMs) && isNumber(m.at),
  'clip-empty': () => true,
  stats: (m) => isNumber(m.vadMs) && (m.turnMs === null || isNumber(m.turnMs)),
}

/** The message, if [data] is one the worker sends; null for anything else. */
export function parseFromWorker(data: unknown): FromWorker | null {
  if (typeof data !== 'object' || data === null) return null
  const message = data as Fields
  const valid = Object.hasOwn(VALIDATORS, String(message.type))
    && VALIDATORS[message.type as FromWorker['type']](message)
  return valid ? (message as FromWorker) : null
}

function oneOf(value: unknown, allowed: readonly string[]): boolean {
  return typeof value === 'string' && allowed.includes(value)
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}
