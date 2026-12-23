// The shipped classifier's request handling (SF-1; nsfw-classifier-child.ts is its process): `onnxruntime-web` (WASM,
// CPU only, one thread) runs the pinned model the install manifest names. Requests are JSON lines: `{ id, load: {
// modelPath, manifest } }`, `{ id, frame: { width, height, channels, data (base64) } }`; answers `{ id, ok: true,
// score? }` or `{ id, ok: false, error }`. It opens no network connection: the runtime and the model are read from
// disk. Only bare and `node:` imports.
import { readFileSync } from 'node:fs'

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

/** Where a handler gets the runtime and the model's bytes: the real import and file read unless a test gives its own. */
export interface ClassifierRuntime {
  importRuntime(): Promise<Ort>
  readModel(path: string): Uint8Array
}

const NODE_RUNTIME: ClassifierRuntime = {
  importRuntime: async () => (await import(RUNTIME_PACKAGE)) as Ort,
  readModel: (path) => readFileSync(path),
}

interface LoadedModel {
  ort: Ort
  session: OrtSession
  manifest: Manifest
}

/** One answer line's object. */
export type ClassifierAnswer = { id: number; ok: true; score?: number } | { id: number; ok: false; error: string }

type Request = { id: number; load?: { modelPath: string; manifest: Manifest }; frame?: Frame }

type Frame = { width: number; height: number; channels: number; data: string }

/** The process's request handling (error surfacing ERRS-C-013, ERRS-C-108): each handler has its own loaded model, and
 *  answers its requests one at a time in the order they came, so a frame sent right after a load is scored with it. */
export class ClassifierRequests {
  private loaded: LoadedModel | null = null
  private chain: Promise<unknown> = Promise.resolve()

  constructor(private readonly runtime: ClassifierRuntime = NODE_RUNTIME) {}

  /** Answers one request line, after every line taken before it. Never rejects: a failure is an `ok: false` answer. */
  take(line: string): Promise<ClassifierAnswer> {
    const answer = this.chain.then(() => this.answer(line))
    this.chain = answer
    return answer
  }

  /** Settles once every line taken so far has been answered. */
  async drained(): Promise<void> {
    await this.chain
  }

  private async answer(line: string): Promise<ClassifierAnswer> {
    let id = -1
    try {
      const request = JSON.parse(line) as Request
      id = request.id
      if (request.load) {
        await this.load(request.load.modelPath, request.load.manifest)
        return { id, ok: true }
      }
      if (request.frame) return { id, ok: true, score: await this.score(request.frame) }
      return { id, ok: false, error: 'unknown request' }
    } catch (error) {
      return { id, ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  private async load(modelPath: string, manifest: Manifest): Promise<void> {
    const ort = await this.runtime.importRuntime()
    ort.env.wasm.numThreads = 1
    ort.env.wasm.proxy = false
    const session = await ort.InferenceSession.create(this.runtime.readModel(modelPath), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' })
    this.loaded = { ort, session, manifest }
  }

  private async score(frame: Frame): Promise<number> {
    if (!this.loaded) throw new Error('no model loaded')
    const { ort, session, manifest } = this.loaded
    const side = manifest.input_size
    const dims = manifest.layout === 'nhwc' ? [1, side, side, 3] : [1, 3, side, side]
    const input = new ort.Tensor('float32', tensorOf({ ...frame, data: Buffer.from(frame.data, 'base64') }, manifest), dims)
    const result = await session.run({ [session.inputNames[0]]: input })
    return scoreOf(result[session.outputNames[0]].data, manifest)
  }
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
