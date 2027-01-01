// The types the ComfyUI GPU guard and its units share (gpu-guard-split GPGS-SF-6: types only). Kept apart from
// comfy-guard.ts so the units can name them without importing the guard that composes them.
import type { ConfigStore, Engine } from '../config/config'
import type { Manager, StartOpts } from './manager'

/** The subset of the global `fetch` the guard needs (the reverse gate and the prompt-cache save and restore). */
export type FetchImpl = (input: string, init?: RequestInit) => Promise<{ ok: boolean; status: number }>

/** Who holds the GPU: the generation queue (media generation) and the ComfyUI gate node. One hold, counted: the first
 *  holder unloads the model, the last release reloads it (MGEN-C-034). */
export type GpuHolder = 'queue' | 'gateNode'

/** What the guard exposes to /status so the UI can explain a paused or unloaded engine. */
export interface ComfyStatus {
  enabled: boolean
  /** The gate node has been installed (a path is recorded in config). */
  installed: boolean
  /** Holding the GPU for ComfyUI right now (model unloaded, loads blocked). */
  held: boolean
  /** Model loads are currently blocked (enabled && held). */
  blocked: boolean
  /** Key of the model unloaded for ComfyUI. Release reloads it, unless a load the render paused takes its place. */
  suspendedModelKey: string | null
  /** ms since the last acquire or release, or null if none yet. */
  lastSignalAgoMs: number | null
  /** Who holds the GPU now. */
  holders: GpuHolder[]
}

/** A pending timer of the guard's clock. The guard unrefs every one, so none keeps the daemon alive. */
export interface TimerHandle {
  unref?(): void
}

/** The time source and timers the guard runs on: the system clock in the daemon, a manual clock in tests. */
export interface GuardClock {
  now(): number
  setTimeout(fire: () => void, ms: number): TimerHandle
  clearTimeout(handle: TimerHandle): void
}

/** Auto-tune (BenchRunner), whose probes skip the pre-start check, so the first holder's unload cancels a run. */
export interface AutoTune {
  isRunning(): boolean
  cancel(): void
}

export type SwapLock = <T>(fn: () => Promise<T>) => Promise<T>

/** The gateway as the guard reaches it. ModelRouter satisfies it; it is built after the guard (it takes the guard). */
export interface GuardGateway {
  poolEngineIds(): Iterable<string>
  stopPoolSlotsOnEngine(id: string, options: { force: true }): Promise<void>
  withSwapLock<T>(fn: () => Promise<T>): Promise<T>
  reloadedAfterRender(modelKey: string, engineId: string): void
}

/** Every collaborator of the guard, given when it is built. Only `leaseMinutes` is optional. */
export interface ComfyGuardPorts {
  store: ConfigStore
  manager: Manager
  http: FetchImpl
  clock: GuardClock
  /** Force-stops the gateway's extra pool slots, which hold VRAM beside the primary. */
  stopPoolSlots: () => Promise<void>
  autoTune: AutoTune
  /** The gateway's swap lock, which the reload after a render runs under. */
  swapLock: SwapLock
  /** The registry's engine lookup, which the reload checks its engine against. */
  engineLookup: (id: string) => Engine | undefined
  /** Told which model the reload brought up, so the router records it as the model last loaded. */
  onReloaded: (modelKey: string, engineId: string) => void
  /** Crash-recovery lease in minutes; else TURBOLLM_COMFY_LEASE_MIN when positive, else 30. */
  leaseMinutes?: number
}

/** A reported failed reload (MGEN-C-116): the model, the load options it was to load with, and the reason shown. */
export interface ReloadFailureRecord {
  modelKey: string
  modelName: string
  options: StartOpts
  reason: string
}

/** Where the guard's reload writes its lines: the daemon's console, a capture in tests. */
export interface ReloadLog {
  info(line: string): void
  warn(line: string): void
}
