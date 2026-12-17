// The per-layer embedding table (a `per_layer_token_embd*` tensor) is sized by the native reader per
// file; the scanner reports it per model, summing every part of a split since the table can sit in
// any part (Qwen4's is in the second).
import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import type { ConfigStore } from '../config/config'
import { Scanner } from './scanner'
import { ggufFile } from '../test-support/gguf-file'
import { tmpDir } from '../test-support/tmp'

function stubStore(root: string): ConfigStore {
  return { dir: () => root, snapshot: () => ({ modelDirs: [root] }), read: () => ({ modelDirs: [root] }) } as unknown as ConfigStore
}

const KVS: Array<[string, string | number]> = [['general.architecture', 'llama']]
/** 1.5 MiB of F32: past walk()'s 1 MiB floor. */
const WEIGHTS = { name: 'token_embd.weight', dims: [393_216], type: 0 }
const TABLE_ELEMENTS = 262_144
const TABLE = { name: 'per_layer_token_embd.weight', dims: [TABLE_ELEMENTS], type: 0 }
const TABLE_BYTES = TABLE_ELEMENTS * 4

async function scanOnly(root: string) {
  const scanner = new Scanner(stubStore(root))
  await scanner.rescan()
  const [model] = scanner.list().models
  assert.ok(model, 'expected one model')
  return model
}

test('single file with a per-layer table reports its bytes', async () => {
  const root = tmpDir('turbollm-per-layer-')
  try {
    writeFileSync(join(root, 'm-Q8_0.gguf'), ggufFile([WEIGHTS, TABLE], KVS))
    assert.equal((await scanOnly(root)).perLayerEmbdBytes, TABLE_BYTES)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('split model sums the table found in part 2', async () => {
  const root = tmpDir('turbollm-per-layer-')
  try {
    writeFileSync(join(root, 'm-00001-of-00002.gguf'), ggufFile([WEIGHTS], KVS))
    writeFileSync(join(root, 'm-00002-of-00002.gguf'), ggufFile([TABLE], KVS))
    const model = await scanOnly(root)
    assert.equal(model.incomplete, false)
    assert.equal(model.perLayerEmbdBytes, TABLE_BYTES)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a split part that cannot be parsed contributes 0 and does not break the entry', async () => {
  const root = tmpDir('turbollm-per-layer-')
  try {
    writeFileSync(join(root, 'm-00001-of-00002.gguf'), ggufFile([WEIGHTS, TABLE], KVS))
    writeFileSync(join(root, 'm-00002-of-00002.gguf'), Buffer.alloc(1_100_000))
    const model = await scanOnly(root)
    assert.equal(model.parseError, null)
    assert.equal(model.perLayerEmbdBytes, TABLE_BYTES)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('model without a table reports 0', async () => {
  const root = tmpDir('turbollm-per-layer-')
  try {
    writeFileSync(join(root, 'm-Q8_0.gguf'), ggufFile([WEIGHTS], KVS))
    assert.equal((await scanOnly(root)).perLayerEmbdBytes, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the cache is written at version 8, so rows from before the table field are re-parsed', async () => {
  const root = tmpDir('turbollm-per-layer-')
  try {
    writeFileSync(join(root, 'm-Q8_0.gguf'), ggufFile([WEIGHTS, TABLE], KVS))
    await scanOnly(root)
    const cache = JSON.parse(readFileSync(join(root, 'models-cache.json'), 'utf8')) as { version: number }
    assert.equal(cache.version, 8)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a rescan keeps the cache row of a later split part, so an unchanged part is not re-parsed', async () => {
  const root = tmpDir('turbollm-per-layer-')
  try {
    writeFileSync(join(root, 'm-00001-of-00002.gguf'), ggufFile([WEIGHTS], KVS))
    writeFileSync(join(root, 'm-00002-of-00002.gguf'), ggufFile([TABLE], KVS))
    const scanner = new Scanner(stubStore(root))
    await scanner.rescan()
    await scanner.rescan()
    const raw = JSON.parse(readFileSync(join(root, 'models-cache.json'), 'utf8')) as { entries: Record<string, unknown> }
    const cached = Object.keys(raw.entries).map((p) => basename(p)).sort()
    assert.deepEqual(cached, ['m-00001-of-00002.gguf', 'm-00002-of-00002.gguf'])
    assert.equal(scanner.list().models[0]!.perLayerEmbdBytes, TABLE_BYTES)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an incomplete split still reports the table held by a present later part', async () => {
  const root = tmpDir('turbollm-per-layer-')
  try {
    writeFileSync(join(root, 'm-00002-of-00003.gguf'), ggufFile([WEIGHTS], KVS))
    writeFileSync(join(root, 'm-00003-of-00003.gguf'), ggufFile([TABLE], KVS))
    const model = await scanOnly(root)
    assert.equal(model.incomplete, true)
    assert.equal(model.perLayerEmbdBytes, TABLE_BYTES)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

/** Rewrites one cached part's metadata, as a cache written by another build would have left it. */
function editCachedMeta(root: string, partName: string, edit: (meta: Record<string, unknown>) => void): void {
  const cachePath = join(root, 'models-cache.json')
  const raw = JSON.parse(readFileSync(cachePath, 'utf8')) as { entries: Record<string, { meta: Record<string, unknown> }> }
  const [, row] = Object.entries(raw.entries).find(([p]) => basename(p) === partName)!
  edit(row.meta)
  writeFileSync(cachePath, JSON.stringify(raw))
}

test('a cached split part with no per-layer size (a stale native core) adds 0, never NaN', async () => {
  const root = tmpDir('turbollm-per-layer-')
  try {
    writeFileSync(join(root, 'm-00001-of-00002.gguf'), ggufFile([WEIGHTS], KVS))
    writeFileSync(join(root, 'm-00002-of-00002.gguf'), ggufFile([TABLE], KVS))
    await scanOnly(root)
    editCachedMeta(root, 'm-00002-of-00002.gguf', (meta) => { delete meta.perLayerEmbdBytes })
    assert.equal((await scanOnly(root)).perLayerEmbdBytes, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a part claiming more table than the model holds is clamped to the model size', async () => {
  const root = tmpDir('turbollm-per-layer-')
  try {
    writeFileSync(join(root, 'm-00001-of-00002.gguf'), ggufFile([WEIGHTS], KVS))
    writeFileSync(join(root, 'm-00002-of-00002.gguf'), ggufFile([TABLE], KVS))
    await scanOnly(root)
    editCachedMeta(root, 'm-00002-of-00002.gguf', (meta) => { meta.perLayerEmbdBytes = 1e15 })
    const model = await scanOnly(root)
    assert.equal(model.perLayerEmbdBytes, model.sizeBytes)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
