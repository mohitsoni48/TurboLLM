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
// - The gate is closed from the moment a message is sent until the reply has been read to the end: an open gate
//   while the reply is spoken would hear TurboLLM's own voice and send it back as the user's next turn.
// - An empty utterance (nothing heard, an empty transcription) goes back to listening with the mic still open.
// - A failure (the mic, speech-to-text, the worker, a refused send, a reply that failed or could not be read) ends the
//   turn and closes the mic: the phase goes to idle and `on` stays true. The next tap opens the mic again.
// - A tap on the mic captures now, from listening, idle, or over a reply (stopping it first). While capturing, the
//   wiring ends the turn on the tap.
// - P3a: a tap or Stop over a reply (written or still read) cuts the reading, reports what of it was heard (the daemon
//   keeps only that, ADR-464), and stops a reply still being written. The heard text is taken before it is reported.
// - Turning the mode off drops the utterance, stops the speech and closes the mic. A reply that is still being
//   written is left to finish: it belongs to the normal chat again.
// - Events that arrive while the mode is off, or for a phase that has moved on, change nothing.

export type ConversationPhase = 'idle' | 'listening' | 'capturing' | 'transcribing' | 'generating' | 'speaking'

export interface ConversationState {
  readonly on: boolean
  readonly phase: ConversationPhase
  readonly cascade: boolean
}

export const CONVERSATION_OFF: ConversationState = { on: false, phase: 'idle', cascade: true }

/** What the speech worker does with the microphone: listen (`open`) or drop every frame (`closed`). */
export type MicGate = 'open' | 'closed'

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
  /** The user's turn became a message handed to the chat. `cascade` is false for a pure-voice turn. */
  | { type: 'message-sent'; cascade?: boolean }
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
  | { type: 'send-turn'; text: string }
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

const stay = (state: ConversationState): ConversationTransition => ({ state, effects: [] })
const to = (state: ConversationState, phase: ConversationPhase, effects: readonly ConversationEffect[] = []): ConversationTransition =>
  ({ state: { ...state, phase }, effects })
const when = (condition: boolean, effect: ConversationEffect): ConversationEffect[] => (condition ? [effect] : [])

export function reduceConversation(state: ConversationState, event: ConversationEvent): ConversationTransition {
  if (event.type === 'start') return start(state.phase)
  if (!state.on) return stay(CONVERSATION_OFF)
  const { phase } = state
  const capturingOrTranscribing = phase === 'capturing' || phase === 'transcribing'

  switch (event.type) {
    case 'stop':
      return {
        state: CONVERSATION_OFF,
        effects: [{ type: 'discard-utterance' }, { type: 'stop-speaking' }, { type: 'close-mic' }],
      }
    case 'interrupt':
      return interrupt(state)
    case 'stop-pressed':
      return replyIsRunning(phase) ? to(state, 'listening', [...cutTheReply(phase), OPEN]) : stay(state)
    case 'speech-start':
      return phase === 'listening' || phase === 'transcribing' ? to(state, 'capturing') : stay(state)
    case 'turn-end':
    case 'clip-ended':
      return phase === 'capturing' ? to(state, 'transcribing', [{ type: 'transcribe' }]) : stay(state)
    case 'clip-empty':
      return capturingOrTranscribing ? to(state, 'listening', [{ type: 'discard-utterance' }]) : stay(state)
    case 'transcribed':
      return phase === 'transcribing' ? to(state, 'transcribing', [{ type: 'send-turn', text: event.text }]) : stay(state)
    case 'message-sent':
      return capturingOrTranscribing
        ? { state: { ...state, phase: 'generating', cascade: event.cascade ?? true }, effects: [CLOSED, { type: 'commit-utterance' }] }
        : stay(state)
    case 'send-failed':
    case 'reply-failed':
      return phase === 'generating' ? to(state, 'idle', [{ type: 'close-mic' }]) : stay(state)
    case 'reply-done':
      return phase === 'generating' ? to(state, 'speaking') : stay(state)
    case 'speak-done':
      return phase === 'speaking' ? to(state, 'listening', [OPEN]) : stay(state)
    case 'speak-failed':
      return replyIsRunning(phase) ? to(state, 'idle', [{ type: 'close-mic' }]) : stay(state)
    case 'tool-start':
      return phase === 'generating' ? to(state, 'generating', [{ type: 'say-filler', replyId: event.replyId }]) : stay(state)
    case 'failure':
      return to(state, 'idle', [{ type: 'close-mic' }])
  }
}

/** From anywhere, including mid-turn: a fresh turn begins, listening. Speech stops so it is not heard, a reply still
 *  being written is stopped, and an utterance already in hand is dropped so it is not sent twice. */
function start(phase: ConversationPhase): ConversationTransition {
  return {
    state: { on: true, phase: 'listening', cascade: true },
    effects: [
      ...when(phase === 'speaking', { type: 'stop-speaking' }),
      ...when(phase === 'generating', { type: 'stop-reply' }),
      ...when(phase === 'capturing' || phase === 'transcribing', { type: 'discard-utterance' }),
      { type: 'open-mic' },
      OPEN,
    ],
  }
}

function interrupt(state: ConversationState): ConversationTransition {
  switch (state.phase) {
    case 'listening': return to(state, 'capturing', [{ type: 'begin-capture' }])
    case 'idle': return to(state, 'capturing', [{ type: 'open-mic' }, { type: 'begin-capture' }])
    case 'speaking':
    case 'generating':
      return to(state, 'capturing', [...cutTheReply(state.phase), OPEN, { type: 'begin-capture' }])
    case 'capturing':
    case 'transcribing':
      return stay(state)
  }
}

/** The loop owns a reply that is still being written or read: Stop goes to the loop (and to nothing else). */
export const replyIsRunning = (phase: ConversationPhase): boolean => phase === 'generating' || phase === 'speaking'

/** A reply interrupted by the user: the reading is cut and what was heard is taken first, then reported; a reply still
 *  being written is stopped too. */
function cutTheReply(phase: ConversationPhase): ConversationEffect[] {
  return [{ type: 'interrupt-speech' }, { type: 'report-heard' }, ...when(phase === 'generating', { type: 'stop-reply' })]
}

/** Every effect of a transition has fired; adopt its state. */
export function applyConversation(state: ConversationState, event: ConversationEvent): ConversationState {
  return reduceConversation(state, event).state
}
