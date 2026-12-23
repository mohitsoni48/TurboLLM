import type { ConfigStore } from './config/config'
import type { Manager } from './engines/manager'
import type { ComfyGuard } from './engines/comfy-guard'
import type { Registry } from './engines/registry'
import type { ProvisionState } from './engines/provision-state'
import type { BuildState } from './engines/build-state'
import type { UpdateChecker } from './engines/update'
import type { AppUpdateChecker } from './app-update'
import type { AppUpdateProgressState } from './app-update-apply'
import type { Scanner } from './models/scanner'
import type { HashStore } from './models/hashes'
import type { ConversationStore } from './chat/db'
import type { ChatStore } from './chat/store/chat-store.js'
import type { ChatTurns } from './chat/chat-turns'
import type { ChatRuns } from './chat/chat-runs'
import type { FolderFileService } from './chat/folder-files/folder-file-service'
import type { HfClient } from './hf/hf'
import type { DownloadManager } from './downloads/downloads'
import type { BenchRunner } from './bench/bench'
import type { ModelRouter } from './gateway/model-router'
import type { ToolRegistry } from './tools/tool-registry'
import type { GenerationGate } from './agents/gate'
import type { RemoteControl } from './remote/ingress-types'
import type { AgentTaskState } from './agents/task-state'
import type { Emitter } from './telemetry/emit'
import type { CodeRunManager } from './code/code-run-manager'
import type { ShellCatalogPort } from './code/shells/types'
import type { LinkManager } from './link/link-manager'
import type { RemoteCatalog } from './link/remote-catalog'
import type { VoiceService } from './voice/voice-service'
import type { VoiceTranscripts } from './chat/voice-transcripts'
import type { SandboxRuntime } from './sandbox/runtime-install'
import type { SandboxManager } from './sandbox/sandbox-manager'

/** What deleting a Code session came to (code-routes.ts deleteCodeSessionWithCleanup). */
export type CodeSessionDeletion =
  | { deleted: true; worktreeNote?: string }
  | { deleted: false; reason: 'not_found' | 'run_active' }
  /** Only when asked to keep a session whose worktree could not be removed (the retention sweep): it is still there. */
  | { deleted: false; reason: 'worktree_kept'; worktreeNote: string }

export interface Deps {
  store: ConfigStore
  registry: Registry
  manager: Manager
  scanner: Scanner
  hashes: HashStore
  db: ConversationStore
  /** The pluggable chat store (spec 27). Phase 1: always SqliteChatStore over the same
   *  handle as `db`. Phase 2 replaces this with a tenant-dispatching router. The web UI
   *  does NOT go through this — it keeps using `db` directly (spec 27 §4.3). */
  chatStore: ChatStore
  /** The chat turns running in this daemon: their in-flight slots, approval waits and pending saves. One instance,
   *  built by bootDaemon; every reader (the active-work probe, the engine lifecycle, the idle watchdog) takes it from here. */
  chatTurns: ChatTurns
  /** The runs of those turns (their buffered frames and viewers). One instance, built by bootDaemon. */
  chatRuns: ChatRuns
  /** Files kept in chat folders (GitHub #341): rows in `db`, bytes under the data folder. Built once by bootDaemon. */
  folderFiles: FolderFileService
  provision: ProvisionState
  /** Live status of an in-app compile-from-source run (ADR-100). One build at a time;
   *  guarded alongside `provision` so a build and a download never run concurrently. */
  build: BuildState
  /** Honest engine update checker (ADR-085): per-engine installed/latest/hasUpdate with
   *  an in-memory cache. Optional — absent in tests that don't exercise the update routes. */
  updates?: UpdateChecker
  /** App self-update checker (F-006, ADR-031): is a newer TurboLLM published on npm than
   *  the running version? Informational only (npm does the upgrade). Optional — absent in
   *  tests that don't exercise the app-update route. */
  appUpdates?: AppUpdateChecker
  hf: HfClient
  downloads: DownloadManager
  bench: BenchRunner
  /** Gateway model router (v0.6.0): auto model-swap and keep-N pool. */
  modelRouter: ModelRouter
  /** Tool registry (v0.7.0): built-in tools + MCP host. Optional — absent in tests. */
  tools?: ToolRegistry
  /** ComfyUI GPU coordinator (spec: unload/block while ComfyUI renders, reload after).
   *  Optional: only wired in the real `serve()` entrypoint (cli.ts); absent under tests. */
  comfy?: ComfyGuard
  /** Priority-queue mutex serialising engine calls (multiple concurrent generation
   *  requests) on the PRIMARY engine: in-app chat, Code, memory, compaction, extensions and
   *  routines all talk to the primary. Optional — absent under tests; only wired in cli.ts. */
  gate?: GenerationGate
  /** The gate of the engine process a gateway request was routed to (scalability review 1.1):
   *  a keep-N pool slot's own, sized by its own `--parallel`; for the primary, `gate` itself.
   *  Optional — absent under tests, where the gateway falls back to `gate`; wired in cli.ts. */
  gateFor?: (engine: Manager) => GenerationGate
  /** Remote access supervisor (ADR-422). Present while the daemon owns a
   *  RemoteAccessManager — always in the real `serve()` entrypoint (cli.ts), absent under
   *  tests that don't exercise it. Its ingress port being bound is what makes a request
   *  "tunneled" — see auth.ts isTunneled. Widened from the narrow `RemoteIngress` seam
   *  auth.ts needs to the full `RemoteControl` surface the API/UI need (state/url/enable/
   *  disable), now that Task 9 wires `/api/v1/remote/*` on top of it. Replaces the old
   *  `tunnel?: TunnelManager` field entirely — `TunnelManager` is deleted by this task. */
  remote?: RemoteControl
  /** The Python sandbox's downloaded runtime (GitHub #52): Deno plus Pyodide under `<config dir>/runtimes/sandbox/`.
   *  Built by bootDaemon on every desktop platform; absent on Android and under tests that don't exercise it. */
  sandboxRuntime?: SandboxRuntime
  /** The chats' running Python sandboxes over that runtime (run_python). Built with it; absent where it is. */
  sandbox?: SandboxManager
  /** Background agent-task registry (reviewer + skill distill). Surfaced via /status
   *  so the UI can show running bg tasks inline. Optional — absent under tests. */
  agentTasks?: AgentTaskState
  /** Journey-event emitter (ADR-299). Optional — absent under tests, where the
   *  middleware simply skips rather than every test needing to stub telemetry. */
  telemetry?: Emitter
  version: string
  startedAt: number
  /** Re-exec the daemon so config changes (port, LAN bind) take effect (spec 08 §2).
   *  Gracefully stops the engine and releases the listen socket, then ends one of three
   *  ways (daemon-restart.ts `planRestartExit`): from a terminal or npm install the old
   *  process becomes the keeper of its replacement (cli.ts becomeKeeper), which stays in
   *  that terminal; under a supervisor (the desktop app, or a keeper) it exits with
   *  RESTART_REQUESTED_EXIT_CODE (75) and the supervisor starts the fresh daemon;
   *  with `exitOnly` (app self-update) it exits 0 and spawns nothing. Optional: only
   *  wired in the real `serve()` entrypoint (cli.ts); absent under tests, where the
   *  restart route returns 501. */
  requestRestart?: (opts?: { exitOnly?: boolean }) => void
  /** In-flight (or just-finished) app self-update state, spec 29 B.1. Optional — absent
   *  under tests that don't exercise the apply routes, same convention as `appUpdates`. */
  appUpdateProgress?: AppUpdateProgressState
  /** Re-point the HTTP listener at the host/port the config now wants, WITHOUT a full
   *  restart — keeps the engine + model loaded. Used for LAN/port changes. Wired only
   *  in the real `serve()` entrypoint (cli.ts); absent under tests. */
  rebind?: () => void
  /** The host the main listener is actually bound to, recorded by cli.ts on every successful
   *  bind (initial, retry, rebind, revert). auth.ts treats a non-loopback one as LAN-exposed
   *  even with `daemon.lanBind` off (`--addr 0.0.0.0:…`, `daemon.host`). Absent under tests. */
  bindHost?: string
  /** The port the main listener is actually bound to, recorded alongside `bindHost`. Can differ
   *  from `daemon.port`: `--port`/`--addr` (the Android app's `--port 7000`) win over config
   *  until the user changes the configured port. Absent under tests. */
  bindPort?: number
  /** The daemon-owned Code-session run registry (code-run-manager.ts), shared between the live
   *  Code UI routes and Routine execution (this phase, Task 7) so a routine's in-app-pi run is
   *  the SAME kind of observable session a live one is. Optional: only wired in the real
   *  serve() entrypoint (cli.ts); absent under tests that don't exercise Code/Routines. */
  codeRuns?: CodeRunManager
  /** The Code agent's shells (GitHub #52 item 4): detected lazily, cached 60 s, resolved per session turn. Optional,
   *  like codeRuns, so partial test Deps compile; a missing catalog makes every chosen shell unavailable (never
   *  Automatic in its place). */
  shells?: ShellCatalogPort
  /** Deletes a Code session the way its DELETE route does: LSP clients, background jobs and worktree, then its rows
   *  (code-routes.ts deleteCodeSessionWithCleanup). Set by registerCodeRoutes, so absent where Code is (Android,
   *  tests without Code routes); the retention sweep then leaves Code routine runs alone. */
  deleteCodeSession?: (sessionId: string) => Promise<CodeSessionDeletion>
  /** The live RoutineScheduler instance (Phase 1, turbollm/src/routines/scheduler.ts), exposed
   *  so routine-routes.ts's POST .../run-now can trigger an immediate fire through the exact
   *  same overlap guard a normal scheduled tick uses. Optional: only wired in the real serve()
   *  entrypoint. */
  routineScheduler?: import('./routines/scheduler').RoutineScheduler
  /** Turbo Link peer-side poll loop (ADR-376). Optional — absent under tests; only
   *  wired in the real serve() entrypoint, same convention as tunnel/gate/comfy. */
  links?: LinkManager
  /** The peer's cache of what each ONLINE linked host currently has (ADR-376). The SAME
   *  instance `ModelRouter` routes on, so `GET /v1/models` can only ever advertise ids the
   *  router can actually resolve — a second, independently-refreshed catalog would let the
   *  two disagree, which is precisely how a model gets listed and then 503s.
   *  Optional — absent under tests and in any embedding without Turbo Link, in which case
   *  `/v1/models` is exactly the pre-Turbo-Link local list. */
  remoteCatalog?: RemoteCatalog
  /** Developer request log (issue #211 follow-up): every completion this daemon proxies —
   *  external API clients, Code sessions, and in-app Chat — with sampling params, timings and
   *  token counts, in-memory only. Optional — absent under tests that don't exercise it, same
   *  convention as gate/telemetry/agentTasks. */
  requestLog?: import('./observability/request-log').RequestLog
  /** Speech-to-text through whisper.cpp (voice/voice-service.ts). Absent from a daemon built without it (a test's):
   *  the voice routes then answer 503 and /v1/audio/* goes to the engine. */
  voice?: VoiceService
  /** A voice message's words, transcribed in the background after the reply (chat/voice-transcripts.ts, ADR-485 D1).
   *  Built beside `voice`; absent from a daemon without it. */
  transcripts?: VoiceTranscripts
  /** Computer (computer/computer-service.ts). Absent on Android, where its routes refuse. */
  computer?: import('./computer/computer-service').ComputerService
  /** Puts the Computer browser's proxy in front of the app on a listener the daemon binds. */
  computerProxy?: (listener: import('node:http').Server) => void
}
