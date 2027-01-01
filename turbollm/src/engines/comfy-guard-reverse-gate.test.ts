// inspect:gpgs-unit-isolation, reverse-gate half (gpu-guard-split GPGS-C-102.5): the reverse-gate unit (ReverseGate,
// comfy-guard-reverse-gate.ts, plan section 2) is exercised with the HTTP double and no engine manager. Fails until the
// unit exists.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { tmpDir } from '../test-support/tmp'
import { PAUSED_TEXT, RigHttp, RigSettings } from './test/test-support/guard-doubles'

/** The reverse-gate unit as plan section 2 names it. */
interface ReverseGate {
  freeComfyUIBeforeLoad(): Promise<void>
  refuseLoadWhileHeld(): void
}

type ReverseGateClass = new (collaborators: Record<string, unknown>) => ReverseGate

const UNIT_FILE = join(import.meta.dirname, 'comfy-guard-reverse-gate.ts')

async function reverseGateUnit(): Promise<ReverseGateClass> {
  const unit = (await import(new URL('./comfy-guard-reverse-gate.ts', import.meta.url).href)) as { ReverseGate?: ReverseGateClass }
  assert.equal(typeof unit.ReverseGate, 'function', 'comfy-guard-reverse-gate.ts exports ReverseGate')
  return unit.ReverseGate!
}

async function rig() {
  const ReverseGate = await reverseGateUnit()
  const settings = new RigSettings(tmpDir('tllm-gpgs-reverse-gate-'))
  settings.reverseGate = true
  settings.url = 'http://127.0.0.1:8188/'
  const http = new RigHttp([], () => 'engine', () => 0)
  let isClaimed = false
  const gate = new ReverseGate({ store: settings.store, http: http.fetch, isClaimed: () => isClaimed })
  return { gate, http, claim: () => { isClaimed = true } }
}

test('GPGS-C-102.5 the reverse-gate unit asks ComfyUI to free its memory once for concurrent checks, through the HTTP double', async () => {
  const r = await rig()
  await Promise.all([r.gate.freeComfyUIBeforeLoad(), r.gate.freeComfyUIBeforeLoad(), r.gate.freeComfyUIBeforeLoad()])
  assert.deepEqual(r.http.requests.map((request) => [request.method, request.url, request.body]), [['POST', 'http://127.0.0.1:8188/free', { unload_models: true, free_memory: true }]])
})

test('GPGS-C-102.5 the reverse-gate unit refuses with the paused text while the GPU is claimed, with no request', async () => {
  const r = await rig()
  r.claim()
  await assert.rejects(r.gate.freeComfyUIBeforeLoad(), { message: PAUSED_TEXT })
  assert.throws(() => r.gate.refuseLoadWhileHeld(), { message: PAUSED_TEXT })
  assert.equal(r.http.requests.length, 0)
})

test('GPGS-C-102.5 the reverse-gate unit source imports no engine manager', () => {
  const imports = readFileSync(UNIT_FILE, 'utf8').split('\n').filter((line) => /^\s*import\b/.test(line))
  assert.deepEqual(imports.filter((line) => /from '\.\/manager'/.test(line) && !/LoadPausedError/.test(line)), [], 'only the paused-load error may come from the engine module')
})
