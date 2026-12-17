// moshi.cpp (kind 'moshi-cpp') beside the other engines: the compat rule, how it is launched, and that adding it left
// text chat on every other engine as it was.
import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Engine } from '../config/config'
import { audioReplyRuntimeFor } from './audio-reply'
import { moshiRuntime } from './audio-reply/moshi'
import { modelIncompatibility } from './compat'
import { engineCommand, type StartOpts } from './manager'
import { missingMoshiTools, moshiServerScript } from './moshi'
import type { BuildPrereqs } from './build-prereqs'
import { tmpDir } from '../test-support/tmp'

const PERSONAPLEX = { format: 'gguf', audio: false, arch: 'personaplex' } as const
const PLAIN_GGUF = { format: 'gguf', audio: false, arch: 'llama' } as const
const LAYA = { format: 'mlx' as const, audio: false, laya: { checkpoints: ['english'] } }

test('compat: moshi.cpp loads PersonaPlex and nothing else', () => {
  assert.equal(modelIncompatibility({ kind: 'moshi-cpp' }, PERSONAPLEX), null)
  assert.deepEqual(modelIncompatibility({ kind: 'moshi-cpp' }, PLAIN_GGUF), {
    code: 'format', label: 'moshi.cpp reads PersonaPlex models.', message: 'moshi.cpp reads PersonaPlex models.',
  })
})

for (const kind of ['llama-server', 'koboldcpp', 'llamafile', 'vllm', 'mlx']) {
  test(`compat: a PersonaPlex model on ${kind} needs moshi.cpp`, () => {
    assert.equal(modelIncompatibility({ kind }, PERSONAPLEX)?.message, 'This PersonaPlex model requires moshi.cpp.')
  })
}

test('compat: a Laya model on moshi.cpp keeps the Laya message', () => {
  assert.equal(modelIncompatibility({ kind: 'moshi-cpp' }, LAYA)?.code, 'needs_laya')
})

test('compat: the old kind name "moshi" is not treated as moshi.cpp', () => {
  assert.equal(modelIncompatibility({ kind: 'moshi' }, PERSONAPLEX)?.message, 'This PersonaPlex model requires moshi.cpp.')
})

test('engineCommand: moshi.cpp runs the packaged supervisor with the worker and its recorded device', () => {
  const root = tmpDir('turbollm-moshi-cmd-')
  try {
    const dir = join(root, 'engines', 'moshi', 'commit')
    mkdirSync(dir, { recursive: true })
    const bin = join(dir, 'moshi-worker')
    writeFileSync(join(dir, 'device'), 'CUDA0\n')
    const engine = { id: 'm', kind: 'moshi-cpp', binPath: bin, capabilities: { flags: [], kvTypes: [] } } as unknown as Engine
    const opts = { engine, modelPath: '/models/personaplex.gguf', extraArgs: [] } as unknown as StartOpts
    assert.deepEqual(engineCommand(opts, 7001), {
      cmd: process.execPath,
      args: [moshiServerScript, '7001', '/models/personaplex.gguf', bin, 'CUDA0'],
    })
    // Not a copy beside the binary, which an app update would leave stale.
    assert.ok(!moshiServerScript.startsWith(dir))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('text chat on other engines is unchanged: no engine but moshi.cpp gets the PersonaPlex runtime or supervisor', () => {
  assert.equal(audioReplyRuntimeFor('moshi-cpp'), moshiRuntime)
  assert.equal(audioReplyRuntimeFor('moshi'), null)
  assert.notEqual(audioReplyRuntimeFor('llama-server'), moshiRuntime)
  for (const kind of ['koboldcpp', 'llamafile', 'vllm', 'sglang', 'mlx', 'laya', undefined]) assert.equal(audioReplyRuntimeFor(kind), null)
  const engine = { id: 'l', kind: 'llama-server', binPath: '/bin/llama-server', capabilities: { flags: [], kvTypes: [] } } as unknown as Engine
  const { cmd, args } = engineCommand({ engine, modelPath: '/models/a.gguf', extraArgs: [] } as unknown as StartOpts, 8080)
  assert.equal(cmd, '/bin/llama-server')
  assert.ok(!args.includes(moshiServerScript))
  assert.equal(modelIncompatibility({ kind: 'llama-server' }, PLAIN_GGUF), null)
})

test('install preflight names a missing CMake or compiler, and trusts the CMake Visual Studio bundles', () => {
  const host = (os: BuildPrereqs['os'], tools: Array<[BuildPrereqs['tools'][number]['id'], boolean]>): BuildPrereqs => ({
    supported: true, os, packageManager: null, tools: tools.map(([id, found]) => ({ id, name: id, found, installUrl: '' })),
  })
  assert.deepEqual(missingMoshiTools(host('linux', [['git', true], ['cmake', true], ['cuda', false], ['gcc', true]]), false), [])
  assert.deepEqual(missingMoshiTools(host('linux', [['cmake', false], ['gcc', false]]), false), ['CMake 3.24 or newer', 'a C++ compiler (gcc or clang)'])
  assert.deepEqual(missingMoshiTools(host('windows', [['cmake', false], ['msvc', true]]), true), [])
  assert.deepEqual(missingMoshiTools(host('windows', [['cmake', true], ['msvc', false]]), false), ['Visual Studio Build Tools with the C++ workload'])
  assert.deepEqual(missingMoshiTools({ supported: false, os: 'other', tools: [], packageManager: null }, false), [])
})
