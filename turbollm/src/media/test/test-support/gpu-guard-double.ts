// The real ComfyGuard (engines/comfy-guard.ts) over a Manager double whose unload ends only when the test says so
// (checks.md, Harness: "can delay an unload ... so a release can arrive while an acquire is still unloading"). Used by
// flow:mgen-release-during-unload at the guard level (plan section 7.1). The counted-holder API is the plan's:
// `acquire(holder)`, `release(holder)` and `snapshot().holders`.
import type { ConfigStore } from '../../../config/config'
import type { FetchImpl } from '../../../engines/comfy-guard'
import { buildQuietGuard } from '../../../engines/test/test-support/comfy-guard-builder'
import type { Manager, StartOpts, Status } from '../../../engines/manager'
import { tmpDir } from '../../../test-support/tmp'
import { Signal } from './deadline'

export type Holder = 'queue' | 'gateNode'

/** The guard as plan section 7.1 shapes it: counted holders. */
export interface CountedGuard {
  acquire(holder: Holder): Promise<void>
  release(holder: Holder): Promise<void>
  isBlocked(): boolean
  gpuClaimed(): boolean
  refuseLoadWhileHeld(): void
  snapshot(): { held: boolean; holders?: string[] }
  stop(): void
}

export interface SlowUnloadGuard {
  guard: CountedGuard
  /** Resolves when the guard has asked the engine to unload; rejects at `deadlineMs` when it never does. */
  unloadBegun(deadlineMs?: number): Promise<void>
  /** Lets the unload end. An unload the test never finishes fails at the default wait deadline. */
  finishUnload(): void
  /** Every model start the guard made (its reload), in order. */
  starts: StartOpts[]
}

export const MODEL_M: StartOpts = {
  engine: { id: 'e', name: 'llama', binPath: '/x', kind: 'llama-server', version: '', capabilities: { kvTypes: [], flags: [] }, addedAt: '' },
  model: { key: 'model-m', name: 'model-m', quant: 'Q4', ctx: 12_288, vision: false },
  modelPath: '/models/model-m.gguf',
  extraArgs: ['-c', '12288'],
} as StartOpts

/** A guard with the gate toggle on and model M running, whose next unload waits for `finishUnload()`. */
export function guardWithSlowUnload(): SlowUnloadGuard {
  let state: Status['state'] = 'running'
  let opts: StartOpts | null = MODEL_M
  const starts: StartOpts[] = []
  const unloadBegins = new Signal('gpu-guard-double', 'the guard did not ask the engine to unload')
  const unloadEnds = new Signal('gpu-guard-double', 'the delayed unload was not finished by the test')
  const begin = () => unloadBegins.fire()
  const start = async (o: StartOpts, hooks?: { beforeStart?: () => Promise<void>; beforeSpawn?: () => void }) => {
    await hooks?.beforeStart?.()
    hooks?.beforeSpawn?.()
    starts.push(o)
    state = 'running'
    opts = o
  }
  const manager = {
    status: () => ({ state, err: null, port: 0, pid: 0, model: state === 'running' ? (opts?.model ?? null) : null, loadElapsedMs: 0 }) as Status,
    target: () => null,
    currentOpts: () => (state === 'running' || state === 'starting' ? opts : null),
    restartOpts: () => opts,
    clearError: () => {},
    onStateChange: () => () => {},
    stopAndWait: async () => {
      begin()
      await unloadEnds.wait()
      state = 'stopped'
    },
    start,
    load: start,
    restart: (hooks?: { beforeStart?: () => Promise<void> }) => start(opts ?? MODEL_M, hooks),
  } as unknown as Manager
  const comfyui = { enabled: true, gatePath: '', url: '', reverseGate: false, cachePersist: false }
  const dir = tmpDir('tllm-mgen-guard-')
  const store = {
    snapshot: () => ({ comfyui, activeEngineId: 'e' }),
    read: () => ({ comfyui, activeEngineId: 'e' }),
    dir: () => dir,
  } as unknown as ConfigStore
  const noNetwork: FetchImpl = async () => ({ ok: true, status: 200 })
  const guard = buildQuietGuard(store, manager, [MODEL_M.engine], { leaseMinutes: 30, http: noNetwork }) as unknown as CountedGuard
  return { guard, unloadBegun: (deadlineMs) => unloadBegins.wait(deadlineMs), finishUnload: () => unloadEnds.fire(), starts }
}
