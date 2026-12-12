// Full voice mode (GitHub #311): the wiring that drives the pure machine in lib/voice/conversation-mode.ts from
// ChatScreen's real pieces - the open microphone and speech worker (HandsFreeSession) for the user's turns, the
// existing send() for the message, the speaker for the reply, and the stream state for when the reply is done.
//
// What the machine never sees lives here:
//  - the session: one per run of the mode, opened inside the tap, its events turned into the machine's events, and
//    events from a session already stopped ignored;
//  - the fallback when no speech worker can run (arch §1.4 fallback 3): the dictation recorder, whose own phase then
//    says how a clip went, as before;
//  - transcription: the utterance goes where routeClip sends it (text through speech-to-text, or audio as it is), and
//    speech that resumes while it is transcribed keeps the utterance growing instead;
//  - how "the reply was read to the end" is observed (the speaker's active id clearing), and the small grace between
//    the stream ending and its last sentences reaching the speaker;
//  - the watchdog for a reply that never starts, because a send the chat refused leaves nothing to wait for;
//  - the privacy rules: the mic never opens in a hidden tab, and hiding the tab ends the mode instead of sending what
//    was heard so far;
//  - that the mode borrows the user's voice settings for as long as it is on and never rewrites them.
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
import { HandsFreeSession, type HandsFreeEvents } from '../../lib/voice/hands-free-session'
import type { VoiceClip } from '../../lib/voice/recorder'
import type { ReplyVoice } from '../../lib/voice/reply-voice'
import { speaker } from '../../lib/voice/tts'
import { useVoiceStore } from '../../stores/voice'
import type { VoicePhase } from './useVoiceInput'

/** What the loop needs from the microphone hook (the fallback recorder), narrowed so a test can stand in for it. */
export interface ConversationVoice {
  phase: VoicePhase
  start: () => Promise<void> | void
  /** Drop the recording, the pending choice or the transcription in progress. */
  cancel: () => void
}

/** The open microphone as the loop drives it; HandsFreeSession in the app. */
export type ConversationSession = Pick<
  HandsFreeSession,
  'start' | 'stop' | 'setGate' | 'commit' | 'discard' | 'resumeCapture' | 'forceTurnEnd'
>

export interface ConversationModeOptions {
  /** The dictation recorder: used only when no speech worker can run. */
  voice: ConversationVoice
  /** True while a reply is streaming in the open chat (live or on the daemon). */
  replyStreaming: boolean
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
}

/** The reply's last sentences are spoken from the saved message just after the stream ends: this
 *  long without the speaker picking the reply up means it is not being read. */
export const SPEAK_CLAIM_MS = 1500

/** A message was handed over and no reply started streaming in this long: the chat refused it or it failed, and there is
 *  nothing to wait for. */
export const REPLY_START_MS = 15_000

const TRANSCRIBE_FAILED = 'The recording could not be converted to text.'
const NO_SPEECH_TO_TEXT = 'Voice input needs speech-to-text. Set it up in Settings → Voice.'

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
  /** Something the loop did not start is being read aloud while it listens: the microphone must not hear it (QG-4). */
  const outsideReading = useRef(false)
  const recorderNeeded = useRef(() => {})
  const microphone = useOpenMicrophone(latest, stateRef, dispatch, () => recorderNeeded.current(), outsideReading)
  const recorder = useFallbackRecorder(latest, stateRef, dispatch, microphone.usesRecorder)
  recorderNeeded.current = () => {
    if (stateRef.current.on && stateRef.current.phase === 'listening' && !outsideReading.current) recorder.listen()
  }

  const runEffect = useCallback((effect: ConversationEffect) => {
    switch (effect.type) {
      case 'open-mic':
        if (!mayListen(latest.current.canListen)) dispatch({ type: 'failure', reason: 'mic' })
        else if (microphone.usesRecorder()) recorder.listen()
        else microphone.open()
        return
      case 'close-mic':
        microphone.close()
        recorder.cancel()
        return
      case 'set-gate':
        if (microphone.usesRecorder()) { if (effect.gate === 'open' && !outsideReading.current) recorder.listen() }
        else microphone.setGate(outsideReading.current ? 'closed' : effect.gate)
        return
      case 'begin-capture':
        if (microphone.usesRecorder() && !outsideReading.current) recorder.listen()
        return
      case 'discard-utterance':
        microphone.discard()
        recorder.cancel()
        return
      case 'transcribe':
        if (!microphone.usesRecorder()) void microphone.transcribe()
        return
      case 'send-turn':
        latest.current.sendText(effect.text)
        return
      case 'commit-utterance':
        microphone.commit()
        return
      case 'stop-speaking':
        replyVoice().stop()
        return
      case 'stop-reply':
        latest.current.stopReply()
        return
    }
  }, [dispatch, microphone, recorder, replyVoice])

  dispatchRef.current = (event: ConversationEvent) => {
    if (event.type === 'stop' && stateRef.current.on) latest.current.onStop?.()
    const t = reduceConversation(stateRef.current, event)
    stateRef.current = t.state
    setState(t.state)
    for (const effect of t.effects) runEffect(effect)
    if (t.state.on && t.state.phase === 'listening' && microphone.usesRecorder() && !outsideReading.current) recorder.listen()
  }

  const enable = useCallback(() => {
    if (!latest.current.canListen || !latest.current.enabled) return
    dispatch({ type: 'start' })
  }, [dispatch])
  const disable = useCallback(() => dispatch({ type: 'stop' }), [dispatch])
  const interrupt = useCallback(() => {
    const { phase } = stateRef.current
    if (phase === 'capturing' && !microphone.usesRecorder()) microphone.forceTurnEnd()
    if (phase === 'transcribing') dispatch({ type: 'clip-empty' }) // drop that utterance, then capture afresh
    dispatch({ type: 'interrupt' })
  }, [dispatch, microphone])
  const handsFree = useCallback(() => stateRef.current.on, [])

  recorder.useRecorderPhases(options.voice.phase)
  useReplyWatch(state.phase, options.replyStreaming, replyVoice, stateRef, dispatch, claimedReading)

  // QG-4: a message's Speak button (or anything else reading aloud) while the loop listens is the same half-duplex
  // case as the loop's own reply: the microphone stops hearing until the reading ends, and an utterance being captured
  // is dropped. The reading itself is left alone: the user asked for it.
  useEffect(() => {
    const check = (): void => {
      const reading = speaker.activeId()
      const { on, phase } = stateRef.current
      const listening = on && (phase === 'listening' || phase === 'capturing')
      if (reading !== null && reading !== claimedReading.current && listening && !outsideReading.current) {
        outsideReading.current = true
        if (microphone.usesRecorder()) recorder.cancel()
        else {
          microphone.setGate('closed')
          microphone.discard() // whatever the worker caught of the reading is not the user's
        }
        if (phase === 'capturing') dispatch({ type: 'clip-empty' })
      } else if (reading === null && outsideReading.current) {
        outsideReading.current = false
        if (!on || phase !== 'listening') return
        if (microphone.usesRecorder()) recorder.listen()
        else microphone.setGate('open')
      }
    }
    return speaker.subscribe(check)
  }, [dispatch, microphone, recorder])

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
    }
    microphone.close()
  }, [microphone, replyVoice])

  return { active: state.on, phase: state.phase, enable, disable, interrupt, emit: dispatch, handsFree }
}

type Latest = { readonly current: ConversationModeOptions }
type StateRef = { readonly current: ConversationState }
type Dispatch = (event: ConversationEvent) => void

/** A mic that opens in a hidden tab, or with no model to take what is said, is a turn that failed. */
function mayListen(canListen: boolean): boolean {
  return canListen && !(typeof document !== 'undefined' && document.visibilityState === 'hidden')
}

/** The open microphone and speech worker of one run of the mode, and the transcription of its utterances. */
function useOpenMicrophone(
  latest: Latest,
  stateRef: StateRef,
  dispatch: Dispatch,
  useRecorderInstead: () => void,
  outsideReading: { readonly current: boolean },
) {
  const session = useRef<ConversationSession | null>(null)
  const recorderInstead = useRef(false)
  const utterance = useRef<VoiceClip | null>(null)
  const transcription = useRef<AbortController | null>(null)

  const [microphone] = useState(() => {
    const abortTranscription = (): void => {
      transcription.current?.abort()
      transcription.current = null
    }

    const eventsFor = (owner: () => ConversationSession | null): HandsFreeEvents => {
      const current = (): boolean => session.current !== null && session.current === owner()
      return {
        speechStart: () => {
          if (!current() || outsideReading.current) return
          if (stateRef.current.phase === 'transcribing') {
            abortTranscription()
            session.current?.resumeCapture()
          }
          dispatch({ type: 'speech-start' })
        },
        turnEnd: (clip) => {
          if (!current() || outsideReading.current) return
          utterance.current = clip
          dispatch({ type: 'turn-end' })
        },
        clipEmpty: () => { if (current()) dispatch({ type: 'clip-empty' }) },
        degraded: (what) => {
          if (what !== 'worker' || !current()) return
          session.current = null
          recorderInstead.current = true
          useRecorderInstead()
        },
        failure: (e) => {
          if (!current()) return
          latest.current.notify?.(e.message)
          dispatch({ type: 'failure', reason: 'mic' })
        },
      }
    }

    const transcribe = async (): Promise<void> => {
      const clip = utterance.current
      utterance.current = null
      if (!clip) { dispatch({ type: 'clip-empty' }); return }
      const route = latest.current.clipRoute()
      if (route === 'audio') { latest.current.sendClip(clip); return }
      if (route !== 'text') {
        latest.current.notify?.(NO_SPEECH_TO_TEXT)
        dispatch({ type: 'failure', reason: 'stt' })
        return
      }
      const abort = new AbortController()
      transcription.current = abort
      let text: string
      try {
        text = await latest.current.transcribe(clip, abort.signal)
      } catch {
        if (abort.signal.aborted) return
        latest.current.notify?.(TRANSCRIBE_FAILED)
        dispatch({ type: 'clip-empty' })
        return
      }
      if (abort.signal.aborted) return
      transcription.current = null
      dispatch(text.trim() ? { type: 'transcribed', text } : { type: 'clip-empty' })
    }

    return {
      usesRecorder: (): boolean => recorderInstead.current,
      open: (): void => {
        if (session.current) return
        let made: ConversationSession | null = null
        const events = eventsFor(() => made)
        const opts = { patienceMs: useVoiceStore.getState().turnPatienceMs }
        made = latest.current.createSession?.(events, opts) ?? new HandsFreeSession(events, opts)
        session.current = made
        void made.start()
      },
      close: (): void => {
        abortTranscription()
        utterance.current = null
        session.current?.stop()
        session.current = null
      },
      setGate: (gate: 'open' | 'closed'): void => session.current?.setGate(gate),
      discard: (): void => {
        abortTranscription()
        utterance.current = null
        session.current?.discard()
      },
      commit: (): void => session.current?.commit(),
      forceTurnEnd: (): void => session.current?.forceTurnEnd(),
      transcribe,
    }
  })
  return microphone
}

/** The dictation recorder standing in for the speech worker (arch §1.4 fallback 3): opened for every turn while the loop
 *  listens, its own phase saying how each clip went. */
function useFallbackRecorder(latest: Latest, stateRef: StateRef, dispatch: Dispatch, usesRecorder: () => boolean) {
  /** The machine wants the recorder running and is waiting for it to be free. */
  const wantMic = useRef(false)
  /** This hook asked the recorder to drop a clip: its going idle is not an empty clip. */
  const cancelling = useRef(false)
  /** voice.start() was called and the recorder has not moved yet: asking again would start it twice. */
  const starting = useRef(false)
  const prevPhase = useRef<VoicePhase>('idle')

  const [recorder] = useState(() => {
    const tryStart = (): void => {
      if (!wantMic.current || !usesRecorder()) return
      const { voice, canListen } = latest.current
      if (voice.phase !== 'idle' || starting.current) return // tried again when the recorder settles
      wantMic.current = false
      if (!mayListen(canListen)) { dispatch({ type: 'failure', reason: 'mic' }); return }
      starting.current = true
      void voice.start()
    }
    return {
      tryStart,
      listen: (): void => {
        const { phase } = latest.current.voice
        if (starting.current || phase === 'starting' || phase === 'recording') return // already listening
        wantMic.current = true
        tryStart()
      },
      cancel: (): void => {
        wantMic.current = false
        if (!usesRecorder()) return
        cancelling.current = latest.current.voice.phase !== 'idle'
        latest.current.voice.cancel()
      },
    }
  })

  /** The recorder's own phase says how a clip ended: starting -> recording is the user's turn being captured;
   *  recording -> transcribing a clip on its way; recording or transcribing -> idle a dropped one (no speech,
   *  cancelled, an empty transcription); starting -> idle a microphone that was denied or would not open. */
  const useRecorderPhases = (voicePhase: VoicePhase): void => {
    useEffect(() => {
      const was = prevPhase.current
      prevPhase.current = voicePhase
      if (was !== voicePhase) starting.current = false
      if (voicePhase === 'idle' && cancelling.current) {
        cancelling.current = false
      } else if (was !== voicePhase && stateRef.current.on && usesRecorder()) {
        recorderEvent(was, voicePhase)
      }
      recorder.tryStart()
    }, [voicePhase])
  }

  const recorderEvent = (was: VoicePhase, now: VoicePhase): void => {
    if (now === 'choosing') {
      // "Send as audio or convert to text?" needs a hand: hands-free never asks, so a clip that lands here is dropped.
      cancelling.current = true
      latest.current.voice.cancel()
      dispatch({ type: 'clip-empty' })
    } else if (was === 'starting' && now === 'recording') {
      dispatch({ type: 'speech-start' })
    } else if (was === 'recording' && now === 'transcribing') {
      dispatch({ type: 'clip-ended' })
    } else if (was === 'starting' && now === 'idle') {
      dispatch({ type: 'failure', reason: 'mic' })
    } else if (now === 'idle' && (was === 'recording' || was === 'transcribing')) {
      dispatch({ type: 'clip-empty' })
    }
  }

  return { ...recorder, useRecorderPhases }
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
