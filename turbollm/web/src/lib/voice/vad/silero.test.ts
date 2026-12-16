import { describe, expect, it } from 'vitest'
import type { OrtRuntimeLike, OrtSessionLike, OrtTensorLike } from './ort-like'
import { SILERO_CONTEXT_SAMPLES, SILERO_FRAME_SAMPLES, Silero } from './silero'

interface FakeTensor extends OrtTensorLike {
  type: string
}

/** A Silero session that answers each call with a fixed probability and a state that counts the calls. */
function fakeSilero(opts: { fail?: Error } = {}) {
  const feeds: Array<Record<string, FakeTensor>> = []
  const urls: string[] = []
  const session: OrtSessionLike = {
    async run(input) {
      if (opts.fail) throw opts.fail
      feeds.push(input as Record<string, FakeTensor>)
      return {
        output: { data: new Float32Array([0.8]), dims: [1, 1] },
        stateN: { data: new Float32Array(2 * 128).fill(feeds.length), dims: [2, 1, 128] },
      }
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

const frameOf = (value: number) => new Float32Array(SILERO_FRAME_SAMPLES).fill(value)

describe('Silero', () => {
  it('loads its session from the URL it is given', async () => {
    const fake = fakeSilero()

    await Silero.load(fake.runtime, '/assets/silero_vad.onnx')

    expect(fake.urls).toEqual(['/assets/silero_vad.onnx'])
  })

  it('feeds input [1, 576], state [2, 1, 128] and sr 16000 under the names spike S1 printed', async () => {
    const fake = fakeSilero()
    const silero = await Silero.load(fake.runtime, 'silero.onnx')

    const probability = await silero.speechProbability(frameOf(0.1))

    const { input, state, sr } = fake.feeds[0]
    expect(Object.keys(fake.feeds[0]).sort()).toEqual(['input', 'sr', 'state'])
    expect([input.type, input.dims]).toEqual(['float32', [1, SILERO_CONTEXT_SAMPLES + SILERO_FRAME_SAMPLES]])
    expect([state.type, state.dims]).toEqual(['float32', [2, 1, 128]])
    expect([sr.type, sr.dims, sr.data]).toEqual(['int64', [], BigInt64Array.of(16000n)])
    expect(probability).toBeCloseTo(0.8)
  })

  it('carries the model state and the last 64 samples into the next frame', async () => {
    const fake = fakeSilero()
    const silero = await Silero.load(fake.runtime, 'silero.onnx')
    const first = Float32Array.from({ length: SILERO_FRAME_SAMPLES }, (_, i) => i / 1000)

    await silero.speechProbability(first)
    await silero.speechProbability(frameOf(0.2))

    const second = fake.feeds[1]
    expect(second.state.data).toEqual(new Float32Array(256).fill(1))
    expect((second.input.data as Float32Array).subarray(0, SILERO_CONTEXT_SAMPLES)).toEqual(first.slice(-SILERO_CONTEXT_SAMPLES))
    expect((second.input.data as Float32Array).subarray(SILERO_CONTEXT_SAMPLES)).toEqual(frameOf(0.2))
  })

  it('starts the first frame, and every frame after reset(), from zero state and zero context', async () => {
    const fake = fakeSilero()
    const silero = await Silero.load(fake.runtime, 'silero.onnx')

    await silero.speechProbability(frameOf(0.3))
    silero.reset()
    await silero.speechProbability(frameOf(0.4))

    for (const feed of [fake.feeds[0], fake.feeds[1]]) {
      expect(feed.state.data).toEqual(new Float32Array(256))
      expect((feed.input.data as Float32Array).subarray(0, SILERO_CONTEXT_SAMPLES)).toEqual(new Float32Array(SILERO_CONTEXT_SAMPLES))
    }
  })

  it('rejects a frame that is not 512 samples', async () => {
    const silero = await Silero.load(fakeSilero().runtime, 'silero.onnx')

    await expect(silero.speechProbability(new Float32Array(480))).rejects.toThrow(RangeError)
  })

  it('surfaces a session error as a rejected promise', async () => {
    const silero = await Silero.load(fakeSilero({ fail: new Error('wasm trap') }).runtime, 'silero.onnx')

    await expect(silero.speechProbability(frameOf(0.1))).rejects.toThrow('wasm trap')
  })
})
