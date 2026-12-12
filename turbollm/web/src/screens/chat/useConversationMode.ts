// Full voice mode (GitHub #311): the wiring that drives the pure machine in lib/voice/conversation-mode.ts from
// ChatScreen's real pieces - the open microphone and speech worker (HandsFreeSession) for the user's turns, the
// existing send() for the message, the speaker for the reply, and the stream state for when the reply is done.
//
// The microphone side (the session or the fallback recorder, the utterance, its transcription and send) is
// lib/voice/conversation-microphone.ts, a plain class this hook holds for the life of the screen. What lives here:
//  - performing the machine's effects in order, the microphone's through that class and the reply's here;
//  - how "the reply was read to the end" is observed (the speaker's active id clearing), and the small grace between
//    the stream ending and its last sentences reaching the speaker;
//  - the watchdog for a reply that never starts, because a send the chat refused leaves nothing to wait for;
//  - the privacy rules: the mic never opens in a hidden tab, and hiding the tab ends the mode instead of sending what
//    was heard so far;
//  - that the mode borrows the user's voice settings for as long as it is on and never rewrites them;
//  - what the voice overlay shows (plan P4-9): the state word, the captions and the notice, published to the voice
//    view store on every transition, word and tool change, never through React state (arch A9).
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ClipRoute } from '../../lib/voice/clip-route'
import {
  CONVERSATION_OFF,
  reduceConversation,
  type ConversationEffect,
  type ConversationEvent,
  type ConversationPhase,
  type ConversationState,
} from '../../lib/voice/conversation-mode'
import { ConversationMicrophone, type ConversationSession } from '../../lib/voice/conversation-microphone'
import type { HandsFreeEvents } from '../../lib/voice/hands-free-session'
import type { VoiceClip } from '../../lib/voice/recorder'
import type { ReplyVoice } from '../../lib/voice/reply-voice'
import { speaker, type SpeechProgress } from '../../lib/voice/tts'
import { VOICE_VIEW_OFF, voiceLabel, voiceView, type VoiceView } from '../../lib/voice/voice-view'
import { useVoiceStore } from '../../stores/voice'
import type { VoicePhase } from './useVoiceInput'

/** What the loop needs from the microphone hook (the fallback recorder), narrowed so a test can stand in for it. */
export interface ConversationVoice {
  phase: VoicePhase
  start: () => Promise<void> | void
  /** Drop the recording, the pending choice or the transcription in progress. */
  cancel: () => void
}

export type { ConversationSession }

export interface ConversationModeOptions {
  /** The dictation recorder: used only when no speech worker can run. */
  voice: ConversationVoice
  /** True while a reply is streaming in the open chat (live or on the daemon). */
  replyStreaming: boolean
  /** A tool of the reply being written is running (the overlay says "Using a tool"). */
  toolPending?: boolean
  /** A model is ready to take a message: without one the mic is not opened for a turn. */
  canListen: boolean
  /** The open chat. Moving to another chat, or to a new one, ends the loop; the chat being created by this loop's first
   *  message (null to its new id) does not. */
  chatKey: string | null
  /** Stop the reply that is still being written (barge-in). */
  stopReply: () => void
  /** The Settings → Voice opt-in for the beta. The master switch: the mode cannot be turned on without it, and turning it off
   *  while the mode is on ends the mode (so a composer that no longer offers it cannot keep a live loop running). */
  enabled: boolean
  /** End mode-owned output, including queued speech and current manual or
   *  always-on reading. Does not cancel generation. */
  onStop?: () => void
  /** What the reply is heard through: the browser's speaker by default, or the player of a spoken reply's own audio. */
  replyVoice?: () => ReplyVoice
  /** Speech-to-text for one utterance. */
  transcribe: (clip: VoiceClip, signal: AbortSignal) => Promise<string>
  /** Where an utterance goes now (routeClip, hands-free). */
  clipRoute: () => ClipRoute
  /** Send the user's words as the next message; the screen tells the loop through sendForConversation. */
  sendText: (text: string) => void
  /** Send the utterance as audio (a model that hears it); the screen tells the loop through sendForConversation. */
  sendClip: (clip: VoiceClip) => void
  /** Something to tell the user (a microphone or transcription failure). */
  notify?: (message: string) => void
  /** How the open microphone is made; tests pass a fake. */
  createSession?: (events: HandsFreeEvents, opts: { patienceMs: number }) => ConversationSession
}

export interface ConversationMode {
  /** The mode is on (the phase may be idle between turns). */
  active: boolean
  phase: ConversationPhase
  enable: () => void
  disable: () => void
  /** One tap on the mic while on: capture now, barge-in, or the end of the turn being captured. */
  interrupt: () => void
  /** Feed an event from the wiring around it (the message was sent or refused). */
  emit: (event: ConversationEvent) => void
  /** Whether the mode is on right now, for callers that must not wait for a render. */
  handsFree: () => boolean
  /** The open microphone's analyser, for the overlay's waveform (null while it is closed). */
  level: () => AnalyserNode | null
}

/** The reply's last sentences are spoken from the saved message just after the stream ends: this
 *  long without the speaker picking the reply up means it is not being read. */
export const SPEAK_CLAIM_MS = 1500

/** A message was handed over and no reply started streaming in this long: the chat refused it or it failed, and there is
 *  nothing to wait for. */
export const REPLY_START_MS = 15_000


export function useConversationMode(options: ConversationModeOptions): ConversationMode {
  const [state, setState] = useState<ConversationState>(CONVERSATION_OFF)
  const stateRef = useRef<ConversationState>(CONVERSATION_OFF)
  const latest = useRef(options)
  latest.current = options
  /** What the reply is heard through now (the browser's speaker unless the screen says otherwise). */
  const replyVoice = useCallback((): ReplyVoice => latest.current.replyVoice?.() ?? speaker, [])
  const dispatchRef = useRef<(event: ConversationEvent) => void>(() => {})
  const dispatch = useCallback((event: ConversationEvent) => dispatchRef.current(event), [])

  /** The reply reading this loop claimed for its turn (useReplyWatch); any other reading is someone else's. */
  const claimedReading = useRef<string | null>(null)
  const [overlay] = useState(() => new OverlayPublisher())
  const [microphone] = useState(() => new ConversationMicrophone({
    degraded: () => overlay.detectionFellBack(stateRef.current, latest.current.toolPending ?? false),
    dispatch: (event) => dispatchRef.current(event),
    state: () => stateRef.current,
    options: () => ({
      ...latest.current,
      recorder: latest.current.voice,
      patienceMs: useVoiceStore.getState().turnPatienceMs,
    }),
    reading: () => speaker.activeId(),
    claim: claimedReading,
  }))

  const runEffect = useCallback((effect: ConversationEffect) => {
    switch (effect.type) {
      case 'stop-speaking':
      case 'interrupt-speech':
        replyVoice().stop()
        return
      case 'report-heard':
        return
      case 'stop-reply':
        latest.current.stopReply()
        return
      default:
        microphone.run(effect)
    }
  }, [microphone, replyVoice])

  dispatchRef.current = (event: ConversationEvent) => {
    if (event.type === 'stop' && stateRef.current.on) latest.current.onStop?.()
    const before = stateRef.current
    const t = reduceConversation(before, event)
    stateRef.current = t.state
    setState(t.state)
    overlay.transition(event, before, t.state, latest.current.toolPending ?? false)
    for (const effect of t.effects) runEffect(effect)
    microphone.reconsider()
  }

  const enable = useCallback(() => {
    if (!latest.current.canListen || !latest.current.enabled) return
    dispatch({ type: 'start' })
  }, [dispatch])
  const disable = useCallback(() => dispatch({ type: 'stop' }), [dispatch])
  const interrupt = useCallback(() => {
    microphone.beforeInterrupt()
    dispatch({ type: 'interrupt' })
  }, [dispatch, microphone])
  const handsFree = useCallback(() => stateRef.current.on, [])
  const level = useCallback(() => microphone.level(), [microphone])

  useRecorderPhases(microphone, options.voice.phase)
  useOverlayFollowsReply(overlay, state.on, options.toolPending ?? false, stateRef)
  useReplyWatch(state.phase, options.replyStreaming, replyVoice, stateRef, dispatch, claimedReading)

  // QG-4: a message's Speak button (or anything else reading aloud) while the loop listens is the same half-duplex
  // case as the loop's own reply: the microphone stops hearing until the reading ends, and an utterance being captured
  // is dropped. The reading itself is left alone: the user asked for it.
  useEffect(() => {
    microphone.reconsider()
    return speaker.subscribe(() => microphone.reconsider())
  }, [microphone])

  // Nothing is heard while the page is not on screen: the mode ends instead of sending what was heard so far.
  useEffect(() => {
    const onHide = (): void => {
      if (document.visibilityState === 'hidden' && stateRef.current.on) dispatch({ type: 'stop' })
    }
    document.addEventListener('visibilitychange', onHide)
    return () => document.removeEventListener('visibilitychange', onHide)
  }, [dispatch])

  // The opt-in revoked (in Settings, or in another tab: see the store's storage listener) ends the mode, whatever is mid-flight.
  const enabled = options.enabled
  const prevEnabled = useRef(enabled)
  useEffect(() => {
    const was = prevEnabled.current
    prevEnabled.current = enabled
    if (was && !enabled && stateRef.current.on) dispatch({ type: 'stop' })
  }, [enabled, dispatch])

  // Eject/model loading can abort a send before any stream metadata exists.
  // End the turn immediately rather than waiting for the reply-start watchdog.
  useEffect(() => {
    if (!options.canListen && stateRef.current.on && stateRef.current.phase === 'generating') {
      dispatch({ type: 'reply-failed' })
    }
  }, [options.canListen, dispatch])

  // Another chat, or a new one, is not this loop's: the mode ends. The new chat a first message creates is.
  const chatKey = options.chatKey
  const prevChatKey = useRef(chatKey)
  useEffect(() => {
    const was = prevChatKey.current
    prevChatKey.current = chatKey
    if (was !== null && was !== chatKey && stateRef.current.on) dispatch({ type: 'stop' })
  }, [chatKey, dispatch])

  // Leaving the screen with the mode on: nothing keeps the speaker claimed or the microphone open for a chat nobody
  // is looking at. (useVoiceInput separately ends a fallback recording itself.)
  useEffect(() => () => {
    if (stateRef.current.on) {
      stateRef.current = CONVERSATION_OFF
      replyVoice().stop()
      overlay.off()
    }
    microphone.dispose()
  }, [microphone, overlay, replyVoice])

  return { active: state.on, phase: state.phase, enable, disable, interrupt, emit: dispatch, handsFree, level }
}

type StateRef = { readonly current: ConversationState }
type Dispatch = (event: ConversationEvent) => void

/** The reply's words and its tools, told to the overlay while the mode is on. */
function useOverlayFollowsReply(overlay: OverlayPublisher, on: boolean, toolPending: boolean, stateRef: StateRef): void {
  useEffect(() => {
    if (!on) return
    return speaker.onProgress((progress) => overlay.speech(progress, stateRef.current, toolPending))
  }, [overlay, on, toolPending, stateRef])
  useEffect(() => { overlay.relabel(stateRef.current, toolPending) }, [overlay, toolPending, stateRef])
}

const BASIC_TURN_DETECTION = 'Using basic end-of-turn detection'

/** PURE: why the loop paused, in a few words (the toast that came with it has the detail). */
function pausedBecause(event: ConversationEvent): string {
  switch (event.type) {
    case 'failure':
      return event.reason === 'stt' ? 'Speech-to-text did not work.' : 'The microphone stopped.'
    case 'send-failed': return 'The message could not be sent.'
    case 'reply-failed': return 'The reply did not come through.'
    case 'speak-failed': return 'The reply could not be read aloud.'
    default: return 'The conversation paused.'
  }
}

/** PURE: what one transition does to the captions. The user's words show once transcribed; a new turn being heard
 *  clears both lines (the waveform shows the user is heard). */
function captionsAfter(event: ConversationEvent, state: ConversationState): Partial<VoiceView> {
  if (event.type === 'transcribed') return { userCaption: event.text }
  const newTurn = event.type === 'start' || (state.phase === 'capturing' && (event.type === 'speech-start' || event.type === 'interrupt'))
  return newTurn ? { userCaption: '', assistantCaption: null } : {}
}

/** What the voice overlay shows, written to the voice view store. It writes the notice only when its own notice
 *  changes, so a notice the screen wrote ("Your answer is needed below.") is not wiped by the next transition. */
class OverlayPublisher {
  private pausedNotice: string | null = null
  private detectionNotice: string | null = null
  private ownNotice: string | null = null
  /** The reply of this turn has begun to be read. */
  private spoke = false

  transition(event: ConversationEvent, before: ConversationState, after: ConversationState, toolPending: boolean): void {
    if (!after.on) {
      if (before.on) this.off()
      return
    }
    if (after.phase === 'generating' && before.phase !== 'generating') this.spoke = false
    this.pausedNotice = after.phase !== 'idle' ? null : before.phase === 'idle' ? this.pausedNotice : pausedBecause(event)
    voiceView.patch({ phase: after.phase, label: this.label(after, toolPending), ...captionsAfter(event, after) })
    this.publishNotice()
  }

  speech(progress: SpeechProgress, state: ConversationState, toolPending: boolean): void {
    if (!state.on) return
    if ('word' in progress) {
      voiceView.patch({ assistantCaption: { text: progress.piece, spokenTo: progress.at + progress.word.length } })
    } else if (progress.state === 'start' && !this.spoke) {
      this.spoke = true
      this.relabel(state, toolPending)
    }
  }

  relabel(state: ConversationState, toolPending: boolean): void {
    if (state.on) voiceView.patch({ label: this.label(state, toolPending) })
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
    this.ownNotice = null
    this.spoke = false
    voiceView.patch({ ...VOICE_VIEW_OFF, collapsed: voiceView.get().collapsed })
  }

  private label(state: ConversationState, toolPending: boolean) {
    return voiceLabel(state.phase, { toolPending, speaking: this.spoke })
  }

  private publishNotice(): void {
    const notice = this.pausedNotice ?? this.detectionNotice
    if (notice === this.ownNotice) return
    this.ownNotice = notice
    voiceView.patch({ notice })
  }
}

/** The dictation recorder's phase, followed for the microphone (it matters only once no speech worker can run). */
function useRecorderPhases(microphone: ConversationMicrophone, phase: VoicePhase): void {
  useEffect(() => microphone.recorderPhaseChanged(phase), [microphone, phase])
}

/** The reply: once the message is handed over, wait for it to start streaming (or give up), then for it to end and be
 *  read to the end. */
function useReplyWatch(
  phase: ConversationPhase,
  replyStreaming: boolean,
  replyVoice: () => ReplyVoice,
  stateRef: StateRef,
  dispatch: Dispatch,
  claimedReading: { current: string | null },
): void {
  const sawReply = useRef(false)
  /** A reading of this turn's reply that already ended complete: the player plays a short reply out, and hears its
   *  `done`, before the page sees the stream end. Never the browser speaker's, which reads other messages too and whose
   *  path is as it always was; a player's outcome is only ever the reply it was armed for (StreamPlayer.arm clears it). */
  const readingFinishedThisTurn = useCallback((): string | null => {
    const voice = replyVoice()
    if (voice === speaker) return null
    const outcome = voice.lastOutcome()
    return outcome?.completed ? outcome.id : null
  }, [replyVoice])

  useEffect(() => {
    if (phase !== 'generating') { sawReply.current = false; return }
    if (replyStreaming) { sawReply.current = true; return }
    if (!sawReply.current) {
      const giveUp = setTimeout(() => dispatch({ type: 'reply-failed' }), REPLY_START_MS)
      return () => clearTimeout(giveUp)
    }
    // Streaming ended. Spoken from the first complete sentence, so by now the speaker already holds this reply - or
    // picks its last sentences up within the grace.
    const claimedAt = Date.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = (): void => {
      if (stateRef.current.phase !== 'generating') return
      const reading = replyVoice().activeId() ?? readingFinishedThisTurn()
      if (reading !== null) {
        claimedReading.current = reading
        dispatch({ type: 'reply-done' })
        return
      }
      if (Date.now() - claimedAt >= SPEAK_CLAIM_MS) dispatch({ type: 'speak-failed' })
      else timer = setTimeout(check, 150)
    }
    check()
    return () => clearTimeout(timer)
  }, [phase, replyStreaming, replyVoice, readingFinishedThisTurn, stateRef, dispatch])

  // The reply read to its end: the speaker goes silent. Then the gate reopens (the machine's speak-done effect), and only
  // then - an open gate would hear the reply itself. Checked once on subscribing too: a short reply can finish before
  // this effect has registered.
  useEffect(() => {
    if (phase !== 'speaking') return
    const readingId = claimedReading.current
    const voice = replyVoice()
    const check = (): void => {
      if (voice.activeId() !== null) return
      const outcome = voice.lastOutcome()
      dispatch({ type: outcome?.id === readingId && outcome.completed ? 'speak-done' : 'speak-failed' })
    }
    const unsubscribe = voice.subscribe(check)
    check()
    return unsubscribe
  }, [phase, replyVoice, dispatch])
}
