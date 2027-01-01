// The rig of the GPU hold flows (flow:mgen-swap-once-per-queue and the methods after it in checks.md): a media daemon
// (media-daemon.ts) whose engine is the stand-in llama-server (gpu-stand-in.ts) with keep-N 1, the fixture models M,
// X and broken in its library (Scanner mocked, no model file is parsed), the test-backend sharing the GPU, the gate
// toggle as the flow sets it, and one event subscriber from boot. It counts effects instead of sleeping: model
// process starts come from the stand-in's starts.log, unloads from the real Manager's stopAndWait, job acceptances
// from the test-backend, and each is put on one timeline so a test can read their order.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import type { Config, Engine } from '../../../config/config'
import { Manager } from '../../../engines/manager'
import type { RouteResult } from '../../../gateway/model-router'
import type { ModelEntry } from '../../../models/scanner'
import { Scanner } from '../../../models/scanner'
import { DEFAULT_WAIT_DEADLINE_MS, Signal } from './deadline'
import type { EventLog, ReceivedEvent } from './event-log'
import { restartMediaDaemon } from './forward-restart'
import type { OtherBootOptions } from './media-boot-seam'
import { bootMediaDaemon, type MediaClock, type MediaDaemon, textToImage } from './media-daemon'
import { LOAD_OPTIONS_CTX, modelPorts, type ModelStart, StandInEngine } from './gpu-stand-in'
import { type HeldChatTurn, startChatStream, startChatTurn, track, type Tracked } from './gpu-requests'
import { type RenderScript, TestBackend } from './test-backend'

export const ENGINE_ID = 'stand-in'
export const ENGINE_B_ID = 'stand-in-b'
const WAIT_DEADLINE_MS = 30_000

export interface GpuRigOptions {
  /** The criterion under test, prefixed to every assertion message of the rig. */
  criterion: string
  /** Settings > ComfyUI gate toggle (`comfyui.enabled`); off unless the flow turns it on. */
  gate?: boolean
  /** `mediaGeneration.sharesGpu` and the test-backend's own answer; on unless the flow turns it off. */
  sharesGpu?: boolean
  /** The ComfyUI backend on this address instead of the test-backend (flow:mgen-own-prompts-skip-gate). */
  comfyUrl?: string
  /** The selected media backend: the test-backend (default), or ComfyUI (at `comfyUrl`, or with no address set). */
  backend?: 'test' | 'comfyui'
  /** The stand-in engine the test built (an engine probe, say); a default stand-in when absent. */
  engine?: StandInEngine
  /** Every other daemon boot option (the gateway's timings, ...). */
  boot?: OtherBootOptions
  /** `gateway.autoSwap`; on unless the flow turns it off. */
  autoSwap?: boolean
  /** Load profile fields of every fixture model beside its pinned port (the slot-wait run's `parallel`). */
  modelProfile?: Record<string, unknown>
  clock?: MediaClock
  /** "Load the last model at startup". */
  autoLoadOnStart?: boolean
  /** A second engine B registered beside the selected one (flow:mgen-restart-waits-on-hold). */
  engineB?: boolean
  /** Any other configuration the flow needs at boot (an External Chat API key, the API's mount). */
  configure?: (c: Config) => void
}

export interface UnloadRecord {
  model: string
  ended: boolean
}

/** One booted daemon of a GPU hold flow; `reboot` starts the next one on the same data directory. */
export class GpuRig {
  readonly timeline: string[] = []
  readonly unloads: UnloadRecord[] = []
  readonly log: EventLog
  private unloadHold: { released: Signal; deadlineMs: number } | null = null
  private stopping: Promise<void> | null = null

  private constructor(
    readonly t: TestContext,
    readonly opts: GpuRigOptions,
    readonly daemon: MediaDaemon,
    readonly engine: StandInEngine,
    readonly backend: TestBackend,
    private readonly abort: AbortController,
  ) {
    this.log = daemon.subscribe()
    this.watchUnloads()
    this.watchAcceptances()
  }

  static async boot(t: TestContext, opts: GpuRigOptions): Promise<GpuRig> {
    const engine = opts.engine ?? new StandInEngine()
    const ports = await modelPorts(engine.models)
    const backend = new TestBackend()
    backend.sharesGpuWithChat = opts.sharesGpu ?? true
    const onComfyUi = opts.backend === 'comfyui' || Boolean(opts.comfyUrl)
    const daemon = await FixtureLibraries.of(t).whileBooting(engine, () =>
      bootMediaDaemon({
        backends: onComfyUi ? undefined : { test: backend },
        backend: onComfyUi ? 'comfyui' : 'test',
        clock: opts.clock,
        sharesGpu: opts.sharesGpu ?? true,
        comfyui: { enabled: opts.gate ?? false, url: opts.comfyUrl ?? '' },
        configure: (c) => configureEngine(c, engine, ports, opts),
        boot: opts.boot,
      }),
    )
    return GpuRig.wrap(t, opts, daemon, engine, backend)
  }

  /** Stops this daemon (its real stop) and starts the next one on the same data directory and engine, with the
   *  startup auto-load path on (`BootOptions.autoLoad`), so the start reads the swap record and the setting. */
  async reboot(): Promise<GpuRig> {
    await this.stop()
    const backend = new TestBackend()
    backend.sharesGpuWithChat = this.opts.sharesGpu ?? true
    const daemon = await FixtureLibraries.of(this.t).whileBooting(this.engine, () => restartMediaDaemon(this.daemon, { backends: { test: backend } }, { autoLoad: true }))
    return GpuRig.wrap(this.t, this.opts, daemon, this.engine, backend)
  }

  private static async wrap(t: TestContext, opts: GpuRigOptions, daemon: MediaDaemon, engine: StandInEngine, backend: TestBackend): Promise<GpuRig> {
    const abort = new AbortController()
    const rig = new GpuRig(t, opts, daemon, engine, backend, abort)
    t.after(async () => {
      await rig.stop()
      engine.killLeftovers()
    })
    await rig.log.opened
    return rig
  }

  /** The daemon's real stop (once, whether a reboot or the test's end asks first). */
  stop(): Promise<void> {
    this.abort.abort()
    this.stopping ??= this.daemon.stop()
    return this.stopping
  }

  get models() {
    return this.engine.models
  }

  /** The swap record of plan section 4. */
  get swapRecordPath(): string {
    return join(this.daemon.dataDir, 'media', 'swap-record.json')
  }

  swapRecordExists(): boolean {
    return existsSync(this.swapRecordPath)
  }

  starts(): ModelStart[] {
    return this.engine.starts()
  }

  /** `load_model`: the Load the Models screen sends, with load options (context size) of the caller's own. */
  async requestLoad(entry: ModelEntry, ctx = LOAD_OPTIONS_CTX): Promise<Response> {
    return this.post('/api/v1/engine/start', { modelKey: entry.key, profileOverrides: { ctx } })
  }

  /** Loads `entry` with options O and waits until the engine reports it running. */
  async loadModel(entry: ModelEntry, ctx = LOAD_OPTIONS_CTX): Promise<void> {
    const res = await this.requestLoad(entry, ctx)
    assert.equal(res.status, 202, `${this.opts.criterion}: the load of ${entry.name} answered ${res.status}`)
    await this.waitLoaded(entry)
  }

  /** `engine_restart`: the request the Engines card's Restart sends. */
  restartEngine(): Promise<Response> {
    return this.post('/api/v1/engine/restart', {})
  }

  /** `gate_acquire` as the gate node sends it; not awaited when a step needs a release during the unload. */
  gateAcquire(): Promise<Response> {
    return this.post('/api/v1/comfyui/acquire', {})
  }

  gateRelease(): Promise<Response> {
    return this.post('/api/v1/comfyui/release', {})
  }

  /** `chat_turn` through the daemon's own chat route, from a client with no deadline of its own. */
  chatTurn(model?: string): HeldChatTurn {
    const conversation = this.daemon.deps.db.createConversation({ title: 'held turn' })
    return startChatTurn(this.daemon.origin, conversation.id, this.abort.signal, model)
  }

  /** A chat route's turn with any body (`POST .../messages` with images, voice clips or a spoken reply asked for,
   *  `POST .../continue`), in conversation `conversationId` or a new one. */
  chatStream(body: Record<string, unknown>, options: { conversationId?: string; route?: 'messages' | 'continue' } = {}): HeldChatTurn {
    const conversationId = options.conversationId ?? this.daemon.deps.db.createConversation({ title: 'held turn' }).id
    const path = `/api/v1/conversations/${encodeURIComponent(conversationId)}/${options.route ?? 'messages'}`
    return startChatStream(this.daemon.origin, path, this.abort.signal, body)
  }

  /** Any other request to the daemon, tracked from its start: still open while held, or answered. */
  request(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Tracked<Response> {
    return track(
      fetch(`${this.daemon.origin}${path}`, {
        method: init.method ?? 'POST',
        headers: { 'content-type': 'application/json', ...init.headers },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: this.abort.signal,
      }),
    )
  }

  /** Resolves once the engine reports any model running. */
  waitRunning(): Promise<void> {
    return eventually(() => this.daemon.deps.manager.status().state === 'running', `${this.opts.criterion}: the engine reports a model loaded`)
  }

  /** `model_request` through the engine's model router. */
  modelRequest(entry: ModelEntry): Tracked<RouteResult> {
    return track(this.daemon.deps.modelRouter.route(entry.key))
  }

  /** Submits one job (text to image unless `fields` say otherwise) scripted by `script` (a held render:
   *  `{holdBeforeStep: 0}`). */
  async submit(prompt: string, script: Partial<RenderScript> = {}, fields: Record<string, unknown> = {}): Promise<string> {
    this.backend.next(script)
    const answer = await this.daemon.client.submit(textToImage(prompt, fields))
    assert.ok(answer.failure === null && typeof answer.body.id === 'string', `${this.opts.criterion}: submit answered ${answer.status} ${JSON.stringify(answer.body)}`)
    return answer.body.id
  }

  /** The job's event with stage `stage`. */
  stage(jobId: string, stage: string): Promise<ReceivedEvent> {
    return this.log.waitFor((e) => e.event === 'mgen.job' && e.data.id === jobId && e.data.stage === stage, `${jobId} ${stage}`)
  }

  ended(jobId: string): Promise<ReceivedEvent> {
    return this.log.waitForEnd(jobId)
  }

  /** The engine part of `/api/v1/status` (its existing failed-load state is `state: 'error'` with `error`). */
  async engineStatus(): Promise<{ state: string; error?: { message: string } }> {
    const res = await fetch(`${this.daemon.origin}/api/v1/status`, { signal: AbortSignal.timeout(WAIT_DEADLINE_MS) })
    return ((await res.json()) as { engine: { state: string; error?: { message: string } } }).engine
  }

  /** Resolves once the engine reports `entry` running. */
  waitLoaded(entry: ModelEntry): Promise<void> {
    return eventually(() => {
      const st = this.daemon.deps.manager.status()
      return st.state === 'running' && st.model?.key === entry.key
    }, `${this.opts.criterion}: the engine reports ${entry.name} loaded`)
  }

  /** Resolves once the engine reports nothing running or starting. */
  waitUnloaded(): Promise<void> {
    return eventually(() => {
      const state = this.daemon.deps.manager.status().state
      return state === 'stopped' || state === 'error'
    }, `${this.opts.criterion}: the engine reports the model unloaded`)
  }

  /** Resolves once the stand-in has recorded `count` model process starts. */
  waitStarts(count: number): Promise<void> {
    return eventually(() => this.starts().length >= count, `${this.opts.criterion}: ${count} model process starts`)
  }

  /** Lets a load or restart the daemon has accepted run as far as it goes: returns once no engine start is in
   *  flight, or after `windowMs` when one stays in flight (a start held inside the load gate). A start that is not
   *  held spawns its model process before this returns. */
  async settleStarts(windowMs = 2_000): Promise<void> {
    const until = performance.now() + windowMs
    await turn()
    while (Manager.anyStarting() && performance.now() < until) await turn()
  }

  /** The observation window of a negative check after a daemon start ("no load within the window"): the startup paths
   *  run unprompted, so there is no event to wait for. Returns early once a model process start is recorded, then lets
   *  that start settle. */
  async watchStarts(windowMs = 3_000): Promise<void> {
    const from = this.starts().length
    const until = performance.now() + windowMs
    while (performance.now() < until && this.starts().length === from) await turn()
    await this.settleStarts()
  }

  /** Every unload from now on waits until the returned function is called (the harness's delayed unload); one the
   *  test never releases fails at `deadlineMs`. */
  holdUnloads(deadlineMs = DEFAULT_WAIT_DEADLINE_MS): () => void {
    const hold = { released: new Signal('gpu-rig', 'the delayed unload was not finished by the test'), deadlineMs }
    this.unloadHold = hold
    return () => {
      if (this.unloadHold === hold) this.unloadHold = null
      hold.released.fire()
    }
  }

  /** Index of the first timeline entry starting with `prefix`, or -1. */
  at(prefix: string): number {
    return this.timeline.findIndex((entry) => entry.startsWith(prefix))
  }

  private post(path: string, body: unknown): Promise<Response> {
    return fetch(`${this.daemon.origin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: this.abort.signal,
    })
  }

  private watchUnloads(): void {
    const manager = this.daemon.deps.manager
    const stopAndWait = manager.stopAndWait.bind(manager)
    this.t.mock.method(manager, 'stopAndWait', async (options?: Parameters<Manager['stopAndWait']>[0]) => {
      const st = manager.status()
      const loaded = (st.state === 'running' || st.state === 'starting') && st.model ? st.model : null
      const record = loaded ? { model: this.nameOf(loaded.key), ended: false } : null
      if (record) {
        this.unloads.push(record)
        this.timeline.push(`unload-begin:${record.model}`)
        const hold = this.unloadHold
        if (hold) await hold.released.wait(hold.deadlineMs)
      }
      await stopAndWait(options)
      if (record) {
        record.ended = true
        this.timeline.push(`unload-end:${record.model}`)
      }
    })
  }

  private watchAcceptances(): void {
    const accept = this.backend.accept.bind(this.backend)
    this.t.mock.method(this.backend, 'accept', (...args: Parameters<TestBackend['accept']>) => {
      this.timeline.push(`accept:${args[0].id}:starts=${this.starts().length}`)
      return accept(...args)
    })
  }

  private nameOf(key: string): string {
    return Object.values(this.models).find((m) => m.key === key)?.name ?? key
  }
}

/** Polls `done` on every turn of the event loop until it holds, failing with `what` at the deadline. */
export async function eventually(done: () => boolean, what: string, deadlineMs = WAIT_DEADLINE_MS): Promise<void> {
  const until = performance.now() + deadlineMs
  while (!done()) {
    if (performance.now() > until) assert.fail(`${what}: not reached within ${deadlineMs} ms`)
    await turn()
  }
}

/** One turn of the event loop (I/O included); not a timer, so mocked timers do not stop it. */
export function turn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

/** The phases of `mgen.queue` events received from index `from` on, with repeats of the same phase collapsed. */
export function phaseChanges(log: EventLog, from = 0): string[] {
  const phases: string[] = []
  for (const event of log.events.slice(from)) {
    if (event.event !== 'mgen.queue') continue
    const phase = String(event.data.phase)
    if (phases.at(-1) !== phase) phases.push(phase)
  }
  return phases
}

function configureEngine(c: Config, engine: StandInEngine, ports: Record<string, number>, opts: GpuRigOptions): void {
  const engines: Engine[] = [standInEngine(ENGINE_ID, engine.bin)]
  if (opts.engineB) engines.push(standInEngine(ENGINE_B_ID, engine.bin))
  c.engines = engines
  c.activeEngineId = ENGINE_ID
  c.gateway.autoSwap = opts.autoSwap ?? true
  c.gateway.keepN = 1
  c.autoLoadOnStart = opts.autoLoadOnStart ?? false
  c.comfyui.reverseGate = false
  opts.configure?.(c)
  for (const model of Object.values(engine.models)) {
    const profile = { ...opts.modelProfile, port: ports[model.key] }
    c.modelProfiles[model.key] = Object.fromEntries(engines.map((e) => [e.id, { profile, updatedAt: '' }])) as Config['modelProfiles'][string]
  }
}

function standInEngine(id: string, binPath: string): Engine {
  return { id, name: id, binPath, kind: 'llama-server', version: '', capabilities: { kvTypes: [], flags: [] }, addedAt: '' } as Engine
}

/** The model libraries of the stand-in engines a test boots daemons on. The library is mocked once per test, so two
 *  rigs running at once each see their own engine's fixture models: a daemon's scanner answers the models of the
 *  engine it was booted with, and a scanner not yet known (the boot scan of the daemon being booted) the models of the
 *  boot in progress, or with none in progress (a daemon the test booted on a rig's data folder) those of the last rig
 *  booted. Daemons boot one after another, so at most one boot is in progress. No file is scanned. */
export class FixtureLibraries {
  private static readonly byTest = new WeakMap<TestContext, FixtureLibraries>()
  private readonly byScanner = new Map<Scanner, ModelEntry[]>()
  private booting: ModelEntry[] | null = null
  private lastBooted: ModelEntry[] = []

  private constructor(t: TestContext) {
    const libraries = this
    t.mock.method(Scanner.prototype, 'list', function (this: Scanner) {
      return { models: libraries.modelsOf(this), scanning: false, lastScanAt: '' }
    })
    t.mock.method(Scanner.prototype, 'get', function (this: Scanner, key: string) {
      return libraries.modelsOf(this).find((m) => m.key === key)
    })
    t.mock.method(Scanner.prototype, 'rescan', () => Promise.resolve())
  }

  /** The libraries of `t`'s daemons, mocked on first use. */
  static of(t: TestContext): FixtureLibraries {
    const known = FixtureLibraries.byTest.get(t)
    if (known) return known
    const libraries = new FixtureLibraries(t)
    FixtureLibraries.byTest.set(t, libraries)
    return libraries
  }

  /** Boots a daemon whose library holds `engine`'s fixture models. */
  async whileBooting(engine: StandInEngine, boot: () => Promise<MediaDaemon>): Promise<MediaDaemon> {
    assert.equal(this.booting, null, 'two stand-in daemons boot at once')
    const models = Object.values(engine.models)
    this.booting = models
    try {
      const daemon = await boot()
      this.byScanner.set(daemon.deps.scanner, models)
      this.lastBooted = models
      return daemon
    } finally {
      this.booting = null
    }
  }

  private modelsOf(scanner: Scanner): ModelEntry[] {
    return this.byScanner.get(scanner) ?? this.booting ?? this.lastBooted
  }
}
