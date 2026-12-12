// The conversation's microphone side, without React: the open-mic session (or the dictation recorder standing in for
// it), the utterance, its transcription and where it is sent. The machine is not run here: the host's dispatch only
// records events, and the test sets the phase the machine would be in.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClipRoute } from './clip-route'
import {
  ConversationMicrophone,
  type ConversationMicrophoneOptions,
  type ConversationSession,
  type RecorderPhase,
} from './conversation-microphone'
import type { ConversationEvent, ConversationPhase } from './conversation-mode'
import type { HandsFreeEvents } from './hands-free-session'
import { MicError, type VoiceClip } from './recorder'

vi.mock('./voice-api', () => ({ warmVoice: vi.fn() }))

class FakeSession implements ConversationSession {
  gates: string[] = []
  start = vi.fn(async () => { if (this.workerMissing) this.events.degraded('worker') })
  stop = vi.fn()
  setGate = vi.fn((gate: string) => { this.gates.push(gate) })
  commit = vi.fn()
  discard = vi.fn()
  resumeCapture = vi.fn()
  forceTurnEnd = vi.fn()
  level = vi.fn((): AnalyserNode | null => LEVEL)
  constructor(readonly events: HandsFreeEvents, private readonly workerMissing: boolean) {}
}

const LEVEL = { fftSize: 2048 } as AnalyserNode

const CLIP: VoiceClip = { blob: new Blob(['RIFF']), durationMs: 1200 }

function harness(opts: { route?: ClipRoute; workerMissing?: boolean; canListen?: boolean } = {}) {
  const events: ConversationEvent[] = []
  const sessions: FakeSession[] = []
  const sessionOptions: Array<{ patienceMs: number }> = []
  const recorder = { phase: 'idle' as RecorderPhase, start: vi.fn(), cancel: vi.fn() }
  let resolveText: (text: string) => void = () => {}
  let rejectText: (e: Error) => void = () => {}
  const signals: AbortSignal[] = []
  const options: ConversationMicrophoneOptions = {
    canListen: opts.canListen ?? true,
    recorder,
    patienceMs: 3500,
    transcribe: vi.fn((_clip: VoiceClip, signal: AbortSignal) => {
      signals.push(signal)
      return new Promise<string>((resolve, reject) => { resolveText = resolve; rejectText = reject })
    }),
    clipRoute: () => opts.route ?? 'text',
    sendText: vi.fn(),
    sendClip: vi.fn(),
    notify: vi.fn(),
    createSession: (sessionEvents, sessionOpts) => {
      sessionOptions.push(sessionOpts)
      const session = new FakeSession(sessionEvents, opts.workerMissing === true)
      sessions.push(session)
      return session
    },
  }
  const state = { on: true, phase: 'listening' as ConversationPhase, cascade: true, resumeTo: null, bargeIn: false }
  const degraded = vi.fn()
  const microphone = new ConversationMicrophone({
    degraded,
    dispatch: (event) => events.push(event),
    state: () => state,
    options: () => options,
    reading: () => null,
    claim: { current: null },
  })
  const types = () => events.map((e) => e.type)
  const session = () => sessions[sessions.length - 1]
  const recorderMoves = (...phases: RecorderPhase[]) => {
    for (const phase of phases) {
      recorder.phase = phase
      microphone.recorderPhaseChanged(phase)
    }
  }
  return {
    microphone, degraded, events, types, sessions, session, sessionOptions, recorder, options, state, signals, recorderMoves,
    answer: async (text: string) => { resolveText(text); await Promise.resolve(); await Promise.resolve() },
    fail: async (e: Error) => { rejectText(e); await Promise.resolve(); await Promise.resolve() },
  }
}

beforeEach(() => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
})

describe('ConversationMicrophone: the open microphone', () => {
  it('opens one session, with the patience it is given', () => {
    const h = harness()

    h.microphone.run({ type: 'open-mic' })
    h.microphone.run({ type: 'open-mic' })

    expect(h.sessions).toHaveLength(1)
    expect(h.session().start).toHaveBeenCalledTimes(1)
    expect(h.sessionOptions).toEqual([{ patienceMs: 3500 }])
  })

  it('fails the turn instead of opening the mic with no model ready', () => {
    const h = harness({ canListen: false })

    h.microphone.run({ type: 'open-mic' })

    expect(h.sessions).toHaveLength(0)
    expect(h.events).toEqual([{ type: 'failure', reason: 'unavailable' }])
  })

  it('forwards the gate, commit and discard to the session, and closes it', () => {
    const h = harness()
    h.microphone.run({ type: 'open-mic' })
    h.state.phase = 'generating'

    h.microphone.run({ type: 'set-gate', gate: 'closed' })
    h.microphone.run({ type: 'commit-utterance' })
    h.microphone.run({ type: 'discard-utterance' })
    h.microphone.run({ type: 'close-mic' })

    expect(h.session().gates).toEqual(['closed'])
    expect(h.session().commit).toHaveBeenCalledTimes(1)
    expect(h.session().discard).toHaveBeenCalledTimes(1)
    expect(h.session().stop).toHaveBeenCalledTimes(1)
  })

  it('turns the worker\'s events into the machine\'s, and keeps the utterance for transcription', () => {
    const h = harness()
    h.microphone.run({ type: 'open-mic' })

    h.session().events.speechStart(640)
    h.session().events.turnEnd(CLIP, 900)
    h.session().events.clipEmpty()

    expect(h.types()).toEqual(['speech-start', 'turn-end', 'clip-empty'])
  })

  it('ignores the events of a session it has closed', () => {
    const h = harness()
    h.microphone.run({ type: 'open-mic' })
    const old = h.session()
    h.microphone.run({ type: 'close-mic' })

    old.events.speechStart(1)
    old.events.turnEnd(CLIP, 1)

    expect(h.events).toEqual([])
  })

  it('a microphone failure is told to the user and fails the turn', () => {
    const h = harness()
    h.microphone.run({ type: 'open-mic' })

    h.session().events.failure(new MicError('denied', 'Microphone access was denied.'))

    expect(h.options.notify).toHaveBeenCalledWith('Microphone access was denied.')
    expect(h.events).toEqual([{ type: 'failure', reason: 'mic' }])
  })
})

describe('ConversationMicrophone: the utterance', () => {
  function toTranscribing(h: ReturnType<typeof harness>) {
    h.microphone.run({ type: 'open-mic' })
    h.session().events.turnEnd(CLIP, 900)
    h.state.phase = 'transcribing'
    h.events.length = 0
    h.microphone.run({ type: 'transcribe' })
  }

  it('transcribes a text-route utterance and reports the text', async () => {
    const h = harness()
    toTranscribing(h)

    await h.answer('hello there')

    expect(h.options.transcribe).toHaveBeenCalledWith(CLIP, expect.any(AbortSignal))
    expect(h.events).toEqual([{ type: 'transcribed', text: 'hello there' }])
  })

  it('reports an empty transcript as an empty clip', async () => {
    const h = harness()
    toTranscribing(h)

    await h.answer('  ')

    expect(h.types()).toEqual(['clip-empty'])
  })

  it('sends an audio-route utterance as it is, without transcribing it', () => {
    const h = harness({ route: 'audio' })

    toTranscribing(h)

    expect(h.options.sendClip).toHaveBeenCalledWith(CLIP)
    expect(h.options.transcribe).not.toHaveBeenCalled()
  })

  it('with nothing to take it, says what to set up and fails the turn', () => {
    const h = harness({ route: 'setup' })

    toTranscribing(h)

    expect(h.options.notify).toHaveBeenCalled()
    expect(h.events).toEqual([{ type: 'failure', reason: 'stt' }])
  })

  it('a discard aborts the transcription, whose late answer then says nothing', async () => {
    const h = harness()
    toTranscribing(h)

    h.microphone.run({ type: 'discard-utterance' })
    await h.answer('too late')

    expect(h.signals[0].aborted).toBe(true)
    expect(h.events).toEqual([])
  })

  it('speech that resumes during transcription keeps the utterance growing', () => {
    const h = harness()
    toTranscribing(h)

    h.session().events.speechStart(3000)

    expect(h.signals[0].aborted).toBe(true)
    expect(h.session().resumeCapture).toHaveBeenCalledTimes(1)
    expect(h.types()).toEqual(['speech-start'])
  })

  it('sends the transcribed text as the next turn', () => {
    const h = harness()

    h.microphone.run({ type: 'send-turn', text: 'hello' })

    expect(h.options.sendText).toHaveBeenCalledWith('hello')
  })
})

describe('ConversationMicrophone: the recorder when no worker can run', () => {
  it('swaps to the recorder once, and records while the loop listens', () => {
    const h = harness({ workerMissing: true })

    h.microphone.run({ type: 'open-mic' })
    h.microphone.run({ type: 'open-mic' })

    expect(h.sessions).toHaveLength(1)
    expect(h.recorder.start).toHaveBeenCalledTimes(1)
  })

  it('turns the recorder\'s phases into the machine\'s events', () => {
    const h = harness({ workerMissing: true })
    h.microphone.run({ type: 'open-mic' })

    h.recorderMoves('starting', 'recording', 'transcribing', 'idle')

    expect(h.types()).toEqual(['speech-start', 'clip-ended', 'clip-empty'])
  })

  it('a recorder that never got the microphone fails the turn', () => {
    const h = harness({ workerMissing: true })
    h.microphone.run({ type: 'open-mic' })

    h.recorderMoves('starting', 'idle')

    expect(h.events).toEqual([{ type: 'failure', reason: 'mic' }])
  })

  it('drops a clip that lands on the "audio or text?" choice', () => {
    const h = harness({ workerMissing: true })
    h.microphone.run({ type: 'open-mic' })

    h.recorderMoves('starting', 'recording', 'choosing')

    expect(h.recorder.cancel).toHaveBeenCalled()
    expect(h.types()).toEqual(['speech-start', 'clip-empty'])
  })

  it('does not transcribe itself: the recorder does', () => {
    const h = harness({ workerMissing: true })
    h.microphone.run({ type: 'open-mic' })

    h.microphone.run({ type: 'transcribe' })

    expect(h.options.transcribe).not.toHaveBeenCalled()
  })

  it('ignores the recorder\'s phases while the worker runs', () => {
    const h = harness()
    h.microphone.run({ type: 'open-mic' })

    h.recorderMoves('starting', 'recording')

    expect(h.events).toEqual([])
  })
})

describe('ConversationMicrophone: what the overlay shows', () => {
  it('passes on that speech detection fell back (vad, turn model), not the worker swap it handles itself', () => {
    const h = harness()
    h.microphone.run({ type: 'open-mic' })
    h.session().events.degraded('turn-model')
    h.session().events.degraded('vad')
    expect(h.degraded.mock.calls).toEqual([['turn-model'], ['vad']])
  })

  it('ignores a fallback reported by a session already stopped', () => {
    const h = harness()
    h.microphone.run({ type: 'open-mic' })
    const old = h.session()
    h.microphone.run({ type: 'close-mic' })
    old.events.degraded('vad')
    expect(h.degraded).not.toHaveBeenCalled()
  })

  it('gives the level of the open session, and none before it opens or after it closes', () => {
    const h = harness()
    expect(h.microphone.level()).toBeNull()
    h.microphone.run({ type: 'open-mic' })
    expect(h.microphone.level()).toBe(LEVEL)
    h.microphone.run({ type: 'close-mic' })
    expect(h.microphone.level()).toBeNull()
  })

  it('has no level on the dictation recorder (it measures its own)', async () => {
    const h = harness({ workerMissing: true })
    h.microphone.run({ type: 'open-mic' })
    await Promise.resolve()
    expect(h.microphone.level()).toBeNull()
  })
})
