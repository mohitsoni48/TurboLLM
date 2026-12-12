// The messages between the page and the speech worker (voice-worker.ts). Times are milliseconds on the worker's own
// audio clock: samples received since `init`, so they never depend on when a message is delivered.

/** Where the worker loads its runtime and models from: same-origin URLs only (assets.ts). A model is null when its
 *  file was never fetched into this build (a dev server without prebuild); the worker then degrades as if it failed. */
export interface VoiceAssets {
  sileroUrl: string | null
  smartTurnUrl: string | null
  ortWasmUrl: string
  ortMjsUrl: string
}

/** `open`: speech is detected and captured. `closed`: frames are dropped (the assistant is speaking, no barge-in). */
export type MicGate = 'open' | 'closed'

export type ToWorker =
  | { type: 'init'; assets: VoiceAssets; sampleRate: number; patienceMs: number }
  | { type: 'gate'; gate: MicGate }
  /** The utterance was used: clear it. */
  | { type: 'commit' }
  /** The utterance is thrown away: clear it. */
  | { type: 'discard' }
  /** Speech came back while the last utterance was being transcribed: keep appending to it. */
  | { type: 'resumeCapture' }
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
