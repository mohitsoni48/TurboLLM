// The speech worker's runtime and models, bundled by Vite as hashed same-origin assets (src/webdist/assets/). Load
// this module only with a dynamic import(), when a voice conversation starts.
//
// The models come from web/.voice-models, which the build's prebuild fills and checks (fetch-voice-models.mjs). A
// glob rather than a plain `?url` import, so a dev server or test run that never ran prebuild still loads this module:
// the missing model is null, and the worker falls back as if it had failed to load.
import ortMjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url'
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import type { VoiceAssets } from './protocol'
import { voiceAssetsFrom } from './asset-check'

const MODEL_URLS = import.meta.glob<string>('../../../../.voice-models/*.onnx', {
  query: '?url',
  import: 'default',
  eager: true,
})

const ASSETS = voiceAssetsFrom(MODEL_URLS, { wasm: ortWasmUrl, mjs: ortMjsUrl })

export const SILERO_URL = ASSETS.sileroUrl
export const SMART_TURN_URL = ASSETS.smartTurnUrl
export const ORT_WASM_URL = ASSETS.ortWasmUrl
export const ORT_MJS_URL = ASSETS.ortMjsUrl

export function bundledVoiceAssets(): VoiceAssets {
  return ASSETS
}
