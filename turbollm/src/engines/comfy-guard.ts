// ComfyUI GPU coordinator — PUSH model (no polling). A one-time-installed ComfyUI
// custom node (see ../comfyui/gate-template.ts) calls TurboLLM the instant a render
// starts and when its queue drains, so the handoff is event-driven and deterministic:
//
//   POST /api/v1/comfyui/acquire → guard.acquire(): force-unload the model (freeing
//     VRAM before ComfyUI executes) and BLOCK new loads. Returns once VRAM is free.
//   POST /api/v1/comfyui/release → guard.release(): unblock loads and answer, then reload the exact model we
//     unloaded (or, if the render paused a load, start that load instead).
//
// That FORWARD direction (ComfyUI → TurboLLM) is mirrored by the REVERSE direction
// (TurboLLM → ComfyUI, F-011): before TurboLLM loads a model it calls ComfyUI's native
// `POST {url}/free` to make ComfyUI drop its VRAM first — see freeComfyUIBeforeLoad().
// The two are ONE mutual-exclusion policy, not two ping-ponging triggers: whoever the
// user is actively driving wins. The reverse free-call therefore fires ONLY when we are
// not already holding the GPU for ComfyUI (`!held`) — an in-flight render is never
// interrupted (the forward block in the load route keeps TurboLLM waiting instead).
//
// The guard owns no engine state of its own — it reads Manager.status()/currentOpts()
// and drives Manager.stopAndWait({force})/start(), the same primitives the HTTP load
// route uses. A lease backstop auto-releases if ComfyUI crashes mid-render and never
// sends release (a local timer, not a poll of ComfyUI).
//
// KV prompt-cache persistence (F-014): when the opt-in is on, the force-unload would also
// evict the model's prompt cache — so before unloading we SAVE the slot-0 KV to disk (a
// capped POST that never delays ComfyUI past the cap) and after the reload we RESTORE it,
// turning the slow re-prefill of a long prefix into a cheap memcpy. See ./slot-cache.
import { existsSync } from 'node:fs'
import type { ConfigStore, Engine } from '../config/config'
import { LoadPausedError, type Manager, type StartOpts } from './manager'
import { cacheEligible, restoreSlot, SAVE_CAP_MS, saveSlot, slotCacheDir, slotCacheKey, TTL_MS } from './slot-cache'
import { emitInvalidation } from '../events/bus'
import { stderrWarn } from '../observability/warn-line'

/** The subset of the global `fetch` the reverse gate needs. Injectable so tests can
 *  assert the call without hitting the network (production defaults to global fetch). */
export type FetchImpl = (input: string, init?: RequestInit) => Promise<{ ok: boolean; status: number }>

/** How long to wait on ComfyUI's `/free` before giving up. Short by design: a slow or
 *  hung ComfyUI must NOT stall a TurboLLM load — we treat the timeout as non-fatal and
 *  load anyway (the gate node treats an unreachable TurboLLM the same way). */
const FREE_TIMEOUT_MS = 10_000

/** How long the restore waits for the reloaded engine to run its model: just over the manager's 120 s readiness
 *  window. Running at exactly this long after the wait began still restores (ERRS-C-001.8, .9). */
const RESTORE_WAIT_MS = 130_000
const RESTORE_POLL_MS = 500

/** The prompt cache was saved but is not restored: one warn line with the reason, never the model (ERRS-C-001.11). */
function skipRestore(reason: string): void {
  stderrWarn(`[comfy-guard] prompt-cache restore skipped: ${reason}`)
}

/** The refusal freeComfyUIBeforeLoad throws (as a LoadPausedError, which Manager.load does not report as a failed
 *  load); Manager.load stores it as the engine's error, and release() recognises it there to resume that load. */
const LOAD_PAUSED = 'ComfyUI is rendering — model loading is paused until its queue finishes.'

/** The refusal of a reload whose engine was unregistered, or moved to a binary that is missing, during the render (see
 *  reload()). */
const engineGone = (name: string): string =>
  `${name} was updated or removed while ComfyUI was rendering, so the model was not loaded again. Load it from Models.`

/** Backstop: if `release` never arrives (ComfyUI crashed mid-render), auto-release
 *  after this long so the model doesn't stay unloaded forever. Each acquire re-arms
 *  it: the gate node (v4+) acquires again after every prompt that leaves more queued,
 *  so it must exceed the longest single render. An older node acquires only on a
 *  queue's first prompt, so there it must outlast the whole queue (update the node).
 *  Override with TURBOLLM_COMFY_LEASE_MIN. */
const LEASE_MINUTES = (() => {
  const v = Number(process.env.TURBOLLM_COMFY_LEASE_MIN)
  return Number.isFinite(v) && v > 0 ? v : 30
})()

/** Who holds the GPU: the generation queue (media generation) and the ComfyUI gate node. One hold, counted: the first
 *  holder unloads the model, the last release reloads it (MGEN-C-034). */
export type GpuHolder = 'queue' | 'gateNode'

/** What the guard exposes to /status so the UI can explain a paused/unloaded engine. */
export interface ComfyStatus {
  enabled: boolean
  /** The gate node has been installed (a path is recorded in config). */
  installed: boolean
  /** Holding the GPU for ComfyUI right now (model unloaded, loads blocked). */
  held: boolean
  /** Model loads are currently blocked (enabled && held). */
  blocked: boolean
  /** Key of the model we unloaded for ComfyUI. Release reloads it, unless a load the render paused takes its place
   *  (see release() and modelKeyLoadedOnRelease()). */
  suspendedModelKey: string | null
  /** ms since the last acquire (a queue's first prompt, or the gate's per-prompt heartbeat) or release from
   *  ComfyUI, or null if none yet. */
  lastSignalAgoMs: number | null
  /** Who holds the GPU now. */
  holders: GpuHolder[]
}

export class ComfyGuard {
  // The unload for the holders is done and at least one holder remains.
  private held = false
  // Who holds the GPU. The gate node's hold obeys the gate toggle; the queue's does not.
  private readonly holders = new Set<GpuHolder>()
  // A model load asked for while the GPU is held (the Load the Models screen, a restart): it waits and takes the place
  // of the reload, with no failed-load state meanwhile (MGEN-C-031.3, MGEN-C-035).
  private pendingLoad: StartOpts | null = null
  // Told whenever the holders or the reload change, so held requests and the queue phase can follow.
  private readonly listeners = new Set<() => void>()
  // The daemon is closing: a reload still waiting to spawn spawns nothing (its engine would outlive the close).
  private stopped = false
  // The model we unloaded because ComfyUI started: release() reloads it unless a load the render
  // paused takes its place.
  private suspended: StartOpts | null = null
  // `suspended` is a load the render stopped while it started (or up and not yet reported), which reported nothing:
  // release()'s reload reports it (Manager.start's `report`).
  private suspendedLoad = false
  private readonly leases = new Map<GpuHolder, ReturnType<typeof setTimeout>>()
  private lastSignalAt = 0
  // Serialize concurrent acquire() calls (rapid-fire enqueues) onto one unload.
  private acquiring: Promise<void> | null = null
  // Serialize concurrent reverse free-calls (rapid LLM↔image alternation) onto one
  // POST so we never double-free or race two /free requests at ComfyUI.
  private freeing: Promise<void> | null = null
  // KV prompt-cache persistence (F-014): the slot filename we successfully saved THIS
  // cycle (or null if the save was skipped/failed/ineligible). Gates the restore in
  // release() — we only restore a cache we actually wrote this acquire.
  private cachedFile: string | null = null
  // Counts acquire() calls. A reload started by release() compares it to tell that a new render began meanwhile.
  private acquires = 0
  // Stops the gateway's extra pool slots (keep-N chat models, embedding / Laya side models), which
  // hold VRAM beside the primary. Set by setPoolStopper once the router exists (cli.ts).
  private stopPoolSlots: (() => Promise<void>) | null = null
  // Auto-tune (BenchRunner), which starts its probes itself. Set by setAutoTune (cli.ts).
  private autoTune: { isRunning(): boolean; cancel(): void } | null = null
  // The gateway's swap lock (ModelRouter.withSwapLock), which release()'s reload runs under. Set by setSwapLock (cli.ts).
  private swapLock: (<T>(fn: () => Promise<T>) => Promise<T>) | null = null
  // The model release()'s reload is loading, until its start or restart settles (see modelKeyReloading()).
  private reloading: { modelKey: string } | null = null
  // The registry's engine lookup (Registry.get), which release()'s reload checks its engine against. Set by
  // setEngineLookup (cli.ts).
  private engineLookup: ((id: string) => Engine | undefined) | null = null
  // Told which model release()'s reload brought up, so the router can record a gateway load of its own that the render
  // refused or killed (ModelRouter.reloadedAfterRender). Set by setOnReloaded (cli.ts).
  private onReloaded: ((modelKey: string, engineId: string) => void) | null = null

  private readonly leaseMs: number
  private readonly fetchImpl: FetchImpl

  constructor(
    private store: ConfigStore,
    private manager: Manager,
    /** Crash-recovery lease in minutes (defaults to env/30). Injectable for tests. */
    leaseMinutes: number = LEASE_MINUTES,
    /** HTTP client for the reverse `POST {url}/free` call. Injectable so tests don't hit
     *  the network; defaults to the Node 22 global fetch in production. */
    fetchImpl: FetchImpl = (globalThis.fetch as unknown as FetchImpl),
  ) {
    this.leaseMs = Math.max(1, leaseMinutes * 60_000)
    this.fetchImpl = fetchImpl
  }

  private enabled(): boolean {
    return this.store.snapshot().comfyui.enabled
  }

  /** Wire the pool-slot stopper: the router is built after the guard (it takes the guard). */
  setPoolStopper(stop: () => Promise<void>): void {
    this.stopPoolSlots = stop
  }

  /** Wire auto-tune, which acquire() cancels (see there). */
  setAutoTune(autoTune: { isRunning(): boolean; cancel(): void }): void {
    this.autoTune = autoTune
  }

  /** Wire the gateway's swap lock, which release()'s reload runs under (see reload()). */
  setSwapLock(lock: <T>(fn: () => Promise<T>) => Promise<T>): void {
    this.swapLock = lock
  }

  /** Wire the registry's engine lookup, which release()'s reload checks its engine against (see reload()). */
  setEngineLookup(lookup: (id: string) => Engine | undefined): void {
    this.engineLookup = lookup
  }

  /** Wire the router's record of the model release()'s reload brought up (see reload()). */
  setOnReloaded(onReloaded: (modelKey: string, engineId: string) => void): void {
    this.onReloaded = onReloaded
  }

  /** True when a model load should be refused right now (ComfyUI holds the GPU). The
   *  HTTP load route, bench route, and startup auto-load all consult this. */
  isBlocked(): boolean {
    return this.held && this.holdCounts()
  }

  /** The queue's hold counts whatever the gate toggle says; the gate node's only while the gate is on. */
  private holdCounts(): boolean {
    return this.holders.has('queue') || this.enabled()
  }

  /** Who holds the GPU now. */
  holderList(): GpuHolder[] {
    return [...this.holders]
  }

  /** Calls `listener` whenever the holders or the reload change; returns the unsubscribe. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private changed(): void {
    for (const listener of this.listeners) listener()
  }

  /** Resolves once no holder claims the GPU and no reload of the guard's is under way (MGEN-C-031): what every request
   *  that needs a chat model waits on instead of a busy refusal. No time limit; `signal` ends the wait early. */
  whenFree(signal?: AbortSignal): Promise<void> {
    if (!this.waitsForGpu()) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const done = () => {
        off()
        signal?.removeEventListener('abort', done)
        resolve()
      }
      const off = this.onChange(() => {
        if (!this.waitsForGpu()) done()
      })
      signal?.addEventListener('abort', done, { once: true })
    })
  }

  /** A request needing a chat model waits: a holder claims the GPU, or the guard is loading the model back. */
  waitsForGpu(): boolean {
    return this.gpuClaimed() || this.reloading !== null
  }

  /** A model load asked for while the GPU is held: it is recorded to run in place of the reload, and starts nothing
   *  now (MGEN-C-031.3). Returns false when nothing holds the GPU (the caller loads at once). */
  deferLoad(opts: StartOpts): boolean {
    if (!this.gpuClaimed()) return false
    this.pendingLoad = opts
    this.changed()
    return true
  }

  /** The load deferLoad recorded, if any. */
  deferredLoad(): StartOpts | null {
    return this.pendingLoad
  }

  /** Renews `holder`'s crash-recovery lease (the queue does on every progress event, MGEN-C-034.3). */
  renew(holder: GpuHolder): void {
    if (this.holders.has(holder)) this.armLease(holder)
  }

  /** Whether ComfyUI holds the GPU, as /status shows it (`comfyui.held`): announced, since nothing else says so. */
  private holdGpu(held: boolean): void {
    this.held = held
    emitInvalidation('status')
    this.changed()
  }

  /** ComfyUI is starting/continuing a render: free the GPU and block loads. Resolves
   *  once VRAM is actually free, so the caller (ComfyUI) can safely begin executing.
   *  Idempotent — repeated calls just refresh the crash-recovery lease. */
  async acquire(holder: GpuHolder = 'gateNode'): Promise<void> {
    if (holder === 'gateNode' && !this.enabled()) return
    this.acquires++
    this.lastSignalAt = Date.now()
    this.armLease(holder)
    if (!this.holders.has(holder)) {
      this.holders.add(holder)
      this.changed()
    }
    if (this.held) return
    if (this.acquiring !== null) return this.acquiring
    this.acquiring = this.unloadForHolders()
    try {
      await this.acquiring
    } finally {
      this.acquiring = null
      this.changed()
    }
    // Every holder released while the unload ran (SB-2): the release is counted against this acquire, so the model is
    // loaded again now that unloading has ended, and nothing stays held.
    if (this.holders.size === 0 && (this.suspended || this.pendingLoad || this.hasPausedLoad())) await this.releaseAll()
  }

  /** The first holder's unload: frees the GPU, then holds it for the holders that remain. */
  private unloadForHolders(): Promise<void> {
    return (async () => {
      // Auto-tune starts its probes with Manager.start, which runs no pre-start hook, so nothing would refuse its next
      // probe mid-render: the run is cancelled, as a model load or an engine stop cancels it (its next start is then
      // refused inside the load gate). Its probe is never the model to reload either: a run starts only with nothing
      // loaded, and ends with the engine stopped.
      const tuning = this.autoTune?.isRunning() ?? false
      if (tuning) this.autoTune?.cancel()
      const st = this.manager.status()
      this.cachedFile = null
      // 'stopping' too: a model swap stopping the previous model (gracefully, up to 8 s) is killed
      // now, and the incoming model's load is refused while we hold the GPU (freeComfyUIBeforeLoad).
      if (st.state === 'running' || st.state === 'starting' || st.state === 'stopping') {
        const opts = tuning ? null : this.manager.currentOpts()
        const suspending = !!opts && !this.suspended
        if (suspending) {
          this.suspended = opts
          this.suspendedLoad = false
        }
        // KV prompt-cache persistence (F-014): only a RUNNING engine has a real cache and a
        // reachable port to save it from. When eligible, try the CAPPED save BEFORE the
        // unload; whether it succeeds or not we then free VRAM immediately (the cap means
        // ComfyUI is never delayed past SAVE_CAP_MS). cachedFile gates the later restore.
        if (st.state === 'running' && opts) {
          const cfg = this.store.snapshot().comfyui
          if (cacheEligible(opts, cfg)) {
            const base = this.manager.target()
            if (base) {
              const filename = slotCacheKey(opts)
              const ok = await saveSlot({
                http: this.fetchImpl,
                base,
                dir: slotCacheDir(this.store.dir()),
                filename,
                capMs: SAVE_CAP_MS,
                ttlMs: TTL_MS,
                now: Date.now(),
              })
              this.cachedFile = ok ? filename : null
            }
          }
        }
        console.log('[comfy-guard] ComfyUI acquired the GPU — force-unloading the model.')
        // A load still starting is paused, not failed: it reports nothing, and release()'s reload of it reports. Marked
        // in the callback, which stopAndWait calls before its first await, not once the kill is over: a release()
        // landing during the kill takes `suspended` with the mark, so the reload it carries to the next release (it is
        // refused under this render) still reports.
        await this.manager.stopAndWait({
          force: true,
          onPausedLoad: () => {
            if (suspending && this.suspended === opts) this.suspendedLoad = true
          },
        })
      }
      // Not suspended for release(), by decision: a pool slot's model comes back only when the gateway
      // reloads it on demand, which takes auto-swap on and a caller allowed to load models. Otherwise
      // it stays unloaded after the render until the user loads it again.
      await this.stopPoolSlots?.()
      if (this.holders.size > 0) this.holdGpu(true)
    })()
  }

  /** ComfyUI's queue drained: unblock loads at once (before the first await), then start the load the render paused,
   *  else reload the model we unloaded for it. The promise settles once that reload has, and never rejects (a failed
   *  reload is logged). The release route does not wait for it: the gate node (v3+) holds its lock across the release
   *  call, and a prompt ComfyUI queues meanwhile (every "Run (Instant)" auto-queue iteration) waits for that lock on
   *  ComfyUI's server thread, so answering only after the LLM reloaded froze ComfyUI for up to the node's 10 s
   *  timeout, after which that prompt's acquire killed the reload anyway. */
  release(holder: GpuHolder = 'gateNode'): Promise<void> {
    this.clearLease(holder)
    this.lastSignalAt = Date.now()
    const removed = this.holders.delete(holder)
    // The last holder with something to load: releaseAll announces the change once its reload is under way.
    if (this.holders.size === 0 && this.acquiring === null && (this.held || this.suspended || this.pendingLoad)) return this.releaseAll()
    // Another holder still needs the GPU, or the unload is still running (its acquire reloads once it ends).
    if (removed) this.changed()
    return Promise.resolve()
  }

  /** The last holder is gone: unblock loads at once, then load the user's deferred load, else the paused one, else
   *  the model we unloaded. */
  private releaseAll(): Promise<void> {
    // Unblocked at once, but announced to the hold's followers only once the reload is under way: a request woken in
    // between found neither a hold nor a reload, and went on before the model was back.
    this.held = false
    emitInvalidation('status')
    const reloading = this.reloadForRelease()
    this.changed()
    return reloading
  }

  /** The load releaseAll starts: the user's deferred load, else the paused one or the model we unloaded (reload()). */
  private reloadForRelease(): Promise<void> {
    const deferred = this.pendingLoad
    this.pendingLoad = null
    if (deferred) {
      if (this.hasPausedLoad()) this.manager.clearError()
      this.suspended = null
      this.suspendedLoad = false
      this.cachedFile = null
      return this.reload(deferred, null, true)
    }
    const opts = this.suspended
    const report = this.suspendedLoad
    this.suspended = null
    this.suspendedLoad = false
    // Taken now, not read after the reload: an acquire landing during it saves the cache of the engine it stops, and
    // that file is the next release's to restore.
    const cachedFile = this.cachedFile
    this.cachedFile = null
    return this.reload(opts, cachedFile, report)
  }

  /** release()'s reload. A render that acquires while it runs (the route has already answered, so the next prompt's
   *  acquire can come at once) stops it as it stops any load: a reload already spawned is suspended and killed by
   *  acquire() itself. One not spawned yet (waiting for the load gate, or in the engine's preflight) gives that acquire
   *  nothing to suspend: it is refused, never spawned under the render, and stays the model to reload when that render
   *  ends. `report`: `opts` is a load the render stopped while it started, which reported nothing: its reload reports
   *  the outcome (once it settles; a reload paused again carries it to the next release). A model that was running
   *  when the render began was reported by its own load, so its reload is not reported again. */
  private async reload(opts: StartOpts | null, cachedFile: string | null, report: boolean): Promise<void> {
    const render = this.acquires
    let refused = false
    // The engine the reload starts on, set once it is known which load that is.
    let engine: Engine | undefined
    const refuse = () => {
      if (this.stopped) throw new Error('the daemon is stopping')
      refused = this.gpuClaimed()
      this.refuseLoadWhileHeld()
      // An engine update, delete or purge does not wait for a render (the model is already unloaded). A delete or
      // purge unregisters the engine, and so does an update that registers its new build under a new id (an official
      // llama.cpp backend); a purge and that update also delete its files. Starting the old opts then ran a binary that
      // no longer exists (engine_spawn_failed, ENOENT). The model stays unloaded instead, as an update leaves a running
      // model it stops; a paused load keeps this as its error. An update that keeps the id reloads the model: at the
      // same path (KoboldCpp, llamafile, the pip engines, TurboQuant or a re-upload whose layout is unchanged) as
      // before, and at a new one (a release engine's update, a zip re-upload or a TurboQuant release with a new
      // layout) on the binary the registry now names (see onEngineNow()). Refused here: an engine gone, one whose new
      // binary is missing, or one moved again after the reload picked it up.
      if (engine && this.engineLookup && this.engineLookup(engine.id)?.binPath !== engine.binPath) {
        throw new Error(engineGone(engine.name))
      }
    }
    // Checked inside the load gate and again right before the spawn. Between the two the start awaits its preflight
    // (vLLM and SGLang import uvloop first, about 1 s) and a port: an acquire landing there found the engine stopped,
    // and the reload then brought the LLM up under that render with nothing tracking it.
    const hooks = { beforeStart: async () => refuse(), beforeSpawn: refuse }
    // Under the gateway's swap lock, taken before the first await so no gateway load gets in first. Outside it, a
    // gateway request for this model while it loads found no running target: doLoad evicted the starting primary as
    // LRU and loaded the same model again (keep-N 1), or loaded a second copy into a pool slot (keep-N > 1). Now that
    // request waits for the reload and finds the model running. The KV restore runs after the lock is released.
    // `modelKey` is named by modelKeyReloading() from here until the start or restart settles.
    const underSwapLock = (modelKey: string | undefined, fn: () => Promise<void>): Promise<void> => {
      const mine = modelKey ? { modelKey } : null
      if (mine) {
        this.reloading = mine
        this.changed()
      }
      return (this.swapLock ? this.swapLock(fn) : fn()).finally(() => {
        if (mine && this.reloading === mine) {
          this.reloading = null
          this.changed()
        }
      })
    }
    // The Manager's load, restart and start record nothing as the model last loaded, so a gateway load the render
    // refused before its spawn, or killed while it started, left lastLoaded naming the model it replaced once loaded
    // here: the next daemon start's resume, an Engines Start that names no model and the CLI launcher's last-used pick
    // brought that one back. The router records it (and only its own load) once the model runs and no new render has
    // begun. Called under the swap lock, so no gateway load queued behind the reload records first.
    const reloaded = (o: StartOpts | null | undefined) => {
      const st = this.manager.status()
      if (o && this.acquires === render && st.state === 'running' && st.model?.key === o.model.key) {
        this.onReloaded?.(o.model.key, o.engine.id)
      }
    }
    // A model loads only on the engine the user selected (see isOnSelectedEngine()).
    const onSelectedEngine = (o: StartOpts | null | undefined): boolean => {
      if (!o || this.isOnSelectedEngine(o)) return true
      console.log(`[comfy-guard] ComfyUI released the GPU — not reloading ${o.model.name}: ${o.engine.name} is no longer the selected engine.`)
      return false
    }
    let paused = false
    try {
      // A load we refused mid-render (one that reached its start while we held the GPU, e.g. a swap whose old
      // model was still stopping, which acquire() kills without suspending) left the engine in 'error' saying
      // loading resumes when the queue finishes. Keep that promise. That load is the user's latest choice, so it
      // also wins over a model the render displaced. Manager.load recorded its opts before our hook threw, so
      // restart() retries exactly it. A KV cache saved on the way in belongs to the displaced model: not restored.
      paused = this.hasPausedLoad()
      if (paused) {
        const recorded = this.manager.restartOpts()
        if (!onSelectedEngine(recorded)) {
          this.manager.clearError()
          return
        }
        const resume = recorded && this.onEngineNow(recorded)
        engine = resume?.engine
        console.log('[comfy-guard] ComfyUI released the GPU — loading the model whose load it paused.')
        // restart() retries the opts Manager.load recorded; on an engine that moved, those opts load on its new binary.
        await underSwapLock(resume?.model.key, async () => {
          await (resume && resume !== recorded ? this.manager.load(resume, hooks) : this.manager.restart(hooks))
          reloaded(resume)
        })
      } else if (opts) {
        if (!onSelectedEngine(opts)) return
        // A refusal below keeps `opts` for the next release, which looks the engine up again.
        const start = this.onEngineNow(opts)
        engine = start.engine
        console.log('[comfy-guard] ComfyUI released the GPU — reloading the previous model.')
        await underSwapLock(start.model.key, async () => {
          await this.manager.start(start, hooks, report)
          reloaded(start)
        })
        // KV prompt-cache persistence (F-014): if we saved a cache on the way in, restore it
        // now — but only once the reloaded engine is actually ready (the slot endpoint needs
        // the model loaded). Poll readiness up to a generous timeout; a stall or an 'error'
        // state simply skips the restore (the prefix re-prefills normally), as does a new render. Non-fatal.
        // A cache saved from the old build of a moved engine names its version, so a new build's is not restored.
        if (cachedFile) {
          await this.restoreAfterReady(start, cachedFile, render)
        }
      }
    } catch (e) {
      if (!refused) {
        console.warn(`[comfy-guard] reload after ComfyUI failed: ${e instanceof Error ? e.message : e}`)
        return
      }
      // Refused by a new render. A paused load: Manager.load stored the same refusal as the engine's error, so that
      // render's release resumes it. A reload: that render's acquire found nothing running to suspend, so this model is
      // the one its release reloads, unless that acquire suspended a model loaded since (the user's newer choice).
      if (!paused && opts && !this.suspended) {
        this.suspended = opts
        this.suspendedLoad = report
        this.cachedFile = cachedFile
      }
    }
  }

  /** `o` on its engine as the registry has it now, when an update or a zip re-upload during the render kept the
   *  engine's id but moved its binary to another path that exists (a release engine's new build folder, a TurboQuant
   *  release whose archive puts llama-server elsewhere, which Registry.repairBinPath records). Starting `o` as it was
   *  ran the old, deleted binary, so reload() refused it and the model stayed unloaded after the render, while an
   *  update at the same path was reloaded. Otherwise `o` itself: refuse() then refuses an engine gone or moved to a
   *  missing binary, and lets one at the same path start. */
  private onEngineNow(o: StartOpts): StartOpts {
    const now = this.engineLookup?.(o.engine.id)
    if (!now || now.binPath === o.engine.binPath || !existsSync(now.binPath)) return o
    return { ...o, engine: now }
  }

  /** A routine's restore of the model its swap displaced (`opts`, routines/model-swap.ts through
   *  ModelRouter.reloadAfterRender), refused because a render holds the GPU. That render's acquire unloaded the
   *  routine's model (`routineModelKey`) and keeps it for release() to reload, and nothing else brings the user's
   *  model back once the routine is over: release() reloads `opts` instead. Also when the render unloaded nothing (the
   *  routine's model had stopped by then): the restore would have loaded `opts` had no render been running. A load the
   *  render paused that names the routine's model is the routine's own swap, which the render refused, so the routine
   *  never ran: it is dropped, and release() reloads `opts` in its place. Left alone when release() has the user's own
   *  choice to load: another load the render paused, or another model it unloaded. Returns whether release() now
   *  reloads `opts`. */
  reloadOnReleaseInstead(routineModelKey: string, opts: StartOpts): boolean {
    // Held, not just claimed: an acquire still running may yet suspend a model, and writes cachedFile when its save ends.
    if (!this.isBlocked()) return false
    if (this.hasPausedLoad()) {
      // The render's acquire landed while that swap was stopping the user's model or waiting on the reverse gate's
      // /free call, after the user's model was gone. Resumed, release() loaded the routine's model, which nothing uses
      // now, and the user's stayed unloaded. clearError leaves the primary 'stopped', as an acquire that found nothing
      // to unload does.
      if (this.manager.restartOpts()?.model.key !== routineModelKey) return false
      this.manager.clearError()
    }
    if (this.suspended && this.suspended.model.key !== routineModelKey) return false
    this.suspended = opts
    this.suspendedLoad = false // the displaced model ran before the routine: its load reported
    this.cachedFile = null // a KV cache saved on the way in is the routine model's
    return true
  }

  /** Whether release() may load `o`: a model loads only on the engine the user selected (registry.engineForModel).
   *  The render leaves the primary stopped, so the Engines screen lets the user select another engine meanwhile, and
   *  the reload then brought the model back on the one they had just left. It stays unloaded instead, as the switch
   *  leaves a stopped primary; a paused load's refusal is cleared with it. Only an engine still selected reloads. A
   *  Disable or Delete of the selected engine during the render leaves none selected (Registry.remove), and every load
   *  then refuses until the user picks one (but a Laya model's, which never takes the primary): so does this one,
   *  which an empty selection used to let through (a model on an engine still registered came back with no engine
   *  selected; on the removed one, refuse() stopped it). */
  private isOnSelectedEngine(o: StartOpts): boolean {
    return this.store.snapshot().activeEngineId === o.engine.id
  }

  /** The primary is in 'error' with our pre-start hook's refusal: release() resumes that load. */
  private hasPausedLoad(): boolean {
    const st = this.manager.status()
    return st.state === 'error' && st.err?.message === LOAD_PAUSED
  }

  /** Key of the model release() loads when this render ends, as release() decides it: the load it paused, else the
   *  model it unloaded. null when it loads none (also when the user has selected another engine than that model's
   *  since, or removed the selected one, which release() then leaves unloaded), or no render claims the GPU. The
   *  gateway uses it to tell a caller that may not load models whether waiting brings its model up, and the router
   *  whether a refused restore is brought back. */
  modelKeyLoadedOnRelease(): string | null {
    if (!this.gpuClaimed()) return null
    const loads = this.hasPausedLoad() ? this.manager.restartOpts() : this.suspended
    return loads && this.isOnSelectedEngine(loads) ? loads.model.key : null
  }

  /** Key of the model release()'s reload is loading right now (the model the render unloaded, or the load it paused),
   *  from the release until that start or restart settles; else null. Until the engine spawns (the reload waits for the
   *  swap lock and the load gate, then a vLLM or SGLang preflight) the primary is 'stopped', or in 'error' with the
   *  paused load's refusal, and no render claims the GPU: the gateway learns from this that the model is on its way. */
  modelKeyReloading(): string | null {
    return this.reloading?.modelKey ?? null
  }

  /** Wait for the just-reloaded engine (`opts`) to reach 'running', then restore the saved KV cache
   *  (F-014), if the model running then is the one it was saved from. Bounded poll: ends on 'error' or once
   *  RESTORE_WAIT_MS (just over the manager's 120s readiness window) have passed, or once `render` is no longer the
   *  latest acquire. The restore itself is non-fatal — any failure leaves the prefix to re-prefill normally. Every
   *  ending that skips the restore but a new render's writes one warn line saying why, never naming the model
   *  (error surfacing ERRS-C-001). */
  private async restoreAfterReady(opts: StartOpts, filename: string, render: number): Promise<void> {
    const deadline = Date.now() + RESTORE_WAIT_MS
    for (;;) {
      if (this.acquires !== render) {
        // A new render acquired meanwhile and stopped the engine. Its acquire saved the cache itself if the engine was
        // up; one that caught it still starting saved none, and this file, never restored, stays the one its release
        // restores. Dropped, the cache was gone for good, and an auto-queued prompt usually catches the reload
        // starting. (An acquire still saving overwrites this with its own result.)
        if (this.suspended === opts && this.cachedFile === null) this.cachedFile = filename
        return
      }
      if (Date.now() > deadline) return skipRestore('the model was not ready in time')
      const state = this.manager.status().state
      if (state === 'running') break
      if (state === 'error') return skipRestore('the engine failed')
      // Woken just past the deadline too, so a model not running by then is not restored into later.
      await this.sleep(Math.min(RESTORE_POLL_MS, deadline + 1 - Date.now()))
    }
    // Only into the model it was saved from (the file is named by slotCacheKey: model path, launch args, engine
    // version). The reload's start can end with that model not running (ejected while it loaded, or a swap took the
    // primary), and the poll above then restored the cache into whatever model was running next.
    const running = this.manager.currentOpts()
    if (!running || slotCacheKey(running) !== filename) return skipRestore('a different model is running')
    const base = this.manager.target()
    if (!base) return skipRestore('the engine address is unknown')
    await restoreSlot({ http: this.fetchImpl, base, dir: slotCacheDir(this.store.dir()), filename, model: opts.model.name })
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms))
  }

  /** The pre-start hook the model-load paths run inside the global load gate (Manager.load's
   *  beforeStart): the reverse gate below, bracketed by a refusal while ComfyUI holds the GPU.
   *  Auto-tune's probes do not run it (the bench route awaits it once, before the run): acquire()
   *  cancels a running auto-tune instead.
   *  The routes check isBlocked() before queuing a load, but a load that then waited for the gate
   *  (a swap stopping the previous model) or for the /free call (up to 10 s) can meet an acquire
   *  that arrived meanwhile — it must not spawn mid-render. The throw becomes the load's error. */
  async freeComfyUIBeforeLoad(): Promise<void> {
    this.refuseLoadWhileHeld()
    await this.requestComfyUIFree()
    this.refuseLoadWhileHeld()
  }

  /** The refusal itself, also the pre-spawn check (Manager's beforeSpawn hook) for a load that ran
   *  freeComfyUIBeforeLoad first: after that hook a vLLM or SGLang start still awaits its preflight (about 1 s) and a
   *  port, and a render acquiring there finds no engine to stop. Throws while a render claims the GPU. */
  refuseLoadWhileHeld(): void {
    if (this.gpuClaimed()) {
      throw new LoadPausedError(LOAD_PAUSED)
    }
  }

  /** True from the moment an acquire begins until release. isBlocked() turns true only once the acquire has freed
   *  VRAM; a load that comes up in between (the gateway's pool slots) must not serve during the render either. */
  gpuClaimed(): boolean {
    return (this.held || this.acquiring !== null || this.holders.size > 0) && this.holdCounts()
  }

  /** REVERSE gate (F-011): TurboLLM is about to load a model — ask ComfyUI to drop its
   *  VRAM first by calling its native `POST {url}/free`. Symmetric counterpart of the
   *  forward acquire/release gate. The model-load entry points (the HTTP load route,
   *  the startup auto-load, a gateway swap) await this before their engine starts, and
   *  the bench route once before an auto-tune run (not before each of its probes).
   *
   *  Fires ONLY when ComfyUI is idle from our side (`!held`): if WE currently hold the
   *  GPU for ComfyUI a render is in flight, and the forward block already kept this load
   *  out — never interrupt that render. Any failure (ComfyUI down, connection refused,
   *  timeout, non-2xx) is NON-FATAL: we log a warning and return so the load proceeds,
   *  exactly as the gate node treats an unreachable TurboLLM. Concurrent calls (rapid
   *  LLM↔image alternation) collapse onto one in-flight POST so we never double-free. */
  private async requestComfyUIFree(): Promise<void> {
    const cfg = this.store.snapshot().comfyui
    if (!cfg.enabled || !cfg.reverseGate || !cfg.url || this.gpuClaimed()) return
    if (this.freeing !== null) return this.freeing
    this.freeing = (async () => {
      const url = `${cfg.url.replace(/\/+$/, '')}/free`
      try {
        const res = await this.fetchImpl(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ unload_models: true, free_memory: true }),
          signal: AbortSignal.timeout(FREE_TIMEOUT_MS),
        })
        if (res.ok) {
          console.log('[comfy-guard] freed ComfyUI VRAM before model load.')
        } else {
          console.warn(`[comfy-guard] ComfyUI /free returned ${res.status} — loading anyway.`)
        }
      } catch (e) {
        // TypeError (fetch failed / ECONNREFUSED) = ComfyUI simply not running — silent.
        if (!(e instanceof TypeError)) {
          console.warn(`[comfy-guard] unexpected error calling ComfyUI /free (${e instanceof Error ? e.message : e}) — loading anyway.`)
        }
      }
    })()
    try {
      await this.freeing
    } finally {
      this.freeing = null
    }
  }

  snapshot(): ComfyStatus {
    const cfg = this.store.snapshot().comfyui
    return {
      enabled: cfg.enabled,
      installed: !!cfg.gatePath,
      held: this.isBlocked(),
      blocked: this.isBlocked(),
      suspendedModelKey: this.suspended?.model.key ?? null,
      lastSignalAgoMs: this.lastSignalAt ? Date.now() - this.lastSignalAt : null,
      holders: this.holderList(),
    }
  }

  /** Stop the lease timer (daemon shutdown/restart) so a backstop can't fire mid-teardown. */
  stop(): void {
    this.stopped = true
    for (const holder of [...this.leases.keys()]) this.clearLease(holder)
  }

  private armLease(holder: GpuHolder): void {
    this.clearLease(holder)
    const timer = setTimeout(() => {
      console.warn(`[comfy-guard] no ${holder} signal before lease expiry — auto-releasing (assuming it exited).`)
      this.release(holder).catch((e: unknown) => console.warn(`[comfy-guard] lease release failed: ${String(e)}`))
    }, this.leaseMs)
    timer.unref?.()
    this.leases.set(holder, timer)
  }

  private clearLease(holder: GpuHolder): void {
    const timer = this.leases.get(holder)
    if (timer) clearTimeout(timer)
    this.leases.delete(holder)
  }
}
