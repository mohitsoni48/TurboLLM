// Tests for fetch-engine-assets.mjs (no network: the downloader and extractor are injected):
//   node --test android/scripts/fetch-engine-assets.test.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { assertPinReady, destinationFor, parsePin, run, sha256Matches } from './fetch-engine-assets.mjs'

const COMMIT = '9dcf84e5ae2718947188b539aab8b9c2b15d3ba1'
const FORK_COMMIT = 'be51313fd97abf088805d267d345424a03095a9b'
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex')
const BYTES = Buffer.from('engine bytes')

const gpuPin = (overrides = {}) => ({
  repo: 'mohitsoni48/TurboLLM-Android-Llama',
  commit: COMMIT,
  patches: [],
  asset: { release: 'android-engine-9dcf84e5ae27', file: 'libllama_server_vk.so', sha256: sha(BYTES) },
  ...overrides,
})
const cpuPin = (overrides = {}) => ({
  repo: 'mohitsoni48/TurboLLM-Android-Llama',
  commit: COMMIT,
  patches: [],
  asset: {
    release: 'android-cpu-engine-9dcf84e5ae27',
    files: {
      'arm64-v8a': { file: 'llama-cpu-arm64-v8a.tar.gz', sha256: sha(BYTES) },
      x86_64: { file: 'llama-cpu-x86_64.tar.gz', sha256: sha(BYTES) },
    },
  },
  ...overrides,
})
const nullGpu = () => gpuPin({ asset: { release: 'android-engine-9dcf84e5ae27', file: 'libllama_server_vk.so', sha256: null } })

function harness({ downloadBytes = BYTES } = {}) {
  const calls = { downloads: [], writes: [], extracts: [], out: [] }
  return {
    calls,
    io: {
      download: async (request) => { calls.downloads.push(request); return downloadBytes },
      writeFile: (path, data) => calls.writes.push({ path, data }),
      extract: (buffer, dir) => calls.extracts.push({ buffer, dir }),
      print: (line) => calls.out.push(line),
    },
  }
}

const read = (file) => JSON.parse(readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8'))

test('committed pins parse and take the source from the TurboLLM fork with no patch files (ADR-498)', () => {
  for (const file of ['../engines/llama-vulkan/pin.json', '../engines/llama-cpu/pin.json']) {
    const pin = parsePin(read(file))
    assert.equal(pin.repo, 'mohitsoni48/TurboLLM-Android-Llama')
    assert.equal(pin.commit, FORK_COMMIT)
    assert.deepEqual(pin.patches, [])
  }
})

test('valid GPU and CPU pins parse', () => {
  assert.equal(parsePin(gpuPin()).asset.file, 'libllama_server_vk.so')
  assert.deepEqual(Object.keys(parsePin(cpuPin()).asset.files), ['arm64-v8a', 'x86_64'])
})

test('parsePin refuses a commit that is not 40 hex characters', () => {
  assert.throws(() => parsePin(gpuPin({ commit: '72d4bcd' })), /commit/)
  assert.throws(() => parsePin(gpuPin({ commit: COMMIT.toUpperCase() })), /commit/)
})

test('parsePin refuses a malformed sha256, a missing repo, and non-list patches', () => {
  assert.throws(() => parsePin(gpuPin({ asset: { release: 'r', file: 'f', sha256: 'abc' } })), /sha256/)
  assert.throws(() => parsePin(gpuPin({ repo: '' })), /repo/)
  assert.throws(() => parsePin(gpuPin({ patches: 'a.patch' })), /patches/)
})

test('assertPinReady passes a filled pin', () => {
  assert.doesNotThrow(() => assertPinReady(parsePin(gpuPin()), 'pin.json'))
  assert.doesNotThrow(() => assertPinReady(parsePin(cpuPin()), 'pin.json'))
})

test('assertPinReady names the pin file, release and file to restore when a sha256 is null', () => {
  assert.throws(() => assertPinReady(parsePin(nullGpu()), 'llama-vulkan/pin.json'), (error) => {
    assert.match(error.message, /llama-vulkan\/pin\.json/)
    assert.match(error.message, /asset\.sha256/)
    assert.match(error.message, /android-engine-9dcf84e5ae27/)
    assert.match(error.message, /libllama_server_vk\.so/)
    return true
  })
})

test('assertPinReady names a null commit and a null CPU per-ABI sha256', () => {
  assert.throws(() => assertPinReady(parsePin(gpuPin({ commit: null })), 'pin.json'), /commit/)
  const pin = cpuPin()
  pin.asset.files.x86_64.sha256 = null
  assert.throws(() => assertPinReady(parsePin(pin), 'pin.json'), /asset\.files\.x86_64\.sha256/)
})

test('sha256Matches compares case-insensitively and rejects a different digest', () => {
  assert.equal(sha256Matches(BYTES, sha(BYTES)), true)
  assert.equal(sha256Matches(BYTES, sha(BYTES).toUpperCase()), true)
  assert.equal(sha256Matches(BYTES, sha(Buffer.from('other'))), false)
  assert.equal(sha256Matches(BYTES, null), false)
})

test('destinationFor places the GPU .so and the CPU tarball contents per ABI', () => {
  assert.deepEqual(destinationFor(parsePin(gpuPin()), 'arm64-v8a', 'jni'), {
    kind: 'file', dir: join('jni', 'arm64-v8a'), path: join('jni', 'arm64-v8a', 'libllama_server_vk.so'),
  })
  assert.deepEqual(destinationFor(parsePin(cpuPin()), 'x86_64', 'jni'), {
    kind: 'archive', dir: join('jni', 'x86_64'),
  })
})

test('destinationFor refuses an ABI the pin has no asset for', () => {
  assert.throws(() => destinationFor(parsePin(gpuPin()), 'x86_64', 'jni'), /x86_64/)
})

test('run downloads, verifies and writes the GPU engine', async () => {
  const { io, calls } = harness()
  const result = await run({ pinPath: 'gpu.json', pin: gpuPin(), jniLibs: 'jni', abis: [], allowUnready: false }, io)
  assert.equal(result.exitCode, 0)
  assert.deepEqual(calls.downloads, [{ release: 'android-engine-9dcf84e5ae27', file: 'libllama_server_vk.so' }])
  assert.equal(calls.writes[0].path, join('jni', 'arm64-v8a', 'libllama_server_vk.so'))
  assert.ok(calls.out.includes('ready=true'))
})

test('run downloads and extracts the CPU tarball for each requested ABI', async () => {
  const { io, calls } = harness()
  const result = await run({ pinPath: 'cpu.json', pin: cpuPin(), jniLibs: 'jni', abis: ['arm64-v8a', 'x86_64'], allowUnready: false }, io)
  assert.equal(result.exitCode, 0)
  assert.deepEqual(calls.downloads.map((d) => d.file), ['llama-cpu-arm64-v8a.tar.gz', 'llama-cpu-x86_64.tar.gz'])
  assert.deepEqual(calls.extracts.map((e) => e.dir), [join('jni', 'arm64-v8a'), join('jni', 'x86_64')])
})

test('run fails on a sha256 mismatch', async () => {
  const { io, calls } = harness({ downloadBytes: Buffer.from('tampered') })
  await assert.rejects(run({ pinPath: 'gpu.json', pin: gpuPin(), jniLibs: 'jni', abis: [], allowUnready: false }, io), /sha256/)
  assert.equal(calls.writes.length, 0)
})

test('run fails on a sha256 mismatch even with --allow-unready', async () => {
  const { io } = harness({ downloadBytes: Buffer.from('tampered') })
  await assert.rejects(run({ pinPath: 'gpu.json', pin: gpuPin(), jniLibs: 'jni', abis: [], allowUnready: true }, io), /sha256/)
})

test('run on a null pin fails without --allow-unready and downloads nothing', async () => {
  const { io, calls } = harness()
  await assert.rejects(run({ pinPath: 'gpu.json', pin: nullGpu(), jniLibs: 'jni', abis: [], allowUnready: false }, io), /asset\.sha256/)
  assert.equal(calls.downloads.length, 0)
})

test('run with --allow-unready on a null pin prints ready=false and the notice, downloads nothing, exits 0', async () => {
  const { io, calls } = harness()
  const result = await run({ pinPath: 'llama-vulkan/pin.json', pin: nullGpu(), jniLibs: 'jni', abis: [], allowUnready: true }, io)
  assert.equal(result.exitCode, 0)
  assert.equal(calls.downloads.length, 0)
  assert.equal(calls.writes.length, 0)
  assert.deepEqual(calls.out, [
    '::notice::llama-vulkan/pin.json is not filled yet (asset.sha256 is null); building without this engine',
    'ready=false',
  ])
})
