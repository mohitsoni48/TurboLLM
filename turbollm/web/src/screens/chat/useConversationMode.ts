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
//  - the heard report when a tap or Stop cuts the loop's own reply (only what was heard is kept, ADR-464), and the wait
//    before the next turn: the report (at most 1 s) and the stopped reply letting go, on every way a turn is sent.
//  - interrupting by speaking (plan P3b-8): whether the reply may be, read when its message is sent; holding the
//    reading when the user is heard over it; and the words the reading said lately, which a candidate that only
//    repeats them (the reply's own echo) is judged against.
import { useCallback, useEffect, useRef, useState } from 'react'
import { reportHeardChars } from '../../lib/chat-api'
import type { ToolCallListener } from '../../lib/chat-session'
import type { ClipRoute } from '../../lib/voice/clip-route'
import {
  CONVERSATION_OFF,
  reduceConversation,
  replyBeingWritten,
  replyIsRunning,
  type ConversationEffect,
  type ConversationEvent,
  type ConversationPhase,
  type ConversationState,
} from '../../lib/voice/conversation-mode'
import { ConversationMicrophone, type ConversationSession, type SessionOptions } from '../../lib/voice/conversation-microphone'
import {
  PAUSE_RELIABLE, bargeInAllowed, currentEngineFamily, headphonesNeededToInterrupt, type EchoProfile,
} from '../../lib/voice/echo-policy'
import { ENGLISH_FILLERS, FillerGate, RotatingFillers, toolCallAsksForFiller } from '../../lib/voice/fillers'
import type { HandsFreeEvents, HandsFreeHealth } from '../../lib/voice/hands-free-session'
import { RecentBotSpeech } from '../../lib/voice/recent-bot-speech'
import type { VoiceClip } from '../../lib/voice/recorder'
import type { ReplyVoice } from '../../lib/voice/reply-voice'
import { heardMarkdownChars } from '../../lib/voice/heard-text'
import { setTtsPauseReliable, speaker, type HeardReading } from '../../lib/voice/tts'
import { OverlayPublisher } from '../../lib/voice/overlay-publisher'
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
  /** The latest reply waits on the user below the overlay (an approval, a routine card): the overlay says so. */
  answerNeeded?: boolean
  /** A model is ready to take a message: without one the mic is not opened for a turn. */
  canListen: boolean
  /** The open chat. Moving to another chat, or to a new one, ends the loop; the chat being created by this loop's first
   *  message (null to its new id) does not. */
  chatKey: string | null
  /** Stop the reply that is still being written (a tap or Stop over it); settles once the chat let it go. */
  stopGeneration: () => Promise<void>
  /** The reply streaming in the open chat, if one is. */
  liveReplyId: () => string | null
  /** Its Markdown so far. */
  liveContent: () => string | null
  /** A saved reply's Markdown, if the chat has it. */
  replyMarkdown: (replyId: string) => string | null
  /** Hear the chat's tool calls as they arrive (ChatSession.onToolCall): a tool starting gets a short filler. */
  onToolCall: (listener: ToolCallListener) => () => void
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
  createSession?: (events: HandsFreeEvents, opts: SessionOptions) => ConversationSession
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
  /** Send the user's turn once an interrupted reply has settled (its heard report, at most 1 s, and its stop): for a turn
   *  the screen sends itself (the dictation recorder). A turn abandoned meanwhile is not sent. */
  sendWhenSettled: (send: () => void) => void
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
  const [fillers] = useState(() => ({ phrases: new RotatingFillers(ENGLISH_FILLERS), gate: new FillerGate() }))
  const toolPending = useCallback((): boolean => latest.current.toolPending ?? false, [])
  /** What the last tap or Stop cut of the reply, and what was known of the reply as it was cut, until its report is
   *  sent. */
  const cut = useRef<{ reading: ReadingCut; reply: ReplyTexts } | null>(null)
  /** What the next turn must wait for: the heard report (at most 1 s) and the stopped reply letting go (arch 4.5). */
  const beforeNextTurn = useRef<Promise<void>[]>([])
  /** Counts the user's turns as they are abandoned: a turn waiting to be sent is sent only if this has not moved. */
  const turnEpoch = useRef(0)
  /** A turn waiting for the interrupted reply to settle: its turn epoch and what it waits for, or null. */
  const waitingTurn = useRef<{ epoch: number; waits: Promise<void>[] } | null>(null)
  /** The transition being performed began while the reply was still being written. */
  const replyWasBeingWritten = useRef(false)
  /** The last text seen of this turn's reply while it streamed: the chat's cached copy can be missing or shorter (an
   *  error frame ends the stream without it) while the speaker still reads what streamed (C-5). Reset as each turn is
   *  sent, so it is only ever the loop's own reply. */
  const lastLive = useRef<{ id: string; content: string } | null>(null)
  const streamingReplyId = options.liveReplyId()
  if (streamingReplyId !== null) lastLive.current = { id: streamingReplyId, content: options.liveContent() ?? '' }
  /** The words the reading said lately (fillers too), and when it was last held over the user's speech. */
  const [recentSpeech] = useState(() => new RecentBotSpeech())
  const duckAt = useRef(0)
  /** How the turn being sent went out: as text (a cascade turn, which speaking may interrupt) or as audio. */
  const turnSentAs = useRef<'text' | 'audio' | null>(null)
  /** The user's echo profile as read when the reply's message was sent (E-53: a change applies to the next reply). */
  const replyEchoProfile = useRef<EchoProfile>('speakers')
  /** A piece of the speaker's reading is being voiced now: what the worker learns the reply's echo from. */
  const voicing = useRef(false)
  const [microphone] = useState(() => new ConversationMicrophone({
    degraded: (what) => overlay.detectionFellBack(stateRef.current, toolPending(), what),
    dispatch: (event) => dispatchRef.current(event),
    state: () => stateRef.current,
    options: () => ({
      ...latest.current,
      recorder: latest.current.voice,
      patienceMs: useVoiceStore.getState().turnPatienceMs,
      echoProfile: replyEchoProfile.current,
      sendText: (text) => sendWhenSettled(() => {
        turnSentAs.current = 'text'
        latest.current.sendText(text)
      }),
      sendClip: (clip) => sendWhenSettled(() => {
        turnSentAs.current = 'audio'
        latest.current.sendClip(clip)
      }),
    }),
    reading: () => speaker.activeId(),
    voicing: () => voicing.current,
    claim: claimedReading,
    canHoldReading: () => replyVoice().duck !== undefined,
    saidBeforeTheDuck: () => recentSpeech.before(duckAt.current),
  }))

  /** What is known of the loop's reply now. Taken before its reading is cut: the cut announces the reading's end, and
   *  that releases the claim on it (the microphone's QG-4 rule). Reads refs only, like everything runEffect calls. */
  const knownOfTheReply = useCallback((): ReplyTexts => {
    const { liveReplyId, liveContent, replyMarkdown } = latest.current
    return {
      liveId: liveReplyId(),
      liveContent: liveContent(),
      lastLive: lastLive.current,
      claimed: claimedReading.current,
      saved: replyMarkdown,
    }
  }, [])

  /** The heard length of the reply that was cut, sent to the daemon; a failure is logged, never shown (ADR-486).
   *  Reads refs only, like everything runEffect calls. */
  const reportWhatWasHeard = useCallback((): void => {
    const taken = cut.current
    cut.current = null
    const { chatKey } = latest.current
    const report = taken && stateRef.current.cascade ? heardReport(taken.reading, taken.reply) : null
    if (!report || !chatKey) return
    const sent = reportHeardChars(chatKey, report.replyId, report.heardChars)
      .then(() => {}, (e: unknown) => console.warn('The heard part of an interrupted reply could not be saved.', e))
    beforeNextTurn.current.push(Promise.race([sent, delay(HEARD_REPORT_WAIT_MS)]))
  }, [])

  const runEffect = useCallback((effect: ConversationEffect) => {
    switch (effect.type) {
      case 'stop-speaking':
        replyVoice().stop()
        return
      case 'interrupt-speech': {
        const reply = knownOfTheReply()
        cut.current = { reading: cutReading(replyVoice(), replyWasBeingWritten.current), reply }
        overlay.interrupted(() => overlay.relabel(stateRef.current, toolPending()))
        return
      }
      case 'report-heard':
        reportWhatWasHeard()
        return
      case 'say-filler':
        // At most once per reply: a second tool, or a replayed frame after a reattach, says nothing more. The browser
        // speaker says it: tool-start is only dispatched for a reply that speaker reads (browserSpeaksReply).
        if (fillers.gate.shouldSpeak(effect.replyId)) speaker.interject(fillers.phrases.next())
        return
      case 'stop-reply':
        beforeNextTurn.current.push(latest.current.stopGeneration().catch((e: unknown) => console.warn('Stopping the reply failed.', e)))
        return
      case 'duck':
        replyVoice().duck?.()
        duckAt.current = performance.now()
        return
      case 'unduck':
        replyVoice().unduck?.()
        return
      default:
        microphone.run(effect)
    }
  }, [microphone, overlay, replyVoice, knownOfTheReply, reportWhatWasHeard, fillers])

  /** Every next turn waits for the interrupted reply to settle: cut where it was heard, and let go by the chat (arch
   *  §4.5 rules 3 and 5). Reads refs only: the microphone keeps the first render's copy. */
  const sendWhenSettled = useCallback((send: () => void): void => {
    const waits = beforeNextTurn.current
    beforeNextTurn.current = []
    if (waits.length === 0) { send(); return }
    const epoch = turnEpoch.current
    waitingTurn.current = { epoch, waits }
    void Promise.all(waits).then(() => {
      if (waitingTurn.current?.epoch === epoch) waitingTurn.current = null
      // The user moved on while it waited (ended the mode, spoke again): this turn is no longer theirs to send.
      if (stateRef.current.on && turnEpoch.current === epoch) send()
    })
  }, [])

  /** Whether the reply about to stream may be interrupted by speaking, and with which profile: read as its message is
   *  sent (plan P3b-9). Only a turn sent as text, with the setting on, a browser and profile that allow it, and the
   *  worker on Silero (the loudness fallback cannot tell the user from the reply, arch §1.4). */
  const decideBargeIn = (sent: Extract<ConversationEvent, { type: 'message-sent' }>): ConversationEvent => {
    if (sent.bargeInAllowed !== undefined) return sent
    const { bargeIn, echoProfile } = useVoiceStore.getState()
    replyEchoProfile.current = echoProfile
    const detection = microphone.speechDetection()
    const allowed = turnSentAs.current === 'text' && bargeIn && mayDuck(echoProfile, detection)
    return { ...sent, bargeInAllowed: allowed }
  }

  /** What the mode learns of this browser when it starts, and what the overlay says of it while it runs. */
  const followTheEchoPolicy = (event: ConversationEvent): void => {
    if (event.type === 'start') setTtsPauseReliable(PAUSE_RELIABLE[currentEngineFamily()])
    if (event.type !== 'start' && event.type !== 'message-sent') return
    const { bargeIn, echoProfile } = useVoiceStore.getState()
    overlay.headphonesNeededIs(bargeIn && headphonesNeededToInterrupt(currentEngineFamily(), echoProfile), stateRef.current)
  }

  dispatchRef.current = (incoming: ConversationEvent) => {
    const event = incoming.type === 'message-sent' ? decideBargeIn(incoming) : incoming
    // Verify R-1: a turn waiting to be sent is still the user's turn. The dictation recorder going idle after handing
    // it over is not an empty utterance, and must not send the loop back to listening (which dropped the turn).
    if (event.type === 'clip-empty' && waitingTurn.current?.epoch === turnEpoch.current) return
    if (abandonsTheTurn(event)) {
      turnEpoch.current++
      // What the abandoned turn waited for, the next turn waits for too (arch §4.5 rules 3 and 5); a new run of the mode
      // drops it below (F-4).
      if (waitingTurn.current) beforeNextTurn.current.unshift(...waitingTurn.current.waits)
      waitingTurn.current = null
    }
    if (event.type === 'stop' && stateRef.current.on) latest.current.onStop?.()
    const before = stateRef.current
    replyWasBeingWritten.current = replyBeingWritten(before)
    // A new run of the mode, or its end: what an earlier interrupted reply left to wait for is not this run's (F-4).
    if (event.type === 'start' || event.type === 'stop') {
      cut.current = null
      beforeNextTurn.current = []
    }
    if (event.type === 'message-sent') lastLive.current = null // the reply of the turn just sent has not streamed yet
    const t = reduceConversation(before, event)
    stateRef.current = t.state
    setState(t.state)
    overlay.transition(event, before, t.state, toolPending())
    followTheEchoPolicy(event)
    for (const effect of t.effects) runEffect(effect)
    microphone.reconsider()
  }

  const enable = useCallback(() => {
    if (!latest.current.enabled) return
    if (!latest.current.canListen) {
      overlay.cannotListen(stateRef.current) // a refused Resume says why (E-26); with the mode off, nothing to say
      return
    }
    dispatch({ type: 'start' })
  }, [dispatch, overlay])
  const disable = useCallback(() => dispatch({ type: 'stop' }), [dispatch])
  const interrupt = useCallback(() => {
    microphone.beforeInterrupt()
    dispatch({ type: 'interrupt' })
  }, [dispatch, microphone])
  const handsFree = useCallback(() => stateRef.current.on, [])
  const level = useCallback(() => microphone.level(), [microphone])

  useRecorderPhases(microphone, options.voice.phase)
  useVoicingFollowsPieces(microphone, voicing)
  useOverlayFollowsReply(overlay, state.on, stateRef, toolPending)
  useRecentBotSpeech(recentSpeech, state.on)
  useFillerOnToolStart(state.on, latest, stateRef, dispatch, replyVoice)
  useOverlayFollowsReplyVoice(overlay, state, replyVoice, stateRef, toolPending)
  const answerNeeded = options.answerNeeded ?? false
  useEffect(() => { overlay.answerNeededIs(answerNeeded, stateRef.current) }, [overlay, answerNeeded])
  useReplyWatch(state, options.replyStreaming, replyVoice, stateRef, dispatch, claimedReading)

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
    if (!options.canListen && stateRef.current.on && replyBeingWritten(stateRef.current)) {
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

  return { active: state.on, phase: state.phase, enable, disable, interrupt, emit: dispatch, handsFree, level, sendWhenSettled }
}

/** The browser and profile allow a voice duck, and the worker runs on Silero (null: no worker, the dictation recorder). */
function mayDuck(profile: EchoProfile, detection: HandsFreeHealth | null): boolean {
  return detection?.bargeIn === true && bargeInAllowed(currentEngineFamily(), profile, detection)
}

/** PURE: an event after which a turn still waiting to be sent is no longer the user's: the mode ended or restarted, the
 *  user started speaking again (that utterance is the turn now), or the loop failed. */
function abandonsTheTurn(event: ConversationEvent): boolean {
  return event.type === 'start' || event.type === 'stop' || event.type === 'speech-start' || event.type === 'failure'
}

type StateRef = { readonly current: ConversationState }
type Dispatch = (event: ConversationEvent) => void

/** The next turn waits this long at most for the heard report (arch 4.5 rule 3). */
const HEARD_REPORT_WAIT_MS = 1000

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** What a tap or Stop took from the reply's voice: what of the reading was heard, when the voice can tell. */
export type ReadingCut = { voiceTells: false } | { voiceTells: true; heard: HeardReading | null }

/** Cut the reading short. A voice that cannot say what was heard (the stream player, arch A12) is stopped as before,
 *  except while its reply is still being written: then the stop-reply that follows stops it with the reply's id, which
 *  is what makes it report how much was heard, 0 ms before its first audio (B-07, ADR-486). */
function cutReading(voice: ReplyVoice, replyBeingWritten: boolean): ReadingCut {
  if (!voice.interrupt) {
    if (!replyBeingWritten) voice.stop()
    return { voiceTells: false }
  }
  return { voiceTells: true, heard: voice.interrupt() }
}

/** What is known of the loop's reply when a reading is cut. */
export interface ReplyTexts {
  /** The reply streaming now, and its text so far. */
  liveId: string | null
  liveContent: string | null
  /** The last text seen of this turn's reply while it streamed. */
  lastLive: { id: string; content: string } | null
  /** The reading the loop claimed as its reply once the stream ended. */
  claimed: string | null
  /** A reply's saved Markdown, as the chat has it. */
  saved: (replyId: string) => string | null
}

/** PURE: how much of which reply to report as heard, or null when there is nothing to report.
 *  - Only the loop's own reply (the one streaming, the one this turn saw stream, or the reading it claimed) is ever
 *    reported: a Stop while a Speak button reads an older message must not cut that message (C-2, arch §2.6).
 *  - Nothing of the loop's reply read while it is still being written: none of it was heard (QA E-33).
 *  - The count is taken against the longest text known for the reply, never one shorter than what was said (C-5); with
 *    no text known there is no report (never a guessed cut). */
export function heardReport(cut: ReadingCut, reply: ReplyTexts): { replyId: string; heardChars: number } | null {
  if (!cut.voiceTells) return null
  const own = cut.heard !== null && isTheLoopsReply(cut.heard.id, reply) ? cut.heard : null
  if (own === null) return reply.liveId === null ? null : { replyId: reply.liveId, heardChars: 0 }
  const markdown = longestKnownText(own.id, reply)
  return markdown === null ? null : { replyId: own.id, heardChars: heardMarkdownChars(markdown, own.heardSpoken) }
}

/** Once the page shows its stream ended, the reply is neither live nor yet claimed while the daemon still says it is
 *  being written (the status poll lags): it is still the one this turn saw stream (e2e C06). */
function isTheLoopsReply(replyId: string, reply: ReplyTexts): boolean {
  return replyId === reply.liveId || replyId === reply.claimed || replyId === reply.lastLive?.id
}

function longestKnownText(replyId: string, reply: ReplyTexts): string | null {
  const known = [
    replyId === reply.liveId ? reply.liveContent : null,
    reply.lastLive?.id === replyId ? reply.lastLive.content : null,
    reply.saved(replyId),
  ].filter((text): text is string => text !== null)
  return known.length ? known.reduce((longest, text) => (text.length > longest.length ? text : longest)) : null
}

/** While the mode is on, a tool of the loop's reply starting asks the machine for a filler (founder decision 4). */
function useFillerOnToolStart(
  on: boolean,
  latest: { readonly current: ConversationModeOptions },
  stateRef: StateRef,
  dispatch: Dispatch,
  replyVoice: () => ReplyVoice,
): void {
  useEffect(() => {
    if (!on) return
    return latest.current.onToolCall((convId, replyId, call) => {
      const { chatKey, liveReplyId } = latest.current
      const loop = {
        chatKey,
        followedReply: liveReplyId(),
        cascade: stateRef.current.cascade,
        browserSpeaksReply: replyVoice() === speaker,
        reading: speaker.activeId(),
        language: speaker.readingLanguage(),
      }
      if (toolCallAsksForFiller(call, { convId, replyId }, loop)) dispatch({ type: 'tool-start', replyId })
      // Never a filler over an approval prompt: one still queued or being said for this reply goes (P5 B-1).
      else if (call.status === 'awaiting_approval' && convId === chatKey && replyId === loop.followedReply) speaker.dropFillers()
    })
  }, [on, latest, stateRef, dispatch, replyVoice])
}

/** A spoken reply's own audio (the stream player, which reports no words): it playing is the reply being heard, so the
 *  overlay says Speaking (review P4 B-1). Followed while a reply runs, and read again at each phase: the screen arms the
 *  player for each turn. The browser speaker is followed through its words instead. */
function useOverlayFollowsReplyVoice(
  overlay: OverlayPublisher,
  state: ConversationState,
  replyVoice: () => ReplyVoice,
  stateRef: StateRef,
  toolPending: () => boolean,
): void {
  const followed = state.on && replyIsRunning(state.phase)
  useEffect(() => {
    if (!followed) return
    const voice = replyVoice()
    if (voice === speaker) return
    const check = (): void => { if (voice.activeId() !== null) overlay.readingStarted(stateRef.current, toolPending()) }
    check()
    return voice.subscribe(check)
  }, [followed, state.phase, overlay, replyVoice, stateRef, toolPending])
}

/** The reply's words and its tools, told to the overlay while the mode is on. */
function useOverlayFollowsReply(overlay: OverlayPublisher, on: boolean, stateRef: StateRef, toolPending: () => boolean): void {
  useEffect(() => {
    if (!on) return
    return speaker.onProgress((progress) => overlay.speech(progress, stateRef.current, toolPending()))
  }, [overlay, on, stateRef, toolPending])
  const toolPendingNow = toolPending()
  useEffect(() => { overlay.relabel(stateRef.current, toolPendingNow) }, [overlay, toolPendingNow, stateRef])
}

/** Every word the speaker says while the mode is on, fillers included (the mic hears those too), so a candidate that only
 *  repeats them is known for the reply's own echo. */
function useRecentBotSpeech(recent: RecentBotSpeech, on: boolean): void {
  useEffect(() => {
    if (!on) return
    return speaker.onProgress((progress) => {
      if ('word' in progress) recent.noteWord(progress.word, performance.now())
    })
  }, [recent, on])
}

/** Whether a piece is being voiced, from the speaker's piece states: a reading begun before its first piece, or waiting
 *  for more of the reply (a tool call, a think gap), or held, voices nothing the microphone could take for its echo. */
function useVoicingFollowsPieces(microphone: ConversationMicrophone, voicing: { current: boolean }): void {
  useEffect(() => speaker.onProgress((progress) => {
    if (!('state' in progress)) return
    voicing.current = progress.state === 'start' || progress.state === 'resume'
    microphone.reconsider()
  }), [microphone, voicing])
}

/** The dictation recorder's phase, followed for the microphone (it matters only once no speech worker can run). */
function useRecorderPhases(microphone: ConversationMicrophone, phase: VoicePhase): void {
  useEffect(() => microphone.recorderPhaseChanged(phase), [microphone, phase])
}

/** The reply: once the message is handed over, wait for it to start streaming (or give up), then for it to end and be
 *  read to the end. A reply held over the user's speech while it is written is still watched: it may finish meanwhile,
 *  and is then claimed so it resumes as read only. */
function useReplyWatch(
  state: ConversationState,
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

  const { phase } = state
  const writing = replyBeingWritten(state)
  useEffect(() => {
    if (!writing) { sawReply.current = false; return }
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
      if (!replyBeingWritten(stateRef.current)) return
      const reading = replyVoice().activeId() ?? readingFinishedThisTurn()
      if (reading !== null) {
        claimedReading.current = reading
        dispatch({ type: 'reply-done' })
        return
      }
      // While held, the reading may not have begun: it is waited for once the reply resumes (this effect runs again).
      if (stateRef.current.phase !== 'generating') return
      if (Date.now() - claimedAt >= SPEAK_CLAIM_MS) dispatch({ type: 'speak-failed' })
      else timer = setTimeout(check, 150)
    }
    check()
    return () => clearTimeout(timer)
  }, [writing, phase, replyStreaming, replyVoice, readingFinishedThisTurn, stateRef, dispatch])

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
