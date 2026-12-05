// The per-layer embedding table (Gemma-n style `per_layer_token_embd`) is a lookup table the engine
// reads row by row; it is never part of the GPU-resident weights. The estimators must leave it out,
// and must stay byte-identical for every model that has no such table.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deriveDefault, estimateVram, estimateVramPerGpu } from './profile'
import type { ModelEntry } from './scanner'
import type { SysInfo } from '../sysinfo/sysinfo'

const SIZE = 36_239_364_384
const TABLE = 11_520_000_000

function model(over: Partial<ModelEntry> = {}): ModelEntry {
  return {
    key: 'm|q4|1', name: 'm', path: '/models/m.gguf', dir: '/models', format: 'gguf',
    sizeBytes: SIZE, sizeLabel: '', arch: 'gemma4', quant: 'Q4_K_M',
    nativeCtx: 32768, blockCount: 41, headCountKv: 8, headDim: 0, moe: true, expertCount: 128,
    nextnLayers: 0, vision: false, audio: false, mmprojPath: null, mmprojSizeBytes: 0, perLayerEmbdBytes: 0,
    hasChatTemplate: true, reasoningEffort: false, embedding: false,
    incomplete: false, parseError: null, loaded: false, hasProfile: false,
    benchTps: null, mtime: '', ...over,
  }
}
const sys: SysInfo = {
  os: 'linux/x64', cpu: 'test', cores: 8, ramMB: 64000,
  gpus: [{ name: 'GPU', vramMb: 16000, vendor: 'nvidia' }],
}
const sys2: SysInfo = { ...sys, gpus: [sys.gpus[0], { ...sys.gpus[0] }] }

const withTable = model({ perLayerEmbdBytes: TABLE })
const withoutTable = model({ sizeBytes: SIZE - TABLE })
const profileFor = (m: ModelEntry, s: SysInfo) => ({ ...deriveDefault(m, s), ctx: 8192, ngl: 99, nCpuMoe: 30 })

test('estimateVram excludes the per-layer table', () => {
  const a = estimateVram(profileFor(withTable, sys), withTable, sys)
  const b = estimateVram(profileFor(withoutTable, sys), withoutTable, sys)
  assert.equal(a.estMb, b.estMb)
})

test('estimateVram unchanged without a table', () => {
  const plain = model()
  const absent = { ...plain } as Partial<ModelEntry>
  delete absent.perLayerEmbdBytes
  const p = profileFor(plain, sys)
  assert.equal(estimateVram(p, absent as ModelEntry, sys).estMb, estimateVram(p, plain, sys).estMb)
  // Pinned against today's formula: sizeMb * (1 - 0.85 * 30/41) of weights is still in the figure.
  assert.ok(estimateVram(p, plain, sys).estMb > (SIZE / 1e6) * (1 - 0.85 * (30 / 41)))
})

test('estimateVramPerGpu excludes the per-layer table', () => {
  const a = estimateVramPerGpu(profileFor(withTable, sys2), withTable, sys2)
  const b = estimateVramPerGpu(profileFor(withoutTable, sys2), withoutTable, sys2)
  assert.deepEqual(a.estMb, b.estMb)
})

test('estimateVramPerGpu unchanged without a table', () => {
  const plain = model()
  const absent = { ...plain } as Partial<ModelEntry>
  delete absent.perLayerEmbdBytes
  const p = profileFor(plain, sys2)
  assert.deepEqual(estimateVramPerGpu(p, absent as ModelEntry, sys2).estMb, estimateVramPerGpu(p, plain, sys2).estMb)
})

test('deriveDefault picks fewer CPU-MoE layers when the table is excluded', () => {
  const counted = deriveDefault(model(), sys).nCpuMoe
  const excluded = deriveDefault(withTable, sys).nCpuMoe
  assert.ok(excluded < counted, `expected ${excluded} < ${counted}`)
  assert.equal(excluded, deriveDefault(withoutTable, sys).nCpuMoe)
})
