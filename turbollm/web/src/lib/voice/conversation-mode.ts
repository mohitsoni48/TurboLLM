// Full voice mode (GitHub #311): one toggle turns the chat into a hands-free conversation.
//
// This module is the loop's state machine and nothing else: no DOM, no microphone, no network. The wiring hook
// (useConversationMode) feeds it events and performs its effects, so every transition is testable in node. The state:
//
//   on       whether the mode is on: only the toggle, leaving the chat or hiding the tab change it.
//   phase    where the current turn is: listening -> capturing -> transcribing -> generating -> speaking -> listening.
//   cascade  the turn in flight is a cascade turn (transcribed text), not a pure-voice one; read once barge-in exists.
//
// P2 slice of arch §1.3 (plan P2-17): the microphone opens once when the mode starts and stays open between turns. A
// speech worker hears it; the gate decides whether it listens. Rules it encodes:
//
// - The gate is never open from the moment a message is sent until the reply has been read to the end: an open gate
//   while the reply is spoken would hear TurboLLM's own voice and send it back as the user's next turn. It is closed,
//   or `barge-in` (the worker listens past the reply's own voice) when the wiring allowed barge-in at message-sent.
// - An empty utterance (nothing heard, an empty transcription) goes back to listening with the mic still open.
// - A failure (the mic, speech-to-text, the worker, a refused send, a reply that failed or could not be read) ends the
//   turn and closes the mic: the phase goes to idle and `on` stays true. The next tap opens the mic again. A reading
//   held over the user's speech is let go on (never left held), and a reply that fails while held is not resumed.
// - A tap on the mic captures now, from listening, idle, or over a reply (stopping it first). While capturing, the
//   wiring ends the turn on the tap.
// - P3a: a tap or Stop over a reply (written or still read) cuts the reading, reports what of it was heard (the daemon
//   keeps only that, ADR-464), and stops a reply still being written. The heard text is taken before it is reported.
// - P3b: on a reply the user may interrupt by speaking (a cascade turn sent with barge-in allowed), speech holds the
//   reading at once (ducked); the candidate turn is transcribed while the reading stays held (confirming). An echo of the
//   reply, a backchannel, noise or nothing resumes the reading; words cut it and are reported like a tap. The candidate
//   ended on a short silence (the worker's held rule), so its words may be only the start of what the user says: they
//   are not sent, the same utterance goes on as the user's turn to its judged end, and is then transcribed and sent
//   whole through the usual message-sent (review CR-2). A verdict for a candidate already let go of changes nothing. Speech
//   again while the candidate is judged drops that judgement and goes back to ducked: the utterance grows on and is
//   judged once, whole, at its next turn end (E-1, option a).
// - Turning the mode off drops the utterance, stops the speech and closes the mic. A reply that is still being
//   written is left to finish: it belongs to the normal chat again.
// - Events that arrive while the mode is off, or for a phase that has moved on, change nothing.

import type { CutInVerdict } from './cut-in'
import type { MicGate } from './vad/protocol'

export type ConversationPhase =
  | 'idle' | 'listening' | 'capturing' | 'transcribing' | 'generating' | 'speaking' | 'ducked' | 'confirming'

/** A reply the loop owns: still being written, or only being read. */
type ReplyPhase = 'generating' | 'speaking'
/** That reply held while the user is heard over it. */
type HeldPhase = 'ducked' | 'confirming'

export interface ConversationState {
  readonly on: boolean
  readonly phase: ConversationPhase
  readonly cascade: boolean
  /** Where a held reply (ducked, confirming) goes back to when it resumes; null in every other phase. */
  readonly resumeTo: ReplyPhase | null
  /** The reply in flight may be interrupted by speaking: a cascade turn sent while barge-in was allowed. */
  readonly bargeIn: boolean
}

export const CONVERSATION_OFF: ConversationState = { on: false, phase: 'idle', cascade: true, resumeTo: null, bargeIn: false }

export type { MicGate }

export type ConversationEvent =
  /** The mode toggle turned on (a fresh turn starts, from any phase). */
  | { type: 'start' }
  /** The mode toggle turned off, the chat was left, or the tab was hidden. */
  | { type: 'stop' }
  /** One tap on the mic while the mode is on. */
  | { type: 'interrupt' }
  /** The composer's Stop button, or Esc, while the mode is on. */
  | { type: 'stop-pressed' }
  /** The speech worker heard the user start to speak. */
  | { type: 'speech-start' }
  /** The speech worker decided the user's turn is over; the utterance clip is waiting. */
  | { type: 'turn-end' }
  /** The fallback recorder (no worker) ended a clip and is transcribing it itself. */
  | { type: 'clip-ended' }
  /** The utterance held nothing to send: no speech, an empty transcription. */
  | { type: 'clip-empty' }
  | { type: 'transcribed'; text: string }
  /** The user's turn became a message handed to the chat. `cascade` is false for a pure-voice turn; `bargeInAllowed`
   *  is the wiring's read of the setting, the echo policy and the detector's health at this moment. */
  | { type: 'message-sent'; cascade?: boolean; bargeInAllowed?: boolean }
  /** The message could not be sent (a reply still running, no model ready, the daemon refused it). */
  | { type: 'send-failed' }
  /** The reply finished streaming and is being read aloud. */
  | { type: 'reply-done' }
  /** The reply never started, failed, or was stopped before any speech of it could start. */
  | { type: 'reply-failed' }
  /** The reply's read-aloud reached its end. */
  | { type: 'speak-done' }
  /** Reading the reply aloud could not start or broke off. */
  | { type: 'speak-failed' }
  /** The candidate heard over a held reply was transcribed and judged. */
  | { type: 'cut-in'; verdict: CutInVerdict; text: string }
  /** A tool call of the reply being written started (its first fragment arrived). */
  | { type: 'tool-start'; replyId: string }
  /** The microphone, speech-to-text or the speech worker failed, or nothing can take a turn (no model ready). */
  | { type: 'failure'; reason: 'mic' | 'stt' | 'worker' | 'unavailable' }

/** Side effects the machine asks the wiring to perform, in the order they must happen. */
export type ConversationEffect =
  | { type: 'open-mic' }
  | { type: 'close-mic' }
  | { type: 'set-gate'; gate: MicGate }
  /** The user tapped to speak: capture now. */
  | { type: 'begin-capture' }
  /** Throw the utterance away (and any transcription of it). */
  | { type: 'discard-utterance' }
  /** Turn the finished utterance into text, or send it as audio. */
  | { type: 'transcribe' }
  /** Turn what was heard over the held reply into text, to judge whether it interrupts. */
  | { type: 'transcribe-candidate' }
  /** Hold the reading now: the user may be speaking over it. */
  | { type: 'duck' }
  /** Go on reading the held reply. */
  | { type: 'unduck' }
  | { type: 'send-turn'; text: string }
  /** Words were heard in the candidate: the same utterance goes on as the user's turn, its end judged as usual. */
  | { type: 'continue-turn' }
  /** The utterance became a message: the worker may clear it. */
  | { type: 'commit-utterance' }
  /** The reply is being read aloud and should stop now. */
  | { type: 'stop-speaking' }
  /** Cut the reading short and keep what of it was heard. */
  | { type: 'interrupt-speech' }
  /** Tell the daemon how much of the interrupted reply was heard. */
  | { type: 'report-heard' }
  /** Say one short filler while a tool of the reply runs (at most once per reply: the wiring's gate). */
  | { type: 'say-filler'; replyId: string }
  /** The reply is still being written and should be stopped now. */
  | { type: 'stop-reply' }

export interface ConversationTransition {
  readonly state: ConversationState
  readonly effects: readonly ConversationEffect[]
}

const OPEN: ConversationEffect = { type: 'set-gate', gate: 'open' }
const CLOSED: ConversationEffect = { type: 'set-gate', gate: 'closed' }
const BARGE_IN: ConversationEffect = { type: 'set-gate', gate: 'barge-in' }
const DISCARD: ConversationEffect = { type: 'discard-utterance' }
const UNDUCK: ConversationEffect = { type: 'unduck' }

const stay = (state: ConversationState): ConversationTransition => ({ state, effects: [] })
/** Leave for `phase`: a held reply is no longer held, and only a reply still running keeps its barge-in. */
const to = (state: ConversationState, phase: ConversationPhase, effects: readonly ConversationEffect[] = []): ConversationTransition =>
  ({ state: { ...state, phase, resumeTo: null, bargeIn: state.bargeIn && isReplyPhase(phase) }, effects })
const when = (condition: boolean, effect: ConversationEffect): ConversationEffect[] => (condition ? [effect] : [])

export function reduceConversation(state: ConversationState, event: ConversationEvent): ConversationTransition {
  if (event.type === 'start') return start(state)
  if (!state.on) return stay(CONVERSATION_OFF)
  if (event.type === 'stop') return turnOff()
  if (event.type === 'failure') return pause(state)
  if (isHeld(state.phase)) return whileTheReplyIsHeld(state, event)
  const { phase } = state
  const capturingOrTranscribing = phase === 'capturing' || phase === 'transcribing'

  switch (event.type) {
    case 'interrupt':
      return interrupt(state)
    case 'stop-pressed':
      return isReplyPhase(phase) ? to(state, 'listening', [...cutTheReply(phase), OPEN]) : stay(state)
    case 'speech-start':
      return speechStart(state)
    case 'turn-end':
    case 'clip-ended':
      return phase === 'capturing' ? to(state, 'transcribing', [{ type: 'transcribe' }]) : stay(state)
    case 'clip-empty':
      return capturingOrTranscribing ? to(state, 'listening', [DISCARD]) : stay(state)
    case 'transcribed':
      return phase === 'transcribing' ? to(state, 'transcribing', [{ type: 'send-turn', text: event.text }]) : stay(state)
    case 'message-sent':
      return capturingOrTranscribing ? replyBegins(state, event) : stay(state)
    case 'send-failed':
    case 'reply-failed':
      return phase === 'generating' ? pause(state) : stay(state)
    case 'reply-done':
      return phase === 'generating' ? to(state, 'speaking') : stay(state)
    case 'speak-done':
      return phase === 'speaking' ? to(state, 'listening', [OPEN]) : stay(state)
    case 'speak-failed':
      return isReplyPhase(phase) ? pause(state) : stay(state)
    case 'tool-start':
      return phase === 'generating' ? to(state, 'generating', [{ type: 'say-filler', replyId: event.replyId }]) : stay(state)
    case 'cut-in':
      return stay(state)
  }
}

/** From anywhere, including mid-turn: a fresh turn begins, listening. Speech stops so it is not heard, a reply still
 *  being written is stopped, and an utterance already in hand (a candidate over a held reply too) is dropped so it is
 *  not sent twice. */
function start(state: ConversationState): ConversationTransition {
  const { phase } = state
  const held = isHeld(phase)
  return {
    state: { on: true, phase: 'listening', cascade: true, resumeTo: null, bargeIn: false },
    effects: [
      ...when(phase === 'speaking' || held, { type: 'stop-speaking' }),
      ...when(phase === 'generating' || (held && state.resumeTo === 'generating'), { type: 'stop-reply' }),
      ...when(phase === 'capturing' || phase === 'transcribing' || held, DISCARD),
      { type: 'open-mic' },
      OPEN,
    ],
  }
}

/** The turn failed: the loop pauses with the mic closed. A held reading is let go on, as any reading the failure did
 *  not cut goes on to its end. */
function pause(state: ConversationState): ConversationTransition {
  return to(state, 'idle', [...when(isHeld(state.phase), UNDUCK), { type: 'close-mic' }])
}

function turnOff(): ConversationTransition {
  return { state: CONVERSATION_OFF, effects: [DISCARD, { type: 'stop-speaking' }, { type: 'close-mic' }] }
}

/** The reply about to stream may be interrupted by speaking only on a cascade turn the wiring allowed it for. */
function replyBegins(state: ConversationState, sent: { cascade?: boolean; bargeInAllowed?: boolean }): ConversationTransition {
  const cascade = sent.cascade ?? true
  const bargeIn = cascade && (sent.bargeInAllowed ?? false)
  return {
    state: { ...state, phase: 'generating', cascade, resumeTo: null, bargeIn },
    effects: [bargeIn ? BARGE_IN : CLOSED, { type: 'commit-utterance' }],
  }
}

/** Speech resumes an utterance at speech-to-text; over a reply that may be interrupted it holds the reading first
 *  (arch 4.5 rule 1), and the gate opens to hear the candidate out. */
function speechStart(state: ConversationState): ConversationTransition {
  const { phase } = state
  if (phase === 'listening' || phase === 'transcribing') return to(state, 'capturing')
  if (!isReplyPhase(phase) || !state.bargeIn) return stay(state)
  return { state: { ...state, phase: 'ducked', resumeTo: phase }, effects: [{ type: 'duck' }, OPEN] }
}

function interrupt(state: ConversationState): ConversationTransition {
  switch (state.phase) {
    case 'listening': return to(state, 'capturing', [{ type: 'begin-capture' }])
    case 'idle': return to(state, 'capturing', [{ type: 'open-mic' }, { type: 'begin-capture' }])
    case 'speaking':
    case 'generating':
      return tapOverTheReply(state, state.phase)
    case 'capturing':
    case 'transcribing':
    case 'ducked':
    case 'confirming':
      return stay(state)
  }
}

/** A tap over a reply cuts it and listens to the user at once. Over a held reply the candidate is kept: it is the start
 *  of the turn. */
function tapOverTheReply(state: ConversationState, reply: ReplyPhase): ConversationTransition {
  return to(state, 'capturing', [...cutTheReply(reply), OPEN, { type: 'begin-capture' }])
}

/** The events that reach a held reply: start, stop and failure are decided before the phase is looked at. */
type HeldReplyEvent = Exclude<ConversationEvent, { type: 'start' | 'stop' | 'failure' }>

/** Ducked or confirming: the reading is held while what the user said is heard out and judged. Every event is named,
 *  so a new one cannot be swallowed here unnoticed. */
function whileTheReplyIsHeld(state: ConversationState, event: HeldReplyEvent): ConversationTransition {
  const reply = heldReply(state)
  switch (event.type) {
    case 'speech-start':
      return state.phase === 'confirming' ? stay({ ...state, phase: 'ducked' }) : stay(state)
    case 'turn-end':
      return state.phase === 'ducked' ? { state: { ...state, phase: 'confirming' }, effects: [{ type: 'transcribe-candidate' }] } : stay(state)
    case 'reply-done':
      return stay({ ...state, resumeTo: 'speaking' })
    case 'send-failed':
    case 'reply-failed':
      return reply === 'generating' ? pause(state) : stay(state)
    case 'clip-empty':
      return resumeTheReply(state, reply)
    case 'cut-in':
      return state.phase === 'confirming' ? judgeTheCutIn(state, reply, event) : stay(state)
    case 'interrupt':
      return tapOverTheReply(state, reply)
    case 'stop-pressed':
      return to(state, 'listening', [...cutTheReply(reply), DISCARD])
    case 'clip-ended':
    case 'transcribed':
    case 'message-sent':
    case 'speak-done':
    case 'speak-failed':
    case 'tool-start':
      return stay(state)
  }
}

/** Only words interrupt: they cut the reply, and the utterance they began is captured on as the user's turn, to be sent
 *  whole at its judged end (a short end cannot tell "Wait, um" from a finished sentence). */
function judgeTheCutIn(state: ConversationState, reply: ReplyPhase, cutIn: { verdict: CutInVerdict }): ConversationTransition {
  if (cutIn.verdict !== 'words') return resumeTheReply(state, reply)
  return to(state, 'capturing', [...cutTheReply(reply), { type: 'continue-turn' }])
}

/** Nothing that interrupts was said: the candidate goes, the reading goes on, the reply listens past its own voice. */
function resumeTheReply(state: ConversationState, reply: ReplyPhase): ConversationTransition {
  return to(state, reply, [UNDUCK, DISCARD, BARGE_IN])
}

function heldReply(state: ConversationState): ReplyPhase {
  if (state.resumeTo === null) throw new Error(`A held reply (${state.phase}) has no phase to resume to`)
  return state.resumeTo
}

const isReplyPhase = (phase: ConversationPhase): phase is ReplyPhase => phase === 'generating' || phase === 'speaking'
const isHeld = (phase: ConversationPhase): phase is HeldPhase => phase === 'ducked' || phase === 'confirming'

/** The loop's reply is still being written: streaming, or held while streaming. */
export const replyBeingWritten = (state: ConversationState): boolean =>
  state.phase === 'generating' || (isHeld(state.phase) && state.resumeTo === 'generating')

/** The loop owns a reply that is still being written or read, held or not: Stop goes to the loop (and to nothing else). */
export const replyIsRunning = (phase: ConversationPhase): boolean => isReplyPhase(phase) || isHeld(phase)

/** A reply interrupted by the user: the reading is cut and what was heard is taken first, then reported; a reply still
 *  being written is stopped too. */
function cutTheReply(reply: ReplyPhase): ConversationEffect[] {
  return [{ type: 'interrupt-speech' }, { type: 'report-heard' }, ...when(reply === 'generating', { type: 'stop-reply' })]
}

/** Every effect of a transition has fired; adopt its state. */
export function applyConversation(state: ConversationState, event: ConversationEvent): ConversationState {
  return reduceConversation(state, event).state
}
