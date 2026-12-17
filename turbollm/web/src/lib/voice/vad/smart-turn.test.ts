import { describe, expect, it } from 'vitest'
import type { OrtRuntimeLike, OrtSessionLike, OrtTensorLike } from './ort-like'
import { SmartTurn } from './smart-turn'
import { MEL_BINS, MEL_FRAMES, logMelFeatures } from './whisper-features'

interface FakeTensor extends OrtTensorLike {
  type: string
}

function fakeSmartTurn(opts: { answer?: number; fail?: Error } = {}) {
  const feeds: Array<Record<string, FakeTensor>> = []
  const urls: string[] = []
  const session: OrtSessionLike = {
    async run(input) {
      if (opts.fail) throw opts.fail
      feeds.push(input as Record<string, FakeTensor>)
      return { logits: { data: new Float32Array([opts.answer ?? 0.9]), dims: [1, 1] } }
    },
  }
  const runtime: OrtRuntimeLike = {
    createSession: async (url) => {
      urls.push(url)
      return session
    },
    tensor: (type, data, dims) => ({ type, data, dims }) as FakeTensor,
  }
  return { runtime, feeds, urls }
}

const utterance = () => Float32Array.from({ length: 16_000 }, (_, i) => 0.3 * Math.sin(i / 7))

describe('SmartTurn', () => {
  it('loads its session from the URL it is given', async () => {
    const fake = fakeSmartTurn()

    await SmartTurn.load(fake.runtime, '/assets/smart-turn-v3.onnx')

    expect(fake.urls).toEqual(['/assets/smart-turn-v3.onnx'])
  })

  it('feeds the utterance log-mel as input_features [1, 80, 800]', async () => {
    const fake = fakeSmartTurn()
    const smartTurn = await SmartTurn.load(fake.runtime, 'smart-turn.onnx')

    await smartTurn.completeProbability(utterance())

    const { input_features: features } = fake.feeds[0]
    expect(Object.keys(fake.feeds[0])).toEqual(['input_features'])
    expect([features.type, features.dims]).toEqual(['float32', [1, MEL_BINS, MEL_FRAMES]])
    expect(features.data).toEqual(logMelFeatures(utterance()))
  })

  it('answers the logits output as the probability, with no further sigmoid (spike S1b)', async () => {
    const smartTurn = await SmartTurn.load(fakeSmartTurn({ answer: 0.27 }).runtime, 'smart-turn.onnx')

    expect(await smartTurn.completeProbability(utterance())).toBeCloseTo(0.27)
  })

  it('surfaces a session error as a rejected promise', async () => {
    const smartTurn = await SmartTurn.load(fakeSmartTurn({ fail: new Error('out of memory') }).runtime, 'smart-turn.onnx')

    await expect(smartTurn.completeProbability(utterance())).rejects.toThrow('out of memory')
  })
})
