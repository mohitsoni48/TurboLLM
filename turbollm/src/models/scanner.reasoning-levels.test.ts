// A model's reasoning levels come from its chat template: the GGUF's tokenizer.chat_template KV, or a
// safetensors folder's chat_template.jinja.
import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { ConfigStore } from '../config/config'
import { mlxEntryFor, Scanner } from './scanner'
import { ggufFile } from '../test-support/gguf-file'
import { tmpDir } from '../test-support/tmp'

function stubStore(root: string): ConfigStore {
  return { dir: () => root, snapshot: () => ({ modelDirs: [root] }), read: () => ({ modelDirs: [root] }) } as unknown as ConfigStore
}

const TEMPLATE = "{% if reasoning_effort not in ('xhigh', 'medium', 'low') %}x{% endif %}{{ reasoning_effort|default('xhigh') }}"
const WEIGHTS = { name: 'token_embd.weight', dims: [393_216], type: 0 }

async function scanOnly(root: string) {
  const scanner = new Scanner(stubStore(root))
  await scanner.rescan()
  const [model] = scanner.list().models
  assert.ok(model, 'expected one model')
  return model
}

test('a GGUF with a reasoning chat template gets its levels', async () => {
  const root = tmpDir('turbollm-reasoning-')
  try {
    writeFileSync(join(root, 'm-Q8_0.gguf'), ggufFile([WEIGHTS], [['general.architecture', 'llama'], ['tokenizer.chat_template', TEMPLATE]]))
    const model = await scanOnly(root)
    assert.equal(model.reasoningEffort, true)
    assert.deepEqual(model.reasoningEfforts, ['xhigh', 'medium', 'low'])
    assert.equal(model.reasoningEffortDefault, 'xhigh')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a GGUF without reasoning_effort has no levels', async () => {
  const root = tmpDir('turbollm-reasoning-')
  try {
    writeFileSync(join(root, 'm-Q8_0.gguf'), ggufFile([WEIGHTS], [['general.architecture', 'llama'], ['tokenizer.chat_template', '{{ messages }}']]))
    const model = await scanOnly(root)
    assert.equal(model.reasoningEffort, false)
    assert.equal(model.reasoningEfforts, undefined)
    assert.equal(model.reasoningEffortDefault, undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a safetensors folder with chat_template.jinja gets its levels', async () => {
  const root = tmpDir('turbollm-reasoning-')
  try {
    writeFileSync(join(root, 'config.json'), JSON.stringify({ model_type: 'llama', num_hidden_layers: 1 }))
    writeFileSync(join(root, 'model.safetensors'), '')
    writeFileSync(join(root, 'chat_template.jinja'), TEMPLATE)
    const model = mlxEntryFor(root)
    assert.equal(model.reasoningEffort, true)
    assert.deepEqual(model.reasoningEfforts, ['xhigh', 'medium', 'low'])
    assert.equal(model.reasoningEffortDefault, 'xhigh')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

const GPT_OSS_TEMPLATE = '{% set reasoning_effort = "medium" %}{{ reasoning_effort }}'

test('a GGUF whose template names reasoning_effort without a level list keeps the control but has no levels', async () => {
  const root = tmpDir('turbollm-reasoning-')
  try {
    writeFileSync(join(root, 'm-Q8_0.gguf'), ggufFile([WEIGHTS], [['general.architecture', 'llama'], ['tokenizer.chat_template', GPT_OSS_TEMPLATE]]))
    const model = await scanOnly(root)
    assert.equal(model.reasoningEffort, true)
    assert.equal(model.reasoningEfforts, undefined)
    assert.equal(model.reasoningEffortDefault, undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a safetensors folder whose template names reasoning_effort without a level list has no levels', () => {
  const root = tmpDir('turbollm-reasoning-')
  try {
    writeFileSync(join(root, 'config.json'), JSON.stringify({ model_type: 'llama', num_hidden_layers: 1 }))
    writeFileSync(join(root, 'model.safetensors'), '')
    writeFileSync(join(root, 'chat_template.jinja'), GPT_OSS_TEMPLATE)
    const model = mlxEntryFor(root)
    assert.equal(model.reasoningEffort, true)
    assert.equal(model.reasoningEfforts, undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the cache keeps what the entry needs from the template, not the template text', async () => {
  const root = tmpDir('turbollm-reasoning-')
  try {
    writeFileSync(join(root, 'm-Q8_0.gguf'), ggufFile([WEIGHTS], [['general.architecture', 'llama'], ['tokenizer.chat_template', TEMPLATE]]))
    await scanOnly(root)
    const persisted = readFileSync(join(root, 'models-cache.json'), 'utf8')
    assert.ok(!persisted.includes('reasoning_effort'), 'the template text must not be persisted')
    const rows = Object.values((JSON.parse(persisted) as { entries: Record<string, { meta: { chatTemplate: string } }> }).entries)
    assert.ok(rows.length > 0 && rows.every((row) => row.meta.chatTemplate === ''))

    // A rescan answers from the cached read: a sentinel planted there is what the entry then shows.
    const cachePath = join(root, 'models-cache.json')
    const raw = JSON.parse(persisted) as { entries: Record<string, { reasoning: { levels: { efforts: string[] } } }> }
    for (const row of Object.values(raw.entries)) row.reasoning.levels.efforts = ['from-cache']
    writeFileSync(cachePath, JSON.stringify(raw))
    assert.deepEqual((await scanOnly(root)).reasoningEfforts, ['from-cache'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
