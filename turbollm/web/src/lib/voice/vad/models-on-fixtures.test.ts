// The two real models on the open-licensed voice fixtures (web/test-fixtures/voice), through the same wrappers the
// worker uses and onnxruntime-web's single-threaded WASM backend. The models are the build's own pinned copies in
// web/.voice-models (gitignored), fetched by `node scripts/fetch-voice-models.mjs`, which the web build's prebuild
// runs before CI's unit tests.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { OrtRuntimeLike, OrtSessionLike } from './ort-like'
import { SILERO_FRAME_SAMPLES, Silero } from './silero'
import { SmartTurn } from './smart-turn'
import { POS } from './turn-detector'

const WEB_ROOT = join(import.meta.dirname, '..', '..', '..', '..')
const MODELS_DIR = join(WEB_ROOT, '.voice-models')
const FIXTURES_DIR = join(WEB_ROOT, 'test-fixtures', 'voice')

interface Fixture {
  file: string
  category: string
  labels: { speech: boolean; endOfTurn: boolean | null }
}

const manifest: Fixture[] = JSON.parse(readFileSync(join(FIXTURES_DIR, 'manifest.json'), 'utf8'))

/** onnxruntime-web, loaded only here: the wrappers never import it themselves. */
async function wasmRuntime(): Promise<OrtRuntimeLike> {
  const ort = await import('onnxruntime-web')
  ort.env.wasm.numThreads = 1
  ort.env.wasm.proxy = false
  return {
    createSession: async (file) => {
      const path = join(MODELS_DIR, file)
      if (!existsSync(path)) throw new Error(`${path} is missing: run \`node scripts/fetch-voice-models.mjs\` in turbollm/web`)
      return (await ort.InferenceSession.create(new Uint8Array(readFileSync(path)))) as unknown as OrtSessionLike
    },
    tensor: (type, data, dims) => new ort.Tensor(type, data, dims),
  }
}

/** A 16 kHz mono 16-bit PCM WAV as samples in [-1, 1). */
function readWav(file: string): Float32Array {
  const bytes = readFileSync(join(FIXTURES_DIR, file))
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let at = 12; at + 8 <= bytes.length;) {
    const size = view.getUint32(at + 4, true)
    if (bytes.toString('ascii', at, at + 4) === 'data') {
      return Float32Array.from({ length: size / 2 }, (_, i) => view.getInt16(at + 8 + i * 2, true) / 32768)
    }
    at += 8 + size + (size % 2)
  }
  throw new Error(`${file} has no data chunk`)
}

async function loudestSpeechProbability(silero: Silero, file: string): Promise<number> {
  silero.reset()
  const audio = readWav(file)
  let loudest = 0
  for (let at = 0; at + SILERO_FRAME_SAMPLES <= audio.length; at += SILERO_FRAME_SAMPLES) {
    loudest = Math.max(loudest, await silero.speechProbability(audio.subarray(at, at + SILERO_FRAME_SAMPLES)))
  }
  return loudest
}

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length

describe('Silero on the voice fixtures', () => {
  let silero: Silero
  beforeAll(async () => {
    silero = await Silero.load(await wasmRuntime(), 'silero_vad.onnx')
  })

  it.each(manifest.filter((f) => f.labels.speech).map((f) => [f.file]))('fires on speech clip %s', async (file) => {
    expect(await loudestSpeechProbability(silero, file)).toBeGreaterThanOrEqual(POS)
  })

  it.each(manifest.filter((f) => !f.labels.speech).map((f) => [f.file]))('stays below the threshold on %s', async (file) => {
    expect(await loudestSpeechProbability(silero, file)).toBeLessThan(POS)
  })
})

describe('Smart Turn on the voice fixtures', () => {
  it('scores complete turns higher than incomplete ones on average', async () => {
    const smartTurn = await SmartTurn.load(await wasmRuntime(), 'smart-turn-v3.onnx')
    const scores = async (endOfTurn: boolean) => {
      const clips = manifest.filter((f) => f.labels.endOfTurn === endOfTurn)
      return Promise.all(clips.map((f) => smartTurn.completeProbability(readWav(f.file))))
    }

    const complete = await scores(true)
    const incomplete = await scores(false)

    expect(complete.length).toBeGreaterThan(0)
    expect(incomplete.length).toBeGreaterThan(0)
    expect(mean(complete)).toBeGreaterThan(mean(incomplete))
  })
})
