// Silero VAD v5: the probability that a 32 ms frame of 16 kHz audio is speech. The model is recurrent: each call
// takes the state the previous one returned, and, as Silero's own v5 wrapper does, the last 64 samples of the
// previous frame in front of the new 512. Calls must therefore be made one at a time, in order.
// Tensor names, types and shapes are the ones spike S1a printed (docs: spikes/s1.md).
import { firstFloat, type OrtRuntimeLike, type OrtSessionLike } from './ort-like'

export const SILERO_SAMPLE_RATE = 16_000
export const SILERO_FRAME_SAMPLES = 512
export const SILERO_CONTEXT_SAMPLES = 64
const STATE_DIMS = [2, 1, 128]
const STATE_SIZE = 2 * 1 * 128

export const SILERO_TENSORS = {
  audio: 'input',
  state: 'state',
  sampleRate: 'sr',
  probability: 'output',
  nextState: 'stateN',
} as const

export class Silero {
  private state = new Float32Array(STATE_SIZE)
  private context = new Float32Array(SILERO_CONTEXT_SAMPLES)

  private constructor(
    private readonly runtime: OrtRuntimeLike,
    private readonly session: OrtSessionLike,
  ) {}

  static async load(runtime: OrtRuntimeLike, url: string): Promise<Silero> {
    return new Silero(runtime, await runtime.createSession(url))
  }

  /** Speech probability of the next SILERO_FRAME_SAMPLES samples. Rejects if the session fails. */
  async speechProbability(frame: Float32Array): Promise<number> {
    if (frame.length !== SILERO_FRAME_SAMPLES) {
      throw new RangeError(`Silero takes ${SILERO_FRAME_SAMPLES}-sample frames, not ${frame.length}`)
    }
    const out = await this.session.run(this.feedsFor(frame))
    const probability = firstFloat(out[SILERO_TENSORS.probability], SILERO_TENSORS.probability)
    this.state = Float32Array.from(out[SILERO_TENSORS.nextState].data as Float32Array)
    this.context = frame.slice(-SILERO_CONTEXT_SAMPLES)
    return probability
  }

  /** Forget the audio so far: the next frame starts from silence. */
  reset(): void {
    this.state = new Float32Array(STATE_SIZE)
    this.context = new Float32Array(SILERO_CONTEXT_SAMPLES)
  }

  private feedsFor(frame: Float32Array) {
    const audio = new Float32Array(SILERO_CONTEXT_SAMPLES + SILERO_FRAME_SAMPLES)
    audio.set(this.context)
    audio.set(frame, SILERO_CONTEXT_SAMPLES)
    return {
      [SILERO_TENSORS.audio]: this.runtime.tensor('float32', audio, [1, audio.length]),
      [SILERO_TENSORS.state]: this.runtime.tensor('float32', this.state, STATE_DIMS),
      [SILERO_TENSORS.sampleRate]: this.runtime.tensor('int64', BigInt64Array.of(BigInt(SILERO_SAMPLE_RATE)), []),
    }
  }
}
