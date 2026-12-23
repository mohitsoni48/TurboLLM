// Config load/save/migrate (spec 01). Ports the verified Go implementation to
// TypeScript. Single-threaded event loop => config.update() is atomic per call,
// so no locking is needed. Unknown JSON fields ride along on `data` and are
// preserved across round-trips for free.
import { randomUUID } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { LinkGrant, LinkRecord } from '../link/types'
import type { ChatStoreConfig } from '../chat/store/load-adapter.js'
import type { ReleaseProvenance } from '../engines/release-install'
import type { ModelFormat } from '../engines/compat'
import { CHAT_APPROVAL_WAIT_MINUTES, DOWNLOAD_CONCURRENCY, ENGINE_LOAD_STALL_SECONDS, GATEWAY_MAX_BODY_MB, RETENTION_BOUNDS, loadBounded } from './config-bounds'
import { writeFileAtomicSync } from '../util/atomic-write'
import { isWhisperLanguage } from '../voice/whisper-catalog'
import { formatShellRef, parseShellRef } from '../code/shells/shell-ref'
import { errorCode, stderrWarn, type WarnLine } from '../observability/warn-line'

export const SCHEMA_VERSION = 4

/** VRAM headroom slider bounds (MB) for auto-tune's spill-safety margin (see
 *  {@link Config.vramHeadroomMb} and `bench.ts`'s `overHeadroom`). */
export const VRAM_HEADROOM_MIN_MB = 300
export const VRAM_HEADROOM_MAX_MB = 2048
export const VRAM_HEADROOM_DEFAULT_MB = 1024
/** Special sentinel, distinct from the {@link VRAM_HEADROOM_MIN_MB}–{@link VRAM_HEADROOM_MAX_MB}
 *  safety-margin range: an explicit opt-in to let auto-tune spill PAST all VRAM headroom during
 *  its MoE hill-climb search (`bench.ts`'s `moeSearch`), trading the safety margin for a real
 *  measured tok/s gain when one exists. Founder call, 2026-07-17 (after live-testing the
 *  hill-climb unconditionally): the hill-climb must never silently override a user's configured
 *  safety margin, so it's gated on this exact value — anything in 1–299 is invalid, same as
 *  before. The Settings slider snaps straight from {@link VRAM_HEADROOM_MIN_MB} to this value. */
export const VRAM_HEADROOM_SPILL_MB = 0

/** Settings > Model Defaults' context out of the box. normalize writes it into every config, so the stored value alone
 *  cannot say whether the user set it: a LiteRT-LM bundle runs at its own default context unless the user changed it
 *  (profile.ts litertLmAutoCtx), where llama.cpp models take it as they always have. */
export const BUILTIN_MODEL_DEFAULT_CTX = 8192

export interface FlagInfo {
  name: string
  kind: 'enum' | 'boolean' | 'valued'
  enumValues?: string[]
}

export interface Capabilities {
  kvTypes: string[]
  flags: string[]
  /** One entry per probed flag, capturing its inferred argument shape. Reserved for a generic
   *  "Advanced parameters" UI (spec 22) — built, then removed after live testing found it
   *  overwhelming for a real engine's ~300 probed flags (v1.10.2); no current consumer renders
   *  this, but it still backs `kvTypes`'s generic derivation. Optional: absent for engine kinds
   *  that never go through probe.ts's --help scrape (mlx/rapid-mlx/vllm/sglang, which register
   *  with a hand-written `{ kvTypes: [], flags: [] }` literal — see api/routes.ts) and for
   *  engines registered by a daemon predating this field (backfilled by the next reprobe — see
   *  registry.ts's isStaleCapabilities). Treat undefined as "nothing to show yet", never an
   *  error. */
  flagInfo?: FlagInfo[]
  /** The probe.ts PROBE_FORMAT that produced this record. Absent on records from before the stamp
   *  existed; an absent or older value makes registry.ts's isStaleProbeFormat re-probe the engine
   *  once. Not set for engine kinds that skip the --help scrape. */
  probeFormat?: number
}
/** Per-engine auto-update policy (ADR-085, Phase 6). Default 'notify' (badge the UI;
 *  never auto-apply). 'off' = ignore; 'auto' = apply a found update when the engine is idle. */
export type UpdatePolicy = 'off' | 'notify' | 'auto'

export interface Engine {
  id: string
  name: string
  binPath: string
  kind: string
  version: string
  capabilities: Capabilities
  addedAt: string
  /** Auto-update policy (ADR-085). Absent in pre-Phase-6 configs → 'notify' on load. */
  updatePolicy?: UpdatePolicy
  /** Optional source-repo URL this engine was built from (ADR-088). When set to a
   *  GitHub repo, the update check compares the built commit hash against the repo's
   *  latest commit and surfaces a notify-only "newer source available → rebuild".
   *  Also seeds future telemetry. Absent on engines added before ADR-088. */
  sourceRepo?: string
  /** Optional branch to compare commits against (ADR-088). Empty/absent → the repo's
   *  default branch (resolved via the `HEAD` commits ref). */
  sourceBranch?: string
  /** Set only when this build was pinned to an exact historical commit (build-runner's
   *  `commit` field), e.g. for A/B-ing a specific past commit against the branch tip.
   *  Distinct from `sourceBranch` deliberately — a pinned-commit build must never be
   *  treated as "the same engine, just rebuilt" as a plain branch-tip build of the same
   *  repo (registration would silently replace one with the other). */
  sourceCommit?: string
  /** Set only when this build applied a pinned third-party patch on top of `sourceCommit`
   *  (build-runner's `patchUrl`), e.g. an architecture not yet in mainline llama.cpp. Provenance
   *  only — records that this binary isn't a plain build of `sourceRepo`@`sourceCommit`. */
  sourcePatchUrl?: string
  /** Set only when this engine was installed from a GitHub release asset (ADR-453). The update
   *  check reads it instead of the disk. Deliberately NOT sourceRepo/sourceBranch (ADR-088): those
   *  mean "built from source" and would send a prebuilt down the rebuild path. */
  release?: ReleaseProvenance
  /** Set only on the Android app's in-app engine (kind 'turbollm-sdk'): where its HTTP server listens. Its bearer
   *  token is deliberately not stored here: it changes every app process and is read from the environment. */
  baseUrl?: string
  /** Set only on a row of kind 'turbollm-sdk': which of the SDK's engines this row is, as the SDK reported it
   *  (GET /sdk/v1/engines). Refreshed at every start. Absent on a row registered before ADR-462 (the M1 single row),
   *  which the Android reconciler adopts as the llama.cpp row on its next start. */
  sdkEngine?: SdkEngineDescriptor
}

export interface SdkEngineDescriptor {
  /** 'llama.cpp-cpu' | 'litert-lm' | a future id: opaque to the daemon. */
  id: string
  /** The SDK runtime family: 'llama.cpp' | 'litert-lm'. */
  kind: string
  formats: ModelFormat[]
  backends: Array<'cpu' | 'gpu'>
}

/** A row the Android reconciler retired, remembered so it can come back under its id. `copiedTo` names the row its
 *  settings were already copied onto, so the one copy (ADR-462) happens once. */
export type RetiredEngine = Engine & { copiedTo?: string }

/** The Android app's fallback to its CPU server on a start without the in-app SDK: `from` is the row that was active
 *  ('' on a fresh install), `to` the CPU server's row. */
export interface AndroidSdkFallback {
  from: string
  to: string
}

/** A custom (non-catalog) engine's identity, remembered independent of its live
 *  {@link Engine} registration (GitHub: "custom engine treated as an outsider").
 *
 *  A catalog engine (llama.cpp, TurboQuant, …) can be disabled then re-enabled instantly
 *  because its fixed, hardcoded homepage URL lets the backend re-scan disk for a still-built
 *  binary. A custom repo has no such fixed identity anywhere else in the system — once its
 *  {@link Engine} row is removed (Disable), nothing remembers which repo it came from. This
 *  record is that memory: written when a non-catalog engine is added, kept across a Disable
 *  (registry.remove), and only dropped on an explicit purge/delete — so Enable can re-detect
 *  the still-built binary and re-register it with no rebuild, the same as a catalog engine. */
export interface CustomEngineSource {
  name: string
  /** Binary path at the time this was recorded. Still valid after a Disable (files are only
   *  removed on purge) — used to both re-register on Enable and to check the build still
   *  exists on disk before offering that. */
  binPath: string
  kind: string
  sourceRepo?: string
  sourceBranch?: string
  sourceCommit?: string
  sourcePatchUrl?: string
  addedAt: string
}
export interface Daemon {
  host: string
  port: number
  lanBind: boolean
  /** When LAN-exposed, require an API key for non-loopback requests (spec 06 §5).
   *  Off = open/unauthenticated LAN access (no key needed). Default on. */
  requireApiKey: boolean
  authToken: string
  idleTtlMinutes: number
  openBrowserOnStart: boolean
  theme: string
  autoGenerateTitles: boolean
  /** Release 3: background extraction of durable facts from the user's own chat messages,
   *  injected into future new conversations. Off by default — unlike autoGenerateTitles,
   *  this builds a persistent cross-conversation profile of the user, so it's opt-in
   *  (same trust-surface posture as lanBind), not default-on. Two-layer gate:
   *  `experimental.memory` (below) is the master "is this feature unlocked at all"
   *  switch — MemorySection's own UI in Settings → General only renders when it's on, and
   *  extraction only runs when BOTH it and this field are true (chat-routes.ts). This field is
   *  the finer opt-in WITHIN that (do you actually want facts remembered). Code used to follow
   *  this same two-layer shape via `experimental.code` — removed when Code graduated out of
   *  experimental status and became available to everyone by default (ADR-280). */
  autoMemoryEnabled: boolean
  /** Experimental features (2026-07-14, preparing for wider distribution): still-in-progress
   *  capabilities gated behind an explicit opt-in toggle in Settings → Experimental, off by
   *  default for new/distributed installs. */
  experimental: ExperimentalFeatures
  /** Stable per-install identity for Turbo Link (ADR-376), minted once on first `hello`
   *  and persisted here. Lets a peer distinguish "same box, new tunnel URL" from
   *  "this URL now points at a different box". Absent until the façade is first hit. */
  machineId?: string
  /** Human-readable name Turbo Link's `hello` hands to a peer, seeding the peer's
   *  display name for this host (spec §4.5). Falls back to "TurboLLM" when unset. */
  machineName?: string
}
export interface ExperimentalFeatures {
  /** Master gate for the Memory feature — visibility AND behavior. When off:
   *  MemorySection (Settings → General) does not render at all, and auto-memory extraction
   *  never runs regardless of `autoMemoryEnabled` (chat-routes.ts checks both). When on, the
   *  section reappears in its ORIGINAL location in General — this does NOT relocate Memory's
   *  settings into the Experimental tab, only gates whether they're reachable at all. */
  memory: boolean
  /** Gates the Cloud Launch / RunPod deploy-link surface (ADR-153's cloudDeploy config,
   *  previously only reachable via the internal-only TURBOLLM_FEATURES=cloud-deploy env var,
   *  features.ts — this is now the primary, user-facing way to turn it on). */
  cloudDeploy: boolean
  /** Master gate for the Routines feature — visibility AND behavior, same two-layer shape as
   *  `memory`. When off (the default for every install, new or upgraded — Routines never shipped
   *  outside this gate): the Routines mode tab/nav badge/routes do not render at all, and
   *  `create_routine` refuses to create anything from chat, the in-app Code (pi) agent, the
   *  external claude_cli MCP bridge, or a direct REST POST /api/v1/routines — regardless of who's
   *  asking. Existing routine tools (list/update/delete/run_routine_now) and REST routes besides
   *  create are left reachable, matching this file's existing "gate only what's asked" posture
   *  (routine-routes.ts's own doc comments make the same call for delete_routine/list_routines). */
  routines: boolean
  /** Master gate for Turbo Link (ADR-376) — visibility AND behavior, the same two-layer shape
   *  as `memory` and `routines`. Off for every install, new or upgraded: the feature is fully
   *  built and green, but has never been verified against a real SECOND machine, and a
   *  cross-machine feature that has only ever been exercised against itself is not something
   *  to turn on for people by default.
   *
   *  When off, and this is the case that matters — a user who linked machines and then
   *  toggled it back off — everything fails CLOSED and nothing is destroyed:
   *    - the host façade `/api/link/v1` refuses every route with a typed 403 (never a 404,
   *      which a peer would misread as a link-API version mismatch);
   *    - the peer's `/api/v1/links*` admin routes all refuse;
   *    - `LinkManager`'s poll loop makes no outbound request and writes no config;
   *    - `RemoteCatalog` advertises nothing, so remote models vanish from `/v1/models`,
   *      from `ModelRouter` and from chat, and `turbollm launch claude` stops offering them;
   *    - the Settings section and every merged fleet list drop back to local-only.
   *  Existing `links` and granted `apiKeys` are LEFT IN CONFIG untouched — turning the flag
   *  back on restores the previous state exactly. See `link/gate.ts` for the one predicate
   *  every one of those surfaces calls, and for the ADR-280 removal path. */
  turboLink: boolean
  /** Master gate for multi-provider Remote access (ADR-422) — visibility AND behaviour, the
   *  same two-layer shape as `turboLink`. When off: the Settings → Remote access pane and the
   *  shell chip do not render, `/api/v1/remote/*` refuses with a typed code, and the
   *  supervisor does not run. Deliberately does NOT gate Phase 1's ingress listener or
   *  `--tunnel`, both of which must keep working for every install. */
  remoteAccess: boolean
  /** Master gate for the Python sandbox (GitHub #52): Pyodide inside Deno with no network, no env and no write
   *  access, downloaded once (about 75 MB) into `<config dir>/runtimes/sandbox/`. Off for every install, new or
   *  upgraded, and never on Android (Deno has no Android build; `sandbox/gate.ts` refuses there whatever this
   *  says). When off, the runtime routes other than reading its state refuse with a typed code. Turning it off
   *  keeps the downloaded runtime; Remove in Settings deletes it. */
  sandbox: boolean
}
export interface Telemetry {
  level: string
  machineId: string
}
/** One persisted auto-tune result (spec 09 §1, 01 §4), keyed by modelKey in
 *  {@link Config.benchResults}. Survives restart so the model list/detail can show
 *  "N tok/s on your machine". Additive: absent in pre-bench configs (normalize seeds {}). */
export interface BenchResult {
  modelKey: string
  tps: number
  ttftMs: number
  vramMb: number | null
  params: { ctx: number; ngl: number; nglFit?: boolean; nCpuMoe: number; nCpuMoeFit?: boolean; parallel: number; kvTypeK: string; flashAttn: string }
  ts: string
}
export interface ApiKey {
  id: string
  name: string
  hash: string
  prefix: string
  createdAt: string
  lastUsedAt: string | null
  /** Turbo Link capability grant (ADR-376). ABSENT = a full-access key, which is what
   *  every key created before Turbo Link is. Never default this to an empty grant —
   *  that would silently revoke every existing key. */
  grant?: LinkGrant
  /** Which tenant this key authenticates (spec 27 §10). Absent on keys minted before the
   *  external API existed — those are treated as `local`, preserving their behavior exactly. */
  tenant?: string
  /** Coarse permissions: 'chats:read' | 'chats:write' | 'runs:write'. Absent ⇒ all three,
   *  so existing keys keep working unchanged. */
  scopes?: string[]
}
export interface LastLoaded {
  modelKey: string
  engineId: string
}
export interface HF {
  token: string
}
export interface GitHub {
  token: string
}
/** Web-search backend selection (F-020). */
export type SearchProvider = 'tavily' | 'kagi' | 'searxng' | 'keenable'
export interface SearchConfig {
  provider: SearchProvider
  tavilyApiKey?: string
  kagiApiKey?: string
  searxngUrl?: string
  keenableApiKey?: string
}

/** Built-in tool configuration (v0.7.0). */
export interface ToolsConfig {
  /** Legacy Tavily key (pre-F-020). Migrated into `search.tavilyApiKey` on load; kept for read. */
  tavily?: { apiKey: string }
  /** Pluggable web-search provider config (F-020). */
  search?: SearchConfig
  /** Global per-tool approval policy (tool-call approval gate). Every tool defaults
   *  to 'ask' unless explicitly set here to 'allow' or 'deny'. A per-conversation
   *  override (Conversation.toolOverrides) takes precedence over this map, except a
   *  'deny' here, which no chat override lifts; see resolveToolPolicy. */
  toolPolicies?: Record<string, 'ask' | 'allow' | 'deny'>
  /** Master toggle (Settings → Tool permissions), default OFF: when true, every tool
   *  call that would otherwise show an "awaiting approval" prompt runs immediately
   *  instead. Only silences a resolved 'ask' — an explicit 'deny' (global or
   *  per-conversation) is still honored; see resolveToolPolicy. */
  autoAllowAll?: boolean
  /** Settings → Tool permissions → "Read PDFs in fetch_url", default OFF (a proposed safety default:
   *  fetch_url feeds untrusted remote bytes to a PDF parser). When false, a PDF reply gets a fixed
   *  "PDF reading is disabled" note and is never parsed or decoded. */
  pdfReading?: boolean
  /** How long a chat reply waits for the answers to its tool calls set to Ask, all its calls
   *  together, in whole minutes (Settings → Tool permissions; CHAT_APPROVAL_WAIT_MINUTES's bounds,
   *  default 30). Past it the call still waiting, and every later one of the reply, is not run and
   *  the turn goes on as after a deny. 0 waits until answered. Chat turns only: Code's ask mode
   *  waits until answered. normalize always sets it. */
  chatApprovalWaitMinutes?: number
}

/** One MCP server the daemon manages as a tool provider (v0.7.0). */
export interface McpServer {
  id: string
  name: string
  transport: 'stdio' | 'sse'
  /** stdio only — command to spawn */
  command?: string
  /** stdio only — argv after command */
  args?: string[]
  /** stdio only — extra env vars for the child process */
  env?: Record<string, string>
  /** sse only — base URL of the MCP server */
  url?: string
  /** sse only — Bearer token injected as Authorization header on every request (ADR-124) */
  apiKey?: string
  enabled: boolean
}

/** MCP host configuration (v0.7.0). */
export interface McpConfig {
  servers: McpServer[]
}

/** Gateway intelligence (v0.6.0): auto model-swap + keep-N pool. */
export interface Gateway {
  /** When true, gateway requests that include a `model` field auto-load the named
   *  model if it isn't already running. Default on. */
  autoSwap: boolean
  /** Maximum number of models to keep loaded simultaneously. Default 1 = pure
   *  swap (unload A, load B). Values 2–4 keep multiple models hot in a pool with
   *  LRU eviction. Capped at 4. */
  keepN: number
  /** Largest request body, in MB, the `/v1/*` gateway accepts before refusing it with a 413 (scalability review 4.4):
   *  a body is buffered whole and JSON.parsed synchronously, so over LAN/remote access an unbounded one is an OOM or a
   *  stalled event loop. The default leaves room for base64 vision payloads. Config-file only. */
  maxBodyMb: number
}

/** The developer request log (issue #211 follow-up, superseding ADR-409): every completion this
 *  daemon proxies — external API clients, Code sessions, and in-app Chat alike — with LM
 *  Studio-style sampling params, timings and token counts. The log itself is ALWAYS in-memory
 *  only (never persisted, never sent to telemetry) regardless of these settings; `enabled` only
 *  gates whether entries are captured at all, and `captureBodies` gates the far more sensitive
 *  full prompt/response text within those entries. */
export interface RequestLogConfig {
  enabled: boolean
  /** Off by default (matches LM Studio's own default) — bodies are the most sensitive data in
   *  the app. Metadata (params, tokens, timings, status) is captured either way. */
  captureBodies: boolean
  maxEntries: number
}

/** Data retention (scalability review 2.4, chat/retention.ts): a daily sweep folds raw gateway usage rows older than
 *  `apiUsageRawDays` into daily totals (the dashboards read both, so their numbers do not change) and keeps the newest
 *  `routineRunsKept` runs per routine, deleting older ones with the conversation or Code session each one made. On by
 *  default. Bounds: config-bounds.ts RETENTION_BOUNDS. */
export interface RetentionConfig {
  enabled: boolean
  apiUsageRawDays: number
  routineRunsKept: number
}

/** ComfyUI GPU-coordination (so the LLM engine and ComfyUI don't fight over VRAM).
 *  Push-based: a one-time-installed ComfyUI custom node calls TurboLLM the moment a
 *  render starts (TurboLLM unloads the model + blocks loads) and when the queue drains
 *  (TurboLLM reloads the model it unloaded). No polling — see {@link ComfyGuard}. */
/** Speech-to-text through whisper.cpp (voice/voice-service.ts): what Settings → Voice saves on the daemon. The
 *  text-to-speech half of that screen is the browser's own voices and is kept in the browser. */
export interface SpeechToText {
  /** The whisper model transcriptions use: a catalog id (voice/whisper-catalog.ts) or the file name of a ggml model in
   *  <dataDir>/whisper/models. '' (and a model that is no longer there) uses the first installed one. */
  model: string
  /** Spoken language as a whisper code (`en`, `de`…), or `auto` to detect it per recording. */
  language: string
  /** A whisper-server binary to run instead of the one TurboLLM finds or installs. '' finds one. */
  serverPath: string
  /** Let whisper use the GPU when its build can. Off by default: the chat model's load was fitted to the VRAM that was
   *  free, and a whisper model loaded onto the same card afterwards takes from it. */
  gpu: boolean
  /** The model a hands-free voice conversation transcribes with: a model id as `model` takes, or '' for Automatic
   *  (the dictation model when it runs on the GPU, else the light model for the language). */
  conversationModel: string
}

export interface ComfyUI {
  enabled: boolean
  /** Absolute path to the ComfyUI `custom_nodes` dir the gate node was installed into
   *  (set by the in-app installer). Empty until installed — lets the UI show state. */
  gatePath: string
  /** ComfyUI's HTTP origin (e.g. `http://127.0.0.1:8188`). Used by the REVERSE gate to
   *  call ComfyUI's native `POST /free` so it drops its VRAM before TurboLLM loads a
   *  model. Empty disables the reverse direction (we can't reach ComfyUI). */
  url: string
  /** Reverse gate (F-011): when TurboLLM is about to load a model, first ask ComfyUI to
   *  free its VRAM. The symmetric counterpart of the forward (acquire/release) gate —
   *  whoever the user is actively driving wins the GPU. Off by default. */
  reverseGate: boolean
  /** Persist the llama-server KV prompt cache to disk before a ComfyUI-forced unload and
   *  restore it on reload, so a long prefix isn't re-prefilled. Opt-in; llama.cpp
   *  text-only. See slot-cache.ts. */
  cachePersist: boolean
  /** The command that starts ComfyUI on this computer when a job needs it (media generation, MGEN-C-003), kept
   *  exactly as typed. Empty: TurboLLM never starts ComfyUI. Changed only from this computer. */
  startCommand: string
  /** The folder the start command runs in. Empty: TurboLLM never starts ComfyUI. Changed only from this computer. */
  workingFolder: string
}
/** Media generation (MGEN-C-001, MGEN-C-032, MGEN-C-006): the selected backend, whether a render shares this
 *  computer's GPU with the chat model (null: the default rule decides), and the link forwarding uses. */
export interface MediaGenerationConfig {
  backend: string
  sharesGpu: boolean | null
  linkId: string | null
  /** The one-time `media:generate` grant migration of full-preset link tokens has run (MGEN-C-070.6). */
  grantsMigrated: boolean
  /** The active workflow ID per mode (media-generation/workflows MGWF-C-050, MGWF-C-101); a mode absent here, or
   *  naming a workflow that no longer exists, uses its default. Changed only through the workflows routes. */
  activeWorkflows: Record<string, string>
  /** "Blur NSFW results" (media-generation/nsfw-blur MGNB-C-002): off until turned on; this daemon's own setting. */
  blurNsfw: boolean
}
/** Guided/1-click compile-from-source settings (ADR-089 + ADR-100). The build runs
 *  `git clone` + `cmake` in the daemon process, which inherits the daemon's PATH. When
 *  the user's CUDA Toolkit / compiler lives in a conda env or a custom location (not on
 *  the system PATH), `nvcc` etc. aren't found and the build can't see CUDA. These dirs are
 *  prepended to PATH for BOTH the prerequisite probe and the actual build, so the user can
 *  point at their conda env's bin (or the CUDA bin) and have it picked up. Absolute paths. */
export interface BuildConfig {
  toolchainDirs: string[]
}
/** Standing-context filename candidates for Code's AGENTS.md-style injection
 *  (persona.ts's agentsMdBlock) — tried in order per side, first EXISTING match wins. Global-
 *  only for now (applies to every repo alike, not a per-repo setting — see decision-log for the
 *  rationale): solves the common "this repo uses CLAUDE.md, not AGENTS.md" case with zero
 *  configuration, since the shipped defaults already include CLAUDE.md. Entries must be
 *  RELATIVE (validate() below rejects an absolute one with a clean 400) — persona.ts still
 *  containment-checks each one again at read time regardless, since config.json is hand-editable
 *  and route-level validation alone can't be trusted as the only gate. */
export interface CodeConfig {
  /** Tried against each repo's own root. Defaults mirror persona.ts's own
   *  DEFAULT_AGENTS_MD_PROJECT_CANDIDATES (duplicated as a literal, not imported — config.ts
   *  stays dependency-free of feature modules by design; update both if this ever changes). */
  agentsMdProjectCandidates: string[]
  /** Tried against the global TurboLLM data dir (~/.turbollm). Mirrors persona.ts's
   *  DEFAULT_AGENTS_MD_GLOBAL_CANDIDATES. */
  agentsMdGlobalCandidates: string[]
  /** Which coding agent new Code sessions launch with. 'turbollm' is the built-in
   *  pi-SDK-backed chat UI (unchanged); the others launch full-screen inside the
   *  embedded terminal (turbollm launch <agent>, cli-launch.ts). Read ONCE at session
   *  creation and stamped onto the AgentRun (code-routes.ts) — a session's agent never
   *  changes after creation, same as repoRoot. Changing this only affects sessions
   *  created afterward. */
  defaultAgent: 'turbollm' | 'pi' | 'claude' | 'opencode'
  /** The ShellRef new Code sessions run in when the launchpad picks none (ADR-491): 'auto' (today's Git Bash / bash
   *  choice), a detected shell such as 'wsl:Arch', or a 'custom:<path>' set from the host only. Snapshotted onto the
   *  AgentRun at creation, like defaultAgent. */
  defaultShell: string
}
/** Cloud Launch deploy-link settings (ADR-153, RunPod recipe). RunPod is the only
 *  provider for now — a user who has published their own RunPod Template (following
 *  deploy/runpod/README.md) pastes its ID here; the Developer screen's "Deploy on
 *  RunPod" button just constructs and opens RunPod's own one-click deploy link with
 *  it. No credentials involved — full API-driven auto-provisioning is a separate,
 *  bigger, not-yet-built feature (the BYO-cloud orchestration line, ADR-003). */
export interface CloudDeployConfig {
  runpodTemplateId: string
}

/** Remote access provider ids (ADR-422, spec 30 §3). */
export const REMOTE_PROVIDERS = [
  'cloudflare-quick',
  'cloudflare-named',
  'tailscale-serve',
  'tailscale-funnel',
  'ngrok',
  'custom',
] as const
export type RemoteProviderId = (typeof REMOTE_PROVIDERS)[number]

/** Remote access (ADR-422). Top-level, like cloudDeploy/requestLog/tools — not nested under
 *  `daemon` — because it owns its own credentials and runtime, not a daemon listener setting. */
export interface RemoteAccessConfig {
  /** Desired state. Survives restarts — this is what replaces `--tunnel`. */
  enabled: boolean
  provider: RemoteProviderId
  /** Loopback port every provider's local leg connects to. MUST differ from daemon.port —
   *  `resolveIngressPort` enforces that rather than letting the second bind fail at start. */
  ingressPort: number
  cloudflare: {
    tunnelToken: string
    hostname: string
    accessTeamDomain: string
    accessAud: string
    requireAccess: boolean
  }
  ngrok: { authtoken: string; domain: string }
  /** Tailscale's PUBLIC port — 443/8443/10000 only. NOT the local target, which is
   *  ingressPort (spec 30 §3.4: do not conflate the two). */
  tailscale: { port: 443 | 8443 | 10000 }
  custom: { publicUrl: string }
  /** Capability scope minted remote tokens receive (§6.3). Structural rather than an import
   *  of link/types' LinkGrant: config.ts is the low-level store and must not depend on a
   *  feature module. Phase 5 validates these strings against LINK_CAPABILITIES, where that
   *  import is legal. */
  tokenGrant: { capabilities: string[]; models?: string[] }
  /** Last known public URL, shown immediately after a daemon restart, stale until probed. */
  lastUrl: string
  /** The provider that was serving lastUrl (absent in configs saved before it was recorded).
   *  auth.ts trusts lastUrl as Serve's name only when Serve saved it. */
  lastUrlProvider?: RemoteProviderId
}

/** Coerce anything unrecognized to the zero-setup default rather than leaving a broken id
 *  that no provider factory can resolve. */
export function normalizeProvider(v: unknown): RemoteProviderId {
  return (REMOTE_PROVIDERS as readonly string[]).includes(v as string)
    ? (v as RemoteProviderId)
    : 'cloudflare-quick'
}

/** The ingress listener and the main listener cannot share a port. Resolve the collision
 *  here — at config-read time — so it surfaces as a corrected value rather than an
 *  EADDRINUSE 30 seconds into startup. 6996/6997 are the only two ports this project uses,
 *  so the swap is between exactly those (AGENTS.md §2). */
export function resolveIngressPort(ingressPort: number, daemonPort: number): number {
  const p = Number.isInteger(ingressPort) && ingressPort > 0 && ingressPort < 65536 ? ingressPort : 6997
  if (p !== daemonPort) return p
  return daemonPort === 6997 ? 6996 : 6997
}

/** App-level auto-update settings (spec 29 B.4). Deliberately reuses the per-engine
 *  update vocabulary (`normalizeUpdatePolicy`, engines/update.ts: `off | notify | auto`,
 *  default `notify`) rather than inventing a second one — a user who has learned what
 *  "notify" means for an engine must not have to learn a different meaning for the app.
 *
 *  `dismissedVersion` is the "don't nag me twice for the same release" memory (spec 29
 *  B.3): the exact `latest` string the user dismissed the toast for. Daemon-side rather
 *  than browser-side deliberately — the same install is reached from several browsers
 *  (and from the desktop wrapper), and a per-browser memory would re-nag on each one. */
export interface AppUpdateConfig {
  /** `off` = never check/surface, `notify` = show the pill + one toast (default),
   *  `auto` = apply at the next idle moment (desktop: download in the background and
   *  install on quit). */
  policy: string
  /** The `latest` version whose toast the user dismissed, or '' when none. */
  dismissedVersion: string
}
/** A user-created chat Agent (Customize → Agents): a named system prompt with a
 *  scoped skill + tool allow-list, selected when starting a new conversation —
 *  distinct from {@link AgentType} below, which scopes the separate pi-driven
 *  background-run engine (filesystem read/write roots, max iterations). Chat
 *  agents never touch the filesystem outside the normal tool-approval gate. */
export interface CustomChatAgent {
  id: string
  name: string
  description: string
  systemPrompt: string
  /** Skill ids (from the shared skill library) auto-enabled when a conversation
   *  starts with this agent. */
  skillIds: string[]
  /** Tool names (built-ins + MCP) this agent may call. Baked into the conversation
   *  at creation time as an allow-list (spec: chat agents §1). */
  tools: string[]
}
/** A saved customization of a built-in agent (Customize → Agents "Edit" + Reset).
 *  Keyed by the built-in's fixed frontend id (e.g. 'default', 'code') — only the
 *  fields the user changed need be present; Reset deletes the entry, reverting to
 *  the frontend's hardcoded default. */
export type BuiltinAgentOverride = Partial<Pick<CustomChatAgent, 'name' | 'description' | 'systemPrompt' | 'skillIds' | 'tools'>>
/** One agent definition (spec 13 §2.1). Every agent — default, subagents, future
 *  write-capable coding agents — is an instance of this schema. */
export interface AgentType {
  id: string
  name: string
  description: string
  /** The agent's persona — its system prompt (spec 13 redesign §1.1). */
  systemPrompt?: string
  builtin?: boolean
  skills: string[]
  readRoots: string[]
  writeRoots: string[]
  callableAgents: string[]
  /** Tools this agent may NOT use (Pass D). Every tool — built-ins + MCP — is on by
   *  default; an id listed here is withheld. Empty/undefined = all tools available. */
  disabledTools?: string[]
  maxIterations?: number
}

/** Agents config block (spec 13 §2.1). Lives in config.json under `agents`. */
export interface AgentsConfig {
  agents: AgentType[]
}

/** Global model defaults (spec 05 §3): the base LoadProfile values applied when a
 *  model is first seen and has no saved per-model profile. Saved profiles and
 *  per-request overrides still take precedence; these only replace the built-in
 *  heuristics for the listed fields. */
export interface ModelDefaults {
  ctx: number
  ngl: number
  imageMaxTokens?: number
  /** Hard cap on tokens generated per response (0 = unlimited). Applied to in-app
   *  chat and clamped onto external gateway requests so nothing on this machine can
   *  exceed it. */
  maxTokens?: number
  /** Default K / V cache types (`--cache-type-k/-v`) for a llama.cpp-family model with none saved.
   *  Absent or '' = automatic (f16, q4_0 on Android). A type the loading engine does not list is
   *  not passed to it, so the model loads at f16 there. */
  kvTypeK?: string
  kvTypeV?: string
}
/** TRANSITIONAL (A1/A2): carries the model path + extra args until the
 *  model/profile system (spec 05, A4) replaces it. */
export interface DevModel {
  modelPath: string
  extraArgs: string[]
  label: string
}
/** One engine's saved profile for a model (issue #35), timestamped so
 *  {@link getModelProfile} can fall back to whichever engine's profile was saved most
 *  recently when the requested engine has none of its own. */
export interface ProfileEntry {
  profile: unknown
  updatedAt: string
}
/** A named saved load-config for a model (ADR-353). Many per modelKey, versus the single
 *  per-(model, engine) ProfileEntry in Config.modelProfiles. `profile` is `unknown`
 *  deliberately: config.ts must not import LoadProfile from models/profile.ts, which imports
 *  from this file. Consumers cast, exactly as every ProfileEntry.profile call site does. */
export interface ModelPreset {
  id: string
  name: string
  /** Engine this preset was tuned on; '' = any engine. */
  engineId: string
  profile: unknown
  updatedAt: string
  origin: 'manual' | 'autotune'
  /** tok/s measured by the auto-tune run that minted this (origin === 'autotune'). */
  benchTps?: number
}
export interface Config {
  version: number
  daemon: Daemon
  telemetry: Telemetry
  apiKeys: ApiKey[]
  /** Turbo Link: hosts THIS machine has linked out to (ADR-376). The inbound side is
   *  represented by apiKeys with a `grant`, not here. */
  links: LinkRecord[]
  /** Where non-local tenants' chats are stored (spec 27 §4.3/§4.5). `tenant='local'` —
   *  TurboLLM's own UI — is ALWAYS served by SQLite regardless of this setting. */
  chatStore: ChatStoreConfig
  engines: Engine[]
  /** Custom (non-catalog) engine identities, kept across Disable — see {@link CustomEngineSource}. */
  customEngineSources: CustomEngineSource[]
  /** Android only: app-owned engine rows the reconciler retired (an APK that does not ship a bundled file, an SDK
   *  engine that stopped being available), so a later start that has them again reinstates the same id, and with it
   *  the profiles, presets and lastLoaded still keyed on that id (ADR-462). Keyed by the bundled name, or
   *  `sdk:<sdk engine id>`. Bounded: one entry per bundled name plus one per SDK engine id ever listed. */
  androidRetiredEngines?: Record<string, RetiredEngine>
  /** Android only: set when a start without the in-app SDK moved the selection to the CPU server, so the next start
   *  whose SDK engine list is readable restores the earlier pick (founder Q2, I-5). Any pick by the user ends it. */
  androidSdkFallback?: AndroidSdkFallback
  activeEngineId: string
  /** The first-run seed (engines/seed.ts seedDefaultEngines) has run: it installed and selected the default llama.cpp
   *  build, or the config had an engine (or a custom engine's identity) when it was loaded. The seed runs only while
   *  this is false: a start that found no engine registered seeded again, so a user who had removed every engine got
   *  the default build registered and selected without choosing it (and downloaded when its folder was gone). A seed
   *  that fails (offline) leaves it false, so the next start tries again. */
  defaultEngineSeeded: boolean
  modelDirs: string[]
  /** The folder downloads/imports land in (spec 01 §3, ADR-035). When '' or not in
   *  modelDirs, the FIRST entry in modelDirs is the effective default. */
  primaryModelDir: string
  /** How many files the download manager streams at once (config-bounds.ts DOWNLOAD_CONCURRENCY: 1-8, default 2). Config
   *  only: no settings route exposes it. */
  downloadConcurrency: number
  /** Seconds a native engine's load may show no progress before it is stopped (config-bounds.ts ENGINE_LOAD_STALL_SECONDS: 0-600,
   *  default 120, 0 = never stall-stop). Config only. */
  engineLoadStallSeconds: number
  /** Saved per-model LoadProfiles, nested by (modelKey → engineId → {@link ProfileEntry})
   *  so two installed engines (even two builds of the same kind, e.g. llama.cpp CUDA vs
   *  Vulkan, each with its own {@link Engine.id}) keep independent tunes for the same
   *  model (issue #35). There's no fixed "default engine" to fall back to — the codebase
   *  has no reliable way to tell mainline llama.cpp apart from a fork like ik_llama.cpp or
   *  TurboQuant (both share `kind: 'llama-server'`) — so {@link getModelProfile} instead
   *  falls back to whichever engine's profile for the model was saved most recently
   *  (each entry carries its own `updatedAt`). The v2→v3 migration wraps each old flat
   *  profile into a single entry under the reserved engineId `'*'` (see {@link normalize}).
   *  `profile` values are still `unknown` (validated/shaped elsewhere as {@link LoadProfile}). */
  modelProfiles: Record<string, Record<string, ProfileEntry>>
  /** Named model load presets (ADR-353): modelKey → presets. Complements modelProfiles, which
   *  stays, keeps being written, and remains the fallback — zero presets ⇒ behaviour identical
   *  to pre-feature. Seeded from modelProfiles on load; accumulates as auto-tune mints. */
  modelPresets: Record<string, ModelPreset[]>
  /** Pinned preset per model (ADR-353 D4): modelKey → preset id. Cleared by a manual profile
   *  save, a profile reset, and deleting the pinned preset. */
  lastPresetId: Record<string, string>
  /** Models the user hid by hand (Models → Library, a model's "Hide"), by the model key modelProfiles and modelPresets
   *  use, oldest first. Kept here, not in the browser, so the choice holds on every page and device. The web UI leaves
   *  a hidden model out of the Library list (until its "Show hidden models" switch is on) and out of every model picker
   *  but ModelDetailDialog's draft-model select (a small draft is what one hides from the chat pickers), unless it is
   *  loaded. Nothing else changes: it keeps its files and settings, and it still loads when it is named (an API client,
   *  a routine or preset pinned to it, `turbollm launch --model`); the gateway's /v1/models and the Turbo Link listing
   *  still list it. Separate from the automatic hiding of models the selected engine cannot run (showAllEngineModels).
   *  A key no scanned model has is ignored. Bounded: PUT /api/v1/models/:key/hidden adds only a scanned model's key,
   *  deleting a model through TurboLLM drops its key, and normalize keeps the newest {@link HIDDEN_MODELS_CAP}. */
  hiddenModels: string[]
  /** Ids of the skills switched on for every new chat (Skills library → "On by default"). A new conversation created
   *  without skillIds of its own starts with these; one that names skillIds, even an empty list, gets exactly those.
   *  Ids the library no longer holds are dropped when the conversation is created. normalize always sets it. */
  defaultSkillIds: string[]
  /** Persisted auto-tune results keyed by modelKey (spec 09 §1, 01 §4). Additive;
   *  absent in old configs → normalize seeds {}. Never throws on load. */
  benchResults: Record<string, BenchResult>
  /** VRAM to keep free during auto-tune's offload search (MB), so a later desktop /
   *  ComfyUI VRAM grab can't tip the chosen config into a sysmem spill (bench.ts's
   *  `overHeadroom`). User-configurable via a Settings slider,
   *  {@link VRAM_HEADROOM_MIN_MB}–{@link VRAM_HEADROOM_MAX_MB}, default
   *  {@link VRAM_HEADROOM_DEFAULT_MB} — OR the {@link VRAM_HEADROOM_SPILL_MB} sentinel (0), an
   *  explicit opt-in to let auto-tune's MoE hill-climb spill past all headroom for more t/s.
   *  Absent in pre-this-feature configs → normalize seeds the default. */
  vramHeadroomMb: number
  lastLoaded: LastLoaded
  /** Turbo Link (ADR-382): the qualified `<machine>/<model>` id the user last pointed this
   *  install at, or '' for 'this machine's own engine'.
   *
   *  DAEMON-side deliberately, right next to lastLoaded, and for the same reason: the browser
   *  is not the only surface that has to know. It first lived in the web app's UI store, which
   *  made `turbollm launch <cli>` (a different process entirely) auto-load a LOCAL model while
   *  the UI showed a linked machine selected — founder-reported, 2026-08-23. A selection every
   *  surface must agree on is daemon state, not view state.
   *
   *  Never trusted blindly on read: a link that is offline (or no longer advertises that model)
   *  resolves to nothing through ModelRouter, so a stale value degrades to the local path
   *  rather than failing every request. */
  selectedRemoteModel: string
  autoLoadOnStart: boolean
  /** Settings → Models, "Show models for every engine" (off by default): the Models screen and the model pickers list
   *  every model, not only those the selected engine can run. A model listed that way still loads only on the selected
   *  engine (registry.engineForModel): a Load starts it there, and if the engine cannot load it the load fails with the
   *  engine's own error (compat.ts manualLoadRefusal). While it is on, the automatic loads (the gateway's auto-swap, a
   *  routine's swap and restore, the boot resume, ComfyUI's reload) start such a model there too, where with it off
   *  they refuse it. Nothing switches engines or suggests another. */
  showAllEngineModels: boolean
  hf: HF
  gh: GitHub
  modelDefaults: ModelDefaults
  featuredOverrideUrl: string
  comfyui: ComfyUI
  mediaGeneration: MediaGenerationConfig
  speechToText: SpeechToText
  gateway: Gateway
  requestLog: RequestLogConfig
  retention: RetentionConfig
  tools: ToolsConfig
  mcp: McpConfig
  /** Agents + skills configuration (spec 13 §2.1). */
  agents: AgentsConfig
  /** User-created chat Agents (Customize → Agents) — separate from {@link agents}
   *  above (the background pi-agent-run schema). */
  customAgents: CustomChatAgent[]
  /** Per-built-in-agent customizations (Customize → Agents "Edit" + Reset). */
  builtinAgentOverrides: Record<string, BuiltinAgentOverride>
  /** Compile-from-source settings (ADR-089/100): toolchain dirs prepended to PATH. */
  build: BuildConfig
  /** Code's AGENTS.md-style standing-context candidate lists. */
  code: CodeConfig
  /** Cloud Launch deploy-link settings (ADR-153). */
  cloudDeploy: CloudDeployConfig
  /** Remote access — tunnel providers, ingress port, credentials (ADR-422). */
  remoteAccess: RemoteAccessConfig
  /** App-level auto-update policy + dismissed-toast memory (spec 29 B.4). */
  appUpdate: AppUpdateConfig
  devModel?: DevModel
  /** Onboarding progress (spec 25 §3, ADR-338). Absent on pre-v1.11 configs;
   *  `normalizeOnboarding` supplies the default, so no migration step is needed. */
  /** Persisted onboarding progress. Deliberately a loose structural shape rather than an import of
   *  `OnboardingState` — config.ts is the low-level store and must not depend on a feature module.
   *  The nulls are real: `profile` and `completedAt` are null until the user picks a profile and
   *  finishes, and `normalizeOnboarding` (onboarding/state.ts) re-validates whatever is read back,
   *  so a hand-edited config degrades to the safe default instead of failing a daemon boot. */
  onboarding?: {
    status?: string
    profile?: string | null
    completedAt?: number | null
    schemaVersion?: number
    everLoadedModel?: boolean
  }
  /** External chat API (spec 27) — EXPERIMENTAL as of v1.11.3. Off by default — this surface
   *  exposes tenant data and must be an explicit opt-in, never something a version bump
   *  switches on. Known limitation an operator enabling this should know: a remote tenant's
   *  generations currently inherit the LOCAL install's own tool permissions (toolPolicies,
   *  autoAllowAll — including run_code on installs migrated from an older setting), not an
   *  independent trust boundary of their own (server.ts logs a warning at startup when this is
   *  enabled). */
  api?: { ext?: { enabled: boolean; maxInFlightPerTenant?: number; requestsPerMinutePerTenant?: number } }
}

export class ValueError extends Error {
  constructor(
    public field: string,
    msg: string,
  ) {
    super(`${field}: ${msg}`)
    this.name = 'ValueError'
  }
}

/** Pre-0.x location: the platform config dir (`%APPDATA%`, `~/Library/Application
 *  Support`, `~/.config`). Kept only so {@link migrateLegacyDataDir} can move old
 *  state into the canonical `~/.turbollm` dir. */
function legacyDataDir(): string {
  const base =
    process.platform === 'win32'
      ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
      : process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Application Support')
        : process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  return join(base, 'turbollm')
}

/** Canonical data directory: `~/.turbollm` on every OS (one stable, discoverable
 *  home for config, chats, engines, caches — same model as `~/.ollama`). All
 *  daemon state lives here; a `--config` override redirects it elsewhere. */
export function defaultDataDir(): string {
  return join(homedir(), '.turbollm')
}

export function defaultConfigPath(): string {
  return join(defaultDataDir(), 'config.json')
}

/** One-time move of pre-0.x state from the platform config dir into `~/.turbollm`,
 *  so existing config/engines/chats/caches survive the relocation. No-op once the
 *  new dir exists, when there's nothing to migrate, or when the two coincide.
 *  Call ONLY for the default location — never when `--config` overrides the path. */
export function migrateLegacyDataDir(): void {
  const next = defaultDataDir()
  const prev = legacyDataDir()
  if (prev === next || existsSync(next) || !existsSync(prev)) return
  try {
    mkdirSync(dirname(next), { recursive: true })
    renameSync(prev, next) // same volume (both under the home tree) → atomic
  } catch {
    // Cross-device or a locked file (e.g. an old daemon still holding the DB):
    // fall back to a recursive copy and leave the legacy dir in place.
    try {
      cpSync(prev, next, { recursive: true })
    } catch {
      /* leave legacy state where it is; a fresh default config will be written */
      return
    }
  }
  // Engine binPaths are absolute and may point into the old data dir (managed
  // llama.cpp builds live under <dataDir>/engines/…). Repoint them at the new
  // location so they don't dangle after the move. Decoded as load() decodes it: read as UTF-8, a
  // UTF-16 file (PowerShell 5.1's `>`) failed the parse here and kept every old binPath, though
  // load() then read the same file fine.
  try {
    const cfgPath = join(next, 'config.json')
    if (!existsSync(cfgPath)) return
    const cfg = JSON.parse(decodeConfigText(readFileSync(cfgPath))) as { engines?: { binPath?: string }[] }
    let changed = false
    for (const e of cfg.engines ?? []) {
      if (typeof e.binPath === 'string' && e.binPath.startsWith(prev)) {
        e.binPath = next + e.binPath.slice(prev.length)
        changed = true
      }
    }
    if (changed) writeFileAtomicSync(cfgPath, JSON.stringify(cfg, null, 2), { mode: CONFIG_FILE_MODE })
  } catch {
    /* best effort — a dangling managed build is pruned at startup anyway */
  }
}

/** Settings > Media generation before anything is chosen: ComfyUI, "shares GPU" by the address rule, no link. */
export const DEFAULT_MEDIA_GENERATION: Readonly<MediaGenerationConfig> = { backend: 'comfyui', sharesGpu: null, linkId: null, grantsMigrated: false, activeWorkflows: {}, blurNsfw: false }

/** The media generation block of `c`, or its defaults for a config object built without normalize() (a caller's own
 *  partial config, from before the block existed). */
export function mediaGenerationOf(c: DeepReadonly<Config>): DeepReadonly<MediaGenerationConfig> {
  return (c as { mediaGeneration?: DeepReadonly<MediaGenerationConfig> }).mediaGeneration ?? DEFAULT_MEDIA_GENERATION
}

export function defaultConfig(): Config {
  return {
    version: SCHEMA_VERSION,
    daemon: {
      host: '127.0.0.1',
      port: 6996,
      lanBind: false,
      requireApiKey: true,
      authToken: '',
      idleTtlMinutes: 60,
      openBrowserOnStart: true,
      theme: 'system',
      autoGenerateTitles: true,
      autoMemoryEnabled: false,
      experimental: { memory: false, cloudDeploy: false, routines: false, turboLink: false, remoteAccess: false, sandbox: false },
    },
    telemetry: { level: 'full', machineId: '' },
    apiKeys: [],
    links: [],
    chatStore: { kind: 'sqlite' },
    engines: [],
    customEngineSources: [],
    activeEngineId: '',
    defaultEngineSeeded: false,
    modelDirs: [],
    primaryModelDir: '',
    downloadConcurrency: DOWNLOAD_CONCURRENCY.default,
    engineLoadStallSeconds: ENGINE_LOAD_STALL_SECONDS.default,
    modelProfiles: {},
    modelPresets: {},
    lastPresetId: {},
    hiddenModels: [],
    defaultSkillIds: [],
    benchResults: {},
    vramHeadroomMb: VRAM_HEADROOM_DEFAULT_MB,
    lastLoaded: { modelKey: '', engineId: '' },
    selectedRemoteModel: '',
    autoLoadOnStart: false,
    showAllEngineModels: false,
    hf: { token: '' },
    gh: { token: '' },
    modelDefaults: { ctx: BUILTIN_MODEL_DEFAULT_CTX, ngl: 99, imageMaxTokens: 0, maxTokens: 0 },
    featuredOverrideUrl: '',
    comfyui: { enabled: false, gatePath: '', url: '', reverseGate: false, cachePersist: false, startCommand: '', workingFolder: '' },
    mediaGeneration: { ...DEFAULT_MEDIA_GENERATION, activeWorkflows: {} },
    speechToText: { model: '', language: 'auto', serverPath: '', gpu: false, conversationModel: '' },
    gateway: { autoSwap: true, keepN: 1, maxBodyMb: GATEWAY_MAX_BODY_MB.default },
    requestLog: { enabled: true, captureBodies: false, maxEntries: 500 },
    retention: { enabled: true, apiUsageRawDays: RETENTION_BOUNDS.apiUsageRawDays.default, routineRunsKept: RETENTION_BOUNDS.routineRunsKept.default },
    tools: { chatApprovalWaitMinutes: CHAT_APPROVAL_WAIT_MINUTES.default },
    mcp: { servers: [] },
    agents: { agents: [] },
    customAgents: [],
    builtinAgentOverrides: {},
    build: { toolchainDirs: [] },
    code: { agentsMdProjectCandidates: ['AGENTS.md', 'agents.md', 'CLAUDE.md'], agentsMdGlobalCandidates: ['agents.md', 'AGENTS.md', 'CLAUDE.md'], defaultAgent: 'turbollm', defaultShell: 'auto' },
    cloudDeploy: { runpodTemplateId: '' },
    remoteAccess: {
      enabled: false,
      provider: 'cloudflare-quick',
      ingressPort: 6997,
      cloudflare: { tunnelToken: '', hostname: '', accessTeamDomain: '', accessAud: '', requireAccess: false },
      ngrok: { authtoken: '', domain: '' },
      tailscale: { port: 443 },
      custom: { publicUrl: '' },
      tokenGrant: { capabilities: ['models:use'] },
      lastUrl: '',
    },
    appUpdate: { policy: 'notify', dismissedVersion: '' },
  }
}

/** config.json's text, in whatever encoding a Windows tool saved it. PowerShell 5.1's `>` and
 *  `Out-File` write UTF-16LE with a BOM (FF FE); `Set-Content -Encoding UTF8` and many editors
 *  put a UTF-8 BOM first. JSON.parse rejects each of these as read, so load() reset the whole
 *  config to defaults (API keys, engines, model dirs). A UTF-16BE BOM (FE FF) is decoded too. */
export function decodeConfigText(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le')
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    // No 'utf16be' Buffer encoding: swap to LE (swap16 needs an even length; drop a stray byte).
    return Buffer.from(bytes.subarray(2, bytes.length - (bytes.length % 2))).swap16().toString('utf16le')
  }
  return bytes.toString('utf8').replace(/^\uFEFF/, '')
}

/** The daemon's configured port from config.json, falling back to the shipped default — what
 *  `turbollm launch` and `turbollm mcp-server` dial when no pidfile names a running daemon.
 *  Best-effort — a missing/invalid config yields the shipped default. Keeps the literal default
 *  in ONE place (defaultConfig) rather than hardcoded. Decoded like load() does, so a BOM a
 *  Windows tool added does not read as "invalid" and silently put the shipped port in its place. */
export function configuredDaemonPort(configPath: string): number {
  try {
    const cfg = JSON.parse(decodeConfigText(readFileSync(configPath))) as { daemon?: { port?: number } }
    if (typeof cfg.daemon?.port === 'number' && cfg.daemon.port > 0) return cfg.daemon.port
  } catch { /* missing or invalid config — use the shipped default below */ }
  return defaultConfig().daemon.port
}

/** The mode config.json, its save tmp and its .broken-* backup are created with: read and write
 *  for the owner only. The file holds the tunnel, HF and GitHub tokens, the search keys, MCP env
 *  values and API keys, and link peer tokens; written with the default mode it was 0644 under the
 *  usual umask 022, and in a 0755 ~/.turbollm (macOS home folders, older Debian/Ubuntu, many
 *  servers) every other local account could read them, the daemon running or not. Windows keeps
 *  only the write bit of a mode, so the file stays writable there and the profile's ACLs protect
 *  it as before. */
const CONFIG_FILE_MODE = 0o600

/** Whether the file `st` describes belongs to another user than the one running this process.
 *  Windows has no uid to compare (process.getuid is undefined there): never. */
function ownedByAnotherUser(st: { uid: number }): boolean {
  const uid = process.getuid?.()
  return uid !== undefined && st.uid !== uid
}

/** The message a start prints, instead of crashing, when it may not read or write config.json
 *  (EACCES or EPERM from ConfigStore.load); undefined for any other error. A `sudo turbollm …` run
 *  with the owner's HOME (macOS keeps it) leaves files there that are root's: before load() stopped
 *  rewriting a file of another user's, `sudo turbollm --stop` replaced config.json with one root
 *  owned, mode 0600, and the owner's next start died with an uncaught EACCES on the read. So it
 *  says whose the file (or its folder) is and how to give it back. */
export function configAccessProblem(path: string, e: unknown): string | undefined {
  const code = (e as NodeJS.ErrnoException | undefined)?.code
  if (code !== 'EACCES' && code !== 'EPERM') return undefined
  const uid = process.getuid?.()
  let hint = 'Check that this user may read and write it and its folder.'
  for (const [what, p] of [['It', path], ['Its folder', dirname(path)]] as const) {
    let owner: number
    try {
      owner = statSync(p).uid
    } catch {
      continue
    }
    if (uid !== undefined && owner !== uid) {
      // Single-quoted for the shell, so a path with a `"`, `$` or backtick in it pastes as itself.
      const quoted = `'${p.replace(/'/g, `'\\''`)}'`
      hint =
        `${what} belongs to another user (uid ${owner}; this is uid ${uid}), as after running turbollm with sudo. ` +
        `Give it back to this user with:\n  sudo chown "$(id -un)" ${quoted}`
      break
    }
  }
  return `TurboLLM cannot read or write its config file ${path} (${(e as Error).message}).\n${hint}`
}

/** The two best-effort file operations of a load (error surfacing ERRS-C-012): a failure of either is written as a
 *  warn line naming the path and the error code, and the load goes on. */
export interface ConfigFiles {
  chmod(path: string, mode: number): void
  remove(path: string): void
}

export interface ConfigLoadOptions {
  files?: ConfigFiles
  warn?: WarnLine
}

const NODE_CONFIG_FILES: ConfigFiles = {
  chmod: (path, mode) => chmodSync(path, mode),
  remove: (path) => rmSync(path, { force: true }),
}

interface LoadBoundary {
  files: ConfigFiles
  warn: WarnLine
}

/** Remove the `<config>.<pid>.tmp` files (see ConfigStore.save) whose process is gone. A save
 *  writes the whole config, the HF and GitHub tokens and tunnel tokens included, to its tmp and
 *  then renames it into place; a process killed in between left it, and no later save overwrites
 *  another pid's, so each kept a copy of those tokens for good, after the user rotated or removed
 *  them. Run by every load (each daemon start, a refused one too). A live pid's is left: that
 *  process may be between its write and its rename (EPERM counts as live). Best-effort — never
 *  throws; a removal that fails is a warn line. */
function sweepDeadSaveTmps(configPath: string, boundary: LoadBoundary): void {
  const dir = dirname(configPath)
  const prefix = `${basename(configPath)}.`
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return // no data dir yet
  }
  for (const name of names) {
    if (isDeadSaveTmp(name, prefix)) removeDeadSaveTmp(join(dir, name), boundary)
  }
}

function isDeadSaveTmp(name: string, prefix: string): boolean {
  if (!name.startsWith(prefix) || !name.endsWith('.tmp')) return false
  const middle = name.slice(prefix.length, -'.tmp'.length)
  // No pid (an older version's shared `config.json.tmp`, which a daemon of that version may be
  // writing), or anything but the decimal pid save writes (Number() would read `0x1F` or `1e3`
  // as one): not ours to judge.
  if (!/^[1-9]\d*$/.test(middle)) return false
  const pid = Number(middle)
  // Our own pid's is a leftover too, of an earlier process that had this pid (killed between its
  // write and its rename): a save of ours runs in one synchronous call, so none is under way
  // now. It was left for our first save to remove, and a load that has nothing to save (a config
  // already in saved form) left it, tokens and all, until the first update().
  return pid === process.pid || !isProcessAlive(pid)
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function removeDeadSaveTmp(path: string, { files, warn }: LoadBoundary): void {
  try {
    files.remove(path)
  } catch (e) {
    warn(`[config] could not remove ${path}: ${errorCode(e)}`)
  }
}

/** An existing install's 0644 file (written before CONFIG_FILE_MODE) is tightened in place, not by a rewrite.
 *  Best-effort: a read-only mount still starts, with a warn line naming the path and the code. */
function tightenConfigMode(path: string, mode: number, { files, warn }: LoadBoundary): void {
  if (process.platform === 'win32' || (mode & 0o777) === CONFIG_FILE_MODE) return
  try {
    files.chmod(path, CONFIG_FILE_MODE)
  } catch (e) {
    warn(`[config] could not tighten ${path}: ${errorCode(e)}`)
  }
}

/** The config file's JSON when it is an object; null when it is not JSON or holds any other value (`null`, a number,
 *  text, a boolean, a list), which the load treats alike: backed up and reset (ERRS-C-017). */
function parseConfigObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export type DeepReadonly<T> = T extends (infer U)[]
  ? readonly DeepReadonly<U>[]
  : T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T

/** Freezes `value` and everything under it, in place. The config is plain JSON data, so a walk of own values covers it. */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const v of Object.values(value)) deepFreeze(v)
  }
  return value
}

export class ConfigStore {
  /** Set by stopSaving() (the restart keeper): config.json belongs to another process from then on. */
  private saving = true
  private readonly updateListeners = new Set<() => void>()

  private constructor(
    private data: Config,
    private filePath: string,
    private brokenPath = '',
    private brokenKept = false,
  ) {
    deepFreeze(data)
  }

  static load(path: string, options: ConfigLoadOptions = {}): ConfigStore {
    const boundary: LoadBoundary = { files: options.files ?? NODE_CONFIG_FILES, warn: options.warn ?? stderrWarn }
    sweepDeadSaveTmps(path, boundary)
    if (!existsSync(path)) {
      const store = new ConfigStore(defaultConfig(), path)
      store.save()
      return store
    }
    // Decoded first: a BOM (UTF-8 or UTF-16, see decodeConfigText) would otherwise send a valid
    // hand-edited config to the reset below.
    const bytes = readFileSync(path)
    const text = decodeConfigText(bytes)
    // A file of another user's is never rewritten or chmodded by a load. A save creates
    // config.json anew, owned by whoever saves, mode 0600: run as root (`sudo turbollm …` with the
    // owner's HOME, as macOS keeps it), every load did that, and the owner's next start could not
    // read its own config (an uncaught EACCES). The data stays in memory for this process.
    const st = statSync(path)
    const foreign = ownedByAnotherUser(st)
    const raw = parseConfigObject(text)
    if (raw === null) return ConfigStore.resetBroken(path, bytes, foreign)
    const version = typeof raw.version === 'number' ? raw.version : 0
    const cfg = version < SCHEMA_VERSION ? migrate(raw, version) : (raw as unknown as Config)
    normalize(cfg)
    const store = new ConfigStore(cfg, path)
    if (foreign) return store
    tightenConfigMode(path, st.mode, boundary)
    // Persist migration/normalization, when they changed anything: a config already in the form
    // save() writes is left as it is.
    if (JSON.stringify(cfg, null, 2) !== text) store.save()
    return store
  }

  /** A config file that is not a JSON object: its bytes backed up beside it, and the defaults in its place. */
  private static resetBroken(path: string, bytes: Buffer, foreign: boolean): ConfigStore {
    const backup = `${path}.broken-${Math.floor(Date.now() / 1000)}`
    // The file's own bytes: a decoded copy of a file in another encoding mangles its non-ASCII text.
    // Owner-only like config.json: it is a full copy, tokens included.
    writeFileAtomicSync(backup, bytes, { mode: CONFIG_FILE_MODE })
    // Another user's is left as it is by the load (see above): this process runs on the defaults,
    // and says so (brokenLeftInPlace) rather than that the file was reset. Its first update() (a
    // start's first telemetry event mints a machineId) still saves them over it, as the reset
    // did.
    const store = new ConfigStore(defaultConfig(), path, backup, foreign)
    if (!foreign) store.save()
    return store
  }

  /** A mutable deep copy: for a caller that changes it, or keeps it past the next update(). A reader that only
   *  looks, above all on a per-request path, uses read(): the clone costs ~2 ms on a library-sized config. */
  snapshot(): Config {
    return structuredClone(this.data)
  }

  /** The live config, not a copy: the same object until the next update() replaces it. Deep-frozen, so a caller that
   *  mutates it throws (and cannot corrupt what every other reader sees) instead of silently doing so. */
  read(): DeepReadonly<Config> {
    return this.data
  }

  /** Mutate the config under one synchronous call, then validate + persist. */
  update(fn: (c: Config) => void): void {
    const work = structuredClone(this.data)
    fn(work)
    validate(work)
    // A frozen COPY: `fn` may have put in objects its caller still holds and changes (Registry.add*'s engine, a link
    // record, an API key, an MCP server, a custom agent), which freezing `work` in place froze under them (review L4).
    // One more clone per write; update() is not on a hot path.
    this.data = deepFreeze(structuredClone(work))
    if (this.saving) this.save()
    this.tellUpdateListeners()
  }

  /** Call `listener` after every update, once the new config is readable; returns the function that stops it. For
   *  state worked out from the config that must follow a settings write (the voice service's GPU warm-up). */
  onUpdate(listener: () => void): () => void {
    this.updateListeners.add(listener)
    return () => { this.updateListeners.delete(listener) }
  }

  /** A listener that throws is logged: the write has happened, and every other listener still hears it. */
  private tellUpdateListeners(): void {
    for (const listener of [...this.updateListeners]) {
      try {
        listener()
      } catch (e) {
        console.warn(`[config] an update listener failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }

  /** For the restart keeper (cli.ts becomeKeeper): from now on update() changes this process's copy only, and never
   *  writes config.json. The keeper is the old process, its copy as it stood at the restart, and its replacement owns
   *  the file: work of the old process still in flight there (a Turbo Link probe's heartbeat, an install that ends)
   *  wrote that stale copy over the replacement's config, undoing what the user had changed since. */
  stopSaving(): void {
    this.saving = false
  }

  dir(): string {
    return dirname(this.filePath)
  }
  path(): string {
    return this.filePath
  }
  brokenBackup(): string {
    return this.brokenPath
  }
  /** An unparsable config.json of another user's: backed up (brokenBackup) but not reset on disk,
   *  as a load never writes one; this process runs on the defaults, and its first update() writes
   *  them over the file. */
  brokenLeftInPlace(): boolean {
    return this.brokenKept
  }

  private save(): void {
    mkdirSync(dirname(this.filePath), { recursive: true })
    // Owner-only (CONFIG_FILE_MODE): the rename keeps the tmp's mode, so config.json is 0600 after every save
    // (load() tightens an existing install's 0644 file in place). The tmp file is per-process: a process that
    // loads the config can save it too, and a shared tmp name let two saves overwrite each other's.
    writeFileAtomicSync(this.filePath, JSON.stringify(this.data, null, 2), { mode: CONFIG_FILE_MODE })
  }
}

// ---- migration & validation ---------------------------------------------

function migrate(raw: Record<string, unknown>, from: number): Config {
  const cfg = defaultConfig()
  if (typeof raw.host === 'string') cfg.daemon.host = raw.host
  if (typeof raw.port === 'number') cfg.daemon.port = raw.port

  const old = raw.engine as { name?: string; binPath?: string; args?: string[] } | undefined
  if (old?.binPath) {
    const eng: Engine = {
      id: randomUUID(),
      name: old.name || 'llama-server',
      binPath: old.binPath,
      kind: 'llama-server',
      version: '',
      capabilities: { kvTypes: [], flags: [] },
      addedAt: new Date().toISOString(),
    }
    cfg.engines.push(eng)
    cfg.activeEngineId = eng.id
    const { modelPath, extra } = splitLaunchArgs(old.args || [])
    if (modelPath) cfg.devModel = { modelPath, extraArgs: extra, label: old.name || '' }
  }
  cfg.version = SCHEMA_VERSION
  // Carry EVERY top-level key from the old file forward — both unknown keys (ride-along)
  // and known ones (engines/apiKeys/modelProfiles/benchResults/modelDirs/lastLoaded/…).
  // Copying known keys too is required now that this runs for v2→v3 (issue #35): the
  // ancient pre-v1 path only special-cases the legacy engine/host/port keys, so for a
  // v2 config the rest of migrate() is a no-op and dropping known keys here would wipe
  // real user data. normalize() reseats/validates each field afterward (including the
  // shape migration of modelProfiles), so an old value simply gets normalized in place.
  for (const [k, v] of Object.entries(raw)) {
    if (k !== 'engine' && k !== 'host' && k !== 'port' && k !== 'version') {
      ;(cfg as unknown as Record<string, unknown>)[k] = v
    }
  }
  // A file with no selection on record (and no pre-v1 engine, selected above) is one normalize() starts on the first
  // engine: defaultConfig's '' would read as a selection the user cleared.
  if (typeof raw.activeEngineId !== 'string' && !old?.binPath) delete (cfg as Partial<Config>).activeEngineId
  // v3→v4 (ADR-299, revised by the ADR-299-Decision-4 supersession on 2026-08-01): every
  // pre-existing config already has telemetry.level stored as 'off', because
  // normalizeTelemetryLevel() has coerced any missing/legacy value to 'off' since
  // ADR-041 — and TELEMETRY_UI_ENABLED was false for this product's ENTIRE life until
  // ADR-299 shipped, so no human could ever have chosen 'off' through the UI. That makes
  // it a synthetic default, not a real choice, so it is bumped to the new default ('full')
  // rather than left stuck opted-out forever with no consent card left to ever ask.
  // Gated on `_from < 4` (not merely "this is inside migrate()") so a future, unrelated
  // v4→v5 migration cannot re-fire this and overwrite a REAL 'off' choice a user makes
  // after this release.
  if (from < 4 && cfg.telemetry.level === 'off') cfg.telemetry.level = 'full'
  return cfg
}

/** Extract the model path (after -m/--model) and the remaining args minus the
 *  flags the manager injects itself. */
export function splitLaunchArgs(args: string[]): { modelPath: string; extra: string[] } {
  let modelPath = ''
  const extra: string[] = []
  let skipNext = false
  for (let i = 0; i < args.length; i++) {
    if (skipNext) {
      skipNext = false
      continue
    }
    const a = args[i]
    if (a === '-m' || a === '--model') {
      modelPath = args[i + 1] ?? ''
      skipNext = true
    } else if (a === '--host' || a === '--port') {
      skipNext = true
    } else if (a === '--metrics' || a === '--no-webui') {
      // manager injects these; drop
    } else {
      extra.push(a)
    }
  }
  return { modelPath, extra }
}

function normalize(c: Config): void {
  const d = defaultConfig()
  c.daemon = { ...d.daemon, ...(c.daemon ?? {}) }
  c.telemetry = { ...d.telemetry, ...(c.telemetry ?? {}) }
  c.hf = { ...d.hf, ...(c.hf ?? {}) }
  // `gh` was added to defaultConfig() WITHOUT a SCHEMA_VERSION bump, so every config file
  // written before it (i.e. every existing install) has no `gh` key and migrate() never runs.
  // Anything reading cfg.gh.token then throws — which took out GET /api/v1/settings (the whole
  // Settings screen 500'd) and /api/v1/build/git-branches (branch dropdown silently fell back
  // to a single 'main' entry). Backfill it here, next to hf, so old files self-heal on load.
  c.gh = { ...d.gh, ...(c.gh ?? {}) }
  // Missing in pre-modelDefaults config files → fall back to the built-in defaults
  // (treat absent as defaults; never throw on an old file).
  c.modelDefaults = { ...d.modelDefaults, ...(c.modelDefaults ?? {}) }
  c.lastLoaded = { ...d.lastLoaded, ...(c.lastLoaded ?? {}) }
  // Absent in every config written before ADR-382 → '' (no remote selection), which is exactly
  // the pre-Turbo-Link behaviour.
  if (typeof c.selectedRemoteModel !== 'string') c.selectedRemoteModel = ''
  c.apiKeys ??= []
  c.links ??= []
  c.engines ??= []
  c.customEngineSources ??= []
  // A config from before the key, or one that gained an engine since the seed was recorded, has had engines set up:
  // once the user removes them all, the next start must not install and select the default build for them.
  c.defaultEngineSeeded = c.defaultEngineSeeded === true || c.engines.length > 0 || c.customEngineSources.length > 0
  c.modelDirs ??= []
  // Primary model dir (spec 01 §3, ADR-035): absent in old files → '' (effective
  // default falls back to the first modelDir). Never throw on an old config.
  c.primaryModelDir ??= ''
  // Absent in older files, or hand-edited out of range / to a non-integer: the default, never a throw on load.
  c.downloadConcurrency = loadBounded(c.downloadConcurrency, DOWNLOAD_CONCURRENCY)
  c.engineLoadStallSeconds = loadBounded(c.engineLoadStallSeconds, ENGINE_LOAD_STALL_SECONDS)
  // Per-engine model profiles (issue #35, schema v3): modelProfiles moved from a flat
  // { modelKey → profile } map to a nested { modelKey → { engineId → ProfileEntry } } map
  // so two installed engines keep independent tunes for the same model. Migrate in place,
  // shape-based and idempotent (runs every load; must not double-wrap an already-nested
  // value). Discriminator: a v2 flat profile is a LoadProfile, which always carries a
  // numeric `ctx` at its top level; a v3 nested map is keyed by engineId (UUID or the
  // reserved '*'), whose VALUES are {@link ProfileEntry} wrappers — so the map itself
  // never has a top-level numeric `ctx`. Old profiles are wrapped into a single entry
  // under the reserved fallback key '*', timestamped at migration time — this is fine
  // even though it's an approximation of "when it was really last used": it's the only
  // entry that exists yet, so it's trivially the most recent, and any future per-engine
  // save (necessarily later) naturally outranks it via getModelProfile's fallback.
  c.modelProfiles ??= {}
  for (const [modelKey, val] of Object.entries(c.modelProfiles)) {
    if (val && typeof val === 'object' && typeof (val as { ctx?: unknown }).ctx === 'number') {
      c.modelProfiles[modelKey] = { '*': { profile: val, updatedAt: new Date().toISOString() } }
    }
  }
  // Seed modelPresets from modelProfiles (ADR-353): a model with saved profile slots but no
  // presets yet gets one preset per engine slot, so an upgrade never loses the user's tunes.
  // Idempotent — a present array (EVEN AN EMPTY ONE) means "already seeded", so this never
  // re-mints. modelProfiles is only READ here: never deleted, never modified.
  c.modelPresets ??= {}
  for (const [modelKey, byEngineRaw] of Object.entries(c.modelProfiles)) {
    if (Array.isArray((c.modelPresets as Record<string, unknown>)[modelKey])) continue
    if (!byEngineRaw || typeof byEngineRaw !== 'object') continue
    const entries = Object.entries(byEngineRaw as Record<string, ProfileEntry>).filter(
      ([, e]) => !!e && typeof e === 'object' && typeof e.updatedAt === 'string' && e.profile !== undefined,
    )
    if (entries.length === 0) continue
    // Naming. One slot → "Saved". Several → qualify each one so they can be told apart in the
    // dropdown, because a list of "Saved", "Saved (2)", "Saved (3)" is useless for choosing:
    //   - engine still installed → "Saved (<engine name>)", using Engine.name VERBATIM (it is a
    //     full build label — do not prettify).
    //   - reserved ANY_ENGINE slot, or an engine since UNINSTALLED → fall back to the profile's
    //     own save date, "Saved (YYYY-MM-DD)". A date is what the user actually has to go on
    //     once the engine that produced it is gone; an engine id would be noise. Uninstalled
    //     engines are the COMMON case on a machine that churns through builds, not an edge case.
    //   - anything still colliding after that (two slots saved the same day) → " (2)", " (3)"…
    const seen = new Map<string, number>()
    c.modelPresets[modelKey] = entries.map(([engineId, entry]) => {
      const engine = engineId === ANY_ENGINE ? undefined : c.engines.find((e) => e.id === engineId)
      const qualifier = engine ? engine.name : entry.updatedAt.slice(0, 10)
      const base = entries.length === 1 ? 'Saved' : `Saved (${qualifier})`
      const n = (seen.get(base) ?? 0) + 1
      seen.set(base, n)
      return {
        id: randomUUID(),
        name: n > 1 ? `${base} (${n})` : base,
        engineId: engineId === ANY_ENGINE ? '' : engineId,
        profile: entry.profile,
        updatedAt: entry.updatedAt,
        origin: 'manual' as const,
      }
    })
  }
  // Persisted auto-tune results (spec 09 §1): absent in pre-bench configs → {}.
  c.benchResults ??= {}
  // VRAM headroom slider: absent/garbage (pre-feature config, or a stale out-of-range
  // value) → the default, never thrown on load — mirrors the gateway.keepN clamp below.
  // VRAM_HEADROOM_SPILL_MB (0) is a valid, distinct value — the explicit "allow spill" opt-in —
  // not an out-of-range value to normalize away.
  c.vramHeadroomMb =
    typeof c.vramHeadroomMb === 'number' &&
    (c.vramHeadroomMb === VRAM_HEADROOM_SPILL_MB || (c.vramHeadroomMb >= VRAM_HEADROOM_MIN_MB && c.vramHeadroomMb <= VRAM_HEADROOM_MAX_MB))
      ? c.vramHeadroomMb
      : VRAM_HEADROOM_DEFAULT_MB
  c.autoLoadOnStart ??= false
  c.showAllEngineModels = c.showAllEngineModels === true
  c.featuredOverrideUrl ??= ''
  // Speech-to-text (absent in configs from before voice input → defaults). A language whisper does not know is reset
  // rather than kept: whisper-server refuses every request that names one.
  const stt = (c.speechToText ?? {}) as Partial<SpeechToText>
  c.speechToText = {
    model: typeof stt.model === 'string' ? stt.model : '',
    language: isWhisperLanguage(stt.language) ? stt.language : 'auto',
    serverPath: typeof stt.serverPath === 'string' ? stt.serverPath : '',
    gpu: stt.gpu === true,
    conversationModel: typeof stt.conversationModel === 'string' ? stt.conversationModel : '',
  }
  // ComfyUI coordination (absent in pre-comfyui configs → defaults; never throw on an
  // old file). Reseat only the known fields so the retired url/pollSeconds keys from
  // the earlier polling design don't linger on disk.
  const cu = (c.comfyui ?? {}) as Partial<ComfyUI>
  c.comfyui = {
    enabled: !!cu.enabled,
    gatePath: typeof cu.gatePath === 'string' ? cu.gatePath : '',
    // Reverse gate (F-011): ComfyUI origin + opt-in toggle. Absent in pre-F-011 configs
    // → '' / false. Reseated here (like the other known fields) so they aren't dropped.
    url: typeof cu.url === 'string' ? cu.url : '',
    reverseGate: !!cu.reverseGate,
    // KV prompt-cache persistence (F-014): opt-in. Absent in pre-F-014 configs → false.
    // Reseated like the other known fields so it isn't dropped on every load.
    cachePersist: !!cu.cachePersist,
    // Media generation's start fields (MGEN-C-003.7): absent before it → empty, kept exactly as typed.
    startCommand: typeof cu.startCommand === 'string' ? cu.startCommand : '',
    workingFolder: typeof cu.workingFolder === 'string' ? cu.workingFolder : '',
  }
  c.mediaGeneration = normalizeMediaGeneration(c.mediaGeneration)
  // Gateway intelligence (v0.6.0): absent in pre-v0.6.0 configs → defaults; never throw.
  const gw = (c.gateway ?? {}) as Partial<Gateway>
  c.gateway = {
    autoSwap: gw.autoSwap !== false,
    keepN: typeof gw.keepN === 'number' && gw.keepN >= 1 ? Math.min(Math.floor(gw.keepN), 4) : 1,
    maxBodyMb: loadBounded(gw.maxBodyMb, GATEWAY_MAX_BODY_MB),
  }
  // Developer request log (issue #211 follow-up): absent in pre-this-feature configs →
  // defaults (on, bodies off). `captureBodies` in particular must never silently flip on for
  // an existing install just because the field was missing — it is the one field this block
  // does NOT `!== false`-default to true.
  const rl = (c.requestLog ?? {}) as Partial<RequestLogConfig>
  c.requestLog = {
    enabled: rl.enabled !== false,
    captureBodies: rl.captureBodies === true,
    maxEntries: typeof rl.maxEntries === 'number' && rl.maxEntries >= 50 ? Math.min(Math.floor(rl.maxEntries), 5000) : 500,
  }
  // Data retention (scalability review 2.4): absent in configs written before it → on, with the defaults. A value out of
  // range (hand-edited) loads as its default, never a throw; a fraction is floored.
  const rt = (c.retention ?? {}) as Partial<RetentionConfig>
  c.retention = {
    enabled: rt.enabled !== false,
    apiUsageRawDays: loadBounded(rt.apiUsageRawDays, RETENTION_BOUNDS.apiUsageRawDays),
    routineRunsKept: loadBounded(rt.routineRunsKept, RETENTION_BOUNDS.routineRunsKept),
  }
  // Built-in tools (v0.7.0): absent in pre-v0.7.0 configs → empty defaults.
  const tl = (c.tools ?? {}) as Partial<ToolsConfig>
  c.tools = {}
  if (tl.tavily && typeof tl.tavily.apiKey === 'string') {
    c.tools.tavily = { apiKey: tl.tavily.apiKey }
  }
  // Search provider (F-020): absent in pre-F-020 configs → default 'tavily', migrating any
  // legacy tavily.apiKey into search.tavilyApiKey so existing keys keep working.
  const sl = (tl.search ?? {}) as Partial<SearchConfig>
  const provider: SearchProvider =
    sl.provider === 'kagi' || sl.provider === 'searxng' || sl.provider === 'keenable' ? sl.provider : 'tavily'
  c.tools.search = {
    provider,
    tavilyApiKey: sl.tavilyApiKey ?? c.tools.tavily?.apiKey ?? undefined,
    kagiApiKey: sl.kagiApiKey ?? undefined,
    searxngUrl: typeof sl.searxngUrl === 'string' && sl.searxngUrl.trim() ? sl.searxngUrl.trim() : undefined,
    keenableApiKey: typeof sl.keenableApiKey === 'string' && sl.keenableApiKey.trim() ? sl.keenableApiKey.trim() : undefined,
  }
  // Tool approval-gate policies (replaces the old F-019 requireRunCodeConfirmation stub):
  // always a plain object; strip any invalid values rather than crash on a garbled config.
  const rawPolicies = (tl.toolPolicies ?? {}) as Record<string, unknown>
  const toolPolicies: Record<string, 'ask' | 'allow' | 'deny'> = {}
  for (const [toolName, v] of Object.entries(rawPolicies)) {
    if (v === 'ask' || v === 'allow' || v === 'deny') toolPolicies[toolName] = v
  }
  // Migration: users who had explicitly disabled the old run_code confirmation
  // (requireRunCodeConfirmation === false) get that intent preserved as an explicit
  // 'allow' policy for run_code — but only if they haven't already set one via the
  // new toolPolicies map. Everyone else falls through to the new 'ask' default, which
  // is a strict improvement over the old permanently-broken confirmation stub.
  const legacyRequireRunCodeConfirmation = (tl as Record<string, unknown>).requireRunCodeConfirmation
  if (legacyRequireRunCodeConfirmation === false && toolPolicies.run_code === undefined) {
    toolPolicies.run_code = 'allow'
  }
  c.tools.toolPolicies = toolPolicies
  c.tools.autoAllowAll = tl.autoAllowAll === true
  c.tools.pdfReading = tl.pdfReading === true
  // Absent in configs written before the setting, or hand-edited out of range: the default (30
  // minutes), never a throw on load. A fraction is floored, as the minutes it stands for.
  c.tools.chatApprovalWaitMinutes = loadBounded(tl.chatApprovalWaitMinutes, CHAT_APPROVAL_WAIT_MINUTES)
  // MCP host (v0.7.0): absent in pre-v0.7.0 configs → empty server list.
  const mc = (c.mcp ?? {}) as Partial<McpConfig>
  c.mcp = {
    servers: Array.isArray(mc.servers)
      ? mc.servers.filter((s): s is McpServer =>
          typeof s === 'object' && s !== null &&
          typeof s.id === 'string' && typeof s.name === 'string' &&
          (s.transport === 'stdio' || s.transport === 'sse'))
      : [],
  }
  // Agents config (spec 13 §2.1): absent in pre-agent configs → seed the default agent.
  if (!c.agents || !Array.isArray(c.agents.agents) || c.agents.agents.length === 0) {
    const dataDir = join(homedir(), '.turbollm')
    c.agents = {
      agents: [{
        id: 'default',
        name: 'Default Agent',
        description: 'Full capabilities — all skills, reads its workspace, writes its own config dir.',
        builtin: true,
        skills: ['*'],
        readRoots: [dataDir],
        writeRoots: [dataDir],
        callableAgents: ['*'],
        maxIterations: 30,
      }],
    }
  } else {
    // Ensure the builtin default exists; don't create a second one.
    if (!c.agents.agents.some(a => a.builtin)) {
      const dataDir = join(homedir(), '.turbollm')
      c.agents.agents.unshift({
        id: 'default',
        name: 'Default Agent',
        description: 'Full capabilities — all skills, reads its workspace, writes its own config dir.',
        builtin: true,
        skills: ['*'],
        readRoots: [dataDir],
        writeRoots: [dataDir],
        callableAgents: ['*'],
        maxIterations: 30,
      })
    }
  }
  // Custom chat agents (Customize → Agents): absent in pre-feature configs → [].
  // Filter to well-shaped entries rather than throwing on a garbled config.
  c.customAgents = Array.isArray(c.customAgents)
    ? c.customAgents.filter((a): a is CustomChatAgent =>
        !!a && typeof a === 'object' &&
        typeof (a as CustomChatAgent).id === 'string' && typeof (a as CustomChatAgent).name === 'string')
      .map((a) => ({
        id: a.id,
        name: a.name,
        description: typeof a.description === 'string' ? a.description : '',
        systemPrompt: typeof a.systemPrompt === 'string' ? a.systemPrompt : '',
        skillIds: Array.isArray(a.skillIds) ? a.skillIds.filter((s): s is string => typeof s === 'string') : [],
        tools: Array.isArray(a.tools) ? a.tools.filter((t): t is string => typeof t === 'string') : [],
      }))
    : []
  // Model load presets (ADR-353): absent in pre-feature configs → {}. Defensively filter to
  // well-shaped entries rather than throwing on a hand-edited config. Arrays are KEPT even when
  // they filter down to EMPTY — a present-but-empty array means "already seeded" to the seed
  // migration, and dropping the key would resurrect deleted presets on the next load.
  c.modelPresets ??= {}
  const cleanedPresets: Record<string, ModelPreset[]> = {}
  for (const [modelKey, rawArr] of Object.entries(c.modelPresets as Record<string, unknown>)) {
    if (!Array.isArray(rawArr)) continue
    cleanedPresets[modelKey] = rawArr
      .filter((p): p is ModelPreset =>
        !!p && typeof p === 'object' &&
        typeof (p as ModelPreset).id === 'string' && typeof (p as ModelPreset).name === 'string' &&
        typeof (p as ModelPreset).engineId === 'string' &&
        typeof (p as ModelPreset).updatedAt === 'string' &&
        ((p as ModelPreset).origin === 'manual' || (p as ModelPreset).origin === 'autotune'))
      .map((p) => ({
        id: p.id,
        name: p.name,
        engineId: p.engineId,
        profile: p.profile,
        updatedAt: p.updatedAt,
        origin: p.origin,
        ...(typeof p.benchTps === 'number' && Number.isFinite(p.benchTps) ? { benchTps: p.benchTps } : {}),
      }))
  }
  c.modelPresets = cleanedPresets
  // Pins: keep only those that still resolve to a surviving preset of the same model.
  c.lastPresetId ??= {}
  const cleanedPins: Record<string, string> = {}
  for (const [modelKey, pin] of Object.entries(c.lastPresetId as Record<string, unknown>)) {
    if (typeof pin !== 'string' || !pin) continue
    if (!(cleanedPresets[modelKey] ?? []).some((p) => p.id === pin)) continue
    cleanedPins[modelKey] = pin
  }
  c.lastPresetId = cleanedPins
  // Hidden models: absent in older configs → []. Non-empty strings only, each once, the newest HIDDEN_MODELS_CAP kept,
  // so a hand-edited list cannot carry junk or grow without bound.
  c.hiddenModels = Array.isArray(c.hiddenModels)
    ? [...new Set(c.hiddenModels.filter((k): k is string => typeof k === 'string' && k !== ''))].slice(-HIDDEN_MODELS_CAP)
    : []
  // Default skills: absent in older configs → []. Non-empty strings only, each once.
  c.defaultSkillIds = Array.isArray(c.defaultSkillIds)
    ? [...new Set(c.defaultSkillIds.filter((id): id is string => typeof id === 'string' && id !== ''))].slice(-DEFAULT_SKILLS_CAP)
    : []
  // Built-in agent overrides (Customize → Agents "Edit" + Reset): absent in
  // pre-feature configs → {}. Filter to well-shaped entries.
  const rawOverrides = (c.builtinAgentOverrides ?? {}) as Record<string, unknown>
  const builtinAgentOverrides: Record<string, BuiltinAgentOverride> = {}
  for (const [id, v] of Object.entries(rawOverrides)) {
    if (!v || typeof v !== 'object') continue
    const o = v as Partial<BuiltinAgentOverride>
    const clean: BuiltinAgentOverride = {}
    if (typeof o.name === 'string') clean.name = o.name
    if (typeof o.description === 'string') clean.description = o.description
    if (typeof o.systemPrompt === 'string') clean.systemPrompt = o.systemPrompt
    if (Array.isArray(o.skillIds)) clean.skillIds = o.skillIds.filter((s): s is string => typeof s === 'string')
    if (Array.isArray(o.tools)) clean.tools = o.tools.filter((t): t is string => typeof t === 'string')
    if (Object.keys(clean).length) builtinAgentOverrides[id] = clean
  }
  c.builtinAgentOverrides = builtinAgentOverrides
  // Compile-from-source toolchain dirs (ADR-089/100): absent in pre-build configs → [].
  // Keep only non-empty strings; the validator enforces absolute paths.
  const bd = (c.build ?? {}) as Partial<BuildConfig>
  c.build = {
    toolchainDirs: Array.isArray(bd.toolchainDirs)
      ? bd.toolchainDirs.filter((p): p is string => typeof p === 'string' && p.trim() !== '').map((p) => p.trim())
      : [],
  }
  // AGENTS.md candidate lists: absent/empty in pre-this-decision configs → the real defaults
  // (NOT []), so a fresh/upgraded config resolves standing context exactly like the old hardcoded
  // 'AGENTS.md'/'agents.md' literals did, plus CLAUDE.md. The validator enforces relative paths.
  const cc = (c.code ?? {}) as Partial<CodeConfig>
  const cleanCandidates = (v: unknown, fallback: string[]): string[] => {
    const filtered = Array.isArray(v) ? v.filter((p): p is string => typeof p === 'string' && p.trim() !== '').map((p) => p.trim()) : []
    return filtered.length > 0 ? filtered : fallback
  }
  const ALLOWED_AGENTS = new Set(['turbollm', 'pi', 'claude', 'opencode'])
  c.code = {
    agentsMdProjectCandidates: cleanCandidates(cc.agentsMdProjectCandidates, ['AGENTS.md', 'agents.md', 'CLAUDE.md']),
    agentsMdGlobalCandidates: cleanCandidates(cc.agentsMdGlobalCandidates, ['agents.md', 'AGENTS.md', 'CLAUDE.md']),
    // Unrecognized/absent → 'turbollm' (the built-in chat UI), never a silently-broken terminal launch.
    defaultAgent: ALLOWED_AGENTS.has(cc.defaultAgent as string) ? (cc.defaultAgent as CodeConfig['defaultAgent']) : 'turbollm',
    defaultShell: storedShellOrAuto(cc.defaultShell),
  }
  // Cloud Launch deploy-link settings (ADR-153): absent in pre-ADR-153 configs → ''.
  const cd = (c.cloudDeploy ?? {}) as Partial<CloudDeployConfig>
  c.cloudDeploy = { runpodTemplateId: typeof cd.runpodTemplateId === 'string' ? cd.runpodTemplateId.trim() : '' }
  // Remote access (ADR-422): absent in pre-ADR-422 configs → the full default block, so no
  // migration step is needed (same posture as cloudDeploy above).
  const ra = (c.remoteAccess ?? {}) as Partial<RemoteAccessConfig>
  const rcf = (ra.cloudflare ?? {}) as Partial<RemoteAccessConfig['cloudflare']>
  const rng = (ra.ngrok ?? {}) as Partial<RemoteAccessConfig['ngrok']>
  const rts = (ra.tailscale ?? {}) as Partial<RemoteAccessConfig['tailscale']>
  const rcu = (ra.custom ?? {}) as Partial<RemoteAccessConfig['custom']>
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
  c.remoteAccess = {
    enabled: ra.enabled === true,
    provider: normalizeProvider(ra.provider),
    ingressPort: resolveIngressPort(typeof ra.ingressPort === 'number' ? ra.ingressPort : 6997, c.daemon.port),
    cloudflare: {
      tunnelToken: str(rcf.tunnelToken),
      hostname: str(rcf.hostname),
      accessTeamDomain: str(rcf.accessTeamDomain),
      accessAud: str(rcf.accessAud),
      requireAccess: rcf.requireAccess === true,
    },
    ngrok: { authtoken: str(rng.authtoken), domain: str(rng.domain) },
    tailscale: { port: rts.port === 8443 || rts.port === 10000 ? rts.port : 443 },
    custom: { publicUrl: str(rcu.publicUrl) },
    // Only the SHAPE is guaranteed here. Phase 5 filters these against LINK_CAPABILITIES,
    // where importing link/types is legal — a hand-edited config must not be able to invent
    // a capability, but config.ts is the wrong layer to know what the real ones are.
    tokenGrant: {
      capabilities: Array.isArray(ra.tokenGrant?.capabilities)
        ? ra.tokenGrant.capabilities.filter((x): x is string => typeof x === 'string')
        : ['models:use'],
      models: Array.isArray(ra.tokenGrant?.models)
        ? ra.tokenGrant.models.filter((x): x is string => typeof x === 'string')
        : undefined,
    },
    lastUrl: str(ra.lastUrl),
    lastUrlProvider: (REMOTE_PROVIDERS as readonly string[]).includes(ra.lastUrlProvider as string) ? ra.lastUrlProvider : undefined,
  }
  // App auto-update settings (spec 29 B.4): absent in pre-this-feature configs → the
  // 'notify' default. The policy string is NOT validated here — `normalizeUpdatePolicy`
  // (engines/update.ts) already maps anything unrecognized to 'notify' at every read
  // site, which is the same one-source-of-truth arrangement the per-engine policy uses.
  const au = (c.appUpdate ?? {}) as Partial<AppUpdateConfig>
  c.appUpdate = {
    policy: typeof au.policy === 'string' ? au.policy : 'notify',
    dismissedVersion: typeof au.dismissedVersion === 'string' ? au.dismissedVersion : '',
  }
  // Experimental feature flags (2026-07-14): absent in pre-this-decision configs → default
  // false for cloudDeploy, same conservative posture as lanBind. `memory` is the one
  // exception: a config that ALREADY had autoMemoryEnabled=true (the user had genuinely opted
  // in before this gate existed) migrates to memory=true too, so the section they were already
  // using doesn't silently vanish from Settings → General the moment they upgrade — a config
  // that never turned it on gets memory=false, the same conservative default as everything else.
  // `code` was removed from this shape entirely (ADR-280) when Code graduated out of
  // experimental status — an old config's stale `experimental.code` value (if any survives in
  // an on-disk config.json from before this change) is simply dropped here, not migrated,
  // since there's no longer a field for it to migrate into.
  // `routines` (2026-08-04): unlike `memory`, Routines never shipped to any install outside this
  // gate, so there is no pre-existing "already opted in" signal to migrate forward — every config,
  // new or upgraded, defaults to false until a human flips it on in Settings → Experimental.
  const ex = (c.daemon.experimental ?? {}) as Partial<ExperimentalFeatures>
  c.daemon.experimental = {
    memory: ex.memory === true || c.daemon.autoMemoryEnabled === true,
    cloudDeploy: ex.cloudDeploy === true,
    routines: ex.routines === true,
    // `turboLink` (2026-08-21, ADR-376): same story as `routines` — Turbo Link never shipped
    // outside this gate, so there is no "already opted in" signal to migrate forward and every
    // config, new or upgraded, reads false until a human flips it in Settings → Experimental.
    // Note what is NOT migrated here: a config that already carries `links` and granted
    // `apiKeys` still gets `turboLink: false`. That is deliberate. The links stay in the file,
    // untouched, and come back the moment the flag goes on; inferring consent from their
    // presence would silently enable an unverified cross-machine feature on upgrade.
    turboLink: ex.turboLink === true,
    remoteAccess: ex.remoteAccess === true,
    // `sandbox` (2026-11-10, GitHub #52): new, so there is no earlier opt-in to carry forward.
    sandbox: ex.sandbox === true,
  }
  // Telemetry level (spec 09 §3): the UI exposes 'off' | 'anon' | 'full'. Migrate
  // legacy/unknown values safely → 'off' (the conservative, opt-in default).
  c.telemetry.level = normalizeTelemetryLevel(c.telemetry.level)
  for (const e of c.engines) {
    e.capabilities ??= { kvTypes: [], flags: [] }
    e.capabilities.kvTypes ??= []
    e.capabilities.flags ??= []
    // Per-engine auto-update policy (ADR-085): absent/garbage in pre-Phase-6 configs
    // → 'notify' (the safe default — surface updates, never silently auto-apply).
    e.updatePolicy = e.updatePolicy === 'off' || e.updatePolicy === 'auto' ? e.updatePolicy : 'notify'
    if ('sdkEngine' in e && !isSdkEngineDescriptor(e.sdkEngine)) delete e.sdkEngine
  }
  if (c.androidRetiredEngines !== undefined) c.androidRetiredEngines = wellFormedRetiredEngines(c.androidRetiredEngines)
  if ('androidSdkFallback' in c && !isAndroidSdkFallback(c.androidSdkFallback)) delete c.androidSdkFallback
  // A selected engine that is gone leaves none selected, as Registry.remove does, and an empty selection stays empty:
  // filling it with the first engine on every load selected one the user never picked. Only a file with no selection
  // on record at all (hand-written, or from before the key) starts on the first engine that can be active. A first run
  // starts with '' and selects the first engine it installs (Registry.add fills an empty selection).
  if (c.activeEngineId && !c.engines.some((e) => e.id === c.activeEngineId)) c.activeEngineId = ''
  if (typeof c.activeEngineId !== 'string') c.activeEngineId = firstActivatableEngine(c.engines)?.id ?? ''
  // A primary that no longer exists in modelDirs (folder removed/renamed) falls
  // back to the effective default (first dir) — reset rather than throw.
  if (c.primaryModelDir && !c.modelDirs.includes(c.primaryModelDir)) c.primaryModelDir = ''
  // Pluggable chat storage (spec 27 §4.5): absent/malformed in pre-this-feature configs
  // → { kind: 'sqlite' }, so an old config file keeps behaving exactly as before.
  if (!c.chatStore || typeof c.chatStore !== 'object') c.chatStore = { kind: 'sqlite' }
  // External chat API (spec 27 §4/§10): absent in pre-this-feature configs → disabled. Never
  // flips an existing config's `enabled` — only seeds the block when it's missing entirely, so
  // a version bump alone can never turn this surface on for someone who never opted in.
  if (!c.api) c.api = {}
  if (!c.api.ext) c.api.ext = { enabled: false }
  c.version = SCHEMA_VERSION
}

/** Telemetry consent levels exposed in the UI (spec 09 §3). */
export type TelemetryLevel = 'off' | 'anon' | 'full'

/** Coerce a stored telemetry level to a known value. Migrates the legacy 'benchmarks'
 *  label → 'anon'. Missing/absent (`undefined`) and the retired first-run sentinel 'unset'
 *  (no longer written anywhere since the consent card was removed — ADR-299 Decision 4
 *  superseded 2026-08-01) are KNOWN "no real choice was ever made" states → 'full', the new
 *  default posture. Anything else unrecognized (corrupted JSON, an unexpected type, a value
 *  from a future/foreign schema) fails CLOSED to 'off' instead — this field controls how much
 *  leaves the machine, so garbage input must never silently escalate to maximum sharing
 *  (found in the release-2 review: the original one-line catch-all `return 'full'` did exactly
 *  that). Never throws either way (fail-safe on old/garbage config). */
/** Media generation's settings; absent before it → ComfyUI selected, the shares-GPU default rule, no link. */
function normalizeMediaGeneration(raw: unknown): MediaGenerationConfig {
  const mg = (raw ?? {}) as Partial<MediaGenerationConfig>
  return {
    backend: typeof mg.backend === 'string' && mg.backend !== '' ? mg.backend : 'comfyui',
    sharesGpu: typeof mg.sharesGpu === 'boolean' ? mg.sharesGpu : null,
    linkId: typeof mg.linkId === 'string' && mg.linkId !== '' ? mg.linkId : null,
    grantsMigrated: mg.grantsMigrated === true,
    activeWorkflows: normalizeActiveWorkflows(mg.activeWorkflows),
    blurNsfw: mg.blurNsfw === true,
  }
}

function normalizeActiveWorkflows(raw: unknown): Record<string, string> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== ''))
}

function normalizeTelemetryLevel(level: unknown): string {
  if (level === 'off' || level === 'anon' || level === 'full') return level
  if (level === 'benchmarks' || level === 'anonymous') return 'anon' // legacy spec label
  if (level === undefined || level === null || level === 'unset') return 'full'
  return 'off'
}

/** A stored code.defaultShell that is not a shell name (hand-edited, or from a future schema) loads as 'auto', never as
 *  a broken launch. Only the name is checked here: whether that shell still exists is decided at each session start. */
function storedShellOrAuto(stored: unknown): string {
  const parsed = parseShellRef(stored)
  return parsed.ok ? formatShellRef(parsed.ref) : 'auto'
}

function validate(c: Config): void {
  if (c.daemon.port < 1024 || c.daemon.port > 65535) {
    throw new ValueError('daemon.port', 'port must be 1024–65535')
  }
  for (const dir of c.modelDirs) {
    if (!isAbsolutePath(dir)) throw new ValueError('modelDirs', 'model directories must be absolute paths')
  }
  if (c.activeEngineId && !c.engines.some((e) => e.id === c.activeEngineId)) {
    throw new ValueError('activeEngineId', 'unknown engine id')
  }
  if (c.vramHeadroomMb !== VRAM_HEADROOM_SPILL_MB && (c.vramHeadroomMb < VRAM_HEADROOM_MIN_MB || c.vramHeadroomMb > VRAM_HEADROOM_MAX_MB)) {
    throw new ValueError('vramHeadroomMb', `must be ${VRAM_HEADROOM_SPILL_MB} (allow VRAM spill) or between ${VRAM_HEADROOM_MIN_MB} and ${VRAM_HEADROOM_MAX_MB} MB`)
  }
  // ComfyUI reverse-gate origin (F-011): empty is allowed (reverse gate just stays off);
  // if set, it must be an http(s):// origin so the `POST {url}/free` call is well-formed.
  if (c.comfyui.url && !/^https?:\/\//i.test(c.comfyui.url)) {
    throw new ValueError('comfyui.url', 'must be an http(s):// origin (e.g. http://127.0.0.1:8188)')
  }
  // Build toolchain dirs (ADR-089/100): must be absolute so they resolve the same no
  // matter the daemon's cwd when it spawns git/cmake.
  for (const dir of c.build.toolchainDirs) {
    if (!isAbsolutePath(dir)) throw new ValueError('build.toolchainDirs', 'toolchain directories must be absolute paths')
  }
  // AGENTS.md candidates: the OPPOSITE constraint from toolchainDirs — must be RELATIVE (resolved
  // against a repo root / the global data dir, never an absolute host path), and capped short so a
  // pathological config can't turn every turn into dozens of stat() calls. This is a clean-400
  // convenience, not the real security boundary — persona.ts containment-checks each entry again
  // at read time regardless, since this config is hand-editable and bypasses this route entirely.
  const MAX_AGENTS_MD_CANDIDATES = 8
  for (const [field, list] of [['code.agentsMdProjectCandidates', c.code.agentsMdProjectCandidates], ['code.agentsMdGlobalCandidates', c.code.agentsMdGlobalCandidates]] as const) {
    if (list.length > MAX_AGENTS_MD_CANDIDATES) throw new ValueError(field, `at most ${MAX_AGENTS_MD_CANDIDATES} candidates`)
    for (const entry of list) {
      if (isAbsolutePath(entry)) throw new ValueError(field, 'candidates must be relative filenames/paths, not absolute')
    }
  }
  // Agents (spec 13 §2.1): enforce the schema invariants so a bad config can't widen
  // an agent's filesystem scope or break the run manager's lookups.
  validateAgents(c)
  validateCustomAgents(c)
  validateModelPresets(c)
}

/** Preset cap is PER MODEL — at most this many in any one modelKey's array. (customAgents is a
 *  flat list so its cap is global; modelPresets is a Record<string, ModelPreset[]>.) */
export const MODEL_PRESET_CAP = 50

/** At most this many default skill ids (Config.defaultSkillIds): the skill library's own size limit, so nothing the
 *  library can hold is turned away and a hand-edited list cannot grow past it. */
export const DEFAULT_SKILLS_CAP = 200

/** At most this many hidden model keys (Config.hiddenModels); past it the oldest is dropped, and that model shows again.
 *  Far above any library, so only a list no library could fill reaches it. */
export const HIDDEN_MODELS_CAP = 2000

/** Hide `modelKey` by hand, or unhide it (Config.hiddenModels). Hiding a hidden model, or unhiding a shown one, changes
 *  nothing; a newly hidden key goes last, so the cap drops the oldest. */
export function setModelHidden(cfg: Config, modelKey: string, hidden: boolean): void {
  const keys = cfg.hiddenModels ?? []
  if (hidden === keys.includes(modelKey)) return
  cfg.hiddenModels = hidden ? [...keys, modelKey].slice(-HIDDEN_MODELS_CAP) : keys.filter((k) => k !== modelKey)
}

/** Whether the user hid `modelKey` by hand (Config.hiddenModels). */
export function isModelHidden(cfg: DeepReadonly<Pick<Config, 'hiddenModels'>>, modelKey: string): boolean {
  return (cfg.hiddenModels ?? []).includes(modelKey)
}

function validateModelPresets(c: Config): void {
  for (const [modelKey, presets] of Object.entries(c.modelPresets)) {
    if (presets.length > MODEL_PRESET_CAP) {
      throw new ValueError('modelPresets', `preset limit reached (${MODEL_PRESET_CAP})`)
    }
    const ids = new Set<string>()
    for (const p of presets) {
      if (!p.id.trim()) throw new ValueError('modelPresets', `preset for model "${modelKey}" needs a non-empty id`)
      if (ids.has(p.id)) throw new ValueError('modelPresets', `duplicate preset id "${p.id}" for model "${modelKey}"`)
      ids.add(p.id)
      if (!p.name.trim()) throw new ValueError('modelPresets', `preset "${p.id}" for model "${modelKey}" needs a non-empty name`)
    }
  }
}

/** Retention for auto-tune-minted presets (ADR-353). Called by bench.ts right after pushing a
 *  freshly minted preset. Rules, in order:
 *    1. Keep the newest AUTOTUNE_PRESET_RETENTION unpinned `autotune` presets; prune older.
 *    2. Never prune `manual` presets — those are the user's own saves.
 *    3. Never prune the pinned preset.
 *    4. Cap fallback: if 1–3 still leave the array over the per-model cap, prune the OLDEST
 *       NON-PINNED preset of ANY origin, repeatedly. Rule 2 yields to the cap, because
 *       validate() throws on an over-cap config and would break every unrelated settings write.
 *  If the cap cannot be met without removing the pinned preset, it UNDOES the mint instead
 *  (drops the just-pushed last element and its pin), warns, and returns. Never throws. */
export const AUTOTUNE_PRESET_RETENTION = 10
export function prunePresets(cfg: Config, modelKey: string): void {
  const arr = cfg.modelPresets[modelKey]
  if (!Array.isArray(arr) || arr.length === 0) return
  const pinnedId = (cfg.lastPresetId ?? {})[modelKey]

  const byOldest = (a: ModelPreset, b: ModelPreset) =>
    a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0

  // Rules 1–3.
  const ranked = arr.filter((p) => p.origin === 'autotune' && p.id !== pinnedId).sort(byOldest)
  const excess = new Set(
    ranked.slice(0, Math.max(0, ranked.length - AUTOTUNE_PRESET_RETENTION)).map((p) => p.id),
  )
  let cur = excess.size === 0 ? arr : arr.filter((p) => !excess.has(p.id))

  // Rule 4. Note this can remove a MANUAL preset — a save the user made by hand — because an
  // over-cap array makes validate() throw and would then break every unrelated config write.
  // That trade is deliberate, but it must never be silent: losing your own saved config with no
  // feedback is worse than the log line being noisy.
  while (cur.length > MODEL_PRESET_CAP) {
    const candidates = cur.filter((p) => p.id !== pinnedId).sort(byOldest)
    if (candidates.length === 0) break
    const victim = candidates[0]
    if (victim.origin === 'manual') {
      console.warn(
        `[presets] model "${modelKey}" is at the ${MODEL_PRESET_CAP}-preset cap — deleting your oldest saved preset "${victim.name}" (${victim.updatedAt}) to make room. Delete some presets to stop this.`,
      )
    }
    cur = cur.filter((p) => p.id !== victim.id)
  }

  if (cur.length > MODEL_PRESET_CAP) {
    // Nothing removable — undo the mint rather than break the pin.
    if (arr[arr.length - 1].id === pinnedId) delete cfg.lastPresetId[modelKey]
    cfg.modelPresets[modelKey] = arr.slice(0, -1)
    console.warn(
      `[presets] model "${modelKey}" is at the ${MODEL_PRESET_CAP}-preset cap with nothing prunable — the auto-tune mint was skipped; the tuned profile was still saved`,
    )
    return
  }
  if (cur.length === arr.length) return
  cfg.modelPresets[modelKey] = cur
}

/** Custom chat agents (Customize → Agents): unique non-empty ids/names, capped list. */
const CUSTOM_AGENT_CAP = 50
function validateCustomAgents(c: Config): void {
  const ids = new Set<string>()
  for (const a of c.customAgents) {
    if (!a.id.trim()) throw new ValueError('customAgents', 'every agent needs a non-empty id')
    if (ids.has(a.id)) throw new ValueError('customAgents', `duplicate agent id "${a.id}"`)
    ids.add(a.id)
    if (!a.name.trim()) throw new ValueError('customAgents', `agent "${a.id}" needs a non-empty name`)
  }
  if (c.customAgents.length > CUSTOM_AGENT_CAP) {
    throw new ValueError('customAgents', `agent limit reached (${CUSTOM_AGENT_CAP})`)
  }
  if (Object.keys(c.builtinAgentOverrides).length > CUSTOM_AGENT_CAP) {
    throw new ValueError('builtinAgentOverrides', `override limit reached (${CUSTOM_AGENT_CAP})`)
  }
}

/** Validate the agents config block (spec 13 §2.1). Keeps the FS-scope invariant
 *  (write confined to ~/.turbollm in v1) and the structural guarantees the run
 *  manager + routes rely on (unique ids, exactly one builtin). */
function validateAgents(c: Config): void {
  const dataDir = join(homedir(), '.turbollm')
  const agents = c.agents?.agents ?? []
  const ids = new Set<string>()
  let builtins = 0
  for (const a of agents) {
    if (!a.id || typeof a.id !== 'string') throw new ValueError('agents', 'every agent needs a non-empty id')
    if (ids.has(a.id)) throw new ValueError('agents', `duplicate agent id "${a.id}"`)
    ids.add(a.id)
    if (!a.name || typeof a.name !== 'string' || !a.name.trim()) throw new ValueError('agents', `agent "${a.id}" needs a non-empty name`)
    if (a.builtin) builtins++
    if (!Array.isArray(a.skills)) throw new ValueError('agents', `agent "${a.id}" skills must be an array`)
    if (!Array.isArray(a.callableAgents)) throw new ValueError('agents', `agent "${a.id}" callableAgents must be an array`)
    for (const r of a.readRoots ?? []) {
      if (typeof r !== 'string' || (r !== '<dataDir>' && !isAbsolutePath(r))) {
        throw new ValueError('agents', `agent "${a.id}" readRoots must be absolute paths`)
      }
    }
    // Write scope is the security-sensitive one (v1 invariant: write only ~/.turbollm).
    // Reject any writeRoot that isn't absolute OR escapes the data dir.
    for (const r of a.writeRoots ?? []) {
      if (typeof r !== 'string' || (r !== '<dataDir>' && !isAbsolutePath(r))) {
        throw new ValueError('agents', `agent "${a.id}" writeRoots must be absolute paths`)
      }
      if (r !== '<dataDir>' && !isWithinDir(r, dataDir)) {
        throw new ValueError('agents', `agent "${a.id}" writeRoots must be within ${dataDir} (v1 invariant)`)
      }
    }
    if (a.maxIterations !== undefined) {
      if (!Number.isInteger(a.maxIterations) || a.maxIterations < 1 || a.maxIterations > 200) {
        throw new ValueError('agents', `agent "${a.id}" maxIterations must be an integer 1–200`)
      }
    }
  }
  if (agents.length > 0 && builtins !== 1) {
    throw new ValueError('agents', `exactly one builtin agent is required (found ${builtins})`)
  }
}

/** Path-containment check used by config validation (separate from the runtime
 *  fs-guard, which canonicalizes symlinks). Normalizes separators for comparison. */
function isWithinDir(p: string, dir: string): boolean {
  const norm = (s: string) => s.replace(/[\\/]+/g, '/').replace(/\/+$/, '')
  const np = norm(p)
  const nd = norm(dir)
  return np === nd || np.startsWith(nd + '/')
}

function isAbsolutePath(p: string): boolean {
  return /^([a-zA-Z]:[\\/]|[\\/])/.test(p)
}

/** The first engine that can be the active one: every kind but the Laya engine, which serves only Laya models and
 *  loads them whatever engine is active (ADR-443) — so picking "the first engine" when none is active must skip it. */
export function firstActivatableEngine(engines: Engine[]): Engine | undefined {
  return engines.find((e) => e.kind !== 'laya')
}

export function findEngine(engines: Engine[], id: string): Engine | undefined {
  return engines.find((e) => e.id === id)
}

/** Reserved engineId the v2→v3 migration parks every pre-existing flat profile under
 *  (issue #35). Not otherwise special — it's just one more entry in the per-model map,
 *  and only wins in {@link getModelProfile} when it happens to be the most recent (or
 *  only) one; a fresher per-engine save on any real engine outranks it. */
export const ANY_ENGINE = '*'

/** Resolve a model's saved profile for a specific installed engine (issue #35). Returns
 *  that engine's own profile if one exists; otherwise falls back to whichever engine's
 *  profile for this model was saved most recently (there's no fixed "default engine" to
 *  fall back to — mainline llama.cpp and forks like ik_llama.cpp/TurboQuant are
 *  indistinguishable in this codebase, both `kind: 'llama-server'` — so "last used" is
 *  the simplest fallback that doesn't require identifying any engine specially). Returns
 *  undefined if the model has no saved profile on any engine. The single read seam every
 *  caller routes through instead of indexing `cfg.modelProfiles[key]` directly. */
/** `map[key]` for an OWN entry only. The per-model config maps (`modelProfiles`, `modelPresets`,
 *  `lastPresetId`, a model's per-engine slots) are plain objects indexed by request input — a
 *  path's model key, `?engine=` — and a key like `constructor` or `__proto__` would otherwise
 *  resolve to the Object constructor or Object.prototype, so a later write or `delete` through it
 *  changes those for the whole process (one request could delete `Object.entries`). */
export function ownEntry<T>(map: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return map !== undefined && Object.hasOwn(map, key) ? map[key] : undefined
}

/** Keys no per-model config map may be written under: assigning `__proto__` swaps the map's
 *  prototype instead of adding an entry, and the other two only ever name built-ins. */
export function isUnsafeMapKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype'
}

function isSdkEngineDescriptor(value: unknown): value is SdkEngineDescriptor {
  if (typeof value !== 'object' || value === null) return false
  const { id, formats } = value as Partial<SdkEngineDescriptor>
  return typeof id === 'string' && Array.isArray(formats) && formats.every((f) => typeof f === 'string')
}

/** The remembered retired rows a hand-edited or damaged file can hold safely: a safe key, and a value that is at least
 *  an engine (a string id, name and kind). A `copiedTo` that is not a string is dropped, the entry kept. */
function wellFormedRetiredEngines(value: unknown): Record<string, RetiredEngine> {
  const kept: Record<string, RetiredEngine> = {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return kept
  for (const [key, entry] of Object.entries(value)) {
    if (isUnsafeMapKey(key) || !isRetiredEngine(entry)) continue
    if ('copiedTo' in entry && typeof entry.copiedTo !== 'string') delete entry.copiedTo
    kept[key] = entry
  }
  return kept
}

function isAndroidSdkFallback(value: unknown): value is AndroidSdkFallback {
  if (typeof value !== 'object' || value === null) return false
  const { from, to } = value as Partial<AndroidSdkFallback>
  return typeof from === 'string' && typeof to === 'string' && !isUnsafeMapKey(from) && !isUnsafeMapKey(to)
}

function isRetiredEngine(value: unknown): value is RetiredEngine {
  if (typeof value !== 'object' || value === null) return false
  const { id, name, kind } = value as Partial<Engine>
  return typeof id === 'string' && typeof name === 'string' && typeof kind === 'string'
}

export function getModelProfile(cfg: DeepReadonly<Config>, modelKey: string, engineId: string): unknown {
  // Pinned preset (ADR-353 D4) outranks the saved per-engine profiles — but ONLY when its
  // engine matches. The engine check is load-bearing: engines keep independent tunes per model
  // (issue #35), so a preset tuned on ONE engine must not shadow another engine's profile —
  // auto-tune seeds its search from this function and needs "this engine's own" profile.
  // A pin pointing at a deleted preset, or at a preset for another engine, falls straight
  // through to the logic below. `ownEntry` also guards hand-built Configs that skip normalize().
  const pinnedId = ownEntry(cfg.lastPresetId, modelKey)
  if (pinnedId) {
    const pinned = ownEntry(cfg.modelPresets, modelKey)?.find((p) => p.id === pinnedId)
    if (pinned && (pinned.engineId === '' || pinned.engineId === engineId)) return pinned.profile
  }
  const byEngine = ownEntry(cfg.modelProfiles, modelKey)
  if (!byEngine) return undefined
  const exact = ownEntry(byEngine, engineId)
  if (exact) return exact.profile
  // `>=` (not `>`): object key insertion order matches save order, so on an exact
  // millisecond tie (two rapid-fire saves) the later-inserted entry — the truly more
  // recent one — wins instead of whichever key happened to iterate first.
  let mostRecent: ProfileEntry | undefined
  for (const entry of Object.values(byEngine)) {
    if (!mostRecent || entry.updatedAt >= mostRecent.updatedAt) mostRecent = entry
  }
  return mostRecent?.profile
}

/** Write a model's saved profile into one engine's slot only (issue #35), stamped with
 *  the current time so {@link getModelProfile}'s "last used" fallback can compare across
 *  engines. Creates the per-model map if absent; never touches other engines' profiles
 *  for the same model. */
export function setModelProfile(cfg: Config, modelKey: string, engineId: string, profile: unknown): void {
  if (isUnsafeMapKey(modelKey) || isUnsafeMapKey(engineId)) throw new ValueError('modelProfiles', 'invalid model key or engine id.')
  ;(ownEntry(cfg.modelProfiles, modelKey) ?? (cfg.modelProfiles[modelKey] = {}))[engineId] = { profile, updatedAt: new Date().toISOString() }
}

/** Move every piece of state keyed on `oldKey` to `newKey` — profiles, presets, the preset pin,
 *  the bench result, the hand-hidden flag, and `lastLoaded` — and returns whether anything actually moved.
 *
 *  Exists for one reason: `modelKey` embeds the scanner's derived quant label
 *  (`name|quant|sizeBytes`), so fixing how that label is derived changes the key for any model
 *  the fix affects — silently orphaning every tuned profile, named preset, and measured bench
 *  result a user already saved under the old, mislabeled key (2026-08-16: `general.file_type`
 *  reporting Q4_K_S/Q4_K_M for GGUFs that were actually 2-bit — see `quantFromName` callers).
 *  A user who already ran auto-tune and saved a preset should not lose it just because the label
 *  it was keyed on got more accurate.
 *
 *  `newKey` is left untouched wherever it already has data — this only ever runs against a key
 *  that was, by construction, unreachable before the fix that computes it landed, so a real
 *  collision would mean something else migrated first; never clobber that. */
export function migrateModelKey(cfg: Config, oldKey: string, newKey: string): boolean {
  if (oldKey === newKey) return false
  let moved = false
  if (cfg.modelProfiles[oldKey] && !cfg.modelProfiles[newKey]) {
    cfg.modelProfiles[newKey] = cfg.modelProfiles[oldKey]
    delete cfg.modelProfiles[oldKey]
    moved = true
  }
  if (cfg.modelPresets[oldKey] && !cfg.modelPresets[newKey]) {
    cfg.modelPresets[newKey] = cfg.modelPresets[oldKey]
    delete cfg.modelPresets[oldKey]
    moved = true
  }
  if (cfg.lastPresetId[oldKey] && !cfg.lastPresetId[newKey]) {
    cfg.lastPresetId[newKey] = cfg.lastPresetId[oldKey]
    delete cfg.lastPresetId[oldKey]
    moved = true
  }
  if (cfg.benchResults[oldKey] && !cfg.benchResults[newKey]) {
    cfg.benchResults[newKey] = { ...cfg.benchResults[oldKey], modelKey: newKey }
    delete cfg.benchResults[oldKey]
    moved = true
  }
  // A model hidden by hand stays hidden under its corrected key.
  if (isModelHidden(cfg, oldKey)) {
    cfg.hiddenModels = isModelHidden(cfg, newKey)
      ? cfg.hiddenModels.filter((k) => k !== oldKey)
      : cfg.hiddenModels.map((k) => (k === oldKey ? newKey : k))
    moved = true
  }
  if (cfg.lastLoaded.modelKey === oldKey) {
    cfg.lastLoaded = { ...cfg.lastLoaded, modelKey: newKey }
    moved = true
  }
  return moved
}

/** Move what is saved under engine `oldId` to `newId`: each model's profile there, the presets tuned on it, and the
 *  last-loaded record. For an engine whose update registers the new build under a new id (an official llama.cpp
 *  backend's, in its own tag-keyed folder) and unregisters the old one: those stayed under the old id, so the next load
 *  on the updated backend ran untuned defaults (auto-tune's result included), a preset pinned for it stopped applying,
 *  and the startup resume named an engine that no longer exists. As in migrateModelKey, a model `newId` already has a
 *  profile for keeps it.
 *
 *  `onlyModel` limits it to the models it accepts. `copy` leaves everything under `oldId` in place and adds a clone
 *  under `newId` instead, never over an entry `newId` already has, and leaves lastLoaded alone; a preset pin follows its
 *  preset to `newId`'s copy. The Android reconciler copies one row's `.litertlm` settings onto the SDK's LiteRT-LM row
 *  this way (ADR-462). */
export function migrateEngineId(cfg: Config, oldId: string, newId: string, opts: EngineMigrationOptions = {}): void {
  if (oldId === newId || isUnsafeMapKey(newId)) return
  const isSelected = opts.onlyModel ?? (() => true)
  if (opts.copy) copyEngineSettings(cfg, { oldId, newId, isSelected })
  else moveEngineSettings(cfg, { oldId, newId, isSelected })
}

export interface EngineMigrationOptions {
  onlyModel?: (modelKey: string) => boolean
  copy?: boolean
}

interface EngineMigration {
  oldId: string
  newId: string
  isSelected: (modelKey: string) => boolean
}

function moveEngineSettings(cfg: Config, { oldId, newId, isSelected }: EngineMigration): void {
  for (const [modelKey, byEngine] of Object.entries(cfg.modelProfiles)) {
    const entry = ownEntry(byEngine, oldId)
    if (!entry || !isSelected(modelKey)) continue
    if (!ownEntry(byEngine, newId)) byEngine[newId] = entry
    delete byEngine[oldId]
  }
  for (const [modelKey, presets] of Object.entries(cfg.modelPresets)) {
    if (!isSelected(modelKey)) continue
    for (const p of presets) if (p.engineId === oldId) p.engineId = newId
  }
  if (cfg.lastLoaded.engineId === oldId && isSelected(cfg.lastLoaded.modelKey)) {
    cfg.lastLoaded = { ...cfg.lastLoaded, engineId: newId }
  }
}

function copyEngineSettings(cfg: Config, { oldId, newId, isSelected }: EngineMigration): void {
  for (const [modelKey, byEngine] of Object.entries(cfg.modelProfiles)) {
    const entry = ownEntry(byEngine, oldId)
    if (!entry || !isSelected(modelKey) || ownEntry(byEngine, newId)) continue
    byEngine[newId] = structuredClone(entry)
  }
  for (const [modelKey, presets] of Object.entries(cfg.modelPresets)) {
    if (!isSelected(modelKey)) continue
    movePinToCopy(cfg, modelKey, copyPresets(presets, oldId, newId))
  }
}

/** Each preset tuned on `oldId` gets its copy on `newId`, by source preset id: a clone under a new id, or a preset
 *  `newId` already has with the same name and the same settings (an earlier copy, or the same tune), which is not
 *  cloned again. A same-name preset with other settings is never a copy: presets may share a name (FD-3). */
function copyPresets(presets: ModelPreset[], oldId: string, newId: string): ReadonlyMap<string, string> {
  const copies = new Map<string, string>()
  for (const p of presets.filter((q) => q.engineId === oldId)) {
    const same = presets.find((q) => q.engineId === newId && q.name === p.name && isDeepStrictEqual(q.profile, p.profile))
    const copy = same ?? { ...structuredClone(p), id: randomUUID(), engineId: newId }
    if (!same) presets.push(copy)
    copies.set(p.id, copy.id)
  }
  return copies
}

/** A pin naming a preset tuned on `oldId` moves to that preset's own copy on `newId`. There is one pin per model and
 *  getModelProfile applies it only on its preset's engine, so a pin left on the source stopped applying on the row the
 *  user now runs (m-2). */
function movePinToCopy(cfg: Config, modelKey: string, copies: ReadonlyMap<string, string>): void {
  const pinnedId = ownEntry(cfg.lastPresetId, modelKey)
  const copyId = pinnedId === undefined ? undefined : copies.get(pinnedId)
  if (copyId) cfg.lastPresetId[modelKey] = copyId
}

/** Delete a model's saved profile for one engine only (issue #35). Prunes the per-model
 *  map when its last slot is removed so `hasProfile`-style emptiness checks stay accurate. */
export function deleteModelProfile(cfg: Config, modelKey: string, engineId: string): void {
  const byEngine = ownEntry(cfg.modelProfiles, modelKey)
  if (!byEngine) return
  delete byEngine[engineId]
  if (Object.keys(byEngine).length === 0) delete cfg.modelProfiles[modelKey]
}

/** Apply the global "max response tokens" cap. `limit <= 0` means unlimited (return
 *  the request's own value untouched). Otherwise return the smaller of the requested
 *  value and the limit; when the request set no value, fall back to the limit. */
export function clampMaxTokens(requested: number | null | undefined, limit: number): number | undefined {
  if (!Number.isFinite(limit) || limit <= 0) return requested ?? undefined
  if (requested == null || !Number.isFinite(requested) || requested <= 0) return limit
  return Math.min(requested, limit)
}
