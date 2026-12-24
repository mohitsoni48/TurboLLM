// The guard rig of gpu-guard-split checks.md (Harness): one guard built over doubles for every collaborator, each
// recording into one ordered effect log, on the manual clock. `builder` (comfy-guard-builder.ts) builds today's guard
// or the split one; nothing here knows which. `replayGuardCase` runs one case of `gpgs_guard.json` on it, and
// `runsOn` says which build a case is run against (its `input.build`).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { eventBus } from '../../../events/bus'
import { tmpDir } from '../../../test-support/tmp'
import * as guardModule from '../../comfy-guard'
import type { ComfyGuard, GpuHolder } from '../../comfy-guard'
import type { StartOpts, State } from '../../manager'
import { buildComfyGuard, type GuardSource, routeProcessClockTo, takesPortsAtConstruction } from './comfy-guard-builder'
import {
  type AttemptOutcome,
  RigAutoTune,
  RigEngine,
  RigHttp,
  RigPoolSlots,
  RigRegistry,
  RigSettings,
  RigSwapLock,
  type StartScript,
  startOptsOf,
  type VectorOpts,
} from './guard-doubles'
import { ManualClock, settle } from './manual-clock'
import { captureReloadFailures, optionsInVectorWords, type ReloadFailureRecord } from './reload-failure-capture'

const VECTORS = join(import.meta.dirname, '../../../../../specs/gpu-guard-split/validation/vectors')
const LEASE_ENV = 'TURBOLLM_COMFY_LEASE_MIN'

/** Which guard a vector case is run against: today's (constructor and setters) or the split (GPGS-C-010). */
export type GuardBuild = 'today' | 'split'

export interface RigInput {
  /** Absent: both builds give the same effects and reads. */
  build?: GuardBuild
  settings: { gate: boolean; gate_node_path: boolean; cache: boolean; selected: string }
  engines: Record<string, { binary: string; exists: boolean }>
  engine: { state: State; opts: VectorOpts | null; unreported?: boolean }
  auto_tune?: boolean
  lease?: { minutes?: number | null; env?: string | null }
}

export type GuardOp = { op: string } & Record<string, unknown>

export interface GuardCase {
  id: string
  note: string
  input: RigInput & { ops: GuardOp[] }
  expect: { effects: string[]; reads: Array<Record<string, unknown>> }
}

/** The build the rig's builder makes from the guard's module on this branch. */
export function builtGuard(source?: GuardSource): GuardBuild {
  return takesPortsAtConstruction(source) ? 'split' : 'today'
}

/** Whether `guardCase` is run against `build` (flow:gpgs-replay-guard-vectors). */
export function runsOn(guardCase: GuardCase, build: GuardBuild): boolean {
  return guardCase.input.build === undefined || guardCase.input.build === build
}

export function loadVectors<T>(name: string): T[] {
  return (JSON.parse(readFileSync(join(VECTORS, `${name}.json`), 'utf8')) as { cases: T[] }).cases
}

/** Model M on engine e1, as most flows start: running, eligible for the prompt cache. */
export const MODEL_M: VectorOpts = { model: 'model-m', engine: 'e1', engine_name: 'llama.cpp', binary: '/engines/e1/llama-server', options: 'ctx 8192', eligible: true }

export function vectorOpts(model: string, overrides: Partial<VectorOpts> = {}): VectorOpts {
  return { ...MODEL_M, model, ...overrides }
}

/** The usual rig: gate toggle on, gate node installed, cache opt-in off, engine e1 selected, model M running. */
export function rigInput(overrides: Partial<RigInput> = {}): RigInput {
  return {
    settings: { gate: true, gate_node_path: true, cache: false, selected: 'e1' },
    engines: { e1: { binary: MODEL_M.binary, exists: true }, e2: { binary: '/engines/e2/server', exists: true } },
    engine: { state: 'running', opts: MODEL_M, unreported: false },
    ...overrides,
  }
}

export interface ChangeNotice {
  holders: GpuHolder[]
  held: boolean
  reloadKey: string | null
}

/** One entry of a run's reload attempts in order (GPGS-C-010.8): an announce line (a model being loaded again), or
 *  how an attempt ended, as the engine double saw it or as a reported failed reload. */
export type AttemptEvent =
  | { kind: 'announce'; text: string }
  | { kind: 'outcome'; outcome: AttemptOutcome['outcome'] | 'reported failure'; model: string }

export interface RigRead {
  enabled: boolean
  installed: boolean
  held: boolean
  blocked: boolean
  suspended_model_key: string | null
  last_signal_ago_ms: number | null
  holders: GpuHolder[]
  claimed: boolean
  loads_on_release: string | null
  deferred: string | null
}

export class GuardRig {
  readonly effects: string[] = []
  readonly reads: Array<Record<string, unknown>> = []
  /** Every log line in order; `effectIndex` is the place in `effects` of the effect the line was written as. */
  readonly logs: Array<{ level: 'log' | 'warn' | 'error'; text: string; effectIndex?: number }> = []
  /** Every reload failure the guard reported (MGEN-C-116), in order. */
  readonly reloadFailures: ReloadFailureRecord[] = []
  readonly attempts: AttemptEvent[] = []
  /** The reasons of the prompt-cache restore skip lines (error surfacing ERRS-C-001), kept apart from `effects`:
   *  gpu-guard-split's vectors predate those lines and do not name them. */
  readonly restoreSkips: string[] = []
  readonly notices: ChangeNotice[] = []
  readonly reloadedNotices: Array<{ modelKey: string; engineId: string }> = []
  readonly rejections: string[] = []
  statusInvalidations = 0
  readonly clock = new ManualClock()
  readonly settings: RigSettings
  readonly registry: RigRegistry
  readonly engine: RigEngine
  readonly http: RigHttp
  readonly poolSlots: RigPoolSlots
  readonly autoTune: RigAutoTune
  readonly swapLock = new RigSwapLock()
  readonly guard: ComfyGuard
  private isRecording = true
  private activeChangeListeners = 0
  private leaseProbe: ComfyGuard | null = null
  private unresolvedReports: Array<{ failure: ReloadFailureRecord; effectIndex: number }> = []

  private constructor(
    t: TestContext,
    input: RigInput,
    readonly source: GuardSource,
    readonly leaseMinutes: number | undefined,
    private readonly usesPlatformClient: boolean,
  ) {
    const root = tmpDir('tllm-gpgs-rig-')
    this.settings = new RigSettings(join(root, 'data'))
    this.settings.gate = input.settings.gate
    this.settings.gatePath = input.settings.gate_node_path ? '/comfyui/custom_nodes/turbollm_gate' : ''
    this.settings.cachePersist = input.settings.cache
    this.settings.selected = input.settings.selected
    this.registry = new RigRegistry(join(root, 'fs'), engineNames(input))
    for (const [id, entry] of Object.entries(input.engines)) this.registry.register(id, entry.binary, entry.exists)
    const running = input.engine.opts ? this.startOpts(input.engine.opts) : null
    this.engine = new RigEngine(
      this.effects,
      (p) => this.registry.display(p),
      () => this.clock.now(),
      { state: input.engine.state, opts: running, unreported: input.engine.unreported },
      (attempt) => this.attempts.push({ kind: 'outcome', ...attempt }),
    )
    this.http = new RigHttp(this.effects, () => this.engine.current?.model.name ?? 'engine', () => this.clock.now())
    this.poolSlots = new RigPoolSlots(this.effects)
    this.autoTune = new RigAutoTune(this.effects, input.auto_tune ?? false)
    this.installCaptures(t)
    this.guard = this.buildGuard()
    this.watchChangeListeners(this.guard)
    this.guard.onChange(() => this.notices.push(this.noticeNow()))
    captureReloadFailures(this.guard, (failure) => this.noteReloadFailure(failure))
    t.after(() => this.leaseProbe?.stop())
  }

  /** A rig over `input`, with the lease length from `input.lease` (the construction value, else the environment
   *  value, which today's guard reads when its module loads: a fresh copy of the module is loaded for it, GPGS-SF-3). */
  static async build(
    t: TestContext,
    input: RigInput,
    options: { source?: GuardSource; probesLease?: boolean; platformClient?: boolean } = {},
  ): Promise<GuardRig> {
    const lease = input.lease ?? {}
    const env = lease.env ?? undefined
    const isEnvSensitive = env !== undefined || process.env[LEASE_ENV] !== undefined
    const before = process.env[LEASE_ENV]
    setLeaseEnv(env)
    try {
      const source = options.source ?? (isEnvSensitive ? await freshGuardSource(env ?? 'unset') : guardModule)
      const rig = new GuardRig(t, input, source, lease.minutes ?? undefined, options.platformClient ?? false)
      if (options.probesLease) rig.leaseProbe = rig.buildProbe()
      return rig
    } finally {
      setLeaseEnv(before)
    }
  }

  startOpts(opts: VectorOpts): StartOpts {
    return startOptsOf(opts, this.registry.engineFor(opts))
  }

  /** Calls `fn` and keeps its rejection, if any, in `rejections` (a guard promise that must never reject). */
  fire(promise: Promise<unknown>): void {
    promise.catch((e: unknown) => {
      this.rejections.push(e instanceof Error ? e.message : String(e))
      this.effects.push(`rejected: ${e instanceof Error ? e.message : String(e)}`)
    })
  }

  acquire(holder: GpuHolder, options: { unload?: 'instant' | 'held'; save?: 'ok' | 'fail' } = {}): Promise<void> {
    if (options.unload === 'held') this.poolSlots.holdNext()
    this.http.saveAnswer = options.save === 'fail' ? 'status:500' : 'ok'
    return this.guard.acquire(holder)
  }

  userLoad(opts: StartOpts): Promise<void> {
    return this.engine.loadAsUser(opts, {
      beforeStart: () => this.guard.freeComfyUIBeforeLoad(),
      beforeSpawn: () => this.guard.refuseLoadWhileHeld(),
    })
  }

  deferLoad(opts: StartOpts): boolean {
    const isDeferred = this.guard.deferLoad(opts)
    this.effects.push(isDeferred ? `deferred ${opts.model.name}` : `load at once ${opts.model.name}`)
    return isDeferred
  }

  routineRestore(routineModelKey: string, opts: StartOpts): boolean {
    const takes = this.guard.reloadOnReleaseInstead(routineModelKey, opts)
    this.effects.push(`routine restore ${String(takes)}`)
    return takes
  }

  read(): RigRead {
    const status = this.guard.snapshot()
    return {
      enabled: status.enabled,
      installed: status.installed,
      held: status.held,
      blocked: status.blocked,
      suspended_model_key: status.suspendedModelKey,
      last_signal_ago_ms: status.lastSignalAgoMs,
      holders: status.holders,
      claimed: this.guard.gpuClaimed(),
      loads_on_release: this.guard.modelKeyLoadedOnRelease(),
      deferred: this.guard.deferredLoad()?.model.key ?? null,
    }
  }

  /** The change listeners the guard holds now, counted at every `onChange` of the guard and of its units. */
  changeListeners(): number {
    return this.activeChangeListeners
  }

  /** Warnings logged so far, all of them or those containing `text`. */
  warnings(text?: string): string[] {
    return this.logs.filter((line) => line.level !== 'log' && (text === undefined || line.text.includes(text))).map((line) => line.text)
  }

  /** The lease length the guard was built with, read as the delay of the lease a separate guard of the same build
   *  arms on the rig's clock (no effect of it is recorded). */
  async leaseLengthMs(): Promise<number> {
    const probe = this.leaseProbe ?? this.buildProbe()
    this.isRecording = false
    try {
      const before = this.clock.pendingTimers().length
      await probe.acquire('queue')
      const timers = this.clock.pendingTimers()
      if (timers.length !== before + 1) throw new Error(`the lease probe armed ${timers.length - before} timers, not 1`)
      return Math.max(...timers.map((timer) => timer.delayMs))
    } finally {
      probe.stop()
      this.isRecording = true
    }
  }

  async apply(op: GuardOp): Promise<void> {
    const handler = this.handlers()[op.op]
    if (!handler) throw new Error(`unknown vector operation ${op.op}`)
    const marks = { logs: this.logs.length, failedLoads: this.engine.failedLoads.length }
    this.unresolvedReports = []
    await handler(op)
    await settle()
    this.writeReportedFailures(marks)
  }

  private handlers(): Record<string, (op: GuardOp) => Promise<void> | void> {
    return {
      acquire: (op) => this.fire(this.acquire(op.holder as GpuHolder, { unload: op.unload as 'held' | undefined, save: op.save as 'fail' | undefined })),
      unload_done: () => this.poolSlots.finishHeld(),
      release: (op) => {
        this.engine.nextStart(this.reloadScript(op))
        this.fire(this.guard.release(op.holder as GpuHolder))
      },
      renew: (op) => this.guard.renew(op.holder as GpuHolder),
      advance: (op) => this.clock.advance(op.ms as number, settle),
      stop_guard: () => this.guard.stop(),
      set: (op) => {
        if (typeof op.gate === 'boolean') this.settings.gate = op.gate
        if (typeof op.selected === 'string') this.settings.selected = op.selected
      },
      engine_removed: (op) => this.registry.remove(op.engine as string),
      engine_moved: (op) => {
        this.registry.register(op.engine as string, op.binary as string, op.exists as boolean)
      },
      user_load: (op) => this.fire(this.userLoad(this.startOpts(op.opts as VectorOpts))),
      defer_load: (op) => {
        this.deferLoad(this.startOpts(op.opts as VectorOpts))
      },
      routine_restore: (op) => {
        this.routineRestore(op.routine_model as string, this.startOpts(op.opts as VectorOpts))
      },
      read: () => {
        this.reads.push({ ...this.read() })
      },
      read_lease: async () => {
        this.reads.push({ lease_ms: await this.leaseLengthMs() })
      },
    }
  }

  /** The release's interruptions, at the points of the engine double the vectors name. */
  private reloadScript(op: GuardOp): StartScript {
    const script: StartScript = {}
    const userLoad = op.user_load_before_spawn as VectorOpts | undefined
    const acquirer = op.acquire_before_spawn as GpuHolder | undefined
    if (userLoad || acquirer) {
      script.atSpawnPoint = async () => {
        if (userLoad) await this.userLoad(this.startOpts(userLoad))
        if (acquirer) await this.guard.acquire(acquirer)
      }
    }
    const releaser = op.release_before_settle as GpuHolder | undefined
    const stopsGuard = op.stop_before_settle === true
    if (releaser || stopsGuard) {
      script.afterRefusal = async () => {
        if (stopsGuard) this.guard.stop()
        if (releaser) this.fire(this.guard.release(releaser))
      }
    }
    const lateAcquirer = op.acquire_before_running as GpuHolder | undefined
    if (lateAcquirer) script.afterSpawn = () => this.guard.acquire(lateAcquirer)
    if (typeof op.start_rejects === 'string') script.rejectWith = op.start_rejects
    return script
  }

  private buildGuard(): ComfyGuard {
    return buildComfyGuard(
      {
        store: this.settings.store,
        manager: this.engine.manager,
        http: this.usesPlatformClient ? this.http.recordingPlatformClient : this.http.fetch,
        clock: this.clock,
        stopPoolSlots: this.poolSlots.stop,
        autoTune: this.autoTune.port,
        swapLock: this.swapLock.lock,
        engineLookup: this.registry.lookup,
        onReloaded: (modelKey, engineId) => {
          this.reloadedNotices.push({ modelKey, engineId })
          if (this.isRecording) this.effects.push(`notice reloaded ${modelKey} ${engineId}`)
        },
        leaseMinutes: this.leaseMinutes,
      },
      this.source,
    )
  }

  private buildProbe(): ComfyGuard {
    const stopped = new RigEngine([], (p) => p, () => this.clock.now(), { state: 'stopped', opts: null })
    return buildComfyGuard(
      {
        store: this.settings.store,
        manager: stopped.manager,
        http: this.http.fetch,
        clock: this.clock,
        stopPoolSlots: async () => {},
        autoTune: { isRunning: () => false, cancel: () => {} },
        swapLock: (fn) => fn(),
        engineLookup: this.registry.lookup,
        onReloaded: () => {},
        leaseMinutes: this.leaseMinutes,
      },
      this.source,
    )
  }

  private noticeNow(): ChangeNotice {
    return { holders: this.guard.holderList(), held: this.guard.isBlocked(), reloadKey: this.guard.modelKeyReloading() }
  }

  /** Counts subscriptions through every `onChange` the guard offers: its own, and each unit's it holds. */
  private watchChangeListeners(guard: ComfyGuard): void {
    const owners = [guard, ...Object.values(guard as unknown as Record<string, unknown>)]
    for (const owner of owners) {
      if (!owner || typeof owner !== 'object' || typeof (owner as { onChange?: unknown }).onChange !== 'function') continue
      const subscribable = owner as { onChange(listener: () => void): () => void }
      const subscribe = subscribable.onChange.bind(subscribable)
      subscribable.onChange = (listener) => {
        const off = subscribe(listener)
        this.activeChangeListeners++
        let isOff = false
        return () => {
          if (!isOff) this.activeChangeListeners--
          isOff = true
          return off()
        }
      }
    }
  }

  private installCaptures(t: TestContext): void {
    const original = { log: console.log, warn: console.warn, error: console.error, emit: eventBus.emit, timeout: AbortSignal.timeout }
    console.log = (...args: unknown[]) => this.noteLog('log', args)
    console.warn = (...args: unknown[]) => this.noteLog('warn', args)
    console.error = (...args: unknown[]) => this.noteLog('error', args)
    eventBus.emit = (key: string) => {
      if (key === 'status' && this.isRecording) this.noteStatusInvalidation()
    }
    if (!this.usesPlatformClient) AbortSignal.timeout = (ms: number) => {
      const controller = new AbortController()
      const expire = () => controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
      this.http.deadlines.set(controller.signal, { ms, expire })
      return controller.signal
    }
    const restores: Array<() => void> = []
    routeProcessClockTo(this.clock, (restore) => restores.push(restore), this.source)
    t.after(() => {
      this.guard.stop()
      for (const restore of restores) restore()
      console.log = original.log
      console.warn = original.warn
      console.error = original.error
      eventBus.emit = original.emit
      AbortSignal.timeout = original.timeout
    })
  }

  private noteReloadFailure(failure: ReloadFailureRecord): void {
    this.reloadFailures.push(failure)
    this.attempts.push({ kind: 'outcome', outcome: 'reported failure', model: failure.modelName })
    if (!this.isRecording) return
    this.unresolvedReports.push({ failure, effectIndex: this.effects.length })
    this.effects.push(`reload failed ${failure.modelName} (${optionsInVectorWords(failure.options)}): ${failure.reason}`)
  }

  /** The vectors' "reload failed <model> (<options>): <reason>" stands for one reported failed reload: the reload
   *  failure, exactly one log line naming the model and the reason, and the engine's failed-load state with the
   *  reason. The log line is part of it, so it is not an effect of its own; a part missing is written into the effect,
   *  so the case fails naming it. */
  private writeReportedFailures(marks: { logs: number; failedLoads: number }): void {
    const claimedLines = new Set<number>()
    const claimedStates = new Set<number>()
    const absorbed: number[] = []
    for (const { failure, effectIndex } of this.unresolvedReports) {
      const lines = unclaimedIndices(this.logs, marks.logs, claimedLines, (line) => line.text.includes(failure.modelName) && line.text.includes(failure.reason))
      const state = unclaimedIndices(this.engine.failedLoads, marks.failedLoads, claimedStates, (text) => text === failure.reason)[0]
      const missing: string[] = []
      if (lines.length !== 1) missing.push(`log lines naming the model and the reason: ${lines.length}`)
      if (state === undefined) missing.push('engine not put in the failed-load state with the reason')
      else claimedStates.add(state)
      for (const index of lines) {
        claimedLines.add(index)
        const effect = this.logs[index].effectIndex
        if (effect !== undefined) absorbed.push(effect)
      }
      if (missing.length > 0) this.effects[effectIndex] += ` [${missing.join('; ')}]`
    }
    for (const index of absorbed.sort((a, b) => b - a)) this.effects.splice(index, 1)
    this.unresolvedReports = []
  }

  private noteStatusInvalidation(): void {
    this.statusInvalidations++
    this.effects.push(this.guard.isBlocked() ? 'held' : 'not held')
  }

  private noteLog(level: 'log' | 'warn' | 'error', args: unknown[]): void {
    const text = args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(' ')
    const line: { level: 'log' | 'warn' | 'error'; text: string; effectIndex?: number } = { level, text }
    this.logs.push(line)
    if (ANNOUNCE.test(text)) this.attempts.push({ kind: 'announce', text })
    if (!this.isRecording) return
    const skip = RESTORE_SKIP.exec(text)
    if (skip) {
      this.restoreSkips.push(skip[1])
      return
    }
    const effect = guardLogEffect(level, text)
    if (!effect) return
    line.effectIndex = this.effects.length
    this.effects.push(effect)
  }
}

const RESTORE_SKIP = /^\[comfy-guard\] prompt-cache restore skipped: (.+)$/

/** A guard line saying a model is being loaded again (today's: "reloading the previous model", "loading the model
 *  whose load it paused"); "not reloading" is not one. */
const ANNOUNCE = /^\[comfy-guard\].*released the GPU\W+(?:reloading|loading)\b/

/** The indices of `entries` from `from` on that match and are not claimed yet. */
function unclaimedIndices<T>(entries: readonly T[], from: number, claimed: ReadonlySet<number>, matches: (entry: T) => boolean): number[] {
  const found: number[] = []
  for (let index = from; index < entries.length; index++) if (!claimed.has(index) && matches(entries[index])) found.push(index)
  return found
}

/** A guard log line in the words of the vectors; a guard warning the vectors do not name stays visible as an extra
 *  effect, so a case with an unexpected warning fails. */
function guardLogEffect(level: 'log' | 'warn' | 'error', text: string): string | null {
  if (!text.startsWith('[comfy-guard')) return null
  const lease = /no (\w+) signal before lease expiry/.exec(text)
  if (lease) return `warn lease expired ${lease[1]}`
  const failed = /reload after ComfyUI failed: (.*)$/.exec(text)
  if (failed) return `warn reload failed: ${failed[1]}`
  const notSelected = /not reloading (.+?): (.+) is no longer the selected engine/.exec(text)
  if (notSelected) return `log not reloading ${notSelected[1]}: ${notSelected[2]} not selected`
  return level === 'log' ? null : `warn ${text}`
}

function engineNames(input: RigInput & { ops?: GuardOp[] }): Map<string, string> {
  const names = new Map<string, string>()
  const note = (opts: unknown) => {
    const o = opts as VectorOpts | undefined
    if (o?.engine && o.engine_name) names.set(o.engine, o.engine_name)
  }
  note(input.engine.opts)
  for (const op of input.ops ?? []) {
    note(op.opts)
    note(op.user_load_before_spawn)
  }
  if (!names.has('e1')) names.set('e1', MODEL_M.engine_name)
  return names
}

function setLeaseEnv(value: string | undefined): void {
  if (value === undefined) delete process.env[LEASE_ENV]
  else process.env[LEASE_ENV] = value
}

/** A copy of the guard's module loaded now, so a guard that reads the environment when its module loads reads it
 *  as it is set at this moment. */
async function freshGuardSource(tag: string): Promise<GuardSource> {
  const specifier = new URL(`../../comfy-guard.ts?lease-env=${encodeURIComponent(tag)}`, import.meta.url).href
  return (await import(specifier)) as GuardSource
}

/** Runs one case of `gpgs_guard.json` on a fresh rig and returns its effects and reads. */
export async function replayGuardCase(t: TestContext, guardCase: GuardCase, source?: GuardSource): Promise<GuardRig> {
  const probesLease = guardCase.input.ops.some((op) => op.op === 'read_lease')
  const rig = await GuardRig.build(t, guardCase.input, { source, probesLease })
  for (const op of guardCase.input.ops) await rig.apply(op)
  return rig
}
