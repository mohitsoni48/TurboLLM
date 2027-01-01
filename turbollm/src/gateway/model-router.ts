// Gateway intelligence (v0.6.0): auto model-swap and keep-N pool.
// When a /v1/* request includes a `model` field, the router resolves it against
// the local model library and loads (or swaps to) that model automatically.
// Inspired by llama-swap; operates on the existing Manager + Scanner primitives.
import { join } from 'node:path'
import { Manager, type StartOpts } from '../engines/manager'
import type { ConfigStore, Engine, LastLoaded } from '../config/config'
import type { Registry } from '../engines/registry'
import type { Scanner, ModelEntry } from '../models/scanner'
import type { ComfyGuard } from '../engines/comfy-guard'
import { placeOnFreeVram, type LoadProfile } from '../models/profile'
import { planOffload } from '../models/offload'
import { EMBEDDINGS_UNAVAILABLE, engineHoldsOneModel, engineWithholdsEmbeddings, manualLoadRefusal, modelIncompatibility, refusedOnEveryEngine, draftRefusal, type Incompatibility } from '../engines/compat'
import { engineForModel } from '../engines/registry'
import { buildStartOpts, gpuBlockUserSet } from '../engines/start-opts'
import { getSysInfo, type SysInfo } from '../sysinfo/sysinfo'
import { type GpuUse, readGpuUse } from './gpu-use'
import { parseRemoteId } from '../link/model-id'
import type { RemoteCatalog } from '../link/remote-catalog'
import { modelLoadsRefused } from '../auth'

/** Appended to an automatic load's refusal of a model the selected engine is not expected to run: with Settings showing
 *  every engine's models, every load starts such a model on the selected engine (ModelRouter.loadRefusal). Not to a
 *  refusal of a model no engine the user can select runs (compat.ts refusedOnEveryEngine: a Laya model, a ggmlc GGUF),
 *  which turning the setting on cannot make load. */
export const AUTOMATIC_LOAD_HINT =
  'Automatic loads start it there only with Settings → Models & loading → "Show models for every engine" on.'

/** loadExplicit's options. `restoreAfter`: the load is a routine's restore of the model its swap displaced (routines/
 *  model-swap.ts, cli-routine.ts, cli-interactive-runner.ts), and this is that swap's own result. A restore that finds
 *  its model still running undoes the swap's record of the model last loaded (see ModelRouter.undoSwapRecord).
 *  `runningOnly`: take only doLoad's fast paths, which stop nothing; a model that is not running is refused, not
 *  loaded. For a routine's restore that could not take the GenerationGate back (model-swap.ts): with keep-N 2 or more
 *  the user's model keeps its slot unless the swap evicted it as the one used least recently, and that restore still
 *  undoes the swap's record.
 *  `manual`: the user asked for this load by hand (startEngine's side models: an embedding or Laya model's Load). It
 *  starts on the selected engine even when that engine is not expected to run the model, and fails with the engine's
 *  own error, as startEngine's chat-model load does (compat.ts manualLoadRefusal). Every other load (route(), a
 *  routine's swap and restore, the boot resume) is refused for such a model before anything is unloaded, unless
 *  Settings shows every engine's models (showAllEngineModels): then each one is started as a manual load is. */
export interface LoadExplicitOpts {
  /** The caller holds one slot of the primary's gate itself (a routine's swap and restore, routines/execute.ts):
   *  eviction does not count that hold as a request on the primary, or keep-N 1 refused every routine swap. */
  holdsGate?: true
  restoreAfter?: RouteResult
  runningOnly?: boolean
  manual?: true
}

export type RouteResult =
  | {
      target: string
      /** Present only for a Turbo Link remote model. The gateway uses this to build the
       *  upstream URL and to present the LINK token instead of the caller's credential.
       *  Absent = an ordinary local engine target, unchanged. */
      remote?: { linkId: string; baseUrl: string; token: string; modelKey: string; noLoad?: true }
      /** The engine serving `target` when it is an extra pool slot, read from that slot's manager: a slot keeps the
       *  engine it was loaded on, whatever the primary runs. The gateway shapes the outbound request (model alias or path,
       *  token-limit key) and labels the reply from these; absent (the primary, remote) it reads the primary, as before. */
      engineKind?: string
      modelPath?: string
      modelName?: string
      /** The pool slot's own Manager when `target` is an extra pool slot; absent for the primary (and remote), which
       *  the gateway reads as `d.manager`, as above. The request's generation count, stats, live progress and gate
       *  belong to the engine that runs it (scalability review 1.1, 1.5): counted on the primary, a generating pool
       *  slot read as idle to its own idle-TTL watchdog, which could stop it mid-stream, and evictChatLru could not
       *  tell it was busy. */
      manager?: Manager
      /** Set on a loadExplicit() result whose load recorded its model as config.lastLoaded: the value that record
       *  replaced and the one it wrote. A routine's restore hands its swap's result back (LoadExplicitOpts.restoreAfter)
       *  to undo that record. Absent: a fast path, a Laya model, an embedding model in a pool slot, a route() load. */
      lastLoaded?: { replaced: LastLoaded; recorded: LastLoaded }
    }
  | {
      status: 503
      message: string
      /** A retry cannot help this caller: its token may not load models and nothing is bringing the model up, the
       *  active engine cannot run the model, its link needs re-pairing or an update, or the retry would re-run a load
       *  that just failed or was cancelled (evicting what is loaded each time). The gateway tells clients not to retry
       *  these. Absent, the refusal may clear by itself (a load in progress, ComfyUI's queue, a link still connecting)
       *  or costs nothing to repeat, so the client's own retry policy applies. */
      permanent?: true
      /** Why a retryable refusal will clear, for a caller that acts on it rather than relaying it (a routine skips a
       *  busy engine instead of failing): 'busy', every engine it could unload is generating; 'autotune', a tune is
       *  running. Absent: any other refusal (a ComfyUI render's is still known by its message, as it always was). */
      reason?: RetryReason
    }

export type RetryReason = 'busy' | 'autotune'

interface PoolSlot {
  manager: Manager
  modelKey: string
  lastUsedMs: number
}

/** What the router reads of an engine's GenerationGate. Structural, so this module never imports the gate's. */
interface GateLoad {
  stats(): { inFlight: number; queued: number }
}

/** An occupied engine keep-N eviction may stop. `modelKey`: the pool slot's, absent for the primary. `side`: it runs
 *  an embedding or Laya model, which takes no chat slot. */
interface EvictionCandidate {
  manager: Manager
  lastUsedMs: number
  modelKey?: string
  side: boolean
}

const UNLOADED_WHILE_LOADING = 'The model was unloaded while it was loading.'

/** doLoad's answer while the GPU is held for a render (the generation queue or the ComfyUI gate node). route() and
 *  routeTo() hold the request until the hold ends and route it again (MGEN-C-031); loadExplicit's callers read it as
 *  the retryable refusal it was. Compared by identity. */
const HELD_FOR_GPU: RouteResult = { status: 503, message: 'ComfyUI is rendering — model swap paused until its queue finishes.' }

/** A Laya load that has begun and not yet settled (ADR-443). `cancelled` is set by an eject while it loads. */
interface LayaLoad {
  manager: Manager
  modelKey: string
  startedMs: number
  cancelled: boolean
}

/** One loaded (or loading / unloading) model across the pool, as `aliveSlots()` reports it. */
export interface AliveSlot {
  modelKey: string
  state: 'running' | 'starting' | 'stopping'
  primary: boolean
  lastUsedMs: number
}

/** Auto-swap gateway: resolves the `model` field in API requests and loads the
 *  requested model when it isn't already running. Supports a keep-N pool so
 *  frequently-used models can stay loaded simultaneously (VRAM permitting). */
export class ModelRouter {
  /** Extra pool slots beyond the primary manager. Only populated when keepN > 1. */
  private extraSlots = new Map<string, PoolSlot>()
  /** Laya loads in flight, by model key. Separate from extraSlots on purpose: a slot is registered only once its
   *  load has succeeded, so a request can never be routed to a manager that is still loading. */
  private layaLoads = new Map<string, LayaLoad>()
  /** The model doLoad is loading right now (one at a time: it runs under the swap lock). A pool slot's load is
   *  otherwise visible nowhere until it has succeeded. */
  private loadingKey: string | undefined
  /** The pool-slot manager that load runs in, and the engine it loads on (unset for a load into the primary). It is in
   *  no extraSlots entry until it has loaded, yet it already holds VRAM, so poolEngineIds and stopPoolSlotsOnEngine (a
   *  ComfyUI render's pool stopper, an engine update) count it too: on that engine, and, while it still runs or stops
   *  the LRU model it evicted (until Manager.load gets the load gate and that model has exited), on that model's. */
  private loadingSlot: { manager: Manager; engineId: string } | undefined
  /** Pool-slot managers dropped from extraSlots (dropSlot) while their engine may still exit: tracked nowhere else, yet
   *  the process keeps its VRAM and its engine's files until it is gone (a graceful stop, on Windows a full 8 s).
   *  Exited ones are pruned on every drop and every pool read, so it holds at most the slots that were still exiting
   *  at the last of those. */
  private stoppingSlots = new Set<Manager>()
  /** Last-used timestamp for the primary manager slot (for LRU eviction). */
  private primaryLastUsed = 0
  /** The gateway load (route(), routeTo()) into the primary that a ComfyUI render refused before its spawn or killed
   *  while it started: that render's release() loads it on the Manager (ComfyGuard.reload), and reloadedAfterRender
   *  records it then. Cleared by the next load into the primary through loadInto, and by a manual Load
   *  (recordManualLoad). */
  private pausedGatewayLoad: string | undefined
  /** Promise chain that serialises swap operations so concurrent requests for
   *  different models queue rather than race. */
  private swapChain: Promise<void> = Promise.resolve()
  /** Auto-tune (BenchRunner), set in cli.ts by setAutoTune. Absent: nothing is tuning. */
  private autoTune?: { isRunning(): boolean }
  /** Each engine's GenerationGate (EngineGates, via Deps.gateFor), set in cli.ts by setGates. Absent: no gates. */
  private gateFor?: (engine: Manager) => GateLoad
  /** Requests held while the GPU is held, woken by gpuHoldChanged() to look again. */
  private readonly heldRequests = new Set<() => void>()

  constructor(
    private store: ConfigStore,
    private registry: Registry,
    private manager: Manager,
    private scanner: Scanner,
    private comfy: ComfyGuard | undefined,
    /** Turbo Link peer catalog (ADR-376). Optional and TRAILING so every pre-Turbo-Link
     *  construction site keeps compiling unchanged; when absent, `route()` behaves
     *  exactly as it did before — there are no links, so nothing can be remote. */
    private catalog?: RemoteCatalog,
    /** Builds the Manager for a new pool slot; a parameter only so a test can watch what it loads. */
    private newSlotManager: () => Manager = () => new Manager(store, { poolSlot: true }),
    /** The cards' current use, read right before a default-profile pool-slot load (placeOnFreeVram); a parameter only so
     *  a test can fake the reading. Null: unreadable, or not trustworthy for this engine (gpu-use.ts). `fresh`: not the
     *  cached reading. */
    private gpuUse: (engine: Engine, fresh?: boolean) => Promise<GpuUse | null> = (engine, fresh) => readGpuUse(engine, join(store.dir(), 'engines', 'build'), fresh),
    /** The machine's hardware, for the profiles a load is built from; a parameter only so a test can fake the cards. */
    private sysInfo: () => SysInfo = getSysInfo,
  ) {}

  /** Wire auto-tune, which doLoad waits for: between two probes the primary reads 'stopped', so a load took it and the
   *  next probe's start failed, scored as a crash, and one into a pool slot added its VRAM to the probe's reading
   *  (scalability review 1.7). A setter, as ComfyGuard's are: BenchRunner is built before the router, and neither
   *  module imports the other. */
  setAutoTune(autoTune: { isRunning(): boolean }): void {
    this.autoTune = autoTune
  }

  /** Wire the per-engine gates, which isGenerating reads: a request queued on, or holding, an engine's gate has not
   *  reached generationStart yet, so without them eviction read that engine as idle, reused its Manager for another
   *  model, and the gate then released its waiters onto a stale target (review M2). A setter, as setAutoTune is. */
  setGates(gateFor: (engine: Manager) => GateLoad): void {
    this.gateFor = gateFor
  }

  /** The GPU hold changed (ComfyGuard.onChange, wired at boot): every held request looks again. */
  gpuHoldChanged(): void {
    const waiting = [...this.heldRequests]
    this.heldRequests.clear()
    for (const wake of waiting) wake()
  }

  /** Resolves once no holder claims the GPU (MGEN-C-031): no time limit, as the spec has it. */
  private async whileGpuHeld(): Promise<void> {
    while (this.gpuHeld()) {
      await new Promise<void>((resolve) => this.heldRequests.add(resolve))
    }
  }

  /** The GPU is held for a render, or an acquire is still unloading for one. */
  private gpuHeld(): boolean {
    return this.comfy ? this.comfy.isBlocked() || this.comfy.gpuClaimed() : false
  }

  /** As gpuHeld, or the guard is loading the swapped-out model back (ComfyGuard.waitsForGpu): a request answered by
   *  whatever the primary serves waits through the reload too, not only the hold (SB-22, SB-25). */
  private primaryAway(): boolean {
    return this.comfy ? this.comfy.isBlocked() || this.comfy.waitsForGpu() : false
  }

  /** A load under the swap lock that, while the GPU is held, waits for the hold to end and runs again: held, not
   *  refused (MGEN-C-031). */
  private async loadWhenFree(entry: ModelEntry): Promise<RouteResult> {
    for (;;) {
      const result = await this.withSwapLock(() => this.doLoad(entry))
      if (result !== HELD_FOR_GPU) return result
      await this.whileGpuHeld()
    }
  }

  /** Route a request to the correct model target URL.
   *  - If autoSwap is off: returns whatever the primary manager has loaded, except that an embeddings request
   *    (`request.embeddings`) naming a model already running in a pool slot gets that slot.
   *  - If the requested model is already loaded: returns its target immediately.
   *  - Otherwise: loads the model (swapping / evicting LRU as needed) and waits. */
  async route(requestedModel: string, request?: { embeddings?: boolean }): Promise<RouteResult> {
    const cfg = this.store.read()

    // Turbo Link (ADR-376). A qualified `<machine>/<model>` id is resolved here and
    // NOWHERE ELSE, and it must FAIL LOUDLY rather than degrade to a local model.
    //
    // Two pieces of deliberately-helpful existing behaviour make this critical:
    //   1. the autoSwap-off early return below hands back whatever is loaded, and
    //   2. resolveEntry ends in a SUBSTRING match, then route() falls back to the loaded
    //      model for anything unresolved, "so unrecognised aliases don't break clients".
    // Composed, an offline peer would be silently answered by a local model with the
    // wrong weights and no error. So: once an id parses as qualified AND names a known
    // machine, every failure path from here is a 503. It never falls through.
    //
    // This sits at the VERY TOP of route(), above the autoSwap early return, because
    // that return never reaches resolveRemote — with auto-swap off the whole guard would
    // otherwise be bypassed, which is the single most dangerous configuration.
    const remote = this.resolveRemote(requestedModel)
    if (remote) return remote

    // Auto-swap disabled or no model requested → fall back to current loaded model.
    if (!cfg.gateway.autoSwap || !requestedModel.trim()) {
      const named = this.runningWithoutSwap(requestedModel, request)
      const alive = named && this.routeResolved(named)
      if (alive) return alive
      return this.primaryOrHeld(requestedModel, request, 'No model loaded. Load one in TurboLLM.')
    }

    const entry = this.resolveEntry(requestedModel)
    if (!entry) {
      // Unknown model — fall back gracefully so unrecognised aliases don't break clients.
      return this.primaryOrHeld(requestedModel, request, `No model matching '${requestedModel}' found. Add one in TurboLLM.`)
    }

    const alive = this.routeResolved(entry)
    if (alive) return alive
    if (modelLoadsRefused()) return this.notLoadedForCaller(entry)

    // Need to load / swap. Serialise so concurrent requests for different models
    // queue rather than racing to start/stop the same engine simultaneously. Held while the GPU is held.
    return this.loadWhenFree(entry)
  }

  /** What the primary serves; while it is swapped out for a render (or being loaded back), the request waits for it
   *  and is routed again (MGEN-C-031, SB-22, SB-25); with nothing loaded and no hold, `refusal`. */
  private async primaryOrHeld(requestedModel: string, request: { embeddings?: boolean } | undefined, refusal: string): Promise<RouteResult> {
    const t = this.manager.target()
    if (t) return { target: t }
    if (!this.primaryAway()) return { status: 503, message: refusal }
    while (this.primaryAway()) await new Promise<void>((resolve) => this.heldRequests.add(resolve))
    return this.route(requestedModel, request)
  }

  /** Route to exactly `entry` — never to a different model (ADR-434). Unlike
   *  route(), an entry that isn't alive is never answered by whatever the primary holds: with
   *  auto-swap on it is loaded (the same serialised doLoad route() uses); with it off, a 503. */
  async routeTo(entry: ModelEntry): Promise<RouteResult> {
    const alive = this.routeResolved(entry)
    if (alive) return alive
    if (!this.store.read().gateway.autoSwap) {
      return { status: 503, message: `'${entry.name}' is not loaded. Load it from Models, or turn on auto-swap.` }
    }
    if (modelLoadsRefused()) return this.notLoadedForCaller(entry)
    return this.loadWhenFree(entry)
  }

  /** The local entry `requested` names — exact key → claude- alias of a key → exact name → ci name → substring.
   *  No remote, no fallback. */
  resolveLocal(requested: string): ModelEntry | undefined {
    return this.resolveEntry(requested)
  }

  /** Which local entry route(requested, request) would hit, WITHOUT loading anything. Mirrors route():
   *  remote id → undefined; auto-swap off or no model named → the primary's entry (with auto-swap off, an
   *  embeddings request naming a running model → that entry); resolved → that entry; unresolved → the primary's
   *  entry. */
  targetEntry(requested: string, request?: { embeddings?: boolean }): ModelEntry | undefined {
    if (this.resolveRemote(requested)) return undefined
    if (!this.store.read().gateway.autoSwap || !requested.trim()) {
      return this.runningWithoutSwap(requested, request) ?? this.primaryEntry()
    }
    return this.resolveEntry(requested) ?? this.primaryEntry()
  }

  /** With auto-swap off, the model an embeddings request names, when it is running (in the primary or a pool slot).
   *  An embedding model loads into a pool slot of its own whenever a chat model holds the primary (doLoad's
   *  needsNewSlot: only a stopped or failed primary takes it; a manual Load goes through loadExplicit), so answering an
   *  embeddings request from the primary sent it to the chat engine, which was never started with --embeddings and
   *  answers 501. Auto-swap off means no request loads a model; one already running still serves what names it. Only
   *  embeddings: a chat request keeps getting the primary, as the user chose with auto-swap off, even when its name
   *  (resolveEntry ends in a substring match) would match a model in a pool slot. */
  private runningWithoutSwap(requested: string, request?: { embeddings?: boolean }): ModelEntry | undefined {
    if (!request?.embeddings || !requested.trim()) return undefined
    const entry = this.resolveEntry(requested)
    if (!entry) return undefined
    const ms = this.manager.status()
    if (ms.state === 'running' && ms.model && this.keysMatch(ms.model.key, entry)) return entry
    return this.extraSlots.get(entry.key)?.manager.status().state === 'running' ? entry : undefined
  }

  /** Every alive slot (running | starting | stopping), primary first. */
  aliveSlots(): AliveSlot[] {
    const slots: AliveSlot[] = []
    const ms = this.manager.status()
    if (this.isOccupied(ms.state) && ms.model) {
      slots.push({ modelKey: ms.model.key, state: ms.state, primary: true, lastUsedMs: this.primaryLastUsed })
    }
    for (const slot of this.extraSlots.values()) {
      const state = slot.manager.status().state
      if (this.isOccupied(state)) slots.push({ modelKey: slot.modelKey, state, primary: false, lastUsedMs: slot.lastUsedMs })
    }
    for (const load of this.layaLoads.values()) {
      slots.push({ modelKey: load.modelKey, state: load.cancelled ? 'stopping' : 'starting', primary: false, lastUsedMs: load.startedMs })
    }
    return slots
  }

  /** The engine log of every alive pool slot (never the primary), for GET /api/v1/engine/logs?model=. The key is the
   *  only thing a caller names; the path comes from the slot's own manager. */
  slotLogs(): { modelKey: string; logPath: string }[] {
    const logs: { modelKey: string; logPath: string }[] = []
    for (const slot of this.extraSlots.values()) {
      const logPath = slot.manager.logPath()
      if (this.isOccupied(slot.manager.status().state) && logPath) logs.push({ modelKey: slot.modelKey, logPath })
    }
    for (const load of this.layaLoads.values()) {
      const logPath = load.manager.logPath()
      if (logPath) logs.push({ modelKey: load.modelKey, logPath })
    }
    return logs
  }

  /** How many models are loaded beside the primary (GET /api/v1/status's `poolModels`): the alive pool slots, and a
   *  load in flight into a pool slot (loadingSlot), which aliveSlots() leaves out (a slot is registered only once it
   *  has loaded). That load counts for its whole length, whatever its manager reads: a new slot's reads 'stopped'
   *  while the load waits for the load gate. A Laya load is in aliveSlots() already, so it counts once. The Android
   *  app keeps its service while this is above zero: with notifications off it stopped (and its process could be
   *  killed) under an embedding model still loading after the chat model beside it was ejected, since /api/v1/activity
   *  covers only the primary's load. */
  poolModelCount(): number {
    const alive = this.aliveSlots().filter((s) => !s.primary).length
    const loading = this.loadingSlot !== undefined && !(this.loadingKey !== undefined && this.layaLoads.has(this.loadingKey))
    return alive + (loading ? 1 : 0)
  }

  /** Load `modelKey` unconditionally — used by a Routine's pinned-model swap (spec 20 §5), which
   *  is an explicit per-routine decision made once at creation time and must NOT be silently
   *  skipped just because the user's own, unrelated chat auto-swap preference
   *  (`cfg.gateway.autoSwap`) happens to be off. Reuses every other piece of route()'s machinery
   *  — LRU eviction, keepN pool, ComfyUI guard, swap serialization — by delegating straight to
   *  the same withSwapLock()/doLoad() route() itself calls; only the autoSwap early-return is
   *  skipped. Callers are responsible for their OWN idle-vs-busy decision before calling this
   *  (see routines/model-swap.ts) — this method has no opinion on whether now is a safe time to
   *  swap, only on HOW to swap once that's decided. `opts.restoreAfter`: a routine's restore of the model its swap
   *  displaced (see undoSwapRecord). */
  async loadExplicit(modelKey: string, overrides?: Partial<LoadProfile>, opts: LoadExplicitOpts = {}): Promise<RouteResult> {
    // Same invariant-5 guard as route(): a routine pinned to `<machine>/<model>` must
    // never be satisfied by resolveEntry's substring match against a LOCAL model.
    const remote = this.resolveRemote(modelKey)
    if (remote) return remote
    const entry = this.resolveEntry(modelKey)
    if (!entry) return { status: 503, message: `No model matching '${modelKey}' found. Add one in TurboLLM.` }
    return this.withSwapLock(async () => {
      const result = await this.doLoad(entry, overrides, opts)
      // A restore refused while a ComfyUI render holds the GPU, when that render's release() brings this model back
      // itself: the render unloaded it (keep-N 2 or more: the user's model in the primary, and the routine's pool slot
      // stopped) or paused this restore's own load. release() starts it on the Manager, which records nothing, so the
      // model last loaded kept naming the routine's. The swap's record is undone as for a restore that finds its model
      // running. A refused restore the render does not bring back is reloadAfterRender's, which the restores call next.
      if (opts.restoreAfter && 'status' in result && this.comfy?.modelKeyLoadedOnRelease() === entry.key) {
        this.undoSwapRecord(opts.restoreAfter)
      }
      return result
    })
  }

  /** A routine's restore of `modelKey`, the model its swap displaced, that a ComfyUI render refused
   *  (routines/model-swap.ts): that render's release() reloads it in place of the routine's own model
   *  (`routineModelKey`), which the render unloaded or whose load it paused (ComfyGuard.reloadOnReleaseInstead). The
   *  opts are built as doLoad builds them; a model that can no longer load on the active engine is left out, as doLoad
   *  would refuse it. It is also recorded as the model last loaded, as doLoad records the restore it stands for. */
  reloadAfterRender(modelKey: string, routineModelKey: string): void {
    if (!this.comfy) return
    const entry = this.resolveEntry(modelKey)
    const routineEntry = this.resolveEntry(routineModelKey)
    if (!entry || !routineEntry) return
    const engine = engineForModel(this.registry, entry)
    if (!engine || this.loadRefusal(engine, entry)) return
    const opts = this.buildOpts(entry, engine)
    if (!opts || !this.comfy.reloadOnReleaseInstead(routineEntry.key, opts)) return
    // The routine's swap recorded its own model as the one last loaded (doLoad), and release() starts this one on the
    // Manager, which records nothing. Left that way, the next daemon start's resume (auto-load.ts), an Engines Start
    // that names no model and the CLI launcher's last-used pick all brought the routine's model back.
    if (!entry.laya) this.store.update(x => { x.lastLoaded = { modelKey: entry.key, engineId: engine.id } })
  }

  /** Acquire the SAME swap-serialization queue `route()` uses, then run `fn` exclusively with
   *  respect to any other swap (manual or auto). `route()` itself is just this wrapping
   *  `doLoad()` — exposed publicly so a MANUAL model switch (routes.ts's `/api/v1/engine/start`,
   *  which loads the primary manager directly, entirely outside this router) can coordinate too.
   *
   *  Why this was missing mattered in practice: the lower-level `Manager.runExclusive` static
   *  gate already stops two loads from physically racing (no double-spawn), but it only
   *  serialises EXECUTION order — it doesn't stop a router-triggered auto-swap (e.g. a
   *  terminal-agent session's own gateway traffic) from independently deciding, mid-manual-
   *  switch, "the primary is occupied, evict it and load MY model" (`evictChatLru()` picks
   *  the primary as LRU whenever it's the only occupied slot, `'starting'`/`'stopping'`
   *  included per ADR-285's `isOccupied()` fix). That decision would then queue behind the
   *  manual switch at the `Manager` gate and win once it finally ran — so the model that ends
   *  up loaded silently isn't the one the user just picked in the UI, which reads exactly like
   *  "my switch reverted" even though nothing crashed or errored. Wrapping the manual switch in
   *  this same queue means a concurrent auto-swap request now waits for the manual switch to
   *  fully settle before it even re-checks "is the model I want already running" — so it either
   *  fast-path no-ops (the manual switch happened to satisfy it) or proceeds cleanly AFTER,
   *  never mid-flight. */
  async withSwapLock<T>(fn: () => Promise<T>): Promise<T> {
    let unlock!: () => void
    const prev = this.swapChain
    this.swapChain = new Promise<void>(r => { unlock = r })
    try {
      await prev
      return await fn()
    } finally {
      unlock()
    }
  }

  /** Stop the extra pool slot named by `modelKey`, if one exists — the symmetric counterpart
   *  to `loadExplicit`'s "an embedding model gets its own slot" rule (needsNewSlot above).
   *  Returns false when `modelKey` doesn't name a live extra slot (including when it names
   *  the PRIMARY manager's own model), so the caller knows to fall back to stopping the
   *  primary — this method never touches it. Engine-lifecycle.ts's stopEngine() uses this so
   *  ejecting a specific model (e.g. an embedding model loaded alongside a chat model) stops
   *  THAT engine only, not whatever happens to be in the primary slot. */
  stopExplicit(modelKey: string): boolean {
    // A Laya load still in flight comes first: its engine may not have spawned yet, so stopping the manager is not
    // enough on its own — the load is marked cancelled, and doLoad stops whatever it then brings up. The entry stays,
    // reported as 'stopping', until doLoad settles it, so nothing else touches an engine that is still going away.
    const loading = this.layaLoads.get(modelKey)
    if (loading) {
      loading.cancelled = true
      loading.manager.stop()
      return true
    }
    const slot = this.extraSlots.get(modelKey)
    if (!slot) return false
    slot.manager.stop()
    this.dropSlot(modelKey)
    return true
  }

  /** Drop the pool slot `modelKey` from extraSlots, keeping its manager in stoppingSlots until its process has exited:
   *  an eject, its idle watchdog or an engine stop may still be stopping it. Every removal of a slot whose process may
   *  be alive goes through here, except evictChatLru's, whose manager the load takes over (loadingSlot). */
  private dropSlot(modelKey: string): void {
    const slot = this.extraSlots.get(modelKey)
    if (!slot) return
    this.extraSlots.delete(modelKey)
    // Pruned here too: pool reads are rare (an engine update or delete, a ComfyUI render), and ejects and idle
    // reloads alone must not keep every stopped manager for the daemon's lifetime.
    for (const m of this.stoppingSlots) if (!this.slotEngineId(m)) this.stoppingSlots.delete(m)
    if (this.slotEngineId(slot.manager)) this.stoppingSlots.add(slot.manager) // an exited one ('stopped', 'error') is not
  }

  /** Ids of the engines the extra pool slots run on (not the primary). A slot keeps the engine it was loaded on when
   *  another is activated (an install or Enable does that without stopping anything), so an engine can be in use
   *  without being active or primary. */
  poolEngineIds(): Set<string> {
    const ids = new Set<string>()
    for (const p of this.poolProcesses()) for (const id of p.engineIds) ids.add(id)
    return ids
  }

  /** How many extra pool slots run on `engineId` (read-only). A release update refuses to replace that engine's
   *  files while this is above zero, rather than stopping a model the user is using. */
  poolSlotsOnEngine(engineId: string): number {
    return this.poolProcesses().filter((p) => p.engineIds.has(engineId)).length
  }

  /** Stop and drop every extra pool slot running on `engineId`, resolving once they have exited — before that
   *  engine's files are replaced or it is unregistered. The primary is the caller's (stopEngineUsers).
   *  `force` kills at once, as ComfyUI's acquire does the primary: a render must not wait out the graceful stop
   *  (on Windows its full 8 s timer, which a windowless llama-server never cuts short). A slot already stopping (an
   *  eject, or its idle watchdog) is waited for, and with `force` killed now.
   *  A slot still loading is stopped now, whatever it still runs: the model it evicted (as LRU, still running while
   *  its load waits for the load gate, or being stopped), or the engine it is starting. A load that has not spawned
   *  its engine yet is not cancelled by this: for ComfyUI loadInto's pre-start and pre-spawn hooks refuse it; an
   *  engine update/delete (stopEngineUsers) does not stop such a load. */
  async stopPoolSlotsOnEngine(engineId: string, opts?: { force?: boolean }): Promise<void> {
    const stopping: Promise<unknown>[] = []
    for (const p of this.poolProcesses()) {
      if (!p.engineIds.has(engineId)) continue
      if (p.slotKey !== undefined) this.dropSlot(p.slotKey)
      stopping.push(p.manager.stopAndWait(opts))
    }
    await Promise.all(stopping)
  }

  /** The daemon's shutdown (both teardowns in cli.ts, beside the primary's manager.shutdown()): every pool-slot engine
   *  is stopped as the primary is, SIGTERM then the force kill after its grace, and resolves once they have exited.
   *  Only the primary was stopped there, so a pool slot (keep-N 2 or more, an embedding model beside a chat model) was
   *  never told to stop: a Settings restart's replacement started while it still held its VRAM, and on any graceful
   *  stop it was only SIGKILLed by the exit handler's pidfile net. */
  async shutdownPool(): Promise<void> {
    const stopping: Promise<unknown>[] = []
    for (const p of this.poolProcesses()) {
      if (p.slotKey !== undefined) this.dropSlot(p.slotKey)
      stopping.push(p.manager.stopAndWait())
    }
    await Promise.all(stopping)
  }

  /** Every pool-slot manager whose engine process may be alive, with the engine ids it holds: the registered slots
   *  (`slotKey`), the ejected ones still exiting, and the slot a load runs in (see loadingSlot: on its new engine, and
   *  on its evicted model's while that model still runs or stops). */
  private poolProcesses(): Array<{ manager: Manager; engineIds: Set<string>; slotKey?: string }> {
    const engineIds = (manager: Manager, also?: string): Set<string> => {
      const ids = new Set<string>()
      const id = this.slotEngineId(manager)
      if (id) ids.add(id)
      if (also) ids.add(also)
      return ids
    }
    const out: Array<{ manager: Manager; engineIds: Set<string>; slotKey?: string }> = []
    for (const [key, slot] of this.extraSlots) out.push({ manager: slot.manager, engineIds: engineIds(slot.manager), slotKey: key })
    for (const manager of this.stoppingSlots) {
      const ids = engineIds(manager)
      if (ids.size) out.push({ manager, engineIds: ids })
      else this.stoppingSlots.delete(manager) // exited
    }
    const loading = this.loadingSlot
    if (loading) out.push({ manager: loading.manager, engineIds: engineIds(loading.manager, loading.engineId) })
    return out
  }

  /** The engine a pool-slot manager's process runs on, while there is one. currentOpts() names it while the model runs
   *  or starts; while it stops, currentOpts() is null but the process still holds its VRAM and its engine's files,
   *  and restartOpts() still names the opts it was started with (Manager.load replaces them only once it has exited). */
  private slotEngineId(manager: Manager): string | undefined {
    return (manager.currentOpts() ?? (manager.status().state === 'stopping' ? manager.restartOpts() : null))?.engine.id
  }

  /** A manual switch (routes.ts) always loads directly into the PRIMARY manager, never an
   *  extra pool slot — so unlike `doLoad()`'s own bookkeeping, only `primaryLastUsed` needs
   *  updating on success. Without this, a manual switch left the router's own LRU timestamp
   *  stale, which could bias `evictChatLru()`'s choice on a later auto-swap. */
  markPrimaryLoaded(): void {
    this.primaryLastUsed = Date.now()
  }

  /** Every model key currently loaded (or loading) across the WHOLE pool — the primary
   *  manager plus every alive extra slot (F-033). "Alive" = running OR starting, matching
   *  the delete-guard's notion of "loaded" (routes.ts), so a model loaded via gateway
   *  auto-swap into an extra slot is reported as loaded even though it isn't in the
   *  primary manager. Used by overlayModel to mark gateway-loaded models loaded on the
   *  Models page (they were previously invisible — only the primary manager was consulted). */
  loadedModelKeys(): Set<string> {
    const isAlive = (s: string) => s === 'running' || s === 'starting'
    const keys = new Set<string>()
    const add = (key: string) => {
      keys.add(key)
      // Also index by on-disk path so overlayModel can match a model by either its key
      // or its path (mirrors keysMatch, which the delete-guard / route paths use).
      const path = this.scanner.get(key)?.path
      if (path) keys.add(path)
    }
    const ms = this.manager.status()
    if (isAlive(ms.state) && ms.model) add(ms.model.key)
    for (const slot of this.extraSlots.values()) {
      if (isAlive(slot.manager.status().state)) add(slot.modelKey)
    }
    for (const load of this.layaLoads.values()) add(load.modelKey)
    // A load in flight: the model it loads, for the whole load (a pool slot is registered only once it has loaded),
    // and the LRU model its pool slot still runs while that load waits for the load gate (evictChatLru dropped it).
    if (this.loadingKey) add(this.loadingKey)
    const loading = this.loadingSlot?.manager.status()
    if (loading && isAlive(loading.state) && loading.model) add(loading.model.key)
    return keys
  }

  // ── internal ──────────────────────────────────────────────────────────────

  /** The fast paths shared by route() and routeTo(): `entry` already running in the primary or in
   *  a pool slot → its target. undefined = not alive (a dead pool slot is cleaned up on the way). */
  private routeResolved(entry: ModelEntry): RouteResult | undefined {
    // Fast path: correct model already running in the primary manager.
    {
      const ms = this.manager.status()
      if (ms.state === 'running' && ms.model && this.keysMatch(ms.model.key, entry)) {
        this.primaryLastUsed = Date.now()
        this.manager.touch()
        return { target: this.manager.target()! }
      }
    }

    // Fast path: already running in a pool slot.
    const slot = this.extraSlots.get(entry.key)
    if (slot) {
      const ss = slot.manager.status()
      if (ss.state === 'running') {
        slot.lastUsedMs = Date.now()
        slot.manager.touch()
        return this.served(slot.manager, slot.manager.target()!)
      }
      this.dropSlot(entry.key) // dead or stopping slot (its idle watchdog) — clean up
    }
    return undefined
  }

  /** The answer to a caller whose credential may not load models (auth.ts modelLoadsRefused) when `entry` is not
   *  running: the same "not loaded" refusal the Turbo Link façade gives a peer without models:load. It is permanent
   *  for this caller only when nothing under way brings the model up. A model that is loading, the one ComfyUI's
   *  guard loads when the render ends (a load the render paused, else the model it unloaded), or the one its reload is
   *  loading now that the render has ended, is served to this caller once it runs, so its client may retry. */
  private notLoadedForCaller(entry: ModelEntry): RouteResult {
    const ms = this.manager.status()
    if ((ms.state === 'starting' && ms.model && this.keysMatch(ms.model.key, entry)) || this.loadingKey === entry.key) {
      return { status: 503, message: `'${entry.name}' is still loading. Try again shortly.` }
    }
    const comfyLoads = this.comfy?.modelKeyLoadedOnRelease() ?? null
    if (comfyLoads && this.keysMatch(comfyLoads, entry)) {
      return { status: 503, message: `ComfyUI is rendering — '${entry.name}' is loaded when its queue finishes.` }
    }
    // The guard's reload after the render, before its engine spawns: the primary is not 'starting' yet and no render
    // claims the GPU, so neither check above sees it, and this refusal was permanent for a model on its way.
    const comfyReloads = this.comfy?.modelKeyReloading() ?? null
    if (comfyReloads && this.keysMatch(comfyReloads, entry)) {
      return { status: 503, message: `'${entry.name}' is still loading. Try again shortly.` }
    }
    return { status: 503, message: `'${entry.name}' is not loaded, and this access token may not load models.`, permanent: true }
  }

  /** What refuses a load of `entry` on `engine` before anything is unloaded. A manual load, and with Settings showing
   *  every engine's models (showAllEngineModels) every load, is refused only for a Laya model with no Laya engine
   *  (compat.ts manualLoadRefusal): the owner's rule is that once the user shows such models, one is always started on
   *  the selected engine, and if that engine cannot load it the load fails with the engine's own error. Only the manual
   *  loads read it so: the gateway's auto-swap (a Claude Code /model pick, any /v1 client), the Jev endpoints and a
   *  routine's swap and restore refused a model the user had shown, and a hand-loaded model that ran fine there could
   *  not be reached again once evicted. With the setting off they keep modelIncompatibility's refusal. */
  private loadRefusal(engine: Engine, entry: ModelEntry, manual?: boolean): Incompatibility | null {
    return manual || this.store.read().showAllEngineModels
      ? manualLoadRefusal(engine, entry)
      : modelIncompatibility(engine, entry)
  }

  /** `explicit`: loadExplicit's options, absent for route(). */
  private async doLoad(entry: ModelEntry, overrides?: Partial<LoadProfile>, explicit?: LoadExplicitOpts): Promise<RouteResult> {
    // Re-check after acquiring the lock — another queued request may have already
    // loaded this model while we were waiting.
    {
      const ms = this.manager.status()
      if (ms.state === 'running' && ms.model && this.keysMatch(ms.model.key, entry)) {
        this.primaryLastUsed = Date.now()
        this.manager.touch()
        if (explicit?.restoreAfter) this.undoSwapRecord(explicit.restoreAfter)
        return { target: this.manager.target()! }
      }
      const slot = this.extraSlots.get(entry.key)
      if (slot && slot.manager.status().state === 'running') {
        slot.lastUsedMs = Date.now()
        slot.manager.touch()
        if (explicit?.restoreAfter) this.undoSwapRecord(explicit.restoreAfter)
        return this.served(slot.manager, slot.manager.target()!)
      }
    }
    // Checked under the swap lock, so nothing can stop the model between the fast paths above and this answer.
    if (explicit?.runningOnly) return { status: 503, message: `'${entry.name}' is not running.` }

    if (this.comfy?.isBlocked()) {
      return HELD_FOR_GPU
    }
    // Checked under the swap lock, like the render above, and as retryable: it clears when the tune ends.
    if (this.autoTune?.isRunning()) {
      return { status: 503, message: `Auto-tune is running, so '${entry.name}' cannot be loaded until it finishes. Try again when it is done.`, reason: 'autotune' }
    }

    const engine = engineForModel(this.registry, entry)
    if (!engine) return { status: 503, message: 'No active engine. Set one up in TurboLLM.' }
    if (entry.embedding && engineWithholdsEmbeddings(engine.kind)) return NO_EMBEDDINGS_ON_ONE_MODEL_ENGINE
    const inc = this.loadRefusal(engine, entry, explicit?.manual)
    // Stays so until the owner installs or selects an engine that runs it, or shows every engine's models; a retry only
    // delays the message. Anything but a Laya model is refused only by an automatic load with that setting off, which
    // the message says (compat.ts's messages name no other engine and give no advice), unless no engine runs it.
    if (inc) {
      const message = refusedOnEveryEngine(inc) ? inc.message : `${inc.message} ${AUTOMATIC_LOAD_HINT}`
      return { status: 503, message, permanent: true }
    }

    let opts = this.buildOpts(entry, engine, overrides)
    if (!opts) return { status: 503, message: 'Model is incomplete or unreadable.' }

    const keepN = this.chatSlotsOn(engine)
    const ownHolds = explicit?.holdsGate ? 1 : 0
    // Side models (embedding, Laya) don't consume a chat slot — they get their own implicit slot
    // so a loaded chat model is never evicted just because a side model is requested.
    let needsNewSlot = isSideModel(entry) || this.chatSlotCount() < keepN
    let replaceAfterEviction: (() => Promise<void>) | undefined
    // A chat model joining engines that already hold VRAM (scalability review 4.7): its default profile sized against
    // empty cards, so it is placed where there is room, or an idle LRU engine goes first when there is none.
    if (needsNewSlot && !isSideModel(entry) && this.chatSlotCount() > 0) {
      const placed = await this.placeOnFreeVram(entry, engine, opts, overrides)
      if (placed === 'nofit') {
        needsNewSlot = false
        // The idle engine that goes frees its card: placed again once it has stopped, from a fresh reading, and the
        // default profile stays when even that does not fit (never a second eviction).
        const loadOpts = opts
        replaceAfterEviction = async () => {
          const again = await this.placeOnFreeVram(entry, engine, loadOpts, overrides, true)
          if (again && again !== 'nofit') Object.assign(loadOpts, again)
        }
      } else if (placed) opts = placed
    }
    // A Laya model never takes the primary, even an empty one: the chat screen shows and talks to whatever the
    // primary holds, and a Laya engine answers only /v1/systemone.
    const targetManager = entry.laya
      ? this.newSlotManager()
      : needsNewSlot
        ? (this.manager.status().state === 'stopped' || this.manager.status().state === 'error'
            ? this.manager
            : this.newSlotManager())
        : this.evictChatLru(ownHolds)
    // The pool is full and every engine in it is generating: stopping one would kill a live stream (review 1.4). A
    // retry is what clears it, once a reply finishes, like a model that is still loading, so it is not permanent.
    if (!targetManager) {
      return { status: 503, message: `Every loaded model is generating, so none can be unloaded for '${entry.name}' yet. Try again when a reply finishes.`, reason: 'busy' }
    }
    // An occupied target is an eviction's victim, idle when picked; Manager.load stops it only after the global load
    // lock, and a request routed to it meanwhile would die with it (review M1). Re-checked there, before the stop.
    const victimBusy = (): boolean => this.isOccupied(targetManager.status().state) && this.isGenerating(targetManager, ownHolds)

    // A Laya load takes 10-20 s, and /status must say it is loading for all of it: it is tracked while it is in
    // flight. A pool slot itself is registered only once its load has succeeded, as it always was — registering it
    // earlier lets a request land on a manager that is still waiting on the load gate or stopping its old model.
    const inFlight = entry.laya ? this.trackLayaLoad(entry.key, targetManager) : undefined
    this.loadingKey = entry.key
    this.loadingSlot = targetManager === this.manager ? undefined : { manager: targetManager, engineId: opts.engine.id }
    try {
      return await this.loadInto(entry, engine, opts, targetManager, inFlight, explicit !== undefined, victimBusy, replaceAfterEviction)
    } finally {
      this.loadingKey = undefined
      this.loadingSlot = undefined
      if (inFlight && this.layaLoads.get(entry.key) === inFlight) this.layaLoads.delete(entry.key)
    }
  }

  /** StartOpts for a default profile that loads on the card(s) with room for it; 'nofit' when none has; undefined to load as
   *  built. Only an automatic llama-server profile whose gpu block the user did not set (gpuUserSet, ADR-060), and only
   *  when the cards' use is readable and its card numbers are the engine's (gpuUse: bounded, cached, null otherwise), so a
   *  failed or untrustworthy reading leaves today's behaviour. Never with ComfyUI's integration on: its resident models
   *  would read as used (they are freed only by the load's own hook, after this), so an idle model would be evicted for
   *  memory the load frees anyway, and two models could evict each other in turn. Whatever else holds VRAM beside the
   *  engines (a GPU whisper-server, ADR-501) gives it back first; when it did, the reading is a fresh one, since a
   *  cached one would predate that and could evict an idle engine for memory that is already free. Otherwise the cached
   *  reading serves, so a load spawns no nvidia-smi for a user who never runs whisper on the GPU. `afterEviction`: the
   *  second placement, once an evicted engine has stopped; it always reads fresh. A load in llama.cpp's fit mode
   *  (planOffload) is never placed, only evicted for (profile.ts placeOnFreeVram). */
  private async placeOnFreeVram(entry: ModelEntry, engine: Engine, opts: StartOpts, overrides?: Partial<LoadProfile>, afterEviction = false): Promise<StartOpts | 'nofit' | undefined> {
    if (entry.format !== 'gguf' || engine.kind !== 'llama-server' || !opts.profile) return undefined
    if (this.store.snapshot().comfyui.enabled) return undefined
    if (gpuBlockUserSet({ entry, engine, cfg: this.store.snapshot(), sys: this.sysInfo(), overrides })) return undefined
    const freedVram = await Manager.runStartListeners()
    const use = await this.gpuUse(engine, afterEviction || freedVram).catch(() => null)
    if (!use) return undefined
    const fitMode = planOffload(opts.profile, entry, engine.capabilities, { gpuDetected: use.sys.gpus.length > 0 }).kind === 'fit'
    const fit = placeOnFreeVram(opts.profile, entry, use.sys, use.usedMb, { fit: fitMode })
    if (fit.kind === 'nofit') return 'nofit'
    return fit.kind === 'place' ? this.buildOpts(entry, engine, { ...overrides, gpu: fit.gpu }, use.sys) ?? undefined : undefined
  }

  /** The load itself, and what follows it. A Laya load (`inFlight`) stays tracked until this returns, so a cancelled
   *  load is still reported (as 'stopping') while its engine is being stopped. `explicit` (loadExplicit): the result
   *  carries the record of the model last loaded (RouteResult's `lastLoaded`). */
  private async loadInto(
    entry: ModelEntry,
    engine: Engine,
    opts: StartOpts,
    targetManager: Manager,
    inFlight: LayaLoad | undefined,
    explicit = false,
    victimBusy: () => boolean = () => false,
    /** Runs once the victim of an eviction has stopped, before the spawn: it may change `opts` (the object load() holds). */
    afterVictimStopped?: () => Promise<void>,
  ): Promise<RouteResult> {
    // Single chokepoint (rule 3): load() stops whatever this slot held, runs the
    // reverse gate (free ComfyUI VRAM), spawns, and waits for readiness — all under
    // the global load lock, so concurrent swaps can't spin up two engines at once.
    let comfyRefused = false
    let victimRefused = false
    // The primary's next load is this one, so a gateway load a render refused or killed before is not what release()
    // brings up any more.
    if (targetManager === this.manager) this.pausedGatewayLoad = undefined
    try {
      await targetManager.load(opts, {
        beforeStop: () => {
          if (!victimBusy()) return
          victimRefused = true
          throw new Error('busy')
        },
        beforeStart: async () => {
          // Ejected while it waited for the gate: never spawn an engine for it.
          if (inFlight?.cancelled) throw new Error(UNLOADED_WHILE_LOADING)
          try {
            await afterVictimStopped?.()
            await (this.comfy?.freeComfyUIBeforeLoad() ?? Promise.resolve())
          } catch (e) {
            comfyRefused = true
            throw e
          }
        },
        // Checked again right before the spawn, as the guard's own reload is. Between the hook above and the spawn a
        // vLLM or SGLang start awaits its preflight (about 1 s) and a port. A render acquiring there found no engine to
        // stop, and the load spawned under it: a pool slot was stopped only once its model was up, and the primary
        // served during the render. Refused, the primary is left in 'error' with the guard's refusal, so the render's
        // release resumes this load, as for one the hook above refuses.
        beforeSpawn: () => {
          try {
            this.comfy?.refuseLoadWhileHeld()
          } catch (e) {
            comfyRefused = true
            throw e
          }
        },
      })
    } catch (e) {
      // Nothing was stopped: the victim, and every request on it, run on. Retryable as doLoad's own busy refusal.
      if (victimRefused) {
        return { status: 503, message: `The model that would be unloaded for '${entry.name}' started generating, so it cannot be unloaded yet. Try again when a reply finishes.`, reason: 'busy' }
      }
      if (inFlight?.cancelled) {
        await this.stopCancelled(targetManager)
        return { status: 503, message: UNLOADED_WHILE_LOADING, permanent: true }
      }
      // The hooks throw only when a ComfyUI render started while this load waited (for the gate, for /free, or in its
      // engine preflight): the same condition as doLoad's isBlocked() refusal, which clears by itself, so the client
      // may retry.
      if (comfyRefused) {
        this.notePausedLoad(entry, targetManager, explicit)
        return HELD_FOR_GPU
      }
      return { status: 503, message: `Engine start failed: ${(e as Error).message}`, permanent: true }
    }

    // Ejected while it loaded (stopExplicit): an engine that came up after the eject is stopped again, and waited for,
    // so nothing is left running that the router no longer tracks and a load queued behind this one never overlaps it.
    if (inFlight?.cancelled) {
      await this.stopCancelled(targetManager)
      return { status: 503, message: UNLOADED_WHILE_LOADING, permanent: true }
    }

    // ComfyUI acquired the GPU while this pool slot loaded, after its spawn: its pool stopper killed the load, or the
    // model came up before the stopper reached it (the acquire stops the primary first). Either way nothing may serve
    // during the render, so it is stopped and not registered, and like doLoad's isBlocked() refusal the client may retry.
    if (targetManager !== this.manager && this.comfy?.gpuClaimed()) {
      await targetManager.stopAndWait({ force: true })
      return HELD_FOR_GPU
    }

    const s = targetManager.status()
    if (s.state !== 'running') {
      // The primary's load, when ComfyUI's acquire killed it: acquire force-stops a starting primary itself and keeps
      // its model for release() to reload, so it is stopped, not failed, and like the pool slot above the client may
      // retry. A load that failed on its own leaves the engine in 'error' and stays permanent.
      if (s.state !== 'error' && this.comfy?.gpuClaimed()) {
        this.notePausedLoad(entry, targetManager, explicit)
        return HELD_FOR_GPU
      }
      return { status: 503, message: s.err?.message ?? 'Model failed to become ready.', permanent: true }
    }

    const target = targetManager.target()
    if (!target) return { status: 503, message: 'Model loaded but target URL unavailable.', permanent: true }

    if (targetManager === this.manager) {
      this.primaryLastUsed = Date.now()
    } else {
      // A slot still listed for this key (loadExplicit skips routeResolved's cleanup) is dead or still stopping.
      this.dropSlot(entry.key)
      this.extraSlots.set(entry.key, { manager: targetManager, modelKey: entry.key, lastUsedMs: Date.now() })
    }

    const result = targetManager === this.manager ? { target } : this.served(targetManager, target)
    // A Laya model is never the model to resume at boot: the resume path loads on the active engine, which
    // refuses it, so recording it would leave the machine with no model at all after a restart.
    // Nor is an embedding model in a pool slot beside the model in the primary (needsNewSlot: a Load of it, an
    // /v1/embeddings request with auto-swap on). lastLoaded holds one model, so recording it replaced the chat model's
    // record, and the next daemon start's resume (auto-load.ts), an Engines Start that names no model and the CLI
    // launcher's last-used pick all loaded the embedding model alone, into the empty primary the chat screen and the
    // coding agent talk to. One that took an empty (or stopped) primary is still recorded, as doLoad always did. With
    // no record there is nothing for a routine's restore to undo (undoSwapRecord).
    if (entry.laya || (isSideModel(entry) && targetManager !== this.manager)) return result
    const recorded: LastLoaded = { modelKey: entry.key, engineId: engine.id }
    const replaced = explicit ? this.store.snapshot().lastLoaded : undefined
    this.store.update(x => { x.lastLoaded = { ...recorded } })
    return replaced ? { ...result, lastLoaded: { replaced, recorded } } : result
  }

  /** A load into the primary that a ComfyUI render refused before its spawn (the primary is left in 'error' with the
   *  guard's refusal) or killed while it started (the guard keeps its opts): the render's release() loads it, as
   *  reloadedAfterRender records. Only a gateway load. A loadExplicit() one is a routine's swap, which is not the
   *  user's pick (release() still resumes one whose routine had no model to restore), a restore, whose record is
   *  undoSwapRecord's, or a side model's Load or boot resume. */
  private notePausedLoad(entry: ModelEntry, targetManager: Manager, explicit: boolean): void {
    if (targetManager === this.manager && !explicit) this.pausedGatewayLoad = entry.key
  }

  /** A ComfyUI render's release() brought `modelKey` up in the primary, on `engineId` (ComfyGuard.reload), through the
   *  Manager, which records nothing. When that is the gateway load the render refused or killed (pausedGatewayLoad), it
   *  is recorded as the model last loaded, as loadInto records a load that runs: left alone, lastLoaded named the model
   *  that load replaced, so the next daemon start's resume (auto-load.ts), an Engines Start that names no model and the
   *  CLI launcher's last-used pick brought that one back. Any other model (the one the render unloaded, a manual or
   *  routine load) is left as recorded. Not a model the library no longer has, whose resume the next start skips, nor
   *  a Laya model (see loadInto). */
  reloadedAfterRender(modelKey: string, engineId: string): void {
    const paused = this.pausedGatewayLoad
    this.pausedGatewayLoad = undefined
    if (paused !== modelKey) return
    const entry = this.scanner.get(modelKey)
    if (!entry || entry.laya) return
    this.store.update(x => { x.lastLoaded = { modelKey, engineId } })
  }

  /** A manual Load into the primary (api/engine-lifecycle.ts startEngine: the Models screen's Load, an Engines Start,
   *  the Turbo Link façade's load) recorded as the model last loaded. It is recorded as soon as it is queued, before it
   *  waits for the swap lock, which release()'s resume of a gateway load a ComfyUI render paused may hold: that
   *  resume's record (reloadedAfterRender) then came after it, and named the paused load's model while the user's
   *  pick loaded next, so the next daemon start's resume, an Engines Start that names no model and the CLI launcher's
   *  last-used pick brought the paused one back. So the note goes with this record, whichever model it names (a Load
   *  of the model already recorded changes nothing a comparison could see). Every other record is made under the swap
   *  lock, where it follows the resume's, or by a load into the primary, which drops the note itself (loadInto). */
  recordManualLoad(modelKey: string, engineId: string): void {
    this.pausedGatewayLoad = undefined
    this.store.update(x => { x.lastLoaded = { modelKey, engineId } })
  }

  /** A routine's restore (loadExplicit's `restoreAfter`) that found its model still running: the model last loaded is
   *  put back as the routine's swap found it, when that swap recorded one and nothing has recorded another since. With
   *  keep-N 2 or more the swap loads the routine's model into a new pool slot and records it, and the user's model
   *  stays in its slot. The restore then found the user's model running and recorded nothing, so the next daemon
   *  start's resume (auto-load.ts), an Engines Start that names no model and the CLI launcher's last-used pick all
   *  brought the routine's model back. A swap that recorded nothing (its model already running, a load that failed)
   *  is left alone: writing the restored model there instead replaced a pick of the user's own, a model in a pool slot,
   *  after every run. A restore that has to load its model again records it in loadInto, as any load does. Also for a
   *  restore a ComfyUI render refused whose model that render's release() brings back (see loadExplicit). */
  private undoSwapRecord(swap: RouteResult): void {
    const record = 'target' in swap ? swap.lastLoaded : undefined
    if (!record) return
    const now = this.store.read().lastLoaded
    if (now.modelKey !== record.recorded.modelKey || now.engineId !== record.recorded.engineId) return
    this.store.update(x => { x.lastLoaded = { ...record.replaced } })
  }

  /** A route to a pool slot, described from that slot's own manager (see RouteResult). The primary's routes carry
   *  none of this: the gateway's fallback already reads the primary. */
  private served(manager: Manager, target: string): Extract<RouteResult, { target: string }> {
    const opts = manager.currentOpts()
    return opts
      ? { target, manager, engineKind: opts.engine.kind, modelPath: opts.modelPath, modelName: opts.model.name }
      : { target, manager }
  }

  /** A slot counts as occupied while 'stopping' too, not just 'running'/'starting' —
   *  a manual swap (routes.ts's /api/v1/engine/start, going straight to the primary
   *  Manager, outside this router entirely) passes the primary through 'stopping' on
   *  its way to the new model. A concurrent gateway request landing in that window
   *  (e.g. a terminal-agent CLI's own request, racing a founder's manual model switch
   *  in the UI) used to read the narrower running/starting-only check as "no slot is
   *  occupied" and spin up a whole SECOND, independently-tracked Manager/llama-server
   *  process — invisible to the primary manager's own status() and never cleaned up,
   *  since nothing outside the router's own extraSlots map ever stops it. Found live:
   *  a founder-reported "it loaded 2 models" during a manual switch while a terminal
   *  session was open, confirmed via two concurrent llama-server.exe processes on
   *  8081/8082 where only 8081 was known to /api/v1/status.  */
  private isOccupied(state: string): state is AliveSlot['state'] {
    return state === 'running' || state === 'starting' || state === 'stopping'
  }

  /** Note a Laya load as in flight. It shows as a 'starting' slot and counts as loaded (aliveSlots,
   *  loadedModelKeys), and stopExplicit can cancel it, until doLoad settles it. */
  private trackLayaLoad(modelKey: string, manager: Manager): LayaLoad {
    // Whatever slot the router still holds for this key is dead or going away: doLoad found no running one under the
    // swap lock. Dropping it means the model is reported once, and an eject reaches the load and not a stale entry.
    this.dropSlot(modelKey)
    const load: LayaLoad = { manager, modelKey, startedMs: Date.now(), cancelled: false }
    this.layaLoads.set(modelKey, load)
    return load
  }

  /** Stop the engine of a cancelled load and wait until it is gone. Best effort: the load is over either way. */
  private async stopCancelled(manager: Manager): Promise<void> {
    try {
      await manager.stopAndWait()
    } catch {
      /* the engine may already be gone */
    }
  }

  private isSideModelKey(modelKey: string): boolean {
    const entry = this.scanner.get(modelKey)
    return entry !== undefined && isSideModel(entry)
  }

  /** Count of occupied chat (non-side-model) slots. Side models (embedding, Laya) don't consume
   *  a keepN slot so chat models and side models can coexist independently. */
  private chatSlotCount(): number {
    const ms = this.manager.status()
    const primaryAlive = this.isOccupied(ms.state)
    const primaryEmbed = primaryAlive && !!ms.model &&
      this.isSideModelKey(ms.model.key)
    const extraChat = [...this.extraSlots.values()].filter(
      s => this.isOccupied(s.manager.status().state) &&
        !this.isSideModelKey(s.modelKey),
    ).length
    return (primaryAlive && !primaryEmbed ? 1 : 0) + extraChat
  }

  /** Evict the least-recently-used occupied chat (non-embedding) slot that is not generating. Embedding
   *  slots are skipped; if every occupied slot is an embedding model the true LRU is
   *  used as a fallback so we never deadlock (an embedding slot never counts against keep-N, so
   *  taking one while a chat slot is merely busy would load past the cap).
   *
   *  A slot with a generation in flight is never the one evicted (scalability review 1.4): ranked by
   *  lastUsedMs alone — the time a request was ROUTED, not when its reply ends — the least-recently
   *  routed engine was stopped under a long stream still running on it. The count is the slot's own
   *  (its gateway requests are counted on the engine that serves them, RouteResult's `manager`).
   *  undefined when every candidate is generating: nothing is stopped, and doLoad refuses the load
   *  with a retryable 503, which clears once a reply finishes. Nothing at all occupied falls back to
   *  the primary, as before. */
  private evictChatLru(ownHolds = 0): Manager | undefined {
    const occupied = this.evictionCandidates()
    const chat = occupied.filter((c) => !c.side)
    const pool = chat.length > 0 ? chat : occupied
    if (pool.length === 0) return this.manager
    // Strict `<` over the primary-first list: the primary wins a tie, as it always did.
    const lru = pool
      .filter((c) => !this.isGenerating(c.manager, ownHolds))
      .reduce<EvictionCandidate | undefined>((best, c) => (!best || c.lastUsedMs < best.lastUsedMs ? c : best), undefined)
    if (lru?.modelKey) this.extraSlots.delete(lru.modelKey) // not dropSlot: the load takes this manager over (loadingSlot)
    return lru?.manager
  }

  /** Every occupied engine evictChatLru may stop, the primary first. */
  private evictionCandidates(): EvictionCandidate[] {
    const out: EvictionCandidate[] = []
    const ms = this.manager.status()
    if (this.isOccupied(ms.state)) {
      out.push({ manager: this.manager, lastUsedMs: this.primaryLastUsed, side: !!ms.model && this.isSideModelKey(ms.model.key) })
    }
    for (const slot of this.extraSlots.values()) {
      if (!this.isOccupied(slot.manager.status().state)) continue
      out.push({ manager: slot.manager, lastUsedMs: slot.lastUsedMs, modelKey: slot.modelKey, side: this.isSideModelKey(slot.modelKey) })
    }
    return out
  }

  /** A generation is in flight on `manager`'s engine (Manager.generationStart: a gateway request, a chat or Code
   *  turn, an extension call), or chat work holds it with none in flight (Manager.holdsEngine, the primary's only: a
   *  compaction, a tool-approval wait, a reply's title or memory call), which an eviction would fail just the same. */
  private isGenerating(manager: Manager, ownHolds = 0): boolean {
    return (manager.sessionStats().activeRequests ?? 0) > 0 || !!manager.holdsEngine?.() || !!manager.isHeld?.() || this.gateBusy(manager, ownHolds)
  }

  /** A request holds `manager`'s gate or waits on it (setGates): one admitted, or about to be, onto this engine.
   *  `ownHolds`: the primary's gate slots the caller itself holds (LoadExplicitOpts.holdsGate), not counted. */
  private gateBusy(manager: Manager, ownHolds = 0): boolean {
    const load = this.gateFor?.(manager).stats()
    const own = manager === this.manager ? ownHolds : 0
    return !!load && load.inFlight - own + load.queued > 0
  }

  /** A pool slot (not the primary) has a generation in flight. The primary's own count no longer includes the pool's
   *  gateway traffic (RouteResult's `manager`), so anything that has to know the whole machine is idle — the auto
   *  updater, which stops the pool slots on the engine it updates; Turbo Link's wake gate — reads this beside it. */
  poolGenerating(): boolean {
    return [...this.extraSlots.values()].some((slot) => this.isGenerating(slot.manager))
  }

  /** PUBLIC view of `resolveRemote` — "does this id name a linked machine, and if so what
   *  is the outcome?" — with no local resolution, no auto-swap and no side effects.
   *
   *  Exists so every other surface that must treat a qualified id as remote reuses THIS
   *  resolution instead of growing its own. Two already do:
   *   - in-app chat (chat/chat-upstream.ts), which must not hand a qualified id to the
   *     LOCAL engine loader; and
   *   - the host façade's chaining refusal (link/link-routes.ts), which has to recognise a
   *     second-hop id before its wake gate answers with a misleading reason.
   *  Three findings in this feature came from two implementations of one idea drifting
   *  apart, so this is deliberately one function with two callers rather than three
   *  copies of `parseRemoteId` + `linkByName`.
   *
   *  `undefined` means "not remote" — including the real case of a LOCAL model key that
   *  happens to contain a slash (`unsloth/Qwen3-GGUF`), which must keep resolving locally. */
  resolveRemoteTarget(requestedModel: string): RouteResult | undefined {
    return this.resolveRemote(requestedModel)
  }

  /** Resolve a qualified id, or return undefined to let local resolution proceed.
   *
   *  Returns undefined ONLY when the id does not name a known linked machine — which
   *  covers the real case of a LOCAL model key that happens to contain a slash
   *  (`unsloth/Qwen3-GGUF`). Once the machine matches, every outcome is terminal. */
  private resolveRemote(requestedModel: string): RouteResult | undefined {
    if (!this.catalog) return undefined
    const parsed = parseRemoteId(requestedModel.trim())
    if (!parsed) return undefined
    const link = this.catalog.linkByName(parsed.machine)
    if (!link) return undefined

    if (link.status !== 'online') {
      return {
        status: 503,
        message:
          `'${parsed.machine}' is not connected (${link.status}). ` +
          `Reconnect it in Settings → Turbo Link.`,
        // 'unknown' (not probed yet) and 'unreachable' can come back on the next probe; a revoked or incompatible
        // link stays down until someone re-pairs or updates it.
        ...(link.status === 'revoked' || link.status === 'incompatible' ? { permanent: true as const } : {}),
      }
    }
    const model = this.catalog.modelOn(link.id, parsed.model)
    if (!model) {
      return { status: 503, message: `'${parsed.machine}' does not have a model '${parsed.model}'.` }
    }
    // A caller that may not load models (auth.ts modelLoadsRefused) gets a linked machine's model only while it is
    // already loaded there, as it does locally. The request goes out with THIS daemon's link token, so a link granted
    // models:load would otherwise have the host swap models for a caller this machine never let load one. `loaded` is
    // what the host reported on the last catalog refresh (true while its engine runs or starts the model), so this
    // refuses early and covers a host too old to read the marker below. The host itself decides on its live state:
    // `noLoad` puts the marker on the request (link-proxy.ts linkHeaders) and on every later request built from this
    // target, such as the tool rounds of an in-app chat turn.
    const noLoad = modelLoadsRefused()
    if (!model.loaded && noLoad) {
      return {
        status: 503,
        message: `'${parsed.machine}/${model.key}' is not loaded, and this access token may not load models.`,
        permanent: true,
      }
    }
    return {
      target: link.baseUrl,
      remote: {
        linkId: link.id, baseUrl: link.baseUrl, token: link.token, modelKey: model.key,
        ...(noLoad ? { noLoad: true as const } : {}),
      },
    }
  }

  private resolveEntry(requested: string): ModelEntry | undefined {
    const models = this.scanner.list().models
    // Exact key, then the claude-<key> alias GET /v1/models lists for every client (only /v1/messages strips the
    // prefix itself), then exact name, then case-insensitive name, then partial name.
    return (
      models.find(e => e.key === requested) ??
      models.find(e => `claude-${e.key}` === requested) ??
      models.find(e => e.name === requested) ??
      models.find(e => e.name.toLowerCase() === requested.toLowerCase()) ??
      // Not a draft: one is often named after its target and cannot answer for it.
      models.find(e => !draftRefusal(e) && e.name.toLowerCase().includes(requested.toLowerCase()))
    )
  }

  private keysMatch(loadedKey: string, entry: ModelEntry): boolean {
    return loadedKey === entry.key || loadedKey === entry.path
  }

  /** The scanned entry of the model running in the primary — what route()'s fallback answers from. */
  private primaryEntry(): ModelEntry | undefined {
    const ms = this.manager.status()
    if (ms.state !== 'running' || !ms.model) return undefined
    const loadedKey = ms.model.key
    return this.scanner.list().models.find(e => this.keysMatch(loadedKey, e))
  }

  /** How many chat models the pool may hold on `engine`: keep-N (ADR-060/062), except on an engine that holds one
   *  model, where a pool slot's load would replace the primary's model behind the router's back. */
  private chatSlotsOn(engine: Engine): number {
    return engineHoldsOneModel(engine.kind) ? 1 : Math.max(1, this.store.read().gateway.keepN)
  }

  /** Gateway loads build their StartOpts through the one shared builder (start-opts.ts), like the
   *  manual Load and the boot resume, so a Jev model's launch flags and a pinned port reach
   *  auto-swap loads too. doLoad has already checked compatibility (a manual load's only for a Laya model). */
  private buildOpts(entry: ModelEntry, engine: Engine, overrides?: Partial<LoadProfile>, sys: SysInfo = this.sysInfo()): StartOpts | null {
    if (entry.incomplete || entry.parseError) return null
    return buildStartOpts({
      entry, engine, cfg: this.store.snapshot(), sys, overrides, trigger: 'gateway_switch',
    })
  }

}

/** Permanent: the SDK has no embeddings in this version, and an embedding model loaded on it would unload the chat
 *  model it cannot sit beside. */
const NO_EMBEDDINGS_ON_ONE_MODEL_ENGINE: RouteResult = {
  status: 503,
  message: EMBEDDINGS_UNAVAILABLE,
  permanent: true,
}

/** A model that runs beside the chat model instead of in a chat slot: an embedding model (ADR-389) or a Laya
 *  decision model. */
function isSideModel(entry: Pick<ModelEntry, 'embedding' | 'laya'>): boolean {
  return entry.embedding || entry.laya !== undefined
}
