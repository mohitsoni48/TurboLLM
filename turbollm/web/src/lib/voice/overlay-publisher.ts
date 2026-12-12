// What the voice overlay shows (arch §2.10), told by the conversation: the state word, the captions and the notice,
// written to the voice view store on every transition, word and tool change. Kept out of React (arch A9) and out of the
// hook that drives the conversation (review P4 Q-6), so it is tested on its own store.
import type { ConversationEvent, ConversationState } from './conversation-mode'
import { ANSWER_NEEDED_NOTICE } from './reply-needs-answer'
import type { SpeechProgress } from './tts'
import { VOICE_VIEW_OFF, voiceLabel, voiceView, type VoiceLabel, type VoiceView, type VoiceViewStore } from './voice-view'

const BASIC_TURN_DETECTION = 'Using basic end-of-turn detection'
const NO_MODEL_READY = 'No model is ready to answer. Load one to go on.'
const INTERRUPTED_SHOWN_MS = 500

/** PURE: why the loop paused, in a few words (the toast that came with it has the detail). */
function pausedBecause(event: ConversationEvent): string {
  switch (event.type) {
    case 'failure':
      return failedBecause(event.reason)
    case 'send-failed': return 'The message could not be sent.'
    case 'reply-failed': return 'The reply did not come through.'
    case 'speak-failed': return 'The reply could not be read aloud.'
    default: return 'The conversation paused.'
  }
}

function failedBecause(reason: Extract<ConversationEvent, { type: 'failure' }>['reason']): string {
  if (reason === 'stt') return 'Speech-to-text did not work.'
  return reason === 'unavailable' ? NO_MODEL_READY : 'The microphone stopped.'
}

/** PURE: what one transition does to the captions. The user's words show once transcribed; a new turn being heard
 *  clears both lines (the waveform shows the user is heard). */
function captionsAfter(event: ConversationEvent, state: ConversationState): Partial<VoiceView> {
  if (event.type === 'transcribed') return { userCaption: event.text }
  const newTurn = event.type === 'start' || (state.phase === 'capturing' && (event.type === 'speech-start' || event.type === 'interrupt'))
  return newTurn ? { userCaption: '', assistantCaption: null } : {}
}

/** PURE: the one notice the overlay shows, of those that apply: a reply waiting on the user first (the user has to act),
 *  then why the loop paused, then that detection fell back (review P4 B-4). */
export function noticeOf(parts: { answerNeeded: boolean; paused: string | null; detection: string | null }): string | null {
  if (parts.answerNeeded) return ANSWER_NEEDED_NOTICE
  return parts.paused ?? parts.detection
}

/** What the voice overlay shows, written to the voice view store. It is the notice's only writer. */
export class OverlayPublisher {
  private pausedNotice: string | null = null
  private detectionNotice: string | null = null
  /** The screen says the latest reply waits on the user (a card below the overlay). */
  private answerNeeded = false
  /** The reply of this turn has begun to be read. */
  private spoke = false
  /** "Interrupted" shows for a moment after a tap or Stop cut the reply (PG-10). */
  private interruptedFor: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly store: VoiceViewStore = voiceView) {}

  transition(event: ConversationEvent, before: ConversationState, after: ConversationState, toolPending: boolean): void {
    if (!after.on) {
      if (before.on) this.off()
      return
    }
    if (after.phase === 'generating' && before.phase !== 'generating') this.spoke = false
    this.pausedNotice = this.pausedNoticeAfter(event, before, after)
    this.store.patch({ phase: after.phase, label: this.label(after, toolPending), ...captionsAfter(event, after) })
    this.publishNotice()
  }

  speech(progress: SpeechProgress, state: ConversationState, toolPending: boolean): void {
    // A filler (said while a tool runs) is sound, not the reply being heard: no caption, and not "Speaking".
    if (!state.on || progress.kind === 'filler') return
    if ('word' in progress) {
      this.store.patch({ assistantCaption: { text: progress.piece, spokenTo: progress.at + progress.word.length } })
    } else if (progress.state === 'start') {
      this.readingStarted(state, toolPending)
    }
  }

  /** The reply of this turn began to be heard: through the speaker, or a spoken reply's own audio playing. */
  readingStarted(state: ConversationState, toolPending: boolean): void {
    if (!state.on || this.spoke) return
    this.spoke = true
    this.relabel(state, toolPending)
  }

  interrupted(over: () => void): void {
    if (this.interruptedFor !== null) clearTimeout(this.interruptedFor)
    this.interruptedFor = setTimeout(() => {
      this.interruptedFor = null
      over()
    }, INTERRUPTED_SHOWN_MS)
    this.store.patch({ label: 'interrupted' })
  }

  /** The user asked to go on (Resume) and nothing can take the turn: the loop stays paused and says why. */
  cannotListen(state: ConversationState): void {
    if (!state.on) return
    this.pausedNotice = NO_MODEL_READY
    this.publishNotice()
  }

  answerNeededIs(needed: boolean, state: ConversationState): void {
    this.answerNeeded = needed
    if (state.on) this.publishNotice()
  }

  relabel(state: ConversationState, toolPending: boolean): void {
    if (state.on) this.store.patch({ label: this.label(state, toolPending) })
  }

  detectionFellBack(state: ConversationState, toolPending: boolean): void {
    if (!state.on) return
    this.detectionNotice = BASIC_TURN_DETECTION
    this.relabel(state, toolPending)
    this.publishNotice()
  }

  off(): void {
    this.pausedNotice = null
    this.detectionNotice = null
    this.spoke = false
    if (this.interruptedFor !== null) clearTimeout(this.interruptedFor)
    this.interruptedFor = null
    this.store.patch(VOICE_VIEW_OFF)
  }

  /** A pause gets its reason; it lasts while the loop stays paused, and goes once it listens again. */
  private pausedNoticeAfter(event: ConversationEvent, before: ConversationState, after: ConversationState): string | null {
    if (after.phase !== 'idle') return null
    return before.phase === 'idle' ? this.pausedNotice : pausedBecause(event)
  }

  private label(state: ConversationState, toolPending: boolean): VoiceLabel {
    if (this.interruptedFor !== null) return 'interrupted'
    return voiceLabel(state.phase, { toolPending, speaking: this.spoke })
  }

  private publishNotice(): void {
    this.store.patch({ notice: noticeOf({ answerNeeded: this.answerNeeded, paused: this.pausedNotice, detection: this.detectionNotice }) })
  }
}
