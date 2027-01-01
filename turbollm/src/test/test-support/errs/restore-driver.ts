// The guard driver of error-surfacing's checks.md (Harness): the real ComfyUI guard (engines/comfy-guard.ts, built
// through its public constructor and driven through acquire and release) over a scripted engine manager whose state
// after the reload is a function of the time since the reload began (starting, running, error; the model running, by
// its cache key; the engine's address known or unknown) that announces each scripted state change to its listeners
// as the real manager does (the guard's restore waits on that announcement, GPGS-C-103.1), a prompt-cache stub that records every save and restore
// request and can fail the restore, a reload that can be made to fail, and a gate acquire for a new render at a set
// time. The guard is built by gpu-guard-split's builder over quiet collaborators and the process clock, which is
// node:test's mock clock here (setTimeout and Date), advanced to the millisecond, so the restore wait runs without
// real time. The cache is saved from `errs-model-7c1a`.
import { mock } from 'node:test'
import type { ConfigStore, Engine } from '../../../config/config'
import type { ComfyGuard, FetchImpl } from '../../../engines/comfy-guard'
import type { Manager, StartOpts, Status } from '../../../engines/manager'
import { buildQuietGuard, processClock } from '../../../engines/test/test-support/comfy-guard-builder'
import { slotCacheKey } from '../../../engines/slot-cache'
import { tmpDir } from '../../../test-support/tmp'

export const SAVED_MODEL = 'errs-model-7c1a'
export const RELOAD_FAILURE = 'errs forced reload failure'
const ENGINE = { id: 'errs-engine', name: 'llama', binPath: '/errs/llama-server', kind: 'llama-server', version: 'b1', capabilities: { kvTypes: [], flags: [] }, addedAt: '' } as unknown as Engine
const BASE = 'http://127.0.0.1:18081'

export const SAVED_OPTS = {
  engine: ENGINE,
  model: { key: `${SAVED_MODEL}|Q4_K_M|1`, name: SAVED_MODEL, quant: 'Q4_K_M', ctx: 4096, vision: false },
  modelPath: `/models/${SAVED_MODEL}.gguf`,
  extraArgs: [],
} as unknown as StartOpts

const OTHER_OPTS = {
  ...SAVED_OPTS,
  model: { key: 'errs-other|Q4_K_M|1', name: 'errs-other', quant: 'Q4_K_M', ctx: 4096, vision: false },
  modelPath: '/models/errs-other.gguf',
} as unknown as StartOpts

/** The cache file the guard saves on the way in (named by the model's cache key). */
export const CACHE_FILE = slotCacheKey(SAVED_OPTS)

/** One errs_restore_outcome input. */
export interface RestoreScript {
  cache_saved: boolean
  reload: 'ok' | 'failed'
  running_at_ms: number | null
  error_at_ms: number | null
  render_at_ms: number | null
  running_model: 'same' | 'other'
  engine_address: 'known' | 'unknown'
  restore: 'ok' | 'fails'
}

export interface SlotRequest {
  action: 'save' | 'restore'
  filename: string
  at: number
}

export class RestoreRig {
  readonly requests: SlotRequest[] = []
  readonly guard: ComfyGuard
  /** When the reload's start returned, on the mock clock: the restore wait began. */
  waitBegan: number | null = null
  restoreFailure: 'network' | 500 = 'network'
  private phase: 'running' | 'stopped' | 'reloaded' = 'running'
  private reloads = 0
  private releasing: Promise<void> | null = null
  private readonly stateListeners = new Set<(state: Status['state']) => void>()
  private announcedState: Status['state'] = 'running'

  constructor(private readonly script: RestoreScript) {
    // The folder first: the shared temp root is named by the real clock.
    const dir = tmpDir('tllm-errs-guard-')
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
    const comfyui = { enabled: true, gatePath: '', url: '', reverseGate: false, cachePersist: script.cache_saved }
    const store = {
      snapshot: () => ({ comfyui, activeEngineId: ENGINE.id }),
      read: () => ({ comfyui, activeEngineId: ENGINE.id }),
      dir: () => dir,
    } as unknown as ConfigStore
    const slots: FetchImpl = async (url, init) => {
      const action = url.includes('action=restore') ? 'restore' : 'save'
      const filename = String((JSON.parse(String(init?.body ?? '{}')) as { filename?: string }).filename)
      this.requests.push({ action, filename, at: Date.now() })
      if (action === 'restore' && script.restore === 'fails') {
        if (this.restoreFailure === 500) return { ok: false, status: 500 }
        throw new TypeError('fetch failed')
      }
      return { ok: true, status: 200 }
    }
    this.guard = buildQuietGuard(store, this.manager(), [ENGINE], { http: slots, clock: processClock, leaseMinutes: 30 })
  }

  /** The scripted state since the reload began. */
  private state(): Status['state'] {
    if (this.phase !== 'reloaded') return this.phase
    if (this.reloads >= 2) return 'running'
    const t = Date.now() - (this.waitBegan ?? Date.now())
    if (this.script.error_at_ms !== null && t >= this.script.error_at_ms) return 'error'
    if (this.script.running_at_ms !== null && t >= this.script.running_at_ms) return 'running'
    return 'starting'
  }

  private running(): StartOpts {
    return this.phase === 'reloaded' && this.reloads < 2 && this.script.running_model === 'other' ? OTHER_OPTS : SAVED_OPTS
  }

  private manager(): Manager {
    const start = async (_o: StartOpts, hooks?: { beforeStart?: () => Promise<void>; beforeSpawn?: () => void }) => {
      await hooks?.beforeStart?.()
      hooks?.beforeSpawn?.()
      if (this.script.reload === 'failed' && this.reloads === 0) throw new Error(RELOAD_FAILURE)
      this.reloads++
      this.phase = 'reloaded'
      if (this.reloads === 1) this.beginScriptedWait()
      this.announceState()
    }
    return {
      status: () => {
        const state = this.state()
        return { state, err: state === 'error' ? { code: 'load_failed', message: 'errs engine error', exitCode: 1, logTail: [] } : null, port: 18081, pid: 1, model: state === 'running' ? this.running().model : null, loadElapsedMs: 0 } as Status
      },
      target: () => {
        if (this.phase === 'reloaded' && this.reloads < 2 && this.script.engine_address === 'unknown') return null
        return this.phase === 'stopped' ? null : BASE
      },
      currentOpts: () => (this.state() === 'running' || this.state() === 'starting' ? this.running() : null),
      restartOpts: () => SAVED_OPTS,
      clearError: () => undefined,
      stopAndWait: async () => {
        this.phase = 'stopped'
        this.announceState()
      },
      onStateChange: (listener: (state: Status['state']) => void) => {
        this.stateListeners.add(listener)
        return () => this.stateListeners.delete(listener)
      },
      start,
      load: start,
      restart: (hooks?: { beforeStart?: () => Promise<void> }) => start(SAVED_OPTS, hooks),
    } as unknown as Manager
  }

  /** The restore wait begins: the scripted state changes are announced at their times on the mock clock. */
  private beginScriptedWait(): void {
    this.waitBegan = Date.now()
    for (const at of [this.script.running_at_ms, this.script.error_at_ms]) {
      if (at !== null) setTimeout(() => this.announceState(), at)
    }
  }

  /** Tells the listeners the state when it differs from the last one told, as the real manager does. */
  private announceState(): void {
    const state = this.state()
    if (state === this.announcedState) return
    this.announcedState = state
    for (const listener of [...this.stateListeners]) listener(state)
  }

  /** The render acquires the GPU with the chat model running (the cache is saved when eligible). */
  async acquire(): Promise<void> {
    await this.settled(this.guard.acquire('gateNode'))
  }

  /** The render releases: the reload starts and the restore wait runs on the mock clock (not awaited). */
  async release(): Promise<void> {
    this.releasing = this.guard.release('gateNode')
    this.releasing.catch(() => undefined)
    await flush()
  }

  /** Moves the mock clock on by `ms`, firing the guard's timers in order; a new render acquires at render_at_ms,
   *  before the timers due in that same millisecond fire (a render at the deadline is seen by the wait, ro-017). */
  async advance(ms: number): Promise<void> {
    const until = Date.now() + ms
    while (Date.now() < until) {
      const renderAt = this.pendingRenderAt()
      const next = renderAt !== null && renderAt > Date.now() && renderAt <= until ? renderAt : until
      if (next === renderAt && next - Date.now() <= 100) {
        await this.renderAt(renderAt)
        continue
      }
      mock.timers.tick(Math.min(next - Date.now(), 100))
      await flush()
    }
  }

  /** When the scripted new render acquires, on the mock clock, while it is still to come. */
  private pendingRenderAt(): number | null {
    const began = this.waitBegan
    if (began === null || this.script.render_at_ms === null || this.reloads !== 1 || this.phase !== 'reloaded') return null
    return began + this.script.render_at_ms
  }

  private async renderAt(at: number): Promise<void> {
    mock.timers.tick(at - 1 - Date.now())
    await flush()
    mock.timers.setTime(at)
    await this.acquire()
    mock.timers.tick(0)
    await flush()
  }

  /** Ms since the wait began. */
  elapsed(): number {
    return Date.now() - (this.waitBegan ?? Date.now())
  }

  restores(): SlotRequest[] {
    return this.requests.filter((r) => r.action === 'restore')
  }

  /** The new render's release, the engine running at once: its restore request names the file it restores. */
  async releaseNewRender(): Promise<void> {
    await this.release()
    await this.advance(2000)
  }

  async end(): Promise<void> {
    try {
      await this.advance(200_000)
      await this.settled(this.releasing ?? Promise.resolve())
      this.guard.stop()
    } finally {
      mock.timers.reset()
    }
  }

  isModelRunning(): boolean {
    return this.state() === 'running'
  }

  private async settled(work: Promise<void>): Promise<void> {
    let done = false
    work.then(
      () => {
        done = true
      },
      () => {
        done = true
      },
    )
    for (let n = 0; n < 50 && !done; n++) await flush()
  }
}

async function flush(): Promise<void> {
  for (let n = 0; n < 10; n++) await new Promise<void>((resolve) => setImmediate(resolve))
}
