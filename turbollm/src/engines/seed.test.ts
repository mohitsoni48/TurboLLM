// The first-run seed (seedDefaultEngines) installs and selects the default llama.cpp build once. It ran on every start
// that found no engine registered, so a user who had removed every engine (Disabled or Deleted the only one, or deleted
// a managed build's folder by hand, which the start unregisters) got the default build registered and selected again
// at the next start: the one left on disk, or a fresh download of several hundred MB. The next automatic load then ran
// on an engine the user never selected.
// The seed here runs for real (TURBOLLM_SEED_BACKEND=cpu), against a llama.cpp folder already provisioned on disk whose
// llama-server is a shell-script stand-in, so nothing is downloaded. POSIX only.
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { ConfigStore, defaultConfig, type Engine } from '../config/config'
import type { SysInfo } from '../sysinfo/sysinfo'
import { LLAMA_BUILD, fallbackChain, recommendBackendId } from './download'
import { ProvisionState } from './provision-state'
import { Registry } from './registry'
import { seedBackendId, seedChoiceLine, seedDefaultEngines } from './seed'
import { tmpDir } from '../test-support/tmp'

const posixOnly = process.platform === 'win32' && 'uses a shell-script stand-in for llama-server'
const WORKS = '#!/bin/sh\necho "version: 9608 (0123abc)"\n'
const FAILS = '#!/bin/sh\necho "libcuda.so.1: cannot open shared object file" >&2\nexit 127\n'

let savedBackend: string | undefined
beforeEach(() => {
  savedBackend = process.env.TURBOLLM_SEED_BACKEND
  process.env.TURBOLLM_SEED_BACKEND = 'cpu'
})
afterEach(() => {
  if (savedBackend === undefined) delete process.env.TURBOLLM_SEED_BACKEND
  else process.env.TURBOLLM_SEED_BACKEND = savedBackend
})

const NVIDIA_BOX: SysInfo = {
  os: 'test', cpu: '', cores: 8, ramMB: 32_000, gpus: [{ name: 'RTX', vramMb: 16_000, vendor: 'nvidia' }],
}

// The web banner retries a failed first-run seed with the build the seed itself tries first, and not the last fallback
// the failure names.
test('the seed tries the backend recommended for the hardware first, unless TURBOLLM_SEED_BACKEND names a real one', () => {
  const recommended = recommendBackendId('nvidia', true)
  delete process.env.TURBOLLM_SEED_BACKEND
  assert.equal(seedBackendId(NVIDIA_BOX), recommended)
  assert.match(seedChoiceLine(NVIDIA_BOX), /detected GPU vendor=nvidia \(RTX\)/)

  process.env.TURBOLLM_SEED_BACKEND = 'cpu'
  assert.equal(seedBackendId(NVIDIA_BOX), 'cpu')
  assert.match(seedChoiceLine(NVIDIA_BOX), /TURBOLLM_SEED_BACKEND=cpu → backend cpu \(skipping live GPU detection\)/)
})

// #457: a Quadro P620 (compute capability 6.1) was seeded with the CUDA 13 build, which has no kernels for it.
test('the seed gives an NVIDIA GPU older than Turing Vulkan, not the CUDA 13 build', { skip: process.platform === 'darwin' && 'no NVIDIA builds on macOS' }, () => {
  delete process.env.TURBOLLM_SEED_BACKEND
  const box = (...caps: number[]): SysInfo => ({ ...NVIDIA_BOX, gpus: caps.map((computeCap) => ({ name: 'GPU', vramMb: 4096, vendor: 'nvidia', computeCap })) })
  assert.equal(seedBackendId(box(6.1)), 'vulkan')
  assert.equal(seedBackendId(box(12, 6.1)), 'vulkan', 'one old card beside a new one')
  assert.equal(seedBackendId(box(7.5)), recommendBackendId('nvidia', true), 'Turing keeps the usual choice')
})

test('an unknown TURBOLLM_SEED_BACKEND is ignored, and the log says so instead of claiming it was used', () => {
  process.env.TURBOLLM_SEED_BACKEND = 'cuda12'
  assert.equal(seedBackendId(NVIDIA_BOX), recommendBackendId('nvidia', true))
  const line = seedChoiceLine(NVIDIA_BOX)
  assert.match(line, /ignoring TURBOLLM_SEED_BACKEND=cuda12/)
  assert.match(line, /detected GPU vendor=nvidia/)
  assert.doesNotMatch(line, /skipping live GPU detection/)
})

/** Every backend the cpu seed tries, provisioned on disk with `server` as its llama-server: the seed takes such a
 *  folder as it is (provisionBackend), so no download is attempted. */
function provision(enginesRoot: string, server: string): void {
  for (const backend of fallbackChain('cpu')) {
    const dir = join(enginesRoot, `llama.cpp-${LLAMA_BUILD}-${backend.id}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'llama-server'), server)
    chmodSync(join(dir, 'llama-server'), 0o755)
    writeFileSync(join(dir, '.turbollm-provisioned'), '{}')
  }
}

/** A daemon start: the config loaded from disk, and the seed run against it (cli.ts). */
async function boot(path: string): Promise<{ store: ConfigStore; registry: Registry }> {
  const store = ConfigStore.load(path)
  const registry = new Registry(store)
  await seedDefaultEngines(registry, join(store.dir(), 'engines'), new ProvisionState(), store)
  return { store, registry }
}

const SEEDED = `llama.cpp ${LLAMA_BUILD} (cpu)`

test('after the user removes every engine, the next start does not install the default build again', { skip: posixOnly }, async () => {
  const path = join(tmpDir('tllm-seed-'), 'config.json')
  provision(join(path, '..', 'engines'), WORKS)
  const first = await boot(path)
  const seeded = first.registry.active()
  assert.equal(seeded?.name, SEEDED, 'a first run installs and selects the default build, as before')

  first.registry.remove(seeded!.id) // the user Disables it
  const next = await boot(path)
  assert.deepEqual(next.registry.list().engines, [], 'nothing is registered for the user')
  assert.equal(next.registry.active(), undefined, 'and nothing is selected')
})

test('a config that already has an engine or a custom engine source is never seeded again once it has none', { skip: posixOnly }, async () => {
  for (const setUp of ['engine', 'custom source'] as const) {
    const path = join(tmpDir('tllm-seed-'), 'config.json')
    provision(join(path, '..', 'engines'), WORKS)
    // A config.json from before the seed was recorded: KoboldCpp registered and selected (or only a Disabled custom
    // build remembered), nothing on record about the seed.
    const cfg = defaultConfig() as unknown as Record<string, unknown>
    delete cfg.defaultEngineSeeded
    const kobold: Engine = {
      id: 'kobold', name: 'KoboldCpp', binPath: '/opt/koboldcpp/koboldcpp', kind: 'koboldcpp', version: '1.0',
      capabilities: { kvTypes: [], flags: [] }, addedAt: '',
    }
    if (setUp === 'engine') Object.assign(cfg, { engines: [kobold], activeEngineId: 'kobold' })
    else cfg.customEngineSources = [{ name: 'Fork', binPath: '/opt/fork/llama-server', kind: 'llama-server', addedAt: '' }]
    writeFileSync(path, JSON.stringify(cfg))

    const upgraded = await boot(path)
    assert.deepEqual(upgraded.registry.list().engines.map((e) => e.id), setUp === 'engine' ? ['kobold'] : [], setUp)
    if (setUp === 'engine') upgraded.registry.remove('kobold')
    const next = await boot(path)
    assert.deepEqual(next.registry.list().engines, [], `${setUp}: no default build is installed for the user`)
    assert.equal(next.registry.active(), undefined, setUp)
  }
})

// The dynamic loader's own words on a clean Ubuntu 24.04 server image (no libgomp1), for the build TurboLLM downloads.
const linuxOnly = process.platform !== 'linux' && 'reads a Linux loader message'
const NO_LIBGOMP =
  '#!/bin/sh\necho "llama-server: error while loading shared libraries: libgomp.so.1: cannot open shared object file: No such file or directory" >&2\nexit 127\n'

/** One seed run against `server` on every backend, with its provision state kept for inspection. */
async function seedWith(server: string): Promise<{ registry: Registry; state: ProvisionState }> {
  const path = join(tmpDir('tllm-seed-'), 'config.json')
  provision(join(path, '..', 'engines'), server)
  const store = ConfigStore.load(path)
  const registry = new Registry(store)
  const state = new ProvisionState()
  await seedDefaultEngines(registry, join(store.dir(), 'engines'), state, store)
  return { registry, state }
}

test('a library every build needs stops the seed at the first build, and the status says what to install', { skip: linuxOnly }, async () => {
  const { registry, state } = await seedWith(NO_LIBGOMP)
  assert.deepEqual(registry.list().engines, [])
  assert.equal(state.startCount(), 1, 'the next build is not tried: it needs libgomp too, so it would only cost a download')
  const error = state.get().error ?? ''
  assert.match(error, /missing libgomp\.so\.1/)
  assert.match(error, /restart TurboLLM, or install the engine again/)
  assert.doesNotMatch(error, /Could not download/, 'the download worked; the host is what is missing')
})

test('a missing GPU runtime is that build\'s own problem: the seed still tries the next one', { skip: linuxOnly }, async () => {
  const { registry, state } = await seedWith(FAILS) // libcuda.so.1 missing
  assert.deepEqual(registry.list().engines, [])
  assert.equal(state.startCount(), fallbackChain('cpu').length, 'every build in the chain is tried, as before')
  assert.match(state.get().error ?? '', /libcuda\.so\.1/)
})

test('a first run whose seed fails tries again at the next start', { skip: posixOnly }, async () => {
  const path = join(tmpDir('tllm-seed-'), 'config.json')
  const enginesRoot = join(path, '..', 'engines')
  provision(enginesRoot, FAILS) // offline, or no build that runs here
  const first = await boot(path)
  assert.deepEqual(first.registry.list().engines, [])

  provision(enginesRoot, WORKS)
  const next = await boot(path)
  assert.equal(next.registry.active()?.name, SEEDED, 'the next start seeds the default build')
})
