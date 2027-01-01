// The guard rig's doubles for every collaborator but the clock (gpu-guard-split checks.md, Harness). Each one writes
// what the guard made it do into one ordered effect log, in the words of the guard vectors (`gpgs_guard.json`):
// "stop model-m", "save cache model-m", "start model-m on /engines/e1/llama-server reported", "stop pool slots", ...
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ConfigStore, Engine } from '../../../config/config'
import { writeFileAtomicSync } from '../../../util/atomic-write'
import type { FetchImpl } from '../../comfy-guard'
import { type LoadHooks, LoadPausedError, type Manager, type StartOpts, type State, type Status } from '../../manager'

export const PAUSED_TEXT = 'ComfyUI is rendering — model loading is paused until its queue finishes.'

/** Model options as the vectors write them. `eligible`: its prompt cache may be saved (a text-only llama.cpp model). */
export interface VectorOpts {
  model: string
  engine: string
  engine_name: string
  binary: string
  options: string
  eligible: boolean
}

/** A gate that holds a step until the test lets it go. */
export class Gate {
  private open!: () => void
  readonly opened = new Promise<void>((resolve) => {
    this.open = resolve
  })
  release(): void {
    this.open()
  }
}

/** The configuration double: every value the guard reads, changeable between steps. */
export class RigSettings {
  gate = true
  gatePath = '/comfyui/custom_nodes/turbollm_gate'
  url = ''
  reverseGate = false
  cachePersist = false
  selected = 'e1'
  readonly store: ConfigStore

  constructor(readonly dataDir: string) {
    const config = () => ({
      comfyui: { enabled: this.gate, gatePath: this.gatePath, url: this.url, reverseGate: this.reverseGate, cachePersist: this.cachePersist },
      activeEngineId: this.selected,
    })
    this.store = { snapshot: config, read: config, dir: () => this.dataDir } as unknown as ConfigStore
  }
}

/** The engine registry double. Binary paths are real files under the run's folder, or deliberately missing. */
export class RigRegistry {
  private readonly engines = new Map<string, Engine>()

  constructor(
    private readonly root: string,
    private readonly names: ReadonlyMap<string, string>,
  ) {}

  readonly lookup = (id: string): Engine | undefined => this.engines.get(id)

  register(id: string, binary: string, exists: boolean): Engine {
    const binPath = join(this.root, binary)
    if (exists) {
      mkdirSync(dirname(binPath), { recursive: true })
      writeFileAtomicSync(binPath, '#!/bin/sh\n')
    }
    // The version names the build, so a cache saved from one build is not the cache of another (slotCacheKey).
    const engine = { id, name: this.names.get(id) ?? id, binPath, kind: 'llama-server', version: binary, capabilities: { kvTypes: [], flags: [] }, addedAt: '' } as Engine
    this.engines.set(id, engine)
    return engine
  }

  remove(id: string): void {
    this.engines.delete(id)
  }

  /** The engine as the vectors name it, registered or not. */
  engineFor(opts: VectorOpts): Engine {
    const registered = this.engines.get(opts.engine)
    if (registered && registered.binPath === join(this.root, opts.binary)) return registered
    return { id: opts.engine, name: opts.engine_name, binPath: join(this.root, opts.binary), kind: 'llama-server', version: opts.binary, capabilities: { kvTypes: [], flags: [] }, addedAt: '' } as Engine
  }

  /** A binary path as the vectors write it (the run's folder taken off). */
  display(binPath: string): string {
    return binPath.startsWith(this.root) ? binPath.slice(this.root.length) : binPath
  }
}

export function startOptsOf(opts: VectorOpts, engine: Engine): StartOpts {
  return {
    engine,
    model: { key: opts.model, name: opts.model, quant: 'Q4', ctx: 8192, vision: !opts.eligible },
    modelPath: `/models/${opts.model}.gguf`,
    extraArgs: opts.options.split(' '),
  }
}

/** What the next start, restart or resume of the engine double does, at the points the real engine has them. */
export interface StartScript {
  /** Between the pre-start and the pre-spawn checks (the load gate and the spawn). */
  atSpawnPoint?: () => Promise<void>
  /** After the pre-spawn check refused, before that refusal settles the start. */
  afterRefusal?: () => Promise<void>
  /** The start rejects with this message after both checks passed. */
  rejectWith?: string
  /** After the spawn, while the engine is starting. */
  afterSpawn?: () => Promise<void>
  /** The start settles only once this opens. */
  settleGate?: Promise<void>
  /** The state the start settles in: running unless the test says otherwise. */
  settleAs?: 'running' | 'starting' | 'error'
  /** The model running once the start settles, when another one than the one started. */
  runningInstead?: StartOpts
}

/** How one reload attempt the engine double was asked to start ended, as the engine saw it (GPGS-C-010.8): its model
 *  running, refused by the guard's checks (the paused refusal), or stopped by a new holder while it was starting. */
export interface AttemptOutcome {
  outcome: 'running' | 'refused' | 'stopped while starting'
  model: string
}

/** The engine double: a primary engine whose state and options are scripted, recording every force stop, start,
 *  resume, error clear and outcome report, announcing each state change to its subscribers. */
export class RigEngine {
  state: State
  current: StartOpts | null
  recorded: StartOpts | null
  err: string | null = null
  unreported: boolean
  forceStops = 0
  settledAt: number | null = null
  readonly starts: Array<{ opts: StartOpts; report: boolean }> = []
  readonly reports: Array<{ model: string; loaded: boolean }> = []
  /** Each error text of the failed-load state the engine was put in (MGEN-C-033), in order; the paused text of a
   *  paused load is not one. */
  readonly failedLoads: string[] = []
  /** Starts and resumes the guard's checks refused with the paused refusal. */
  refusals = 0
  private attemptStarting: StartOpts | null = null
  private stopGate: Gate | null = null
  private script: StartScript = {}
  private readonly stateListeners = new Set<(state: State) => void>()
  readonly manager: Manager

  constructor(
    private readonly effects: string[],
    private readonly display: (binPath: string) => string,
    private readonly now: () => number,
    initial: { state: State; opts: StartOpts | null; unreported?: boolean },
    private readonly onAttemptOutcome: (outcome: AttemptOutcome) => void = () => {},
  ) {
    this.state = initial.state
    this.current = initial.opts
    this.recorded = initial.opts
    this.unreported = initial.unreported ?? false
    this.manager = {
      status: () => this.status(),
      target: () => (this.state === 'running' ? 'http://rig-engine.invalid' : null),
      currentOpts: () => (this.state === 'running' || this.state === 'starting' ? this.current : null),
      restartOpts: () => this.recorded,
      clearError: () => this.clearError(),
      stopAndWait: (opts?: { force?: boolean; onPausedLoad?: () => void }) => this.stopAndWait(opts),
      start: (opts: StartOpts, hooks?: LoadHooks, report = false) => this.start(opts, hooks, report),
      load: (opts: StartOpts, hooks?: LoadHooks) => this.resume(opts, hooks),
      restart: (hooks?: LoadHooks) => this.resume(this.recorded, hooks),
      recordLoadFailure: (opts: StartOpts, err: unknown) => this.recordLoadFailure(opts, err),
      onStateChange: (listener: (state: State) => void) => {
        this.stateListeners.add(listener)
        return () => this.stateListeners.delete(listener)
      },
    } as unknown as Manager
  }

  /** How many subscribers to state changes remain. */
  stateSubscribers(): number {
    return this.stateListeners.size
  }

  /** The next stop the guard asks for waits until the returned gate opens. */
  holdNextStop(): Gate {
    this.stopGate = new Gate()
    return this.stopGate
  }

  nextStart(script: StartScript): void {
    this.script = script
  }

  /** The engine changes state on its own (readiness reached, a crash), announcing it as the real engine does. */
  becomes(state: State, options: { running?: StartOpts; error?: string } = {}): void {
    if (options.running) this.current = options.running
    if (options.error !== undefined) this.err = options.error
    this.setState(state)
  }

  /** A load the user asked for (the Load the Models screen), through the guard's pre-start and pre-spawn checks the
   *  way the engine lifecycle hands them. */
  async loadAsUser(opts: StartOpts, hooks: LoadHooks): Promise<void> {
    if (this.isActive()) {
      this.effects.push(`stop ${this.current?.model.name ?? 'engine'} for the load`)
      this.current = null
      this.setState('stopped')
    }
    this.recorded = opts
    try {
      await hooks.beforeStart?.()
      hooks.beforeSpawn?.()
    } catch (e) {
      this.enterError(e)
      this.effects.push(e instanceof LoadPausedError ? `paused ${opts.model.name}` : `load failed ${opts.model.name}: ${this.err}`)
      return
    }
    this.effects.push(`load ${opts.model.name}`)
    this.current = opts
    this.err = null
    this.setState('running')
  }

  private status(): Status {
    const err = this.err === null ? null : { code: 'load_failed', message: this.err, exitCode: -1, logTail: [] }
    return { state: this.state, err, port: 0, pid: 0, model: this.current?.model ?? null, loadElapsedMs: 0 }
  }

  private isActive(): boolean {
    return this.state === 'running' || this.state === 'starting' || this.state === 'stopping'
  }

  /** The failed-load state of a load that never reached the engine (seam plan 11.3 B, `Manager.recordLoadFailure`):
   *  as Manager.load's catch leaves it, error with the failure's text. */
  private recordLoadFailure(opts: StartOpts, err: unknown): void {
    this.recorded = opts
    this.current = null
    this.enterError(err)
  }

  private enterError(e: unknown): void {
    this.err = e instanceof Error ? e.message : String(e)
    if (this.err !== PAUSED_TEXT) this.failedLoads.push(this.err)
    this.setState('error')
  }

  private setState(next: State): void {
    if (next === this.state) return
    this.state = next
    for (const listener of [...this.stateListeners]) listener(next)
  }

  private clearError(): void {
    this.effects.push('clear paused text')
    this.err = null
    this.setState('stopped')
  }

  private async stopAndWait(opts?: { force?: boolean; onPausedLoad?: () => void }): Promise<void> {
    this.effects.push(`stop ${this.current?.model.name ?? 'engine'}`)
    if (opts?.force) this.forceStops++
    if (this.attemptStarting && this.state === 'starting') this.onAttemptOutcome({ outcome: 'stopped while starting', model: this.attemptStarting.model.name })
    this.attemptStarting = null
    if (this.unreported && (this.state === 'starting' || this.state === 'running')) opts?.onPausedLoad?.()
    const gate = this.stopGate
    this.stopGate = null
    if (gate) await gate.opened
    this.current = null
    this.unreported = false
    this.setState('stopped')
  }

  private async start(opts: StartOpts, hooks: LoadHooks | undefined, report: boolean): Promise<void> {
    const script = this.takeScript()
    await this.passChecks(hooks, script, opts)
    this.effects.push(`start ${opts.model.name} on ${this.display(opts.engine.binPath)}${report ? ' reported' : ''}`)
    await this.spawn(opts, report, script)
  }

  /** The resume of a load the render paused: Manager.restart of the recorded load, or Manager.load of it on a moved
   *  engine. A refusal is kept as the engine's error, as Manager.load keeps it. */
  private async resume(opts: StartOpts | null, hooks: LoadHooks | undefined): Promise<void> {
    if (!opts) throw new Error('nothing to restart')
    const script = this.takeScript()
    this.recorded = opts
    try {
      await this.passChecks(hooks, script, opts)
    } catch (e) {
      this.enterError(e)
      throw e
    }
    this.effects.push(`resume ${opts.model.name} on ${this.display(opts.engine.binPath)}`)
    await this.spawn(opts, false, script)
  }

  private takeScript(): StartScript {
    const script = this.script
    this.script = {}
    return script
  }

  private async passChecks(hooks: LoadHooks | undefined, script: StartScript, opts: StartOpts): Promise<void> {
    try {
      await hooks?.beforeStart?.()
      await script.atSpawnPoint?.()
      hooks?.beforeSpawn?.()
    } catch (e) {
      // Noted when the check refuses; the refusal settles the start only after `afterRefusal`.
      if (e instanceof LoadPausedError) this.noteRefusal(opts)
      await script.afterRefusal?.()
      throw e
    }
    if (script.rejectWith) throw new Error(script.rejectWith)
  }

  private noteRefusal(opts: StartOpts): void {
    this.refusals++
    this.onAttemptOutcome({ outcome: 'refused', model: opts.model.name })
  }

  private async spawn(opts: StartOpts, report: boolean, script: StartScript): Promise<void> {
    this.starts.push({ opts, report })
    this.current = opts
    this.err = null
    this.unreported = report
    this.attemptStarting = opts
    this.setState('starting')
    await script.afterSpawn?.()
    await script.settleGate
    this.settledAt = this.now()
    if (this.state !== 'starting' || this.attemptStarting !== opts) return
    this.attemptStarting = null
    if (script.runningInstead) this.current = script.runningInstead
    this.settleAs(script.settleAs ?? 'running')
    if (this.isRunning()) this.onAttemptOutcome({ outcome: 'running', model: this.current?.model.name ?? opts.model.name })
    if (report) this.reports.push({ model: opts.model.name, loaded: this.isRunning() })
    this.unreported = false
  }

  private isRunning(): boolean {
    return this.state === 'running'
  }

  private settleAs(state: 'running' | 'starting' | 'error'): void {
    if (state === 'error') this.enterError(new Error('the engine exited while it loaded'))
    else this.setState(state)
  }
}

export type HttpAnswer = 'ok' | `status:${number}` | 'refused' | 'timeout' | 'other'

export interface RecordedRequest {
  method: string
  url: string
  contentType: string | undefined
  body: unknown
  timeoutMs: number | undefined
  atMs: number
}

/** The HTTP client double: records every request with its deadline and answers per script, optionally held. */
export class RigHttp {
  readonly requests: RecordedRequest[] = []
  freeAnswer: HttpAnswer = 'ok'
  saveAnswer: HttpAnswer = 'ok'
  restoreAnswer: HttpAnswer = 'ok'
  private holdNext: Gate | null = null
  /** The deadline each signal handed to a request carries, as AbortSignal.timeout made it (GPGS-SF-4). */
  readonly deadlines = new WeakMap<AbortSignal, { ms: number; expire: () => void }>()

  constructor(
    private readonly effects: string[],
    private readonly runningModel: () => string,
    private readonly now: () => number,
  ) {}

  /** The next request's answer waits until the returned gate opens. */
  holdNextAnswer(): Gate {
    this.holdNext = new Gate()
    return this.holdNext
  }

  readonly fetch: FetchImpl = async (url, init) => {
    const signal = init?.signal ?? undefined
    const headers = (init?.headers ?? {}) as Record<string, string>
    this.requests.push({
      method: init?.method ?? 'GET',
      url,
      contentType: headers['content-type'],
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
      timeoutMs: signal ? this.deadlines.get(signal)?.ms : undefined,
      atMs: this.now(),
    })
    const answer = this.answerFor(url)
    const gate = this.holdNext
    this.holdNext = null
    if (gate) await gate.opened
    return this.respond(answer, signal)
  }

  /** The platform client (global fetch) as the collaborator, recording each request first: a real local socket answers. */
  readonly recordingPlatformClient: FetchImpl = (url, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>
    this.requests.push({
      method: init?.method ?? 'GET',
      url,
      contentType: headers['content-type'],
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
      timeoutMs: undefined,
      atMs: this.now(),
    })
    return globalThis.fetch(url, init)
  }

  private answerFor(url: string): HttpAnswer {
    if (url.includes('action=save')) {
      this.effects.push(`save cache ${this.runningModel()}`)
      return this.saveAnswer
    }
    if (url.includes('action=restore')) {
      this.effects.push(`restore cache ${this.runningModel()}`)
      return this.restoreAnswer
    }
    return this.freeAnswer
  }

  private respond(answer: HttpAnswer, signal: AbortSignal | undefined): Promise<{ ok: boolean; status: number }> {
    if (answer === 'ok') return Promise.resolve({ ok: true, status: 200 })
    if (answer.startsWith('status:')) return Promise.resolve({ ok: false, status: Number(answer.slice('status:'.length)) })
    // The platform client's network-failure error for a refused connection.
    if (answer === 'refused') return Promise.reject(new TypeError('fetch failed'))
    if (answer === 'other') return Promise.reject(new Error('the answer could not be read'))
    const deadline = signal ? this.deadlines.get(signal) : undefined
    if (!signal || !deadline) return Promise.reject(new Error('a request with no deadline never ends'))
    deadline.expire()
    return Promise.reject(signal.reason)
  }
}

/** The pool-slot stopper double; `holdNext` makes the next stop end only at `finishHeld` (the vectors' held unload). */
export class RigPoolSlots {
  calls = 0
  private held: Gate | null = null
  private holdsNext = false

  constructor(private readonly effects: string[]) {}

  holdNext(): void {
    this.holdsNext = true
  }

  finishHeld(): void {
    this.held?.release()
    this.held = null
  }

  readonly stop = async (): Promise<void> => {
    this.calls++
    this.effects.push('stop pool slots')
    if (!this.holdsNext) return
    this.holdsNext = false
    this.held = new Gate()
    await this.held.opened
  }
}

export class RigAutoTune {
  cancels = 0
  constructor(
    private readonly effects: string[],
    public running: boolean,
  ) {}
  readonly port = {
    isRunning: () => this.running,
    cancel: () => {
      this.cancels++
      this.running = false
      this.effects.push('cancel auto-tune')
    },
  }
}

/** The gateway swap lock double: serialises the functions it is given and records each enter and exit. */
export class RigSwapLock {
  readonly order: string[] = []
  private tail: Promise<unknown> = Promise.resolve()

  /** The guard's port. */
  readonly lock = <T>(fn: () => Promise<T>): Promise<T> => this.runAs('guard', fn)

  runAs<T>(label: string, fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(async () => {
      this.order.push(`enter ${label}`)
      try {
        return await fn()
      } finally {
        this.order.push(`exit ${label}`)
      }
    })
    this.tail = run.catch(() => undefined)
    return run
  }
}
