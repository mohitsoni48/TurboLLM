// The speech worker loads its runtime and models from the page's own origin. The daemon answers a missing static
// file with index.html and status 200 (its SPA fallback), so a response is checked for being the asset it claims
// to be before its bytes reach the runtime.
import type { VoiceAssets } from './protocol'

export type AssetKind = 'wasm' | 'onnx'

const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d]
export const SILERO_FILE = 'silero_vad.onnx'
export const SMART_TURN_FILE = 'smart-turn-v3.onnx'

/** The bytes of [res], or a rejection when it is an error, the SPA fallback page, or WebAssembly that is not. */
export async function checkAsset(res: Response, kind: AssetKind): Promise<ArrayBuffer> {
  if (!res.ok) throw new Error(`voice asset ${res.url || kind}: HTTP ${res.status}`)
  if ((res.headers.get('Content-Type') ?? '').startsWith('text/html')) {
    throw new Error(`voice asset ${res.url || kind} is missing (the server answered with its page)`)
  }
  const bytes = await res.arrayBuffer()
  if (kind === 'wasm' && !startsWith(new Uint8Array(bytes), WASM_MAGIC)) {
    throw new Error(`voice asset ${res.url || kind} is not WebAssembly`)
  }
  return bytes
}

/** The asset URLs from the build's model URLs (a glob of web/.voice-models, keyed by path) and the runtime's own. */
export function voiceAssetsFrom(models: Record<string, string>, ort: { wasm: string; mjs: string }): VoiceAssets {
  return {
    sileroUrl: modelUrl(models, SILERO_FILE),
    smartTurnUrl: modelUrl(models, SMART_TURN_FILE),
    ortWasmUrl: ort.wasm,
    ortMjsUrl: ort.mjs,
  }
}

function modelUrl(models: Record<string, string>, file: string): string | null {
  const key = Object.keys(models).find((path) => path.endsWith(`/${file}`))
  return key === undefined ? null : models[key]
}

function startsWith(bytes: Uint8Array, prefix: number[]): boolean {
  return prefix.every((byte, i) => bytes[i] === byte)
}
