// Smart Turn v3: the probability that an utterance is a finished turn, from its last 8 s of 16 kHz audio. The
// model's output is named `logits` but is already a probability (its graph ends in a sigmoid; spike S1b), so it is
// compared with 0.5 directly.
import { firstFloat, type OrtRuntimeLike, type OrtSessionLike } from './ort-like'
import { MEL_BINS, MEL_FRAMES, logMelFeatures } from './whisper-features'

export const SMART_TURN_TENSORS = { features: 'input_features', probability: 'logits' } as const

export class SmartTurn {
  private constructor(
    private readonly runtime: OrtRuntimeLike,
    private readonly session: OrtSessionLike,
  ) {}

  static async load(runtime: OrtRuntimeLike, url: string): Promise<SmartTurn> {
    return new SmartTurn(runtime, await runtime.createSession(url))
  }

  /** How likely it is that [utterance] (16 kHz mono) is a complete turn. Rejects if the session fails. */
  async completeProbability(utterance: Float32Array): Promise<number> {
    const features = this.runtime.tensor('float32', logMelFeatures(utterance), [1, MEL_BINS, MEL_FRAMES])
    const out = await this.session.run({ [SMART_TURN_TENSORS.features]: features })
    return firstFloat(out[SMART_TURN_TENSORS.probability], SMART_TURN_TENSORS.probability)
  }
}
