import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Hono } from 'hono'
import { registerSpaFallback } from './server'
import { tmpDir } from './test-support/tmp'

// The speech-detection worker loads onnxruntime-web's .wasm and the two .onnx models from the daemon's own origin.
// Browsers compile WebAssembly by streaming only when it is served as application/wasm (architecture §1.4, §3.6).

function staticApp(): Hono {
  const root = tmpDir('static-mime-')
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>t</title>')
  writeFileSync(join(root, 'ort-wasm-simd-threaded.wasm'), Buffer.from([0x00, 0x61, 0x73, 0x6d]))
  writeFileSync(join(root, 'silero_vad.onnx'), Buffer.from([0x08, 0x01]))
  writeFileSync(join(root, 'app.js'), 'console.log(1)')
  const app = new Hono()
  registerSpaFallback(app, root)
  return app
}

async function contentTypeOf(path: string): Promise<string | null> {
  const res = await staticApp().request(path)
  assert.equal(res.status, 200, path)
  return res.headers.get('content-type')
}

test('a .wasm asset is served as application/wasm', async () => {
  assert.equal(await contentTypeOf('/ort-wasm-simd-threaded.wasm'), 'application/wasm')
})

test('an .onnx model is served as application/octet-stream', async () => {
  assert.equal(await contentTypeOf('/silero_vad.onnx'), 'application/octet-stream')
})

test('a .js asset keeps its JavaScript type', async () => {
  assert.equal(await contentTypeOf('/app.js'), 'text/javascript; charset=utf-8')
})
