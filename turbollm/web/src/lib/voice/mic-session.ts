// One microphone and one audio context for a whole voice conversation. Its raw blocks go straight from the audio
// thread to the speech worker's port (capture-worklet.ts); the page keeps only an analyser for the level display.
// The context runs at the device's rate: Firefox refuses to connect a microphone to a context of another rate, so
// the worker resamples to 16 kHz.
import { connectCapture } from './capture-worklet'
import { MicError, micErrorFor } from './recorder'

export interface MicSessionOptions {
  /** The port whose other end the speech worker holds. */
  onFrames: MessagePort
}

/** The browser pieces a session is built from; tests pass fakes. */
export interface MicSessionDeps {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>
  AudioContext?: typeof AudioContext
}

/** The same request dictation makes (recorder.ts): one channel, cleaned up by the browser. */
const MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
}

const ANALYSER_FFT_SIZE = 512
const ANALYSER_SMOOTHING = 0.6

export class MicSession {
  private closed = false

  private constructor(
    private readonly stream: MediaStream,
    private readonly ctx: AudioContext,
    private readonly source: MediaStreamAudioSourceNode,
    private readonly levelAnalyser: AnalyserNode,
    private readonly capture: AudioNode,
  ) {}

  /** Asks for the microphone and starts sending its blocks to [opts.onFrames]. Rejects with a {@link MicError}. Call
   *  it from a click or a key press: a browser will not prompt for the microphone, or start audio, without one. */
  static async open(opts: MicSessionOptions, deps: MicSessionDeps = browserDeps()): Promise<MicSession> {
    const { getUserMedia, AudioContext: Ctx } = deps
    if (!getUserMedia || !Ctx) throw new MicError('failed', 'This browser cannot record audio.')
    const stream = await getUserMedia(MIC_CONSTRAINTS).catch((e: unknown) => {
      throw micErrorFor(e)
    })
    let ctx: AudioContext | null = null
    try {
      ctx = new Ctx()
      if (ctx.state === 'suspended') await ctx.resume()
      return await MicSession.build(stream, ctx, opts.onFrames)
    } catch (e) {
      stopTracks(stream)
      void ctx?.close().catch(() => {})
      throw micErrorFor(e)
    }
  }

  private static async build(stream: MediaStream, ctx: AudioContext, frames: MessagePort): Promise<MicSession> {
    const source = ctx.createMediaStreamSource(stream)
    const capture = await connectCapture(ctx, source, frames)
    const analyser = ctx.createAnalyser()
    analyser.fftSize = ANALYSER_FFT_SIZE
    analyser.smoothingTimeConstant = ANALYSER_SMOOTHING
    source.connect(analyser)
    return new MicSession(stream, ctx, source, analyser, capture)
  }

  get sampleRate(): number {
    return this.ctx.sampleRate
  }

  /** The microphone's level, for the overlay. Connected to nothing downstream. */
  analyser(): AnalyserNode {
    return this.levelAnalyser
  }

  /** Lets go of the microphone (which turns the browser's recording indicator off) and the audio context. */
  close(): void {
    if (this.closed) return
    this.closed = true
    try { this.source.disconnect() } catch { /* already disconnected */ }
    try { this.capture.disconnect() } catch { /* already disconnected */ }
    stopTracks(this.stream)
    void this.ctx.close().catch(() => {})
  }
}

function browserDeps(): MicSessionDeps {
  const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }
  const media = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices
  return {
    getUserMedia: typeof media?.getUserMedia === 'function' ? (c) => media.getUserMedia(c) : undefined,
    AudioContext: w.AudioContext ?? w.webkitAudioContext,
  }
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop()
}
