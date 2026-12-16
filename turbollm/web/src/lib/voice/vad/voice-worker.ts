// The speech worker's shell: binds the worker's messages to VoiceWorkerCore and gives it the real onnxruntime-web.
// No decisions here (worker-core.ts holds them). The page posts `init` with the capture port as its one transferred
// port; microphone blocks arrive on that port straight from the audio thread.
import * as ort from 'onnxruntime-web/wasm'
import { checkAsset } from './asset-check'
import type { OrtRuntimeLike, OrtSessionLike } from './ort-like'
import type { ToWorker, VoiceAssets } from './protocol'
import { Silero } from './silero'
import { SmartTurn } from './smart-turn'
import { VoiceWorkerCore } from './worker-core'

interface WorkerScope {
  onmessage: ((event: MessageEvent<ToWorker>) => void) | null
  postMessage(message: unknown, transfer: Transferable[]): void
  close(): void
}

const scope = globalThis as unknown as WorkerScope

// Single-threaded and in this worker: threads need cross-origin isolation, which the daemon does not send (arch §1.4).
ort.env.wasm.numThreads = 1
ort.env.wasm.proxy = false

let runtime: Promise<OrtRuntimeLike> | null = null

/** The runtime, once: its WebAssembly is fetched from the page's own origin and checked before it is compiled. */
function runtimeFor(assets: VoiceAssets): Promise<OrtRuntimeLike> {
  runtime ??= fetch(assets.ortWasmUrl)
    .then((res) => checkAsset(res, 'wasm'))
    .then((wasm) => {
      ort.env.wasm.wasmBinary = wasm
      return {
        createSession: async (url: string) => {
          const model = await fetch(url).then((res) => checkAsset(res, 'onnx'))
          return (await ort.InferenceSession.create(new Uint8Array(model))) as unknown as OrtSessionLike
        },
        tensor: (type: 'float32' | 'int64', data: Float32Array | BigInt64Array, dims: number[]) =>
          new ort.Tensor(type, data, dims),
      } as OrtRuntimeLike
    })
  return runtime
}

function bundled(url: string | null, model: string): string {
  if (url === null) throw new Error(`${model} is not in this build`)
  return url
}

const core = new VoiceWorkerCore({
  post: (message, transfer = []) => scope.postMessage(message, transfer),
  loadVad: async (assets) => Silero.load(await runtimeFor(assets), bundled(assets.sileroUrl, 'Silero')),
  loadTurnModel: async (assets) => SmartTurn.load(await runtimeFor(assets), bundled(assets.smartTurnUrl, 'Smart Turn')),
  now: () => performance.now(),
})

scope.onmessage = (event) => {
  const [frames] = event.ports
  if (frames) frames.onmessage = (block: MessageEvent<Float32Array>) => core.pushBlock(block.data)
  core.handle(event.data)
  if (event.data.type === 'dispose') scope.close()
}
