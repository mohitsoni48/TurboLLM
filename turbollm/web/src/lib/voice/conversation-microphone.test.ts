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
import type { ConversationEvent, ConversationPhase, ConversationState } from './conversation-mode'
import { bargeInRule, currentEngineFamily, type EchoProfile } from './echo-policy'
import type { HandsFreeEvents, HandsFreeHealth } from './hands-free-session'
import type { BargeInProfile } from './vad/protocol'
import { MicError, type VoiceClip } from './recorder'
import { warmVoice } from './voice-api'

vi.mock('./voice-api', () => ({ warmVoice: vi.fn() }))

class FakeSession implements ConversationSession {
  gates: string[] = []
  start = vi.fn(async () => { if (this.workerMissing) this.events.degraded('worker') })
  stop = vi.fn()
  setGate = vi.fn((gate: string, _profile?: EchoProfile) => { this.gates.push(gate) })
  reading = vi.fn()
  health = vi.fn((): HandsFreeHealth => ({ vad: 'silero', turn: 'smart-turn', bargeIn: true }))
  commit = vi.fn()
  discard = vi.fn()
  resumeCapture = vi.fn()
  ownTurn = vi.fn()
  continueTurn = vi.fn()
  forceTurnEnd = vi.fn()
  level = vi.fn((): AnalyserNode | null => LEVEL)
  constructor(readonly events: HandsFreeEvents, private readonly workerMissing: boolean) {}
}

const LEVEL = { fftSize: 2048 } as AnalyserNode

const CLIP: VoiceClip = { blob: new Blob(['RIFF']), durationMs: 1200 }

function harness(opts: { route?: ClipRoute; workerMissing?: boolean; canListen?: boolean; canHold?: boolean } = {}) {
  const events: ConversationEvent[] = []
  const sessions: FakeSession[] = []
  const sessionOptions: Array<{ patienceMs: number; bargeInProfile?: (profile: EchoProfile) => BargeInProfile }> = []
  const recorder = { phase: 'idle' as RecorderPhase, start: vi.fn(), cancel: vi.fn() }
  let resolveText: (text: string) => void = () => {}
  let rejectText: (e: Error) => void = () => {}
  const signals: AbortSignal[] = []
  const options: ConversationMicrophoneOptions = {
    canListen: opts.canListen ?? true,
    recorder,
    patienceMs: 3500,
    echoProfile: 'headphones',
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
  const state: { -readonly [K in keyof ConversationState]: ConversationState[K] } =
    { on: true, phase: 'listening', cascade: true, resumeTo: null, bargeIn: false }
  /** What the speaker reads now, and what the reading said before the last duck. */
  const host = { reading: null as string | null, said: [] as string[] }
  const degraded = vi.fn()
  const microphone = new ConversationMicrophone({
    degraded,
    dispatch: (event) => events.push(event),
    state: () => state,
    options: () => options,
    reading: () => host.reading,
    voicing: () => host.reading !== null,
    claim: { current: null },
    canHoldReading: () => opts.canHold ?? true,
    saidBeforeTheDuck: () => host.said,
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
    microphone, degraded, events, types, host, sessions, session, sessionOptions, recorder, options, state, signals, recorderMoves,
    answer: async (text: string) => { resolveText(text); await Promise.resolve(); await Promise.resolve() },
    fail: async (e: Error) => { rejectText(e); await Promise.resolve(); await Promise.resolve() },
  }
}

beforeEach(() => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
})

describe('ConversationMicrophone: the open microphone', () => {
  it('warms whisper for a voice conversation when what is said goes through speech-to-text', () => {
    vi.mocked(warmVoice).mockClear()
    const h = harness({ route: 'text' })

    h.microphone.run({ type: 'open-mic' })

    expect(warmVoice).toHaveBeenCalledWith({ purpose: 'conversation' })
  })

  it('does not warm whisper when what is said goes to the model as audio', () => {
    vi.mocked(warmVoice).mockClear()
    const h = harness({ route: 'audio' })

    h.microphone.run({ type: 'open-mic' })

    expect(warmVoice).not.toHaveBeenCalled()
  })

  it('opens one session, with the patience it is given', () => {
    const h = harness()

    h.microphone.run({ type: 'open-mic' })
    h.microphone.run({ type: 'open-mic' })

    expect(h.sessions).toHaveLength(1)
    expect(h.session().start).toHaveBeenCalledTimes(1)
    expect(h.sessionOptions).toEqual([expect.objectContaining({ patienceMs: 3500 })])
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

describe('ConversationMicrophone: speech over a reply (barge-in)', () => {
  /** A reply the machine allowed to be interrupted, at `phase`. */
  function overAReply(h: ReturnType<typeof harness>, phase: ConversationPhase, resumeTo: ConversationState['resumeTo'] = null) {
    h.microphone.run({ type: 'open-mic' })
    Object.assign(h.state, { phase, bargeIn: true, resumeTo })
  }

  it('makes the session with the echo policy\'s rule for this browser', () => {
    const h = harness()
    h.microphone.run({ type: 'open-mic' })
    const rule = h.sessionOptions[0].bargeInProfile
    expect(rule?.('speakers')).toEqual(bargeInRule(currentEngineFamily(), 'speakers'))
    expect(rule?.('headphones')).toEqual(bargeInRule(currentEngineFamily(), 'headphones'))
  })

  it.each(['generating', 'speaking'] as const)('listens past the reply (%s) with the profile the user chose', (phase) => {
    const h = harness()
    overAReply(h, phase)
    h.host.reading = 'reply-1'
    h.microphone.reconsider()
    expect(h.session().setGate).toHaveBeenLastCalledWith('barge-in', 'headphones')
  })

  it('keeps the gate closed over a reply the voice cannot hold (the stream player)', () => {
    const h = harness({ canHold: false })
    overAReply(h, 'generating')
    h.microphone.reconsider()
    expect(h.session().gates.at(-1)).toBe('closed')
  })

  it('keeps the gate closed over a reply that may not be interrupted', () => {
    const h = harness()
    h.microphone.run({ type: 'open-mic' })
    h.state.phase = 'speaking'
    h.microphone.reconsider()
    expect(h.session().gates.at(-1)).toBe('closed')
  })

  it.each(['ducked', 'confirming'] as const)('opens the gate while the reply is held (%s), to hear the user out', (phase) => {
    const h = harness()
    overAReply(h, phase, 'generating')
    h.host.reading = 'reply-1'
    h.microphone.reconsider()
    expect(h.session().gates.at(-1)).toBe('open')
  })

  it('hears the user over the loop\'s own reply read while it is written (before it is claimed)', () => {
    const h = harness()
    overAReply(h, 'generating')
    h.host.reading = 'reply-1'
    h.microphone.reconsider()
    h.session().events.speechStart(640)
    Object.assign(h.state, { phase: 'ducked', resumeTo: 'generating' })
    h.microphone.reconsider()
    h.session().events.turnEnd(CLIP, 700)
    expect(h.types()).toEqual(['speech-start', 'turn-end'])
  })

  it('tells the worker a reply is being read only while it is heard, not while it is held', () => {
    const h = harness()
    overAReply(h, 'generating')
    h.host.reading = 'reply-1'
    h.microphone.reconsider()
    h.microphone.reconsider()
    Object.assign(h.state, { phase: 'ducked', resumeTo: 'generating' })
    h.microphone.reconsider()
    Object.assign(h.state, { phase: 'speaking', resumeTo: null })
    h.microphone.reconsider()
    h.host.reading = null
    h.microphone.reconsider()
    expect(h.session().reading.mock.calls).toEqual([[true], [false], [true], [false]])
  })

  it('gives the session\'s speech detection, and none on the dictation recorder', () => {
    const h = harness()
    h.microphone.run({ type: 'open-mic' })
    expect(h.microphone.speechDetection()).toEqual({ vad: 'silero', turn: 'smart-turn', bargeIn: true })
    const r = harness({ workerMissing: true })
    r.microphone.run({ type: 'open-mic' })
    expect(r.microphone.speechDetection()).toBeNull()
  })
})

describe('ConversationMicrophone: the candidate heard over a held reply', () => {
  function toConfirming(h: ReturnType<typeof harness>, speechMs = 900) {
    h.microphone.run({ type: 'open-mic' })
    Object.assign(h.state, { phase: 'ducked', bargeIn: true, resumeTo: 'generating' })
    h.session().events.turnEnd(CLIP, speechMs)
    h.state.phase = 'confirming'
    h.events.length = 0
    h.microphone.run({ type: 'transcribe-candidate' })
  }

  it('words become a words verdict with exactly the transcribed text', async () => {
    const h = harness()
    toConfirming(h)
    await h.answer('wait, what about Tuesday?')
    expect(h.options.transcribe).toHaveBeenCalledWith(CLIP, expect.any(AbortSignal))
    expect(h.events).toEqual([{ type: 'cut-in', verdict: 'words', text: 'wait, what about Tuesday?' }])
  })

  it('judges against what the reading said before the duck', async () => {
    const h = harness()
    h.host.said = ['rain', 'in', 'the', 'morning']
    toConfirming(h)
    await h.answer('in the morning')
    expect(h.events).toEqual([{ type: 'cut-in', verdict: 'echo', text: 'in the morning' }])
  })

  it('judges with how long the user spoke: a short "thank you" is whisper hearing noise', async () => {
    const h = harness()
    toConfirming(h, 400)
    await h.answer('Thank you.')
    expect(h.events).toEqual([{ type: 'cut-in', verdict: 'non-speech', text: 'Thank you.' }])
  })

  it('a backchannel is a backchannel verdict', async () => {
    const h = harness()
    toConfirming(h)
    await h.answer('Mm-hmm.')
    expect(h.events).toEqual([{ type: 'cut-in', verdict: 'backchannel', text: 'Mm-hmm.' }])
  })

  it('an empty transcript is an empty clip', async () => {
    const h = harness()
    toConfirming(h)
    await h.answer('')
    expect(h.types()).toEqual(['clip-empty'])
  })

  it('a speech-to-text failure is told and fails the turn', async () => {
    const h = harness()
    toConfirming(h)
    await h.fail(new Error('down'))
    expect(h.options.notify).toHaveBeenCalled()
    expect(h.events).toEqual([{ type: 'failure', reason: 'stt' }])
  })

  it('a tap while confirming keeps the candidate growing as the user\'s turn and drops its verdict', async () => {
    const h = harness()
    toConfirming(h)
    h.microphone.beforeInterrupt()
    await h.answer('late words')
    expect(h.signals[0].aborted).toBe(true)
    expect(h.session().resumeCapture).toHaveBeenCalledTimes(1)
    expect(h.events).toEqual([])
  })

  it.each(['ducked', 'confirming'] as const)('a tap while %s makes the candidate the user\'s own turn, its end judged as usual', (phase) => {
    const h = harness()
    toConfirming(h)
    h.state.phase = phase
    h.microphone.beforeInterrupt()
    expect(h.session().ownTurn).toHaveBeenCalledTimes(1)
    expect(h.session().forceTurnEnd).not.toHaveBeenCalled()
  })

  it.each(['listening', 'capturing', 'transcribing', 'generating', 'speaking'] as const)(
    'a tap while %s leaves the end of the turn as it is', (phase) => {
      const h = harness()
      h.microphone.run({ type: 'open-mic' })
      Object.assign(h.state, { phase, bargeIn: true })
      h.microphone.beforeInterrupt()
      expect(h.session().ownTurn).not.toHaveBeenCalled()
    })

  it('speech again while confirming (no tap) keeps the candidate on the held reply\'s short silence', () => {
    const h = harness()
    toConfirming(h)
    h.session().events.speechStart(3000)
    expect(h.session().resumeCapture).toHaveBeenCalledTimes(1)
    expect(h.session().ownTurn).not.toHaveBeenCalled()
  })

  it("words in the candidate go on as the user's turn in the worker, and nothing is sent yet (review CR-2)", async () => {
    const h = harness()
    toConfirming(h)
    await h.answer('wait, um')
    h.state.phase = 'capturing'

    h.microphone.run({ type: 'continue-turn' })

    expect(h.session().continueTurn).toHaveBeenCalledTimes(1)
    expect(h.options.sendText).not.toHaveBeenCalled()
  })

  it('a discard (Stop, a resumed reading) drops the candidate and its late verdict', async () => {
    const h = harness()
    toConfirming(h)
    h.microphone.run({ type: 'discard-utterance' })
    await h.answer('late words')
    expect(h.events).toEqual([])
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

  it('does not warm the conversation model: the recorder warms, and transcribes with, the dictation model', () => {
    const h = harness({ workerMissing: true })
    h.microphone.run({ type: 'open-mic' })
    vi.mocked(warmVoice).mockClear()

    h.microphone.run({ type: 'open-mic' })

    expect(warmVoice).not.toHaveBeenCalled()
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
