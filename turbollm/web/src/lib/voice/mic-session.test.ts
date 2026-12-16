// jsdom has no Web Audio and no microphone: MicSession is opened with an injected getUserMedia and a hand-rolled
// AudioContext, and checked for what it asks the browser for, what it builds, and what it lets go of.
import { describe, expect, it, vi } from 'vitest'
import { MicSession } from './mic-session'

const namedError = (name: string): Error => Object.assign(new Error(name), { name })

class FakeNode {
  connect = vi.fn()
  disconnect = vi.fn()
  gain = { value: 1 }
  fftSize = 2048
  smoothingTimeConstant = 0.8
  onaudioprocess: ((e: { inputBuffer: { getChannelData: (c: number) => Float32Array } }) => void) | null = null
}

class FakeAudioContext {
  static last: FakeAudioContext
  static initialState = 'running'
  sampleRate = 44_100
  state = FakeAudioContext.initialState
  audioWorklet = undefined
  destination = {}
  source = new FakeNode()
  analyserNode = new FakeNode()
  processor = new FakeNode()
  constructorArgs: unknown[]
  close = vi.fn(async () => {})
  resume = vi.fn(async () => { this.state = 'running' })
  createMediaStreamSource = vi.fn(() => this.source)
  createAnalyser = vi.fn(() => this.analyserNode)
  createGain = vi.fn(() => new FakeNode())
  createScriptProcessor = vi.fn(() => this.processor)
  constructor(...args: unknown[]) {
    this.constructorArgs = args
    FakeAudioContext.last = this
  }
}

function fakeMicrophone() {
  const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }]
  const stream = { getTracks: () => tracks } as unknown as MediaStream
  const getUserMedia = vi.fn(async (_constraints: MediaStreamConstraints) => stream)
  return { tracks, getUserMedia }
}

const framesPort = () => ({ postMessage: vi.fn() }) as unknown as MessagePort

function open(getUserMedia = fakeMicrophone().getUserMedia, AudioContextCtor: unknown = FakeAudioContext) {
  return MicSession.open(
    { onFrames: framesPort() },
    { getUserMedia, AudioContext: AudioContextCtor as typeof AudioContext },
  )
}

describe('MicSession.open', () => {
  it('asks for one cleaned-up channel, exactly as dictation does', async () => {
    const mic = fakeMicrophone()

    await open(mic.getUserMedia)

    expect(mic.getUserMedia).toHaveBeenCalledWith({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
  })

  it('runs the audio context at the device rate, never a forced 16 kHz', async () => {
    const session = await open()

    expect(FakeAudioContext.last.constructorArgs).toEqual([])
    expect(session.sampleRate).toBe(44_100)
  })

  it('resumes a context that starts suspended', async () => {
    FakeAudioContext.initialState = 'suspended'
    try {
      await open()
    } finally {
      FakeAudioContext.initialState = 'running'
    }

    expect(FakeAudioContext.last.resume).toHaveBeenCalled()
  })

  it('rejects a denied microphone with the MicError dictation throws', async () => {
    const denied = vi.fn(async () => { throw namedError('NotAllowedError') })

    await expect(open(denied)).rejects.toMatchObject({ name: 'MicError', reason: 'denied' })
  })

  it('rejects with "failed" when the browser has no microphone API or no Web Audio', async () => {
    const noWebAudio = { getUserMedia: fakeMicrophone().getUserMedia, AudioContext: undefined }
    const noMicrophoneApi = { getUserMedia: undefined, AudioContext: FakeAudioContext as unknown as typeof AudioContext }

    await expect(MicSession.open({ onFrames: framesPort() }, noWebAudio)).rejects.toMatchObject({ reason: 'failed' })
    await expect(MicSession.open({ onFrames: framesPort() }, noMicrophoneApi)).rejects.toMatchObject({ reason: 'failed' })
  })

  it('lets go of the microphone when the audio graph cannot be built', async () => {
    const mic = fakeMicrophone()
    class BrokenContext extends FakeAudioContext {
      createMediaStreamSource = vi.fn((): FakeNode => { throw namedError('InvalidStateError') })
    }

    await expect(open(mic.getUserMedia, BrokenContext)).rejects.toMatchObject({ name: 'MicError' })
    for (const track of mic.tracks) expect(track.stop).toHaveBeenCalled()
    expect(FakeAudioContext.last.close).toHaveBeenCalled()
  })

  it('feeds the source to a capture node and to an analyser that goes nowhere', async () => {
    await open()
    const ctx = FakeAudioContext.last

    expect(ctx.source.connect).toHaveBeenCalledWith(ctx.processor)
    expect(ctx.source.connect).toHaveBeenCalledWith(ctx.analyserNode)
    expect(ctx.analyserNode.connect).not.toHaveBeenCalled()
  })
})

describe('MicSession', () => {
  it('exposes an analyser with fftSize 512 and smoothing 0.6', async () => {
    const session = await open()

    const analyser = session.analyser()

    expect(analyser).toBe(FakeAudioContext.last.analyserNode)
    expect(analyser.fftSize).toBe(512)
    expect(analyser.smoothingTimeConstant).toBe(0.6)
  })

  it('close() stops every track and closes the context, once', async () => {
    const mic = fakeMicrophone()
    const session = await open(mic.getUserMedia)

    session.close()
    session.close()

    for (const track of mic.tracks) expect(track.stop).toHaveBeenCalledTimes(1)
    expect(FakeAudioContext.last.close).toHaveBeenCalledTimes(1)
  })
})
