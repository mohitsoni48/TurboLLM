import assert from 'node:assert/strict'
import { mkdirSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { defaultConfig, type ConfigStore } from '../config/config'
import type { SttModel, SttStatus } from '../contract/voice'
import type { SttGpuMemoryReading } from '../sysinfo/gpu-memory'
import type { SysInfo } from '../sysinfo/sysinfo'
import { tmpDir } from '../test-support/tmp'
import { VoiceError, VoiceService, activeModel, type VoiceServiceDeps } from './voice-service'
import {
  ANDROID_WHISPER_SERVER, ANDROID_WHISPER_SERVER_GPU, WHISPER_BUILD, whisperGpuServerDir, whisperModelsDir, whisperServerDir, type ResolvedWhisperServer,
} from './whisper-binary'
import { WHISPER_MODELS } from './whisper-catalog'
import {
  WhisperStartCancelled, WhisperStartError, parseWhisperDevice, sameLaunch, whisperServerArgs, type WhisperLaunch, type WhisperServer,
} from './whisper-server'

const BIN = '/opt/whisper/whisper-server'
const NO_GPU: SysInfo = { os: 'linux/x64', cpu: 'test', cores: 8, ramMB: 32000, gpus: [] }
const NVIDIA: SysInfo = { ...NO_GPU, os: 'win32/x64', gpus: [{ name: 'NVIDIA GeForce RTX 5070 Ti', vramMb: 16303, vendor: 'nvidia' }] }
const AMD: SysInfo = { ...NO_GPU, os: 'win32/x64', gpus: [{ name: 'Radeon', vramMb: 16000, vendor: 'amd' }] }
const UNKNOWN_MEMORY: SttGpuMemoryReading = { memory: null, freeVramMb: null }
const FOUND: ResolvedWhisperServer = { ok: true, path: BIN, source: 'system', version: '' }
const GPU_BIN = '/data/whisper/server-gpu/whisper-server'
const MANAGED_PAIR: ResolvedWhisperServer = { ok: true, path: BIN, source: 'managed', version: 'b1', gpuPath: GPU_BIN }
const PORT = 5555

function deferred<T = void>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

async function waitFor(what: string, cond: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms
  while (!cond()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

/** The part of WhisperServer that VoiceService calls. `use` runs the work against a fixed port, as the real one does. */
function fakeServer(over: { launch?: WhisperLaunch | null; useError?: Error } = {}) {
  const calls: string[] = []
  const launches: WhisperLaunch[] = []
  const server = {
    state: () => 'stopped' as const,
    error: () => null,
    launch: () => over.launch ?? null,
    device: () => null,
    whenIdle: async () => {},
    async use<T>(launch: WhisperLaunch, work: (port: number) => Promise<T>): Promise<T> {
      calls.push('use')
      launches.push(launch)
      if (over.useError) throw over.useError
      return work(PORT)
    },
    async stop() { calls.push('stop') },
    async shutdown() { calls.push('shutdown') },
  }
  return { server: server as unknown as WhisperServer, calls, launches }
}

interface Rig {
  service: VoiceService
  cfg: ReturnType<typeof defaultConfig>
  dir: string
  modelsDir: string
  calls: string[]
  launches: WhisperLaunch[]
}

function rig(deps: Partial<VoiceServiceDeps> = {}, server = fakeServer()): Rig {
  const dir = tmpDir('tllm-voice-')
  const cfg = defaultConfig()
  const store = {
    read: () => cfg,
    update: (fn: (c: typeof cfg) => void) => fn(cfg),
    dir: () => dir,
  } as unknown as ConfigStore
  const service = new VoiceService({ store, server: server.server, resolve: () => FOUND, platform: 'linux', arch: 'x64', env: {},
    // Not this machine's CPU or GPU: the launches asserted below must not depend on its cores or its VRAM.
    perfCores: () => undefined, sys: () => NO_GPU, readMemory: async () => UNKNOWN_MEMORY, warmupServer: fakeServer().server, ...deps })
  return { service, cfg, dir, modelsDir: whisperModelsDir(dir), calls: server.calls, launches: server.launches }
}

function installModel(r: Rig, file: string, bytes = 'x'): void {
  mkdirSync(r.modelsDir, { recursive: true })
  writeFileSync(join(r.modelsDir, file), bytes)
}

/** A rig with a server, base installed and chosen, and a fetch that records the form it was sent and answers `answer`. */
function transcribeRig(answer: () => Response = () => Response.json({ text: ' hello' })) {
  const sent: { url: string; form: FormData; method?: string }[] = []
  const r = rig({
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({ url, form: init.body as FormData, method: init.method })
      return answer()
    }) as unknown as typeof fetch,
  })
  installModel(r, 'ggml-base.bin')
  r.cfg.speechToText.model = 'base'
  return { ...r, sent }
}

const AUDIO = new Blob(['RIFF'], { type: 'audio/wav' })

// ── status ──

test('status on an empty data dir: not available, no server, no model, every catalog model listed and not installed', () => {
  const { service } = rig({ resolve: () => ({ ok: false, reason: 'none' }) })
  const { stt } = service.status()
  assert.equal(stt.available, false)
  assert.equal(stt.server.source, null)
  assert.equal(stt.server.version, '')
  assert.equal(stt.server.customMissing, false)
  assert.equal(stt.server.installing, null)
  assert.equal(stt.server.installError, null)
  assert.equal(stt.model, '')
  assert.deepEqual(stt.models.map((m) => m.id), WHISPER_MODELS.map((m) => m.id))
  assert.ok(stt.models.every((m) => !m.installed && !m.custom))
  assert.equal(stt.models.filter((m) => m.recommended).length, 1)
  assert.equal(stt.downloading, null)
  assert.equal(stt.downloadError, null)
  assert.equal(stt.error, null)
  assert.equal(stt.state, 'stopped')
})

test('status carries the speech-to-text device fields', () => {
  const r = rig()
  installModel(r, 'ggml-base.bin')
  r.cfg.speechToText.model = 'base'
  const { stt } = r.service.status()
  assert.deepEqual(stt.modelFor, { dictation: 'base', conversation: 'base' })
  assert.equal(stt.runningOn, null)
  assert.deepEqual(stt.nextDevice, { device: 'cpu', reason: 'gpu_off', freeVramMb: null, needMb: 650 + 256, memory: null })
  assert.deepEqual(stt.server.gpuBuild, { state: 'none', backend: null, sizeBytes: null, installing: null, installError: null })
  assert.equal(typeof stt.conversationLightModel, 'string')
  assert.ok(stt.models.every((m) => typeof m.vramMb === 'number'))
})

test('the status can name any GPU backend and whether the GPU shares system memory, and stays neutral before a start', () => {
  const sharedVulkan = { device: 'gpu', name: 'Vulkan0', backend: 'vulkan', memory: 'shared' } satisfies NonNullable<SttStatus['runningOn']>
  const nextOnShared = { device: 'gpu', reason: 'ok', freeVramMb: null, needMb: 906, memory: 'shared' } satisfies NonNullable<SttStatus['nextDevice']>
  const builtFor: SttStatus['server']['gpuBuild']['backend'] = 'metal'
  assert.deepEqual([sharedVulkan.backend, nextOnShared.memory, builtFor], ['vulkan', 'shared', 'metal'])
  const { stt } = rig().service.status()
  assert.equal(stt.runningOn, null)
  assert.equal(stt.nextDevice, null)
  assert.equal(stt.server.gpuBuild.backend, null)
})

test('status says no GPU warm-up is running until one is', () => {
  assert.equal(rig().service.status().stt.gpuWarmup, null)
  const running = { model: 'base.en', backend: 'cuda' } satisfies NonNullable<SttStatus['gpuWarmup']>
  assert.equal(running.backend, 'cuda')
})

test('status models carry their GPU memory: the catalog figure, or the file size plus 400 MiB for an unlisted file', () => {
  const r = rig()
  installModel(r, 'ggml-mine.bin', 'x'.repeat(2 ** 20))
  const { models } = r.service.status().stt
  assert.equal(models.find((m) => m.id === 'base.en')?.vramMb, 650)
  assert.equal(models.find((m) => m.id === 'large-v3-turbo')?.vramMb, 3200)
  assert.equal(models.find((m) => m.id === 'ggml-mine.bin')?.vramMb, 401)
})

test('status names the light model Automatic uses for a voice conversation, installed or not', () => {
  const r = rig()
  r.cfg.speechToText.language = 'en'
  assert.equal(r.service.status().stt.conversationLightModel, 'base.en')
  r.cfg.speechToText.language = 'auto'
  assert.equal(r.service.status().stt.conversationLightModel, 'base')
  installModel(r, 'ggml-base.bin')
  assert.equal(r.service.status().stt.conversationLightModel, 'base')
})

test('status installable and hint follow the platform', () => {
  for (const [platform, arch, installable, hint] of [
    ['linux', 'x64', true, null], ['win32', 'arm64', true, null], ['darwin', 'arm64', false, 'homebrew'], ['freebsd', 'x64', false, 'build'],
  ] as const) {
    const { service } = rig({ platform, arch })
    const { server } = service.status().stt
    assert.equal(server.installable, installable, platform)
    assert.equal(server.hint, hint, platform)
  }
  const android = rig({ platform: 'android', arch: 'arm64', env: { TURBOLLM_ANDROID_NATIVE_LIB_DIR: '/lib' } })
  assert.equal(android.service.status().stt.server.hint, 'android')
  assert.equal(android.service.status().stt.server.installable, false)
})

test('status reports a found server with its source and version, and is available once a model is installed', () => {
  const r = rig({ resolve: () => ({ ok: true, path: BIN, source: 'managed', version: 'b1' }) })
  assert.equal(r.service.status().stt.available, false, 'a server alone is not enough')
  installModel(r, 'ggml-tiny.bin')
  const { stt } = r.service.status()
  assert.equal(stt.available, true)
  assert.equal(r.service.available(), true)
  assert.deepEqual([stt.server.source, stt.server.version], ['managed', 'b1'])
})

test('status flags a saved server path that has no file', () => {
  const r = rig({ resolve: () => ({ ok: false, reason: 'custom_missing' }) })
  const { stt } = r.service.status()
  assert.equal(stt.server.customMissing, true)
  assert.equal(stt.server.source, null)
  assert.equal(stt.available, false)
})

test('status carries no file path of the server or the models', () => {
  const r = rig()
  installModel(r, 'ggml-base.bin')
  assert.ok(!JSON.stringify(r.service.status()).includes(r.dir))
  assert.ok(!JSON.stringify(r.service.status()).includes(BIN))
})

test('a ggml file in the models folder that the catalog does not list is shown as custom with its size on disk', () => {
  const r = rig()
  installModel(r, 'ggml-mine.en.bin', '12345')
  installModel(r, 'ggml-zzz.bin', '1')
  installModel(r, 'ggml-base.bin')
  installModel(r, 'notes.txt', 'not a model')
  installModel(r, 'model.bin', 'not ggml-named')
  mkdirSync(join(r.modelsDir, 'ggml-folder.bin'))
  const { models } = r.service.status().stt
  const custom = models.filter((m) => m.custom)
  assert.deepEqual(custom.map((m) => m.id), ['ggml-mine.en.bin', 'ggml-zzz.bin'])
  assert.deepEqual(custom[0], { id: 'ggml-mine.en.bin', label: 'ggml-mine.en.bin', sizeBytes: 5, multilingual: false, note: '', installed: true, custom: true, vramMb: 401 })
  assert.equal(custom[1].multilingual, true)
  assert.equal(models.find((m) => m.id === 'base')?.installed, true)
  assert.equal(models.filter((m) => m.id === 'base' || m.id === 'ggml-base.bin').length, 1, 'a catalog file is not listed twice')
})

// ── activeModel ──

const model = (id: string, installed: boolean): SttModel => ({ id, label: id, sizeBytes: 1, multilingual: true, note: '', installed, vramMb: 0 })

test('activeModel: the saved model when it is installed, else the first installed one, else empty', () => {
  const list = [model('a', false), model('b', true), model('c', true)]
  assert.equal(activeModel(list, 'c'), 'c')
  assert.equal(activeModel(list, 'a'), 'b', 'saved but not installed falls back')
  assert.equal(activeModel(list, 'gone'), 'b')
  assert.equal(activeModel(list, ''), 'b')
  assert.equal(activeModel([model('a', false)], 'a'), '')
  assert.equal(activeModel([], ''), '')
})

test('status model follows a saved choice whose file was deleted by hand to another installed model', () => {
  const r = rig()
  installModel(r, 'ggml-small.bin')
  r.cfg.speechToText.model = 'base'
  assert.equal(r.service.status().stt.model, 'small')
})

// ── model download ──

function downloadRig(download: VoiceServiceDeps['download']) {
  const calls: { url: string; dest: string; sha256?: string }[] = []
  const r = rig({
    download: async (url, dest, onProgress, signal, f, opts) => {
      calls.push({ url, dest, sha256: opts?.expectedSha256 })
      await download!(url, dest, onProgress, signal, f, opts)
    },
  })
  return { ...r, downloads: calls }
}

test('a model download shows as downloading in flight, then installs and becomes the chosen model', async () => {
  const gate = deferred()
  const r = downloadRig(async (_url, dest, onProgress) => {
    onProgress?.({ phase: 'downloading', pct: 0.5 })
    await gate.promise
    writeFileSync(dest, 'weights')
  })
  r.service.startModelDownload('base')
  assert.deepEqual(r.service.status().stt.downloading, { model: 'base', phase: 'downloading', pct: 0.5 })
  assert.equal(r.service.status().stt.models.find((m) => m.id === 'base')?.installed, false)

  gate.resolve()
  await waitFor('the download to finish', () => r.service.status().stt.downloading === null)
  const { stt } = r.service.status()
  assert.equal(stt.models.find((m) => m.id === 'base')?.installed, true)
  assert.equal(r.cfg.speechToText.model, 'base')
  assert.equal(stt.model, 'base')
  assert.equal(stt.downloadError, null)
  assert.equal(r.downloads.length, 1)
  assert.equal(r.downloads[0].url, 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin')
  assert.equal(r.downloads[0].dest, join(r.modelsDir, 'ggml-base.bin'))
  assert.equal(r.downloads[0].sha256, WHISPER_MODELS.find((m) => m.id === 'base')!.sha256)
})

test('a model download honours TURBOLLM_HF_BASE, trailing slash or not', async () => {
  const dir = tmpDir('tllm-voice-')
  const urls: string[] = []
  const cfg = defaultConfig()
  const store = { read: () => cfg, update: (fn: (c: typeof cfg) => void) => fn(cfg), dir: () => dir } as unknown as ConfigStore
  const service = new VoiceService({
    store, server: fakeServer().server, resolve: () => FOUND, env: { TURBOLLM_HF_BASE: 'http://hf.test:9/' },
    download: async (url, dest) => { urls.push(url); writeFileSync(dest, 'w') },
  })
  service.startModelDownload('tiny')
  await waitFor('the download to finish', () => service.status().stt.downloading === null)
  assert.deepEqual(urls, ['http://hf.test:9/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin'])
})

test('a finished download does not replace a model that is already installed and chosen', async () => {
  const r = downloadRig(async (_u, dest) => { writeFileSync(dest, 'w') })
  installModel(r, 'ggml-tiny.bin')
  r.cfg.speechToText.model = 'tiny'
  r.service.startModelDownload('base')
  await waitFor('the download to finish', () => r.service.status().stt.downloading === null)
  assert.equal(r.cfg.speechToText.model, 'tiny')
  assert.equal(r.service.status().stt.models.find((m) => m.id === 'base')?.installed, true)
})

test('a finished download replaces a saved choice whose file is gone', async () => {
  const r = downloadRig(async (_u, dest) => { writeFileSync(dest, 'w') })
  r.cfg.speechToText.model = 'small'
  r.service.startModelDownload('base')
  await waitFor('the download to finish', () => r.service.status().stt.downloading === null)
  assert.equal(r.cfg.speechToText.model, 'base')
})

test('downloading the light model over Automatic dictation keeps dictation on the model it used', async () => {
  const r = downloadRig(async (_u, dest) => { writeFileSync(dest, 'w') })
  installModel(r, 'ggml-large-v3-turbo-q5_0.bin')
  r.cfg.speechToText.model = ''
  r.service.startModelDownload('base.en')
  await waitFor('the download to finish', () => r.service.status().stt.downloading === null)
  assert.equal(r.cfg.speechToText.model, 'large-v3-turbo-q5_0')
  assert.equal(r.service.status().stt.model, 'large-v3-turbo-q5_0')
  assert.equal(r.cfg.speechToText.conversationModel, '', 'a download never touches the conversation model')
})

test('downloading a model next to a chosen, installed one leaves the choice alone', async () => {
  const r = downloadRig(async (_u, dest) => { writeFileSync(dest, 'w') })
  installModel(r, 'ggml-large-v3-turbo-q5_0.bin')
  r.cfg.speechToText.model = 'large-v3-turbo-q5_0'
  r.service.startModelDownload('base')
  await waitFor('the download to finish', () => r.service.status().stt.downloading === null)
  assert.equal(r.cfg.speechToText.model, 'large-v3-turbo-q5_0')
})

test('a download that fails or is cancelled changes no model choice', async () => {
  for (const ending of ['fails', 'cancelled'] as const) {
    const gate = deferred()
    const r = downloadRig(async (_u, _dest, _p, signal) => {
      signal?.addEventListener('abort', () => gate.reject(new DOMException('aborted', 'AbortError')))
      if (ending === 'fails') gate.reject(new Error('disk full'))
      await gate.promise
    })
    installModel(r, 'ggml-large-v3-turbo-q5_0.bin')
    r.cfg.speechToText.model = ''
    r.service.startModelDownload('base.en')
    if (ending === 'cancelled') r.service.cancelModelDownload()
    await waitFor('the download to end', () => r.service.status().stt.downloading === null)
    assert.equal(r.cfg.speechToText.model, '', ending)
  }
})

test('starting a download of an unknown model is a 404', () => {
  const r = rig()
  assert.throws(() => r.service.startModelDownload('nope'), (e: unknown) => e instanceof VoiceError && e.status === 404 && e.code === 'not_found')
})

test('a second, different model while one downloads is a 409, and the same id again is a no-op', async () => {
  const gate = deferred()
  const r = downloadRig(async (_u, dest) => { await gate.promise; writeFileSync(dest, 'w') })
  try {
    r.service.startModelDownload('base')
    r.service.startModelDownload('base')
    assert.throws(() => r.service.startModelDownload('tiny'), (e: unknown) => e instanceof VoiceError && e.status === 409 && e.code === 'download_in_progress')
    assert.equal(r.downloads.length, 1)
  } finally {
    gate.resolve()
    await waitFor('the download to finish', () => r.service.status().stt.downloading === null)
  }
})

test('downloading a model that is already installed does nothing', () => {
  const r = downloadRig(async () => { assert.fail('no download expected') })
  installModel(r, 'ggml-base.bin')
  r.service.startModelDownload('base')
  assert.equal(r.service.status().stt.downloading, null)
  assert.equal(r.downloads.length, 0)
})

test('cancelModelDownload aborts the download and records no downloadError', async () => {
  let seen: AbortSignal | undefined
  const r = downloadRig((_u, _dest, _p, signal) => new Promise<void>((_, reject) => {
    seen = signal
    signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
  }))
  assert.equal(r.service.cancelModelDownload(), false, 'nothing to cancel')
  r.service.startModelDownload('base')
  assert.equal(r.service.cancelModelDownload(), true)
  assert.equal(seen?.aborted, true)
  await waitFor('the download to end', () => r.service.status().stt.downloading === null)
  assert.equal(r.service.status().stt.downloadError, null)
  assert.equal(r.cfg.speechToText.model, '')
})

test('a failing download records downloadError with the model id, and the next download clears it', async () => {
  let fail = true
  const r = downloadRig(async (_u, dest) => {
    if (fail) throw new Error('sha256 mismatch')
    writeFileSync(dest, 'w')
  })
  r.service.startModelDownload('base')
  await waitFor('the download to fail', () => r.service.status().stt.downloading === null)
  assert.deepEqual(r.service.status().stt.downloadError, { model: 'base', message: 'sha256 mismatch' })
  assert.equal(r.cfg.speechToText.model, '')

  fail = false
  r.service.startModelDownload('base')
  assert.equal(r.service.status().stt.downloadError, null)
  await waitFor('the download to finish', () => r.service.status().stt.downloading === null)
  assert.equal(r.service.status().stt.downloadError, null)
})

// ── deleteModel ──

test('deleteModel removes the file and clears the saved choice when it was the chosen model', async () => {
  const r = rig()
  installModel(r, 'ggml-base.bin')
  r.cfg.speechToText.model = 'base'
  await r.service.deleteModel('base')
  assert.equal(existsSync(join(r.modelsDir, 'ggml-base.bin')), false)
  assert.equal(r.cfg.speechToText.model, '')
  assert.equal(r.service.status().stt.models.find((m) => m.id === 'base')?.installed, false)
})

test('deleteModel of another model leaves the saved choice alone, and can delete a custom file by its name', async () => {
  const r = rig()
  installModel(r, 'ggml-base.bin')
  installModel(r, 'ggml-mine.bin')
  r.cfg.speechToText.model = 'base'
  await r.service.deleteModel('ggml-mine.bin')
  assert.equal(existsSync(join(r.modelsDir, 'ggml-mine.bin')), false)
  assert.equal(r.cfg.speechToText.model, 'base')
})

test('deleteModel is a 404 for a model that is not installed, and cannot be pointed at a path outside the models folder', async () => {
  const r = rig()
  writeFileSync(join(r.dir, 'ggml-outside.bin'), 'x')
  for (const id of ['base', 'nope', '../ggml-outside.bin']) {
    await assert.rejects(r.service.deleteModel(id), (e: unknown) => e instanceof VoiceError && e.status === 404, id)
  }
  assert.equal(existsSync(join(r.dir, 'ggml-outside.bin')), true)
})

test('deleteModel stops whisper-server first only when it is running that model', async () => {
  const running = fakeServer()
  const r = rig({}, running)
  installModel(r, 'ggml-base.bin')
  installModel(r, 'ggml-tiny.bin')
  running.server.launch = () => ({ binPath: BIN, modelPath: join(r.modelsDir, 'ggml-base.bin'), gpu: false })

  await r.service.deleteModel('tiny')
  assert.deepEqual(running.calls, [], 'a server running another model is left up')
  await r.service.deleteModel('base')
  assert.deepEqual(running.calls, ['stop'])
})

// ── whisper-server install ──

test('startServerInstall refuses with 400 not_installable on macOS and on the packaged Android app', () => {
  for (const [platform, arch, env] of [['darwin', 'arm64', {}], ['android', 'arm64', { TURBOLLM_ANDROID_NATIVE_LIB_DIR: '/lib' }], ['freebsd', 'x64', {}]] as const) {
    let installs = 0
    const r = rig({ platform, arch, env, install: async () => { installs++; return { path: BIN, version: '' } } })
    assert.throws(() => r.service.startServerInstall(), (e: unknown) => e instanceof VoiceError && e.status === 400 && e.code === 'not_installable', platform)
    assert.equal(installs, 0)
    assert.equal(r.service.status().stt.server.installing, null)
  }
})

test('startServerInstall stops whisper-server, runs the install, shows installing with its progress, then re-resolves', async () => {
  const gate = deferred()
  const order: string[] = []
  let resolved: ResolvedWhisperServer = { ok: false, reason: 'none' }
  const fake = fakeServer()
  const r = rig({
    resolve: () => resolved,
    install: async (dataDir, onProgress) => {
      order.push(`install ${dataDir}`)
      onProgress?.({ phase: 'extracting', pct: -1 })
      await gate.promise
      return { path: BIN, version: 'b1' }
    },
  }, fake)
  assert.equal(r.service.status().stt.server.source, null)

  r.service.startServerInstall()
  r.service.startServerInstall() // a second call while installing is ignored
  assert.equal(r.service.status().stt.server.installing?.phase, 'downloading')
  await waitFor('the install to start', () => order.length === 1)
  assert.deepEqual(fake.calls, ['stop'], 'the running server is stopped before its folder is replaced')
  assert.deepEqual(r.service.status().stt.server.installing, { phase: 'extracting', pct: -1 })

  resolved = { ok: true, path: BIN, source: 'managed', version: 'b1' }
  gate.resolve()
  await waitFor('the install to end', () => r.service.status().stt.server.installing === null)
  assert.deepEqual(order, [`install ${r.dir}`])
  assert.equal(r.service.status().stt.server.source, 'managed', 'the cached resolution was dropped')
  assert.equal(r.service.status().stt.server.installError, null)
})

test('a failing install records installError, and the next install clears it', async () => {
  let fail = true
  const r = rig({ install: async () => { if (fail) throw new Error('no space left'); return { path: BIN, version: '' } } })
  r.service.startServerInstall()
  await waitFor('the install to fail', () => r.service.status().stt.server.installing === null)
  assert.equal(r.service.status().stt.server.installError, 'no space left')
  fail = false
  r.service.startServerInstall()
  assert.equal(r.service.status().stt.server.installError, null)
  await waitFor('the install to end', () => r.service.status().stt.server.installing === null)
  assert.equal(r.service.status().stt.server.installError, null)
})

test('cancelServerInstall aborts the install and records no installError', async () => {
  const r = rig({
    install: (_dir, _p, signal) => new Promise((_, reject) => {
      signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    }),
  })
  assert.equal(r.service.cancelServerInstall(), false)
  r.service.startServerInstall()
  await waitFor('the install to start', () => r.calls.includes('stop'))
  assert.equal(r.service.cancelServerInstall(), true)
  await waitFor('the install to end', () => r.service.status().stt.server.installing === null)
  assert.equal(r.service.status().stt.server.installError, null)
})

test('removeServer is a 409 while an install runs', async () => {
  const gate = deferred<{ path: string; version: string }>()
  const r = rig({ install: () => gate.promise })
  try {
    r.service.startServerInstall()
    await assert.rejects(r.service.removeServer(), (e: unknown) => e instanceof VoiceError && e.status === 409 && e.code === 'install_in_progress')
  } finally {
    gate.resolve({ path: BIN, version: '' })
    await waitFor('the install to end', () => r.service.status().stt.server.installing === null)
  }
})

// ── transcription ──

function formEntries(form: FormData): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of form.entries()) if (typeof v === 'string') out[k] = v
  return out
}

test('transcribe posts the audio to the server\'s /inference with the saved language and a json response format', async () => {
  const r = transcribeRig()
  r.cfg.speechToText.language = 'de'
  const out = await r.service.transcribe(AUDIO)
  assert.equal(r.sent.length, 1)
  assert.equal(r.sent[0].url, `http://127.0.0.1:${PORT}/inference`)
  assert.equal(r.sent[0].method, 'POST')
  const file = r.sent[0].form.get('file') as File
  assert.equal(file.name, 'audio')
  assert.equal(await file.text(), 'RIFF')
  assert.deepEqual(formEntries(r.sent[0].form), { response_format: 'json', language: 'de' })
  assert.deepEqual(out, { contentType: 'application/json', body: JSON.stringify({ text: 'hello' }) })
  assert.deepEqual(r.launches, [{ binPath: BIN, modelPath: join(r.modelsDir, 'ggml-base.bin'), gpu: false }])
})

test('transcribe sends auto when the saved language is empty, and starts the server with the GPU option as saved', async () => {
  const r = transcribeRig()
  r.cfg.speechToText.language = ''
  r.cfg.speechToText.gpu = true
  await r.service.transcribe(AUDIO)
  assert.equal(formEntries(r.sent[0].form).language, 'auto')
  assert.equal(r.launches[0].gpu, true)
})

test('transcribe normalises a request language (en-US to en) and prefers it over the saved one', async () => {
  const r = transcribeRig()
  r.cfg.speechToText.language = 'de'
  await r.service.transcribe(AUDIO, { language: 'en-US' })
  await r.service.transcribe(AUDIO, { language: 'auto' })
  assert.deepEqual(r.sent.map((s) => formEntries(s.form).language), ['en', 'auto'])
})

test('transcribe sends prompt, temperature and translate only when given', async () => {
  const r = transcribeRig()
  await r.service.transcribe(AUDIO, { prompt: '', translate: false })
  assert.deepEqual(Object.keys(formEntries(r.sent[0].form)).sort(), ['language', 'response_format'])
  await r.service.transcribe(AUDIO, { prompt: 'Kubernetes, kubectl', temperature: 0, translate: true })
  assert.deepEqual(formEntries(r.sent[1].form), {
    response_format: 'json', language: 'auto', prompt: 'Kubernetes, kubectl', temperature: '0', translate: 'true',
  })
})

test('transcribe asks verbose_json for no language probabilities, and no other format', async () => {
  const r = transcribeRig(() => Response.json({ text: 'x', segments: [] }))
  await r.service.transcribe(AUDIO, { format: 'verbose_json' })
  assert.equal(formEntries(r.sent[0].form).no_language_probabilities, 'true')
  assert.equal(formEntries(r.sent[0].form).response_format, 'verbose_json')
  for (const format of ['json', 'text', 'srt', 'vtt'] as const) {
    await r.service.transcribe(AUDIO, { format })
    assert.equal('no_language_probabilities' in formEntries(r.sent.at(-1)!.form), false, format)
  }
})

test('an unknown language is a 400 invalid_language before anything is sent or started', async () => {
  const r = transcribeRig()
  for (const language of ['klingon', '']) {
    await assert.rejects(r.service.transcribe(AUDIO, { language }), (e: unknown) => e instanceof VoiceError && e.status === 400 && e.code === 'invalid_language', JSON.stringify(language))
  }
  assert.equal(r.sent.length, 0)
  assert.deepEqual(r.calls, [])
})

test('a json answer comes back with its text tidied to one line and its other fields kept', async () => {
  const r = transcribeRig(() => Response.json({ text: ' Hello there.\n [BLANK_AUDIO]\n How are you?', language: 'en' }))
  const out = await r.service.transcribe(AUDIO)
  assert.deepEqual(JSON.parse(out.body), { text: 'Hello there. How are you?', language: 'en' })
})

test('a 200 json answer that is not json is a 502 stt_failed', async () => {
  const r = transcribeRig(() => new Response('<html>oops</html>'))
  await assert.rejects(r.service.transcribe(AUDIO), (e: unknown) => e instanceof VoiceError && e.status === 502 && e.code === 'stt_failed')
})

test('text, srt and vtt answers pass through untouched with a text content type of our own', async () => {
  // whisper-server labels its plain text text/html, and a transcript is never markup.
  const r = transcribeRig(() => new Response(' <b>hi</b>\n', { headers: { 'Content-Type': 'text/html' } }))
  assert.deepEqual(await r.service.transcribe(AUDIO, { format: 'text' }), { contentType: 'text/plain; charset=utf-8', body: ' <b>hi</b>\n' })
  assert.equal((await r.service.transcribe(AUDIO, { format: 'srt' })).contentType, 'application/x-subrip; charset=utf-8')
  assert.equal((await r.service.transcribe(AUDIO, { format: 'vtt' })).contentType, 'text/vtt; charset=utf-8')
  assert.equal((await r.service.transcribe(AUDIO, { format: 'verbose_json' })).contentType, 'application/json')
})

test('transcribeText returns the tidied text and how long it took', async () => {
  const r = transcribeRig(() => Response.json({ text: ' one\n two' }))
  const out = await r.service.transcribeText(AUDIO, { language: 'en' })
  assert.equal(out.text, 'one two')
  assert.ok(Number.isInteger(out.tookMs) && out.tookMs >= 0)
  assert.equal(formEntries(r.sent[0].form).response_format, 'json')
})

test('a whisper 400 is a 400 invalid_audio and is not shown as a server error', async () => {
  const r = transcribeRig(() => new Response('Invalid request', { status: 400 }))
  await assert.rejects(r.service.transcribe(AUDIO), (e: unknown) => {
    assert.ok(e instanceof VoiceError)
    assert.equal(e.status, 400)
    assert.equal(e.code, 'invalid_audio')
    assert.doesNotMatch(e.message, /Invalid request/)
    return true
  })
  assert.equal(r.service.status().stt.error, null)
})

test('a whisper 500 is a 502 stt_failed with its reason, shown in status until the next success clears it', async () => {
  let ok = false
  const r = transcribeRig(() => (ok ? Response.json({ text: 'fine' }) : Response.json({ error: 'failed to process audio' }, { status: 500 })))
  await assert.rejects(r.service.transcribe(AUDIO), (e: unknown) => {
    assert.ok(e instanceof VoiceError)
    assert.equal(e.status, 502)
    assert.equal(e.code, 'stt_failed')
    assert.match(e.message, /failed to process audio/)
    return true
  })
  assert.match(r.service.status().stt.error ?? '', /failed to process audio/)
  ok = true
  await r.service.transcribe(AUDIO)
  assert.equal(r.service.status().stt.error, null)
})

test('a server that cannot be reached is a 502 stt_failed, and a failed start is a 503 stt_start_failed', async () => {
  const down = rig({ fetch: (async () => { throw new TypeError('fetch failed') }) as unknown as typeof fetch })
  installModel(down, 'ggml-base.bin')
  await assert.rejects(down.service.transcribe(AUDIO), (e: unknown) => e instanceof VoiceError && e.status === 502 && e.code === 'stt_failed' && /fetch failed/.test(e.message))

  const broken = rig({}, fakeServer({ useError: new WhisperStartError('whisper-server stopped while starting (exit code 3).', []) }))
  installModel(broken, 'ggml-base.bin')
  await assert.rejects(broken.service.transcribe(AUDIO), (e: unknown) => e instanceof VoiceError && e.status === 503 && e.code === 'stt_start_failed')
  assert.match(broken.service.status().stt.error ?? '', /exit code 3/)
})

test('a transcription that times out is a 502 stt_failed saying it took too long', async () => {
  const r = rig({ fetch: (async () => { throw new DOMException('timed out', 'TimeoutError') }) as unknown as typeof fetch })
  installModel(r, 'ggml-base.bin')
  await assert.rejects(r.service.transcribe(AUDIO), (e: unknown) => e instanceof VoiceError && e.status === 502 && /too long/.test(e.message))
})

test('with no whisper-server the transcription is a 503 stt_unavailable that says the server is missing', async () => {
  const r = rig({ resolve: () => ({ ok: false, reason: 'none' }) })
  installModel(r, 'ggml-base.bin')
  await assert.rejects(r.service.transcribe(AUDIO), (e: unknown) => e instanceof VoiceError && e.status === 503 && e.code === 'stt_unavailable' && /no whisper-server/.test(e.message))
  assert.deepEqual(r.calls, [])
})

test('with a saved server path that has no file the 503 says so', async () => {
  const r = rig({ resolve: () => ({ ok: false, reason: 'custom_missing' }) })
  installModel(r, 'ggml-base.bin')
  await assert.rejects(r.service.transcribe(AUDIO), (e: unknown) => e instanceof VoiceError && e.status === 503 && /path saved in Settings/.test(e.message))
})

test('with no model the transcription is a 503 stt_unavailable that says the model is missing', async () => {
  const r = rig()
  await assert.rejects(r.service.transcribe(AUDIO), (e: unknown) => e instanceof VoiceError && e.status === 503 && e.code === 'stt_unavailable' && /no model/.test(e.message))
  assert.deepEqual(r.calls, [])
})

test('a caller that aborts is not a failure to show: the abort is rethrown and status().stt.error stays empty', async () => {
  const abort = new AbortController()
  const r = rig({
    fetch: (async () => {
      abort.abort()
      throw new DOMException('This operation was aborted', 'AbortError')
    }) as unknown as typeof fetch,
  })
  installModel(r, 'ggml-base.bin')
  await assert.rejects(r.service.transcribe(AUDIO, {}, abort.signal), (e: unknown) => e instanceof DOMException && e.name === 'AbortError')
  assert.equal(r.service.status().stt.error, null)
})

test('settings are read at each call: a model chosen in Settings is what the next transcription starts with', async () => {
  const r = transcribeRig()
  installModel(r, 'ggml-tiny.bin')
  await r.service.transcribe(AUDIO)
  r.cfg.speechToText.model = 'tiny'
  await r.service.transcribe(AUDIO)
  assert.deepEqual(r.launches.map((l) => l.modelPath), [join(r.modelsDir, 'ggml-base.bin'), join(r.modelsDir, 'ggml-tiny.bin')])
})

test('warm starts the server with the launch a transcription would use, and says nothing when it cannot', async () => {
  const r = transcribeRig()
  r.service.warm()
  await waitFor('the warm-up', () => r.launches.length === 1)
  assert.equal(r.launches[0].modelPath, join(r.modelsDir, 'ggml-base.bin'))

  const none = rig()
  none.service.warm()
  assert.deepEqual(none.calls, [])
})

test('stop aborts a running download and install and shuts whisper-server down for good', async () => {
  const signals: AbortSignal[] = []
  const hang = (signal?: AbortSignal) => new Promise<never>((_, reject) => {
    if (signal) signals.push(signal)
    signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
  })
  const r = rig({ download: (_u, _d, _p, signal) => hang(signal), install: (_d, _p, signal) => hang(signal) })
  r.service.startModelDownload('base')
  r.service.startServerInstall()
  await waitFor('both jobs to start', () => signals.length === 2)
  await r.service.stop()
  assert.ok(signals.every((s) => s.aborted))
  assert.ok(r.calls.includes('shutdown'))
  await waitFor('the jobs to end', () => r.service.status().stt.downloading === null && r.service.status().stt.server.installing === null)
})

// ── the Android app's build, threads, and the phone catalog ──

/** A rig as the packaged Android app runs it: its native-lib folder holds the bundled whisper-server, and the real
 *  resolver finds it (no `resolve` override, no saved serverPath, which would take precedence). */
function androidRig(perfCores: () => number | undefined) {
  const nativeDir = tmpDir('tllm-native-')
  writeFileSync(join(nativeDir, ANDROID_WHISPER_SERVER), 'elf')
  const r = rig({
    resolve: undefined, platform: 'android', arch: 'arm64', env: { TURBOLLM_ANDROID_NATIVE_LIB_DIR: nativeDir }, perfCores,
    fetch: (async () => Response.json({ text: 'hi' })) as unknown as typeof fetch,
  })
  // `rig` spreads deps after its own resolve default, so an explicit undefined falls back to the real resolver.
  installModel(r, 'ggml-base.bin')
  r.cfg.speechToText.model = 'base'
  r.cfg.speechToText.serverPath = ''
  return { ...r, nativeDir }
}

test('on the Android app the bundled server runs without the GPU option even when it is saved on, and with the fast-core threads', async () => {
  const r = androidRig(() => 2)
  r.cfg.speechToText.gpu = true
  assert.equal(r.service.status().stt.server.source, 'bundled')
  await r.service.transcribe(AUDIO)
  assert.equal(r.launches.length, 1)
  assert.equal(r.launches[0].gpu, false)
  assert.equal(r.launches[0].threads, 2)
  assert.equal(r.launches[0].binPath, join(r.nativeDir, ANDROID_WHISPER_SERVER))
  const args = whisperServerArgs(r.launches[0], PORT)
  assert.ok(args.includes('-ng'))
  assert.equal(args[args.indexOf('-t') + 1], '2')
})

test('a CPU without fast and slow cores gets no thread count, and warm() starts the same launch', async () => {
  const r = androidRig(() => undefined)
  r.cfg.speechToText.gpu = true
  r.service.warm()
  await waitFor('the warm-up', () => r.launches.length === 1)
  assert.equal('threads' in r.launches[0], false)
  assert.ok(!whisperServerArgs(r.launches[0], PORT).includes('-t'))
})

test('the thread count is capped at 8', async () => {
  const r = androidRig(() => 12)
  await r.service.transcribe(AUDIO)
  assert.equal(r.launches[0].threads, 8)
})

test('a system or custom server follows the GPU option: its GPU support is known only once it runs', async () => {
  for (const source of ['system', 'custom'] as const) {
    const r = rig({
      resolve: () => ({ ok: true, path: BIN, source, version: '' }),
      perfCores: () => undefined,
      fetch: (async () => Response.json({ text: 'hi' })) as unknown as typeof fetch,
    })
    installModel(r, 'ggml-base.bin')
    r.cfg.speechToText.model = 'base'
    r.cfg.speechToText.gpu = true
    await r.service.transcribe(AUDIO)
    assert.equal(r.launches[0].gpu, true, source)
    assert.ok(!whisperServerArgs(r.launches[0], PORT).includes('-ng'), source)
    r.cfg.speechToText.gpu = false
    await r.service.transcribe(AUDIO)
    assert.equal(r.launches[1].gpu, false, source)
  }
})

test('a managed server without a GPU build runs on the CPU whatever the option says, and with one the option runs the GPU build', async () => {
  for (const gpuPath of [undefined, GPU_BIN]) {
    const r = rig({
      resolve: () => ({ ok: true, path: BIN, source: 'managed', version: 'b1', ...(gpuPath ? { gpuPath } : {}) }),
      fetch: (async () => Response.json({ text: 'hi' })) as unknown as typeof fetch,
    })
    installModel(r, 'ggml-base.bin')
    r.cfg.speechToText.model = 'base'
    r.cfg.speechToText.gpu = true
    await r.service.transcribe(AUDIO)
    assert.deepEqual([r.launches[0].binPath, r.launches[0].gpu], gpuPath ? [GPU_BIN, true] : [BIN, false], String(gpuPath))
    assert.equal(whisperServerArgs(r.launches[0], PORT).includes('-ng'), !gpuPath)
  }
})

test('the packaged Android app lists base-q5_1 first and recommended, and base is no longer recommended', () => {
  const r = rig({ platform: 'android', env: { TURBOLLM_ANDROID_NATIVE_LIB_DIR: '/data/app/lib' } })
  const { models } = r.service.status().stt
  assert.equal(models[0].id, 'base-q5_1')
  assert.equal(models[0].recommended, true)
  assert.equal(models.find((m) => m.id === 'base')?.recommended, undefined)
  assert.deepEqual(models.filter((m) => m.recommended).map((m) => m.id), ['base-q5_1'])
  assert.equal(models.length, WHISPER_MODELS.length)
})

test('Android without the packaged app\'s native-lib folder, and other platforms, keep base first and recommended', () => {
  for (const deps of [{ platform: 'android' as const, env: {} }, { platform: 'linux' as const, env: { TURBOLLM_ANDROID_NATIVE_LIB_DIR: '/x' } }, { platform: 'win32' as const }]) {
    const { models } = rig(deps).service.status().stt
    assert.equal(models[0].id, 'base')
    assert.equal(models[0].recommended, true)
    assert.deepEqual(models.filter((m) => m.recommended).map((m) => m.id), ['base'])
  }
})

test('liveDownload is null with no download, names the running one with bytes from its progress, and is null again after', async () => {
  const gate = deferred()
  const r = downloadRig(async (_url, dest, onProgress) => {
    onProgress?.({ phase: 'downloading', pct: 0.5 })
    await gate.promise
    writeFileSync(dest, 'weights')
  })
  assert.equal(r.service.liveDownload(), null)
  r.service.startModelDownload('base')
  const base = WHISPER_MODELS.find((m) => m.id === 'base')!
  assert.deepEqual(r.service.liveDownload(), { name: `Speech model ${base.label}`, received: Math.round(0.5 * base.sizeBytes), total: base.sizeBytes })
  gate.resolve()
  await waitFor('the download to finish', () => r.service.status().stt.downloading === null)
  assert.equal(r.service.liveDownload(), null)
})

test('liveDownload counts a negative progress as nothing received, and is null after a cancel', async () => {
  let report: ((p: { phase: 'downloading'; pct: number }) => void) | undefined
  const r = rig({
    download: (_u, _d, onProgress, signal) => new Promise<never>((_, reject) => {
      report = onProgress as typeof report
      signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    }),
  })
  r.service.startModelDownload('tiny')
  await waitFor('the download to start', () => report !== undefined)
  report!({ phase: 'downloading', pct: -0.2 })
  const tiny = WHISPER_MODELS.find((m) => m.id === 'tiny')!
  assert.deepEqual(r.service.liveDownload(), { name: `Speech model ${tiny.label}`, received: 0, total: tiny.sizeBytes })
  report!({ phase: 'downloading', pct: 1 })
  assert.equal(r.service.liveDownload()?.received, tiny.sizeBytes)
  r.service.cancelModelDownload()
  await waitFor('the download to end', () => r.service.status().stt.downloading === null)
  assert.equal(r.service.liveDownload(), null)
})

// ── the Android app's GPU build, and falling back from it ──

/** A WhisperServer double whose `use` is `handler`'s: it is told each launch and the work, so a test can fail one
 *  launch and run another. Every launch it sees is recorded. */
function scriptedServer(handler: <T>(launch: WhisperLaunch, work: (port: number) => Promise<T>) => Promise<T>) {
  const launches: WhisperLaunch[] = []
  const server = {
    state: () => 'stopped' as const,
    error: () => null,
    launch: () => null,
    device: () => null,
    whenIdle: async () => {},
    async use<T>(launch: WhisperLaunch, work: (port: number) => Promise<T>): Promise<T> {
      launches.push(launch)
      return handler(launch, work)
    },
    async stop() {},
    async shutdown() {},
  }
  return { server: server as unknown as WhisperServer, launches }
}

/** The Android app with its CPU server, and its Vulkan one beside it when `vk`. `onUse` decides each launch's fate. */
function gpuRig(vk: boolean, onUse?: <T>(launch: WhisperLaunch, work: (port: number) => Promise<T>) => Promise<T>, answer: () => Response = () => Response.json({ text: 'hi' })) {
  const nativeDir = tmpDir('tllm-native-')
  writeFileSync(join(nativeDir, ANDROID_WHISPER_SERVER), 'elf')
  if (vk) writeFileSync(join(nativeDir, ANDROID_WHISPER_SERVER_GPU), 'elf')
  const scripted = scriptedServer(onUse ?? ((_l, work) => work(PORT)))
  const r = rig({
    resolve: undefined, platform: 'android', arch: 'arm64', env: { TURBOLLM_ANDROID_NATIVE_LIB_DIR: nativeDir },
    fetch: (async () => answer()) as unknown as typeof fetch,
  }, { ...scripted, calls: [] })
  installModel(r, 'ggml-base.bin')
  r.cfg.speechToText.model = 'base'
  r.cfg.speechToText.serverPath = ''
  return { ...r, launches: scripted.launches, cpu: join(nativeDir, ANDROID_WHISPER_SERVER), vkPath: join(nativeDir, ANDROID_WHISPER_SERVER_GPU) }
}

test('status gpu: Android bundled is true only with the Vulkan build, no bundled server is false, desktop is true', () => {
  assert.equal(gpuRig(false).service.status().stt.server.gpu, false)
  assert.equal(gpuRig(true).service.status().stt.server.gpu, true)

  // The Android app with nothing bundled (hint 'android').
  const empty = tmpDir('tllm-native-')
  const none = rig({ resolve: undefined, platform: 'android', arch: 'arm64', env: { TURBOLLM_ANDROID_NATIVE_LIB_DIR: empty } })
  assert.equal(none.service.status().stt.server.source, null)
  assert.equal(none.service.status().stt.server.gpu, false)

  for (const source of ['system', 'custom'] as const) {
    const r = rig({ resolve: () => ({ ok: true, path: BIN, source, version: '' }) })
    assert.equal(r.service.status().stt.server.gpu, true, source)
  }
  // A managed CPU build, or none at all, can use the GPU only where a GPU build is offered: Windows x64 with NVIDIA.
  for (const resolved of [{ ok: true, path: BIN, source: 'managed', version: '' }, { ok: false, reason: 'none' }] as const) {
    assert.equal(rig({ resolve: () => resolved }).service.status().stt.server.gpu, false, `linux ${resolved.ok}`)
    const windows = rig({ resolve: () => resolved, platform: 'win32', arch: 'x64', sys: () => NVIDIA })
    assert.equal(windows.service.status().stt.server.gpu, true, `windows nvidia ${resolved.ok}`)
  }
  assert.equal(gpuRig(true).service.status().stt.server.gpuError, null)
})

test('launch on the Android pair: the option off or no Vulkan build is the CPU launch, the option with it is the Vulkan one', async () => {
  const off = gpuRig(true)
  off.cfg.speechToText.gpu = false
  await off.service.transcribe(AUDIO)
  assert.equal(off.launches[0].binPath, off.cpu)
  assert.equal(off.launches[0].gpu, false)

  const noVk = gpuRig(false)
  noVk.cfg.speechToText.gpu = true
  await noVk.service.transcribe(AUDIO)
  assert.equal(noVk.launches[0].binPath, noVk.cpu)
  assert.equal(noVk.launches[0].gpu, false)
  // The option changes nothing without the second build, so it must not make a different launch either.
  const noVkOff = gpuRig(false)
  noVkOff.cfg.speechToText.gpu = false
  await noVkOff.service.transcribe(AUDIO)
  assert.deepEqual({ ...noVk.launches[0], binPath: '', modelPath: '' }, { ...noVkOff.launches[0], binPath: '', modelPath: '' })
  assert.equal(noVk.launches[0].binPath.endsWith(ANDROID_WHISPER_SERVER), true)

  const on = gpuRig(true)
  on.cfg.speechToText.gpu = true
  await on.service.transcribe(AUDIO)
  assert.equal(on.launches[0].binPath, on.vkPath)
  assert.equal(on.launches[0].gpu, true)
  assert.ok(!whisperServerArgs(on.launches[0], PORT).includes('-ng'))
})

test('on desktop the launch uses the one binary and the GPU option as saved', async () => {
  for (const gpu of [true, false]) {
    const r = transcribeRig()
    r.cfg.speechToText.gpu = gpu
    await r.service.transcribe(AUDIO)
    assert.equal(r.launches[0].binPath, BIN)
    assert.equal(r.launches[0].gpu, gpu)
  }
})

/** A `use` that fails launches on `binPath` with `error`, and runs the work for the rest. */
function failingGpu(vkPath: () => string, error: () => unknown) {
  return <T,>(launch: WhisperLaunch, work: (port: number) => Promise<T>): Promise<T> =>
    launch.binPath === vkPath() ? Promise.reject(error()) : work(PORT)
}

test('a GPU build that fails to start falls back to the CPU build, says why in status, and is not tried again', async () => {
  let vk = ''
  const r = gpuRig(true, failingGpu(() => vk, () => new WhisperStartError('vulkan device lost', [])))
  vk = r.vkPath
  r.cfg.speechToText.gpu = true
  const out = await r.service.transcribe(AUDIO)
  assert.deepEqual(JSON.parse(out.body), { text: 'hi' })
  assert.deepEqual(r.launches.map((l) => [l.binPath, l.gpu]), [[r.vkPath, true], [r.cpu, false]])
  const { server } = r.service.status().stt
  assert.match(server.gpuError ?? '', /GPU/)
  assert.match(server.gpuError ?? '', /vulkan device lost/)

  await r.service.transcribe(AUDIO)
  assert.deepEqual(r.launches.slice(2).map((l) => l.binPath), [r.cpu])
})

test('a connection that broke (the process died mid-request) on the GPU build also falls back', async () => {
  let vk = ''
  const r = gpuRig(true, failingGpu(() => vk, () => new TypeError('fetch failed')))
  vk = r.vkPath
  r.cfg.speechToText.gpu = true
  assert.deepEqual(JSON.parse((await r.service.transcribe(AUDIO)).body), { text: 'hi' })
  assert.deepEqual(r.launches.map((l) => l.binPath), [r.vkPath, r.cpu])
  assert.match(r.service.status().stt.server.gpuError ?? '', /fetch failed/)
})

test('whisper refusing the audio on the GPU build is not a fallback: it surfaces and the GPU build stays in use', async () => {
  const r = gpuRig(true, undefined, () => new Response('Invalid request', { status: 400 }))
  r.cfg.speechToText.gpu = true
  await assert.rejects(r.service.transcribe(AUDIO), (e: unknown) => e instanceof VoiceError && e.status === 400)
  assert.equal(r.service.status().stt.server.gpuError, null)
  await assert.rejects(r.service.transcribe(AUDIO), VoiceError)
  assert.deepEqual(r.launches.map((l) => l.binPath), [r.vkPath, r.vkPath])
})

test('an aborted caller, with a TypeError or a TimeoutError, is not a GPU failure', async () => {
  for (const error of [() => new TypeError('fetch failed'), () => new DOMException('slow', 'TimeoutError')]) {
    let vk = ''
    const ac = new AbortController()
    const r = gpuRig(true, failingGpu(() => vk, () => { ac.abort(); return error() }))
    vk = r.vkPath
    r.cfg.speechToText.gpu = true
    await assert.rejects(r.service.transcribe(AUDIO, {}, ac.signal))
    assert.equal(r.launches.length, 1)
    assert.equal(r.service.status().stt.server.gpuError, null)
  }
})

test('a GPU build that fails to start for a caller who has gone starts no CPU whisper for them', async () => {
  let vk = ''
  const ac = new AbortController()
  const r = gpuRig(true, failingGpu(() => vk, () => { ac.abort(); return new WhisperStartError('vulkan device lost', []) }))
  vk = r.vkPath
  r.cfg.speechToText.gpu = true
  await assert.rejects(r.service.transcribe(AUDIO, {}, ac.signal))
  assert.deepEqual(r.launches.map((l) => l.binPath), [r.vkPath], 'no CPU whisper is cold-started for nobody')
})

test('a GPU whisper cut by an engine start, for a caller who has gone, starts no CPU whisper for them', async () => {
  let vk = ''
  const ac = new AbortController()
  const r = gpuRig(true, failingGpu(() => vk, () => { ac.abort(); return new WhisperStartCancelled() }))
  vk = r.vkPath
  r.cfg.speechToText.gpu = true
  await assert.rejects(r.service.transcribe(AUDIO, {}, ac.signal))
  assert.deepEqual(r.launches.map((l) => l.binPath), [r.vkPath])
  assert.equal(r.service.status().stt.server.gpuError, null, 'a cut is not a GPU failure')
})

test('a GPU build that gives no answer in time (a driver that hangs) falls back too, and is not tried again', async () => {
  let vk = ''
  const r = gpuRig(true, failingGpu(() => vk, () => new DOMException('The operation timed out', 'TimeoutError')))
  vk = r.vkPath
  r.cfg.speechToText.gpu = true
  assert.deepEqual(JSON.parse((await r.service.transcribe(AUDIO)).body), { text: 'hi' })
  assert.deepEqual(r.launches.map((l) => l.binPath), [r.vkPath, r.cpu])
  assert.match(r.service.status().stt.server.gpuError ?? '', /GPU/)

  // Left on the GPU build, every later recording would wait out the same timeout.
  await r.service.transcribe(AUDIO)
  assert.deepEqual(r.launches.slice(2).map((l) => l.binPath), [r.cpu])
})

test('whisper taking too long on the CPU build is still the timeout it was', async () => {
  const r = gpuRig(false, () => Promise.reject(new DOMException('slow', 'TimeoutError')))
  await assert.rejects(r.service.transcribe(AUDIO), (e: unknown) => e instanceof VoiceError && e.status === 502 && /too long/.test(e.message))
  assert.equal(r.launches.length, 1)
})

test('a failure on the CPU build after a fallback is thrown as usual, with no further attempt', async () => {
  let vk = ''
  const r = gpuRig(true, (launch) => Promise.reject(new WhisperStartError(launch.binPath === vk ? 'gpu boom' : 'cpu boom', [])))
  vk = r.vkPath
  r.cfg.speechToText.gpu = true
  await assert.rejects(r.service.transcribe(AUDIO), (e: unknown) => e instanceof VoiceError && e.code === 'stt_start_failed' && /cpu boom/.test(e.message))
  assert.deepEqual(r.launches.map((l) => l.binPath), [r.vkPath, r.cpu])
})

test('warm() on a GPU build that fails to start falls back to the CPU build and records why', async () => {
  let vk = ''
  const r = gpuRig(true, failingGpu(() => vk, () => new WhisperStartError('no vulkan', [])))
  vk = r.vkPath
  r.cfg.speechToText.gpu = true
  r.service.warm()
  await waitFor('the fallback launch', () => r.launches.length === 2)
  assert.deepEqual(r.launches.map((l) => l.binPath), [r.vkPath, r.cpu])
  assert.match(r.service.status().stt.server.gpuError ?? '', /no vulkan/)
})

test('switching the GPU option off clears the failure, and back on tries the GPU build again', async () => {
  let vk = ''
  const r = gpuRig(true, failingGpu(() => vk, () => new WhisperStartError('driver', [])))
  vk = r.vkPath
  r.cfg.speechToText.gpu = true
  await r.service.transcribe(AUDIO)
  assert.notEqual(r.service.status().stt.server.gpuError, null)
  r.cfg.speechToText.gpu = false
  assert.equal(r.service.status().stt.server.gpuError, null)
  r.cfg.speechToText.gpu = true
  r.launches.length = 0
  await r.service.transcribe(AUDIO)
  assert.deepEqual(r.launches.map((l) => l.binPath), [r.vkPath, r.cpu])
})

test('on desktop a start failure is not retried: it propagates as before', async () => {
  const scripted = scriptedServer(() => Promise.reject(new WhisperStartError('cannot start', [])))
  const r = rig({
    fetch: (async () => Response.json({ text: 'x' })) as unknown as typeof fetch,
  }, { ...scripted, calls: [] })
  installModel(r, 'ggml-base.bin')
  r.cfg.speechToText.model = 'base'
  r.cfg.speechToText.gpu = true
  await assert.rejects(r.service.transcribe(AUDIO), (e: unknown) => e instanceof VoiceError && e.code === 'stt_start_failed')
  assert.equal(scripted.launches.length, 1)
  assert.equal(r.service.status().stt.server.gpuError, null)
})

// ── the model and device for each purpose (ADR-501, ADR-503) ──

/** A server that stays up with whatever it was last asked to run, as the real one does between transcriptions. */
function stickyServer() {
  let last: WhisperLaunch | null = null
  const launches: WhisperLaunch[] = []
  const server = {
    state: () => (last ? 'ready' as const : 'stopped' as const),
    error: () => null,
    launch: () => last,
    device: () => null,
    async use<T>(launch: WhisperLaunch, work: (port: number) => Promise<T>): Promise<T> {
      launches.push(launch)
      last = launch
      return work(PORT)
    },
    async stop() { last = null },
    async shutdown() { last = null },
  }
  return { server: server as unknown as WhisperServer, launches, calls: [] as string[] }
}

/** Desktop, managed CPU build with the GPU build beside it, the GPU option on, turbo for dictation and base.en installed,
 *  language English, and a card reading `memory` (counted). */
function purposeRig(memory: SttGpuMemoryReading, over: Partial<VoiceServiceDeps> = {}) {
  let reads = 0
  const sticky = stickyServer()
  const r = rig({
    resolve: () => MANAGED_PAIR,
    readMemory: async () => { reads++; return memory },
    fetch: (async () => Response.json({ text: 'hi' })) as unknown as typeof fetch,
    ...over,
  }, sticky)
  installModel(r, 'ggml-large-v3-turbo-q5_0.bin')
  installModel(r, 'ggml-base.en.bin')
  r.cfg.speechToText.model = 'large-v3-turbo-q5_0'
  r.cfg.speechToText.language = 'en'
  r.cfg.speechToText.gpu = true
  const launched = (i = -1) => {
    const l = sticky.launches.at(i)!
    return { model: l.modelPath.slice(r.modelsDir.length + 1), binPath: l.binPath, gpu: l.gpu }
  }
  return { ...r, launches: sticky.launches, reads: () => reads, launched, stopServer: () => sticky.server.stop() }
}

const roomy: SttGpuMemoryReading = { memory: 'dedicated', freeVramMb: 8000 }
const full: SttGpuMemoryReading = { memory: 'dedicated', freeVramMb: 30 }
const conversation = { purpose: 'conversation' } as const

test('a voice conversation on a full card transcribes with the light English model on the CPU', async () => {
  const r = purposeRig(full)
  await r.service.transcribeText(AUDIO, conversation)
  assert.deepEqual(r.launched(), { model: 'ggml-base.en.bin', binPath: BIN, gpu: false })
})

test('a voice conversation uses the dictation model on the GPU when the card has room for it', async () => {
  const r = purposeRig(roomy)
  await r.service.transcribeText(AUDIO, conversation)
  assert.deepEqual(r.launched(), { model: 'ggml-large-v3-turbo-q5_0.bin', binPath: GPU_BIN, gpu: true })
})

test('on a GPU that shares system memory the conversation runs on the GPU with no free-memory check', async () => {
  const r = purposeRig({ memory: 'shared', freeVramMb: null })
  await r.service.transcribeText(AUDIO, conversation)
  assert.deepEqual(r.launched(), { model: 'ggml-large-v3-turbo-q5_0.bin', binPath: GPU_BIN, gpu: true })
  await new Promise((resolve) => setImmediate(resolve))
  const next = r.service.status().stt.nextDevice
  assert.deepEqual(next && { device: next.device, reason: next.reason, freeVramMb: next.freeVramMb, memory: next.memory }, { device: 'gpu', reason: 'ok', freeVramMb: null, memory: 'shared' })
})

test('without the light model installed, a conversation on a full card keeps the dictation model, on the CPU', async () => {
  const r = purposeRig(full)
  rmSync(join(r.modelsDir, 'ggml-base.en.bin'))
  await r.service.transcribeText(AUDIO, conversation)
  assert.deepEqual(r.launched(), { model: 'ggml-large-v3-turbo-q5_0.bin', binPath: BIN, gpu: false })
})

test('a conversation model chosen in Settings wins over Automatic', async () => {
  const r = purposeRig(roomy)
  installModel(r, 'ggml-small.bin')
  r.cfg.speechToText.conversationModel = 'small'
  await r.service.transcribeText(AUDIO, conversation)
  assert.equal(r.launched().model, 'ggml-small.bin')
})

test('dictation keeps the dictation model whatever the card holds', async () => {
  for (const memory of [full, roomy]) {
    const r = purposeRig(memory)
    await r.service.transcribeText(AUDIO)
    assert.equal(r.launched().model, 'ggml-large-v3-turbo-q5_0.bin')
  }
})

test('a second conversation transcription on the server already running reads the GPU memory no more', async () => {
  const r = purposeRig(full)
  await r.service.transcribeText(AUDIO, conversation)
  const reads = r.reads()
  await r.service.transcribeText(AUDIO, conversation)
  assert.equal(r.reads(), reads)
  assert.equal(r.launches.length, 2)
  assert.deepEqual(r.launches[1], r.launches[0])
})

test('status says why the next conversation start would run on the CPU: 30 MB free is not enough for the model', async () => {
  const r = purposeRig(full)
  r.service.status()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(r.service.status().stt.nextDevice, { device: 'cpu', reason: 'not_enough_vram', freeVramMb: 30, needMb: 650 + 256, memory: 'dedicated' })
  assert.deepEqual(r.service.status().stt.modelFor, { dictation: 'large-v3-turbo-q5_0', conversation: 'base.en' })
})

test('status says the memory is unknown for one poll before the first reading', () => {
  const r = purposeRig(full)
  assert.equal(r.service.status().stt.nextDevice?.reason, 'vram_unknown')
})

test('while an engine is starting a new whisper start goes to the CPU however much room the card shows, and to the GPU after', async () => {
  let starting = true
  const r = purposeRig(roomy, { engineStarting: () => starting })
  await r.service.transcribeText(AUDIO, conversation)
  assert.deepEqual(r.launched(), { model: 'ggml-base.en.bin', binPath: BIN, gpu: false })
  await r.service.transcribeText(AUDIO, conversation)
  assert.deepEqual(r.launched(), { model: 'ggml-base.en.bin', binPath: BIN, gpu: false }, 'still starting: the CPU whisper is kept')
  starting = false
  await r.service.transcribeText(AUDIO, conversation)
  assert.deepEqual(r.launched(), { model: 'ggml-base.en.bin', binPath: BIN, gpu: false }, 'the start is over: the card is read again')
  await r.service.transcribeText(AUDIO, conversation)
  assert.deepEqual(r.launched(), { model: 'ggml-base.en.bin', binPath: BIN, gpu: false }, 'the card has room: turbo is warmed first')
  await waitFor('the turbo warm-up to end', () => r.service.status().stt.gpuWarmup === null)
  await r.service.transcribeText(AUDIO, conversation)
  assert.deepEqual(r.launched(), { model: 'ggml-large-v3-turbo-q5_0.bin', binPath: GPU_BIN, gpu: true }, 'warmed, and the card has room')
})

test('a desktop GPU build that fails to start falls back to the CPU build and says why', async () => {
  const scripted = scriptedServer(<T,>(launch: WhisperLaunch, work: (port: number) => Promise<T>) =>
    launch.binPath === GPU_BIN ? Promise.reject(new WhisperStartError('cuda init failed', [])) : work(PORT))
  const r = rig({
    resolve: () => MANAGED_PAIR, readMemory: async () => roomy,
    fetch: (async () => Response.json({ text: 'hi' })) as unknown as typeof fetch,
  }, { ...scripted, calls: [] })
  installModel(r, 'ggml-base.bin')
  r.cfg.speechToText.model = 'base'
  r.cfg.speechToText.gpu = true
  assert.equal((await r.service.transcribeText(AUDIO, conversation)).text, 'hi')
  assert.deepEqual(scripted.launches.map((l) => [l.binPath, l.gpu]), [[GPU_BIN, true], [BIN, false]])
  assert.match(r.service.status().stt.server.gpuError ?? '', /cuda init failed/)
})

test('status reads the GPU memory only where a reading can change the device, and at most once per 2 seconds', async () => {
  const noBuild = purposeRig(roomy, { resolve: () => ({ ok: true, path: BIN, source: 'managed', version: 'b1' }) })
  noBuild.service.status()
  noBuild.cfg.speechToText.gpu = false
  noBuild.service.status()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(noBuild.reads(), 0, 'no GPU build, or the option off: nothing to read')

  const polled = purposeRig(roomy)
  for (let i = 0; i < 5; i++) {
    polled.service.status()
    await new Promise((resolve) => setImmediate(resolve))
  }
  assert.equal(polled.reads(), 1)
})

// ── what whisper really ran on, the GPU build, and giving the GPU back (ADR-501, ADR-503) ──

/** whisper.cpp's CUDA build starting on the RTX 5070 Ti, and the same build finding no GPU (spike S-W1, verbatim). */
const CUDA_FOUND = [
  '  Device 0: NVIDIA GeForce RTX 5070 Ti, compute capability 12.0, VMM: yes, VRAM: 16275 MiB',
  'whisper_backend_init_gpu: device 0: CUDA0 (type: 1)',
  'whisper_backend_init_gpu: using CUDA0 backend',
]
const CUDA_NONE = ['whisper_backend_init_gpu: device 0: CPU (type: 0)', 'whisper_backend_init_gpu: no GPU found']

/** A server that runs one launch at a time, says what its start printed (`printed`), counts what it is answering, and
 *  cuts it off when stopped, as the real one does. */
function liveServer(printed: (launch: WhisperLaunch) => string[] = (l) => (l.gpu ? CUDA_FOUND : CUDA_NONE)) {
  let running: WhisperLaunch | null = null
  let answering = 0
  let idle: Array<() => void> = []
  let cut: Array<() => void> = []
  const calls: string[] = []
  const launches: WhisperLaunch[] = []
  const server = {
    state: () => (running ? 'ready' as const : 'stopped' as const),
    error: () => null,
    launch: () => running,
    device: () => (running ? parseWhisperDevice(printed(running)) : null),
    whenIdle: () => (answering === 0 ? Promise.resolve() : new Promise<void>((resolve) => idle.push(resolve))),
    async use<T>(launch: WhisperLaunch, work: (port: number) => Promise<T>): Promise<T> {
      launches.push(launch)
      running = launch
      answering++
      try {
        return await Promise.race([work(PORT), new Promise<never>((_, reject) => cut.push(() => reject(new TypeError('fetch failed'))))])
      } finally {
        if (--answering === 0) { for (const resume of idle) resume(); idle = [] }
      }
    },
    async stop() {
      calls.push('stop')
      running = null
      for (const c of cut) c()
      cut = []
    },
    async shutdown() {
      running = null
      for (const c of cut) c()
      cut = []
    },
  }
  return { server: server as unknown as WhisperServer, calls, launches }
}

/** Windows x64 with an NVIDIA card: the managed CPU build, and (`withGpu`) the CUDA build installed beside it. */
function windowsRig(opts: { withGpu?: boolean; card?: SysInfo; answer?: () => Promise<Response> } & Partial<VoiceServiceDeps> = {}) {
  const live = liveServer()
  const r = rig({
    resolve: undefined, platform: 'win32', arch: 'x64', env: { PATH: '' }, sys: () => opts.card ?? NVIDIA,
    readMemory: async () => roomy,
    fetch: (async () => (opts.answer ? opts.answer() : Response.json({ text: 'hi' }))) as unknown as typeof fetch,
    ...opts,
  }, live)
  const cpu = placeManagedBuild(r.dir, 'cpu')
  const gpu = opts.withGpu ? placeManagedBuild(r.dir, 'gpu') : null
  installModel(r, 'ggml-base.bin')
  r.cfg.speechToText.model = 'base'
  r.cfg.speechToText.gpu = true
  return { ...r, live, cpu, gpu }
}

/** A finished managed install of `build` on Windows, as installWhisperServer leaves it. */
function placeManagedBuild(dataDir: string, build: 'cpu' | 'gpu', folder = build === 'gpu' ? whisperGpuServerDir(dataDir) : whisperServerDir(dataDir)): string {
  mkdirSync(join(folder, 'Release'), { recursive: true })
  writeFileSync(join(folder, 'Release', 'whisper-server.exe'), 'exe')
  writeFileSync(join(folder, '.turbollm-provisioned'), build === 'gpu' ? `${WHISPER_BUILD} cuda\n` : `${WHISPER_BUILD}\n`)
  return join(folder, 'Release', 'whisper-server.exe')
}

const CUDA_SIZE = 684913404

test('status says what the running whisper used, from its own start output: the adapter, the backend, its own memory', async () => {
  const r = windowsRig({ withGpu: true })
  assert.equal(r.service.status().stt.runningOn, null)
  await r.service.transcribeText(AUDIO)
  assert.deepEqual(r.service.status().stt.runningOn, { device: 'gpu', name: 'NVIDIA GeForce RTX 5070 Ti', backend: 'cuda', memory: 'dedicated' })
})

test('a GPU build whose start says it found no GPU is a GPU failure, and the next start is the CPU build', async () => {
  const live = liveServer(() => CUDA_NONE)
  const r = rig({
    resolve: undefined, platform: 'win32', arch: 'x64', env: { PATH: '' }, sys: () => NVIDIA, readMemory: async () => roomy,
    fetch: (async () => Response.json({ text: 'hi' })) as unknown as typeof fetch,
  }, live)
  const cpu = placeManagedBuild(r.dir, 'cpu')
  const gpu = placeManagedBuild(r.dir, 'gpu')
  installModel(r, 'ggml-base.bin')
  r.cfg.speechToText.gpu = true
  assert.equal((await r.service.transcribeText(AUDIO)).text, 'hi')
  assert.equal(r.service.status().stt.server.gpuError,
    'The GPU build could not use the GPU (whisper_backend_init_gpu: no GPU found). Speech-to-text is using the CPU.')
  await r.service.transcribeText(AUDIO)
  assert.deepEqual(live.launches.map((l) => [l.binPath, l.gpu]), [[gpu, true], [cpu, false]])
})

// ── a CPU whisper started for want of VRAM is not kept once the VRAM is free ──

/** Windows + NVIDIA with the CUDA build and the GPU option on, a card reading `card.now` (each reading counted), and the
 *  test's own clock: a reading is reused for 2 s, and `later()` moves past that. */
function vramRig(t: TestContext, over: Partial<VoiceServiceDeps> = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  /** `reading`, when set, is what nvidia-smi answers with instead of `now`: a test holds it to keep a read in flight. */
  const card = { now: roomy, reads: 0, reading: null as Promise<SttGpuMemoryReading> | null }
  const r = windowsRig({ withGpu: true, readMemory: async () => { card.reads++; return card.reading ?? card.now }, ...over })
  const ranOn = () => r.live.launches.map((l) => [l.binPath, l.gpu])
  return { ...r, card, ranOn, later: () => t.mock.timers.tick(2001) }
}

test('a CPU whisper started while an engine held the card moves to the GPU build once a reading shows the VRAM free', async (t) => {
  const r = vramRig(t)
  await r.service.transcribeText(AUDIO)
  await r.service.releaseGpu()
  r.card.now = full
  r.later()
  await r.service.transcribeText(AUDIO)
  assert.equal(r.service.status().stt.runningOn?.device, 'cpu')
  r.card.now = roomy
  r.later()
  await r.service.transcribeText(AUDIO)
  assert.equal(r.service.status().stt.runningOn?.device, 'cpu', 'this turn kept the CPU, reading the card in the background')
  await r.service.transcribeText(AUDIO)
  assert.deepEqual(r.ranOn(), [[r.gpu, true], [r.cpu, false], [r.cpu, false], [r.gpu, true]])
  assert.equal(r.service.status().stt.runningOn?.device, 'gpu')
})

test('a running CPU whisper is reused without waiting on a GPU reading: a stale one is refreshed in the background', async (t) => {
  const r = vramRig(t)
  r.card.now = full
  await r.service.transcribeText(AUDIO)
  r.later()
  r.card.reading = new Promise(() => {})
  const clip = r.service.transcribeText(AUDIO).then(() => 'answered')
  const outcome = await Promise.race([clip, new Promise((resolve) => setTimeout(() => resolve('waited on nvidia-smi'), 1000))])
  assert.equal(outcome, 'answered')
  assert.deepEqual(r.ranOn(), [[r.cpu, false], [r.cpu, false]])
})

test('a reading taken before an engine start ended does not move a CPU whisper onto the card that engine has since filled', async (t) => {
  let starting = false
  const r = vramRig(t, { engineStarting: () => starting })
  await r.service.transcribeText(AUDIO)
  starting = true
  await r.service.releaseGpu()
  r.later()
  await r.service.transcribeText(AUDIO)
  starting = false
  r.card.now = full
  r.later()
  assert.notEqual(r.service.status().stt.nextDevice?.reason, 'ok', 'the room read while the engine loaded is not shown as room now')
  await r.service.transcribeText(AUDIO)
  await r.service.transcribeText(AUDIO)
  assert.deepEqual(r.ranOn(), [[r.gpu, true], [r.cpu, false], [r.cpu, false], [r.cpu, false]])
})

test('a reading asked for while an engine started is not used for the next start once the engine has loaded', async (t) => {
  let starting = false
  const r = vramRig(t, { engineStarting: () => starting })
  await r.service.transcribeText(AUDIO)
  starting = true
  await r.service.releaseGpu()
  await r.service.transcribeText(AUDIO)
  await r.live.server.stop()
  starting = false
  r.card.now = full
  await r.service.transcribeText(AUDIO)
  assert.deepEqual(r.ranOn(), [[r.gpu, true], [r.cpu, false], [r.cpu, false]])
  assert.equal(r.service.status().stt.server.gpuError, null)
})

test('a reading still in flight from an engine start is not joined by the next start once the engine has loaded', async (t) => {
  let starting = false
  const r = vramRig(t, { engineStarting: () => starting })
  await r.service.transcribeText(AUDIO)
  starting = true
  await r.service.releaseGpu()
  const duringStart = deferred<SttGpuMemoryReading>()
  r.card.reading = duringStart.promise
  const clipDuringStart = r.service.transcribeText(AUDIO)
  starting = false
  r.card.reading = null
  r.card.now = full
  const clip = r.service.transcribeText(AUDIO)
  duringStart.resolve(roomy)
  await Promise.all([clipDuringStart, clip])
  assert.deepEqual(r.ranOn().slice(1), [[r.cpu, false], [r.cpu, false]])
})

test('Settings polled while an engine starts does not read the GPU', async (t) => {
  let starting = false
  const r = vramRig(t, { engineStarting: () => starting })
  await r.service.transcribeText(AUDIO)
  const reads = r.card.reads
  starting = true
  await r.service.releaseGpu()
  for (let i = 0; i < 3; i++) {
    r.service.status()
    await new Promise((resolve) => setImmediate(resolve))
  }
  assert.equal(r.card.reads, reads)
})

test('a running CPU whisper is not moved while an engine starts, even on a GPU that shares system memory', async (t) => {
  let starting = false
  const r = vramRig(t, { engineStarting: () => starting })
  await r.service.transcribeText(AUDIO)
  await r.service.releaseGpu()
  r.card.now = full
  r.later()
  await r.service.transcribeText(AUDIO)
  r.card.now = { memory: 'shared', freeVramMb: null }
  r.later()
  await waitFor('the shared-memory reading', () => r.service.status().stt.nextDevice?.memory === 'shared')
  starting = true
  await r.service.transcribeText(AUDIO)
  assert.deepEqual(r.ranOn(), [[r.gpu, true], [r.cpu, false], [r.cpu, false]])
  assert.deepEqual(r.live.calls, ['stop'], 'stopped once, by the engine start, and not again')
})

test('a GPU reading that fails keeps a running CPU whisper where it is: only a reading that shows room moves it', async (t) => {
  const r = vramRig(t)
  r.card.now = full
  await r.service.transcribeText(AUDIO)
  r.card.now = UNKNOWN_MEMORY
  r.later()
  await r.service.transcribeText(AUDIO)
  await r.service.transcribeText(AUDIO)
  assert.deepEqual(r.ranOn(), [[r.cpu, false], [r.cpu, false], [r.cpu, false]])
  assert.deepEqual(r.live.calls, [], 'never stopped')
})

test('an engine start that begins while the card is read does not move a running CPU whisper onto it', async (t) => {
  let starting = false
  const r = vramRig(t, { engineStarting: () => starting })
  r.card.now = full
  await r.service.transcribeText(AUDIO)
  r.later()
  const reading = deferred<SttGpuMemoryReading>()
  r.card.reading = reading.promise
  const clip = r.service.transcribeText(AUDIO)
  await new Promise((resolve) => setImmediate(resolve))
  starting = true
  await r.service.releaseGpu()
  reading.resolve(roomy)
  await clip
  assert.deepEqual(r.ranOn(), [[r.cpu, false], [r.cpu, false]])
})

test('a CPU whisper started for want of VRAM is reused, not restarted, while the card is still full', async (t) => {
  const r = vramRig(t)
  r.card.now = full
  await r.service.transcribeText(AUDIO)
  r.later()
  await r.service.transcribeText(AUDIO)
  assert.deepEqual(r.ranOn(), [[r.cpu, false], [r.cpu, false]])
  assert.deepEqual(r.live.calls, [], 'never stopped')
})

test('a running GPU whisper is reused without reading the GPU again', async (t) => {
  const r = vramRig(t)
  await r.service.transcribeText(AUDIO)
  const reads = r.card.reads
  r.later()
  await r.service.transcribeText(AUDIO)
  assert.equal(r.card.reads, reads)
  assert.deepEqual(r.ranOn(), [[r.gpu, true], [r.gpu, true]])
})

test('with the GPU option off a running CPU whisper is reused without reading the GPU', async (t) => {
  const r = vramRig(t)
  r.cfg.speechToText.gpu = false
  await r.service.transcribeText(AUDIO)
  r.later()
  await r.service.transcribeText(AUDIO)
  assert.equal(r.card.reads, 0)
  assert.deepEqual(r.ranOn(), [[r.cpu, false], [r.cpu, false]])
})

test('a system whisper-server told to keep off a full card is reused without reading the GPU again: it has no GPU build to move to', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const r = purposeRig(full, { resolve: () => FOUND })
  await r.service.transcribeText(AUDIO)
  const reads = r.reads()
  t.mock.timers.tick(2001)
  await r.service.transcribeText(AUDIO)
  assert.equal(r.reads(), reads)
  assert.deepEqual(r.launches.map((l) => [l.binPath, l.gpu]), [[BIN, false], [BIN, false]])
})

test('gpuBuild: installed with the backend its marker names, available where the table offers one, none elsewhere', () => {
  const installed = windowsRig({ withGpu: true }).service.status().stt.server
  assert.deepEqual(installed.gpuBuild, { state: 'installed', backend: 'cuda', sizeBytes: CUDA_SIZE, installing: null, installError: null })
  assert.equal(installed.gpu, true)

  const available = windowsRig().service.status().stt.server
  assert.deepEqual(available.gpuBuild, { state: 'available', backend: 'cuda', sizeBytes: CUDA_SIZE, installing: null, installError: null })
  assert.equal(available.gpu, true)

  const amd = windowsRig({ card: AMD }).service.status().stt.server
  assert.deepEqual(amd.gpuBuild, { state: 'none', backend: null, sizeBytes: null, installing: null, installError: null })
  assert.equal(amd.gpu, false, 'a managed CPU-only install on a box with no GPU build to offer')

  assert.equal(rig().service.status().stt.server.gpuBuild.state, 'none', 'linux')
})

test('the Android app\'s Vulkan pair is an installed GPU build of no download size', () => {
  assert.deepEqual(gpuRig(true).service.status().stt.server.gpuBuild, { state: 'installed', backend: 'vulkan', sizeBytes: null, installing: null, installError: null })
  assert.equal(gpuRig(false).service.status().stt.server.gpuBuild.state, 'none')
})

test('a system whisper-server has no GPU build to install, and the GPU option still applies to it', () => {
  const { server } = rig({ resolve: () => FOUND, platform: 'darwin', arch: 'arm64' }).service.status().stt
  assert.equal(server.gpuBuild.state, 'none')
  assert.equal(server.gpu, true)
})

test('installing the GPU build is refused where none is offered, and without the managed CPU build beside it', () => {
  let installs = 0
  const install: VoiceServiceDeps['install'] = async () => { installs++; return { path: BIN, version: '' } }
  assert.throws(() => rig({ install }).service.startServerInstall('gpu'),
    (e: unknown) => e instanceof VoiceError && e.status === 400 && e.code === 'not_installable')
  const noCpu = rig({ install, platform: 'win32', arch: 'x64', sys: () => NVIDIA })
  assert.throws(() => noCpu.service.startServerInstall('gpu'), (e: unknown) => e instanceof VoiceError && e.status === 409
    && e.code === 'cpu_build_required' && e.message === 'Install whisper-server first (Settings → Voice → Advanced). The GPU build runs beside it and falls back to it.')
  assert.equal(noCpu.service.status().stt.server.gpuBuild.installing, null)
  assert.equal(installs, 0)
})

test('the GPU build installs beside the CPU one without stopping it, shows its own progress, and a cancel stops it', async () => {
  const gate = deferred()
  const seen: { build?: string; vendor?: string; inUse?: boolean }[] = []
  const r = windowsRig({
    install: (async (_dir, onProgress, signal, deps, build) => {
      seen.push({ build, vendor: deps?.vendor, inUse: deps?.inUse?.() })
      onProgress?.({ phase: 'downloading', pct: 0.25 })
      signal?.addEventListener('abort', () => gate.reject(new DOMException('aborted', 'AbortError')))
      await gate.promise
      return { path: BIN, version: WHISPER_BUILD }
    }) as VoiceServiceDeps['install'],
  })
  r.service.startServerInstall('gpu')
  await waitFor('the install to start', () => seen.length === 1)
  assert.deepEqual(seen, [{ build: 'gpu', vendor: 'nvidia', inUse: false }])
  const { server } = r.service.status().stt
  assert.deepEqual(server.gpuBuild.installing, { phase: 'downloading', pct: 0.25 })
  assert.equal(server.installing, null, 'the CPU build is not being installed')
  assert.deepEqual(r.live.calls, [], 'nothing was stopped')
  assert.equal(r.service.cancelServerInstall(), true)
  await waitFor('the install to end', () => r.service.status().stt.server.gpuBuild.installing === null)
  assert.equal(r.service.status().stt.server.gpuBuild.installError, null)
})

test('a GPU install while a CPU transcription runs leaves the transcription to finish', async () => {
  const answer = deferred<Response>()
  const r = windowsRig({ answer: () => answer.promise, install: async () => ({ path: BIN, version: WHISPER_BUILD }) })
  r.cfg.speechToText.gpu = false
  const transcription = r.service.transcribeText(AUDIO)
  await waitFor('the transcription to start', () => r.live.launches.length === 1)
  r.service.startServerInstall('gpu')
  await waitFor('the install to end', () => r.service.status().stt.server.gpuBuild.installing === null)
  answer.resolve(Response.json({ text: 'kept' }))
  assert.equal((await transcription).text, 'kept')
  assert.deepEqual(r.live.calls, [])
})

test('a GPU install while the GPU build runs waits beside it, and is swapped in, warmed and run at the next GPU start', async () => {
  let inUse: boolean | undefined
  const r = windowsRig({
    withGpu: true,
    install: (async (dir, _p, _s, deps) => {
      inUse = deps?.inUse?.()
      placeManagedBuild(dir, 'gpu', `${whisperGpuServerDir(dir)}.pending`)
      writeFileSync(join(`${whisperGpuServerDir(dir)}.pending`, 'Release', 'new-build'), 'x')
      return { path: BIN, version: WHISPER_BUILD }
    }) as VoiceServiceDeps['install'],
  })
  await r.service.transcribeText(AUDIO)
  r.service.startServerInstall('gpu')
  await waitFor('the install to end', () => r.service.status().stt.server.gpuBuild.installing === null)
  assert.equal(inUse, true)
  assert.deepEqual(r.live.calls, [], 'the running GPU build was not stopped')
  assert.equal(existsSync(join(whisperGpuServerDir(r.dir), 'Release', 'new-build')), false)

  await r.service.releaseGpu()
  await r.service.transcribeText(AUDIO)
  assert.ok(existsSync(join(whisperGpuServerDir(r.dir), 'Release', 'new-build')), 'swapped in before the GPU build started again')
  assert.equal(r.live.launches.at(-1)?.gpu, false, 'the new build is warmed first; the request meanwhile runs on the CPU')
  await waitFor('the warm-up to end', () => r.service.status().stt.gpuWarmup === null)
  await r.service.transcribeText(AUDIO)
  assert.equal(r.live.launches.at(-1)?.binPath, r.gpu)
})

test('removing the GPU build deletes only its folder, stopping it first if it runs', async () => {
  const r = windowsRig({ withGpu: true })
  await r.service.transcribeText(AUDIO)
  await r.service.removeServer('gpu')
  assert.deepEqual(r.live.calls, ['stop'])
  assert.equal(existsSync(whisperGpuServerDir(r.dir)), false)
  assert.ok(existsSync(r.cpu))
})

test('releaseGpu stops a GPU whisper and says it freed VRAM; it leaves a CPU one running and says it freed none', async () => {
  const onGpu = windowsRig({ withGpu: true })
  await onGpu.service.transcribeText(AUDIO)
  assert.equal(await onGpu.service.releaseGpu(), true)
  assert.deepEqual(onGpu.live.calls, ['stop'])

  const onCpu = windowsRig({ withGpu: true })
  onCpu.cfg.speechToText.gpu = false
  await onCpu.service.transcribeText(AUDIO)
  assert.equal(await onCpu.service.releaseGpu(), false)
  assert.deepEqual(onCpu.live.calls, [])
})

test('releaseGpu with no whisper running frees nothing and says so', async () => {
  const r = windowsRig({ withGpu: true })
  assert.equal(await r.service.releaseGpu(), false)
  assert.deepEqual(r.live.calls, [])
})

test('releaseGpu lets a GPU transcription in flight finish before it stops whisper', async () => {
  const answer = deferred<Response>()
  const r = windowsRig({ withGpu: true, answer: () => answer.promise })
  const transcription = r.service.transcribeText(AUDIO)
  await waitFor('the transcription to start', () => r.live.launches.length === 1)
  let released = false
  const release = r.service.releaseGpu().then(() => { released = true })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(released, false)
  assert.deepEqual(r.live.calls, [])
  answer.resolve(Response.json({ text: 'finished' }))
  assert.equal((await transcription).text, 'finished')
  await release
  assert.deepEqual(r.live.calls, ['stop'])
})

test('releaseGpu stops a GPU whisper that never answers after 5 seconds; the clip is done on the CPU and is no GPU failure', async (t) => {
  const r = windowsRig({ withGpu: true, answer: async () => {
    if (r.live.launches.length === 1) return new Promise<never>(() => {})
    return Response.json({ text: 'on the cpu' })
  } })
  const transcription = r.service.transcribeText(AUDIO)
  await waitFor('the transcription to start', () => r.live.launches.length === 1)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const release = r.service.releaseGpu()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(r.live.calls, [], 'still waiting')
  t.mock.timers.tick(5000)
  await release
  t.mock.timers.reset()
  assert.equal((await transcription).text, 'on the cpu')
  assert.deepEqual(r.live.calls, ['stop'])
  assert.deepEqual(r.live.launches.map((l) => [l.binPath, l.gpu]), [[r.gpu, true], [r.cpu, false]])
  assert.equal(r.service.status().stt.server.gpuError, null)
})

test('a first GPU transcription that takes 46 seconds (the GPU compiling its kernels) succeeds and is no GPU failure', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const r = windowsRig({ withGpu: true, answer: () => new Promise((resolve) => setTimeout(() => resolve(Response.json({ text: 'compiled' })), 46_000)) })
  const first = r.service.transcribeText(AUDIO)
  for (let i = 0; i < 20 && r.live.launches.length === 0; i++) await new Promise((resolve) => setImmediate(resolve))
  t.mock.timers.tick(46_000)
  assert.equal((await first).text, 'compiled')
  assert.equal(r.service.status().stt.server.gpuError, null)
  const second = r.service.transcribeText(AUDIO)
  for (let i = 0; i < 20 && r.live.launches.length === 1; i++) await new Promise((resolve) => setImmediate(resolve))
  t.mock.timers.tick(46_000)
  assert.equal((await second).text, 'compiled')
  assert.deepEqual(r.live.launches.map((l) => l.binPath), [r.gpu, r.gpu])
})

// ── the GPU warm-up (OR-24: "Warm it in the background") ──

const WARMUP_PORT = 7777

/** The warm-up's own server: answers on WARMUP_PORT; `gate` holds each warm-up until the test lets it answer. */
function warmupServer(printed: string[] = CUDA_FOUND) {
  const live = liveServer(() => printed)
  const server = live.server as unknown as { use: <T>(l: WhisperLaunch, w: (port: number) => Promise<T>) => Promise<T> }
  const use = server.use.bind(server)
  server.use = (l, work) => use(l, () => work(WARMUP_PORT))
  return live
}

/** Windows + NVIDIA with the CPU and CUDA builds, turbo for dictation and base.en installed, English, the GPU option on,
 *  a card with `memory`, a warm-up server whose answers wait for `release()`, and a settings watcher to fire. */
function warmRig(memory: SttGpuMemoryReading = roomy, over: Partial<VoiceServiceDeps> & { warmupPrinted?: string[] } = {}) {
  const warm = warmupServer(over.warmupPrinted)
  let pending: Array<() => void> = []
  let settingsChanged = () => {}
  const r = windowsRig({
    withGpu: true,
    readMemory: async () => memory,
    warmupServer: warm.server,
    watchSettings: (onChange) => { settingsChanged = onChange; return () => {} },
    fetch: (async (url: string, init?: RequestInit) => {
      if (!url.includes(`:${WARMUP_PORT}/`)) return Response.json({ text: 'spoken' })
      await new Promise<void>((resolve, reject) => {
        pending.push(resolve)
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      })
      return Response.json({ text: '' })
    }) as unknown as typeof fetch,
    ...over,
  })
  installModel(r, 'ggml-large-v3-turbo-q5_0.bin')
  installModel(r, 'ggml-base.en.bin')
  r.cfg.speechToText.model = 'large-v3-turbo-q5_0'
  r.cfg.speechToText.language = 'en'
  const warmed = () => warm.launches.map((l) => l.modelPath.slice(r.modelsDir.length + 1))
  const answerWarmups = async () => {
    await waitFor('a warm-up to be asked', () => pending.length > 0)
    for (const resolve of pending.splice(0)) resolve()
  }
  const settled = () => waitFor('the warm-ups to end', () => r.service.status().stt.gpuWarmup === null && pending.length === 0)
  /** What a daemon started with this setup would have seen and warmed: the tests count from here. */
  const baseline = async () => {
    settingsChanged()
    for (let i = 0; i < 10; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
      for (const resolve of pending.splice(0)) resolve()
    }
    await settled()
    warm.launches.length = 0
    warm.calls.length = 0
  }
  return { ...r, warm, warmed, answerWarmups, settled, baseline, changeSettings: () => settingsChanged() }
}

/** A finished GPU-build install, as the install job reports it. */
const gpuInstalled: VoiceServiceDeps['install'] = async () => ({ path: BIN, version: WHISPER_BUILD })

async function installGpuBuild(r: ReturnType<typeof warmRig>): Promise<void> {
  r.service.startServerInstall('gpu')
  await waitFor('the install to end', () => r.service.status().stt.server.gpuBuild.installing === null)
}

test('a finished GPU install warms the conversation model then the dictation model on the GPU, one at a time', async () => {
  const r = warmRig(roomy, { install: gpuInstalled })
  r.cfg.speechToText.conversationModel = 'base.en'
  await installGpuBuild(r)
  await waitFor('the first warm-up', () => r.warm.launches.length === 1)
  assert.deepEqual(r.service.status().stt.gpuWarmup, { model: 'base.en', backend: 'cuda' })
  assert.deepEqual(r.warm.launches.map((l) => [l.binPath, l.gpu]), [[r.gpu, true]])
  await r.answerWarmups()
  await waitFor('the second warm-up', () => r.warm.launches.length === 2)
  assert.deepEqual(r.service.status().stt.gpuWarmup, { model: 'large-v3-turbo-q5_0', backend: 'cuda' })
  await r.answerWarmups()
  await r.settled()
  assert.deepEqual(r.warmed(), ['ggml-base.en.bin', 'ggml-large-v3-turbo-q5_0.bin'])
  assert.ok(r.warm.calls.includes('stop'), 'the warm-up process does not outlive its answer')
})

test('a conversation transcribed while its model warms runs on the CPU, and on the GPU once the warm-up has answered', async () => {
  const r = warmRig(roomy, { install: gpuInstalled })
  await installGpuBuild(r)
  await waitFor('the warm-up', () => r.warm.launches.length === 1)
  assert.equal((await r.service.transcribeText(AUDIO, conversation)).text, 'spoken')
  assert.deepEqual([r.live.launches.at(-1)?.binPath, r.live.launches.at(-1)?.gpu], [r.cpu, false])
  assert.equal(r.service.status().stt.server.gpuError, null)
  assert.equal(r.service.status().stt.runningOn?.device, 'cpu')
  await r.answerWarmups()
  await r.settled()
  await r.service.transcribeText(AUDIO, conversation)
  assert.deepEqual([r.live.launches.at(-1)?.binPath, r.live.launches.at(-1)?.gpu], [r.gpu, true])
  assert.equal(r.service.status().stt.runningOn?.device, 'gpu')
})

test('changing the conversation model to another installed one warms it once; saving the same model again does not', async () => {
  const r = warmRig()
  await r.baseline()
  installModel(r, 'ggml-small.en.bin')
  r.cfg.speechToText.conversationModel = 'small.en'
  r.changeSettings()
  await r.answerWarmups()
  await r.settled()
  r.changeSettings()
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.deepEqual(r.warmed(), ['ggml-small.en.bin'])
})

test('a GPU that shares system memory is warmed too', async () => {
  const r = warmRig({ memory: 'shared', freeVramMb: null })
  await r.baseline()
  installModel(r, 'ggml-small.en.bin')
  r.cfg.speechToText.conversationModel = 'small.en'
  r.changeSettings()
  await r.answerWarmups()
  await r.settled()
  assert.deepEqual(r.warmed(), ['ggml-small.en.bin'])
})

test('no warm-up where the model would not run on the GPU: a full card, an engine starting, the option off, no GPU build', async () => {
  const cases: Array<[string, () => ReturnType<typeof warmRig>]> = [
    ['full card', () => warmRig(full)],
    ['engine starting', () => warmRig(roomy, { engineStarting: () => true })],
    ['option off', () => { const r = warmRig(); r.cfg.speechToText.gpu = false; return r }],
    ['no GPU build', () => { const r = warmRig(); rmSync(whisperGpuServerDir(r.dir), { recursive: true }); return r }],
  ]
  for (const [why, make] of cases) {
    const r = make()
    await r.baseline()
    installModel(r, 'ggml-small.en.bin')
    r.cfg.speechToText.conversationModel = 'small.en'
    r.changeSettings()
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.deepEqual(r.warmed(), [], why)
    assert.equal(r.service.status().stt.gpuWarmup, null, why)
  }
})

test('releaseGpu stops a running warm-up at once; the model is warmed again on its next use, and not a second time', async () => {
  const r = warmRig()
  await r.baseline()
  installModel(r, 'ggml-small.en.bin')
  r.cfg.speechToText.conversationModel = 'small.en'
  r.changeSettings()
  await waitFor('the warm-up', () => r.warm.launches.length === 1)
  assert.equal(await r.service.releaseGpu(), true, 'a stopped GPU warm-up freed VRAM')
  await waitFor('the warm-up to end', () => r.service.status().stt.gpuWarmup === null)
  assert.ok(r.warm.calls.includes('stop'))

  await r.service.transcribeText(AUDIO, conversation)
  await waitFor('the retry', () => r.warm.launches.length === 2)
  assert.equal(r.live.launches.at(-1)?.gpu, false, 'the use that retried it runs on the CPU while it warms')
  await r.service.releaseGpu()
  await waitFor('the retry to end', () => r.service.status().stt.gpuWarmup === null)

  await r.service.transcribeText(AUDIO, conversation)
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(r.warm.launches.length, 2, 'cut twice: not warmed again')
  assert.equal(r.live.launches.at(-1)?.gpu, true, 'the first real request takes the GPU, as D8 allows')
})

test('a warm-up whose start found no GPU is a GPU failure and is not tried again', async () => {
  const r = warmRig(roomy, { warmupPrinted: CUDA_NONE })
  installModel(r, 'ggml-small.en.bin')
  r.cfg.speechToText.conversationModel = 'small.en'
  r.changeSettings()
  await r.answerWarmups()
  await r.settled()
  assert.match(r.service.status().stt.server.gpuError ?? '', /could not use the GPU/)
})

test('a warm-up dropped from the queue while an engine starts is owed: the next use warms it and runs on the CPU meanwhile', async () => {
  let starting = false
  const r = warmRig(roomy, { install: gpuInstalled, engineStarting: () => starting })
  r.cfg.speechToText.conversationModel = 'base.en'
  await installGpuBuild(r)
  await waitFor('the base.en warm-up', () => r.warm.launches.length === 1)
  starting = true
  await r.service.releaseGpu()
  await waitFor('the cut warm-up to end', () => r.service.status().stt.gpuWarmup === null)
  assert.deepEqual(r.warmed(), ['ggml-base.en.bin'], 'turbo was not warmed while the engine started')

  starting = false
  await r.service.transcribeText(AUDIO)
  assert.deepEqual([r.live.launches.at(-1)?.binPath, r.live.launches.at(-1)?.gpu], [r.cpu, false])
  await waitFor('the owed turbo warm-up', () => r.warm.launches.length === 2)
  assert.equal(r.warmed()[1], 'ggml-large-v3-turbo-q5_0.bin')
  await r.answerWarmups()
  await r.settled()
  await r.service.transcribeText(AUDIO)
  assert.deepEqual([r.live.launches.at(-1)?.binPath, r.live.launches.at(-1)?.gpu], [r.gpu, true])
})

test('a settings change while an engine starts warms nothing then, and the next use after the start warms its model', async () => {
  let starting = true
  let reads = 0
  const r = warmRig(roomy, { engineStarting: () => starting, readMemory: async () => { reads++; return roomy } })
  r.changeSettings()
  await waitFor('the change to read the card', () => reads === 1)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(r.warmed(), [])

  starting = false
  await r.service.transcribeText(AUDIO)
  assert.deepEqual([r.live.launches.at(-1)?.binPath, r.live.launches.at(-1)?.gpu], [r.cpu, false])
  await waitFor('the owed warm-up', () => r.warm.launches.length === 1)
  assert.deepEqual(r.warmed(), ['ggml-large-v3-turbo-q5_0.bin'])
  await r.answerWarmups()
  await r.settled()
  await r.service.transcribeText(AUDIO)
  assert.deepEqual([r.live.launches.at(-1)?.binPath, r.live.launches.at(-1)?.gpu], [r.gpu, true])
})

test('a model the freed VRAM moves onto the GPU is warmed, its transcription running on the CPU meanwhile', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let memory = full
  const r = warmRig(full, { readMemory: async () => memory })
  r.changeSettings()
  await waitFor('the change to read a full card', () => r.service.status().stt.nextDevice?.freeVramMb === 30)
  memory = roomy
  t.mock.timers.tick(2001) // past the 2 s a reading is reused

  await r.service.transcribeText(AUDIO)
  assert.deepEqual([r.live.launches.at(-1)?.binPath, r.live.launches.at(-1)?.gpu], [r.cpu, false])
  await waitFor('the warm-up', () => r.warm.launches.length === 1)
  assert.deepEqual(r.warmed(), ['ggml-large-v3-turbo-q5_0.bin'])
  await r.answerWarmups()
  await r.settled()
  await r.service.transcribeText(AUDIO)
  assert.deepEqual([r.live.launches.at(-1)?.binPath, r.live.launches.at(-1)?.gpu], [r.gpu, true])
})

test('while a warm-up holds VRAM, a model that has never answered on the GPU runs on the CPU: no JIT in the turn, no restart after', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  let warming = (): boolean => false
  const r = warmRig(roomy, {
    readMemory: async () => ({ memory: 'dedicated', freeVramMb: warming() ? 1000 : 2200 }),
  })
  warming = () => r.warm.server.launch() !== null
  r.changeSettings()
  await waitFor('the turbo warm-up', () => r.service.status().stt.gpuWarmup?.model === 'large-v3-turbo-q5_0')
  t.mock.timers.tick(2001)
  await r.service.transcribeText(AUDIO, conversation)
  assert.deepEqual([r.live.launches.at(-1)?.binPath, r.live.launches.at(-1)?.gpu], [r.cpu, false], 'base.en fits beside the warm-up, unwarmed')
  await r.answerWarmups()
  await r.settled()
  t.mock.timers.tick(2001)
  await r.service.transcribeText(AUDIO, conversation)
  const last = r.live.launches.at(-1)
  assert.deepEqual([last?.binPath, last?.gpu, last?.modelPath.endsWith('ggml-large-v3-turbo-q5_0.bin')], [r.gpu, true, true])
})

test('a running CPU whisper whose model has never answered on the GPU is warmed before it moves, its turns on the CPU until then', async () => {
  let starting = true
  const r = warmRig(roomy, { engineStarting: () => starting })
  await r.service.transcribeText(AUDIO)
  starting = false
  await r.service.transcribeText(AUDIO)
  assert.equal(r.service.status().stt.gpuWarmup, null, 'the reading taken while the engine started is not trusted')
  await r.service.transcribeText(AUDIO)
  assert.deepEqual([r.live.launches.at(-1)?.binPath, r.live.launches.at(-1)?.gpu], [r.cpu, false], 'no JIT in this turn')
  assert.deepEqual(r.service.status().stt.gpuWarmup, { model: 'large-v3-turbo-q5_0', backend: 'cuda' })
  await r.answerWarmups()
  await r.settled()
  await r.service.transcribeText(AUDIO)
  assert.deepEqual([r.live.launches.at(-1)?.binPath, r.live.launches.at(-1)?.gpu], [r.gpu, true])
})

test('a running CPU whisper whose model cannot be warmed any more (cut twice) moves to the GPU, as a first request may', async () => {
  let starting = false
  const r = warmRig(roomy, { engineStarting: () => starting })
  r.changeSettings()
  await waitFor('the warm-up', () => r.service.status().stt.gpuWarmup !== null)
  await r.service.releaseGpu()
  await waitFor('the cut warm-up to end', () => r.service.status().stt.gpuWarmup === null)
  await r.service.transcribeText(AUDIO)
  await waitFor('the retried warm-up', () => r.service.status().stt.gpuWarmup !== null)
  await r.service.releaseGpu()
  await waitFor('the second cut to end', () => r.service.status().stt.gpuWarmup === null)

  starting = true
  await r.service.transcribeText(AUDIO)
  assert.equal(r.live.launches.at(-1)?.gpu, false)
  starting = false
  await r.service.transcribeText(AUDIO)
  assert.equal(r.live.launches.at(-1)?.gpu, false, 'the card is read again after the start first')
  await r.service.transcribeText(AUDIO)
  assert.deepEqual([r.live.launches.at(-1)?.binPath, r.live.launches.at(-1)?.gpu], [r.gpu, true])
  assert.equal(r.warm.launches.length, 2, 'not warmed a third time')
})

test('a reading asked for while an engine started warms nothing, though it shows room the last reading did not', async () => {
  let starting = false
  let reading: Promise<SttGpuMemoryReading> = Promise.resolve(full)
  const r = warmRig(full, { engineStarting: () => starting, readMemory: () => reading })
  r.changeSettings()
  await waitFor('the baseline reading', () => r.service.status().stt.nextDevice?.freeVramMb === 30)
  starting = true
  await r.service.releaseGpu()
  const duringStart = deferred<SttGpuMemoryReading>()
  reading = duringStart.promise
  const clip = r.service.transcribeText(AUDIO)
  starting = false
  duringStart.resolve(roomy)
  await clip
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.deepEqual(r.warmed(), [])
})

test('the first reading after a start is the baseline: a roomy card sends the first dictation to the GPU with no warm-up', async () => {
  const r = warmRig(roomy)
  await r.service.transcribeText(AUDIO)
  assert.deepEqual([r.live.launches.at(-1)?.binPath, r.live.launches.at(-1)?.gpu], [r.gpu, true])
  assert.equal(r.warm.launches.length, 0)
})

test('warm() starting the GPU build transcribes nothing, so a later settings change still warms that model', async () => {
  const r = warmRig()
  r.service.warm('dictation')
  await waitFor('whisper to start', () => r.live.launches.length === 1)
  assert.equal(r.live.launches[0].gpu, true)
  r.cfg.speechToText.conversationModel = 'base.en'
  r.changeSettings()
  await r.answerWarmups()
  await waitFor('the second warm-up', () => r.warm.launches.length === 2)
  await r.answerWarmups()
  await r.settled()
  assert.deepEqual(r.warmed(), ['ggml-base.en.bin', 'ggml-large-v3-turbo-q5_0.bin'])
})

/** Starts the warm-ups of base.en (running) then turbo (queued), and records whether the GPU build's folder and the
 *  base.en file were still there when the warm-up server was first stopped. */
async function warmingBaseEn(r: ReturnType<typeof warmRig>) {
  const atFirstStop: { gpuFolder?: boolean; model?: boolean } = {}
  const stop = r.warm.server.stop.bind(r.warm.server)
  r.warm.server.stop = async () => {
    atFirstStop.gpuFolder ??= existsSync(whisperGpuServerDir(r.dir))
    atFirstStop.model ??= existsSync(join(r.modelsDir, 'ggml-base.en.bin'))
    return stop()
  }
  r.cfg.speechToText.conversationModel = 'base.en'
  r.changeSettings()
  await waitFor('the base.en warm-up', () => r.warm.launches.length === 1)
  return atFirstStop
}

test('removing the GPU build stops the warm-up running from it first, drops the queued one, and shows no warm-up after', async () => {
  const r = warmRig()
  const atFirstStop = await warmingBaseEn(r)
  await r.service.removeServer('gpu')
  assert.equal(atFirstStop.gpuFolder, true, 'stopped before the folder was deleted')
  assert.equal(r.service.status().stt.gpuWarmup, null)
  assert.equal(r.warm.launches.length, 1, 'the queued turbo warm-up did not start from the removed build')
  assert.equal(existsSync(whisperGpuServerDir(r.dir)), false)
})

test('a GPU install stops a warm-up running from the GPU build before the install runs', async () => {
  const seen: { warmupStopped?: boolean; gpuWarmup?: unknown } = {}
  const r = warmRig(roomy, {
    install: (async () => {
      seen.warmupStopped = r.warm.calls.includes('stop')
      seen.gpuWarmup = r.service.status().stt.gpuWarmup
      return { path: BIN, version: WHISPER_BUILD }
    }) as VoiceServiceDeps['install'],
  })
  await warmingBaseEn(r)
  await installGpuBuild(r)
  assert.deepEqual(seen, { warmupStopped: true, gpuWarmup: null })
})

test('deleting the model a warm-up runs stops that warm-up before the file goes', async () => {
  const r = warmRig()
  const atFirstStop = await warmingBaseEn(r)
  await r.service.deleteModel('base.en')
  assert.equal(atFirstStop.model, true, 'stopped before the file was deleted')
  assert.notEqual(r.service.status().stt.gpuWarmup?.model, 'base.en')
  assert.equal(existsSync(join(r.modelsDir, 'ggml-base.en.bin')), false)
})

test('changing the conversation model away from one still warming stops that warm-up and warms the new model at once', async () => {
  const r = warmRig()
  await warmingBaseEn(r)
  r.cfg.speechToText.conversationModel = 'large-v3-turbo-q5_0'
  r.changeSettings()
  await waitFor('the turbo warm-up', () => r.service.status().stt.gpuWarmup?.model === 'large-v3-turbo-q5_0')
  assert.deepEqual(r.warmed(), ['ggml-base.en.bin', 'ggml-large-v3-turbo-q5_0.bin'])

  await r.service.transcribeText(AUDIO, conversation)
  assert.deepEqual([r.live.launches.at(-1)?.binPath, r.live.launches.at(-1)?.gpu], [r.cpu, false])
  await r.answerWarmups()
  await r.settled()
  await r.service.transcribeText(AUDIO, conversation)
  assert.deepEqual([r.live.launches.at(-1)?.binPath, r.live.launches.at(-1)?.gpu], [r.gpu, true])
})

test('a warm-up stopped because its model went out of use is not a cut: back in use, it keeps both of its tries', async () => {
  const r = warmRig()
  await warmingBaseEn(r)
  r.cfg.speechToText.conversationModel = 'large-v3-turbo-q5_0'
  r.changeSettings()
  await waitFor('the turbo warm-up', () => r.service.status().stt.gpuWarmup?.model === 'large-v3-turbo-q5_0')
  await r.answerWarmups()
  await r.settled()
  r.cfg.speechToText.conversationModel = 'base.en'
  r.changeSettings()
  await waitFor('base.en warmed again', () => r.service.status().stt.gpuWarmup?.model === 'base.en')
  await r.service.releaseGpu()
  await waitFor('the cut warm-up to end', () => r.service.status().stt.gpuWarmup === null)

  await r.service.transcribeText(AUDIO, conversation)
  assert.equal(r.live.launches.at(-1)?.gpu, false, 'cut once: warmed again on this use, on the CPU meanwhile')
  assert.deepEqual(r.warmed(), ['ggml-base.en.bin', 'ggml-large-v3-turbo-q5_0.bin', 'ggml-base.en.bin', 'ggml-base.en.bin'])
})

/** Lets the service's promises run while `setTimeout` is mocked (waitFor sleeps on it), until `cond` holds. */
async function flushUntil(what: string, cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((resolve) => setImmediate(resolve))
  assert.ok(cond(), `never saw ${what}`)
}

test('a warm-up that never answers is given up after three minutes, and its model is warmed again on its next use', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const r = warmRig()
  r.changeSettings()
  await flushUntil('the turbo warm-up', () => r.service.status().stt.gpuWarmup?.model === 'large-v3-turbo-q5_0')
  t.mock.timers.tick(3 * 60_000 - 1)
  await flushUntil('the warm-up still running just before its deadline', () => r.service.status().stt.gpuWarmup !== null)
  t.mock.timers.tick(1)
  await flushUntil('the hung warm-up to end', () => r.service.status().stt.gpuWarmup === null)
  assert.ok(r.warm.calls.includes('stop'), 'the hung warm-up process is stopped')

  await r.service.transcribeText(AUDIO)
  assert.deepEqual([r.live.launches.at(-1)?.binPath, r.live.launches.at(-1)?.gpu], [r.cpu, false])
  await flushUntil('the retried warm-up', () => r.warm.launches.length === 2)
})

test('a warm-up that fails says why in the daemon log: a hung one, that it did not answer in time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const warn = t.mock.method(console, 'warn', () => {})
  const r = warmRig()
  r.changeSettings()
  await flushUntil('the turbo warm-up', () => r.service.status().stt.gpuWarmup !== null)
  t.mock.timers.tick(3 * 60_000)
  await flushUntil('the hung warm-up to end', () => r.service.status().stt.gpuWarmup === null)
  const logged = warn.mock.calls.map((call) => String(call.arguments[0]))
  assert.ok(logged.some((line) => /warm-up of large-v3-turbo-q5_0 failed: .*did not answer .*within 180 s/.test(line)), logged.join('\n'))
})

test('a warm-up stopped on purpose is logged as stopped and why, never as a failure', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  const info = t.mock.method(console, 'info', () => {})
  const r = warmRig()
  r.changeSettings()
  await waitFor('the warm-up', () => r.service.status().stt.gpuWarmup !== null)
  await r.service.releaseGpu()
  await waitFor('the warm-up to end', () => r.service.status().stt.gpuWarmup === null)
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments[0]), [])
  assert.match(String(info.mock.calls.at(-1)?.arguments[0]), /warm-up of large-v3-turbo-q5_0 was stopped: an engine is starting/)
})

test('shutting down stops the running warm-up and starts no queued one, and logs nothing about them', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  const info = t.mock.method(console, 'info', () => {})
  const r = warmRig()
  await warmingBaseEn(r)
  await r.service.stop()
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.deepEqual(r.warmed(), ['ggml-base.en.bin'], 'the queued turbo warm-up never started')
  assert.equal(r.service.status().stt.gpuWarmup, null)
  assert.deepEqual([...warn.mock.calls, ...info.mock.calls].map((call) => call.arguments[0]), [])
})

test('a GPU build that fails to swap in at the next start leaves the transcription on the current build', async () => {
  const r = windowsRig({ withGpu: true, promote: async () => { throw new Error('EBUSY: resource busy or locked') } })
  assert.equal((await r.service.transcribeText(AUDIO)).text, 'hi')
  assert.deepEqual([r.live.launches.at(-1)?.binPath, r.live.launches.at(-1)?.gpu], [r.gpu, true])
})

/** Makes a liveServer start a different launch as WhisperServer.ensure does: after what it answers has finished, once
 *  `beforeSpawn` settles (its free port being found), and only if the service's start gate allows it. */
function gateStarts(live: ReturnType<typeof liveServer>, service: () => VoiceService, beforeSpawn: () => Promise<void> = async () => {}) {
  type Use = <T>(l: WhisperLaunch, w: (port: number) => Promise<T>) => Promise<T>
  const server = live.server as unknown as { use: Use; launch(): WhisperLaunch | null; whenIdle(): Promise<void> }
  const use = server.use.bind(server)
  server.use = async (l, work) => {
    const running = server.launch()
    if (!running || !sameLaunch(running, l)) {
      await server.whenIdle()
      await beforeSpawn()
      if (!service().mayStartWhisper(l)) throw new WhisperStartCancelled()
    }
    return use(l, work)
  }
}

test('a GPU start decided before an engine start began is not spawned after it: the clip is done on the CPU, no GPU failure', async () => {
  let starting = true
  const dictation = deferred<Response>()
  let answers = 0
  const r = windowsRig({ withGpu: true, engineStarting: () => starting,
    answer: async () => (++answers === 1 ? dictation.promise : Response.json({ text: 'spoken' })) })
  gateStarts(r.live, () => r.service)
  const first = r.service.transcribeText(AUDIO)
  await waitFor('the CPU dictation', () => r.live.launches.length === 1)
  assert.equal(r.live.launches[0].gpu, false)

  starting = false
  const conversationClip = r.service.transcribeText(AUDIO, conversation)
  await new Promise((resolve) => setImmediate(resolve))
  starting = true
  await r.service.releaseGpu()
  starting = false
  dictation.resolve(Response.json({ text: 'dictated' }))
  assert.equal((await first).text, 'dictated')
  assert.equal((await conversationClip).text, 'spoken')
  assert.deepEqual(r.live.launches.map((l) => l.gpu), [false, false])
  assert.equal(r.service.status().stt.server.gpuError, null)
})

test('a warm-up whose start an engine start overtook before its spawn is not spawned, and counts as a cut', async () => {
  const port = deferred<void>()
  const r = warmRig()
  gateStarts(r.warm, () => r.service, () => port.promise)
  r.changeSettings()
  await waitFor('the warm-up to start', () => r.service.status().stt.gpuWarmup !== null)
  await r.service.releaseGpu()
  port.resolve()
  await waitFor('the warm-up to end', () => r.service.status().stt.gpuWarmup === null)
  assert.deepEqual(r.warmed(), [], 'nothing was spawned')

  await r.service.transcribeText(AUDIO)
  assert.equal(r.live.launches.at(-1)?.gpu, false, 'the cut model is warmed again on its next use, on the CPU meanwhile')
  await waitFor('the retried warm-up', () => r.warm.launches.length === 1)
})

test('the Android app\'s bundled Vulkan pair is never warmed in the background: no second whisper on a phone', async () => {
  const nativeDir = tmpDir('tllm-native-')
  writeFileSync(join(nativeDir, ANDROID_WHISPER_SERVER), 'elf')
  writeFileSync(join(nativeDir, ANDROID_WHISPER_SERVER_GPU), 'elf')
  const warm = fakeServer()
  let reads = 0
  let settingsChanged = () => {}
  const r = rig({
    resolve: undefined, platform: 'android', arch: 'arm64', env: { TURBOLLM_ANDROID_NATIVE_LIB_DIR: nativeDir },
    readMemory: async () => { reads++; return { memory: 'shared', freeVramMb: null } },
    warmupServer: warm.server, watchSettings: (onChange) => { settingsChanged = onChange; return () => {} },
  })
  installModel(r, 'ggml-base.bin')
  r.cfg.speechToText.model = 'base'
  r.cfg.speechToText.serverPath = ''
  r.cfg.speechToText.gpu = true
  settingsChanged()
  await waitFor('the change to read the GPU', () => reads === 1)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(warm.calls, [])
})
