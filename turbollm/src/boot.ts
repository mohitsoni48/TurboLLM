// The daemon itself, built from a loaded config (ADR-023): every service, the HTTP app and its listener, the
// schedulers and sweepers, and the one teardown both a restart and a shutdown run. cli.ts parses argv, loads the
// config, guards the data dir, and owns what belongs to its process (the restart keeper, signals, the exit net); it
// calls bootDaemon once. A test boots a real but inert daemon with it (test-support/test-daemon.ts).
import { stopTethered } from './util/tether'
import { createShellCatalog } from './code/shells/catalog'
import { releaseAllWslScopes } from './code/shells/wsl-reaper'
import { spawn } from 'node:child_process'
import { serve } from '@hono/node-server'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  type ConfigStore,
  resolveIngressPort,
} from './config/config'
import { restoreInterruptedTurboquantUpdate, setGithubTokenProvider } from './engines/download'
import { Manager, reapStaleEngines } from './engines/manager'
import { bindableGateway, ComfyGuard, systemGuardClock } from './engines/comfy-guard'
import { Registry } from './engines/registry'
import { ProvisionState } from './engines/provision-state'
import { BuildState } from './engines/build-state'
import { UpdateChecker } from './engines/update'
import { UpdateScheduler } from './engines/update-scheduler'
import { RoutineScheduler } from './routines/scheduler'
import { RetentionSweeper } from './chat/retention'
import { AttachmentJanitor } from './chat/attachment-janitor'
import { stderrWarn } from './observability/warn-line'
import { FolderFileBlobs } from './chat/folder-files/folder-file-blobs'
import { FolderFileService } from './chat/folder-files/folder-file-service'
import { SearchIndexBackfill } from './chat/search-index-backfill'
import { executeRoutine } from './routines/execute'
import { sweepInteractiveCliRuns, terminalLookupsBySession, type CliInteractiveSweepDeps } from './routines/cli-interactive-runner'
import { getTerminalManager } from './terminal/terminal-service'
import { AppUpdateChecker } from './app-update'
import {
  AppUpdateProgressState,
  classifyUpdateFailure,
  consumeUpdateResult,
  detectInstall,
  writeRunState,
} from './app-update-apply'
import { applyEngineUpdate } from './engines/update-apply'
import { engineWorkBusy } from './api/routes'
import { seedDefaultEngines, ensureAndroidModelsDir } from './engines/seed'
import { reconcileAndroidEngines } from './engines/android-engines'
import { readSdkEngines } from './engines/sdk-engines'
import { packagedAndroidApp, restoreParkedInstalls } from './engines/zip-install'
import { restoreInterruptedBuilds } from './engines/build-runner'
import { runAutoLoad } from './engines/auto-load'
import { Scanner } from './models/scanner'
import { seedDefaultModelDir } from './models/hf-cache'
import { HashStore } from './models/hashes'
import { configuredCtx, estimateVram } from './models/profile'
import { getSysInfo } from './sysinfo/sysinfo'
import { daemonTick } from './util/daemon-ticks'
import { ConversationStore } from './chat/db'
import { announceChatStoreChanges } from './events/chat-store-announcer'
import { bootMedia, type MediaBootOptions } from './media/media-boot'
import { reloadSwappedModel } from './media/swap-reload'
import { ChatTurns } from './chat/chat-turns'
import { ChatRuns } from './chat/chat-runs'
import { preloadSqlJs } from './chat/store/sqlite-adapter'
import { buildChatStore } from './chat/store/startup'
import { HfClient } from './hf/hf'
import { DownloadManager } from './downloads/downloads'
import { BenchRunner } from './bench/bench'
import { ModelRouter } from './gateway/model-router'
import { ToolRegistry } from './tools/tool-registry'
import { EngineGates } from './agents/gate'
import { AgentTaskState } from './agents/task-state'
import { RequestLog } from './observability/request-log'
import { VoiceService } from './voice/voice-service'
import { VoiceTranscripts } from './chat/voice-transcripts'
import { syncHarnessModelConfig, CONFIG_FILE_HARNESSES } from './cli-launch'
import { writePidfile, readPidfile, claimDataDir, releaseDataDirClaim, daemonReachHost } from './daemon-pid'
import { createApp, registerCodeRoutesIfSupported, registerSpaFallback } from './server'
import { registerTerminalWs, closeTerminalSockets, dropStaleTerminalSockets } from './terminal/terminal-routes'
import { reapStaleTerminals } from './terminal/terminal-manager'
import { endLanTurns, provisionBootstrapApiKey, provisionTunnelApiKey } from './auth'
import { getAdvertisedHost, parseListenAddr } from './net'
import { reapStaleTunnels } from './remote/child-process'
import { reapStaleChromeProfiles } from './artifacts/screenshot'
import { reconcileTailscale } from './remote/providers/tailscale'
import { RemoteAccessManager } from './remote/manager'
import { makeProvider } from './remote/providers/factory'
import { probeUrl } from './remote/health'
import { clearEnabledWhileFlagOff, isRemoteAccessEnabled } from './remote/gate'
import type { RemoteState } from './remote/types'
import { LinkManager } from './link/link-manager'
import { RemoteCatalog } from './link/remote-catalog'
import { isTurboLinkEnabled } from './link/gate'
import type { Deps } from './deps'
import { Emitter } from './telemetry/emit'
import { classifyLoadFailure, classifyLoadErrorCode, classifyEngineErrorFingerprint } from './telemetry/classify'
import { finalFlush, flush } from './telemetry/uploader'
import { emit } from './telemetry/runtime/typed-emit'
import { modelLoad, modelDownloaded, buildModelLoadConfig } from './telemetry/events/model'
import { engineInstalled } from './telemetry/events/engine'
import { appUpdateAvailable, appUpdateApplied, appUpdateFailed } from './telemetry/events/app-update'
import { remoteAccessState } from './telemetry/events/remote'
import { checkDailyQueryRollups } from './telemetry/runtime/daily-query-rollups'
import { markEverLoadedModel } from './api/onboarding-routes'
import { SandboxRuntime } from './sandbox/runtime-install'
import { SandboxManager } from './sandbox/sandbox-manager'
import { sandboxSupported } from './sandbox/gate'
import { loadCore } from './native/load'
import type { GatewayOptions } from './gateway/gateway'

export interface BootOptions {
  /** The loaded config; its directory is the data dir. */
  store: ConfigStore
  version: string
  /** `--port`: wins over `--addr` and daemon.port, as a port on the configured host. */
  portFlag?: string
  /** `--addr <host:port>`: wins over the configured host and port. */
  addr?: string
  /** A port taken as given, over the three above; 0 picks a free one. Tests only: through parseListenAddr, which the
   *  flags go through, 0 reads as the default port. */
  listenPort?: number
  /** `--tunnel`: cloudflare-quick for this run, unpersisted, ungated (spec 30 §8.3). */
  tunnel: boolean
  /** Not `--no-open`; Settings → "Open browser on start" can still say no. */
  openBrowser: boolean
  /** `--print-token`. */
  printToken: boolean
  /** Load the last model once the boot scan is done (default). Off only in tests. */
  autoLoad?: boolean
  /** Ask npm for a newer TurboLLM after boot, and warm the install classification (default). Off only in tests. */
  checkAppUpdates?: boolean
  /** Turn off a Tailscale serve/funnel a previous run left on the ingress port (default). Off only in tests. */
  reconcileTailscale?: boolean
  /** Media generation's platform backends and clock; tests hand it the test backend and a manual clock. */
  media?: MediaBootOptions
  /** The gateway's timings (keep-alive cadence, engine-slot wait); tests shorten them. Absent: the shipped ones. */
  gateway?: GatewayOptions
}

export interface TeardownOptions {
  /** A restart's teardown: also stops every Code run and pauses every download, which would otherwise run on unseen in
   *  the restart keeper (cli.ts becomeKeeper). */
  forRestart?: boolean
  /** Started last and waited for beside the engines' shutdown (cli.ts's test-only stalls). */
  alsoWaitFor?: () => Promise<void>
}

export interface BootedDaemon {
  deps: Deps
  app: ReturnType<typeof createApp>
  /** The live listener: a bind retry, a rebind and a revert each replace it. */
  listener(): ReturnType<typeof serve>
  /** The teardown shared by a restart and a shutdown; resolves once the listener has closed. */
  close(opts?: TeardownOptions): Promise<void>
}

/** Builds and starts the daemon. The listener's bind is started, not awaited: deps.bindPort is set once it binds.
 *  Everything it starts runs in the order the daemon has always started it; the comments say where that order
 *  matters. The native core loads first, before any side effect: when it cannot, this throws its CoreLoadError and
 *  cli.ts exits 69 (P-5). */
export async function bootDaemon(opts: BootOptions): Promise<BootedDaemon> {
  loadCore()
  const { store, version } = opts
  // Make the user's configured GitHub token available to EVERY GitHub call in the process
  // (update checks, engine downloads), not just the ones that thread a token explicitly.
  // Read through the store on each call so a token saved in Settings takes effect immediately,
  // with no daemon restart. (cli.ts set it right after the config load, before its data-dir guard; nothing between
  // there and here calls GitHub, so first thing here is the same.)
  setGithubTokenProvider(() => store.snapshot().gh?.token ?? '')

  // Reap any engine processes orphaned by a previous daemon that didn't shut down
  // cleanly (terminal closed, killed, crashed) BEFORE we load anything — otherwise a
  // stale llama-server would still hold VRAM and keep draining its queue while this new
  // daemon shows "no model loaded". Best-effort; never blocks startup.
  const reaped = await reapStaleEngines(store.dir()).catch(() => 0)
  if (reaped > 0) console.log(`reaped ${reaped} orphaned engine process(es) from a previous run`)
  // Same idea for a cloudflared tunnel orphaned by an unclean previous shutdown — it
  // would otherwise keep a public URL alive pointing at a port nothing still serves.
  try {
    const reapedTunnels = reapStaleTunnels(store.dir())
    if (reapedTunnels > 0) console.log(`reaped ${reapedTunnels} orphaned tunnel process(es) from a previous run`)
  } catch { /* best-effort */ }
  // system-state equivalent of the reap above (ADR-422): an unclean exit can leave a Tailscale
  // serve/funnel pointing at our ingress port. Deliberately UNGATED (runs regardless of
  // `remoteAccess.enabled` or the experimental flag) and keyed off OBSERVED status rather than
  // desired config (ADR-422 Phase 3 final review, finding I1) — config-keyed reconciliation had
  // a false negative whenever the provider was switched away from Tailscale, or the
  // experimental flag was turned off while `enabled: true` was still persisted, in both of
  // which cases nothing would ever have reconciled a real leftover funnel again. Started here
  // (fire-and-forget, so it never delays app boot) but its promise is captured and AWAITED
  // below, right before the supervisor's own enable() call — a comment asserting "this runs
  // before enable()" is not the same as an ordering guarantee, and two independent `tailscale`
  // CLI spawns racing the HTTP listen callback on a cold box is a real, not theoretical,
  // interleaving (ADR-422 Phase 3 final-review fix wave re-review, New Breakage #1): without the
  // await, reconcile's `serve … off` can land on the serve enable() just created, silently
  // un-exposing a tunnel the UI still reports as connected. If config genuinely still wants this
  // exact provider, enable() re-issues the identical serve/funnel command right after this
  // resolves, so the sequencing is at worst a harmless off-then-on, never a lost update.
  //
  // The ingress port is resolved against the port the main listener binds this boot (--port, else
  // --addr's port, else daemon.port: the parse in "Resolve listen address" below), not daemon.port.
  // Under `--port 6997` the configured 6996 left the default ingress on 6997 as well: remote access
  // then failed with EADDRINUSE, and this reconcile turned off a user's own `tailscale serve 6997`
  // pointing at this daemon. The manager is constructed with the same value.
  const bootIngressPort = (() => {
    const portFlag = opts.portFlag ?? ''
    const addr = portFlag ? `:${portFlag}` : (opts.addr ?? `:${store.snapshot().daemon.port}`)
    return resolveIngressPort(store.snapshot().remoteAccess.ingressPort, opts.listenPort ?? parseListenAddr(addr).port)
  })()
  const reconcileTailscalePromise = opts.reconcileTailscale === false
    ? Promise.resolve()
    : reconcileTailscale(bootIngressPort).then((acted) => {
      if (acted) console.log('reset a Tailscale serve/funnel left over from a previous run')
    }).catch(() => { /* best-effort, same posture as the other startup reaps above */ })
  // Same idea for terminal-agent CLI processes (claude/pi/opencode) orphaned by an unclean
  // previous shutdown — see terminal-manager.ts's pidfile-tracking header for why this
  // mattered in practice (found live: 11 leaked claude.exe processes after a day of testing).
  try {
    const reapedTerminals = reapStaleTerminals(store.dir())
    if (reapedTerminals > 0) console.log(`reaped ${reapedTerminals} orphaned terminal-agent process(es) from a previous run`)
  } catch { /* best-effort */ }
  // The export browser's profile (artifacts/screenshot.ts) that a daemon which died mid-export left in <dataDir>/run.
  try {
    const removedProfiles = reapStaleChromeProfiles(join(store.dir(), 'run'))
    if (removedProfiles > 0) console.log(`removed ${removedProfiles} export browser profile(s) left by a previous run`)
  } catch { /* best-effort */ }

  const registry = new Registry(store)
  // A zip or release install whose swap died half-way (the daemon exited between parking the old build and moving the
  // new one in), a rebuild the daemon's exit cut short, or a TurboQuant update cut off before its new build passed the
  // probe, left the engine's only build parked under a hidden name: put it back before anything looks for it.
  {
    const claimedBinPaths = [...registry.list().engines, ...registry.customSources()].map((e) => e.binPath)
    restoreParkedInstalls(join(store.dir(), 'engines'), claimedBinPaths)
    restoreInterruptedBuilds(join(store.dir(), 'engines'), claimedBinPaths, (l) => console.log(l))
    if (!restoreInterruptedTurboquantUpdate(join(store.dir(), 'engines')))
      console.warn('could not put back the TurboQuant build an interrupted update kept at engines/.turboquant-old; the next update or Install retries')
  }
  const pruned = registry.pruneDeadManagedBuilds()
  if (pruned > 0) console.log(`pruned ${pruned} dangling engine build(s)`)
  const provision = new ProvisionState()
  // In-app compile-from-source status (ADR-100): live phase + log tail while a build runs.
  const build = new BuildState()
  // Honest update checker (ADR-085): per-engine installed/latest/hasUpdate, in-memory cached.
  const updates = new UpdateChecker()
  const enginesDir = join(store.dir(), 'engines')
  // Android's own engine rows (BUG-01, QA_BUGS.md; ADR-462): the in-app SDK's engines, the spawned engines the APK
  // ships, and which one is active. A no-op everywhere else, returning before any await. It runs first: it must land
  // before seedDefaultEngines' "any engine already configured?" gate so a repaired/first-registered Android engine
  // correctly short-circuits the network-download seed path instead of racing it. `initialScan` and `scanner` are
  // declared below: the reconciler calls formatOf only after its first await.
  const androidEngineSetup = reconcileAndroidEngines({
    registry,
    store,
    env: process.env,
    readSdk: readSdkEngines,
    formatOf: async () => {
      await initialScan
      return (key) => scanner.get(key)?.format
    },
  })
  void androidEngineSetup
    .then(() => seedDefaultEngines(registry, enginesDir, provision, store))
    .then(() => registry.ensureProbed())
  const manager = new Manager(store)
  // The idle unload (Settings → Idle timeout) waits while a chat needs the model (chatTurns.holdsEngine). The engine's
  // generation count covers a turn's requests and approval waits, not the auto-compaction before them, a manual
  // compaction, or the reply's title and memory calls after it. The desktop daemon and the Android app both start here.
  const chatTurns = new ChatTurns()
  const chatRuns = new ChatRuns()
  manager.holdsEngine = () => chatTurns.holdsEngine()
  const scanner = new Scanner(store)
  // First-run seed (ADR-092): if no model dirs are configured and the HF hub cache
  // exists, adopt it as the default so pre-existing HF models show up. One-time only;
  // triggers its own rescan. Must run BEFORE the background rescan below.
  seedDefaultModelDir(store, scanner)
  ensureAndroidModelsDir(store) // the app's imported-models folder; no-op elsewhere
  const initialScan = scanner.rescan() // discover models in the background; never rejects, awaited by auto-load
  const hashes = new HashStore(store.dir())
  // Android only: sql.js's WASM module must finish loading before the first ConversationStore
  // construction below — openSqlDb() (sqlite-adapter.ts) is synchronous and throws if this
  // hasn't resolved yet. A no-op on every other platform.
  await preloadSqlJs()
  const db = announceChatStoreChanges(new ConversationStore(store.dir()))
  // Files kept in chat folders (GitHub #341): rows in `db`, bytes in <data folder>/folder-files (ADR-215).
  const folderFiles = new FolderFileService({ db, blobs: new FolderFileBlobs(store.dir()), dataDir: store.dir() })
  const hf = new HfClient(() => store.snapshot().hf.token, version)
  // A completed download triggers a rescan so the new model shows up in the library.
  const downloads = new DownloadManager(
    store,
    () => void scanner.rescan(),
    () => hf.authHeaders(),
    (repo, rfilename, rev) => hf.expandModelFiles(repo, rfilename, rev),
  )
  // Auto-benchmark + auto-tune runner (Differentiator #2, spec 09). Owns the engine
  // exclusively for a run; reuses manager/profile control rather than reimplementing it.
  const bench = new BenchRunner(manager, store, scanner, registry, version, hf)
  // ComfyUI GPU coordinator (push): the installed ComfyUI gate node calls
  // /api/v1/comfyui/acquire|release to unload/reload the model around renders. Event-
  // driven — no polling. No-op until enabled in Settings + the node is installed.
  // Every collaborator is given here. Auto-tune's probes bypass the pre-start hook, so a render cancels a running
  // auto-tune. The reload when a render ends checks its engine against the registry: an update or purge during the
  // render can remove it and its files, or move it to a new build folder. The gateway is built after the guard (it
  // takes the guard), so its ports are bound once it exists, below.
  const comfyGateway = bindableGateway()
  const comfy = new ComfyGuard({
    store,
    manager,
    http: globalThis.fetch,
    clock: systemGuardClock,
    autoTune: bench,
    engineLookup: (id) => registry.get(id),
    ...comfyGateway.ports,
  })
  // Gateway intelligence (v0.6.0): auto model-swap router. Resolves the `model`
  // field in /v1/* requests and loads the matching model if not already running.
  // Turbo Link (ADR-376): the peer's cache of what each linked host currently has. Handed to
  // the router as its 6th argument — WITHOUT it, `ModelRouter.resolveRemote` short-circuits and
  // a qualified `<machine>/<model>` id silently falls through to local resolution, i.e. answers
  // with the wrong weights instead of failing loudly. It is the proxy in gateway.ts that makes
  // switching it on safe. The link source is read LAZILY: `deps.links` is constructed further
  // down (it needs the assembled Deps), and the catalog is only ever consulted at request time.
  // The experimental gate (Settings → Experimental, ADR-376) is injected as a live getter,
  // not a boot-time snapshot — same shape as `isRoutinesEnabled` below. Gating the catalog is
  // what makes remote models vanish from `/v1/models`, `ModelRouter`, chat and
  // `turbollm launch claude` the instant the flag goes off, with no restart.
  // It calls `isTurboLinkEnabled` rather than reading the config field inline: that helper is
  // the ONE symbol a reviewer greps to find every gate in this feature (link/gate.ts), and a
  // production wiring site that spells the check out by hand is exactly the one that would not
  // show up in that grep. It also brings the helper's optional chaining and `=== true`, so a
  // config that never went through normalize() reads "off" instead of throwing inside
  // `isUsable` on every /v1/models. `deps` is read lazily here, same as `list` above.
  const remoteCatalog = new RemoteCatalog(
    { list: () => deps.links?.list() ?? [] },
    { isEnabled: () => isTurboLinkEnabled(deps) },
  )
  const modelRouter = new ModelRouter(store, registry, manager, scanner, comfy, remoteCatalog)
  // The guard reaches the router for three things: a render force-stops the gateway's extra pool slots too (keep-N
  // chat models, embedding / Laya side models, which hold VRAM of their own); the reload when a render ends runs under
  // the gateway's swap lock, so a gateway request for that model waits for it instead of evicting it or loading a
  // second copy; and that reload is recorded by the router as the model last loaded (the Manager records nothing).
  comfyGateway.bind(modelRouter)
  // Requests held while the GPU is held (the generation queue or the gate node) look again whenever the hold changes.
  comfy.onChange(() => modelRouter.gpuHoldChanged())
  // Auto-tune and the pool keep out of each other's way (scalability review 1.7): a tune does not start beside a pool
  // model, whose VRAM its probes would count as their own, and the router loads nothing while a tune runs.
  bench.setPool(modelRouter)
  modelRouter.setAutoTune(bench)
  // Tool registry (v0.7.0): built-in tools + MCP host. Syncs MCP servers from config.
  // Routine tools (Phase 4): `db` structurally satisfies RoutineToolsStore (createRoutine/
  // getRoutine/listRoutines/updateRoutine/deleteRoutine/listRoutineRuns all exist on
  // ConversationStore per Phase 1) — passed directly, no adapter needed.
  // Agent tools: `store` structurally satisfies AgentToolsStore (snapshot/update over
  // customAgents) — same "pass the real store, no adapter" pattern.
  // Model tool: `scanner` structurally satisfies ModelToolsStore (list()) — same pattern again.
  const toolRegistry = new ToolRegistry(store.snapshot().tools, db, async (routineId) =>
    // The REAL backing, not a stub: Phase 2 shipped RoutineScheduler.runNow, the same in-process
    // call POST /api/v1/routines/:id/run-now makes. `routineScheduler` is declared BELOW this line
    // — referenced inside a closure that only ever runs after boot completes, so the TDZ is never
    // hit. runNow is synchronous by design (00-conventions.md §3: never block a request); this
    // arrow supplies the Promise shape RunRoutineNowFn asks for.
    routineScheduler.runNow(routineId),
    store,
    scanner,
    // Routines is experimental, off by default (config.ts's `daemon.experimental.routines`) — a
    // live getter, not a one-time snapshot, so flipping it in Settings → Experimental takes effect
    // on the very next create_routine call with no daemon restart.
    () => store.snapshot().daemon.experimental.routines,
    store.dir(),
  )
  void (async () => {
    const cfg = store.snapshot()
    await toolRegistry.syncMcpServers(cfg.mcp.servers)
    void toolRegistry.buildToolDefinitions()
  })()
  const startedAt = Date.now()
  // App self-update checker (F-006, ADR-031): is a newer TurboLLM published on npm than
  // the version we're running? Informational only — npm does the upgrade. The route serves
  // this cache offline-first; the startup check below warms it so the chip is ready.
  // None in the packaged Android app: it updates through the Play Store (classifyInstall's
  // 'android'), nothing there can apply an npm release, and the check reached
  // registry.npmjs.org from the phone at every launch and every stale Settings read. Without a
  // checker the route answers "no update" (it already did for this case). Termux is an npm
  // install and keeps it. Nor in a test daemon (checkAppUpdates false), which reaches nothing beyond loopback.
  const checkAppUpdates = opts.checkAppUpdates !== false
  const appUpdates = packagedAndroidApp() || !checkAppUpdates ? undefined : new AppUpdateChecker(version)
  // Pluggable chat storage (spec 27 §4.5): compose the tenant-dispatching router here. A
  // misconfigured adapter must stop the daemon with a message the operator can act on —
  // never surface later as mysterious per-request failures, and never silently fall back
  // to SQLite for tenants the operator configured to go elsewhere.
  let chatStore: Awaited<ReturnType<typeof buildChatStore>>
  try {
    chatStore = await buildChatStore(store.snapshot().chatStore, db.chatStore, store.dir())
  } catch (e) {
    console.error(`[fatal] ${(e as Error).message}`)
    console.error('[fatal] Fix `chatStore` in config.json, or set { "kind": "sqlite" }, then restart.')
    process.exit(1)
  }
  // `requestRestart` is attached after the server is created (it must close over it).
  const deps: Deps = { store, registry, manager, scanner, hashes, db, chatStore, chatTurns, chatRuns, folderFiles, provision, build, updates, appUpdates, hf, downloads, bench, modelRouter, comfy, remoteCatalog, tools: toolRegistry, version, startedAt, shells: createShellCatalog() }
  // Media generation (media/media-boot.ts): its store, queue and backends, and boot recovery of an interrupted run.
  deps.media = await bootMedia({ db, store, gpu: { guard: comfy, manager }, media: opts.media, downloads })
  // The Python sandbox's runtime (GitHub #52). Downloads nothing until the user turns the sandbox on and confirms.
  if (sandboxSupported()) {
    deps.sandboxRuntime = new SandboxRuntime({ runtimesDir: () => join(store.dir(), 'runtimes') })
    deps.sandbox = new SandboxManager({ runtime: deps.sandboxRuntime })
  }
  // One gate per engine process (scalability review 1.1), each sized to ITS running engine's own slot
  // count, re-read on every admission (a model swap changes it). `Infinity` when the engine advertises
  // no `--parallel` — see Manager.parallelSlots() for why that is not 1. `deps.gate` is the primary's:
  // every in-app caller talks to the primary; the gateway takes the routed engine's through gateFor.
  const engineGates = new EngineGates()
  deps.gate = engineGates.for(manager)
  deps.gateFor = (engine) => engineGates.for(engine)
  // Eviction reads the gates too: a request queued on, or holding, an engine's gate keeps it loaded (review M2).
  modelRouter.setGates(deps.gateFor)
  deps.agentTasks = new AgentTaskState()
  // Developer request log (issue #211 follow-up): sized off config so a raised `maxEntries`
  // (Settings) takes effect on next restart, same as other config-shaped-at-boot values here.
  // `enabled`/`captureBodies` are read live off the store by the capture sites themselves (never
  // baked into this instance), so toggling either in Settings takes effect on the very next
  // request with no restart needed.
  deps.requestLog = new RequestLog(store.snapshot().requestLog.maxEntries)
  // Speech-to-text (voice/voice-service.ts). Nothing starts here: whisper-server is spawned by the first
  // transcription and stopped again once it has gone unused, and close() stops it with the engines.
  // While an engine load or start is in flight, whisper treats free VRAM as none (OR-9); before every start it gives
  // the GPU back (releaseGpu, at most 5 s, OR-2/OR-18), and router placement and auto-tune read VRAM only after that
  // (OR-8, Manager.runStartListeners). A settings write reaches its GPU warm-up through the store (OR-24).
  const voice = new VoiceService({ store, engineStarting: () => Manager.anyStarting(), watchSettings: (onChange) => store.onUpdate(onChange) })
  deps.voice = voice
  const stopReleasingGpuOnEngineStart = Manager.addStartListener(() => voice.releaseGpu())
  // A voice message's words, from that same whisper, one job at a time after the reply (ADR-485 D1).
  deps.transcripts = new VoiceTranscripts({ db, voice })

  // App self-update apply state (spec 29 B.1). Two boot-time jobs:
  //  1. Record this daemon's launch identity (execPath/argv/cwd) so the detached update
  //     helper relaunches us exactly as we were started instead of guessing.
  //  2. Read — exactly once, then delete — the result file the helper wrote before it
  //     brought us back, so a completed or FAILED update is loud (a toast) rather than a
  //     version number that silently did or didn't change.
  deps.appUpdateProgress = new AppUpdateProgressState()
  writeRunState(store.dir(), version)
  const lastUpdateResult = consumeUpdateResult(store.dir())
  if (lastUpdateResult) deps.appUpdateProgress.adopt(lastUpdateResult)
  // Warm the install-method classification off the request path. Its one expensive signal is
  // `npm root -g`, a subprocess — memoized for the process lifetime, but the FIRST caller pays
  // for it, and that caller would otherwise be a routine `GET /api/v1/app/update` status poll
  // on whichever screen the user happened to open first. (A test daemon spawns no npm.)
  if (checkAppUpdates) setTimeout(() => void detectInstall().catch(() => {}), 2_000).unref()

  // Journey telemetry (ADR-299). Constructing it is unconditional and harmless —
  // the Emitter itself enforces consent and the kill switch, so there is no state
  // here that could leak if those checks were somehow skipped upstream.
  const telemetry = new Emitter({ dataDir: store.dir(), store, version, os: getSysInfo().os })
  deps.telemetry = telemetry
  // ORDER IS LOAD-BEARING (2026-08-21 data-integrity audit). `app_first_run` used to
  // sit on the deferred 3-second boot timer below, alongside the first queue flush.
  // That put it AFTER `seedDefaultEngines` (line ~301) had already settled, so on 108
  // of 319 machines the install's own `engine_installed` carried an EARLIER `ts` than
  // the `app_first_run` it was supposed to follow — median 7 seconds earlier. Every
  // ordered funnel in PostHog silently discarded those machines, turning a real ~13%
  // install→engine drop into a reported ~55% one. It was the single largest false
  // signal in the whole dataset, and it was a timer, not a user.
  //
  // Emitted here instead, synchronously, next to `dailyActive()` — which has always
  // done the same ledger read/write on this exact line with no ill effect, so the
  // "defer it so a slow disk cannot delay the listen socket" reasoning that put it on
  // the timer never actually applied to the claim itself, only to the network flush
  // (which stays deferred below). Nothing between here and the seed can emit, so this
  // is now provably the first event any install ever sends.
  telemetry.once('app_first_run')
  telemetry.dailyActive()
  // model_first_load (ADR-299): the single most valuable journey event — the only
  // signal separating "never tried" from "tried and it broke". Observed at
  // Manager's atomic swap point rather than at the two routes.ts call sites,
  // which fire load() without awaiting and so cannot see the outcome.
  manager.onLoadSettled = (ok, err, opts, stopped) => {
    // A load the user (or a shutdown) stopped did not fail: no failure reason or code, and no `error` event below.
    const outcome = ok ? 'ok' : stopped ? 'cancelled' : 'fail'
    const failure = outcome === 'fail' ? { failReason: classifyLoadFailure(err), errorCode: classifyLoadErrorCode(err) } : {}
    // ── Re-stamp every config-file harness with the model that just loaded ──────────────────────
    // Config-file harnesses (pi/opencode/kilo/openclaw) learn a model's context window ONLY from the
    // config we write. `prepareConfig` runs at LAUNCH, so it can only be right about the model loaded
    // at that moment; every other model falls back to its native maximum. Swap models and the harness
    // reads a file describing the previous state — founder-reported twice: pi showed 262144 (native)
    // for a model the engine had actually loaded at 200704, then again at 163328.
    //
    // The first attempt at this fix hooked the Code TOOLBAR's load handler, which was the wrong layer:
    // it only fires for loads started from that one screen, so a load from the Models screen, an
    // auto-swap, a routine's model swap, or startup auto-load all left the config stale — which is
    // exactly how the bug survived being "fixed". `onLoadSettled` is the daemon's single observer for
    // EVERY load path, which is why it belongs here.
    //
    // Same contract as this callback's other observers: best-effort, never allowed to break a load.
    if (ok) {
      void (async () => {
        try {
          const st = manager.status()
          if (st.state !== 'running' || !st.model?.key) return
          // `scanner.list()` returns RAW entries with no `configuredCtx` — that field is computed, not
          // stored. Resolving it here is what makes an UNLOADED model advertise the window it would
          // really load with instead of its metadata ceiling. Without this the sync silently
          // overwrote the launcher's correct values with nativeCtx on every single load.
          const activeEngineId = registry.active()?.id ?? ''
          const cfg = store.snapshot()
          const sys = getSysInfo()
          const models = scanner.list().models.map((m) => ({
            ...m,
            configuredCtx: configuredCtx(cfg, m, activeEngineId, sys),
          }))
          for (const target of CONFIG_FILE_HARNESSES) {
            await syncHarnessModelConfig(target, {
              // The BOUND port (what `turbollm launch` wired, via the pidfile), not daemon.port —
              // they differ under --port/--addr, and isAlreadyWired would then skip every resync.
              // The same for the host: the bound address the pidfile records, which launch wires
              // when it is a loopback one other than 127.0.0.1 (`--addr [::1]:6996`).
              port,
              host: readPidfile(store.dir())?.host,
              pinnedModel: st.model.key,
              modelName: st.model.name ?? st.model.key,
              modelCtx: st.model.ctx,
              models,
            })
          }
        } catch { /* a harness config we cannot rewrite must never affect the load */ }
      })()
    }
    // The onboarding entry predicate (spec 25 §3): once ANY load has ever
    // succeeded, the wizard never shows again, regardless of `onboarding.status`.
    // A no-op past the first success (markEverLoadedModel checks before writing).
    if (ok) markEverLoadedModel(store)
    // model_load (spec 23 §3.3, ADR-333): fires on EVERY load, not just the first
    // (model_first_load, retired here — the funnel's "first load" is now derivable
    // as the first model_load per machine, matching the "journey derived from real
    // events" principle the whole redesign is built on, spec 23 §4). Config is
    // included only when a real model entry + resolved profile were both available
    // — the transitional dev-model fallback path has neither, and a partial/
    // fabricated config would be worse than an honestly absent one.
    const entry = scanner.get(opts.model.key)
    if (entry && opts.profile) {
      const vram = estimateVram(opts.profile, entry, getSysInfo())
      emit(telemetry, modelLoad, {
        outcome,
        ...failure,
        trigger: opts.trigger ?? 'manual',
        ...buildModelLoadConfig(entry, opts.profile, opts.engine, vram),
      })
    } else {
      emit(telemetry, modelLoad, {
        outcome,
        ...failure,
        trigger: opts.trigger ?? 'manual',
      })
    }
    // `error` (telemetry-review follow-up, previously never wired to anything):
    // an ongoing crash signal, deliberately NOT once-only — every engine failure
    // after the first is still real "what is failing?" data, unlike a once-ever
    // milestone.
    if (outcome === 'fail') telemetry.error(classifyEngineErrorFingerprint(err))
  }
  // Auto-tune's sweep is a SEPARATE path to a first load (Manager.start(), not
  // .load()) — a user whose first real model interaction is "let auto-tune find
  // the best settings" would otherwise never trigger model_first_load at all.
  // bench.ts reports its own outcome once the sweep concludes, since its internal
  // search probes are individually expected to fail sometimes and must not be
  // hooked the same way as a real load without corrupting the signal.
  bench.telemetry = telemetry
  // engine_installed / model_downloaded (spec 23 §4, ADR-333): where setup breaks —
  // promoted out of onboarding_step (deleted, Phase 7) into their own first-class
  // events; PostHog now derives the funnel from these directly instead of steps
  // packed into one event's parameter space. Downloads additionally distinguish
  // 'cancelled', because a user who abandons a download deliberately is not the
  // same signal as one whose download broke, and conflating them reads a choice
  // as a product defect.
  // `build.onSettled` deliberately has no equivalent event here: seedDefaultEngines
  // only ever calls provision, never build, so building from source is a later
  // manual action and was never part of the onboarding path this measures.
  // `failReason` (telemetry-review follow-up): ProvisionState now classifies its own
  // failure via `classifyProvisionFailure` before it ever reaches this observer — see
  // provision-state.ts's `fail()` — so this call site still never touches free text.
  provision.onSettled = (ok, trigger, failReason) =>
    emit(telemetry, engineInstalled, { outcome: ok ? 'ok' : 'fail', trigger, ...(failReason ? { failReason } : {}) })
  downloads.onSettled = (outcome) => {
    emit(telemetry, modelDownloaded, { outcome })
    // `error` (telemetry-review follow-up): only one ERROR_FINGERPRINTS bucket exists
    // for this ('download_failed'), so no text classification is needed here — a
    // deliberate abandon (AbortError → 'cancelled') is a choice, not a failure, and
    // must not count as one.
    if (outcome === 'fail') telemetry.error('download_failed')
  }
  // `error` (telemetry-review follow-up): compiling an engine from source is a later,
  // manual, advanced-user action (ADR-323) — unlike engine_install/model_download it
  // was never part of the onboarding funnel, but a build failure is still a real
  // crash-adjacent signal worth the single 'build_failed' fingerprint. No onboarding_step
  // here, on purpose — see the ADR-323 comment above for why build isn't part of that funnel.
  // 'cancelled' deliberately does NOT emit 'error' (PR #105 review finding) — a build
  // the user aborted themselves is a choice, not a crash.
  build.onSettled = (outcome) => {
    // Every outcome is now reported, not just the failures (2026-08-21 data-integrity
    // audit). Emitting only on failure left 93 `build_failed` events with no
    // denominator: there was literally no way to ask what fraction of compiles
    // succeed, which is the only question that matters for a feature whose whole
    // risk is "does it build on the user's machine". Reuses `engine_installed` with
    // trigger:'build' rather than adding a fourth engine event — the outcome shape
    // is identical and a separate name would just be another thing to join.
    emit(telemetry, engineInstalled, { outcome, trigger: 'build' })
    if (outcome === 'fail') telemetry.error('build_failed')
  }
  // Deferred so a slow or failing network cannot delay the listen socket; unref'd so
  // it never holds the process open (ADR-009: telemetry is not a failure mode).
  // `app_first_run` no longer rides this timer — see the ordering comment where the
  // Emitter is constructed for why it must precede the engine seed.
  const telemetryLevel = () => store.snapshot().telemetry.level
  const bootFlushTimer = setTimeout(() => void flush(store.dir(), telemetryLevel), 3_000)
  bootFlushTimer.unref()
  // Recurring flush (ADR-299) — found missing during live end-to-end testing, not
  // designed in from the start. Without this, the 3-second boot flush above is the
  // ONLY time this daemon ever drains the queue: events would enqueue correctly
  // for the entire life of the process but almost never actually reach the Worker,
  // since a real user's consent decision — and therefore any meaningful activity —
  // virtually always happens well after the 3-second mark. Every unit test passed
  // because they call flush() directly; nothing exercised the daemon's own
  // scheduling of it. Re-reads the level fresh on every tick (not the value at
  // startup), so a mid-session opt-out is honoured on the very next flush. These four are daemonTicks (unref'd):
  // the restart keeper stops them, where they ran on with the consent and counts from before the restart
  // (util/daemon-ticks.ts).
  daemonTick(() => void flush(store.dir(), telemetryLevel), 5 * 60_000)
  // Daily-usage rollover (telemetry-review follow-up): rides the same interval as the
  // queue flush above. Without this, a feature used only on a user's LAST active day
  // would never roll over — `useFeature` only rolls a feature's tally over the next
  // time THAT SAME feature is used, which may never happen again for an install that
  // stops running. Same unref()/best-effort reasoning as the flush interval.
  // daily_active rides it too: boot was its only call, so a daemon left running across
  // midnight never reported the following days (idempotent per day via the ledger).
  daemonTick(() => { telemetry.dailyActive(); telemetry.flushDailyUsage() }, 5 * 60_000)
  // ui_daily (spec 23 §3.8): same in-memory-accumulator/periodic-flush shape as
  // feature_used_daily above, just keyed on screen instead of feature.
  daemonTick(() => telemetry.flushUiDailyUsage(), 5 * 60_000)
  // chat_daily/gateway_daily/code_daily (spec 23 §3.4-3.6, ADR-333): same rollover
  // reasoning as flushDailyUsage above, but these three are read-only queries over
  // tables that already durably record everything needed (see
  // daily-query-rollups.ts) rather than an in-memory accumulator, so there is no
  // separate "persist what's in progress" call to also wire here.
  daemonTick(() => checkDailyQueryRollups(store.dir(), db, telemetry), 5 * 60_000)

  // Shared Code-session run registry (Task 5): the SAME instance backs both the live Code UI
  // routes (server.ts passes d.codeRuns into registerCodeRoutes) and in-app-pi Code Routine
  // execution (routines/code-runner.ts), so a routine's Code run is the same kind of observable
  // daemon-owned session a live one is.
  //
  // Skipped entirely on Android (import included): CodeRunManager pulls in code-session.ts,
  // which statically imports @earendil-works/pi-ai/pi-coding-agent — a dependency chain that
  // uses \p{...} Unicode-property regex syntax nodejs-mobile's ICU-limited Node build can't
  // even parse (crashes the whole daemon before any of its own code runs — confirmed live,
  // see TurboLLM Android's BLUEPRINT.md Spike D). Code/Agents needs node-pty (also
  // unavailable there) regardless, so this costs nothing real on that platform.
  // `d.codeRuns` is already optional and already defensively checked at every real call site
  // (routines/code-runner.ts: "Code execution is not available (codeRuns not wired)") — this
  // is an already-supported state, not a new one.
  //
  // code-run-manager.ts ships as its OWN tsup entry (see tsup.config.ts), loaded through a
  // specifier esbuild cannot follow, so this dynamic import can never pull the pi-coding-agent
  // chain into cli.js's own static output (a static import did exactly that once, confirmed
  // live). Same build pass as cli.js, so the modules both reach are one instance. The specifier is built
  // via pathToFileURL(join(...)) rather than `new URL('./relative', import.meta.url)` on
  // purpose — that two-argument form is a recognized esbuild asset-reference idiom (the same
  // one builtin.ts's WORKER_PATH deliberately relies on for `new Worker(url)`) and esbuild
  // resolves/inlines it at BUILD time even inside `import()`, defeating the whole point of a
  // lazy import — also confirmed live, the actual bug this works around.
  if (process.platform !== 'android') {
    const hereFile = fileURLToPath(import.meta.url)
    const isDev = hereFile.endsWith('.ts')
    const modPath = join(dirname(hereFile), isDev ? 'code' : '.', `code-run-manager${isDev ? '.ts' : '.js'}`)
    const { CodeRunManager } = await import(pathToFileURL(modPath).href)
    deps.codeRuns = new CodeRunManager(deps)
  }

  // Routine scheduler. executeRoutine covers every flavor now: chat and in-app-pi code (Phase 2)
  // plus terminal-`claude`-CLI code (Phase 3, dispatched to routines/cli-routine.ts as a top-level
  // sibling branch — see routines/execute.ts). Missed fires while the daemon was offline are
  // skipped and flagged, never backfilled (Phase 1).
  const routineScheduler = new RoutineScheduler({
    store: db,
    now: () => new Date(),
    runRoutine: (routine, run) => executeRoutine(deps, routine, run),
    // Kill switch (Settings → Experimental): a live getter, not a one-time snapshot, so flipping
    // the flag takes effect on the very next tick with no daemon restart.
    isRoutinesEnabled: () => store.snapshot().daemon.experimental.routines,
  })
  deps.routineScheduler = routineScheduler
  routineScheduler.start()

  // Turbo Link (ADR-376): peer-side poll loop over every linked host. Construction and
  // start() only need `deps.store`, not the bound socket, so — same convention as
  // codeRuns/routineScheduler just above — this runs before createApp(deps) rather than
  // after listen(); nothing here binds a port or touches the network beyond the outbound
  // hello probes that start() immediately kicks off (LinkClient is timeout-bounded and
  // never throws, so a bad/unreachable link cannot block startup).
  // The catalog rides the SAME poll tick: one loop, one set of outbound calls, and the models
  // are refreshed only after each link's status has been updated by that tick's probe.
  // `isEnabled` is a live getter (Settings → Experimental can flip it with no restart, and a
  // restart takes TurboLLM offline mid-session). While it is off, start() arms an inert timer
  // and nothing polls: no outbound probe, no config rewrite. The `links` in config are left
  // exactly where they are.
  // Same `isTurboLinkEnabled` call as the catalog above, and for the same reason: one grepped
  // symbol, one definition of what "on" means, no second hand-spelled copy to drift from it.
  deps.links = new LinkManager(deps, {
    catalog: remoteCatalog,
    isEnabled: () => isTurboLinkEnabled(deps),
  })
  deps.links.start()

  // Safety-net watchdog for the interactive (ask/plan) claude_cli routine path
  // (cli-interactive-runner.ts) — catches a parked run whose live terminal died without ever
  // reporting back (idle-killed, or this exact restart just now killed it), or that's been sitting
  // unanswered too long. Runs once immediately (a restart-orphaned run must not wait a full
  // interval to be caught) and then on a short interval, same shape as updateScheduler/
  // routineScheduler's own self-scheduled ticks.
  const cliInteractiveSweepDeps: CliInteractiveSweepDeps = {
    store: db,
    now: () => new Date(),
    loadExplicit: (modelKey, overrides, opts) => modelRouter.loadExplicit(modelKey, overrides, opts),
    reloadAfterRender: (modelKey, routineModelKey) => modelRouter.reloadAfterRender(modelKey, routineModelKey),
    // Keyed by the run's Code session id, mapped to the manager's own terminal id (see the helper).
    ...terminalLookupsBySession(() => getTerminalManager(deps)),
    releaseParked: (routineId, runId) => routineScheduler.releaseParked(routineId, runId),
  }
  sweepInteractiveCliRuns(cliInteractiveSweepDeps)
  const cliInteractiveSweepTimer = setInterval(() => sweepInteractiveCliRuns(cliInteractiveSweepDeps), 30_000)
  cliInteractiveSweepTimer.unref()

  const app = createApp(deps, { gateway: opts.gateway })

  // Remote access (ADR-422). Config is the source of truth; `--tunnel` is a per-run override
  // meaning "cloudflare-quick for this run, don't persist" — kept ungated because
  // deploy/kaggle/serve.sh and deploy/runpod/Dockerfile both depend on it and cannot flip a
  // UI toggle (spec 30 §8.3).
  const tunnelFlag = opts.tunnel
  // A persisted `remoteAccess.enabled: true` only auto-starts the supervisor when the
  // experimental flag is ALSO on (spec 30 §8.1: "the supervisor does not run" with the flag
  // off). `--tunnel` remains the one ungated override (§8.3) — it bypasses BOTH the flag and
  // the persisted `enabled` field entirely, exactly as it does today.
  const remoteWanted = tunnelFlag || (isRemoteAccessEnabled(deps) && store.snapshot().remoteAccess.enabled)
  // With the flag off, a leftover `enabled: true` is cleared rather than kept for later (see the helper).
  clearEnabledWhileFlagOff(deps)

  // Fires on EVERY transition into 'connected' — the very first connect and every automatic
  // reconnect after a restart (ADR-422 Phase 2 final review, Critical finding C2). Without this,
  // a headless operator (Kaggle, RunPod — no UI, and /api/v1/remote/status refuses while the
  // experimental flag is off) has no way to discover a rolled URL after a reconnect: previously
  // this print only ever ran once, inside the initial `remote.enable().then(...)` chain below.
  // `remote` is referenced here before its own declaration below — safe, because this function is
  // only ever CALLED later (asynchronously, from inside RemoteAccessManager.set()), by which point
  // `remote` has long since been assigned.
  let lastWiredServer: unknown = null
  function onRemoteState(s: RemoteState): void {
    // Provider-choice + state-transition telemetry (ADR-422 Phase 5 Task 22), gated to exactly
    // the two transitions the plan asks for — 'connected' is steady state and would flood,
    // 'off'/'starting' are not transitions worth a funnel over. Emitted HERE rather than from
    // `RemoteAccessManager.set()` itself, for the same reason the `lastUrl` persistence below
    // lives here and not in the manager: `onRemoteState` already fires on every `set()` call, so
    // this reproduces the manager's telemetry-free-by-design boundary (see the comment on the
    // `store.update` block further down) without adding a new dependency to it.
    //
    // Never the free-text `s.lastError`/`s.reason` — see telemetry/events/remote.ts's doc
    // comment for why neither string can be made safe to emit (spec 30 §9: no URL, hostname,
    // token or tailnet name, and an arbitrary child-process/Node error message can contain any
    // of those).
    if (s.kind === 'reconnecting' || s.kind === 'failed') {
      emit(telemetry, remoteAccessState, {
        provider: tunnelFlag ? 'cloudflare-quick' : store.snapshot().remoteAccess.provider,
        state: s.kind,
      })
    }
    // A terminal WebSocket that came over remote access outlives the ingress: once Stop (or a give-up)
    // has taken the ingress down, drop it (see the function). A reconnect keeps the ingress up.
    dropStaleTerminalSockets(deps)
    if (s.kind !== 'connected') return
    // cloudflared's local leg targets the INGRESS server, not the main one (Phase 1 Task 3's fix
    // round). A fresh server instance only appears after a disable()+enable() cycle — a
    // provider-only crash-restart reuses the already-bound ingress — so dedupe on identity to
    // avoid registering the WebSocket 'upgrade' handler twice on the same server.
    if (remote.server && remote.server !== lastWiredServer) {
      registerTerminalWs(remote.server as unknown as import('http').Server, deps)
      lastWiredServer = remote.server
    }
    console.log(`  Tunnel:  ${s.url}`)
    // I1 (Phase 5 final review): this used to print (and mint, via provisionTunnelApiKey) an
    // ORDINARY, ungranted, full-access key on every connect, including one this same request
    // already minted a scoped `remote`-kind token for via `/api/v1/remote/start`
    // (provisionRemoteApiKey) — two live credentials for the same URL, only one of which is
    // capability-checked (grantKind === 'remote') or revoked by `/stop`
    // (`revokeRemoteKeys` filters on grantKind, so the console key survives remote access being
    // turned off). `remoteAccess.enabled` is persisted true exactly when a UI/config-managed
    // connect is driving this — either `/start` just set it (this call), or it was already true
    // from a previous session and this is an automatic reconnect — so gating on it here leaves
    // the console-printed, ungranted key for the ONE case that has no other way to get a
    // credential at all: the headless `--tunnel` override, which deliberately bypasses both the
    // experimental flag and the persisted `enabled` field (see the comment at `tunnelFlag`'s
    // declaration above).
    if (!store.snapshot().remoteAccess.enabled) {
      tunnelToken ??= provisionTunnelApiKey(deps)
      console.log(`  Token:   ${tunnelToken}`)
      console.log(`           (required for anyone using this tunnel URL)`)
      console.log(``)
    }
    // spec 30 §2.4: "The last known URL persists in config.json so a daemon restart shows it
    // immediately, flagged stale until the first successful probe" (ADR-422 final review,
    // Important finding I4). Done here rather than by threading a config-store reference into
    // RemoteAccessManager — cli.ts already has `store` in scope, and this keeps the manager free
    // of a new dependency for a concern that's purely about persistence, not supervision.
    try {
      store.update((cfg) => {
        cfg.remoteAccess.lastUrl = s.url
        // The provider actually running, which `--tunnel` can make differ from the saved one:
        // auth.ts's served-host check falls back to lastUrl only when Serve saved it.
        cfg.remoteAccess.lastUrlProvider = remote.activeProvider()
      })
    } catch {
      /* best-effort — never fail a connect over a persistence hiccup */
    }
  }

  const remote = new RemoteAccessManager({
    app,
    ingressPort: bootIngressPort, // resolved against the bound port, see the Tailscale reconcile above
    // `--tunnel` is a per-run override meaning cloudflare-quick, don't persist (spec 30 §8.3).
    makeProvider: () => makeProvider(tunnelFlag ? 'cloudflare-quick' : store.snapshot().remoteAccess.provider, deps),
    probe: (url) => probeUrl(url),
    onState: onRemoteState,
  })
  deps.remote = remote

  await registerCodeRoutesIfSupported(app, deps)
  // Data retention (scalability review 2.4, chat/retention.ts): old gateway usage folds into daily totals and each
  // routine keeps its newest runs. Started after the Code routes, which hand it the Code session delete's cleanup
  // (deps.deleteCodeSession); its first sweep waits a minute, clear of boot.
  const retentionSweeper = new RetentionSweeper({
    db,
    settings: () => store.snapshot().retention,
    deleteCodeSession: deps.deleteCodeSession,
    log: (line) => console.log(line),
  })
  retentionSweeper.start()
  // Chat images as files (scalability review 2.7, chat/attachment-janitor.ts): moves images stored inline before 2.7
  // into files, and deletes files no message names any more. Its first run waits two minutes, clear of boot.
  const attachmentJanitor = new AttachmentJanitor({
    db,
    folderFiles,
    media: deps.media.store,
    thumbnails: deps.media.gallery?.thumbnails,
    log: (line) => console.log(line),
    warn: stderrWarn,
  })
  attachmentJanitor.start()
  // Chat search's full-text index (scalability review 2.2, chat/search-index-backfill.ts): the rows written before it
  // existed are indexed in the background, a batch per transaction, starting a few seconds after boot; search uses
  // LIKE until it is done.
  const searchIndexBackfill = new SearchIndexBackfill({
    db,
    log: (line) => console.log(line),
  })
  searchIndexBackfill.start()
  // Must be registered last — it's a catch-all `GET /*`, and Hono shadows any route added
  // after an overlapping catch-all (see registerSpaFallback's doc comment in server.ts).
  registerSpaFallback(app)

  // Warm the app-update cache shortly after boot (ADR-031: "once per daemon start") so the
  // Settings chip is ready without the user clicking refresh. Offline-silent; unref'd so it
  // never holds the process open. The 24h re-check is on-demand when the cache goes stale.
  if (appUpdates) setTimeout(() => {
    void appUpdates
      .check(AbortSignal.timeout(10_000))
      .then(async (status) => {
        // spec 29 B.5: the "an update exists on this machine" signal — the denominator
        // complaint #3 ("existing users never update") was never measurable without.
        // Once per daemon start, and only on a REAL answer (an offline check reports
        // hasUpdate: false, which must not be counted as "no update was available").
        if (!status.hasUpdate) return
        const info = await detectInstall()
        emit(telemetry, appUpdateAvailable, { method: info.method, canSelfUpdate: info.canSelfUpdate })
      })
      .catch(() => {})
  }, 5_000).unref()

  // The outcome of an update applied by the PREVIOUS run of this daemon. It can only be
  // reported from here: the process that ran the update exited so the installer could
  // overwrite its own package files, so "did it work?" is a fact this boot inherits from
  // the helper's result file (consumed above) rather than something the updating process
  // could ever have sent itself.
  if (lastUpdateResult) {
    const method = lastUpdateResult.method ?? 'unknown'
    if (lastUpdateResult.state === 'done') emit(telemetry, appUpdateApplied, { method })
    else if (lastUpdateResult.state === 'failed') {
      emit(telemetry, appUpdateFailed, { method, reason: classifyUpdateFailure(lastUpdateResult.error) })
    }
  }

  // Background auto-update checker (ADR-085, Phase 6): runs shortly after boot + every
  // ~24h. Refreshes per-engine update status; for 'auto' engines with an available update
  // AND an idle engine it applies the rollback-safe update. 'notify' just keeps the badge
  // fresh; 'off' is skipped. Don't auto-apply while ComfyUI holds the GPU, nor to the engine auto-tune is running on.
  const updateScheduler = new UpdateScheduler({
    store,
    registry,
    manager,
    updates,
    tuningEngine: () => bench.tuningEngine(),
    poolGenerating: () => modelRouter.poolGenerating(),
    applyUpdate: async (engine) => {
      if (comfy.isBlocked()) return // ComfyUI owns the GPU — don't swap engines under it
      await applyEngineUpdate({ store, registry, manager, provision, updates, modelRouter, workBusy: () => engineWorkBusy(deps) }, engine)
    },
  })
  updateScheduler.start()

  // ── Resolve listen address ────────────────────────────────────────────────────
  const cfg = store.snapshot()
  const defaultHost = cfg.daemon.lanBind ? '0.0.0.0' : (cfg.daemon.host || '127.0.0.1')

  // --port <n> is a convenience shorthand; --addr <h:p> is the full override. (bootIngressPort,
  // above, reads the port the same way; keep the two in step.)
  const portFlag = opts.portFlag ?? ''
  let addr: string
  if (portFlag) {
    addr = `${defaultHost}:${portFlag}`
  } else {
    addr = opts.addr ?? `${defaultHost}:${cfg.daemon.port}`
  }
  // The host bare, as serve() binds it; an IPv6 literal is bracketed only where it goes into a URL
  // (listen(), parseListenAddr).
  const listenAddr = parseListenAddr(addr)
  // Mutable so an in-place LAN/port rebind can re-point the listener without a full restart.
  let host = listenAddr.host
  let port = opts.listenPort ?? listenAddr.port // listenPort: see BootOptions (tests' free port)

  // Headless bootstrap key: on a non-loopback bind with requireApiKey on and no key ever
  // minted, mint exactly one now so a remote/headless operator (a Docker container, where
  // binding 0.0.0.0 is mandatory for `-p` to publish anything, and `docker logs` is the only
  // way in) has a credential at all — see provisionBootstrapApiKey. Null on every other
  // boot; printed in the startup banner below, the one moment it's readable.
  const bootstrapKey = provisionBootstrapApiKey(deps, host)

  // Operator override for the address minted into Turbo Link strings / chat-share URLs
  // (net.ts). Surfaced in the banner so it's never a silent guess.
  const advertisedHost = getAdvertisedHost()

  // ── Cross-platform browser open ───────────────────────────────────────────────
  function openBrowser(url: string): void {
    let cmd: string
    let args: string[]
    if (process.platform === 'win32') {
      // `start` is a shell built-in; must go through cmd.exe.
      // The empty string after `start` is the window title (required when the
      // first arg might look like a flag to cmd).
      cmd = 'cmd'
      args = ['/c', 'start', '', url]
    } else if (process.platform === 'darwin') {
      cmd = 'open'
      args = [url]
    } else {
      cmd = 'xdg-open'
      args = [url]
    }
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' })
    child.unref()
    child.on('error', () => {
      // Opening the browser is best-effort — never crash the daemon over it.
      console.log(`  Could not open browser automatically. Visit the URL above manually.`)
    })
  }

  // ── Start server ──────────────────────────────────────────────────────────────
  const noOpen = !opts.openBrowser
  // See provisionBootstrapApiKey's comment above for why the automatic bootstrap key
  // only ever mints once: a persisted volume (a Docker named volume across `restart:
  // unless-stopped`) already has keys on every boot after the first, so the operator
  // gets nothing to grep out of `docker logs` on a later restart. --print-token is the
  // explicit, ALWAYS-print escape hatch for that case — deliberately unconditional
  // (no lanBind/requireApiKey gate), since the caller opted in by name.
  const printTokenRequested = opts.printToken

  // Cached for this process's lifetime: a raw API key can only ever be shown once
  // (the store keeps only its hash), so a tunnel that restarts in-place (a rebind, or
  // a rebind's retry loop) reprints the SAME token instead of minting — and orphaning —
  // a fresh one every time the port changes.
  let tunnelToken: string | null = null

  // Bind with retry. On a self-restart the OLD listener may not have released the port
  // the instant the replacement starts (Windows lingers the socket, and a 127.0.0.1 →
  // 0.0.0.0 LAN switch is a conflicting bind), so retry EADDRINUSE for ~10s instead of
  // crashing — otherwise a restart leaves the user with NO daemon. `server` is mutable
  // so the restart handler below always closes the live instance.
  let server!: ReturnType<typeof serve>
  let rebinding = false // suppress the full banner + browser-open during an in-place rebind
  let reverting = false // a failed rebind going back to prevHost:prevPort — still not a boot
  let prevHost = host // remembered before a rebind so we can revert if the new bind fails
  let prevPort = port
  // The configured port the listener last applied. --port/--addr (the Android app's --port 7000)
  // win over it at boot, so a rebind moves ports only when the CONFIGURED port changes — a LAN
  // toggle must not drag the daemon off the port its launcher (and the app's WebView) uses.
  let appliedCfgPort = cfg.daemon.port
  // The same for the host: the lanBind and daemon.host the listener last applied. --addr's host
  // wins over them at boot, and a rebind took the host from config alone, so a port change moved
  // `--addr 192.168.1.5:…` onto 127.0.0.1 (nothing then answered where the page hops to) and
  // `--addr 127.0.0.1:…` under daemon.host 0.0.0.0 onto every interface. The host moves only when
  // lanBind or daemon.host changes, to the one they ask for. The two settings are compared, not the
  // host they work out to: under daemon.host 0.0.0.0 both lanBind values give 0.0.0.0, so turning
  // LAN on would leave `--addr 127.0.0.1:…` on loopback while Settings shows LAN on.
  let appliedLanBind = cfg.daemon.lanBind
  let appliedCfgHost = cfg.daemon.host
  // The boot-time remote-access start is one-shot (see the listen callback).
  let bootRemoteStarted = false
  /** `host:port` for a log line, an IPv6 host bracketed as in the "listening on" URL. */
  const hostPort = (h: string, p: number): string => `${h.includes(':') ? `[${h}]` : h}:${p}`
  function listen(attempt = 0): void {
    const tried = `${host}:${port}` // see the bind retry below
    const s = serve({ fetch: app.fetch, hostname: host, port }, async (info) => {
      // What auth.ts's gates key off (isLanExposed): the address really bound, so a non-loopback
      // --addr/daemon.host enforces keys like lanBind does. Set here, on every successful bind
      // (initial, retry, rebind, revert), before this listener serves its first request.
      deps.bindHost = host
      deps.bindPort = info.port
      // A terminal WebSocket from another machine outlives the listener it came in on: after LAN
      // access is turned off, drop it once this bind is no longer LAN-exposed (see the function).
      dropStaleTerminalSockets(deps)
      // So does a chat reply another machine sent (it runs in the daemon, not in the request the old
      // listener's close ended): stopped on the same rule (auth.ts endLanTurns).
      endLanTurns(deps)
      // An IPv6 host bracketed, as a URL needs it: `--addr ::1:6996` printed http://::1:6996.
      const displayHost = host === '0.0.0.0' ? '0.0.0.0 (LAN)' : host.includes(':') ? `[${host}]` : host
      const uiUrl = `http://${daemonReachHost(host)}:${info.port}` // loopback for 0.0.0.0 and ::

      // A revert (the rebind's new address failed) is still an in-place rebind, not a boot:
      // re-running the banner would open another browser tab and, with --print-token, mint a key.
      if (rebinding || reverting) {
        rebinding = false
        reverting = false
        console.log(`  Re-bound to ${displayHost}:${info.port} (no restart — model stays loaded)`)
      } else {
        console.log(``)
        console.log(`  TurboLLM ${version} is ready!`)
        console.log(``)
        console.log(`  Local:   ${uiUrl}`)
        if (host === '0.0.0.0') {
          console.log(`  Network: http://<your-ip>:${info.port}  (LAN)`)
        }
        if (advertisedHost) {
          console.log(`  Advertised: http://${advertisedHost.host}:${advertisedHost.port ?? info.port}  (TURBOLLM_ADVERTISED_HOST)`)
        }
        console.log(``)
        console.log(`  API:     ${uiUrl}/api/v1/status`)
        console.log(`  Stop:    Ctrl+C`)
        console.log(``)
        // Shown ONCE, ever — only the hash is stored, so this is the only moment the raw
        // key exists in readable form. Boxed loudly on purpose: on a headless/Docker
        // install this scrolls past in `docker logs` and is the operator's only way in.
        if (bootstrapKey) {
          console.log(`  ============================================================`)
          console.log(`  This daemon is reachable from other machines, so the API`)
          console.log(`  requires a key. One was generated for you just now:`)
          console.log(``)
          console.log(`      ${bootstrapKey}`)
          console.log(``)
          console.log(`  SAVE IT NOW — it is shown once and cannot be recovered.`)
          console.log(`  Send it as 'X-TurboLLM-Auth: <key>' (or 'Authorization:`)
          console.log(`  Bearer <key>'), or paste it into the web UI. Manage or`)
          console.log(`  revoke it later under Customize -> Connect -> API keys.`)
          console.log(`  ============================================================`)
          console.log(``)
        }
        // --print-token: reuse the bootstrap key just minted above rather than minting a
        // second one when both conditions coincide on a genuine first boot; on every later
        // boot (bootstrapKey is null — a key already exists) mint a fresh dedicated one.
        // Either way, print a stable 'Token:   <key>' line so `docker logs | grep Token:`
        // (or any restart-policy-driven relaunch) always has something to find.
        if (printTokenRequested) {
          const printToken = bootstrapKey ?? provisionTunnelApiKey(deps, 'print-token')
          if (!bootstrapKey) {
            console.log(`  --print-token: a fresh API key was generated for you just now.`)
            console.log(`  SAVE IT NOW — it is shown once and cannot be recovered.`)
            console.log(``)
          }
          console.log(`  Token:   ${printToken}`)
          console.log(``)
        }
        // Settings → "Open browser on start" (daemon.openBrowserOnStart) as well as --no-open.
        if (!noOpen && store.snapshot().daemon.openBrowserOnStart !== false) {
          openBrowser(uiUrl)
        }
      }

      // Keep the legacy one-liner for log parsers that key on it.
      process.stdout.write(`TurboLLM ${version} listening on http://${displayHost}:${info.port}\n`)

      // Write pidfile so `turbollm --stop` can find and stop this process (F-035). Written
      // on every successful bind: the PID is constant, but an in-place rebind changes the
      // port, so refreshing it keeps the stored port accurate (used by --stop's identity
      // probe + the "stopped (port N)" message). `rebinding` is already reset to false above,
      // so this runs for both the initial bind and a rebind. The bound address goes in too: a
      // daemon bound to one interface (--addr 192.168.1.5:…) never answers on 127.0.0.1, and the
      // one-daemon-per-data-dir guard above must probe where it really listens. Best-effort.
      // Before the boot's remote-access start below, not after it: that waits for the Tailscale
      // reconcile, and a rebind taken meanwhile (a Settings port change) had its start claim given
      // up by this boot callback, and its new pidfile overwritten with this listener's dead port.
      try { writePidfile(store.dir(), process.pid, info.port, info.address) } catch { /* best-effort */ }
      // The pidfile guards this data dir from here on: give up the start claim (see the guard).
      releaseDataDirClaim(store.dir())

      // Runs once, at boot (bootRemoteStarted). Not keyed on remote.state().kind === 'off': Stop
      // (/api/v1/remote/stop → disable()) returns the manager to 'off' too, so every later listen()
      // — a LAN/port rebind, a revert — re-enabled the tunnel the user had stopped, and with
      // remoteAccess.enabled now false onRemoteState minted an ungranted console key that /stop
      // never revokes. All the work that used to live in this block's .then() callback — wiring
      // the terminal WebSocket handler onto the ingress server, and printing 'Tunnel:'/'Token:' —
      // now happens in onRemoteState above, which fires for this first connect AND every later
      // automatic reconnect (ADR-422 Phase 2 final review, C2), so it is not duplicated here.
      if (remoteWanted && !bootRemoteStarted) {
        bootRemoteStarted = true
        // Wait for the Tailscale reconcile started near the top of boot to actually finish
        // before handing control to enable() — see the comment at its call site for why a
        // fire-and-forget reconcile racing this exact call was a real bug, not a theoretical
        // one. The promise never rejects (it swallows its own errors), so this never delays
        // startup on a failure path, only on genuine in-flight `tailscale` CLI work.
        await reconcileTailscalePromise
        // Re-read after that wait: a provider change taken meanwhile (the UI shows `off` until this
        // runs) or the experimental flag switched off clears `enabled`, and must not be overridden
        // by a start decided before it, which would publish through a provider nobody confirmed.
        if (tunnelFlag || store.snapshot().remoteAccess.enabled) void remote.enable()
      }
    })
    // The terminal WebSocket upgrade handler goes on EVERY listener instance: a bind retry, a
    // rebind and a revert each create a new server, and one without it hands the handshake to
    // Hono's SPA fallback (404) — every Code terminal then fails until a full restart. It
    // intercepts /api/v1/code/terminal/ws upgrades before Hono sees them; serve() returns
    // ServerType (Http2Server | Server), but only the shared .on('upgrade', ...) is used.
    registerTerminalWs(s as unknown as import('http').Server, deps)
    ;(s as unknown as { on?: (ev: 'error', cb: (e: NodeJS.ErrnoException) => void) => void }).on?.(
      'error',
      (e) => {
        // TurboLLM-Android (TURBOLLM_APP_SECRET, see appSecretProof in auth.ts): an in-place rebind on
        // the same port (a LAN toggle, or the revert to the old address) leaves that port free for a
        // moment, and the app's WebView sends its secret cookie to whatever answers there. Our old
        // listener let go of the port in close() (a same-process rebind is never refused on Linux), so
        // busy means another app took it in that moment and may have the secret, which stays valid as
        // long as this process runs. Stop instead of retrying until that app lets go: the app's process
        // ends with the daemon, and the secret with it.
        if (e?.code === 'EADDRINUSE' && (rebinding || reverting) && port === prevPort && process.env.TURBOLLM_APP_SECRET) {
          console.error(`Port ${port} was taken by another app during the rebind; stopping, as the app secret may have reached it.`)
          process.exit(1)
        }
        if (e?.code === 'EADDRINUSE' && attempt < 20) {
          if (attempt === 0) console.log(`  Port ${port} busy (previous listener releasing) — retrying…`)
          // A rebind that re-points this bind meanwhile (see deps.rebind) starts the count over: the
          // new address gets its own 20 tries, and its own "busy" line, rather than what is left.
          setTimeout(() => listen(`${host}:${port}` === tried ? attempt + 1 : 0), 500)
        } else if (rebinding) {
          // A rebind couldn't bind the new address — revert so the daemon stays reachable.
          console.error(`Could not bind ${hostPort(host, port)} (${e?.message ?? e}); reverting to ${hostPort(prevHost, prevPort)}.`)
          rebinding = false
          reverting = true
          host = prevHost
          port = prevPort
          listen()
        } else {
          console.error(`Could not bind ${hostPort(host, port)}: ${e?.message ?? e}`)
          process.exit(1)
        }
      },
    )
    server = s
  }
  listen()

  // In-place rebind (no full restart): re-point the HTTP listener at the host/port the
  // config now wants, keeping the engine, model, DB, and chat state alive. A LAN toggle
  // (same port) is seamless — the browser on 127.0.0.1 keeps working because 0.0.0.0
  // includes loopback; it just reconnects after the brief close. The settings route
  // schedules this AFTER its response flushes (closing the socket drops in-flight reqs).
  deps.rebind = () => {
    const c = store.snapshot()
    const hostChanged = c.daemon.lanBind !== appliedLanBind || c.daemon.host !== appliedCfgHost // see appliedCfgHost
    // The configured host read as the boot reads it (parseListenAddr): a daemon.host of `[::1]`
    // bound ::1 at boot, but went to serve() as '[::1]' here, which no lookup resolves.
    const cfgHost = parseListenAddr(`${c.daemon.host || '127.0.0.1'}:${c.daemon.port}`).host
    const want = hostChanged ? (c.daemon.lanBind ? '0.0.0.0' : cfgHost) : host
    const wantPort = c.daemon.port !== appliedCfgPort ? c.daemon.port : port // see appliedCfgPort
    appliedLanBind = c.daemon.lanBind
    appliedCfgHost = c.daemon.host
    appliedCfgPort = c.daemon.port
    if (want === host && wantPort === port) return // nothing changed
    // One rebind at a time. One that came while another was still in flight (the old listener
    // draining, which an open Code terminal's WebSocket stretches to the 3 s fallback below, or the
    // new bind retrying; the remote-access ingress stays up meanwhile) closed the same old listener
    // again and armed a second reopen: the second bind then hit EADDRINUSE from this process's own
    // new listener, retried for 10 s and exit(1)ed. listen() reads host/port when it runs (every
    // retry too, which then starts its count over), so re-pointing them is all this one needs.
    // prevHost/prevPort stay the last address that served, and a revert in flight becomes this
    // rebind (it reverts there too).
    if (rebinding || reverting) {
      host = want
      port = wantPort
      rebinding = true
      reverting = false
      return
    }
    prevHost = host
    prevPort = port
    host = want
    port = wantPort
    rebinding = true
    // From here until the new bind writes its pidfile nothing answers at the pidfile's address: the
    // old listener stops accepting at once and drains (up to the 3 s fallback below), then the new
    // bind may retry a busy port for 10 s. A `turbollm` started meanwhile found the pidfile's port
    // silent, passed findRunningDaemon and booted beside this daemon on its data dir. So the rebind
    // takes the start claim, as a boot does, and every listen callback gives it up once its pidfile
    // is written (a revert's too; an exit gives it up as well). A start already inside its own
    // guard holds the claim itself and is not waited for.
    claimDataDir(store.dir())
    const old = server
    try {
      ;(old as unknown as { closeAllConnections?: () => void }).closeAllConnections?.()
    } catch {
      /* best-effort */
    }
    let reopened = false
    const reopen = () => {
      if (reopened) return
      reopened = true
      listen() // bind-retry covers the brief window the old socket takes to release
    }
    old.close(reopen)
    setTimeout(reopen, 3_000).unref() // don't wait forever on a stuck stream
  }

  // ── Auto-load last model on start (spec 05 §7) ────────────────────────────────
  // Not awaited, so boot never stalls. It waits for the boot scan itself, so a key the scan
  // migrates is resolved, and for the Android engine setup, so it plans on the engine this launch
  // activates; the decision and every skip line live in engines/auto-load.ts.
  // Started after the rebind is wired and before cli.ts wires the restart and the signal shutdown, as it always was:
  // runAutoLoad awaits the boot scan before it does anything, so cli.ts's wiring is in place before any load starts.
  // A stop in the middle of a media generation swap: the model it took out is loaded again with its options, in place
  // of the startup auto-load, so exactly one model loads (MGEN-C-060.3, MGEN-C-060.5).
  const swapped = deps.media.swapRecord?.read() ?? null
  if (swapped && opts.autoLoad !== false) {
    void reloadSwappedModel(swapped, { manager, modelRouter, comfy, initialScan, swapRecord: deps.media.swapRecord })
  } else if (opts.autoLoad !== false) {
    void runAutoLoad({
      initialScan,
      engineSetup: androidEngineSetup,
      store,
      registry,
      comfy,
      scanner,
      manager,
      modelRouter,
      sysInfo: getSysInfo,
      log: (line) => console.log(line),
      warn: (line) => console.warn(line),
    })
  }

  // The one teardown, run by both a restart (cli.ts deps.requestRestart) and a shutdown (cli.ts beginShutdown), so
  // what each stops can never drift apart. Ordering is what makes it safe:
  //   1. every running chat reply is stopped first, as Stop does, so each is saved as stopped with its text while the
  //      store is still open (and starts no tool call). Left to the engine's exit, a reply ended as a finished one
  //      (`aborted: false`), cut short. A reply waiting for an approval reads "Denied by user.", as after a Stop. The
  //      title and memory work held during a voice run is dropped with them (OR-4), and whisper stops listening for
  //      engine starts (the start listeners are process-wide; a restart keeper's would outlive this daemon);
  //   2. a restart also stops every Code run, as Stop does (its turn records 'interrupted' while the store is open),
  //      and pauses every model download (each keeps its .part). A restart from a terminal keeps its process alive as
  //      the keeper of its replacement (cli.ts becomeKeeper), where they would have run on unseen: an agent's turn
  //      still acting on its repository, a download still writing the .part the replacement shows paused and resumes;
  //   3. nothing recurring fires mid-teardown: the update and routine schedulers (an update or a routine tick), the
  //      sweepers, the interactive-run sweep, ComfyUI's guard (a tick reloading a model); nor the telemetry upload due
  //      3 s after the boot;
  //   4. the MCP servers stop (their pending calls fail as "disconnected"): a restart's replacement starts its own, and
  //      a stdio server that ignores its stdin's EOF ran on beside the replacement's copy;
  //   5. the engines, the pool slots' engines, every remote-access stop still running, every tethered child, the
  //      stopped chat turns (up to 3 s: a turn running a tool call ends only when the call does) and every download's
  //      writer (a restart pauses them first; a shutdown leaves their rows as they are, which the next start brings
  //      back paused) are waited for together: an in-process reboot's next manager otherwise resumed a .part the
  //      stopped one was still appending to. remote.disableAll, not disable(): a remote-access Stop or
  //      a provider switch still running `tailscale … off` would otherwise be killed mid-call by the exit net.
  //      voice.stop: whisper-server, when a transcription started one (it is tethered as an engine is, so its owner
  //      stops it).
  //      releaseAllWslScopes: what Code sessions' WSL commands left running inside their distros (killing wsl.exe
  //      does not reach them). It never rejects and each wsl.exe call is capped at 5 s, so it cannot hold the close.
  //      stopTethered: everything else tethered (routine runs, Code commands, git, …) gets SIGTERM, then its group is
  //      killed after 3 s; engines and tunnels are their owners' to stop.
  //      finalFlush: a shutdown's last telemetry upload, at most 1.5 s, once a load manager.shutdown() cut short has
  //      reported so. Not a restart's: its replacement drains the same queue 3 s after it boots, and an upload still
  //      unanswered here would then be sent twice;
  //   6. only then the store closes, every connection is dropped (an SSE stream otherwise holds close() until the
  //      fallback, and an open Code terminal's WebSocket, which closeAllConnections() leaves, the same way), and the
  //      listener closes, releasing the port.
  function close({ forRestart = false, alsoWaitFor = () => Promise.resolve() }: TeardownOptions = {}): Promise<void> {
    chatTurns.abortAll()
    deps.transcripts?.stopAll()
    chatTurns.disposeSideWork()
    stopReleasingGpuOnEngineStart()
    if (forRestart) for (const id of deps.codeRuns?.activeSessionIds() ?? []) deps.codeRuns?.stop(id)
    updateScheduler.stop()
    routineScheduler.stop()
    retentionSweeper.stop()
    attachmentJanitor.stop()
    searchIndexBackfill.stop()
    clearInterval(cliInteractiveSweepTimer)
    deps.media?.nsfw?.stop()
    deps.media?.module.stop()
    clearTimeout(bootFlushTimer)
    comfy.stop()
    toolRegistry.disconnectAll()
    const stopping: Promise<unknown>[] = [manager.shutdown(), modelRouter.shutdownPool(), remote.disableAll(), voice.stop(), releaseAllWslScopes(), stopTethered(), chatTurns.turnsEnded()]
    // A forwarding device's delete under way is answered and recorded before the database closes (ERRS-C-006.6).
    if (deps.media) stopping.push(deps.media.module.settled())
    if (forRestart) stopping.push(downloads.pauseAll())
    else stopping.push(finalFlush(store.dir(), telemetryLevel, { after: manager.stoppedLoadReported() }))
    stopping.push(downloads.stop())
    stopping.push(alsoWaitFor())
    return new Promise((closed) => {
      void Promise.all(stopping).finally(() => {
        try {
          db.close()
        } catch {
          /* best-effort — must not skip the close below */
        }
        // closeAllConnections exists on Node 18.2+ http servers; guard for safety.
        try {
          ;(server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.()
        } catch {
          /* best-effort */
        }
        try { closeTerminalSockets() } catch { /* best-effort */ }
        server.close(() => closed())
      })
    })
  }

  // What the daemon exposes as close(): idempotent. A signal during a restart's teardown calls it again; every call
  // returns the first call's promise, whatever its options (the first call's win), so no step runs twice.
  let closing: Promise<void> | null = null
  const closeOnce = (opts?: TeardownOptions): Promise<void> => (closing ??= close(opts))

  return { deps, app, listener: () => server, close: closeOnce }
}
