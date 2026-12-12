// useConversationMode against a fake open-microphone session (HandsFreeSession), a fake recorder (the no-worker
// fallback) and a fake speaker. The machine is tested on its own in lib/voice/conversation-mode.test.ts; these prove
// the wiring feeds it the right events, performs its effects on the session, and keeps the privacy rules.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../lib/api'
import { useVoiceStore } from '../../stores/voice'
import type { ClipRoute } from '../../lib/voice/clip-route'
import type { HandsFreeEvents, HandsFreeHealth } from '../../lib/voice/hands-free-session'
import { PAUSE_RELIABLE, currentEngineFamily, type EchoProfile } from '../../lib/voice/echo-policy'
import { MicError, type VoiceClip } from '../../lib/voice/recorder'
import type { ReplyVoice } from '../../lib/voice/reply-voice'
import type { HeardReading, SpeechProgress } from '../../lib/voice/tts'
import { heardMarkdownChars } from '../../lib/voice/heard-text'
import type { ToolCallListener } from '../../lib/chat-session'
import type { LiveToolCall } from '../../lib/chat-types'
import { ENGLISH_FILLERS } from '../../lib/voice/fillers'
import { VOICE_VIEW_OFF, voiceView } from '../../lib/voice/voice-view'
import { heardReport, REPLY_START_MS, SPEAK_CLAIM_MS, useConversationMode, type ConversationSession, type ReplyTexts } from './useConversationMode'
import type { VoicePhase } from './useVoiceInput'

// The speaker singleton, faked: a test decides what it is reading and when it goes silent.
const fakeSpeaker = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const progressListeners = new Set<(p: SpeechProgress) => void>()
  const state = {
    /** What interrupt() answers: what of the reading was heard. */
    heard: null as HeardReading | null,
    /** The language the speaker says the conversation is read in. */
    language: null as string | null,
    readingLanguage: () => state.language,
    interject: vi.fn(),
    dropFillers: vi.fn(),
    duck: vi.fn(),
    unduck: vi.fn(),
    interrupt: vi.fn((): HeardReading | null => state.heard),
    /** What activeId() answers: each call takes the next value, the last one repeats. */
    queue: [null] as Array<string | null>,
    stop: vi.fn(),
    outcome: { id: 'reply-1', completed: true },
    lastOutcome: () => state.outcome,
    listeners,
    notify: () => { for (const l of [...listeners]) l() },
    activeId: () => (state.queue.length > 1 ? state.queue.shift()! : state.queue[0]),
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } },
    progressListeners,
    onProgress: (l: (p: SpeechProgress) => void) => { progressListeners.add(l); return () => { progressListeners.delete(l) } },
    progress: (p: SpeechProgress) => { for (const l of [...progressListeners]) l(p) },
  }
  return state
})
const setTtsPauseReliable = vi.hoisted(() => vi.fn())
vi.mock('../../lib/voice/tts', () => ({ speaker: fakeSpeaker, setTtsPauseReliable }))
const reportHeardChars = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ ok: true as const, applied: 'pending' as const })))
vi.mock('../../lib/chat-api', async (importOriginal) => ({ ...(await importOriginal<object>()), reportHeardChars }))
const warmVoice = vi.hoisted(() => vi.fn())
vi.mock('../../lib/voice/voice-api', () => ({ warmVoice }))

/** The open microphone, faked: the test fires the worker's events through `events`. */
class FakeSession implements ConversationSession {
  gates: string[] = []
  start = vi.fn(async () => { if (this.workerMissing) this.events.degraded('worker') })
  stop = vi.fn()
  setGate = vi.fn((gate: string, _profile?: EchoProfile) => { this.gates.push(gate) })
  reading = vi.fn()
  /** What the worker's speech detection runs on (Silero unless a test says otherwise). */
  detection: HandsFreeHealth = { vad: 'silero', turn: 'smart-turn', bargeIn: true }
  health = vi.fn(() => this.detection)
  commit = vi.fn()
  discard = vi.fn()
  resumeCapture = vi.fn()
  ownTurn = vi.fn()
  continueTurn = vi.fn()
  forceTurnEnd = vi.fn()
  level = vi.fn((): AnalyserNode | null => MIC_LEVEL)
  constructor(readonly events: HandsFreeEvents, private readonly workerMissing: boolean) {}
}

const MIC_LEVEL = { fftSize: 2048 } as AnalyserNode

interface Props { voicePhase: VoicePhase; replyStreaming: boolean; canListen: boolean; chatKey: string | null; enabled: boolean; toolPending?: boolean; answerNeeded?: boolean }

interface SetupOptions {
  props?: Partial<Props>
  replyVoice?: () => ReplyVoice
  route?: ClipRoute
  workerMissing?: boolean
}

let visibility: DocumentVisibilityState = 'visible'

const CLIP: VoiceClip = { blob: new Blob(['RIFF'], { type: 'audio/wav' }), durationMs: 1200 }

function setup(opts: SetupOptions = {}) {
  const sessions: FakeSession[] = []
  const sessionOptions: Array<{ patienceMs: number }> = []
  const start = vi.fn(async () => {})
  const cancel = vi.fn()
  const stopGeneration = vi.fn(async () => {})
  /** The reply the loop is on: its id, its text while it streams, and its saved text. */
  const reply = { id: 'reply-1', live: null as string | null, saved: null as string | null, savedById: {} as Record<string, string> }
  /** The chat session's tool-call frames, as the screen subscribes the loop to them. */
  const toolCallListeners = new Set<ToolCallListener>()
  /** One tool-call frame. A pending one is the run-time frame of a call that runs without asking, unless running is
   *  false (the announce). */
  const toolCall = (
    status: LiveToolCall['status'],
    frame: { id?: string; replyId?: string; convId?: string; running?: boolean } = {},
  ) => act(() => {
    const { id = 't1', replyId = 'reply-1', convId = 'chat-1', running = status === 'pending' } = frame
    const call: LiveToolCall = { id, name: 'web_search', args: {}, status, ...(running ? { running } : {}) }
    for (const listener of [...toolCallListeners]) listener(convId, replyId, call)
  })
  const onStop = vi.fn()
  const notify = vi.fn()
  const transcriptions: Array<{ resolve: (text: string) => void; reject: (e: Error) => void; signal: AbortSignal }> = []
  const transcribe = vi.fn((_clip: VoiceClip, signal: AbortSignal) =>
    new Promise<string>((resolve, reject) => transcriptions.push({ resolve, reject, signal })))
  const props: Props = { voicePhase: 'idle', replyStreaming: false, canListen: true, chatKey: 'chat-1', enabled: true, ...opts.props }
  const sendText = vi.fn()
  const sendClip = vi.fn()
  const hook = renderHook((p: Props) => useConversationMode({
    voice: { phase: p.voicePhase, start, cancel },
    replyStreaming: p.replyStreaming,
    toolPending: p.toolPending ?? false,
    answerNeeded: p.answerNeeded ?? false,
    canListen: p.canListen,
    chatKey: p.chatKey,
    stopGeneration,
    liveReplyId: () => (reply.live !== null ? reply.id : null),
    liveContent: () => reply.live,
    onToolCall: (l: ToolCallListener) => { toolCallListeners.add(l); return () => { toolCallListeners.delete(l) } },
    replyMarkdown: (id: string) => reply.savedById[id] ?? (id === reply.id ? reply.saved : null),
    onStop,
    enabled: p.enabled,
    transcribe,
    clipRoute: () => opts.route ?? 'text',
    sendText,
    sendClip,
    notify,
    createSession: (events, sessionOpts) => {
      sessionOptions.push(sessionOpts)
      const session = new FakeSession(events, opts.workerMissing === true)
      sessions.push(session)
      return session
    },
    ...(opts.replyVoice ? { replyVoice: opts.replyVoice } : {}),
  }), { initialProps: props })
  // The screen sends through sendForConversation, which tells the loop at once.
  sendText.mockImplementation(() => hook.result.current.emit({ type: 'message-sent', cascade: true }))
  sendClip.mockImplementation(() => hook.result.current.emit({ type: 'message-sent', cascade: false }))
  const update = (change: Partial<Props>) => {
    Object.assign(props, change)
    act(() => hook.rerender({ ...props }))
  }
  /** The fallback recorder moves through phases as it really does. */
  const voice = (...phases: VoicePhase[]) => { for (const phase of phases) update({ voicePhase: phase }) }
  const session = () => sessions[sessions.length - 1]
  const phase = () => hook.result.current.phase
  /** The worker hears speech, then ends the turn with a clip. */
  const speakTurn = () => {
    act(() => session().events.speechStart(640))
    act(() => session().events.turnEnd(CLIP, 900))
  }
  const transcribed = async (text: string) => {
    await act(async () => { transcriptions[transcriptions.length - 1].resolve(text) })
  }
  /** A turn up to the reply streaming. */
  const toGenerating = async () => {
    act(() => hook.result.current.enable())
    speakTurn()
    await transcribed('hello')
    update({ replyStreaming: true })
  }
  /** A turn up to the reply being read by the fake speaker. */
  const toSpeaking = async () => {
    await toGenerating()
    fakeSpeaker.queue = ['reply-1']
    update({ replyStreaming: false })
  }
  return {
    ...hook, sessions, sessionOptions, session, phase, start, cancel, stopGeneration, reply, toolCall, toolCallListeners, onStop, notify, transcribe, transcriptions,
    sendText, sendClip, update, voice, speakTurn, transcribed, toGenerating, toSpeaking,
  }
}

beforeEach(() => {
  visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  fakeSpeaker.queue = [null]
  fakeSpeaker.outcome = { id: 'reply-1', completed: true }
  fakeSpeaker.stop.mockClear()
  fakeSpeaker.listeners.clear()
  fakeSpeaker.progressListeners.clear()
  fakeSpeaker.heard = null
  fakeSpeaker.language = null
  fakeSpeaker.interject.mockClear()
  fakeSpeaker.dropFillers.mockClear()
  fakeSpeaker.interrupt.mockClear()
  fakeSpeaker.duck.mockClear()
  fakeSpeaker.unduck.mockClear()
  setTtsPauseReliable.mockClear()
  reportHeardChars.mockReset()
  reportHeardChars.mockImplementation(async () => ({ ok: true as const, applied: 'pending' as const }))
  // Interrupting by speaking is off unless a test is about it: the rest of this file is the loop without it.
  useVoiceStore.setState({ audioMode: 'ask', readAloud: 'off', autoStop: false, bargeIn: false, echoProfile: 'speakers' })
})

afterEach(() => {
  vi.useRealTimers()
  voiceView.patch(VOICE_VIEW_OFF)
})

describe('a hands-free turn on the open microphone', () => {
  it('the tap opens the session once and listens with the gate open', () => {
    const h = setup()

    act(() => h.result.current.enable())

    expect(h.sessions).toHaveLength(1)
    expect(h.session().start).toHaveBeenCalledTimes(1)
    expect(h.session().gates).toEqual(['open'])
    expect(h.phase()).toBe('listening')
  })

  it('hears the user, transcribes the turn and sends the text', async () => {
    const h = setup()
    act(() => h.result.current.enable())

    act(() => h.session().events.speechStart(640))
    expect(h.phase()).toBe('capturing')
    act(() => h.session().events.turnEnd(CLIP, 900))
    expect(h.phase()).toBe('transcribing')
    expect(h.transcribe).toHaveBeenCalledWith(CLIP, expect.any(AbortSignal))
    await h.transcribed('hello there')

    expect(h.sendText).toHaveBeenCalledWith('hello there')
    expect(h.phase()).toBe('generating')
    expect(h.session().commit).toHaveBeenCalledTimes(1)
  })

  it('keeps the microphone open through the reply with the gate closed, and opens the gate once it was read', async () => {
    vi.useFakeTimers()
    const h = setup()
    await h.toSpeaking()
    expect(h.phase()).toBe('speaking')
    expect(h.session().gates).toEqual(['open', 'closed'])
    expect(h.session().stop).not.toHaveBeenCalled()

    fakeSpeaker.queue = [null]
    act(() => fakeSpeaker.notify())

    expect(h.phase()).toBe('listening')
    expect(h.session().gates).toEqual(['open', 'closed', 'open'])
    expect(h.sessions).toHaveLength(1)
  })

  it('an empty transcript goes back to listening with the mic still open, no second session', async () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.speakTurn()

    await h.transcribed('   ')

    expect(h.phase()).toBe('listening')
    expect(h.session().discard).toHaveBeenCalled()
    expect(h.session().stop).not.toHaveBeenCalled()
    expect(h.sessions).toHaveLength(1)
    expect(h.sendText).not.toHaveBeenCalled()
  })

  // Review P2 C-6: a transcription failure pauses the loop with the daemon's reason (it replaced 'a transcription that
  // fails says so and goes back to listening'; E-16, E-21).
  it('a transcription the daemon refuses says its reason, pauses and closes the mic', async () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.speakTurn()

    const refusal = new ApiError('stt_start_failed', 'Speech-to-text could not start: whisper-server exited.', 503)
    await act(async () => { h.transcriptions[0].reject(refusal) })

    expect(h.notify).toHaveBeenCalledWith('Speech-to-text could not start: whisper-server exited.')
    expect(h.phase()).toBe('idle')
    expect(h.result.current.active).toBe(true)
    expect(h.session().stop).toHaveBeenCalled()
  })

  it('any other transcription failure says it could not be converted, and pauses', async () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.speakTurn()

    await act(async () => { h.transcriptions[0].reject(new Error('network down')) })

    expect(h.notify).toHaveBeenCalledWith('The recording could not be converted to text.')
    expect(h.phase()).toBe('idle')
  })

  it('sends the utterance as audio when the route says so, without transcribing it', () => {
    const h = setup({ route: 'audio' })
    act(() => h.result.current.enable())

    h.speakTurn()

    expect(h.sendClip).toHaveBeenCalledWith(CLIP)
    expect(h.transcribe).not.toHaveBeenCalled()
    expect(h.phase()).toBe('generating')
  })

  it('with nothing to take the utterance, says what to set up and closes the mic', () => {
    const h = setup({ route: 'setup' })
    act(() => h.result.current.enable())

    h.speakTurn()

    expect(h.phase()).toBe('idle')
    expect(h.result.current.active).toBe(true)
    expect(h.session().stop).toHaveBeenCalled()
    expect(h.notify).toHaveBeenCalled()
  })

  it('speech that resumes during transcription keeps the utterance growing and drops that transcription', async () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.speakTurn()

    act(() => h.session().events.speechStart(3000))

    expect(h.phase()).toBe('capturing')
    expect(h.session().resumeCapture).toHaveBeenCalledTimes(1)
    expect(h.transcriptions[0].signal.aborted).toBe(true)
    await h.transcribed('a late result')
    expect(h.sendText).not.toHaveBeenCalled()
  })

  it('a tap while capturing ends the turn now', () => {
    const h = setup()
    act(() => h.result.current.enable())
    act(() => h.session().events.speechStart(640))

    act(() => h.result.current.interrupt())

    expect(h.session().forceTurnEnd).toHaveBeenCalledTimes(1)
  })

  // Review P2 C-5 (ruling X-7): arch §1.3 has no transcribing | interrupt row, so the tap changes nothing and the
  // finished turn is sent (it replaced 'a tap while it is transcribing drops that utterance and captures again').
  it('a tap while it is transcribing leaves the user\'s finished turn to be sent', async () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.speakTurn()

    act(() => h.result.current.interrupt())
    await h.transcribed('my finished turn')

    expect(h.transcriptions[0].signal.aborted).toBe(false)
    expect(h.session().discard).not.toHaveBeenCalled()
    expect(h.sendText).toHaveBeenCalledTimes(1)
    expect(h.sendText).toHaveBeenCalledWith('my finished turn')
  })

  it('ignores events from a session that has already been stopped', () => {
    const h = setup()
    act(() => h.result.current.enable())
    const old = h.session()
    act(() => h.result.current.disable())

    act(() => old.events.speechStart(1))
    act(() => old.events.turnEnd(CLIP, 1))

    expect(h.result.current.active).toBe(false)
    expect(h.transcribe).not.toHaveBeenCalled()
  })
})

describe('Settings → Voice → Advanced: Wait after I stop mid-sentence', () => {
  it('gives the session the patience saved in the store', () => {
    useVoiceStore.setState({ turnPatienceMs: 4500 })
    const h = setup()

    act(() => h.result.current.enable())

    expect(h.sessionOptions).toEqual([expect.objectContaining({ patienceMs: 4500 })])
  })
})

// Review P2 C-7: speech-to-text is woken while the user talks, as dictation does, so the first turn does not wait for it.
describe('warming speech-to-text', () => {
  beforeEach(() => warmVoice.mockClear())

  it('wakes it when the mic opens for turns that go through speech-to-text', () => {
    const h = setup({ route: 'text' })

    act(() => h.result.current.enable())

    expect(warmVoice).toHaveBeenCalledTimes(1)
  })

  it('leaves it asleep when turns go to the model as audio', () => {
    const h = setup({ route: 'audio' })

    act(() => h.result.current.enable())

    expect(warmVoice).not.toHaveBeenCalled()
  })
})

describe('when the speech worker cannot run (arch §1.4 fallback 3)', () => {
  it('C-13: a worker that fails while capturing drops that utterance and listens on the recorder', () => {
    const h = setup()
    act(() => h.result.current.enable())
    act(() => h.session().events.speechStart(640))
    expect(h.phase()).toBe('capturing')

    act(() => h.session().events.degraded('worker'))

    expect(h.phase()).toBe('listening')
    expect(h.start).toHaveBeenCalledTimes(1)
  })

  it('records with the dictation recorder instead', () => {
    const h = setup({ workerMissing: true })

    act(() => h.result.current.enable())

    expect(h.start).toHaveBeenCalledTimes(1)
    expect(h.phase()).toBe('listening')
  })

  it('walks a turn on the recorder and listens again after the reply', () => {
    vi.useFakeTimers()
    const h = setup({ workerMissing: true })
    act(() => h.result.current.enable())
    h.voice('starting', 'recording')
    expect(h.phase()).toBe('capturing')
    h.voice('transcribing')
    expect(h.phase()).toBe('transcribing')
    expect(h.transcribe).not.toHaveBeenCalled() // the recorder transcribes its own clip
    act(() => h.result.current.emit({ type: 'message-sent', cascade: true }))
    h.voice('idle')
    expect(h.phase()).toBe('generating')
    h.update({ replyStreaming: true })
    fakeSpeaker.queue = ['reply-1']
    h.update({ replyStreaming: false })
    expect(h.start).toHaveBeenCalledTimes(1) // the mic stays shut while the reply is read out
    fakeSpeaker.queue = [null]
    act(() => fakeSpeaker.notify())
    expect(h.phase()).toBe('listening')
    expect(h.start).toHaveBeenCalledTimes(2)
  })

  it('a recording that held no speech goes back to listening and records again', () => {
    const h = setup({ workerMissing: true })
    act(() => h.result.current.enable())

    h.voice('starting', 'recording', 'idle')

    expect(h.phase()).toBe('listening')
    expect(h.start).toHaveBeenCalledTimes(2)
  })

  it('a denied microphone (starting, then idle) fails the turn instead of retrying', () => {
    const h = setup({ workerMissing: true })
    act(() => h.result.current.enable())

    h.voice('starting', 'idle')

    expect(h.phase()).toBe('idle')
    expect(h.result.current.active).toBe(true)
    expect(h.start).toHaveBeenCalledTimes(1)
  })

  it('a clip that lands on the "audio or text?" choice is dropped (nobody is there to answer)', () => {
    const h = setup({ workerMissing: true })
    act(() => h.result.current.enable())

    h.voice('starting', 'recording', 'choosing')

    expect(h.cancel).toHaveBeenCalled()
    expect(h.phase()).toBe('listening')
  })

  it('a clip attached as audio hands the message over from capturing, and the recorder letting go does not end the loop', () => {
    const h = setup({ workerMissing: true })
    act(() => h.result.current.enable())
    h.voice('starting', 'recording')
    act(() => h.result.current.emit({ type: 'message-sent', cascade: false })) // attach() calls onClip first ...
    h.voice('idle') // ... and only then lets the recorder go
    expect(h.result.current.active).toBe(true)
    expect(h.phase()).toBe('generating')
  })

  it('turning the mode off cancels the clip being recorded', () => {
    const h = setup({ workerMissing: true })
    act(() => h.result.current.enable())
    h.voice('starting', 'recording')
    act(() => h.result.current.disable())
    expect(h.cancel).toHaveBeenCalled()
    expect(h.result.current.active).toBe(false)
    h.voice('idle') // the cancelled recording lets go: nothing wakes the machine
    expect(h.phase()).toBe('idle')
  })
})

describe('barge-in while the reply is being written', () => {
  it('stops that reply and listens with the gate open, the mode still on', async () => {
    const h = setup()
    await h.toGenerating()

    act(() => h.result.current.interrupt())

    expect(h.stopGeneration).toHaveBeenCalledTimes(1)
    expect(h.result.current.active).toBe(true)
    expect(h.phase()).toBe('capturing')
    expect(h.session().gates).toEqual(['open', 'closed', 'open'])
    expect(h.sessions).toHaveLength(1)
  })

  it('ignores a send refusal that lands after the barge-in started a fresh capture', async () => {
    const h = setup()
    await h.toGenerating()
    act(() => h.result.current.interrupt())
    act(() => h.result.current.emit({ type: 'send-failed' }))
    expect(h.phase()).toBe('capturing')
    expect(h.result.current.active).toBe(true)
  })

  it('a barge-in while a reply voice speaks stops it, not the browser speaker', async () => {
    const voice = fakeVoice()
    const h = setup({ replyVoice: () => voice })
    await h.toGenerating()
    voice.reading = 'reply-1'
    h.update({ replyStreaming: false })
    act(() => h.result.current.interrupt())
    expect(voice.stop).toHaveBeenCalled()
    expect(fakeSpeaker.stop).not.toHaveBeenCalled()
  })
})

describe('a microphone that would not open', () => {
  it('a denied microphone fails the turn with its message and closes the session', () => {
    const h = setup()
    act(() => h.result.current.enable())

    act(() => h.session().events.failure(new MicError('denied', 'Microphone access was denied.')))

    expect(h.phase()).toBe('idle')
    expect(h.result.current.active).toBe(true)
    expect(h.session().stop).toHaveBeenCalled()
    expect(h.notify).toHaveBeenCalledWith('Microphone access was denied.')
  })

  it('the next tap after a failed turn opens the microphone again', () => {
    const h = setup()
    act(() => h.result.current.enable())
    act(() => h.session().events.failure(new MicError('busy', 'busy')))

    act(() => h.result.current.interrupt())

    expect(h.sessions).toHaveLength(2)
    expect(h.phase()).toBe('capturing')
  })

  it('no model ready: the mic is not opened for the turn', () => {
    const h = setup()
    act(() => h.result.current.enable())
    act(() => h.session().events.failure(new MicError('busy', 'busy')))
    h.update({ canListen: false })
    act(() => h.result.current.interrupt())
    expect(h.phase()).toBe('idle')
    expect(h.sessions).toHaveLength(1)
  })

  it('cannot be turned on without a model ready', () => {
    const h = setup({ props: { canListen: false } })
    act(() => h.result.current.enable())
    expect(h.result.current.active).toBe(false)
    expect(h.sessions).toHaveLength(0)
  })
})

describe('privacy', () => {
  it('never opens the mic while the tab is hidden', () => {
    visibility = 'hidden'
    const h = setup()
    act(() => h.result.current.enable())
    expect(h.sessions).toHaveLength(0)
    expect(h.phase()).toBe('idle')
  })

  it('hiding the tab mid-utterance ends the mode, drops the utterance and closes the mic', () => {
    const h = setup()
    act(() => h.result.current.enable())
    act(() => h.session().events.speechStart(640))
    visibility = 'hidden'
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(h.result.current.active).toBe(false)
    expect(h.session().discard).toHaveBeenCalled()
    expect(h.session().stop).toHaveBeenCalled()
  })

  it('does not reopen the gate after a reply once the tab is hidden', async () => {
    vi.useFakeTimers()
    const h = setup()
    await h.toSpeaking()
    expect(h.phase()).toBe('speaking')
    visibility = 'hidden'
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(h.result.current.active).toBe(false)
    expect(h.session().gates).toEqual(['open', 'closed'])
    expect(h.session().stop).toHaveBeenCalled()
  })
})

describe('a message the chat refused', () => {
  it('stops waiting for a reply that never starts, and closes the mic', async () => {
    vi.useFakeTimers()
    const h = setup()
    act(() => h.result.current.enable())
    h.speakTurn()
    await h.transcribed('hello')
    expect(h.phase()).toBe('generating')
    act(() => { vi.advanceTimersByTime(REPLY_START_MS + 10) })
    expect(h.phase()).toBe('idle')
    expect(h.result.current.active).toBe(true)
    expect(h.session().stop).toHaveBeenCalled()
  })

  it('does not give up on a reply that did start', async () => {
    vi.useFakeTimers()
    const h = setup()
    await h.toGenerating()
    act(() => { vi.advanceTimersByTime(REPLY_START_MS * 3) })
    expect(h.phase()).toBe('generating')
  })

  it('a send that comes back refused ends the turn at once', async () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.speakTurn()
    await h.transcribed('hello')
    act(() => h.result.current.emit({ type: 'send-failed' }))
    expect(h.phase()).toBe('idle')
    expect(h.result.current.active).toBe(true)
  })

  it('a reply that ends without being read aloud leaves the turn at idle after the grace', async () => {
    vi.useFakeTimers()
    const h = setup()
    await h.toGenerating()
    h.update({ replyStreaming: false }) // the speaker never picked the reply up
    act(() => { vi.advanceTimersByTime(SPEAK_CLAIM_MS + 200) })
    expect(h.phase()).toBe('idle')
    expect(h.result.current.active).toBe(true)
  })

  it('losing the model before stream metadata ends the turn without waiting for the watchdog', async () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.speakTurn()
    await h.transcribed('hello')
    expect(h.phase()).toBe('generating')
    h.update({ canListen: false })
    expect(h.phase()).toBe('idle')
    expect(h.result.current.active).toBe(true)
  })
})

describe('the user’s voice settings are not rewritten', () => {
  it('turning the mode on leaves audioMode, readAloud and autoStop as they were, and says it is hands-free', () => {
    const h = setup()
    act(() => h.result.current.enable())
    expect(useVoiceStore.getState().audioMode).toBe('ask')
    expect(useVoiceStore.getState().readAloud).toBe('off')
    expect(useVoiceStore.getState().autoStop).toBe(false)
    expect(h.result.current.handsFree()).toBe(true)
    act(() => h.result.current.disable())
    expect(h.result.current.handsFree()).toBe(false)
  })
})

describe('the chat and the screen', () => {
  it('moving to another chat ends the mode, but the chat this loop’s first message creates does not', () => {
    const h = setup({ props: { chatKey: null } })
    act(() => h.result.current.enable())
    h.update({ chatKey: 'created-by-the-first-message' })
    expect(h.result.current.active).toBe(true)
    h.update({ chatKey: 'another-chat' })
    expect(h.result.current.active).toBe(false)
    expect(h.session().stop).toHaveBeenCalled()
  })

  it('a chat that is left for a new one (null) ends the mode too', () => {
    const h = setup({ props: { chatKey: 'chat-1' } })
    act(() => h.result.current.enable())
    h.update({ chatKey: null })
    expect(h.result.current.active).toBe(false)
  })

  it('a reply the speaker finished before the hook subscribed still lets the loop go on', async () => {
    vi.useFakeTimers()
    const h = setup()
    await h.toGenerating()
    fakeSpeaker.queue = ['reply-1', null] // reading when the stream ends, silent by the time speaking is subscribed to
    h.update({ replyStreaming: false })
    expect(h.phase()).toBe('listening')
    expect(h.session().gates.at(-1)).toBe('open')
  })

  it('leaving the screen with the mode on stops whatever the speaker is reading and closes the mic', () => {
    const h = setup()
    act(() => h.result.current.enable())
    fakeSpeaker.stop.mockClear()
    const session = h.session()
    h.unmount()
    expect(fakeSpeaker.stop).toHaveBeenCalled()
    expect(session.stop).toHaveBeenCalled()
  })

  it('turning the mode off closes the mic', () => {
    const h = setup()
    act(() => h.result.current.enable())
    act(() => h.result.current.disable())
    expect(h.session().stop).toHaveBeenCalled()
    expect(h.result.current.active).toBe(false)
  })
})

// #329's review: nothing checked that the opt-in actually gates the loop. Deleting the gate failed no test.
describe('the Settings opt-in is the master switch', () => {
  it('cannot be turned on while the opt-in is off', () => {
    const h = setup({ props: { enabled: false } })
    act(() => h.result.current.enable())
    expect(h.result.current.active).toBe(false)
    expect(h.sessions).toHaveLength(0)
  })

  it('turning the opt-in off while the mode is on ends it and drops the utterance in progress', () => {
    const h = setup()
    act(() => h.result.current.enable())
    act(() => h.session().events.speechStart(640))
    h.update({ enabled: false })
    expect(h.result.current.active).toBe(false)
    expect(h.session().discard).toHaveBeenCalled()
  })

  it('turning it off mid-reply stops the speech', async () => {
    vi.useFakeTimers()
    const h = setup()
    await h.toSpeaking()
    expect(h.phase()).toBe('speaking')
    fakeSpeaker.stop.mockClear()
    h.update({ enabled: false })
    expect(h.result.current.active).toBe(false)
    expect(fakeSpeaker.stop).toHaveBeenCalled()
  })

  it('turning it off while the mode is off changes nothing, and it can be turned on again afterwards', () => {
    const h = setup({ props: { enabled: false } })
    h.update({ enabled: true })
    act(() => h.result.current.enable())
    expect(h.result.current.active).toBe(true)
  })
})

describe('reading completion safety', () => {
  it('does not reopen the gate when reading was stopped or failed', async () => {
    const h = setup()
    await h.toSpeaking()
    expect(h.phase()).toBe('speaking')
    fakeSpeaker.outcome = { id: 'reply-1', completed: false }
    fakeSpeaker.queue = [null]
    act(() => fakeSpeaker.notify())
    expect(h.phase()).toBe('idle')
    expect(h.session().gates).toEqual(['open', 'closed'])
  })

  it('does not reopen the gate after another reading replaces the claimed reply', async () => {
    const h = setup()
    await h.toSpeaking()
    fakeSpeaker.queue = ['manual-old-message']
    act(() => fakeSpeaker.notify())
    expect(h.phase()).toBe('speaking')
    fakeSpeaker.outcome = { id: 'manual-old-message', completed: true }
    fakeSpeaker.queue = [null]
    act(() => fakeSpeaker.notify())
    expect(h.phase()).toBe('idle')
    expect(h.result.current.active).toBe(true)
    expect(h.session().gates).toEqual(['open', 'closed'])
  })
})

describe('pending read-aloud when the mode stops', () => {
  it('drops queued speech when the beta is turned off during generation', async () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.speakTurn()
    await h.transcribed('hello')
    expect(h.phase()).toBe('generating')
    h.update({ enabled: false })
    expect(h.onStop).toHaveBeenCalledOnce()
    expect(h.stopGeneration).not.toHaveBeenCalled()
    expect(h.result.current.active).toBe(false)
  })

  it('drops queued speech on an explicit stop too, but not while already off', () => {
    const h = setup()
    act(() => h.result.current.disable())
    expect(h.onStop).not.toHaveBeenCalled()
    act(() => h.result.current.enable())
    act(() => h.result.current.disable())
    expect(h.onStop).toHaveBeenCalledOnce()
  })
})

/** A reply voice the test drives: what it is reading, how its last reading ended, and its stop. */
function fakeVoice() {
  const listeners = new Set<() => void>()
  const voice = {
    reading: null as string | null,
    outcome: null as { id: string; completed: boolean } | null,
    stop: vi.fn(),
    activeId: () => voice.reading,
    lastOutcome: () => voice.outcome,
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } },
    finish: (completed: boolean) => {
      voice.outcome = { id: voice.reading!, completed }
      voice.reading = null
      for (const l of [...listeners]) l()
    },
  }
  return voice
}

describe('the reply\'s voice is whatever replyVoice names (arch 3.4)', () => {
  async function toSpeakingThrough(voice: ReturnType<typeof fakeVoice>) {
    const h = setup({ replyVoice: () => voice })
    await h.toGenerating()
    voice.reading = 'reply-1'
    h.update({ replyStreaming: false })
    return h
  }

  it('hears the reply out through it and listens again, never asking the browser speaker', async () => {
    const voice = fakeVoice()
    const h = await toSpeakingThrough(voice)
    expect(h.phase()).toBe('speaking')
    act(() => voice.finish(true))
    expect(h.phase()).toBe('listening')
    expect(h.session().gates.at(-1)).toBe('open')
  })

  it('a reading it did not finish ends the turn without opening the gate', async () => {
    const voice = fakeVoice()
    const h = await toSpeakingThrough(voice)
    act(() => voice.finish(false))
    expect(h.phase()).toBe('idle')
    expect(h.session().gates).toEqual(['open', 'closed'])
  })

  it('a reading it finished before the stream ended counts as heard: the gate reopens', async () => {
    const voice = fakeVoice()
    const h = setup({ replyVoice: () => voice })
    await h.toGenerating()
    voice.reading = 'reply-1'
    act(() => voice.finish(true))
    h.update({ replyStreaming: false })
    expect(h.phase()).toBe('listening')
    expect(h.session().gates.at(-1)).toBe('open')
  })

  it('a hands-free browser-voice turn: another message\'s read-aloud completing during generating does not reopen the gate', async () => {
    vi.useFakeTimers()
    const h = setup({ replyVoice: () => fakeSpeaker as unknown as ReplyVoice })
    await h.toGenerating()
    fakeSpeaker.outcome = { id: 'another-message', completed: true }
    h.update({ replyStreaming: false })
    act(() => { vi.advanceTimersByTime(SPEAK_CLAIM_MS + 200) })
    expect(h.phase()).toBe('idle')
    expect(h.session().gates).toEqual(['open', 'closed'])
  })
})

// QG-4: a Speak button pressed on a message (or anything else reading aloud) while the loop listens must not send
// TurboLLM's own words back as the user's next message.
describe('a reading the loop did not start never becomes the user\'s turn', () => {
  const startOutsideReading = () => {
    fakeSpeaker.queue = ['an-older-message']
    act(() => fakeSpeaker.notify())
  }
  const endOutsideReading = () => {
    fakeSpeaker.queue = [null]
    act(() => fakeSpeaker.notify())
  }

  it('closes the gate while it reads, and sends nothing the worker still reports', () => {
    const h = setup()
    act(() => h.result.current.enable())

    startOutsideReading()
    act(() => h.session().events.speechStart(640))
    act(() => h.session().events.turnEnd(CLIP, 900))

    expect(h.session().gates).toEqual(['open', 'closed'])
    expect(h.transcribe).not.toHaveBeenCalled()
    expect(h.sendText).not.toHaveBeenCalled()
    expect(h.phase()).toBe('listening')
  })

  it('opens the gate again when the reading ends', () => {
    const h = setup()
    act(() => h.result.current.enable())
    startOutsideReading()

    endOutsideReading()

    expect(h.session().gates).toEqual(['open', 'closed', 'open'])
  })

  it('drops an utterance being captured when such a reading starts, back to listening', () => {
    const h = setup()
    act(() => h.result.current.enable())
    act(() => h.session().events.speechStart(640))

    startOutsideReading()

    expect(h.session().discard).toHaveBeenCalled()
    expect(h.phase()).toBe('listening')
    expect(h.session().gates).toEqual(['open', 'closed'])
  })

  it('does not stop the reading the user asked for', () => {
    const h = setup()
    act(() => h.result.current.enable())
    fakeSpeaker.stop.mockClear()

    startOutsideReading()

    expect(fakeSpeaker.stop).not.toHaveBeenCalled()
  })

  it('leaves the loop\'s own reply reading to the reply rules', async () => {
    const h = setup()
    await h.toSpeaking()

    act(() => fakeSpeaker.notify())

    expect(h.phase()).toBe('speaking')
    expect(h.session().gates).toEqual(['open', 'closed'])
  })

  it('keeps the recorder fallback shut while such a reading runs', () => {
    const h = setup({ workerMissing: true })
    act(() => h.result.current.enable())
    h.voice('starting', 'recording')

    startOutsideReading()
    h.voice('idle')

    expect(h.cancel).toHaveBeenCalled()
    expect(h.phase()).toBe('listening')
    expect(h.start).toHaveBeenCalledTimes(1)
    endOutsideReading()
    expect(h.start).toHaveBeenCalledTimes(2)
  })
})

// Review P2 (C-1, C-2, C-3): whether the microphone may hear is one rule, re-applied after every transition and on
// every speaker announcement: the phase's gate, and no reading the loop did not start.
describe('the microphone never hears a reading it did not start, whenever that reading began', () => {
  const read = (id: string | null) => {
    fakeSpeaker.queue = [id]
    act(() => fakeSpeaker.notify())
  }

  it('C-1: Speak on the reply the loop just read is someone else\'s reading once the loop has listened again', async () => {
    const h = setup()
    await h.toSpeaking()
    read(null) // the reply was read to the end
    expect(h.phase()).toBe('listening')

    read('reply-1') // "say that again"
    act(() => h.session().events.speechStart(9000))
    act(() => h.session().events.turnEnd(CLIP, 900))

    expect(h.sendText).toHaveBeenCalledTimes(1)
    expect(h.session().gates.at(-1)).toBe('closed')
  })

  it('C-2 path 1: a reading that began while paused keeps the mic shut when a tap opens it', async () => {
    const h = setup()
    await h.toSpeaking()
    fakeSpeaker.outcome = { id: 'reply-1', completed: false }
    read(null)
    expect(h.phase()).toBe('idle')

    read('an-older-message')
    act(() => h.result.current.interrupt())
    const second = h.session()
    act(() => second.events.speechStart(100))
    act(() => second.events.turnEnd(CLIP, 900))

    expect(h.sessions).toHaveLength(2)
    expect(second.gates[0]).toBe('closed')
    expect(h.sendText).toHaveBeenCalledTimes(1)
  })

  it('C-2 path 2: turning the mode on during a reading opens the mic with the gate closed', () => {
    const h = setup()
    fakeSpeaker.queue = ['a-typed-reply-read-always']

    act(() => h.result.current.enable())
    act(() => h.session().events.speechStart(100))
    act(() => h.session().events.turnEnd(CLIP, 900))

    expect(h.session().gates).toEqual(['closed'])
    expect(h.transcribe).not.toHaveBeenCalled()
  })

  it('C-2 path 3: Speak while transcribing closes the gate but keeps the user\'s finished turn', async () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.speakTurn()

    read('an-older-message')
    act(() => h.session().events.speechStart(5000))
    await h.transcribed('my own words')

    expect(h.session().gates).toEqual(['open', 'closed'])
    expect(h.session().resumeCapture).not.toHaveBeenCalled()
    expect(h.transcriptions[0].signal.aborted).toBe(false)
    expect(h.sendText).toHaveBeenCalledWith('my own words')
  })

  it('C-3: after a tap during an outside reading, the gate opens again when the reading ends', () => {
    const h = setup()
    act(() => h.result.current.enable())
    read('an-older-message')
    act(() => h.result.current.interrupt())

    read(null)

    expect(h.session().gates.at(-1)).toBe('open')
    h.speakTurn()
    expect(h.transcribe).toHaveBeenCalledTimes(1)
  })

  it('a tap during the loop\'s own reading still captures', async () => {
    const h = setup()
    await h.toSpeaking()

    act(() => h.result.current.interrupt())

    expect(h.phase()).toBe('capturing')
    expect(h.session().gates.at(-1)).toBe('open')
  })
})

describe('a worker that fails during transcription', () => {
  it('still sends the turn already at speech-to-text', async () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.speakTurn()

    act(() => h.session().events.degraded('worker'))
    await h.transcribed('kept')

    expect(h.sendText).toHaveBeenCalledWith('kept')
  })
})

// Plan P4-9: the controller tells the overlay where the conversation is (arch §2.10), through the voice view store and
// never through React state for captions or the level (arch A9).
describe('what the overlay is told', () => {
  const view = () => voiceView.get()
  const word = (piece: string, at: number, w: string): SpeechProgress =>
    ({ readingId: 'reply-1', kind: 'reply', word: w, at, piece, rate: 1, estimated: false })

  it('follows each phase with its state word', async () => {
    const h = setup()
    act(() => h.result.current.enable())
    expect(view()).toMatchObject({ phase: 'listening', label: 'listening' })
    act(() => h.session().events.speechStart(640))
    expect(view()).toMatchObject({ phase: 'capturing', label: 'hearing' })
    act(() => h.session().events.turnEnd(CLIP, 900))
    expect(view()).toMatchObject({ phase: 'transcribing', label: 'thinking' })
    await h.transcribed('hello')
    expect(view()).toMatchObject({ phase: 'generating', label: 'thinking' })
  })

  it('says Speaking once the reply is being read, even while it is still written', async () => {
    const h = setup()
    await h.toGenerating()
    act(() => fakeSpeaker.progress({ readingId: 'reply-1', kind: 'reply', state: 'start' }))
    expect(view().label).toBe('speaking')
  })

  it('says Using a tool while a tool of the reply runs, and goes back after', async () => {
    const h = setup()
    await h.toGenerating()
    h.update({ toolPending: true })
    expect(view().label).toBe('tool')
    h.update({ toolPending: false })
    expect(view().label).toBe('thinking')
  })

  it('shows the transcript as the caption of the user, and clears both captions when the user speaks again', async () => {
    const h = setup()
    await h.toSpeaking()
    expect(view().userCaption).toBe('hello')
    act(() => fakeSpeaker.progress(word('Hi there.', 3, 'there.')))
    expect(view().assistantCaption).toEqual({ text: 'Hi there.', spokenTo: 9 })
    fakeSpeaker.queue = [null]
    act(() => fakeSpeaker.notify())
    act(() => h.session().events.speechStart(100))
    expect(view()).toMatchObject({ userCaption: '', assistantCaption: null })
  })

  it('moves the assistant caption with each word without re-rendering the screen', async () => {
    const h = setup()
    await h.toSpeaking()
    const before = h.result.current
    act(() => fakeSpeaker.progress(word('One two three.', 0, 'One')))
    act(() => fakeSpeaker.progress(word('One two three.', 4, 'two')))
    expect(view().assistantCaption).toEqual({ text: 'One two three.', spokenTo: 7 })
    expect(h.result.current).toBe(before)
  })

  it('says once that detection fell back to basic end-of-turn detection', () => {
    const h = setup()
    act(() => h.result.current.enable())
    const listener = vi.fn()
    const off = voiceView.subscribe(listener)
    act(() => h.session().events.degraded('turn-model'))
    act(() => h.session().events.degraded('turn-model'))
    off()
    expect(view().notice).toBe('Using basic end-of-turn detection')
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('E-46: says once that speech detection fell back to loudness, so interrupting by voice is off', () => {
    const h = setup()
    act(() => h.result.current.enable())
    const listener = vi.fn()
    const off = voiceView.subscribe(listener)
    act(() => h.session().events.degraded('vad'))
    act(() => h.session().events.degraded('turn-model'))
    off()
    expect(view().notice).toBe('Speech detection fell back to loudness; interrupting by voice is off')
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('when the loop pauses, says why; listening again clears it', () => {
    const h = setup()
    act(() => h.result.current.enable())
    act(() => h.session().events.failure(new MicError('denied', 'Microphone access was denied.')))
    expect(view()).toMatchObject({ phase: 'idle', label: 'paused' })
    expect(view().notice).toMatch(/microphone/i)
    act(() => h.result.current.interrupt())
    expect(view().notice).toBeNull()
  })


  it('turning the mode off puts the view back to off', async () => {
    const h = setup()
    await h.toSpeaking()
    act(() => h.result.current.disable())
    expect(view()).toEqual(VOICE_VIEW_OFF)
  })

  it('gives the level of the open microphone for the orb', () => {
    const h = setup()
    expect(h.result.current.level()).toBeNull()
    act(() => h.result.current.enable())
    expect(h.result.current.level()).toBe(MIC_LEVEL)
  })
})

// Plan P3a-12 (arch 2.6, 4.5): a tap or Stop over a reply keeps only what was heard.
describe('interrupting a reply keeps what was heard', () => {
  const REPLY = 'First sentence here. Second one follows. Third is long.'
  const HEARD: HeardReading = { id: 'reply-1', heardSpoken: 'First sentence here.' }
  const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

  it('a tap over a streaming reply takes the heard text, reports it in Markdown characters, stops the reply, captures', async () => {
    const h = setup()
    await h.toGenerating()
    h.reply.live = REPLY
    fakeSpeaker.heard = HEARD
    act(() => h.result.current.interrupt())
    expect(fakeSpeaker.interrupt).toHaveBeenCalledTimes(1)
    expect(reportHeardChars).toHaveBeenCalledWith('chat-1', 'reply-1', heardMarkdownChars(REPLY, HEARD.heardSpoken))
    expect(fakeSpeaker.interrupt.mock.invocationCallOrder[0]).toBeLessThan(reportHeardChars.mock.invocationCallOrder[0])
    expect(h.stopGeneration).toHaveBeenCalledTimes(1)
    expect(h.phase()).toBe('capturing')
  })

  it('Stop over a reply only being read reports against its saved text and listens; nothing is left to stop', async () => {
    const h = setup()
    await h.toSpeaking()
    h.reply.saved = REPLY
    fakeSpeaker.heard = HEARD
    act(() => h.result.current.emit({ type: 'stop-pressed' }))
    expect(reportHeardChars).toHaveBeenCalledWith('chat-1', 'reply-1', heardMarkdownChars(REPLY, HEARD.heardSpoken))
    expect(h.stopGeneration).not.toHaveBeenCalled()
    expect(h.phase()).toBe('listening')
  })

  it('Stop before any of the reply was read reports that none of it was heard', async () => {
    const h = setup()
    await h.toGenerating()
    h.reply.live = 'Partial answer'
    act(() => h.result.current.emit({ type: 'stop-pressed' }))
    expect(reportHeardChars).toHaveBeenCalledWith('chat-1', 'reply-1', 0)
    expect(h.stopGeneration).toHaveBeenCalledTimes(1)
  })

  it('a reading that already ended, with no reply streaming, is never reported', async () => {
    const h = setup()
    await h.toSpeaking()
    act(() => h.result.current.emit({ type: 'stop-pressed' }))
    expect(reportHeardChars).not.toHaveBeenCalled()
  })

  it('a voice that cannot tell what was heard (the stream player), its reply still written: stopGeneration stops it (with the reply id); nothing is reported here', async () => {
    const voice = fakeVoice()
    const h = setup({ replyVoice: () => voice })
    await h.toGenerating()
    h.reply.live = REPLY
    act(() => h.result.current.interrupt())
    expect(voice.stop).not.toHaveBeenCalled()
    expect(h.stopGeneration).toHaveBeenCalledTimes(1)
    expect(reportHeardChars).not.toHaveBeenCalled()
  })

  it('a voice that cannot tell what was heard, its reply only being read: the loop stops it; nothing is reported', async () => {
    const voice = fakeVoice()
    const h = setup({ replyVoice: () => voice })
    await h.toGenerating()
    voice.reading = 'reply-1'
    h.update({ replyStreaming: false })
    expect(h.phase()).toBe('speaking')
    act(() => h.result.current.emit({ type: 'stop-pressed' }))
    expect(voice.stop).toHaveBeenCalled()
    expect(h.stopGeneration).not.toHaveBeenCalled()
    expect(reportHeardChars).not.toHaveBeenCalled()
  })

  it('a report that fails is logged, never shown', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    reportHeardChars.mockRejectedValueOnce(new Error('offline'))
    const h = setup()
    await h.toGenerating()
    h.reply.live = REPLY
    fakeSpeaker.heard = HEARD
    act(() => h.result.current.interrupt())
    await flush()
    expect(warn).toHaveBeenCalled()
    expect(h.notify).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('the next turn waits for the report, but never more than 1 s', async () => {
    vi.useFakeTimers()
    reportHeardChars.mockImplementation(() => new Promise(() => {}))
    const h = setup()
    await h.toGenerating()
    h.reply.live = REPLY
    fakeSpeaker.heard = HEARD
    act(() => h.result.current.interrupt())
    act(() => h.session().events.turnEnd(CLIP, 900))
    await h.transcribed('and another thing')
    await flush()
    expect(h.sendText).toHaveBeenCalledTimes(1) // the first turn only
    await act(async () => { vi.advanceTimersByTime(999) })
    expect(h.sendText).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(1) })
    await flush()
    expect(h.sendText).toHaveBeenLastCalledWith('and another thing')
  })

  it('the next turn waits for the stopped reply to settle', async () => {
    let settle: () => void = () => {}
    const h = setup()
    h.stopGeneration.mockImplementation(() => new Promise<void>((resolve) => { settle = resolve }))
    await h.toGenerating()
    h.reply.live = REPLY
    act(() => h.result.current.interrupt())
    act(() => h.session().events.turnEnd(CLIP, 900))
    await h.transcribed('and another thing')
    await flush()
    expect(h.sendText).toHaveBeenCalledTimes(1)
    await act(async () => { settle() })
    await flush()
    expect(h.sendText).toHaveBeenLastCalledWith('and another thing')
  })

  it('a turn with nothing to wait for is still sent at once', async () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.speakTurn()
    await h.transcribed('hello')
    expect(h.sendText).toHaveBeenCalledWith('hello')
  })

  it('the overlay says Interrupted for 500 ms (PG-10)', async () => {
    vi.useFakeTimers()
    const h = setup()
    await h.toGenerating()
    fakeSpeaker.heard = HEARD
    h.reply.live = REPLY
    act(() => h.result.current.interrupt())
    expect(voiceView.get().label).toBe('interrupted')
    act(() => { vi.advanceTimersByTime(499) })
    expect(voiceView.get().label).toBe('interrupted')
    act(() => { vi.advanceTimersByTime(1) })
    expect(voiceView.get().label).toBe('hearing')
  })
})

// Review P3a web C-2 and C-5: only the loop's own reply is reported, and never against a text shorter than what was said.
describe('heardReport', () => {
  const LIVE = 'One sentence. Two sentences here. Three.'
  const texts = (over: Partial<ReplyTexts> = {}): ReplyTexts =>
    ({ liveId: null, liveContent: null, lastLive: null, claimed: null, saved: () => null, ...over })
  const heard = (id: string, heardSpoken: string) => ({ voiceTells: true as const, heard: { id, heardSpoken } })

  it('is nothing for a voice that cannot tell what was heard', () => {
    expect(heardReport({ voiceTells: false }, texts({ liveId: 'r1', liveContent: LIVE }))).toBeNull()
  })

  it('reports the live reply against its live text', () => {
    expect(heardReport(heard('r1', 'One sentence.'), texts({ liveId: 'r1', liveContent: LIVE })))
      .toEqual({ replyId: 'r1', heardChars: heardMarkdownChars(LIVE, 'One sentence.') })
  })

  it('reports the claimed reading (the reply read after its stream ended) against its saved text', () => {
    expect(heardReport(heard('r1', 'One sentence.'), texts({ claimed: 'r1', saved: () => LIVE })))
      .toEqual({ replyId: 'r1', heardChars: heardMarkdownChars(LIVE, 'One sentence.') })
  })

  it('reports this turn\'s reply against its last live text once the page shows its stream ended, before it is claimed', () => {
    expect(heardReport(heard('r1', 'One sentence.'), texts({ lastLive: { id: 'r1', content: LIVE } })))
      .toEqual({ replyId: 'r1', heardChars: heardMarkdownChars(LIVE, 'One sentence.') })
  })

  it('C-2: a reading of another message (a Speak button), with no live reply, reports nothing', () => {
    expect(heardReport(heard('m2', 'Old.'), texts({ claimed: 'r1', saved: () => 'Old. Reply.' }))).toBeNull()
  })

  it('C-2: a reading of another message while the reply is written reports none of the reply heard', () => {
    expect(heardReport(heard('m2', 'Old.'), texts({ liveId: 'r1', liveContent: LIVE, saved: () => 'Old. Reply.' })))
      .toEqual({ replyId: 'r1', heardChars: 0 })
  })

  it('nothing read while the reply is written reports none of it heard', () => {
    expect(heardReport({ voiceTells: true, heard: null }, texts({ liveId: 'r1', liveContent: LIVE }))).toEqual({ replyId: 'r1', heardChars: 0 })
  })

  it('C-5: a cached text shorter than what was said gives way to the last live text seen', () => {
    const cut = heardReport(heard('r1', 'One sentence. Two sentences here.'),
      texts({ claimed: 'r1', lastLive: { id: 'r1', content: LIVE }, saved: () => '' }))
    expect(cut).toEqual({ replyId: 'r1', heardChars: heardMarkdownChars(LIVE, 'One sentence. Two sentences here.') })
  })

  it('C-5: the last live text of another reply is not used', () => {
    expect(heardReport(heard('r1', 'One sentence.'), texts({ claimed: 'r1', lastLive: { id: 'r0', content: LIVE }, saved: () => null }))).toBeNull()
  })

  it('with no text known for the reply, reports nothing (never a guessed cut)', () => {
    expect(heardReport(heard('r1', 'One sentence.'), texts({ claimed: 'r1' }))).toBeNull()
  })
})

describe('the heard report through the hook (C-2, C-5)', () => {
  const REPLY = 'First sentence here. Second one follows. Third is long.'

  it('C-2: Stop while a Speak button reads an older message never reports that message', async () => {
    const h = setup()
    await h.toSpeaking()
    h.reply.savedById.m2 = 'An older reply. With two sentences.'
    fakeSpeaker.heard = { id: 'm2', heardSpoken: 'An older reply.' }
    act(() => h.result.current.emit({ type: 'stop-pressed' }))
    expect(reportHeardChars.mock.calls.filter((c) => c[1] === 'm2')).toEqual([])
  })

  it('C-5: after an error ended the stream, a reading cut later is measured against the live text it had', async () => {
    const h = setup()
    await h.toGenerating()
    h.reply.live = REPLY
    h.update({})
    h.reply.live = null
    h.reply.saved = '' // the cache never got the reply
    fakeSpeaker.queue = ['reply-1']
    h.update({ replyStreaming: false })
    expect(h.phase()).toBe('speaking')
    fakeSpeaker.heard = { id: 'reply-1', heardSpoken: 'First sentence here. Second one follows.' }
    act(() => h.result.current.emit({ type: 'stop-pressed' }))
    expect(reportHeardChars).toHaveBeenCalledWith('chat-1', 'reply-1', heardMarkdownChars(REPLY, 'First sentence here. Second one follows.'))
  })
})

// Review P3a web C-7 (arch 4.5 rules 3 and 5): every next turn waits, not only one that goes through send-turn.
describe('every next turn waits for the interrupted reply to settle', () => {
  const REPLY = 'First sentence here. Second one follows.'
  const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

  it('an utterance sent as audio waits for the stopped reply to let go', async () => {
    let settle: () => void = () => {}
    const h = setup({ route: 'audio' })
    h.stopGeneration.mockImplementation(() => new Promise<void>((resolve) => { settle = resolve }))
    act(() => h.result.current.enable())
    h.speakTurn()
    expect(h.sendClip).toHaveBeenCalledTimes(1)
    h.update({ replyStreaming: true })
    act(() => h.result.current.interrupt())
    act(() => h.session().events.turnEnd(CLIP, 900))
    await flush()
    expect(h.sendClip).toHaveBeenCalledTimes(1)
    await act(async () => { settle() })
    await flush()
    expect(h.sendClip).toHaveBeenCalledTimes(2)
  })

  it('a turn the screen sends itself (the dictation recorder) waits too, through sendWhenSettled', async () => {
    let settle: () => void = () => {}
    const h = setup()
    h.stopGeneration.mockImplementation(() => new Promise<void>((resolve) => { settle = resolve }))
    await h.toGenerating()
    act(() => h.result.current.interrupt())
    const send = vi.fn()
    act(() => h.result.current.sendWhenSettled(send))
    await flush()
    expect(send).not.toHaveBeenCalled()
    await act(async () => { settle() })
    await flush()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('with a heard report that hangs, the turn goes after 1 s', async () => {
    vi.useFakeTimers()
    reportHeardChars.mockImplementation(() => new Promise(() => {}))
    const h = setup()
    await h.toGenerating()
    h.reply.live = REPLY
    fakeSpeaker.heard = { id: 'reply-1', heardSpoken: 'First sentence here.' }
    act(() => h.result.current.interrupt())
    const send = vi.fn()
    act(() => h.result.current.sendWhenSettled(send))
    await act(async () => { vi.advanceTimersByTime(999) })
    expect(send).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(1) })
    await flush()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('with nothing to wait for, sends at once', () => {
    const h = setup()
    act(() => h.result.current.enable())
    act(() => h.session().events.speechStart(10))
    const send = vi.fn()
    act(() => h.result.current.sendWhenSettled(send))
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('a turn abandoned while it waited (the mode ended) is not sent late', async () => {
    let settle: () => void = () => {}
    const h = setup()
    h.stopGeneration.mockImplementation(() => new Promise<void>((resolve) => { settle = resolve }))
    await h.toGenerating()
    act(() => h.result.current.interrupt())
    const send = vi.fn()
    act(() => h.result.current.sendWhenSettled(send))
    act(() => h.result.current.disable())
    await act(async () => { settle() })
    await flush()
    expect(send).not.toHaveBeenCalled()
  })
})

// Review P3a web F-4: what an interrupted reply leaves to wait for belongs to that run of the mode.
describe('a new run of the mode starts with nothing to wait for', () => {
  it('a stop that never settles does not hold the first turn after the mode is turned off and on', async () => {
    const h = setup()
    h.stopGeneration.mockImplementation(() => new Promise<void>(() => {}))
    await h.toGenerating()
    act(() => h.result.current.interrupt())
    act(() => h.result.current.disable())
    act(() => h.result.current.enable())
    h.speakTurn()
    await h.transcribed('a fresh start')
    expect(h.sendText).toHaveBeenLastCalledWith('a fresh start')
  })
})

// Review P4 B-4: the screen says a reply waits on the user; the conversation writes the one notice.
describe('the notice has one writer', () => {
  it('the fallback-detection notice comes back after the answer-needed notice clears', () => {
    const h = setup()
    act(() => h.result.current.enable())
    act(() => h.session().events.degraded('turn-model'))
    h.update({ answerNeeded: true })
    expect(voiceView.get().notice).toBe('Your answer is needed below.')
    h.update({ answerNeeded: false })
    expect(voiceView.get().notice).toBe('Using basic end-of-turn detection')
  })

  it('the answer-needed notice is back after a pause ends while the reply still waits', () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.update({ answerNeeded: true })
    act(() => h.session().events.failure(new MicError('busy', 'busy')))
    act(() => h.result.current.interrupt())
    expect(voiceView.get().notice).toBe('Your answer is needed below.')
  })
})

// Review P4 B-5 (E-26): the overlay gives the real reason when nothing can take the turn, and Resume says why it cannot.
describe('paused with no model ready', () => {
  it('the pause says no model is ready, not that the microphone stopped', () => {
    const h = setup()
    act(() => h.result.current.enable())
    act(() => h.session().events.failure(new MicError('busy', 'busy')))
    h.update({ canListen: false })
    act(() => h.result.current.interrupt())
    expect(h.phase()).toBe('idle')
    expect(voiceView.get().notice).toMatch(/model/i)
    expect(voiceView.get().notice).not.toBe('The microphone stopped.')
  })

  it('Resume with no model ready says so, and stays paused', () => {
    const h = setup()
    act(() => h.result.current.enable())
    act(() => h.session().events.failure(new MicError('busy', 'busy')))
    expect(voiceView.get().notice).toBe('The microphone stopped.')
    h.update({ canListen: false })
    act(() => h.result.current.enable())
    expect(h.phase()).toBe('idle')
    expect(voiceView.get().notice).toMatch(/model/i)
  })

  it('a real microphone failure keeps its own reason', () => {
    const h = setup()
    act(() => h.result.current.enable())
    act(() => h.session().events.failure(new MicError('denied', 'Microphone access was denied.')))
    expect(voiceView.get().notice).toBe('The microphone stopped.')
  })
})

// Plan P5-5 (founder decision 4): one short filler when a tool of the reply starts, at most once per reply, never into
// a conversation that is not in English, never for a spoken (pure-voice) reply.
describe('a filler while a tool runs', () => {
  async function replyBeingWritten(h: ReturnType<typeof setup>) {
    await h.toGenerating()
    h.reply.live = ''
    h.update({})
  }

  it('a tool starting says one filler from the rotation', async () => {
    const h = setup()
    await replyBeingWritten(h)
    h.toolCall('pending')
    expect(fakeSpeaker.interject).toHaveBeenCalledTimes(1)
    expect(ENGLISH_FILLERS).toContain(fakeSpeaker.interject.mock.calls[0][0])
  })

  it('a second tool of the same reply says nothing more', async () => {
    const h = setup()
    await replyBeingWritten(h)
    h.toolCall('pending', { id: 't1' })
    h.toolCall('done', { id: 't1' })
    h.toolCall('pending', { id: 't2' })
    expect(fakeSpeaker.interject).toHaveBeenCalledTimes(1)
  })

  it('a replayed frame (a reattach) says nothing more', async () => {
    const h = setup()
    await replyBeingWritten(h)
    h.toolCall('pending', { id: 't1' })
    h.toolCall('pending', { id: 't1' })
    expect(fakeSpeaker.interject).toHaveBeenCalledTimes(1)
  })

  it('a tool waiting for approval says nothing (a "let me check" while waiting for a click would mislead)', async () => {
    const h = setup()
    await replyBeingWritten(h)
    h.toolCall('awaiting_approval')
    expect(fakeSpeaker.interject).not.toHaveBeenCalled()
  })

  it('a conversation read in another language gets no English filler', async () => {
    const h = setup()
    await replyBeingWritten(h)
    fakeSpeaker.language = 'es'
    h.toolCall('pending')
    expect(fakeSpeaker.interject).not.toHaveBeenCalled()
  })

  it('a reply the loop does not follow (another chat, another reply) says nothing', async () => {
    const h = setup()
    await replyBeingWritten(h)
    h.toolCall('pending', { replyId: 'other-reply' })
    h.toolCall('pending', { convId: 'other-chat' })
    expect(fakeSpeaker.interject).not.toHaveBeenCalled()
  })

  it('a spoken (pure-voice) reply gets no filler', async () => {
    const h = setup({ route: 'audio' })
    act(() => h.result.current.enable())
    h.speakTurn()
    h.update({ replyStreaming: true })
    h.reply.live = ''
    h.update({})
    expect(h.phase()).toBe('generating')
    h.toolCall('pending')
    expect(fakeSpeaker.interject).not.toHaveBeenCalled()
  })

  it('nothing is said with the mode off', () => {
    const h = setup()
    h.reply.live = ''
    h.update({})
    h.toolCall('pending')
    expect(fakeSpeaker.interject).not.toHaveBeenCalled()
    expect(h.toolCallListeners.size).toBe(0)
  })
})

// Founder rule (P5): a filler is never heard back as the user's turn. A filler reading of its own (filler:<n>) is not the
// loop's claimed reply, so the microphone is held shut while it plays (the QG-4 rule) and opens once it ends.
describe('a filler is never heard as the user', () => {
  it('a filler still playing after the reply was read keeps the microphone shut until it ends', async () => {
    const h = setup()
    await h.toSpeaking()
    fakeSpeaker.queue = [null]
    act(() => fakeSpeaker.notify())
    expect(h.phase()).toBe('listening')
    const gates = h.session().gates.length
    fakeSpeaker.queue = ['filler:1']
    act(() => fakeSpeaker.notify())
    expect(h.session().gates.slice(gates)).toEqual(['closed'])
    act(() => h.session().events.speechStart(10))
    expect(h.phase()).toBe('listening')
    fakeSpeaker.queue = [null]
    act(() => fakeSpeaker.notify())
    expect(h.session().gates[h.session().gates.length - 1]).toBe('open')
  })
})

// Verify R-1 (C-7 regression): on the dictation recorder, the recorder goes idle right after handing its turn over.
// That clip-empty must not throw away a turn waiting for the interrupted reply to settle; it is sent once, after.
describe('a turn waiting for the interrupted reply is not lost', () => {
  const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

  /** The recorder path up to a reply being written, then a tap over it with its stop still pending. */
  async function recorderTurnAfterBargeIn() {
    let settle: () => void = () => {}
    const h = setup({ workerMissing: true })
    h.stopGeneration.mockImplementation(() => new Promise<void>((resolve) => { settle = resolve }))
    act(() => h.result.current.enable())
    h.voice('starting', 'recording', 'transcribing')
    act(() => h.result.current.emit({ type: 'message-sent', cascade: true }))
    h.voice('idle')
    h.update({ replyStreaming: true })
    expect(h.phase()).toBe('generating')
    act(() => h.result.current.interrupt())
    h.voice('starting', 'recording', 'transcribing')
    expect(h.phase()).toBe('transcribing')
    // What the screen does with the recorder's text: sendSpokenText -> sendWhenSettled -> send -> message-sent.
    const send = vi.fn(() => h.result.current.emit({ type: 'message-sent', cascade: true }))
    act(() => h.result.current.sendWhenSettled(send))
    h.voice('idle') // the recorder lets go of the clip it handed over
    return { h, send, settle: () => settle() }
  }

  it('the recorder going idle while the turn waits does not drop it: it is sent once the stop settles', async () => {
    const { h, send, settle } = await recorderTurnAfterBargeIn()
    expect(h.phase()).toBe('transcribing')
    expect(send).not.toHaveBeenCalled()
    await act(async () => { settle() })
    await flush()
    expect(send).toHaveBeenCalledTimes(1)
    expect(h.phase()).toBe('generating')
  })

  it('a turn the user really abandoned (the mode ended) is still dropped', async () => {
    const { h, send, settle } = await recorderTurnAfterBargeIn()
    act(() => h.result.current.disable())
    await act(async () => { settle() })
    await flush()
    expect(send).not.toHaveBeenCalled()
  })

  it('a turn the user spoke on from (a new utterance began) is dropped: the growing utterance is the turn', async () => {
    let settle: () => void = () => {}
    const h = setup()
    h.stopGeneration.mockImplementation(() => new Promise<void>((resolve) => { settle = resolve }))
    await h.toGenerating()
    act(() => h.result.current.interrupt())
    act(() => h.session().events.turnEnd(CLIP, 900))
    await h.transcribed('first words')
    expect(h.sendText).toHaveBeenCalledTimes(1) // only the turn before the barge-in
    act(() => h.session().events.speechStart(10))
    await act(async () => { settle() })
    await flush()
    expect(h.sendText).toHaveBeenCalledTimes(1)
  })
})

// Review P5 B-1 (founder ruling X-1): never a filler over an approval prompt.
describe('no filler over an approval prompt', () => {
  it('the announce of a call that then asks for approval gets no filler', async () => {
    const h = setup()
    await h.toGenerating()
    h.reply.live = ''
    h.update({})
    h.toolCall('pending', { running: false }) // the announce: no policy known yet
    h.toolCall('awaiting_approval')
    expect(fakeSpeaker.interject).not.toHaveBeenCalled()
  })

  it('a filler of a call that ran is dropped when another call of the reply asks for approval', async () => {
    const h = setup()
    await h.toGenerating()
    h.reply.live = ''
    h.update({})
    h.toolCall('pending', { id: 't1' }) // call 1 runs without asking: its filler
    expect(fakeSpeaker.interject).toHaveBeenCalledTimes(1)
    h.toolCall('awaiting_approval', { id: 't2' }) // call 2 asks
    expect(fakeSpeaker.dropFillers).toHaveBeenCalledTimes(1)
  })

  it('an approval in a reply the loop does not follow drops nothing', async () => {
    const h = setup()
    await h.toGenerating()
    h.reply.live = ''
    h.update({})
    h.toolCall('awaiting_approval', { replyId: 'other-reply' })
    expect(fakeSpeaker.dropFillers).not.toHaveBeenCalled()
  })
})

// Review P5 B-2: production never marks a turn non-cascade (sendForConversation sends no cascade). What says a reply is
// a spoken one is its voice: the stream player, not the browser speaker. Such a reply gets no browser-voice filler.
describe('no filler over a spoken reply', () => {
  it('a reply heard through its own voice (the stream player) gets no filler, even on a turn counted as cascade', async () => {
    const voice = fakeVoice()
    const h = setup({ replyVoice: () => voice })
    await h.toGenerating() // message-sent as the screen sends it: counted as cascade
    h.reply.live = ''
    h.update({})
    h.toolCall('pending')
    expect(fakeSpeaker.interject).not.toHaveBeenCalled()
  })
})

// Review P5 B-4: a turn abandoned while it waited hands its waits back: the next turn still waits for the stop.
describe('a waiting turn the user spoke over gives its waits to the next turn', () => {
  it('turn B, spoken over waiting turn A, waits for the stop A was waiting for, and is sent once after it', async () => {
    let settle: () => void = () => {}
    const h = setup()
    h.stopGeneration.mockImplementation(() => new Promise<void>((resolve) => { settle = resolve }))
    await h.toGenerating()
    act(() => h.result.current.interrupt())
    act(() => h.session().events.turnEnd(CLIP, 900))
    await h.transcribed('turn A') // deferred: the stop has not settled
    act(() => h.session().events.speechStart(10)) // the user speaks on: A is abandoned
    act(() => h.session().events.turnEnd(CLIP, 900))
    await h.transcribed('turn B')
    expect(h.sendText).toHaveBeenCalledTimes(1) // only the turn before the barge-in
    await act(async () => { settle() })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(h.sendText.mock.calls.map((c) => c[0])).toEqual(['hello', 'turn B'])
  })
})

// Review P5 B-6: a filler is never said into a reading of another message (a Speak button's).
describe('no filler into another reading', () => {
  it('while a Speak button reads an older message, a tool of the reply gets no filler', async () => {
    const h = setup()
    await h.toGenerating()
    h.reply.live = ''
    h.update({})
    fakeSpeaker.queue = ['m2']
    h.toolCall('pending')
    expect(fakeSpeaker.interject).not.toHaveBeenCalled()
  })

  it('while the reply itself is being read, a tool of it still gets its filler', async () => {
    const h = setup()
    await h.toGenerating()
    h.reply.live = ''
    h.update({})
    fakeSpeaker.queue = ['reply-1']
    h.toolCall('pending')
    expect(fakeSpeaker.interject).toHaveBeenCalledTimes(1)
  })
})

// Plan P3b-8 (arch §1.2 steps 6-8): speaking over a reply holds it at once, the candidate is transcribed and judged,
// and only words stop the reply and become the next turn (sent as transcribed, never transcribed twice).
describe('interrupting the reply by speaking (P3b-8)', () => {
  const spoken = (w: string): SpeechProgress =>
    ({ readingId: 'reply-1', kind: 'reply', word: w, at: 0, piece: w, rate: 1, estimated: false })

  beforeEach(() => {
    useVoiceStore.setState({ bargeIn: true, echoProfile: 'headphones' })
  })

  afterEach(() => {
    delete (globalThis as { TurboLLMNative?: unknown }).TurboLLMNative
  })

  /** The reply streams and the speaker reads it. */
  async function overTheReply(opts: SetupOptions = {}) {
    const h = setup(opts)
    await h.toGenerating()
    fakeSpeaker.queue = ['reply-1']
    act(() => fakeSpeaker.notify())
    return h
  }

  /** The user speaks over the reply, and the worker ends that candidate turn. */
  function speakOver(h: ReturnType<typeof setup>, speechMs = 900) {
    act(() => h.session().events.speechStart(5000))
    act(() => h.session().events.turnEnd(CLIP, speechMs))
  }

  it('a text turn with the setting on listens past its reply, with the profile the user chose', async () => {
    const h = await overTheReply()
    expect(h.session().gates.at(-1)).toBe('barge-in')
    expect(h.session().setGate).toHaveBeenLastCalledWith('barge-in', 'headphones')
  })

  it('with the setting off the reply is not listened past', async () => {
    useVoiceStore.setState({ bargeIn: false })
    const h = await overTheReply()
    expect(h.session().gates.at(-1)).toBe('closed')
  })

  it('E-46: on the loudness detector the reply is not listened past', async () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.session().detection = { vad: 'energy', turn: 'silence', bargeIn: false }
    h.speakTurn()
    await h.transcribed('hello')
    expect(h.session().gates.at(-1)).toBe('closed')
  })

  it('a turn sent as audio (a pure-voice turn) keeps the gate closed during its reply', async () => {
    const h = setup({ route: 'audio' })
    act(() => h.result.current.enable())
    h.speakTurn()
    expect(h.sendClip).toHaveBeenCalledTimes(1)
    expect(h.session().gates.at(-1)).toBe('closed')
  })

  it('a reply voice that cannot hold its reading (the stream player) keeps the gate closed', async () => {
    const voice = fakeVoice()
    const h = setup({ replyVoice: () => voice })
    await h.toGenerating()
    expect(h.session().gates.at(-1)).toBe('closed')
  })

  describe('F-2: the worker is told a reading only while a piece of it is voiced, so it learns only the reply\'s echo', () => {
    const piece = (state: 'start' | 'pause' | 'resume' | 'end') =>
      act(() => fakeSpeaker.progress({ readingId: 'reply-1', kind: 'reply', state }))

    it('a reading begun with no piece voiced yet is not told', async () => {
      const h = await overTheReply()
      expect(h.session().reading).not.toHaveBeenCalledWith(true)
    })

    it('a piece starting is told', async () => {
      const h = await overTheReply()
      piece('start')
      expect(h.session().reading).toHaveBeenLastCalledWith(true)
    })

    it('a piece ending with nothing more to voice (a tool call, a think gap) is told', async () => {
      const h = await overTheReply()
      piece('start')
      piece('end')
      expect(h.session().reading).toHaveBeenLastCalledWith(false)
    })

    it('the duck is told', async () => {
      const h = await overTheReply()
      piece('start')
      act(() => h.session().events.speechStart(5000))
      expect(h.session().reading).toHaveBeenLastCalledWith(false)
    })
  })

  it('speech over the reply holds the reading at once and opens the gate to hear the user out', async () => {
    const h = await overTheReply()
    act(() => fakeSpeaker.progress({ readingId: 'reply-1', kind: 'reply', state: 'start' }))
    act(() => h.session().events.speechStart(5000))
    expect(fakeSpeaker.duck).toHaveBeenCalledTimes(1)
    expect(h.phase()).toBe('ducked')
    expect(h.session().gates.at(-1)).toBe('open')
    expect(h.session().reading).toHaveBeenLastCalledWith(false)
  })

  it('an echo of what the reading just said resumes it and sends nothing', async () => {
    const h = await overTheReply()
    for (const w of ['the', 'forecast', 'for', 'tuesday']) act(() => fakeSpeaker.progress(spoken(w)))
    speakOver(h)
    expect(h.phase()).toBe('confirming')
    await h.transcribed('forecast for Tuesday')
    expect(fakeSpeaker.unduck).toHaveBeenCalledTimes(1)
    expect(h.phase()).toBe('generating')
    expect(h.session().discard).toHaveBeenCalled()
    expect(h.sendText).toHaveBeenCalledTimes(1)
    expect(h.session().gates.at(-1)).toBe('barge-in')
  })

  it('a filler the reading said counts as its own speech too', async () => {
    const h = await overTheReply()
    act(() => fakeSpeaker.progress({ ...spoken('let'), kind: 'filler' }))
    act(() => fakeSpeaker.progress({ ...spoken('me'), kind: 'filler' }))
    act(() => fakeSpeaker.progress({ ...spoken('check'), kind: 'filler' }))
    speakOver(h)
    await h.transcribed('let me check')
    expect(fakeSpeaker.unduck).toHaveBeenCalledTimes(1)
  })

  it('a backchannel resumes the reading and sends nothing', async () => {
    const h = await overTheReply()
    speakOver(h)
    await h.transcribed('Mm-hmm.')
    expect(fakeSpeaker.unduck).toHaveBeenCalledTimes(1)
    expect(h.phase()).toBe('generating')
    expect(h.sendText).toHaveBeenCalledTimes(1)
  })

  it('F-4: speech before the reply\'s reading began holds that reading as it begins, until the user is heard out', async () => {
    const h = setup()
    await h.toGenerating()
    act(() => h.session().events.speechStart(5000))
    expect(h.phase()).toBe('ducked')
    expect(fakeSpeaker.duck).toHaveBeenCalledTimes(1)
    fakeSpeaker.queue = ['reply-1']
    act(() => fakeSpeaker.notify())
    expect(h.phase()).toBe('ducked')
    expect(fakeSpeaker.unduck).not.toHaveBeenCalled()
    act(() => h.session().events.clipEmpty())
    expect(fakeSpeaker.unduck).toHaveBeenCalledTimes(1)
    expect(h.phase()).toBe('generating')
  })

  it('F-5: the speech worker dying while the reply is held lets the reply go on', async () => {
    const h = await overTheReply()
    act(() => h.session().events.speechStart(5000))
    act(() => h.session().events.degraded('worker'))
    expect(h.phase()).toBe('generating')
    expect(fakeSpeaker.unduck).toHaveBeenCalledTimes(1)
  })

  it('F-5: Silero failing while the reply is held lets the reply go on, and speech no longer holds it', async () => {
    const h = await overTheReply()
    act(() => h.session().events.speechStart(5000))
    h.session().detection = { vad: 'energy', turn: 'smart-turn', bargeIn: false }
    act(() => h.session().events.degraded('vad'))
    expect(h.phase()).toBe('generating')
    expect(fakeSpeaker.unduck).toHaveBeenCalledTimes(1)
    act(() => h.session().events.speechStart(9000))
    expect(h.phase()).toBe('generating')
    expect(fakeSpeaker.duck).toHaveBeenCalledTimes(1)
  })

  it('F-6 / QG-4: a Speak-button reading during the loop\'s claimed reply shuts the mic, and nothing it hears is sent', async () => {
    const h = setup()
    await h.toSpeaking()
    fakeSpeaker.queue = ['older-message']
    act(() => fakeSpeaker.notify())
    expect(h.session().gates.at(-1)).toBe('closed')
    h.speakTurn()
    expect(h.transcribe).toHaveBeenCalledTimes(1)
    expect(h.sendText.mock.calls).toEqual([['hello']])
  })

  describe('F-3 / E-1 (a): the user goes on talking while the cut-in is judged', () => {
    const CLIP2: VoiceClip = { blob: new Blob(['RIFF2'], { type: 'audio/wav' }), durationMs: 2100 }
    const CLIP3: VoiceClip = { blob: new Blob(['RIFF3'], { type: 'audio/wav' }), durationMs: 2600 }

    /** A first candidate is at speech-to-text, then the user speaks on and the worker ends the whole utterance. */
    async function speakOnWhileJudged() {
      const h = await overTheReply()
      act(() => h.session().events.speechStart(5000))
      act(() => h.session().events.turnEnd(CLIP, 600))
      expect(h.phase()).toBe('confirming')
      const first = h.transcriptions[h.transcriptions.length - 1]
      act(() => h.session().events.speechStart(5800))
      act(() => h.session().events.turnEnd(CLIP2, 1500))
      return { h, first }
    }

    it('drops the first judgement and judges the whole utterance once, sent as one turn', async () => {
      const { h, first } = await speakOnWhileJudged()
      expect(first.signal.aborted).toBe(true)
      expect(h.session().resumeCapture).toHaveBeenCalled()
      expect(h.transcribe).toHaveBeenLastCalledWith(CLIP2, expect.anything())
      fakeSpeaker.queue = [null] // the words' interrupt ends the reading
      await h.transcribed('wait, what about Wednesday')
      await act(async () => {})
      expect(h.sendText.mock.calls).toEqual([['hello']])
      expect(h.session().continueTurn).toHaveBeenCalledTimes(1)

      act(() => h.session().events.turnEnd(CLIP3, 1900)) // its judged end (review CR-2)
      await h.transcribed('wait, what about Wednesday instead?')
      await act(async () => {})
      expect(h.sendText.mock.calls).toEqual([['hello'], ['wait, what about Wednesday instead?']])
      expect(fakeSpeaker.unduck).not.toHaveBeenCalled()
    })

    it('a first part that sounded like a backchannel drops nothing before the whole is judged', async () => {
      const { h, first } = await speakOnWhileJudged()
      await act(async () => { first.resolve('Okay.') })
      expect(h.session().discard).not.toHaveBeenCalled()
      expect(fakeSpeaker.unduck).not.toHaveBeenCalled()
      expect(h.phase()).toBe('confirming')
    })
  })

  it('F-1 / H-16: a held reply whose cut-in ends as a backchannel is judged, then let go on once', async () => {
    const h = await overTheReply()
    act(() => h.session().events.speechStart(5000))
    expect(h.phase()).toBe('ducked')
    act(() => h.session().events.turnEnd(CLIP, 224))
    expect(h.phase()).toBe('confirming')
    await h.transcribed('Yeah.')
    expect(fakeSpeaker.unduck).toHaveBeenCalledTimes(1)
    expect(h.phase()).toBe('generating')
  })

  it('a tap while the cut-in is heard out makes it the user\'s own turn: kept, its end judged as usual (e2e F-C)', async () => {
    const h = await overTheReply()
    act(() => h.session().events.speechStart(5000))
    expect(h.phase()).toBe('ducked')
    const gatesBeforeTheTap = [...h.session().gates]
    fakeSpeaker.queue = [null] // the tap's interrupt ends the reading

    act(() => h.result.current.interrupt())

    expect(h.phase()).toBe('capturing')
    expect(h.session().ownTurn).toHaveBeenCalledTimes(1)
    expect(h.session().gates).toEqual(gatesBeforeTheTap)
    expect(h.session().discard).not.toHaveBeenCalled()
  })

  describe('words in the cut-in stop the reply, and the same utterance goes on to its judged end, sent once (review CR-2)', () => {
    const WHOLE: VoiceClip = { blob: new Blob(['RIFF-whole'], { type: 'audio/wav' }), durationMs: 2500 }

    /** The candidate ended on the held reply's short silence and whisper read words in it. */
    async function wordsHeard(h: ReturnType<typeof setup>, text: string) {
      fakeSpeaker.queue = [null] // the words' interrupt ends the reading
      speakOver(h, 800)
      await h.transcribed(text)
      await act(async () => {})
    }

    it('words stop the reading and the reply and are reported, but nothing is sent before the turn ends', async () => {
      const h = await overTheReply()
      fakeSpeaker.heard = { id: 'reply-1', heardSpoken: 'The forecast' }
      h.reply.live = 'The forecast for Tuesday is rain.'
      await wordsHeard(h, 'wait, what about Wednesday?')
      expect(fakeSpeaker.interrupt).toHaveBeenCalledTimes(1)
      expect(fakeSpeaker.unduck).not.toHaveBeenCalled()
      expect(h.stopGeneration).toHaveBeenCalledTimes(1)
      expect(reportHeardChars).toHaveBeenCalledTimes(1)
      expect(h.sendText.mock.calls).toEqual([['hello']])
      expect(h.session().continueTurn).toHaveBeenCalledTimes(1)
      expect(h.session().discard).not.toHaveBeenCalled()
      expect(h.phase()).toBe('capturing')
    })

    it('"Wait, um", a 700 ms pause, then "what about Tokyo?" with fast speech-to-text is one message holding both parts', async () => {
      const h = await overTheReply()
      await wordsHeard(h, 'Wait, um')

      act(() => h.session().events.speechStart(6500))
      act(() => h.session().events.turnEnd(WHOLE, 1800))
      expect(h.transcribe).toHaveBeenLastCalledWith(WHOLE, expect.anything())
      await h.transcribed('Wait, um, what about Tokyo?')
      await act(async () => {})

      expect(h.sendText.mock.calls).toEqual([['hello'], ['Wait, um, what about Tokyo?']])
      expect(h.transcribe).toHaveBeenCalledTimes(3) // the turn, the candidate, then the whole utterance once
      expect(h.phase()).toBe('generating')
      expect(h.session().commit).toHaveBeenCalledTimes(2)
    })

    it('a backchannel still lets the reading go on at once (C07)', async () => {
      const h = await overTheReply()
      speakOver(h, 300)
      await h.transcribed('Mm-hmm.')
      expect(fakeSpeaker.unduck).toHaveBeenCalledTimes(1)
      expect(h.session().continueTurn).not.toHaveBeenCalled()
      expect(h.phase()).toBe('generating')
    })
  })

  describe('the reply cut by words over it is reported heard once, as the speaker heard it (e2e C06 after CR-2)', () => {
    const REPLY = 'Once upon a time there was a fox. It lived by the river. It liked to swim.'
    const HEARD: HeardReading = { id: 'reply-1', heardSpoken: 'Once upon a time there was a fox.' }
    const WHOLE: VoiceClip = { blob: new Blob(['RIFF-whole'], { type: 'audio/wav' }), durationMs: 2500 }
    const heardChars = heardMarkdownChars(REPLY, HEARD.heardSpoken)

    beforeEach(() => {
      fakeSpeaker.heard = HEARD
      // As the real speaker does (tts.ts): interrupt ends the reading and announces it before it returns.
      fakeSpeaker.interrupt.mockImplementation(() => {
        const heard = fakeSpeaker.heard
        fakeSpeaker.queue = [null]
        fakeSpeaker.notify()
        return heard
      })
    })

    afterEach(() => {
      fakeSpeaker.interrupt.mockImplementation(() => fakeSpeaker.heard)
    })

    /** The reply streams its text and the speaker reads it. */
    async function readWhileWritten() {
      const h = setup()
      await h.toGenerating()
      h.reply.live = REPLY
      h.update({})
      fakeSpeaker.queue = ['reply-1']
      act(() => fakeSpeaker.notify())
      return h
    }

    /** The page shows the stream ended; the reply is saved. */
    function streamShownEnded(h: ReturnType<typeof setup>, change: Partial<Props>) {
      h.reply.live = null
      h.reply.saved = REPLY
      h.update(change)
    }

    /** The candidate is heard out, and whisper reads words in it. */
    async function wordsOver(h: ReturnType<typeof setup>) {
      act(() => h.session().events.turnEnd(CLIP, 800))
      expect(h.phase()).toBe('confirming')
      await h.transcribed('Hang on.')
      await act(async () => {})
    }

    /** The same utterance reaches its judged end and is sent whole. */
    async function utteranceSentWhole(h: ReturnType<typeof setup>) {
      act(() => h.session().events.turnEnd(WHOLE, 1800))
      await h.transcribed('Hang on, tell me about the river.')
      await act(async () => {})
      expect(h.sendText.mock.calls).toEqual([['hello'], ['Hang on, tell me about the river.']])
    }

    it('(a) over a reply still streaming: heard once, before the reply is stopped, then the whole utterance once', async () => {
      const h = await readWhileWritten()
      act(() => h.session().events.speechStart(5000))
      await wordsOver(h)

      expect(reportHeardChars.mock.calls).toEqual([['chat-1', 'reply-1', heardChars]])
      expect(h.stopGeneration).toHaveBeenCalledTimes(1)
      expect(reportHeardChars.mock.invocationCallOrder[0]).toBeLessThan(h.stopGeneration.mock.invocationCallOrder[0])
      await utteranceSentWhole(h)
    })

    it('(a) over a reply whose stream the page shows ended while the daemon still writes it: heard once, before the stop', async () => {
      const h = await readWhileWritten()
      act(() => h.session().events.speechStart(5000))
      streamShownEnded(h, {}) // the status poll still says the reply is generating
      await wordsOver(h)

      expect(reportHeardChars.mock.calls).toEqual([['chat-1', 'reply-1', heardChars]])
      expect(h.stopGeneration).toHaveBeenCalledTimes(1)
      expect(reportHeardChars.mock.invocationCallOrder[0]).toBeLessThan(h.stopGeneration.mock.invocationCallOrder[0])
      await utteranceSentWhole(h)
    })

    it('(b) over a reply fully written and being read: heard once, nothing to stop, then the whole utterance once', async () => {
      const h = await readWhileWritten()
      act(() => h.session().events.speechStart(5000))
      streamShownEnded(h, { replyStreaming: false })
      await wordsOver(h)

      expect(reportHeardChars.mock.calls).toEqual([['chat-1', 'reply-1', heardChars]])
      expect(h.stopGeneration).not.toHaveBeenCalled()
      await utteranceSentWhole(h)
    })

    it('a tap while the cut-in is heard out (its own turn) reports a reply being read heard once', async () => {
      const h = await readWhileWritten()
      act(() => h.session().events.speechStart(5000))
      streamShownEnded(h, { replyStreaming: false })

      act(() => h.result.current.interrupt())

      expect(h.session().ownTurn).toHaveBeenCalledTimes(1)
      expect(reportHeardChars.mock.calls).toEqual([['chat-1', 'reply-1', heardChars]])
      expect(h.stopGeneration).not.toHaveBeenCalled()
    })

    it('a tap while the cut-in is heard out reports a reply still streaming heard once, before it is stopped', async () => {
      const h = await readWhileWritten()
      act(() => h.session().events.speechStart(5000))

      act(() => h.result.current.interrupt())

      expect(reportHeardChars.mock.calls).toEqual([['chat-1', 'reply-1', heardChars]])
      expect(reportHeardChars.mock.invocationCallOrder[0]).toBeLessThan(h.stopGeneration.mock.invocationCallOrder[0])
    })

    it('the claimed reading of a reply never seen streaming outlives the stop\'s own announcement', async () => {
      const h = setup()
      await h.toSpeaking() // the reply's stream never reached this page: only its saved text is known
      h.reply.saved = REPLY
      act(() => h.result.current.emit({ type: 'stop-pressed' }))
      expect(reportHeardChars.mock.calls).toEqual([['chat-1', 'reply-1', heardChars]])
    })

    it('C-2: a Speak button reading the last reply before the next reply streams is never reported', async () => {
      const h = await readWhileWritten()
      streamShownEnded(h, { replyStreaming: false })
      fakeSpeaker.queue = [null]
      act(() => fakeSpeaker.notify()) // read to its end: listening
      h.speakTurn()
      await h.transcribed('and then?')
      h.update({ replyStreaming: true })
      fakeSpeaker.queue = ['reply-1'] // the user presses Speak on the last reply before the next one streams
      act(() => h.result.current.emit({ type: 'stop-pressed' }))
      expect(reportHeardChars.mock.calls.filter((c) => c[1] === 'reply-1')).toEqual([])
    })
  })

  it('E-49: Stop while confirming cuts the reply, never sends the candidate, and listens', async () => {
    const h = await overTheReply()
    speakOver(h)
    act(() => h.result.current.emit({ type: 'stop-pressed' }))
    await h.transcribed('late words')
    await act(async () => {})
    expect(h.phase()).toBe('listening')
    expect(fakeSpeaker.interrupt).toHaveBeenCalledTimes(1)
    expect(h.sendText).toHaveBeenCalledTimes(1)
  })

  it('E-48: a reply that finishes streaming while held is still claimed, and resumes as read only', async () => {
    const h = await overTheReply()
    speakOver(h)
    h.update({ replyStreaming: false })
    await h.transcribed('okay')
    expect(h.phase()).toBe('speaking')
    fakeSpeaker.queue = [null]
    act(() => fakeSpeaker.notify())
    expect(h.phase()).toBe('listening')
  })

  it('a reply that fails while held (the model went away) pauses the loop and lets the reading go on', async () => {
    const h = await overTheReply()
    act(() => h.session().events.speechStart(5000))
    h.update({ canListen: false })
    expect(h.phase()).toBe('idle')
    expect(fakeSpeaker.unduck).toHaveBeenCalledTimes(1)
  })

  it('reads whether the engine can pause speech from the echo policy when the mode starts', () => {
    const h = setup()
    act(() => h.result.current.enable())
    expect(setTtsPauseReliable).toHaveBeenCalledWith(PAUSE_RELIABLE[currentEngineFamily()])
  })

  it('E-45: on speakers where speaking cannot interrupt, the overlay says to use headphones', () => {
    ;(globalThis as { TurboLLMNative?: unknown }).TurboLLMNative = { postMessage: () => {} }
    useVoiceStore.setState({ echoProfile: 'speakers' })
    const h = setup()
    act(() => h.result.current.enable())
    expect(voiceView.get().notice).toBe('Use headphones to interrupt by speaking')
  })

  it('with headphones chosen there is no such notice', () => {
    ;(globalThis as { TurboLLMNative?: unknown }).TurboLLMNative = { postMessage: () => {} }
    const h = setup()
    act(() => h.result.current.enable())
    expect(voiceView.get().notice).toBeNull()
  })

  it('E-53: the setting and profile are read when the message is sent, so a change applies to the next reply', async () => {
    const h = await overTheReply()
    act(() => useVoiceStore.setState({ bargeIn: false }))
    expect(h.session().gates.at(-1)).toBe('barge-in')
  })
})
