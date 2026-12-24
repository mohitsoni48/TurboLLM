// ComfyUI GPU coordinator, event-driven (no polling). A one-time-installed ComfyUI custom node (see
// ../comfyui/gate-template.ts) calls TurboLLM the instant a render starts and when its queue drains:
//
//   POST /api/v1/comfyui/acquire → guard.acquire(): force-unload the model (freeing VRAM before ComfyUI executes) and
//     block new loads. Resolves once VRAM is free.
//   POST /api/v1/comfyui/release → guard.release(): unblock loads at once, then reload the model unloaded (or start
//     the load the render paused or deferred).
//
// The generation queue holds the GPU the same way. The guard composes four units, each given its collaborators here:
// the holders (comfy-guard-holders), the reload (comfy-guard-reload), the reverse gate (comfy-guard-reverse-gate) and
// the prompt cache (comfy-guard-prompt-cache). Every collaborator is a port given at construction (gpu-guard-split
// GPGS-C-101); the gateway, built after the guard, is reached through bindableGateway().
import { existsSync } from 'node:fs'
import { emitInvalidation } from '../events/bus'
import { stderrWarn } from '../observability/warn-line'
import { GpuHolders } from './comfy-guard-holders'
import type { ComfyGuardPorts, ComfyStatus, GpuHolder, GuardClock, GuardGateway, ReloadFailureRecord } from './comfy-guard-ports'
import { PromptCacheKeeper } from './comfy-guard-prompt-cache'
import { ModelReload } from './comfy-guard-reload'
import { ReverseGate } from './comfy-guard-reverse-gate'
import type { Manager, StartOpts } from './manager'

export type { ComfyGuardPorts, ComfyStatus, FetchImpl, GpuHolder, GuardClock, GuardGateway, ReloadFailureRecord } from './comfy-guard-ports'

const REQUIRED_PORTS = ['store', 'manager', 'http', 'clock', 'stopPoolSlots', 'autoTune', 'swapLock', 'engineLookup', 'onReloaded'] as const

const DEFAULT_LEASE_MINUTES = 30

/** The process clock the daemon runs the guard on. */
export const systemGuardClock: GuardClock = {
  now: () => Date.now(),
  setTimeout: (fire, ms) => setTimeout(fire, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/** The gateway ports of a guard built before its gateway: each resolves the bound gateway when it is called, and
 *  fails until bind() is (a too early call rejects the acquire or release that made it). */
export function bindableGateway(): { ports: Pick<ComfyGuardPorts, 'stopPoolSlots' | 'swapLock' | 'onReloaded'>; bind(gateway: GuardGateway): void } {
  let bound: GuardGateway | null = null
  const gateway = (): GuardGateway => {
    if (!bound) throw new Error('ComfyGuard: the gateway is not bound yet')
    return bound
  }
  return {
    ports: {
      // The extra pool slots (keep-N chat models, embedding and Laya side models) hold VRAM of their own.
      stopPoolSlots: async () => {
        const router = gateway()
        await Promise.all([...router.poolEngineIds()].map((id) => router.stopPoolSlotsOnEngine(id, { force: true })))
      },
      swapLock: async (fn) => gateway().withSwapLock(fn),
      onReloaded: (modelKey, engineId) => gateway().reloadedAfterRender(modelKey, engineId),
    },
    bind: (router) => {
      bound = router
    },
  }
}

export class ComfyGuard {
  private readonly holders: GpuHolders
  private readonly reverseGate: ReverseGate
  private readonly promptCache: PromptCacheKeeper
  private readonly modelReload: ModelReload
  private readonly failureListeners = new Set<(failure: ReloadFailureRecord) => void>()
  private readonly clearedListeners = new Set<() => void>()

  constructor(private readonly ports: ComfyGuardPorts) {
    for (const name of REQUIRED_PORTS) {
      if (ports[name] === undefined || ports[name] === null) throw new Error(`ComfyGuard needs ${name}`)
    }
    const { store, manager, http, clock } = ports
    this.holders = new GpuHolders({
      clock,
      leaseMs: Math.max(1, (ports.leaseMinutes ?? leaseMinutesFromEnvironment()) * 60_000),
      isGateOn: () => this.isGateOn(),
      isReloading: () => this.modelReload.modelKeyReloading() !== null,
      unload: () => this.modelReload.unload(),
      reloadForRelease: () => this.modelReload.reloadForRelease(),
      hasSomethingToLoad: () => this.modelReload.hasSomethingToLoad(),
      announceHeldChange: () => emitInvalidation('status'),
      warn: (text) => console.warn(text),
    })
    this.reverseGate = new ReverseGate({ store, http, isClaimed: () => this.holders.isClaimed() })
    this.promptCache = new PromptCacheKeeper({
      store,
      manager,
      http,
      clock,
      acquireCount: () => this.holders.acquireCount(),
      suspendedModel: () => this.modelReload.suspendedModel(),
      warn: stderrWarn,
    })
    this.modelReload = new ModelReload({
      store,
      manager,
      autoTune: ports.autoTune,
      stopPoolSlots: ports.stopPoolSlots,
      swapLock: ports.swapLock,
      engineLookup: ports.engineLookup,
      onReloaded: ports.onReloaded,
      fileExists: existsSync,
      promptCache: this.promptCache,
      log: { info: (line) => console.log(line), warn: (line) => console.warn(line) },
      isClaimed: () => this.holders.isClaimed(),
      isHeld: () => this.holders.isHeld(),
      holderCount: () => this.holders.holderList().length,
      acquireCount: () => this.holders.acquireCount(),
      refuseLoadWhileHeld: () => this.reverseGate.refuseLoadWhileHeld(),
      recordLoadFailure: (opts, err) => recordFailedLoad(manager, opts, err),
      reportFailure: (failure) => {
        for (const listener of [...this.failureListeners]) listener(failure)
      },
      reportFailureCleared: () => {
        for (const listener of [...this.clearedListeners]) listener()
      },
      announceChange: () => this.holders.announceChange(),
    })
  }

  /** ComfyUI or the queue starts a render: free the GPU and block loads. Resolves once VRAM is free. Repeated calls
   *  refresh the crash-recovery lease. The gate node's acquire does nothing while the gate toggle is off. */
  acquire(holder: GpuHolder = 'gateNode'): Promise<void> {
    return this.holders.acquire(holder)
  }

  /** The holder's render ended. The last one unblocks loads before the first await and starts the reload; the promise
   *  settles once the reload has and never rejects. The release route does not wait for it: the gate node holds its
   *  lock across the call, and a prompt queued meanwhile waits for that lock on ComfyUI's server thread. */
  release(holder: GpuHolder = 'gateNode'): Promise<void> {
    return this.holders.release(holder)
  }

  renew(holder: GpuHolder): void {
    this.holders.renew(holder)
  }

  /** Resolves once no holder claims the GPU and no reload is under way (MGEN-C-031); `signal` ends the wait early. */
  whenFree(signal?: AbortSignal): Promise<void> {
    return this.holders.whenFree(signal)
  }

  waitsForGpu(): boolean {
    return this.holders.waitsForGpu()
  }

  /** True from the moment an acquire begins until release; isBlocked() only once the unload is done. */
  gpuClaimed(): boolean {
    return this.holders.isClaimed()
  }

  /** A model load is refused right now: the load route, bench route and startup auto-load consult this. */
  isBlocked(): boolean {
    return this.holders.isHeld()
  }

  holderList(): GpuHolder[] {
    return this.holders.holderList()
  }

  /** Calls `listener` whenever the holders or the reload change; returns the unsubscribe. */
  onChange(listener: () => void): () => void {
    return this.holders.onChange(listener)
  }

  /** A load asked for while the GPU is claimed: recorded to run in place of the reload, starting nothing now
   *  (MGEN-C-031.3). False when nothing claims the GPU (the caller loads at once). */
  deferLoad(opts: StartOpts): boolean {
    return this.modelReload.deferLoad(opts)
  }

  deferredLoad(): StartOpts | null {
    return this.modelReload.deferredLoad()
  }

  /** The pre-start check of the load paths: the reverse /free request, refused while a render claims the GPU. */
  freeComfyUIBeforeLoad(): Promise<void> {
    return this.reverseGate.freeComfyUIBeforeLoad()
  }

  /** The pre-spawn check: throws the paused text while a render claims the GPU. */
  refuseLoadWhileHeld(): void {
    this.reverseGate.refuseLoadWhileHeld()
  }

  reloadOnReleaseInstead(routineModelKey: string, opts: StartOpts): boolean {
    return this.modelReload.reloadOnReleaseInstead(routineModelKey, opts)
  }

  modelKeyLoadedOnRelease(): string | null {
    return this.modelReload.modelKeyLoadedOnRelease()
  }

  modelKeyReloading(): string | null {
    return this.modelReload.modelKeyReloading()
  }

  /** The pending reload of MGEN-C-116 while one waits for a holder or loads; else null. */
  pendingReload(): { modelKey: string; modelName: string; phase: 'waiting' | 'loading' } | null {
    const pending = this.modelReload.pendingReload()
    return pending && { modelKey: pending.options.model.key, modelName: pending.model, phase: pending.phase }
  }

  /** The reported failed reload the notice shows, until its model runs or a newer failure replaces it; else null. */
  reloadFailure(): ReloadFailureRecord | null {
    const failure = this.modelReload.reloadFailure()
    return failure && { modelKey: failure.options.model.key, modelName: failure.model, options: failure.options, reason: failure.reason }
  }

  /** The engine state the status shows for the Manager's `managerState`: reload pending, or starting while the reload
   *  loads, never stopped while a reload is pending (MGEN-C-036.9). */
  shownEngineState(managerState: string): string {
    return this.modelReload.shownEngineState(managerState)
  }

  /** Calls `listener` with each reported failed reload; returns the unsubscribe. */
  onReloadFailure(listener: (failure: ReloadFailureRecord) => void): () => void {
    this.failureListeners.add(listener)
    return () => this.failureListeners.delete(listener)
  }

  /** Calls `listener` when the reported failure is no longer shown (its model runs); returns the unsubscribe. */
  onReloadFailureCleared(listener: () => void): () => void {
    this.clearedListeners.add(listener)
    return () => this.clearedListeners.delete(listener)
  }

  /** The notice's load again: the failed model with its recorded options, now or once no holder remains (MGEN-C-036.8).
   *  False when no failure is recorded. */
  loadAgain(): boolean {
    return this.modelReload.loadAgain()
  }

  snapshot(): ComfyStatus {
    const cfg = this.ports.store.snapshot().comfyui
    return {
      enabled: cfg.enabled,
      installed: !!cfg.gatePath,
      held: this.isBlocked(),
      blocked: this.isBlocked(),
      suspendedModelKey: this.modelReload.suspendedModel()?.model.key ?? null,
      lastSignalAgoMs: this.holders.lastSignalAgoMs(),
      holders: this.holderList(),
    }
  }

  /** Daemon shutdown: a reload still waiting to spawn spawns nothing, and no lease fires mid-teardown. */
  stop(): void {
    this.modelReload.stop()
    this.holders.stop()
  }

  private isGateOn(): boolean {
    return this.ports.store.snapshot().comfyui.enabled
  }
}

/** Read when a guard is built: TURBOLLM_COMFY_LEASE_MIN when it is a positive number. The lease must exceed the
 *  longest single render (the gate node acquires again after every prompt that leaves more queued). */
function leaseMinutesFromEnvironment(): number {
  const minutes = Number(process.env.TURBOLLM_COMFY_LEASE_MIN)
  return Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_LEASE_MINUTES
}

/** The engine's failed-load state for a reload that never reached it. A manager without that record (a double of the
 *  guard's older surface) keeps its state; the failure is still logged and reported. */
function recordFailedLoad(manager: Manager, opts: StartOpts, err: Error): void {
  const record = (manager as Partial<Pick<Manager, 'recordLoadFailure'>>).recordLoadFailure
  record?.call(manager, opts, err)
}
