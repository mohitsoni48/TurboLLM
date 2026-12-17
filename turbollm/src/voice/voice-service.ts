// Speech-to-text: what the routes (api/voice-routes.ts, gateway/audio-endpoints.ts) ask of whisper.cpp.
//
// It owns the three things a transcription needs and the page shows: which whisper-server to run (whisper-binary.ts),
// which model (the models folder against whisper-catalog.ts), and the server process itself (whisper-server.ts). The
// install and the model download are jobs a page can leave and come back to; status() is what it reads, and it names
// no file path, so a caller who may only chat can read it too.
//
// Settings are read at each call, never cached: a model, the GPU option or the binary changed in Settings takes effect
// on the next transcription, which restarts whisper-server because its launch no longer matches.
import { mkdirSync, readdirSync, statSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import type { ConfigStore, SpeechToText } from '../config/config'
import type { SttGpuBackend, SttModel, SttProgress, SttPurpose, SttStatus, TranscribeResult, VoiceStatus } from '../contract/voice'
import { downloadFile, type ProvisionProgress } from '../engines/download'
import { packagedAndroidApp } from '../engines/zip-install'
import { emitInvalidation } from '../events/bus'
import { readSttGpuMemory, type SttGpuMemoryReading } from '../sysinfo/gpu-memory'
import { getSysInfo, primaryVendor, type SysInfo } from '../sysinfo/sysinfo'
import { withTimeout } from '../util/fetch-timeout'
import {
  installHint, installWhisperServer, managedWhisperServer, promotePendingGpuBuild, removeWhisperServer, resolveWhisperServer,
  whisperGpuServerDir, whisperModelsDir, whisperReleaseAsset, type ResolvedWhisperServer, type WhisperBuildKind,
} from './whisper-binary'
import { gpuBuildFor, type GpuBuild } from './whisper-gpu-builds'
import {
  AUTO_LANGUAGE, WHISPER_MODEL_FILE, WHISPER_MODEL_REPO, WHISPER_MODELS, conversationModelDefault, isEnglishOnlyFile,
  normalizeLanguage, tidyTranscript, uncataloguedVramMb, whisperCatalog, whisperCatalogModel,
} from './whisper-catalog'
import { silentWav } from './silent-wav'
import { chooseSttDevice, type DeviceChoice } from './whisper-device'
import {
  WhisperServer, WhisperStartCancelled, WhisperStartError, sameLaunch, whisperThreads, type ParsedDevice, type WhisperLaunch,
} from './whisper-server'

/** A refusal a route answers with as it is: `status`, and `{ code, message }`. */
export class VoiceError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 502 | 503, readonly code: string, message: string) {
    super(message)
  }
}

/** The formats whisper-server answers in, which are OpenAI's `response_format` values. */
export const TRANSCRIPT_FORMATS = ['json', 'text', 'srt', 'verbose_json', 'vtt'] as const
export type TranscriptFormat = (typeof TRANSCRIPT_FORMATS)[number]

export interface TranscribeOptions {
  /** A whisper language code or `auto`; the saved language when absent. */
  language?: string
  /** Text to bias the decoder with: names and terms the audio is likely to contain. */
  prompt?: string
  temperature?: number
  format?: TranscriptFormat
  /** Translate to English instead of transcribing. */
  translate?: boolean
  /** Why it is transcribed, which picks the model: 'dictation' (the default) or a hands-free 'conversation'. */
  purpose?: SttPurpose
}

export interface RawTranscript {
  contentType: string
  body: string
}

export interface VoiceServiceDeps {
  store: Pick<ConfigStore, 'read' | 'update' | 'dir'>
  server?: WhisperServer
  resolve?: typeof resolveWhisperServer
  install?: typeof installWhisperServer
  promote?: typeof promotePendingGpuBuild
  download?: typeof downloadFile
  fetch?: typeof fetch
  platform?: NodeJS.Platform
  arch?: string
  env?: NodeJS.ProcessEnv
  /** The CPU's fast cores, when it has fast and slow ones (sysinfo's perfCores). */
  perfCores?: () => number | undefined
  sys?: () => SysInfo
  /** The GPU's memory kind and free VRAM (sysinfo/gpu-memory.ts). */
  readMemory?: (sys: SysInfo) => Promise<SttGpuMemoryReading>
  /** Whether an engine load is under way (boot wires Manager.anyStarting): its weights have not landed yet, so the free
   *  VRAM a reading shows is about to be taken. */
  engineStarting?: () => boolean
  /** The second whisper-server the GPU warm-up runs on. */
  warmupServer?: WhisperServer
  /** Call `onChange` whenever the settings change; returns the unsubscribe. Boot wires it to the settings writes. */
  watchSettings?: (onChange: () => void) => () => void
}

/** How long one transcription may take. whisper-server's own read and write timeouts are ten minutes; a recording
 *  long enough to need more is not a voice message. */
const TRANSCRIBE_TIMEOUT_MS = 10 * 60_000

/** How long a resolved whisper-server is reused before the disk is asked again. status() is polled while the Voice
 *  settings are open, and resolving walks the install folder and the PATH. */
const RESOLVE_TTL_MS = 3000

/** How long releaseGpu lets a GPU transcription in flight finish before it stops whisper anyway: it runs under the
 *  engines' load lock, and a recording cut there is done again on the CPU. */
const RELEASE_GPU_WAIT_MS = 5_000

/** How long a GPU memory reading is reused: status() is polled, and nvidia-smi is not free. */
const MEMORY_TTL_MS = 2000

const NO_READING: SttGpuMemoryReading = { memory: null, freeVramMb: null }

/** A warm-up cut this many times (stopped for an engine, failed to start, no answer) is not tried again: the first real
 *  request then compiles the kernels itself. */
const MAX_WARMUP_CUTS = 2

/** How long the silent clip may take to answer. The CUDA JIT it waits on took 10.5-46 s per model (spike SV-3): one
 *  that has not answered by then is hung, and is cut rather than holding its model's turns on the CPU for the ten
 *  minutes a real transcription is given. */
const WARMUP_TIMEOUT_MS = 3 * 60_000

/** The purposes warmed, in order: a voice conversation is the one waiting on an answer. */
const WARMUP_ORDER: readonly SttPurpose[] = ['conversation', 'dictation']

const CONTENT_TYPES: Record<TranscriptFormat, string> = {
  json: 'application/json',
  verbose_json: 'application/json',
  // whisper-server labels plain text `text/html`. It is a transcript of whatever was said: never markup.
  text: 'text/plain; charset=utf-8',
  srt: 'application/x-subrip; charset=utf-8',
  vtt: 'text/vtt; charset=utf-8',
}

const NO_GPU_BUILD: SttStatus['server']['gpuBuild'] = { state: 'none', backend: null, sizeBytes: null, installing: null, installError: null }
/** The Android app's GPU twin: a Vulkan build shipped inside the app, so nothing to download. */
const ANDROID_VULKAN_BUILD: SttStatus['server']['gpuBuild'] = { state: 'installed', backend: 'vulkan', sizeBytes: null, installing: null, installError: null }

interface Job extends SttProgress {
  abort: AbortController
}

interface InstallJob extends Job {
  build: WhisperBuildKind
}

/** A model to warm on the GPU, and the launch (binary and model: `key`) that compiles its kernels. */
interface Warmup {
  model: string
  key: string
  launch: WhisperLaunch
}

/** A GPU memory reading, and the engine starts as they stood when it was asked for: one taken before or during an
 *  engine start shows VRAM that engine's weights have since taken. */
interface MemorySample extends EngineStartsAsked {
  at: number
  reading: SttGpuMemoryReading
}

interface EngineStartsAsked {
  engineStarts: number
  engineStarting: boolean
}

/** What a model or device decision is made from. `server` is null when no whisper-server was found. */
interface LaunchContext {
  cfg: SpeechToText
  server: Extract<ResolvedWhisperServer, { ok: true }> | null
  models: SttModel[]
  reading: SttGpuMemoryReading
  /** Whether an engine load is under way: a dedicated card's free VRAM then counts as none (its weights have not
   *  landed). A warm-up decides as if none were: one an engine start keeps from running is owed, not dropped. */
  engineStarting: boolean
  /** How many engine starts had begun when it was made: a GPU launch decided from it is not spawned after another. */
  engineStarts: number
}

export class VoiceService {
  private readonly store: VoiceServiceDeps['store']
  private readonly server: WhisperServer
  private readonly deps: VoiceServiceDeps
  private resolved: { at: number; customPath: string; value: ResolvedWhisperServer } | null = null
  private installJob: InstallJob | null = null
  private installErrors: Record<WhisperBuildKind, string | null> = { cpu: null, gpu: null }
  /** How many times releaseGpu has stopped whisper: a request that fails across one was cut, not failed. */
  private releases = 0
  /** How many engine starts have begun (releaseGpu runs before each one). */
  private engineStarts = 0
  /** The engine-start count each GPU launch was decided at: mayStartWhisper refuses one an engine start overtook. */
  private readonly gpuDecisions = new WeakMap<WhisperLaunch, number>()
  private readonly warmupServer: WhisperServer
  private readonly unwatchSettings: () => void
  /** GPU launches (binary and model) that have answered in this process: their GPU kernels are compiled. */
  private readonly gpuAnswered = new Set<string>()
  private readonly warmupCuts = new Map<string, number>()
  private readonly warmupQueue: Warmup[] = []
  /** The running warm-up. `stoppedBecause`: why it was stopped on purpose, a cut logged as a stop, not a failure;
   *  null when it is dropped without a cut or a word (its model went out of use, the daemon is shutting down). */
  private warmup: (Warmup & { backend: SttGpuBackend | null; stoppedBecause?: string | null }) | null = null
  /** Settles once the running warm-up has ended and been cleared. */
  private warmupEnded: Promise<void> = Promise.resolve()
  /** Moves whenever a warm-up starts or ends, so a launch decided around it is decided again. */
  private warmupEpoch = 0
  /** What the models in use were decided from, when last looked at. */
  private seenModels: string
  private downloadJob: (Job & { model: string }) | null = null
  private downloadError: { model: string; message: string } | null = null
  /** The last transcription's failure, shown until one succeeds. A failed start is the server's own error(). */
  private lastError: string | null = null
  /** Why the GPU build (the Android app's Vulkan server, or the desktop GPU build) was given up on. Set once it fails
   *  to start, finds no GPU, or dies mid-transcription; the CPU build is used from then on, until the daemon restarts
   *  or the GPU option is switched off (and on again): a driver that crashed once would crash on every recording. */
  private gpuFailure: string | null = null
  private memory: MemorySample | null = null
  /** The reading in flight, shared by whoever asks under the same engine starts it was asked under. */
  private memoryRead: { asked: EngineStartsAsked; reading: Promise<SttGpuMemoryReading> } | null = null
  /** The launch last decided, and what it was decided from: while the server still runs it, the same inputs reuse it
   *  without reading the GPU again. */
  private lastLaunch: { inputs: string; launch: WhisperLaunch } | null = null

  constructor(deps: VoiceServiceDeps) {
    this.deps = deps
    this.store = deps.store
    const mayStart = (launch: WhisperLaunch): boolean => this.mayStartWhisper(launch)
    this.server = deps.server ?? new WhisperServer({ dataDir: deps.store.dir(), onChange: announce, mayStart })
    this.warmupServer = deps.warmupServer
      ?? new WhisperServer({ dataDir: deps.store.dir(), onChange: announce, logName: 'whisper-warmup.log', mayStart })
    this.seenModels = this.modelsInUse()
    this.unwatchSettings = deps.watchSettings?.(() => this.noteModelsInUse()) ?? (() => {})
  }

  // ── what the page reads ──

  status(): VoiceStatus {
    const cfg = this.store.read().speechToText
    if (!cfg.gpu) this.gpuFailure = null
    const server = this.resolveServer()
    const models = this.models()
    const model = activeModel(models, cfg.model)
    const hint = installHint(this.deps.platform, this.deps.arch, this.deps.env)
    const ctx: LaunchContext = {
      cfg, server: server.ok ? server : null, models, reading: NO_READING, engineStarting: this.engineStarting(), engineStarts: this.engineStarts,
    }
    ctx.reading = this.settledMemory(ctx)
    const conversationModel = this.modelForPurpose('conversation', ctx)
    const gpuBuild = this.gpuBuildStatus(server, hint)
    const stt: SttStatus = {
      available: server.ok && model !== '',
      state: this.server.state(),
      error: this.server.error() ?? this.lastError,
      server: {
        source: server.ok ? server.source : null,
        version: server.ok ? server.version : '',
        installable: hint === null,
        hint,
        customMissing: !server.ok && server.reason === 'custom_missing',
        gpu: gpuOptionApplies(server, gpuBuild),
        gpuError: this.gpuFailure,
        installing: this.installProgress('cpu'),
        installError: this.installErrors.cpu,
        gpuBuild,
      },
      runningOn: runningOnOf(this.server.device()),
      nextDevice: conversationModel ? this.deviceFor(conversationModel, ctx) : null,
      gpuWarmup: this.warmup ? { model: this.warmup.model, backend: this.warmup.backend } : null,
      modelFor: { dictation: model, conversation: conversationModel },
      conversationLightModel: conversationModelDefault(cfg.language),
      model,
      models,
      downloading: this.downloadJob ? { model: this.downloadJob.model, phase: this.downloadJob.phase, pct: this.downloadJob.pct } : null,
      downloadError: this.downloadError,
    }
    return { stt }
  }

  /** Whether a recording can be transcribed right now. */
  available(): boolean {
    return this.resolveServer().ok && activeModel(this.models(), this.store.read().speechToText.model) !== ''
  }

  // ── transcription ──

  /** Start whisper-server now, so it has its model loaded by the time a recording ends. Nothing to report: a failed
   *  start is in status(), and the transcription that follows fails with the same reason. */
  warm(purpose: SttPurpose = 'dictation'): void {
    this.launch(purpose).then((launch) => this.useServer(launch, purpose, startOnly)).catch(() => {})
  }

  /** The transcript of `audio` as text, for the chat box. */
  async transcribeText(audio: Blob, opts: Pick<TranscribeOptions, 'language' | 'prompt' | 'purpose'> = {}, signal?: AbortSignal): Promise<TranscribeResult> {
    const started = Date.now()
    const raw = await this.transcribe(audio, { ...opts, format: 'json' }, signal)
    return { text: (JSON.parse(raw.body) as { text: string }).text, tookMs: Date.now() - started }
  }

  /** The transcript of `audio` in `opts.format`, as whisper-server wrote it (the `json` form with its text tidied).
   *  `audio` is a WAV, MP3, FLAC or Ogg Vorbis file at any sample rate: whisper-server decodes and resamples it. */
  async transcribe(audio: Blob, opts: TranscribeOptions = {}, signal?: AbortSignal): Promise<RawTranscript> {
    const purpose = opts.purpose ?? 'dictation'
    const launch = await this.launch(purpose)
    const format = opts.format ?? 'json'
    const language = opts.language === undefined ? this.store.read().speechToText.language : normalizeLanguage(opts.language)
    if (language === null) throw new VoiceError(400, 'invalid_language', `whisper does not know the language "${opts.language}". Use a code such as en, de or pt, or auto.`)

    const form = new FormData()
    form.append('file', audio, 'audio')
    form.append('response_format', format)
    form.append('language', language || AUTO_LANGUAGE)
    if (opts.prompt) form.append('prompt', opts.prompt)
    if (opts.temperature !== undefined) form.append('temperature', String(opts.temperature))
    if (opts.translate) form.append('translate', 'true')
    // verbose_json would otherwise run a second pass over the audio just to rank every language it might be.
    if (format === 'verbose_json') form.append('no_language_probabilities', 'true')

    try {
      const answer = await this.useServer(launch, purpose, async (port) => {
        const res = await (this.deps.fetch ?? fetch)(`http://127.0.0.1:${port}/inference`, {
          method: 'POST', body: form, signal: withTimeout(signal, TRANSCRIBE_TIMEOUT_MS),
        })
        return { status: res.status, body: await res.text() }
      }, signal)
      if (answer.status !== 200) throw refusalFrom(answer.status, answer.body)
      this.setLastError(null)
      return { contentType: CONTENT_TYPES[format], body: format === 'json' ? tidyJson(answer.body) : answer.body }
    } catch (e) {
      if (signal?.aborted) throw e // the caller went away: not a failure to show
      const failure = asVoiceError(e)
      // What the user sent (a file whisper cannot read) is theirs to fix; only a failure of the server is shown.
      if (failure.status >= 500) this.setLastError(failure.message)
      throw failure
    }
  }

  /** What to start whisper-server with for `purpose`, or the refusal that says what is missing. The GPU memory is read
   *  only when this would start a new process; a CPU whisper with a GPU build beside it is weighed against the last
   *  reading, a stale one being refreshed in the background.
   *
   *  Not a pure query: a GPU build installed while the previous one ran is promoted here, and its models queued for a
   *  warm-up; a fresh GPU memory reading can queue warm-ups of the models it moved onto the GPU (warmWhatMovedToGpu);
   *  and a GPU launch whose model is warming, or owed a warm-up, queues it and is sent to the CPU meanwhile. */
  private async launch(purpose: SttPurpose): Promise<WhisperLaunch> {
    const cfg = this.store.read().speechToText
    const server = this.requireServer()
    if (!cfg.gpu) this.gpuFailure = null
    const models = this.models()
    if (!activeModel(models, cfg.model)) throw new VoiceError(503, 'stt_unavailable', 'Speech-to-text has no model yet. Download one in Settings → Voice.')
    const inputs = JSON.stringify([purpose, cfg, server, this.gpuFailure, models.filter((m) => m.installed).map((m) => m.id), this.warmupEpoch])
    const ctx: LaunchContext = {
      cfg, server, models, reading: NO_READING, engineStarting: this.engineStarting(), engineStarts: this.engineStarts,
    }
    const running = this.runningLaunch(inputs)
    ctx.reading = running ? this.readingToMoveBy(running, ctx) : await this.memoryForLaunch(ctx)
    if (running && !this.movesToGpu(running, purpose, ctx)) return running
    const model = this.modelForPurpose(purpose, ctx)
    const planned = this.launchFor(model, ctx, server)
    if (planned.gpu && server.source === 'managed' && planned.binPath === server.gpuPath && await this.promoteWaitingGpuBuild()) {
      await this.warmModelsInUse()
    }
    const launch = this.routeAroundWarmup(planned, model, ctx, server)
    this.gpuDecisions.set(launch, ctx.engineStarts)
    this.lastLaunch = { inputs, launch }
    return launch
  }

  /** A GPU build installed while the previous one ran replaces it now, before it is started again (a warm-up from the
   *  old one is stopped first). True when it did. One that cannot be swapped in waits: the current build is started. */
  private async promoteWaitingGpuBuild(): Promise<boolean> {
    if (this.runsGpuBuild()) return false
    const promote = this.deps.promote ?? promotePendingGpuBuild
    if (!(await promote(this.store.dir(), () => this.stopGpuBuildWarmups()).catch(() => false))) return false
    this.resolved = null
    this.forgetCompiledKernels()
    announce()
    return true
  }

  /** A GPU launch whose model is being warmed (or is about to be) runs on the CPU meanwhile, so the user's turn never
   *  waits for the GPU to compile. So does one never answered on the GPU while any warm-up runs: the free VRAM read
   *  then is short by the warm-up's own, which can pick a lighter model the warm-up's end would replace. A model whose
   *  warm-up was cut once, or is owed, is warmed again on this use. */
  private routeAroundWarmup(launch: WhisperLaunch, model: string, ctx: LaunchContext, server: Extract<ResolvedWhisperServer, { ok: true }>): WhisperLaunch {
    if (!launch.gpu) return launch
    const key = kernelKey(launch)
    if (this.warmupCuts.get(key) === 1 && !this.gpuAnswered.has(key)) {
      this.queueWarmup(model, ctx)
      void this.pumpWarmups()
    }
    return this.waitsForWarmup(key) ? { ...launch, binPath: server.path, gpu: false } : launch
  }

  private waitsForWarmup(key: string): boolean {
    return this.isWarming(key) || (this.warmup !== null && !this.gpuAnswered.has(key))
  }

  /** Whether the GPU launch `key` names is being warmed, or queued to be. */
  private isWarming(key: string): boolean {
    return this.warmup?.key === key || this.warmupQueue.some((w) => w.key === key)
  }

  /** Whether the running whisper-server is TurboLLM's managed GPU build. */
  private runsGpuBuild(): boolean {
    return this.isGpuBuild(this.server.launch()?.binPath)
  }

  private isGpuBuild(binPath: string | undefined): boolean {
    if (!binPath) return false
    const inside = relative(whisperGpuServerDir(this.store.dir()), binPath)
    return inside !== '' && !inside.startsWith('..') && !isAbsolute(inside)
  }

  private requireServer(): Extract<ResolvedWhisperServer, { ok: true }> {
    const server = this.resolveServer()
    if (server.ok) return server
    throw server.reason === 'custom_missing'
      ? new VoiceError(503, 'stt_unavailable', 'The whisper-server path saved in Settings → Voice does not exist.')
      : new VoiceError(503, 'stt_unavailable', 'Speech-to-text is not set up: no whisper-server was found. Set it up in Settings → Voice.')
  }

  /** The last launch, when the server still runs it and nothing it was decided from has changed. */
  private runningLaunch(inputs: string): WhisperLaunch | null {
    const last = this.lastLaunch
    const current = this.server.launch()
    const up = this.server.state() === 'ready' || this.server.state() === 'starting'
    return last && last.inputs === inputs && up && current && sameLaunch(current, last.launch) ? last.launch : null
  }

  /** The reading a running launch is weighed against: the last settled one (settledMemory), a stale one refreshed in
   *  the background, so the turn never waits on the GPU being read (it moves a turn later) and no engine start can begin
   *  between the reading and the decision. None for a launch with nowhere to move to: a running GPU launch, or a server
   *  with no GPU build. */
  private readingToMoveBy(running: WhisperLaunch, ctx: LaunchContext): SttGpuMemoryReading {
    return this.mayMoveToGpu(running, ctx) ? this.settledMemory(ctx) : NO_READING
  }

  /** Whether a running CPU launch gives way to its GPU build: it was decided from a card that had no room then (a chat
   *  model loading or loaded, an engine starting), which says nothing of the card now. Only on a reading that shows
   *  room (a working whisper is not moved onto a card a failed reading says nothing about), and never while an engine
   *  starts: the GPU start would be refused, and the CPU whisper it stopped started again cold. */
  private movesToGpu(running: WhisperLaunch, purpose: SttPurpose, ctx: LaunchContext): boolean {
    if (!this.mayMoveToGpu(running, ctx) || ctx.engineStarting) return false
    const model = this.modelForPurpose(purpose, ctx)
    return this.gpuShowsRoomFor(model, ctx) && !this.warmsBeforeMoving(model, ctx)
  }

  /** A model that has never answered on the GPU here would compile its kernels in the user's turn: it is warmed first,
   *  and true while that warm-up is queued or running. Its end moves the warm-up epoch, so the launch is decided again.
   *  One that cannot be warmed (cut too often, the Android pair) is not held back. */
  private warmsBeforeMoving(model: string, ctx: LaunchContext): boolean {
    if (!ctx.server) return false
    const key = kernelKey(this.launchFor(model, ctx, ctx.server))
    if (this.gpuAnswered.has(key)) return false
    this.queueWarmup(model, ctx)
    void this.pumpWarmups()
    return this.isWarming(key)
  }

  private gpuShowsRoomFor(model: string, ctx: LaunchContext): boolean {
    const choice = model === '' ? null : this.deviceFor(model, ctx)
    return choice?.device === 'gpu' && choice.reason === 'ok'
  }

  private mayMoveToGpu(running: WhisperLaunch, ctx: LaunchContext): boolean {
    return !running.gpu && ctx.server?.gpuPath !== undefined
  }

  /** A server with a GPU build runs it on the GPU and its CPU build otherwise (the Android pair, the desktop CUDA
   *  build); a custom or system binary is one build that is told whether to use the GPU. */
  private launchFor(model: string, ctx: LaunchContext, server: Extract<ResolvedWhisperServer, { ok: true }>): WhisperLaunch {
    const gpu = this.deviceFor(model, ctx)?.device === 'gpu'
    const threads = whisperThreads({ perfCores: (this.deps.perfCores ?? (() => getSysInfo().perfCores))() })
    return {
      binPath: gpu ? server.gpuPath ?? server.path : server.path,
      modelPath: this.modelPath(model),
      gpu,
      ...(threads ? { threads } : {}),
    }
  }

  /** The model `purpose` transcribes with ('' when none is installed). A conversation uses the model chosen for it,
   *  else (Automatic) the dictation model when that runs on the GPU, else the light model for the language when it is
   *  installed, else the dictation model. */
  private modelForPurpose(purpose: SttPurpose, ctx: LaunchContext): string {
    const dictation = activeModel(ctx.models, ctx.cfg.model)
    if (purpose === 'dictation' || !dictation) return dictation
    const installed = (id: string): boolean => ctx.models.some((m) => m.installed && m.id === id)
    if (ctx.cfg.conversationModel && installed(ctx.cfg.conversationModel)) return ctx.cfg.conversationModel
    if (this.deviceFor(dictation, ctx)?.device === 'gpu') return dictation
    const light = conversationModelDefault(ctx.cfg.language)
    return installed(light) ? light : dictation
  }

  /** Where `model` would run, and why; null with no whisper-server. While an engine is starting, a dedicated card's
   *  free VRAM counts as none: its weights have not landed yet. */
  private deviceFor(model: string, ctx: LaunchContext): DeviceChoice | null {
    if (!ctx.server) return null
    const loading = ctx.engineStarting && ctx.reading.memory !== 'shared'
    return chooseSttDevice({
      gpuSetting: ctx.cfg.gpu,
      server: { source: ctx.server.source, gpuPath: ctx.server.gpuPath },
      gpuFailure: this.gpuFailure,
      memory: ctx.reading.memory,
      freeVramMb: loading ? 0 : ctx.reading.freeVramMb,
      modelVramMb: ctx.models.find((m) => m.id === model)?.vramMb ?? 0,
    })
  }

  /** The GPU memory a launch decides from, read only when it can change the answer. A reading asked for while an engine
   *  started serves only while one still starts (a dedicated card then counts as full anyway): once it has loaded, that
   *  reading shows room its weights have since taken. */
  private async memoryForLaunch(ctx: LaunchContext): Promise<SttGpuMemoryReading> {
    if (!this.gpuPossible(ctx)) return NO_READING
    return this.isMemoryFresh() && (ctx.engineStarting || this.readingSettled()) ? this.memory!.reading : this.readMemory()
  }

  /** The last reading, for status(), which must not wait: a stale one is refreshed in the background. */
  private cachedMemory(ctx: LaunchContext): SttGpuMemoryReading {
    if (!this.gpuPossible(ctx)) return NO_READING
    if (!this.isMemoryFresh()) void this.readMemory()
    return this.memory?.reading ?? NO_READING
  }

  /** The last reading, as cachedMemory, unless it was asked for before or during an engine start: that one shows room
   *  the engine has since taken, so none is shown (unknown) until a reading asked for after the start has landed. */
  private settledMemory(ctx: LaunchContext): SttGpuMemoryReading {
    if (this.engineStarting()) return NO_READING
    const reading = this.cachedMemory(ctx)
    if (this.readingSettled()) return reading
    if (this.gpuPossible(ctx)) void this.readMemory()
    return NO_READING
  }

  private readingSettled(): boolean {
    const sample = this.memory
    return sample !== null && sample.engineStarts === this.engineStarts && !sample.engineStarting
  }

  /** Whether whisper could run on the GPU at all, whatever the memory: not with the option off, no GPU build, or a
   *  GPU build that failed. Shared memory is the reading that never says no. */
  private gpuPossible(ctx: LaunchContext): boolean {
    if (!ctx.server) return false
    return chooseSttDevice({
      gpuSetting: ctx.cfg.gpu, server: { source: ctx.server.source, gpuPath: ctx.server.gpuPath }, gpuFailure: this.gpuFailure,
      memory: 'shared', freeVramMb: null, modelVramMb: 0,
    }).device === 'gpu'
  }

  /** Younger than MEMORY_TTL_MS, and asked for since the last engine start began. */
  private isMemoryFresh(): boolean {
    return this.memory !== null && Date.now() - this.memory.at < MEMORY_TTL_MS && this.memory.engineStarts === this.engineStarts
  }

  /** A fresh reading. One in flight is joined only when it was asked under the same engine starts: a read begun while
   *  an engine started shows room its weights are about to take. The latest read asked for is the one kept. */
  private readMemory(): Promise<SttGpuMemoryReading> {
    const asked: EngineStartsAsked = { engineStarts: this.engineStarts, engineStarting: this.engineStarting() }
    if (this.memoryRead && sameEngineStarts(this.memoryRead.asked, asked)) return this.memoryRead.reading
    const read = { asked, reading: this.takeReading(asked) }
    this.memoryRead = read
    void read.reading.finally(() => { if (this.memoryRead === read) this.memoryRead = null })
    return read.reading
  }

  private async takeReading(asked: EngineStartsAsked): Promise<SttGpuMemoryReading> {
    const reading = await (this.deps.readMemory ?? readSttGpuMemory)(this.sys()).catch(() => NO_READING)
    if (this.memoryRead?.asked !== asked) return reading
    const before = this.memory
    this.memory = { at: Date.now(), reading, ...asked }
    if (before && comparableReadings(before, this.memory)) this.warmWhatMovedToGpu(before.reading, reading)
    return reading
  }

  /** Run `work` on the server for `launch`. When that is a GPU build (the Android app's Vulkan one, the desktop CUDA
   *  one) and it cannot start, or stops answering mid-way, the work is done on the CPU build instead, and so is
   *  everything after it: a GPU driver can fail in ways no reading predicts, and a recording must not be lost to it.
   *  Once `signal` has aborted there is no recording left to save, so no CPU whisper is cold-started for it. */
  private async useServer<T>(launch: WhisperLaunch, purpose: SttPurpose, work: (port: number) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const releasesBefore = this.releases
    try {
      const answer = await this.server.use(launch, work)
      this.noteGpuThatFoundNone(launch, this.server.device())
      if (launch.gpu && transcribes(work)) this.gpuAnswered.add(kernelKey(launch))
      return answer
    } catch (e) {
      const server = this.resolveServer()
      // releaseGpu stopped it to give an engine its VRAM, or an engine start overtook its start: not a GPU failure, and
      // the recording is done on the CPU.
      const cut = this.releases !== releasesBefore || e instanceof WhisperStartCancelled
      if (launch.gpu && cut && server.ok && !signal?.aborted) {
        return await this.server.use({ ...launch, binPath: server.path, gpu: false }, work)
      }
      const onGpuBuild = server.ok && server.gpuPath !== undefined && launch.binPath === server.gpuPath
      // A start that failed, a connection that broke (the process died), or no answer in the time a transcription is
      // given: a driver that hangs is as lost as one that crashes, and left on the GPU build every later recording
      // would wait out the same timeout. Not the caller leaving, which says nothing about the GPU build.
      const gaveUp = e instanceof TypeError || (e instanceof Error && e.name === 'TimeoutError')
      const serverFailed = (e instanceof WhisperStartError && !cut) || (gaveUp && !signal?.aborted)
      if (!onGpuBuild || !serverFailed) throw e
      this.gpuFailure = `whisper could not run on this device's GPU (${messageOf(e)}). Speech-to-text is using the CPU.`
      announce()
      if (signal?.aborted) throw e
      return await this.server.use(await this.launch(purpose), work)
    }
  }

  /** A GPU launch whose start said it found no usable GPU (an old driver, a CUDA init failure) ran on the CPU: the next
   *  launch is the CPU build. */
  private noteGpuThatFoundNone(launch: WhisperLaunch, device: ParsedDevice | null): void {
    if (!launch.gpu || device?.kind !== 'cpu' || this.gpuFailure !== null) return
    this.gpuFailure = `The GPU build could not use the GPU (${device.line}). Speech-to-text is using the CPU.`
    announce()
  }

  /** Give the GPU back before an engine starts (boot registers it with Manager.addStartListener): stop whisper when it
   *  runs on the GPU, once what it is answering is done or RELEASE_GPU_WAIT_MS has passed. A CPU whisper is left.
   *  Resolves true when it stopped a GPU warm-up or a GPU whisper, so the caller knows the cards' use has changed. */
  async releaseGpu(): Promise<boolean> {
    this.engineStarts++
    const warmupStopped = await this.stopWarmup()
    return await this.stopGpuServer() || warmupStopped
  }

  /** A warm-up loses nothing by stopping: it is tried again on the model's next use. */
  private async stopWarmup(): Promise<boolean> {
    if (!this.warmup) return false
    this.warmup.stoppedBecause = 'an engine is starting'
    await this.warmupServer.stop()
    return true
  }

  private async stopGpuServer(): Promise<boolean> {
    if (!this.server.launch()?.gpu) return false
    await settledWithin(this.server.whenIdle(), RELEASE_GPU_WAIT_MS)
    if (!this.server.launch()?.gpu) return false
    this.releases++
    await this.server.stop()
    return true
  }

  /** Whether whisper may spawn `launch` now; both of this service's servers ask right before each spawn. A GPU launch
   *  may not while an engine starts, nor once an engine start has begun since its device was decided: it was decided
   *  from VRAM that engine is taking (ADR-501 d3). A refused start is a cut, as releaseGpu's stop is. */
  mayStartWhisper(launch: WhisperLaunch): boolean {
    return !launch.gpu || (!this.engineStarting() && this.gpuDecisions.get(launch) === this.engineStarts)
  }

  /** The model download in progress, as a download the Android app's poll counts as work (api/active-work.ts): a
   *  speech model takes minutes on a phone's connection, and the app is left meanwhile. */
  liveDownload(): { name: string; received: number; total: number } | null {
    const job = this.downloadJob
    const model = job ? whisperCatalogModel(job.model) : undefined
    if (!job || !model) return null
    return { name: `Speech model ${model.label}`, received: Math.round(Math.max(0, job.pct) * model.sizeBytes), total: model.sizeBytes }
  }

  // ── the whisper-server install ──

  /** Install whisper.cpp's CPU build, or the GPU build this machine gets (the table's choice, never the caller's).
   *  Returns at once; status() follows it. One install at a time, of either build. */
  startServerInstall(build: WhisperBuildKind = 'cpu'): void {
    if (this.installJob) return
    if (build === 'gpu') this.checkGpuInstallable()
    else if (installHint(this.deps.platform, this.deps.arch, this.deps.env) !== null || !whisperReleaseAsset(this.deps.platform, this.deps.arch)) {
      throw new VoiceError(400, 'not_installable', 'whisper.cpp publishes no whisper-server build that can be installed on this machine.')
    }
    const job: InstallJob = { build, phase: 'downloading', pct: 0, abort: new AbortController() }
    this.installJob = job
    this.installErrors[build] = null
    announce()
    void (async () => {
      try {
        await this.runInstall(job)
      } catch (e) {
        if (!job.abort.signal.aborted) this.installErrors[build] = messageOf(e)
      } finally {
        this.installJob = null
        this.resolved = null
        announce()
      }
    })()
  }

  private async runInstall(job: InstallJob): Promise<void> {
    const install = this.deps.install ?? installWhisperServer
    const progress = (p: ProvisionProgress): void => this.progress(job, p)
    if (job.build === 'cpu') {
      // The install replaces the folder a managed whisper-server runs from, which Windows refuses while it runs.
      await this.server.stop()
      await install(this.store.dir(), progress, job.abort.signal)
      return
    }
    // Its own folder: a CPU whisper and its transcription carry on, and a running GPU build is replaced at its next start.
    // A warm-up runs from it too: it is stopped, and one started meanwhile makes the install wait beside it as well.
    await this.stopGpuBuildWarmups()
    await install(this.store.dir(), progress, job.abort.signal, {
      platform: this.deps.platform, arch: this.deps.arch, vendor: primaryVendor(this.sys()),
      inUse: () => this.runsGpuBuild() || this.isGpuBuild(this.warmup?.launch.binPath),
    }, 'gpu')
    // In place, unless the GPU build was running: then it is swapped in, and warmed, at its next start.
    if (this.runsGpuBuild()) return
    this.resolved = null
    this.forgetCompiledKernels()
    await this.warmModelsInUse()
  }

  /** A new GPU build compiles its kernels afresh. */
  private forgetCompiledKernels(): void {
    this.gpuAnswered.clear()
    this.warmupCuts.clear()
  }

  // ── the GPU warm-up: the GPU compiles its kernels for a model on a silent clip before the user speaks ──

  /** What the models in use for each purpose are decided from (the settings and the installed models), as one
   *  comparable value. Neither the disk's whisper-server nor the GPU is read for it. */
  private modelsInUse(): string {
    const { gpu, model, conversationModel, language } = this.store.read().speechToText
    const installed = this.models().filter((m) => m.installed).map((m) => m.id)
    return JSON.stringify([gpu, model, conversationModel, language, installed])
  }

  /** The settings changed, or a model arrived or went: warm what is now in use, if that changed. */
  private noteModelsInUse(): void {
    const now = this.modelsInUse()
    if (now === this.seenModels) return
    this.seenModels = now
    void this.warmModelsInUse()
  }

  /** Warm each purpose's model that would run on the GPU and has not compiled its kernels. A warm-up of a model no
   *  purpose uses any more is stopped first: the models in use would wait behind it, their turns on the CPU. */
  private async warmModelsInUse(): Promise<void> {
    const server = this.resolveServer()
    if (!server.ok) return
    const ctx: LaunchContext = {
      cfg: this.store.read().speechToText, server, models: this.models(), reading: NO_READING, engineStarting: false, engineStarts: this.engineStarts,
    }
    ctx.reading = await this.memoryForLaunch(ctx)
    const inUse = WARMUP_ORDER.map((purpose) => this.modelForPurpose(purpose, ctx))
    await this.abandonWarmups((warmup) => !inUse.includes(warmup.model))
    for (const model of inUse) this.queueWarmup(model, ctx)
    void this.pumpWarmups()
  }

  /** A fresh GPU memory reading that moves a purpose's model from the CPU onto the GPU (the chat model was unloaded)
   *  warms it, as a settings change would. Called with the reading before it: the daemon's first reading is the
   *  baseline and warms nothing by itself, so a restart never sends the first transcription to the CPU. A failed
   *  reading moves nothing: it says nothing of VRAM having been freed. */
  private warmWhatMovedToGpu(before: SttGpuMemoryReading, after: SttGpuMemoryReading): void {
    const server = this.resolveServer()
    if (!server.ok) return
    const was: LaunchContext = {
      cfg: this.store.read().speechToText, server, models: this.models(), reading: before, engineStarting: false, engineStarts: this.engineStarts,
    }
    const now: LaunchContext = { ...was, reading: after }
    const moved = WARMUP_ORDER.map((purpose) => this.modelForPurpose(purpose, now)).filter((model, i) =>
      this.gpuShowsRoomFor(model, now) && !this.runsOnGpu(this.modelForPurpose(WARMUP_ORDER[i], was), was))
    for (const model of moved) this.queueWarmup(model, now)
    if (moved.length > 0) void this.pumpWarmups()
  }

  private runsOnGpu(model: string, ctx: LaunchContext): boolean {
    return model !== '' && this.deviceFor(model, ctx)?.device === 'gpu'
  }

  private queueWarmup(model: string, ctx: LaunchContext): void {
    const launch = this.warmupLaunch(model, ctx)
    if (!launch) return
    const key = kernelKey(launch)
    if (this.isWarming(key)) return
    this.warmupQueue.push({ model, key, launch })
  }

  /** The GPU launch that would warm `model`, or null: not where it would not run on the GPU, nor once its kernels are
   *  compiled or its warm-up was cut too often. Never a CPU warm-up, and never on the Android app's bundled pair: a
   *  second whisper process on a phone is untried (ADR-503 phase B). While an engine starts it is owed instead. */
  private warmupLaunch(model: string, ctx: LaunchContext): WhisperLaunch | null {
    if (!model || !ctx.server || ctx.server.source === 'bundled') return null
    const launch = this.launchFor(model, ctx, ctx.server)
    if (!launch.gpu) return null
    const key = kernelKey(launch)
    if (this.gpuAnswered.has(key) || (this.warmupCuts.get(key) ?? 0) >= MAX_WARMUP_CUTS) return null
    if (this.engineStarting()) {
      this.oweWarmup(key)
      return null
    }
    this.gpuDecisions.set(launch, ctx.engineStarts)
    return launch
  }

  /** Run the queued warm-ups, one at a time. One an engine start would overlap is not run: that counts as a cut. */
  private async pumpWarmups(): Promise<void> {
    while (!this.warmup) {
      const next = this.warmupQueue.shift()
      if (!next) return
      if (!this.warmupStillNeeded(next)) continue
      if (this.engineStarting()) this.countWarmupCut(next.key)
      else await this.runWarmup(next)
    }
  }

  /** A queued warm-up is dropped when what queued it no longer holds: the option was turned off, the GPU failed, or its
   *  kernels were compiled meanwhile. */
  private warmupStillNeeded(next: Warmup): boolean {
    return this.store.read().speechToText.gpu && this.gpuFailure === null && !this.gpuAnswered.has(next.key)
  }

  /** A warm-up an engine start kept from being queued is owed, as if it had been cut once: the model's next GPU use
   *  warms it (routeAroundWarmup). Asked for again before then, it is still owed once, not cut again. */
  private oweWarmup(key: string): void {
    if (!this.warmupCuts.has(key)) this.warmupCuts.set(key, 1)
  }

  private countWarmupCut(key: string): void {
    this.warmupCuts.set(key, (this.warmupCuts.get(key) ?? 0) + 1)
  }

  /** Stop the warm-ups `which` picks before what they run from is removed or replaced: the running one at once (as
   *  releaseGpu does, a cut), and the queued ones too, each counted as a cut. Resolves once the running one has ended. */
  private async stopWarmups(which: (warmup: Warmup) => boolean, because: string): Promise<void> {
    for (const dropped of this.dropQueuedWarmups(which)) this.countWarmupCut(dropped.key)
    await this.stopRunningWarmup(which, because)
  }

  /** Stop the warm-ups of models no purpose uses any more. Not a cut: nothing failed, and a model back in use later
   *  keeps both of its tries. Resolves once the running one has ended. */
  private async abandonWarmups(outOfUse: (warmup: Warmup) => boolean): Promise<void> {
    this.dropQueuedWarmups(outOfUse)
    await this.stopRunningWarmup(outOfUse, null)
  }

  private dropQueuedWarmups(which: (warmup: Warmup) => boolean): Warmup[] {
    const dropped = this.warmupQueue.filter(which)
    for (const warmup of dropped) this.warmupQueue.splice(this.warmupQueue.indexOf(warmup), 1)
    return dropped
  }

  private async stopRunningWarmup(which: (warmup: Warmup) => boolean, because: string | null): Promise<void> {
    if (!this.warmup || !which(this.warmup)) return
    this.warmup.stoppedBecause = because
    await this.warmupServer.stop()
    await this.warmupEnded
  }

  private stopGpuBuildWarmups(): Promise<void> {
    return this.stopWarmups((w) => this.isGpuBuild(w.launch.binPath), 'the GPU build is being replaced or removed')
  }

  private runWarmup(next: Warmup): Promise<void> {
    this.warmupEnded = this.warmUp(next)
    return this.warmupEnded
  }

  private async warmUp(next: Warmup): Promise<void> {
    this.warmup = { ...next, backend: this.gpuBuildStatus(this.resolveServer(), installHint(this.deps.platform, this.deps.arch, this.deps.env)).backend }
    this.warmupEpoch++
    announce()
    try {
      await this.warmupServer.use(next.launch, (port) => this.transcribeSilence(port))
      this.settleWarmup(next)
    } catch (e) {
      this.noteWarmupCut(next, e)
    } finally {
      await this.warmupServer.stop()
      this.warmup = null
      this.warmupEpoch++
      announce()
    }
  }

  /** A warm-up that did not answer is a cut, counted toward MAX_WARMUP_CUTS, unless it was dropped without one. The
   *  daemon log says why, as a stop when it was stopped on purpose (an engine start refusing its spawn included):
   *  whisper-warmup.log holds only what whisper printed, never that the daemon gave up on it. */
  private noteWarmupCut(cut: Warmup, e: unknown): void {
    const because = this.warmup?.stoppedBecause
    if (because === null) return
    this.countWarmupCut(cut.key)
    const stopped = because ?? (e instanceof WhisperStartCancelled ? 'an engine start overtook its start' : undefined)
    if (stopped === undefined) console.warn(`[voice] the GPU warm-up of ${cut.model} failed: ${messageOf(e)}`)
    else console.info(`[voice] the GPU warm-up of ${cut.model} was stopped: ${stopped}`)
  }

  /** A warm-up that answered compiled its model's kernels, unless its start found no GPU: that is a GPU failure, as on
   *  the main server, and it is not tried again. */
  private settleWarmup(done: Warmup): void {
    const device = this.warmupServer.device()
    this.noteGpuThatFoundNone(done.launch, device)
    if (device?.kind === 'cpu') this.warmupCuts.set(done.key, MAX_WARMUP_CUTS)
    else this.gpuAnswered.add(done.key)
  }

  private async transcribeSilence(port: number): Promise<void> {
    const form = new FormData()
    form.append('file', silentWav(), 'silence.wav')
    form.append('response_format', 'json')
    form.append('language', this.store.read().speechToText.language || AUTO_LANGUAGE)
    const deadline = new AbortController()
    const hung = setTimeout(() => deadline.abort(new Error(`whisper did not answer the warm-up within ${WARMUP_TIMEOUT_MS / 1000} s`)), WARMUP_TIMEOUT_MS)
    hung.unref()
    try {
      const res = await (this.deps.fetch ?? fetch)(`http://127.0.0.1:${port}/inference`, { method: 'POST', body: form, signal: deadline.signal })
      await res.body?.cancel()
      if (!res.ok) throw new Error(`whisper answered the warm-up with ${res.status}`)
    } finally {
      clearTimeout(hung)
    }
  }

  private engineStarting(): boolean {
    return (this.deps.engineStarting ?? (() => false))()
  }

  private checkGpuInstallable(): void {
    if (!this.offeredGpuBuild(installHint(this.deps.platform, this.deps.arch, this.deps.env))) {
      throw new VoiceError(400, 'not_installable', 'There is no GPU build of whisper.cpp for this computer.')
    }
    if (!managedWhisperServer(this.store.dir(), this.platform(), 'cpu')) {
      throw new VoiceError(409, 'cpu_build_required', 'Install whisper-server first (Settings → Voice → Advanced). The GPU build runs beside it and falls back to it.')
    }
  }

  /** The GPU build this machine can install, or null. */
  private offeredGpuBuild(hint: ReturnType<typeof installHint>): GpuBuild | null {
    return hint === null ? gpuBuildFor(this.platform(), this.deps.arch ?? process.arch, primaryVendor(this.sys())) : null
  }

  /** What Settings shows about the GPU build: TurboLLM's managed one beside a managed (or no) CPU build, or the Android
   *  app's Vulkan twin. A custom or system whisper-server has none: it is one binary, and its run says what it used. */
  private gpuBuildStatus(server: ResolvedWhisperServer, hint: ReturnType<typeof installHint>): SttStatus['server']['gpuBuild'] {
    if (server.ok && server.source === 'bundled') return server.gpuPath ? ANDROID_VULKAN_BUILD : NO_GPU_BUILD
    if (server.ok && server.source !== 'managed') return NO_GPU_BUILD
    const offered = this.offeredGpuBuild(hint)
    const job = { installing: this.installProgress('gpu'), installError: this.installErrors.gpu }
    const installed = managedWhisperServer(this.store.dir(), this.platform(), 'gpu')
    if (installed) {
      const backend = installed.backend ?? null
      return { state: 'installed', backend, sizeBytes: offered?.backend === backend ? offered.asset.sizeBytes : null, ...job }
    }
    if (offered) return { state: 'available', backend: offered.backend, sizeBytes: offered.asset.sizeBytes, ...job }
    return NO_GPU_BUILD
  }

  private installProgress(build: WhisperBuildKind): SttProgress | null {
    const job = this.installJob
    return job?.build === build ? { phase: job.phase, pct: job.pct } : null
  }

  private platform(): NodeJS.Platform {
    return this.deps.platform ?? process.platform
  }

  private sys(): SysInfo {
    return (this.deps.sys ?? getSysInfo)()
  }

  cancelServerInstall(): boolean {
    if (!this.installJob) return false
    this.installJob.abort.abort()
    return true
  }

  /** Remove a managed install: the CPU build, or the GPU build beside it. A whisper-server found elsewhere is not
   *  TurboLLM's to delete. */
  async removeServer(build: WhisperBuildKind = 'cpu'): Promise<void> {
    if (this.installJob) throw new VoiceError(409, 'install_in_progress', 'whisper-server is being installed.')
    if (build === 'gpu') {
      await this.stopGpuBuildWarmups()
      if (this.runsGpuBuild()) await this.server.stop()
      await removeWhisperServer(this.store.dir(), 'gpu')
    } else {
      if (this.server.launch()) await this.server.stop()
      await removeWhisperServer(this.store.dir())
    }
    this.resolved = null
    announce()
  }

  // ── models ──

  /** Download a catalog model. Returns at once; status().stt.downloading follows it. One at a time. */
  startModelDownload(id: string): void {
    const model = whisperCatalogModel(id)
    if (!model) throw new VoiceError(404, 'not_found', `No whisper model is called "${id}".`)
    if (this.downloadJob?.model === id) return
    if (this.downloadJob) throw new VoiceError(409, 'download_in_progress', 'Another whisper model is downloading. Wait for it, or cancel it first.')
    const dir = whisperModelsDir(this.store.dir())
    const dest = join(dir, model.file)
    if (isFile(dest)) return
    const job = { model: id, phase: 'downloading' as const, pct: 0, abort: new AbortController() }
    const dictationBefore = activeModel(this.models(), this.store.read().speechToText.model)
    this.downloadJob = job
    this.downloadError = null
    announce()
    void (async () => {
      try {
        mkdirSync(dir, { recursive: true })
        const url = `${hfBaseUrl(this.deps.env)}/${WHISPER_MODEL_REPO}/resolve/main/${model.file}`
        await (this.deps.download ?? downloadFile)(url, dest, (p) => this.progress(job, p), job.abort.signal, fetch, { expectedSha256: model.sha256 })
        this.keepDictationModel(id, dictationBefore)
      } catch (e) {
        if (!job.abort.signal.aborted) this.downloadError = { model: id, message: messageOf(e) }
      } finally {
        this.downloadJob = null
        this.noteModelsInUse()
        announce()
      }
    })()
  }

  /** After `downloaded` arrived: the first model, or the replacement for a chosen one that is gone, becomes the one in
   *  use (a fresh setup would otherwise need a second step that only ever has one answer). Otherwise dictation stays on
   *  the model it used: a light model fetched for voice conversations must not take it over (ADR-501). */
  private keepDictationModel(downloaded: string, dictationBefore: string): void {
    const saved = this.store.read().speechToText.model
    const savedGone = saved !== '' && !this.models().some((m) => m.installed && m.id === saved)
    if (dictationBefore === '' || savedGone) this.store.update((c) => { c.speechToText.model = downloaded })
    else if (saved === '') this.store.update((c) => { c.speechToText.model = dictationBefore })
  }

  cancelModelDownload(): boolean {
    if (!this.downloadJob) return false
    this.downloadJob.abort.abort()
    return true
  }

  /** Delete an installed model's file. The one in use, and a warm-up of it, are stopped first. */
  async deleteModel(id: string): Promise<void> {
    const model = this.models().find((m) => m.id === id)
    if (!model?.installed) throw new VoiceError(404, 'not_found', `The whisper model "${id}" is not installed.`)
    const path = this.modelPath(id)
    await this.stopWarmups((w) => w.launch.modelPath === path, 'its model is being deleted')
    if (this.server.launch()?.modelPath === path) await this.server.stop()
    await rm(path, { force: true })
    if (this.store.read().speechToText.model === id) this.store.update((c) => { c.speechToText.model = '' })
    this.noteModelsInUse()
    announce()
  }

  /** Stop whisper-server for good: the daemon is shutting down. */
  async stop(): Promise<void> {
    this.installJob?.abort.abort()
    this.downloadJob?.abort.abort()
    this.unwatchSettings()
    this.warmupQueue.length = 0
    if (this.warmup) this.warmup.stoppedBecause = null
    await Promise.all([this.server.shutdown(), this.warmupServer.shutdown()])
  }

  // ── internals ──

  /** The catalog with what is installed marked, then the ggml files in the models folder that it does not list. */
  private models(): SttModel[] {
    const onDisk = new Map<string, number>()
    try {
      const dir = whisperModelsDir(this.store.dir())
      for (const name of readdirSync(dir)) {
        if (!WHISPER_MODEL_FILE.test(name)) continue
        try {
          const st = statSync(join(dir, name))
          if (st.isFile()) onDisk.set(name, st.size)
        } catch {
          /* gone between the listing and the stat */
        }
      }
    } catch {
      /* no models folder yet */
    }
    const out: SttModel[] = whisperCatalog(packagedAndroidApp(this.deps.platform, this.deps.env)).map((m) => ({
      id: m.id, label: m.label, sizeBytes: m.sizeBytes, multilingual: m.multilingual, note: m.note,
      installed: onDisk.has(m.file), ...(m.recommended ? { recommended: true } : {}), vramMb: m.vramMb,
    }))
    const listed = new Set(WHISPER_MODELS.map((m) => m.file))
    for (const [name, size] of [...onDisk].sort(([a], [b]) => a.localeCompare(b))) {
      if (listed.has(name)) continue
      out.push({ id: name, label: name, sizeBytes: size, multilingual: !isEnglishOnlyFile(name), note: '', installed: true, custom: true, vramMb: uncataloguedVramMb(size) })
    }
    return out
  }

  /** The file behind a model id models() returned: a catalog entry's, or the id itself for a file it does not list
   *  (those ids are file names of the one shape WHISPER_MODEL_FILE allows). */
  private modelPath(id: string): string {
    return join(whisperModelsDir(this.store.dir()), whisperCatalogModel(id)?.file ?? id)
  }

  private resolveServer(): ResolvedWhisperServer {
    const customPath = this.store.read().speechToText.serverPath
    const cached = this.resolved
    if (cached && cached.customPath === customPath && Date.now() - cached.at < RESOLVE_TTL_MS) return cached.value
    const value = (this.deps.resolve ?? resolveWhisperServer)({
      dataDir: this.store.dir(), customPath, platform: this.deps.platform, env: this.deps.env,
    })
    this.resolved = { at: Date.now(), customPath, value }
    return value
  }

  private progress(job: SttProgress, p: ProvisionProgress): void {
    job.phase = p.phase
    job.pct = p.pct
    announce()
  }

  private setLastError(message: string | null): void {
    if (this.lastError === message) return
    this.lastError = message
    announce()
  }
}

/** The model a transcription uses: the saved one when it is installed, else the first installed in the list's order
 *  (the catalog's, recommended first). A saved model that was deleted by hand must not leave voice input dead while
 *  another model sits installed. '' when none is. */
export function activeModel(models: readonly SttModel[], saved: string): string {
  const installed = models.filter((m) => m.installed)
  return (installed.find((m) => m.id === saved) ?? installed[0])?.id ?? ''
}

/** Whether the GPU option can do anything here: a server with its GPU build beside it, a custom or system binary (it
 *  says what it used once it runs), or a GPU build that can be installed. */
function gpuOptionApplies(server: ResolvedWhisperServer, gpuBuild: SttStatus['server']['gpuBuild']): boolean {
  if (server.ok && (server.gpuPath !== undefined || server.source === 'custom' || server.source === 'system')) return true
  return gpuBuild.state === 'available'
}

/** warm()'s work: the server starts and loads its model, and transcribes nothing, so no GPU kernel is compiled. */
async function startOnly(): Promise<void> {}

function transcribes(work: unknown): boolean {
  return work !== startOnly
}

/** A GPU launch's binary and model: what the GPU compiles kernels for. */
function kernelKey(launch: WhisperLaunch): string {
  return JSON.stringify([launch.binPath, launch.modelPath])
}

function runningOnOf(device: ParsedDevice | null): SttStatus['runningOn'] {
  return device ? { device: device.kind, name: device.name, backend: device.backend, memory: device.memory } : null
}

/** Whether `after` says VRAM was freed since `before`: not when an engine start ran while it was asked for (its weights
 *  had not landed), nor across an engine start (the card's use changed for another reason). */
function comparableReadings(before: MemorySample, after: MemorySample): boolean {
  return !after.engineStarting && after.engineStarts === before.engineStarts
}

function sameEngineStarts(a: EngineStartsAsked, b: EngineStartsAsked): boolean {
  return a.engineStarts === b.engineStarts && a.engineStarting === b.engineStarting
}

/** Resolves when `work` settles or `ms` has passed, whichever is first. */
async function settledWithin(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<void>((resolve) => { timer = setTimeout(resolve, ms) })
  try {
    await Promise.race([work.catch(() => {}), deadline])
  } finally {
    clearTimeout(timer)
  }
}

/** whisper-server's `json` answer with its text as one tidy line. */
function tidyJson(body: string): string {
  try {
    const parsed = JSON.parse(body) as { text?: unknown }
    return JSON.stringify({ ...parsed, text: tidyTranscript(typeof parsed.text === 'string' ? parsed.text : '') })
  } catch {
    throw new VoiceError(502, 'stt_failed', 'whisper-server answered with something that is not a transcript.')
  }
}

/** whisper-server's refusal as ours: 400 for audio it cannot read, 500 with `{"error": "..."}` for a decode that
 *  failed. */
function refusalFrom(status: number, body: string): VoiceError {
  let reason = ''
  try {
    const parsed = JSON.parse(body) as { error?: unknown }
    if (typeof parsed.error === 'string') reason = parsed.error
  } catch {
    reason = body.trim().slice(0, 200)
  }
  if (status >= 400 && status < 500) {
    // Its HTTP library replaces every 400's body with the bare text "Invalid request", which says nothing more.
    const detail = reason && reason !== 'Invalid request' ? ` (${reason})` : ''
    return new VoiceError(400, 'invalid_audio', `whisper could not read this audio${detail}. Send a WAV, MP3, FLAC or Ogg Vorbis file.`)
  }
  return new VoiceError(502, 'stt_failed', `whisper could not transcribe this audio${reason ? `: ${reason}` : '.'}`)
}

function asVoiceError(e: unknown): VoiceError {
  if (e instanceof VoiceError) return e
  if (e instanceof WhisperStartError) return new VoiceError(503, 'stt_start_failed', e.message)
  if (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
    return new VoiceError(502, 'stt_failed', 'whisper took too long to transcribe this audio.')
  }
  return new VoiceError(502, 'stt_failed', `whisper-server did not answer: ${messageOf(e)}`)
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** Hugging Face's origin, overridable as downloads.ts's is (TURBOLLM_HF_BASE: the Docker E2E harness's fixture server). */
function hfBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.TURBOLLM_HF_BASE?.trim()
  return override ? override.replace(/\/+$/, '') : 'https://huggingface.co'
}

/** The page's voice status changed: tell the pages that show it (events/bus.ts; keys only, they refetch). */
function announce(): void {
  emitInvalidation('voice')
}
