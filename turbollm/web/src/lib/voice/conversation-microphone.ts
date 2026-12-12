// The microphone side of a voice conversation, without React (ADR-260): it performs the machine's microphone effects
// (lib/voice/conversation-mode.ts) and turns what the microphone hears into the machine's events.
//
// Two ways to hear a turn sit behind one TurnListener: the open-mic session and its speech worker (HandsFreeSession),
// and, when no worker can run (arch §1.4 fallback 3), the dictation recorder, whose own phases then say how each clip
// went. The swap happens once, on the session's `degraded('worker')`.
//
// Whether the microphone may hear is one rule (QG-4, arch §1.3), re-applied after every transition and on every speaker
// announcement: the phase's gate (open while listening, capturing or transcribing) and no reading the loop did not
// start. The loop's own reply reading is claimed from reply-done until it ends or the turn moves on; any other reading
// (a message's Speak button, an always-on reading the mode was turned on over) holds the microphone shut. A hold that
// begins while listening or capturing drops what was caught, and while capturing also the utterance; while
// transcribing it only closes the gate: the utterance at speech-to-text is the user's finished turn.
//
// It also owns the utterance between `turn-end` and `transcribe`: where routeClip sends it (text through speech-to-text,
// or audio as it is), the transcription and its abort, and the send of the transcribed text.
import type { ClipRoute } from './clip-route'
import type { ConversationEffect, ConversationEvent, ConversationPhase, ConversationState } from './conversation-mode'
import { classifyCutIn } from './cut-in'
import { bargeInRule, currentEngineFamily, type EchoProfile } from './echo-policy'
import { HandsFreeSession, type HandsFreeEvents, type HandsFreeHealth } from './hands-free-session'
import type { BargeInProfile, MicGate } from './vad/protocol'
import { ApiError } from '../api'
import type { VoiceClip } from './recorder'
import { warmVoice } from './voice-api'

/** The open microphone as the conversation drives it; HandsFreeSession in the app. */
export type ConversationSession = Pick<
  HandsFreeSession,
  | 'start' | 'stop' | 'setGate' | 'reading' | 'health' | 'commit' | 'discard'
  | 'resumeCapture' | 'ownTurn' | 'continueTurn' | 'forceTurnEnd'
> & Partial<Pick<HandsFreeSession, 'level'>>

/** How a session is made: the patience, and how speech over a reply is told from its echo on this browser. */
export interface SessionOptions {
  patienceMs: number
  bargeInProfile: (profile: EchoProfile) => BargeInProfile
}

/** The dictation recorder's phases (useVoiceInput's VoicePhase). */
export type RecorderPhase = 'idle' | 'starting' | 'recording' | 'choosing' | 'transcribing'

/** The dictation recorder, used only when no speech worker can run. */
export interface DictationRecorder {
  phase: RecorderPhase
  start: () => Promise<void> | void
  /** Drop the recording, the pending choice or the transcription in progress. */
  cancel: () => void
}

/** What the microphone needs from the screen, read fresh each time. */
export interface ConversationMicrophoneOptions {
  /** A model is ready to take a message: without one the mic is not opened for a turn. */
  canListen: boolean
  recorder: DictationRecorder
  /** How long Smart Turn waits through a pause that sounds unfinished. */
  patienceMs: number
  /** What the reply is heard through (the user's choice): how readily speech over it interrupts. */
  echoProfile: EchoProfile
  transcribe: (clip: VoiceClip, signal: AbortSignal) => Promise<string>
  clipRoute: () => ClipRoute
  sendText: (text: string) => void
  sendClip: (clip: VoiceClip) => void
  notify?: (message: string) => void
  createSession?: (events: HandsFreeEvents, opts: SessionOptions) => ConversationSession
}

export interface ConversationMicrophoneHost {
  dispatch: (event: ConversationEvent) => void
  /** The machine's state as of now (already the new state while a transition's effects run). */
  state: () => ConversationState
  options: () => ConversationMicrophoneOptions
  /** What the speaker is reading now, if anything. */
  reading: () => string | null
  /** A piece of that reading is being voiced now: started, and not yet paused or ended (arch §1.5: the only time the
   *  microphone hears the reply's echo). */
  voicing: () => boolean
  /** The reply reading the loop claimed for its turn (set at reply-done); released here once the turn moves on. */
  claim: { current: string | null }
  /** Speech detection fell back to something simpler (the overlay says so). */
  degraded?: (what: 'vad' | 'turn-model') => void
  /** The reply's voice can hold its reading while speech over it is confirmed (the speaker; not the stream player). */
  canHoldReading: () => boolean
  /** The words the reading said just before it was held, normalised: what an echo of it would repeat. */
  saidBeforeTheDuck: () => readonly string[]
}

/** The effects this module performs; the hook performs the rest (the reply's). */
export type MicrophoneEffect = Exclude<
  ConversationEffect,
  | { type: 'stop-speaking' } | { type: 'stop-reply' } | { type: 'interrupt-speech' } | { type: 'report-heard' }
  | { type: 'say-filler' } | { type: 'duck' } | { type: 'unduck' }
>

const TRANSCRIBE_FAILED = 'The recording could not be converted to text.'
const NO_SPEECH_TO_TEXT = 'Voice input needs speech-to-text. Set it up in Settings → Voice.'

/** One way of hearing the user's turns. */
interface TurnListener {
  open(): void
  close(): void
  setGate(gate: MicGate, profile: EchoProfile): void
  beginCapture(): void
  discard(): void
  commit(): void
  forceTurnEnd(): void
}

export class ConversationMicrophone {
  private readonly worker: WorkerTurns
  private readonly recorder: RecorderTurns
  private listener: TurnListener
  private utterance: HeardUtterance | null = null
  private transcription: AbortController | null = null
  /** Something the loop did not start is being read aloud: the microphone must not hear it (QG-4). */
  private held = false

  constructor(private readonly host: ConversationMicrophoneHost) {
    this.worker = new WorkerTurns((events) => this.makeSession(events), (isCurrent) => this.workerEvents(isCurrent))
    this.recorder = new RecorderTurns(host, () => this.listener === this.recorder)
    this.listener = this.worker
  }

  run(effect: MicrophoneEffect): void {
    switch (effect.type) {
      case 'open-mic':
        if (!mayListen(this.host.options().canListen)) {
          this.host.dispatch({ type: 'failure', reason: 'unavailable' })
          return
        }
        this.listener.open()
        // whisper loads the conversation's model while the user is still talking, as dictation's recorder does. The
        // recorder standing in warms (and transcribes with) the dictation model itself.
        if (!this.usesRecorder() && this.host.options().clipRoute() === 'text') warmVoice({ purpose: 'conversation' })
        return
      case 'close-mic':
        this.dropUtterance()
        this.worker.close()
        this.recorder.close()
        return
      case 'set-gate':
        // The machine's gate is the phase's gate, which the rule already applies (with the hold on top).
        this.applyGate()
        return
      case 'begin-capture':
        if (!this.held) this.listener.beginCapture()
        return
      case 'discard-utterance':
        this.dropUtterance()
        this.worker.discard()
        this.recorder.discard()
        return
      case 'transcribe':
        if (!this.usesRecorder()) void this.transcribe()
        return
      case 'transcribe-candidate':
        if (!this.usesRecorder()) void this.judgeTheCandidate()
        return
      case 'send-turn':
        this.host.options().sendText(effect.text)
        return
      case 'commit-utterance':
        this.listener.commit()
        return
      case 'continue-turn':
        this.worker.continueTurn()
        return
    }
  }

  /** After every transition of the machine, and on every speaker announcement. */
  reconsider(): void {
    const { on, phase } = this.host.state()
    const reading = this.host.reading()
    this.releaseClaimOnceTheTurnMovedOn(phase, reading)
    const wasHeld = this.held
    this.held = on && this.outsideReadingHoldsTheMic(phase)
    if (this.held && !wasHeld && phase === 'listening') this.listener.discard() // what it caught of the reading
    if (this.held && phase === 'capturing') {
      this.listener.discard()
      this.host.dispatch({ type: 'clip-empty' })
    }
    this.applyGate()
    this.worker.reading(on && (phase === 'generating' || phase === 'speaking') && this.host.voicing())
  }

  /** A tap on the mic, before the machine hears of it: while capturing it ends the turn now; while a candidate heard
   *  over a held reply is being judged, the judging stops and the candidate grows on as the user's turn. A held reply's
   *  candidate, heard out or judged, becomes the user's own turn, so its end is judged as usual again, not on a short
   *  silence (e2e F-C). (While transcribing it changes nothing, arch §1.3: the turn at speech-to-text is the user's.) */
  beforeInterrupt(): void {
    const { phase } = this.host.state()
    if (phase === 'capturing') this.listener.forceTurnEnd()
    if (phase === 'confirming') {
      this.abortTranscription()
      this.worker.resumeCapture()
    }
    if (isHeldReply(phase)) this.worker.ownTurn()
  }

  /** What the open microphone's speech detection runs on, or null on the dictation recorder. */
  speechDetection(): HandsFreeHealth | null {
    return this.usesRecorder() ? null : this.worker.health()
  }


  /** The dictation recorder's phase changed (it is watched even while the worker runs, so a swap finds it current). */
  recorderPhaseChanged(phase: RecorderPhase): void {
    this.recorder.phaseChanged(phase)
  }

  /** The open microphone's analyser, for the overlay's waveform; none on the dictation recorder. */
  level(): AnalyserNode | null {
    return this.usesRecorder() ? null : this.worker.level()
  }

  /** Leaving the screen: close the session and drop the utterance. */
  dispose(): void {
    this.dropUtterance()
    this.worker.close()
  }

  private applyGate(): void {
    this.listener.setGate(this.gateNow(), this.host.options().echoProfile)
  }

  /** The phase's gate (arch §1.3): open for the user's turn unless a reading the loop did not start plays; open while a
   *  reply is held to hear the user out; past the reply's own voice while it may be interrupted, its voice can be held
   *  and no other reading plays over it; closed otherwise. */
  private gateNow(): MicGate {
    const state = this.host.state()
    if (!state.on) return 'closed'
    switch (state.phase) {
      case 'listening':
      case 'capturing':
      case 'transcribing':
        return this.outsideReadingPlays() ? 'closed' : 'open'
      case 'ducked':
      case 'confirming':
        return 'open'
      case 'generating':
      case 'speaking':
        if (this.outsideReadingHoldsTheMic(state.phase)) return 'closed'
        return state.bargeIn && this.host.canHoldReading() ? 'barge-in' : 'closed'
      case 'idle':
        return 'closed'
    }
  }

  /** QG-4: a reading the loop did not start holds the mic shut during the user's turn, and during the loop's reply once
   *  the loop has claimed its own reading (before that, the reply's reading cannot be told from another). */
  private outsideReadingHoldsTheMic(phase: ConversationPhase): boolean {
    const ownReadingKnown = (phase === 'generating' || phase === 'speaking') && this.host.claim.current !== null
    return (hearsTheUsersTurn(phase) || ownReadingKnown) && this.outsideReadingPlays()
  }

  private outsideReadingPlays(): boolean {
    const reading = this.host.reading()
    return reading !== null && reading !== this.host.claim.current
  }

  /** The claim lasts while the reply is the loop's (generating, speaking) and, after that, only while that same reading
   *  is still playing: a tap over it stops it first, so the claim must outlive the stop's own announcement. */
  private releaseClaimOnceTheTurnMovedOn(phase: ConversationState['phase'], reading: string | null): void {
    const claim = this.host.claim
    if (claim.current === null || phase === 'generating' || phase === 'speaking') return
    if (reading !== claim.current) claim.current = null
  }

  private usesRecorder(): boolean {
    return this.listener === this.recorder
  }

  private makeSession(events: HandsFreeEvents): ConversationSession {
    const { createSession, patienceMs } = this.host.options()
    const opts: SessionOptions = { patienceMs, bargeInProfile: (profile) => bargeInRule(currentEngineFamily(), profile) }
    return createSession?.(events, opts) ?? new HandsFreeSession(events, opts)
  }

  private workerEvents(isCurrent: () => boolean): HandsFreeEvents {
    return {
      speechStart: () => {
        if (!isCurrent() || this.held || this.cannotBargeIn()) return
        if (isBeingTranscribed(this.host.state().phase)) {
          this.abortTranscription()
          this.worker.resumeCapture()
        }
        this.host.dispatch({ type: 'speech-start' })
      },
      turnEnd: (clip, speechMs) => {
        if (!isCurrent() || this.held) return
        this.utterance = { clip, speechMs }
        this.host.dispatch({ type: 'turn-end' })
      },
      clipEmpty: () => { if (isCurrent()) this.host.dispatch({ type: 'clip-empty' }) },
      degraded: (what) => {
        if (!isCurrent()) return
        if (what === 'worker') this.useRecorder()
        else this.detectionFellBack(what)
      },
      failure: (e) => {
        if (!isCurrent()) return
        this.host.options().notify?.(e.message)
        this.host.dispatch({ type: 'failure', reason: 'mic' })
      },
    }
  }

  /** Over a reply, speech counts only while the worker can tell the user from the reply (Silero, arch §1.4): its
   *  loudness fallback never starts speech there, and a start that raced the fallback is not a cut-in. */
  private cannotBargeIn(): boolean {
    const { phase } = this.host.state()
    return (phase === 'generating' || phase === 'speaking') && this.worker.health()?.bargeIn === false
  }

  /** Speech detection fell back to something simpler. Without Silero a candidate heard over a held reply may never end
   *  (and barge-in is off for the session), so the reply is let go on. */
  private detectionFellBack(what: 'vad' | 'turn-model'): void {
    this.host.degraded?.(what)
    if (what === 'vad' && this.host.state().phase === 'ducked') this.host.dispatch({ type: 'clip-empty' })
  }

  /** No speech worker can run: the dictation recorder hears the turns from now on. */
  private useRecorder(): void {
    this.worker.forget()
    this.listener = this.recorder
    // The worker's utterance went with it: a turn being captured there, or a candidate heard over a held reply, is
    // gone, so listen afresh (and the reply goes on). A turn already at speech-to-text, or a candidate being judged, is
    // this module's own copy and goes on.
    const { phase } = this.host.state()
    if (phase === 'capturing' || phase === 'ducked') this.host.dispatch({ type: 'clip-empty' })
    this.reconsider()
  }

  private async transcribe(): Promise<void> {
    const utterance = this.takeUtterance()
    const { dispatch, options } = this.host
    if (!utterance) { dispatch({ type: 'clip-empty' }); return }
    const route = options().clipRoute()
    if (route === 'audio') { options().sendClip(utterance.clip); return }
    if (route !== 'text') {
      options().notify?.(NO_SPEECH_TO_TEXT)
      dispatch({ type: 'failure', reason: 'stt' })
      return
    }
    const text = await this.speechToText(utterance.clip)
    if (text === null) return
    dispatch(text.trim() ? { type: 'transcribed', text } : { type: 'clip-empty' })
  }

  /** What the user said over the held reply, transcribed and judged against what the reading said before the duck
   *  (arch §1.2 step 8). Words are not sent as they are: the candidate ended on a short silence, so its utterance goes on
   *  to its judged end and is transcribed whole (review CR-2). */
  private async judgeTheCandidate(): Promise<void> {
    const utterance = this.takeUtterance()
    const { dispatch, saidBeforeTheDuck } = this.host
    if (!utterance) { dispatch({ type: 'clip-empty' }); return }
    const text = await this.speechToText(utterance.clip)
    if (text === null) return
    if (!text.trim()) { dispatch({ type: 'clip-empty' }); return }
    dispatch({ type: 'cut-in', verdict: classifyCutIn(text, saidBeforeTheDuck(), utterance.speechMs), text })
  }

  /** The clip's text, or null when the transcription was abandoned or failed (the failure is told and fails the turn). */
  private async speechToText(clip: VoiceClip): Promise<string | null> {
    const { dispatch, options } = this.host
    const abort = new AbortController()
    this.transcription = abort
    let text: string
    try {
      text = await options().transcribe(clip, abort.signal)
    } catch (e) {
      if (abort.signal.aborted) return null
      // Speech-to-text that fails once fails the next turn too: pause with the daemon's reason instead of looping.
      options().notify?.(e instanceof ApiError ? e.message : TRANSCRIBE_FAILED)
      dispatch({ type: 'failure', reason: 'stt' })
      return null
    }
    if (abort.signal.aborted) return null
    this.transcription = null
    return text
  }

  private takeUtterance(): HeardUtterance | null {
    const utterance = this.utterance
    this.utterance = null
    return utterance
  }

  private dropUtterance(): void {
    this.abortTranscription()
    this.utterance = null
  }

  private abortTranscription(): void {
    this.transcription?.abort()
    this.transcription = null
  }
}

/** An utterance the worker ended, and how long the user spoke in it. */
interface HeardUtterance {
  clip: VoiceClip
  speechMs: number
}

/** An utterance is at speech-to-text: the user's turn, or a candidate heard over a held reply. Speech again drops that
 *  transcription, and the utterance grows on to be transcribed whole (arch §1.3; E-1 option a). */
function isBeingTranscribed(phase: ConversationPhase): boolean {
  return phase === 'transcribing' || phase === 'confirming'
}

/** A reply is held while what the user said over it is heard out (ducked) or judged (confirming). */
function isHeldReply(phase: ConversationPhase): boolean {
  return phase === 'ducked' || phase === 'confirming'
}

/** The phases in which the user's own turn is heard (not a reply, held or not). */
function hearsTheUsersTurn(phase: ConversationPhase): boolean {
  return phase === 'listening' || phase === 'capturing' || phase === 'transcribing'
}

/** A mic that opens in a hidden tab, or with no model to take what is said, is a turn that failed. */
function mayListen(canListen: boolean): boolean {
  return canListen && !(typeof document !== 'undefined' && document.visibilityState === 'hidden')
}

/** The open-mic session: one per run of the mode, its events ignored once it is no longer the current one. */
class WorkerTurns implements TurnListener {
  private session: ConversationSession | null = null
  /** The gate last sent to this session: the rule re-applies it after every transition, the worker hears each change once. */
  private gate: MicGate | null = null
  /** Whether the worker was last told a reply is being read (it learns the reply's echo meanwhile). */
  private readingOn = false

  constructor(
    private readonly make: (events: HandsFreeEvents) => ConversationSession,
    private readonly eventsFor: (isCurrent: () => boolean) => HandsFreeEvents,
  ) {}

  open(): void {
    if (this.session) return
    let made: ConversationSession | null = null
    const events = this.eventsFor(() => this.session !== null && this.session === made)
    made = this.make(events)
    this.session = made
    this.gate = null
    this.readingOn = false
    void made.start()
  }

  close(): void {
    this.session?.stop()
    this.session = null
  }

  /** The session stopped itself (its worker failed): let it go without another stop. */
  forget(): void {
    this.session = null
  }

  setGate(gate: MicGate, profile: EchoProfile): void {
    if (!this.session || gate === this.gate) return
    this.gate = gate
    this.session.setGate(gate, profile)
  }

  reading(on: boolean): void {
    if (!this.session || on === this.readingOn) return
    this.readingOn = on
    this.session.reading(on)
  }

  health(): HandsFreeHealth | null {
    return this.session?.health() ?? null
  }

  beginCapture(): void {
    // The worker starts capturing on its own when it hears speech.
  }

  discard(): void {
    this.session?.discard()
  }

  commit(): void {
    this.session?.commit()
  }

  forceTurnEnd(): void {
    this.session?.forceTurnEnd()
  }

  resumeCapture(): void {
    this.session?.resumeCapture()
  }

  ownTurn(): void {
    this.session?.ownTurn()
  }

  continueTurn(): void {
    this.session?.continueTurn()
  }

  level(): AnalyserNode | null {
    return this.session?.level?.() ?? null
  }
}

/** The dictation recorder standing in for the speech worker (arch §1.4 fallback 3): opened for every turn while the loop
 *  listens. Its phases are always followed; it acts and reports only while it is the active listener. */
class RecorderTurns implements TurnListener {
  /** The loop wants the recorder running and is waiting for it to be free. */
  private wantMic = false
  /** This module asked the recorder to drop a clip: its going idle is not an empty clip. */
  private cancelling = false
  /** start() was called and the recorder has not moved yet: asking again would start it twice. */
  private starting = false
  private lastPhase: RecorderPhase = 'idle'

  constructor(
    private readonly host: ConversationMicrophoneHost,
    private readonly active: () => boolean,
  ) {}

  open(): void {
    this.listen()
  }

  close(): void {
    this.cancel()
  }

  /** Open means "record whenever the loop is listening"; the recorder captures from its own start, not on a gate. */
  setGate(gate: MicGate): void {
    if (gate === 'closed') this.wantMic = false
    else if (this.host.state().phase === 'listening') this.listen()
  }

  beginCapture(): void {
    this.listen()
  }

  discard(): void {
    this.cancel()
  }

  commit(): void {
    // The recorder hands its clip over itself.
  }

  forceTurnEnd(): void {
    // The screen finishes a live recording on the tap itself.
  }

  listen(): void {
    const { phase } = this.recorder()
    if (this.starting || phase === 'starting' || phase === 'recording') return // already listening
    this.wantMic = true
    this.tryStart()
  }

  phaseChanged(phase: RecorderPhase): void {
    const was = this.lastPhase
    this.lastPhase = phase
    if (was !== phase) this.starting = false
    if (phase === 'idle' && this.cancelling) {
      this.cancelling = false
    } else if (was !== phase && this.host.state().on && this.active()) {
      this.report(was, phase)
    }
    this.tryStart()
  }

  private cancel(): void {
    this.wantMic = false
    if (!this.active()) return
    this.cancelling = this.recorder().phase !== 'idle'
    this.recorder().cancel()
  }

  private tryStart(): void {
    if (!this.wantMic || !this.active()) return
    if (this.recorder().phase !== 'idle' || this.starting) return // tried again when the recorder settles
    this.wantMic = false
    if (!mayListen(this.host.options().canListen)) { this.host.dispatch({ type: 'failure', reason: 'unavailable' }); return }
    this.starting = true
    void this.recorder().start()
  }

  /** starting -> recording is the user's turn being captured; recording -> transcribing a clip on its way; recording or
   *  transcribing -> idle a dropped one (no speech, cancelled, an empty transcription); starting -> idle a microphone
   *  that was denied or would not open. */
  private report(was: RecorderPhase, now: RecorderPhase): void {
    const { dispatch } = this.host
    if (now === 'choosing') {
      // "Send as audio or convert to text?" needs a hand: hands-free never asks, so a clip that lands here is dropped.
      this.cancelling = true
      this.recorder().cancel()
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

  private recorder(): DictationRecorder {
    return this.host.options().recorder
  }
}
