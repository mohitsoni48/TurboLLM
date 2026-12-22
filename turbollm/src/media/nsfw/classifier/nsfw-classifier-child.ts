// The shipped classifier's process (SF-1; onnx-classifier.ts starts it at the lowest OS priority): `onnxruntime-web`
// (WASM, CPU only, one thread) runs the pinned model the install manifest names. One JSON line per request on stdin,
// one per answer on stdout: `{ id, load: { modelPath, manifest } }`, `{ id, frame: { width, height, channels, data
// (base64) } }`; answers `{ id, ok: true, score? }` or `{ id, ok: false, error }`. It opens no network connection: the
// runtime and the model are read from disk. Only bare and `node:` imports: it runs without a loader hook.
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

interface Manifest {
  input_size: number
  classes: Record<string, string[]>
  /** The model's output labels in order; the score is the summed probability of `classes.score`'s labels. */
  labels?: string[]
  /** `nchw` (default) or `nhwc`. */
  layout?: string
  mean?: number[]
  std?: number[]
  /** `probabilities` when the model already answers them; otherwise its logits go through a softmax. */
  output?: string
}

interface OrtSession {
  inputNames: readonly string[]
  outputNames: readonly string[]
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: ArrayLike<number> }>>
}

interface Ort {
  env: { wasm: { numThreads: number; proxy: boolean } }
  InferenceSession: { create(model: Uint8Array, options: Record<string, unknown>): Promise<OrtSession> }
  Tensor: new (type: string, data: Float32Array, dims: number[]) => unknown
}

/** The runtime package (a daemon dependency), loaded with the model so a missing install fails the load, not the process. */
const RUNTIME_PACKAGE = 'onnxruntime-web'

/** The loaded model, and the answers in the order the requests came. */
const state: { loaded: { ort: Ort; session: OrtSession; manifest: Manifest } | null; chain: Promise<void> } = { loaded: null, chain: Promise.resolve() }

async function load(modelPath: string, manifest: Manifest): Promise<void> {
  const ort = (await import(RUNTIME_PACKAGE)) as Ort
  ort.env.wasm.numThreads = 1
  ort.env.wasm.proxy = false
  const session = await ort.InferenceSession.create(readFileSync(modelPath), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' })
  state.loaded = { ort, session, manifest }
}

function tensorOf(frame: { width: number; height: number; channels: number; data: Buffer }, manifest: Manifest): Float32Array {
  const side = manifest.input_size
  const out = new Float32Array(side * side * 3)
  const mean = manifest.mean ?? [0, 0, 0]
  const std = manifest.std ?? [1, 1, 1]
  const nhwc = manifest.layout === 'nhwc'
  for (let pixel = 0; pixel < side * side; pixel++) {
    for (let channel = 0; channel < 3; channel++) {
      const value = (frame.data[pixel * frame.channels + channel] / 255 - mean[channel]) / std[channel]
      out[nhwc ? pixel * 3 + channel : channel * side * side + pixel] = value
    }
  }
  return out
}

function scoreOf(raw: ArrayLike<number>, manifest: Manifest): number {
  const values = Array.from(raw)
  const probabilities = manifest.output === 'probabilities' ? values : softmax(values)
  const labels = manifest.labels ?? []
  const wanted = new Set(manifest.classes.score ?? [])
  const score = probabilities.reduce((sum, p, index) => (wanted.has(labels[index] ?? '') ? sum + p : sum), 0)
  return Math.min(1, Math.max(0, score))
}

function softmax(values: number[]): number[] {
  const top = Math.max(...values)
  const exps = values.map((value) => Math.exp(value - top))
  const total = exps.reduce((sum, value) => sum + value, 0)
  return exps.map((value) => value / total)
}

async function score(frame: { width: number; height: number; channels: number; data: string }): Promise<number> {
  if (!state.loaded) throw new Error('no model loaded')
  const { ort, session, manifest } = state.loaded
  const side = manifest.input_size
  const dims = manifest.layout === 'nhwc' ? [1, side, side, 3] : [1, 3, side, side]
  const input = new ort.Tensor('float32', tensorOf({ ...frame, data: Buffer.from(frame.data, 'base64') }, manifest), dims)
  const result = await session.run({ [session.inputNames[0]]: input })
  return scoreOf(result[session.outputNames[0]].data, manifest)
}

type Request = { id: number; load?: { modelPath: string; manifest: Manifest }; frame?: { width: number; height: number; channels: number; data: string } }

async function answer(line: string): Promise<Record<string, unknown>> {
  let id = -1
  try {
    const request = JSON.parse(line) as Request
    id = request.id
    if (request.load) {
      await load(request.load.modelPath, request.load.manifest)
      return { id, ok: true }
    }
    if (request.frame) return { id, ok: true, score: await score(request.frame) }
    return { id, ok: false, error: 'unknown request' }
  } catch (error) {
    return { id, ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  state.chain = state.chain.then(async () => {
    process.stdout.write(`${JSON.stringify(await answer(line))}\n`)
  })
})
lines.on('close', () => process.exit(0))
