// One reload attempt of the ComfyUI GPU guard's reload unit, as the pending reload (MGEN-C-116) reads it: how the
// attempt ended, why a model cannot run on its engine, and the log lines and reports of the pending reload's effects.
import type { Engine } from '../config/config'
import type { PromptCacheKeeper } from './comfy-guard-prompt-cache'
import type { ReloadFailureRecord, ReloadLog, SwapLock } from './comfy-guard-ports'
import { BusyError, type LoadHooks, type Manager, type StartOpts, type State, type Status } from './manager'
import type { PendingReloadEffect, ReloadTarget } from './pending-reload'

/** One reload attempt: the render it began under, whether a new render refused it, and the engine it starts on. `choice`
 *  is what it loads: the deferred load, the paused one (its engine's recorded load), or the model unloaded. */
export interface ReloadRun {
  render: number
  isRefused: boolean
  engine?: Engine
}

export interface ReloadChoice {
  kind: 'deferred' | 'paused' | 'suspended'
  opts: StartOpts | null
  report: boolean
  savedFile: string | null
}

/** How an attempt ended. `replaced`: another load took its place; `stopped`: the daemon is closing, nothing is
 *  reported; `unreported`: a failure only logged (GPGS-C-005.10). `isRecorded`: the engine already shows the failure. */
export type AttemptEnd =
  | { result: 'loaded' | 'refused' | 'replaced' | 'stopped' }
  | { result: 'failed' | 'unreported'; error: Error; isRecorded: boolean }

/** The refusal of a reload whose engine was unregistered, or moved to a binary that is missing, during the render. */
export const isActive = (state: State): boolean => state === 'running' || state === 'starting' || state === 'stopping'

export const targetOf = (opts: StartOpts): ReloadTarget<StartOpts> => ({ model: opts.model.name, options: opts })

/** Why a reload the daemon's stop cut short did not start. */
export const STOPPING = 'the daemon is stopping'

/** The warning a reload cut short by the daemon's stop writes, naming no model (GPGS-C-005.9, GPGS-C-010.9). */
export const STOPPING_WARNING = `[comfy-guard] reload after ComfyUI failed: ${STOPPING}`

export class EngineGoneError extends Error {
  constructor(engineName: string) {
    super(engineGone(engineName))
    this.name = 'EngineGoneError'
  }
}

export const engineGone = (name: string): string =>
  `${name} was updated or removed while ComfyUI was rendering, so the model was not loaded again. Load it from Models.`

export const notSelected = (name: string): string => `${name} is no longer the selected engine`

/** The end of an attempt whose start settled, read from the engine. `isBusy`: the start met another start (owner
 *  decision MGEN-R48-SF-6: refused, and started again when the GPU is free, unless another model now runs). */
export function attemptEndOf(status: Status, opts: StartOpts | null, isBusy = false): AttemptEnd {
  const isRunning = status.state === 'running'
  // Its model still starting once the start settled is this attempt's load: what follows is the engine's own. A start
  // that names no model yet is the attempt's own too: the swap lock let no other load in.
  const isUp = isRunning || status.state === 'starting'
  if (isUp && (!opts || !status.model || status.model.key === opts.model.key)) return { result: 'loaded' }
  if (status.state === 'error' && !isBusy) return { result: 'failed', error: new Error(status.err?.message ?? 'the engine failed'), isRecorded: true }
  if (isBusy && !isRunning && status.state !== 'starting') return { result: 'refused' }
  return { result: 'replaced' }
}

/** The end of an attempt whose start threw, the daemon's stop aside (which reports nothing, MGEN-C-036.5, SF-6). */
export function thrownEndOf(e: unknown, run: ReloadRun, status: Status, opts: StartOpts | null): AttemptEnd {
  const error = e instanceof Error ? e : new Error(String(e))
  if (run.isRefused) return { result: 'refused' }
  if (error instanceof BusyError) return attemptEndOf(status, opts, true)
  const isRecorded = status.state === 'error' && status.err?.message === error.message
  return { result: error instanceof EngineGoneError ? 'failed' : 'unreported', error, isRecorded }
}

/** Where a model's engine stands now: gone (removed, or moved to a binary that is missing), not the selected one, or
 *  fit to run (null). */
export function notRunnableReason(o: StartOpts, now: Engine | undefined, fileExists: (path: string) => boolean, selectedId: string): Error | null {
  if (!now || (now.binPath !== o.engine.binPath && !fileExists(now.binPath))) return new EngineGoneError(o.engine.name)
  return selectedId === o.engine.id ? null : new Error(notSelected(o.engine.name))
}

/** Resolves when the engine leaves 'stopping'. A start during the stop is refused as busy, and a refused attempt
 *  starts again at once: a loop of microtasks in which the engine's exit would never be delivered. */
export function stopEnded(manager: Pick<Manager, 'onStateChange' | 'status'>): Promise<void> {
  if (manager.status().state !== 'stopping') return Promise.resolve()
  return new Promise((resolve) => {
    const off = manager.onStateChange((state) => {
      if (state === 'stopping') return
      off()
      resolve()
    })
  })
}

/** The ports the pending reload's effects reach: the guard's log and its reload failure listeners. */
export interface EffectPorts {
  log: ReloadLog
  reportFailure(failure: ReloadFailureRecord): void
  reportFailureCleared(): void
}

/** Writes each log line and report of `effects` (the announce and outcome lines of MGEN-C-036.5); a start is the
 *  caller's. */
export function tellEffects(effects: readonly PendingReloadEffect<StartOpts>[], ports: EffectPorts): void {
  for (const effect of effects) {
    if (effect.kind === 'log') writeLine(effect, ports.log)
    else if (effect.kind === 'report_failure') ports.reportFailure(failureRecord(effect.options, effect.reason))
    else if (effect.kind === 'clear_notice') ports.reportFailureCleared()
  }
}

function writeLine(effect: Extract<PendingReloadEffect<StartOpts>, { kind: 'log' }>, log: ReloadLog): void {
  if (effect.line === 'announce') log.info(`[comfy-guard] ComfyUI released the GPU — reloading ${effect.model}.`)
  else if (effect.line === 'loaded') log.info(`[comfy-guard] reloaded ${effect.model}.`)
  else if (effect.line === 'refused') log.info(`[comfy-guard] reload of ${effect.model} refused: ${effect.reason}.`)
  // Not a warning: the failure is reported (the failed-load state and the notice), and the line only records it.
  else log.info(`[comfy-guard] ${effect.model}: reload after ComfyUI failed: ${effect.reason}`)
}

function failureRecord(options: StartOpts, reason: string): ReloadFailureRecord {
  return { modelKey: options.model.key, modelName: options.model.name, options, reason }
}

export interface ReloadStarterCollaborators {
  manager: Manager
  swapLock: SwapLock
  engineLookup: (id: string) => Engine | undefined
  onReloaded: (modelKey: string, engineId: string) => void
  fileExists: (path: string) => boolean
  promptCache: PromptCacheKeeper
  isClaimed(): boolean
  acquireCount(): number
  refuseLoadWhileHeld(): void
  /** Tells the hold's followers that the reload changed. */
  announceChange(): void
}

/** Starts one attempt on the engine, under the gateway's swap lock and the guard's checks, and names the model it is
 *  loading until its start settles. */
export class ReloadStarter {
  // The model the reload is loading, until its start or restart settles.
  private reloading: { modelKey: string } | null = null
  // The daemon is closing: a reload still waiting to spawn spawns nothing.
  private isStopped = false

  constructor(private readonly collaborators: ReloadStarterCollaborators) {}

  /** Resolves to the options a model was started with, whose saved prompt cache the caller restores; null for a
   *  resumed paused load, which has none. */
  start(run: ReloadRun, choice: ReloadChoice): Promise<StartOpts | null> {
    return choice.kind === 'paused' ? this.resumePausedLoad(run) : this.reloadModel(run, choice)
  }

  /** Key of the model the reload is loading, from the release until its start or restart settles; else null. */
  modelKeyReloading(): string | null {
    return this.reloading?.modelKey ?? null
  }

  stop(): void {
    this.isStopped = true
  }

  private async resumePausedLoad(run: ReloadRun): Promise<null> {
    const recorded = this.collaborators.manager.restartOpts()
    const resume = recorded && this.onEngineNow(recorded)
    run.engine = resume?.engine
    const checks = this.checksFor(run)
    await this.underSwapLock(resume?.model.key, async () => {
      const manager = this.collaborators.manager
      await (resume && resume !== recorded ? manager.load(resume, checks) : manager.restart(checks))
      this.noteReloaded(run, resume)
    })
    return null
  }

  private async reloadModel(run: ReloadRun, choice: ReloadChoice): Promise<StartOpts | null> {
    if (!choice.opts) return null
    const start = this.onEngineNow(choice.opts)
    run.engine = start.engine
    const checks = this.checksFor(run)
    await this.underSwapLock(start.model.key, async () => {
      await this.collaborators.manager.start(start, checks, choice.report)
      this.noteReloaded(run, start)
    })
    return start
  }

  /** Checked inside the load gate and again right before the spawn: between the two the start awaits its preflight
   *  and a port, where an acquire found the engine stopped. An engine unregistered or moved during the render is
   *  refused too: starting the old options ran a binary that no longer exists. */
  private checksFor(run: ReloadRun): LoadHooks {
    const refuse = () => {
      if (this.isStopped) throw new Error(STOPPING)
      run.isRefused = this.collaborators.isClaimed()
      this.collaborators.refuseLoadWhileHeld()
      if (run.engine && this.collaborators.engineLookup(run.engine.id)?.binPath !== run.engine.binPath) {
        throw new EngineGoneError(run.engine.name)
      }
    }
    return { beforeStart: async () => refuse(), beforeSpawn: refuse }
  }

  /** Under the gateway's swap lock, taken before the first await: a gateway request for this model waits for the
   *  reload instead of evicting it or loading a second copy. `modelKey` is named as reloading until `fn` settles. */
  private underSwapLock(modelKey: string | undefined, fn: () => Promise<void>): Promise<void> {
    const mine = modelKey ? { modelKey } : null
    if (mine) {
      this.reloading = mine
      this.collaborators.announceChange()
    }
    return this.collaborators.swapLock(fn).finally(() => {
      if (!mine || this.reloading !== mine) return
      this.reloading = null
      this.collaborators.announceChange()
    })
  }

  /** The router records the model the reload brought up as the model last loaded (the Manager records nothing), once
   *  it runs and no new render has begun. Called under the swap lock, so no gateway load queued behind records first. */
  private noteReloaded(run: ReloadRun, opts: StartOpts | null | undefined): void {
    const status = this.collaborators.manager.status()
    if (!opts || this.collaborators.acquireCount() !== run.render || status.state !== 'running') return
    if (status.model?.key === opts.model.key) this.collaborators.onReloaded(opts.model.key, opts.engine.id)
  }

  /** `o` on its engine as the registry has it now, when an update kept the engine's id but moved its binary to another
   *  path that exists; else `o` itself, which the checks refuse when its engine is gone or its binary missing. */
  private onEngineNow(o: StartOpts): StartOpts {
    const now = this.collaborators.engineLookup(o.engine.id)
    if (!now || now.binPath === o.engine.binPath || !this.collaborators.fileExists(now.binPath)) return o
    return { ...o, engine: now }
  }

}
