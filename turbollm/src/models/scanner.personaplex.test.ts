// PersonaPlex is recognised by its personaplex-config.json naming this exact GGUF, never by the file alone.
import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { ConfigStore } from '../config/config'
import { Scanner } from './scanner'
import { ggufFile } from '../test-support/gguf-file'
import { tmpDir } from '../test-support/tmp'

function scannerOver(t: TestContext): { library: string; scanner: Scanner } {
  const root = tmpDir('turbollm-personaplex-scan-')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const library = join(root, 'library')
  const data = join(root, 'data')
  mkdirSync(library)
  mkdirSync(data)
  const store = { dir: () => data, snapshot: () => ({ modelDirs: [library] }), read: () => ({ modelDirs: [library] }) }
  return { library, scanner: new Scanner(store as unknown as ConfigStore) }
}

const gguf = () => ggufFile([{ name: 'token_embd.weight', dims: [393_216], type: 0 }], [['general.architecture', 'llama']])

test('the GGUF named by personaplex-config.json is a PersonaPlex model', async (t) => {
  const { library, scanner } = scannerOver(t)
  const dir = join(library, 'personaplex')
  mkdirSync(dir)
  writeFileSync(join(dir, 'personaplex-7b-v1-q4_k.gguf'), gguf())
  writeFileSync(join(dir, 'personaplex-config.json'), JSON.stringify({ model_type: 'personaplex', moshi_name: 'personaplex-7b-v1-q4_k.gguf' }))
  await scanner.rescan()
  const [m] = scanner.list().models
  assert.equal(m.arch, 'personaplex')
  assert.match(m.name, /^PersonaPlex /)
})

test('a GGUF beside a config that names another file, a non-PersonaPlex config, or a broken config keeps its own arch', async (t) => {
  const { library, scanner } = scannerOver(t)
  const cases: Array<[string, string]> = [
    ['other', JSON.stringify({ model_type: 'personaplex', moshi_name: 'something-else.gguf' })],
    ['moshi', JSON.stringify({ model_type: 'moshi', moshi_name: 'model.gguf' })],
    ['broken', '{not json'],
  ]
  for (const [name, config] of cases) {
    const dir = join(library, name)
    mkdirSync(dir)
    writeFileSync(join(dir, 'model.gguf'), gguf())
    writeFileSync(join(dir, 'personaplex-config.json'), config)
  }
  await scanner.rescan()
  const models = scanner.list().models
  assert.equal(models.length, 3)
  for (const m of models) assert.equal(m.arch, 'llama')
})
