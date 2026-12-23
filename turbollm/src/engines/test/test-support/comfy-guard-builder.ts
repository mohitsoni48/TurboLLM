// Builds the ComfyUI GPU guard over a full set of collaborators, whichever guard the source offers (gpu-guard-split
// plan section 5, GPGS-SF-1): today's guard (its constructor, then its five after-construction setters) or the split
// guard (every collaborator at construction). Every test that builds a guard goes through here, so the suites run
// unchanged against both and only this file knows which one it built.
import type { ConfigStore, Engine } from '../../../config/config'
import * as guardSource from '../../comfy-guard'
import type { ComfyGuard, FetchImpl } from '../../comfy-guard'
import type { Manager } from '../../manager'

/** The timer and time source the guard runs on (the split's `GuardClock`). */
export interface GuardClockPort {
  now(): number
  setTimeout(fire: () => void, ms: number): { unref?(): void }
  clearTimeout(handle: { unref?(): void }): void
}

export interface AutoTunePort {
  isRunning(): boolean
  cancel(): void
}

/** Every collaborator of `common.md`, Terms. `leaseMinutes` is the only optional one. */
export interface ComfyGuardParts {
  store: ConfigStore
  manager: Manager
  http: FetchImpl
  clock: GuardClockPort
  stopPoolSlots: () => Promise<void>
  autoTune: AutoTunePort
  swapLock: <T>(fn: () => Promise<T>) => Promise<T>
  engineLookup: (id: string) => Engine | undefined
  onReloaded: (modelKey: string, engineId: string) => void
  leaseMinutes?: number
}

/** A module that exports a ComfyGuard class: the guard's own module, or a fresh copy of it (GPGS-SF-3). */
export interface GuardSource {
  ComfyGuard: unknown
}

type GuardWithSetters = ComfyGuard & {
  setPoolStopper(stop: () => Promise<void>): void
  setAutoTune(autoTune: AutoTunePort): void
  setSwapLock(lock: <T>(fn: () => Promise<T>) => Promise<T>): void
  setEngineLookup(lookup: (id: string) => Engine | undefined): void
  setOnReloaded(onReloaded: (modelKey: string, engineId: string) => void): void
}

type TodaysGuardClass = new (store: ConfigStore, manager: Manager, leaseMinutes?: number, http?: FetchImpl) => GuardWithSetters
type SplitGuardClass = new (ports: ComfyGuardParts) => ComfyGuard

/** The process clock (`Date.now` and the global timers), what the daemon runs on. */
export const processClock: GuardClockPort = {
  now: () => Date.now(),
  setTimeout: (fire, ms) => setTimeout(fire, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/** Whether `source`'s guard takes its collaborators when it is built (the split) rather than through setters. */
export function takesPortsAtConstruction(source: GuardSource = guardSource): boolean {
  const prototype = (source.ComfyGuard as { prototype: object }).prototype
  return !('setSwapLock' in prototype)
}

export function buildComfyGuard(parts: ComfyGuardParts, source: GuardSource = guardSource): ComfyGuard {
  if (takesPortsAtConstruction(source)) return new (source.ComfyGuard as SplitGuardClass)(parts)
  const guard = new (source.ComfyGuard as TodaysGuardClass)(parts.store, parts.manager, parts.leaseMinutes, parts.http)
  guard.setPoolStopper(parts.stopPoolSlots)
  guard.setAutoTune(parts.autoTune)
  guard.setSwapLock(parts.swapLock)
  guard.setEngineLookup(parts.engineLookup)
  guard.setOnReloaded(parts.onReloaded)
  return guard
}

/** Collaborators that change nothing, for a suite that tests none of them: today's guard skipped each one that was
 *  not wired, and these behave as that skip did. `engines` is the registry: each engine the suite's models run on,
 *  registered unchanged, so the reload's engine check lets them through as the skipped check did. */
export function quietPorts(engines: readonly Engine[]): Omit<ComfyGuardParts, 'store' | 'manager'> {
  return {
    http: refuseNetwork,
    clock: processClock,
    stopPoolSlots: async () => {},
    autoTune: { isRunning: () => false, cancel: () => {} },
    swapLock: (fn) => fn(),
    engineLookup: (id) => engines.find((engine) => engine.id === id),
    onReloaded: () => {},
  }
}

/** A guard over `store` and `manager` with quiet collaborators (quietPorts) and any of them replaced by `parts`: the
 *  construction every unit suite of the guard uses. `engines` are the registered engines its models run on. */
export function buildQuietGuard(
  store: ConfigStore,
  manager: Manager,
  engines: readonly Engine[],
  parts: Partial<Omit<ComfyGuardParts, 'store' | 'manager'>> = {},
): ComfyGuard {
  return buildComfyGuard({ ...quietPorts(engines), ...parts, store, manager })
}

const refuseNetwork: FetchImpl = async (url) => {
  throw new Error(`no network in this test (asked for ${url})`)
}

/** Routes `Date.now` and the global `setTimeout`/`clearTimeout` to `clock` until `after`'s callback runs, for a guard
 *  that reads the process clock itself (today's). A guard that takes its clock at construction gets `clock` there
 *  instead and this does nothing, so a split guard that bypassed its clock would be seen bypassing it. */
export function routeProcessClockTo(clock: GuardClockPort, after: (restore: () => void) => void, source: GuardSource = guardSource): void {
  if (takesPortsAtConstruction(source)) return
  const original = { now: Date.now, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }
  const handles = new WeakSet<object>()
  Date.now = () => clock.now()
  globalThis.setTimeout = ((fire: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const handle = clock.setTimeout(() => fire(...args), ms ?? 0)
    handles.add(handle)
    return handle
  }) as typeof setTimeout
  globalThis.clearTimeout = ((handle: unknown) => {
    if (handle && typeof handle === 'object' && handles.has(handle)) clock.clearTimeout(handle as { unref?(): void })
    else original.clearTimeout(handle as ReturnType<typeof setTimeout>)
  }) as typeof clearTimeout
  after(() => {
    Date.now = original.now
    globalThis.setTimeout = original.setTimeout
    globalThis.clearTimeout = original.clearTimeout
  })
}
