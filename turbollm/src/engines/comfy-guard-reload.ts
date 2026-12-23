// The reload unit of the ComfyUI GPU guard (gpu-guard-split GPGS-D-002): the first holder's unload, the model it
// suspends, a load deferred or paused meanwhile, and the reload when the last holder releases. The guard owns no
// engine state: it reads the Manager and drives Manager.stopAndWait/start/load/restart, the load route's primitives.
import type { ConfigStore, Engine } from '../config/config'
import type { PromptCacheKeeper } from './comfy-guard-prompt-cache'
import type { AutoTune, SwapLock } from './comfy-guard-ports'
import { LOAD_PAUSED } from './comfy-guard-reverse-gate'
import type { LoadHooks, Manager, StartOpts, State } from './manager'

export interface ModelReloadCollaborators {
  store: ConfigStore
  manager: Manager
  autoTune: AutoTune
  stopPoolSlots: () => Promise<void>
  swapLock: SwapLock
  engineLookup: (id: string) => Engine | undefined
  onReloaded: (modelKey: string, engineId: string) => void
  fileExists: (path: string) => boolean
  promptCache: PromptCacheKeeper
  isClaimed(): boolean
  isHeld(): boolean
  acquireCount(): number
  refuseLoadWhileHeld(): void
  /** Tells the hold's followers that the reload or the deferred load changed. */
  announceChange(): void
}

/** One reload: the render it began under, whether a new render refused it, and the engine it starts on. */
interface ReloadRun {
  render: number
  isRefused: boolean
  engine?: Engine
}

/** The refusal of a reload whose engine was unregistered, or moved to a binary that is missing, during the render. */
const engineGone = (name: string): string =>
  `${name} was updated or removed while ComfyUI was rendering, so the model was not loaded again. Load it from Models.`

const isActive = (state: State): boolean => state === 'running' || state === 'starting' || state === 'stopping'

export class ModelReload {
  // The model unloaded for the render: the release reloads it unless a deferred or paused load takes its place.
  private suspended: StartOpts | null = null
  // `suspended` is a load the render stopped while it started, which reported nothing: its reload reports.
  private isSuspendedLoad = false
  // A load asked for while the GPU is held: it takes the place of the reload (MGEN-C-031.3, MGEN-C-035).
  private deferred: StartOpts | null = null
  // The model the reload is loading, until its start or restart settles.
  private reloading: { modelKey: string } | null = null
  // The daemon is closing: a reload still waiting to spawn spawns nothing.
  private isStopped = false

  constructor(private readonly collaborators: ModelReloadCollaborators) {}

  /** The first holder's unload: cancels auto-tune (its probes skip the pre-start check), suspends and force-stops the
   *  primary (saving its prompt cache first), then force-stops the pool slots, whose models are not reloaded. */
  async unload(): Promise<void> {
    const isTuning = this.collaborators.autoTune.isRunning()
    if (isTuning) this.collaborators.autoTune.cancel()
    const state = this.collaborators.manager.status().state
    this.collaborators.promptCache.beginUnload()
    // 'stopping' too: a swap stopping the previous model is killed now, and the incoming load is refused.
    if (isActive(state)) await this.stopPrimary(state, isTuning)
    else this.collaborators.promptCache.keepCarriedFile()
    await this.collaborators.stopPoolSlots()
  }

  /** The last release's load: the deferred load, else the paused one or the model unloaded (reload()). */
  reloadForRelease(): Promise<void> {
    const deferred = this.deferred
    this.deferred = null
    if (deferred) {
      if (this.hasPausedLoad()) this.collaborators.manager.clearError()
      this.forgetSuspended()
      this.collaborators.promptCache.dropSavedFile()
      return this.reload(deferred, null, true)
    }
    const opts = this.suspended
    const report = this.isSuspendedLoad
    this.forgetSuspended()
    // Taken now: an acquire landing during the reload saves the cache of the engine it stops for its own release.
    return this.reload(opts, this.collaborators.promptCache.takeSavedFile(), report)
  }

  hasSomethingToLoad(): boolean {
    return this.suspended !== null || this.deferred !== null || this.hasPausedLoad()
  }

  /** Records a load asked for while the GPU is claimed, to run in place of the reload; false when nothing claims it. */
  deferLoad(opts: StartOpts): boolean {
    if (!this.collaborators.isClaimed()) return false
    this.deferred = opts
    this.collaborators.announceChange()
    return true
  }

  deferredLoad(): StartOpts | null {
    return this.deferred
  }

  suspendedModel(): StartOpts | null {
    return this.suspended
  }

  /** A routine's restore of the model its swap displaced, refused because a render holds the GPU: the release reloads
   *  `opts` instead, unless it has the user's own choice to load (another paused load or another unloaded model). A
   *  paused load naming the routine's model is the routine's own swap, which never ran: it is dropped. */
  reloadOnReleaseInstead(routineModelKey: string, opts: StartOpts): boolean {
    // Held, not just claimed: an acquire still running may yet suspend a model and save a cache.
    if (!this.collaborators.isHeld()) return false
    if (this.hasPausedLoad()) {
      if (this.collaborators.manager.restartOpts()?.model.key !== routineModelKey) return false
      this.collaborators.manager.clearError()
    }
    if (this.suspended && this.suspended.model.key !== routineModelKey) return false
    this.suspended = opts
    this.isSuspendedLoad = false // the displaced model ran before the routine: its load reported
    this.collaborators.promptCache.dropSavedFile() // a cache saved on the way in is the routine model's
    return true
  }

  /** Key of the model the release loads, as reloadForRelease decides it (the paused load, else the suspended model),
   *  only on the selected engine and while a render claims the GPU; else null. */
  modelKeyLoadedOnRelease(): string | null {
    if (!this.collaborators.isClaimed()) return null
    const loads = this.hasPausedLoad() ? this.collaborators.manager.restartOpts() : this.suspended
    return loads && this.isOnSelectedEngine(loads) ? loads.model.key : null
  }

  /** Key of the model the reload is loading, from the release until its start or restart settles; else null. */
  modelKeyReloading(): string | null {
    return this.reloading?.modelKey ?? null
  }

  stop(): void {
    this.isStopped = true
  }

  private async stopPrimary(state: State, isTuning: boolean): Promise<void> {
    // Auto-tune's probe is never the model to reload: a run starts with nothing loaded and ends with it stopped.
    const opts = isTuning ? null : this.collaborators.manager.currentOpts()
    const isSuspending = !!opts && !this.suspended
    if (isSuspending) {
      this.suspended = opts
      this.isSuspendedLoad = false
    }
    // Only a running engine has a cache and a reachable port to save it from.
    if (state === 'running' && opts) await this.collaborators.promptCache.saveBeforeStop(opts)
    this.collaborators.promptCache.keepCarriedFile()
    console.log('[comfy-guard] ComfyUI acquired the GPU — force-unloading the model.')
    // A load still starting is paused, not failed: marked when stopAndWait reports it, before its first await, so a
    // release landing during the kill takes `suspended` with the mark and its reload still reports.
    await this.collaborators.manager.stopAndWait({
      force: true,
      onPausedLoad: () => {
        if (isSuspending && this.suspended === opts) this.isSuspendedLoad = true
      },
    })
  }

  /** A new render's acquire stops the reload as it stops any load: one spawned is suspended and killed; one not
   *  spawned yet is refused by the checks and stays the model to reload when that render ends. */
  private async reload(opts: StartOpts | null, savedFile: string | null, report: boolean): Promise<void> {
    const run: ReloadRun = { render: this.collaborators.acquireCount(), isRefused: false }
    // A load the render paused (its engine is in 'error' with the paused text) is the user's latest choice: it wins
    // over the model the render displaced, whose saved cache is then not restored.
    const isPaused = this.hasPausedLoad()
    try {
      if (isPaused) await this.resumePausedLoad(run)
      else if (opts) await this.reloadModel(run, opts, savedFile, report)
    } catch (e) {
      this.settleFailure(run, e, isPaused ? null : opts, savedFile, report)
    }
  }

  private async resumePausedLoad(run: ReloadRun): Promise<void> {
    const recorded = this.collaborators.manager.restartOpts()
    if (recorded && !this.isReloadable(recorded)) {
      this.collaborators.manager.clearError()
      return
    }
    const resume = recorded && this.onEngineNow(recorded)
    run.engine = resume?.engine
    console.log('[comfy-guard] ComfyUI released the GPU — loading the model whose load it paused.')
    const checks = this.checksFor(run)
    await this.underSwapLock(resume?.model.key, async () => {
      const manager = this.collaborators.manager
      await (resume && resume !== recorded ? manager.load(resume, checks) : manager.restart(checks))
      this.noteReloaded(run, resume)
    })
  }

  private async reloadModel(run: ReloadRun, opts: StartOpts, savedFile: string | null, report: boolean): Promise<void> {
    if (!this.isReloadable(opts)) return
    const start = this.onEngineNow(opts)
    run.engine = start.engine
    console.log('[comfy-guard] ComfyUI released the GPU — reloading the previous model.')
    const checks = this.checksFor(run)
    await this.underSwapLock(start.model.key, async () => {
      await this.collaborators.manager.start(start, checks, report)
      this.noteReloaded(run, start)
    })
    // After the swap lock: a cache saved from the old build of a moved engine names its version, so is not restored.
    if (savedFile) await this.collaborators.promptCache.restoreWhenRunning(start, savedFile, run.render)
  }

  /** A failure is logged; a refusal by a new render keeps the model (and its cache) for that render's release, unless
   *  that render's acquire suspended a model loaded since (the user's newer choice). */
  private settleFailure(run: ReloadRun, e: unknown, opts: StartOpts | null, savedFile: string | null, report: boolean): void {
    if (!run.isRefused) {
      console.warn(`[comfy-guard] reload after ComfyUI failed: ${e instanceof Error ? e.message : e}`)
      return
    }
    if (!opts || this.suspended) return
    this.suspended = opts
    this.isSuspendedLoad = report
    this.collaborators.promptCache.keepSavedFile(savedFile)
  }

  /** Checked inside the load gate and again right before the spawn: between the two the start awaits its preflight
   *  and a port, where an acquire found the engine stopped. An engine unregistered or moved during the render is
   *  refused too: starting the old options ran a binary that no longer exists. */
  private checksFor(run: ReloadRun): LoadHooks {
    const refuse = () => {
      if (this.isStopped) throw new Error('the daemon is stopping')
      run.isRefused = this.collaborators.isClaimed()
      this.collaborators.refuseLoadWhileHeld()
      if (run.engine && this.collaborators.engineLookup(run.engine.id)?.binPath !== run.engine.binPath) {
        throw new Error(engineGone(run.engine.name))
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

  /** A model loads only on the engine the user selected: one switched, disabled or deleted during the render leaves
   *  the model unloaded (a paused load's refusal is cleared with it). */
  private isReloadable(o: StartOpts): boolean {
    if (this.isOnSelectedEngine(o)) return true
    console.log(`[comfy-guard] ComfyUI released the GPU — not reloading ${o.model.name}: ${o.engine.name} is no longer the selected engine.`)
    return false
  }

  private isOnSelectedEngine(o: StartOpts): boolean {
    return this.collaborators.store.snapshot().activeEngineId === o.engine.id
  }

  private hasPausedLoad(): boolean {
    const status = this.collaborators.manager.status()
    return status.state === 'error' && status.err?.message === LOAD_PAUSED
  }

  private forgetSuspended(): void {
    this.suspended = null
    this.isSuspendedLoad = false
  }
}
