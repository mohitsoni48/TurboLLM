// The reload unit of the ComfyUI GPU guard (gpu-guard-split GPGS-D-002): the first holder's unload, the model it
// suspends, a load deferred or paused meanwhile, and the reload when the last holder releases. When to start an attempt
// and what each outcome means is the pending reload's (pending-reload.ts, MGEN-C-116); this unit decides what an
// attempt loads and runs it. The guard owns no engine state: it reads the Manager and drives
// Manager.stopAndWait/start/load/restart, the load route's primitives.
import type { ConfigStore, Engine } from '../config/config'
import type { PromptCacheKeeper } from './comfy-guard-prompt-cache'
import type { AutoTune, ReloadFailureRecord, ReloadLog, SwapLock } from './comfy-guard-ports'
import { LOAD_PAUSED } from './comfy-guard-reverse-gate'
import { type AttemptEnd, attemptEndOf, EngineGoneError, notRunnableReason, type ReloadChoice, type ReloadRun, isActive, ReloadStarter, stopEnded, STOPPING_WARNING, targetOf, tellEffects, thrownEndOf } from './comfy-guard-reload-attempt'
import type { Manager, StartOpts, State } from './manager'
import { PendingReload, type PendingReloadEffect, type ReloadTarget } from './pending-reload'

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
  log: ReloadLog
  isClaimed(): boolean
  isHeld(): boolean
  holderCount(): number
  acquireCount(): number
  refuseLoadWhileHeld(): void
  recordLoadFailure(opts: StartOpts, err: Error): void // the failed-load state of a reload that never reached the engine
  reportFailure(failure: ReloadFailureRecord): void
  reportFailureCleared(): void
  /** Tells the hold's followers that the reload or the deferred load changed. */
  announceChange(): void
}

export class ModelReload {
  // The model unloaded for the render: the release reloads it unless a deferred or paused load takes its place.
  private suspended: StartOpts | null = null
  // `suspended` is a load the render stopped while it started, which reported nothing: its reload reports.
  private isSuspendedLoad = false
  // A load asked for while the GPU is held: it takes the place of the reload (MGEN-C-031.3, MGEN-C-035).
  private deferred: StartOpts | null = null
  // The daemon is closing: a reload still waiting to spawn spawns nothing, and nothing is reported for it.
  private isStopped = false
  private readonly starter: ReloadStarter
  private readonly pending = new PendingReload<StartOpts>()
  // The attempt whose outcome the pending reload waits for; an attempt a new render stopped is no longer it.
  private current: ReloadRun | null = null
  private offEngineState: (() => void) | null = null

  constructor(private readonly collaborators: ModelReloadCollaborators) {
    this.starter = new ReloadStarter(collaborators)
  }

  /** The attempt the pending reload waits for, followed by the engine's state while it is the one. */
  private follow(run: ReloadRun | null): void {
    this.current = run
    this.offEngineState?.()
    this.offEngineState = run ? this.collaborators.manager.onStateChange((state) => this.onEngineState(state)) : null
  }

  /** The attempt's model running is its loaded outcome, at once: the start itself settles later (MGEN-C-036.1, .5). */
  private onEngineState(state: State): void {
    const loading = this.pending.pending()
    const status = this.collaborators.manager.status()
    if (state !== 'running' || !this.current || loading?.phase !== 'loading') return
    if (status.model?.key !== loading.options.model.key) return
    this.follow(null)
    this.tell(this.pending.apply({ op: 'outcome', result: 'loaded' }))
  }

  /** The first holder's unload: cancels auto-tune (its probes skip the pre-start check), suspends and force-stops the
   *  primary (saving its prompt cache first), then force-stops the pool slots, whose models are not reloaded. */
  async unload(): Promise<void> {
    const isTuning = this.collaborators.autoTune.isRunning()
    if (isTuning) this.collaborators.autoTune.cancel()
    const state = this.collaborators.manager.status().state
    this.collaborators.promptCache.beginUnload()
    const unloaded = isActive(state) && !isTuning ? this.collaborators.manager.currentOpts() : null
    this.noteAcquire(unloaded)
    // 'stopping' too: a swap stopping the previous model is killed now, and the incoming load is refused.
    if (isActive(state)) await this.stopPrimary(state, isTuning)
    else this.collaborators.promptCache.keepCarriedFile()
    await this.collaborators.stopPoolSlots()
  }

  /** The last release's load: the deferred load, else the paused one or the model unloaded. While an attempt is still
   *  settling it starts nothing: that attempt's outcome starts it again if it was refused (MGEN-C-036.4). */
  reloadForRelease(): Promise<void> {
    if (this.pending.pending()?.phase === 'loading') {
      this.pending.apply({ op: 'release', holders: this.collaborators.holderCount() })
      return Promise.resolve()
    }
    if (this.isStopped) {
      this.collaborators.log.warn(STOPPING_WARNING)
      return Promise.resolve()
    }
    const choice = this.takeChoice()
    if (choice?.opts) this.pending.apply({ op: 'user_load', ...targetOf(choice.opts) })
    return this.carryOut(this.pending.apply({ op: 'release', holders: this.collaborators.holderCount() }), choice)
  }

  /** The notice's load again: the failed model with its options, now or, while a holder remains, at its release. */
  loadAgain(): boolean {
    const failure = this.pending.failure()
    if (!failure) return false
    this.pending.apply({ op: 'acquire', holders: this.collaborators.holderCount(), unloaded: null })
    if (this.collaborators.isClaimed()) {
      this.suspended = failure.options
      this.isSuspendedLoad = false
    }
    const choice: ReloadChoice = { kind: 'suspended', opts: failure.options, report: false, savedFile: null }
    void this.carryOut(this.pending.apply({ op: 'load_again' }), choice)
    return true
  }

  pendingReload(): (ReloadTarget<StartOpts> & { phase: 'waiting' | 'loading' }) | null {
    return this.pending.pending()
  }

  reloadFailure(): (ReloadTarget<StartOpts> & { reason: string }) | null {
    return this.pending.failure()
  }

  shownEngineState(managerState: string): string {
    return this.pending.shownEngineState(managerState)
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
    return this.starter.modelKeyReloading()
  }

  stop(): void {
    this.isStopped = true
    this.starter.stop()
  }

  /** The acquire told to the pending reload; one stopping the attempt still starting ends that attempt. */
  private noteAcquire(unloaded: StartOpts | null): void {
    const wasLoading = this.pending.pending()?.phase === 'loading'
    const effects = this.pending.apply({ op: 'acquire', holders: this.collaborators.holderCount(), unloaded: unloaded && targetOf(unloaded) })
    if (wasLoading && this.pending.pending()?.phase === 'waiting') this.follow(null)
    this.tell(effects)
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
    this.collaborators.log.info('[comfy-guard] ComfyUI acquired the GPU — force-unloading the model.')
    // A load still starting is paused, not failed: marked when stopAndWait reports it, before its first await, so a
    // release landing during the kill takes `suspended` with the mark and its reload still reports.
    await this.collaborators.manager.stopAndWait({
      force: true,
      onPausedLoad: () => {
        if (isSuspending && this.suspended === opts) this.isSuspendedLoad = true
      },
    })
  }

  /** The deferred load, else the paused one (whose engine's error holds the paused text: the user's latest choice, over
   *  the model the render displaced, whose saved cache is then not restored), else the model unloaded. */
  private takeChoice(): ReloadChoice | null {
    const deferred = this.deferred
    this.deferred = null
    const isPaused = this.hasPausedLoad()
    if (deferred) {
      if (isPaused) this.collaborators.manager.clearError()
      this.forgetSuspended()
      this.collaborators.promptCache.dropSavedFile()
      return { kind: 'deferred', opts: deferred, report: true, savedFile: null }
    }
    const opts = this.suspended
    const report = this.isSuspendedLoad
    this.forgetSuspended()
    // Taken now: an acquire landing during the reload saves the cache of the engine it stops for its own release.
    const savedFile = this.collaborators.promptCache.takeSavedFile()
    if (isPaused) return { kind: 'paused', opts: this.collaborators.manager.restartOpts(), report: false, savedFile: null }
    return opts ? { kind: 'suspended', opts, report, savedFile } : null
  }

  /** Writes the pending reload's log lines and reports, then starts the attempt it asks for, if any. */
  private carryOut(effects: PendingReloadEffect<StartOpts>[], choice: ReloadChoice | null): Promise<void> {
    this.tell(effects)
    const start = effects.find((effect) => effect.kind === 'start')
    if (!start) return Promise.resolve()
    const run: ReloadRun = { render: this.collaborators.acquireCount(), isRefused: false }
    this.follow(run)
    return this.attempt(run, choice ?? { kind: 'suspended', opts: start.options, report: false, savedFile: null })
  }

  private async attempt(run: ReloadRun, choice: ReloadChoice): Promise<void> {
    const opts = choice.opts
    let end: AttemptEnd
    let started: StartOpts | null = null
    try {
      const c = this.collaborators
      if (c.manager.status().state === 'stopping') await stopEnded(c.manager)
      const notRunnable = opts && notRunnableReason(opts, c.engineLookup(opts.engine.id), c.fileExists, c.store.snapshot().activeEngineId)
      if (opts && notRunnable) {
        if (choice.kind === 'paused' && !(notRunnable instanceof EngineGoneError)) this.collaborators.manager.clearError()
        end = { result: 'failed', error: notRunnable, isRecorded: false }
      } else {
        started = await this.starter.start(run, choice)
        end = attemptEndOf(this.collaborators.manager.status(), opts)
      }
    } catch (e) {
      end = this.thrownEnd(e, run, opts)
    }
    if (run === this.current) {
      this.follow(null)
      await this.settle(end, choice)
    }
    // After the outcome, so the restore's wait for readiness is the only listener (GPGS-C-103.1), and after the swap
    // lock: a cache saved from the old build of a moved engine names its version, so is not restored.
    if (started && choice.savedFile) await this.collaborators.promptCache.restoreWhenRunning(started, choice.savedFile, run.render)
  }

  /** A stop reports no outcome (MGEN-R48-SF-6), only the warning naming no model (GPGS-C-005.9), unless refused. */
  private thrownEnd(e: unknown, run: ReloadRun, opts: StartOpts | null): AttemptEnd {
    if (!this.isStopped) return thrownEndOf(e, run, this.collaborators.manager.status(), opts)
    if (!run.isRefused) this.collaborators.log.warn(STOPPING_WARNING)
    return { result: 'stopped' }
  }

  /** The attempt's one outcome (MGEN-C-116). A refused attempt keeps its model (and cache) for the release that next
   *  leaves no holder, unless that render's acquire suspended a model loaded since (the user's newer choice). */
  private async settle(end: AttemptEnd, choice: ReloadChoice): Promise<void> {
    if (end.result === 'failed' || end.result === 'unreported') return this.settleFailed(end, choice.opts)
    if (end.result === 'stopped') return void this.pending.apply({ op: 'replaced' })
    if (end.result === 'replaced') return this.tell(this.pending.apply({ op: 'replaced' }))
    if (end.result === 'loaded') return this.tell(this.pending.apply({ op: 'outcome', result: 'loaded' }))
    return this.settleRefused(choice)
  }

  /** A failure is logged with the model and the reason, put in the engine's failed-load state and reported; a start
   *  that failed for any reason but its engine is logged only (GPGS-C-005.10, SPEC-FEEDBACK MGEN-R48-IMPL-SF-1). */
  private settleFailed(end: Extract<AttemptEnd, { error: Error }>, opts: StartOpts | null): void {
    const reason = end.error.message
    if (end.result === 'unreported') {
      this.pending.apply({ op: 'replaced' })
      this.collaborators.log.warn(`[comfy-guard] ${opts?.model.name ?? 'the model'}: reload after ComfyUI failed: ${reason}`)
      return
    }
    if (opts && !end.isRecorded) this.collaborators.recordLoadFailure(opts, end.error)
    this.tell(this.pending.apply({ op: 'outcome', result: 'failed', reason }))
  }

  private async settleRefused(choice: ReloadChoice): Promise<void> {
    if (choice.kind !== 'paused' && choice.opts && !this.suspended) {
      this.suspended = choice.opts
      this.isSuspendedLoad = choice.report
      this.collaborators.promptCache.keepSavedFile(choice.savedFile)
    }
    const effects = this.pending.apply({ op: 'outcome', result: 'refused' })
    if (!effects.some((effect) => effect.kind === 'start')) return this.tell(effects)
    if (this.isStopped) return void this.pending.apply({ op: 'replaced' })
    await this.carryOut(effects, this.takeChoice())
  }

  private tell(effects: PendingReloadEffect<StartOpts>[]): void {
    tellEffects(effects, this.collaborators)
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
