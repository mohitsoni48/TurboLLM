import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkAsset, voiceAssetsFrom } from './asset-check'

const MODELS_DIR = join(import.meta.dirname, '..', '..', '..', '..', '.voice-models')

const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d]

function response(bytes: number[], contentType: string, status = 200): Response {
  return new Response(new Uint8Array(bytes), { status, headers: { 'Content-Type': contentType } })
}

describe('checkAsset', () => {
  it('rejects the SPA fallback page that answers a missing asset', async () => {
    const fallback = response([...new TextEncoder().encode('<!doctype html>')], 'text/html; charset=utf-8')

    await expect(checkAsset(fallback, 'onnx')).rejects.toThrow(/missing/)
  })

  it('rejects WebAssembly that does not start with \\0asm', async () => {
    await expect(checkAsset(response([0x7b, 0x7d, 0, 0], 'application/wasm'), 'wasm')).rejects.toThrow(/WebAssembly/)
  })

  it('rejects a failed response', async () => {
    await expect(checkAsset(response([], 'text/plain', 404), 'onnx')).rejects.toThrow(/404/)
  })

  it('accepts real WebAssembly bytes', async () => {
    const bytes = await checkAsset(response([...WASM_MAGIC, 1, 0, 0, 0], 'application/wasm'), 'wasm')

    expect(new Uint8Array(bytes)).toEqual(new Uint8Array([...WASM_MAGIC, 1, 0, 0, 0]))
  })

  it('accepts a model served as application/octet-stream', async () => {
    const bytes = await checkAsset(response([0x08, 0x07], 'application/octet-stream'), 'onnx')

    expect(bytes.byteLength).toBe(2)
  })
})

describe('voiceAssetsFrom', () => {
  const ort = { wasm: '/assets/ort-wasm-simd-threaded-abc.wasm', mjs: '/assets/ort-wasm-simd-threaded-def.mjs' }

  it('picks each model out of the bundled model URLs', () => {
    const models = {
      '../../../../.voice-models/silero_vad.onnx': '/assets/silero_vad-1a2b.onnx',
      '../../../../.voice-models/smart-turn-v3.onnx': '/assets/smart-turn-v3-3c4d.onnx',
    }

    expect(voiceAssetsFrom(models, ort)).toEqual({
      sileroUrl: '/assets/silero_vad-1a2b.onnx',
      smartTurnUrl: '/assets/smart-turn-v3-3c4d.onnx',
      ortWasmUrl: ort.wasm,
      ortMjsUrl: ort.mjs,
    })
  })

  it('leaves a model out, rather than failing, when its file was never fetched (a dev server without prebuild)', () => {
    expect(voiceAssetsFrom({}, ort)).toEqual({ sileroUrl: null, smartTurnUrl: null, ortWasmUrl: ort.wasm, ortMjsUrl: ort.mjs })
  })
})

describe('the bundled assets module', () => {
  it('loads whether or not the models are present, and names only same-origin paths', async () => {
    const { bundledVoiceAssets } = await import('./assets')

    const assets = bundledVoiceAssets()

    for (const url of Object.values(assets)) {
      if (url !== null) expect(url).not.toMatch(/^https?:\/\//)
    }
    expect(assets.ortWasmUrl).toMatch(/ort-wasm-simd-threaded.*\.wasm/)
  })

  it('finds both models once the build has fetched them', async () => {
    const modelsFetched = ['silero_vad.onnx', 'smart-turn-v3.onnx'].every((file) => existsSync(join(MODELS_DIR, file)))
    const { bundledVoiceAssets } = await import('./assets')

    const { sileroUrl, smartTurnUrl } = bundledVoiceAssets()

    expect([sileroUrl !== null, smartTurnUrl !== null]).toEqual([modelsFetched, modelsFetched])
  })
})
