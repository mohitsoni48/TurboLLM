# Seam plan · media-generation (parent) · web-typescript

Bound to approved shared contract revision 38 (`specs/media-generation/common.md`, `web.md`, `validation/`), target revision 3, phase implementation. 178 criteria: every `MGEN-C-*` sub-criterion plus `MGEN-W-001.1` to `MGEN-W-004.2`. Scope is the parent only. The sub-features (chat, gallery, api, workflows, nsfw-blur) are later targets; section 9 names the seams they plug into.

The target covers the TypeScript daemon (`turbollm/src`) and the React web UI (`turbollm/web/src`). The link-pair flows run the forwarding device F as "the same daemon build run on the test host with its Android configuration" (checks.md, Harness). So the forwarding backend, the forwarded-job mirror and the forwarded-media references are TypeScript daemon code in this target. Only the Android app shell (notification line, Doze, `MGEN-A-*`) is outside it.

This is a plan only. No production code or tests were written. Nothing was run apart from reading the code and the specs, and the Dexter state command (`run_dexter.py media-generation --target web-typescript --full`).

## 1. Assessment of the area

The area is **weak**, so all new code goes into a new module behind seams.

- `turbollm/src/engines/comfy-guard.ts` has a single holder: one `held` boolean plus `suspended` (lines 80-83, 163-171). It is wired by five setter injections (lines 137-159, which create temporal coupling) and reads its lease from `process.env` at module load (lines 57-60). There is no way to express "the queue holds" next to "the gate node holds", and acquire is a no-op while the Settings > ComfyUI gate toggle is off (line 177).
- The gate-busy decision is spread over at least nine call sites, each with its own refusal text:
  - `gateway/model-router.ts:667`, `:832`, `:849`, `:859`
  - `services/engine-lifecycle.ts:73`
  - `api/diagnostics-routes.ts:239`, `:247`
  - `boot.ts:890`
  - `engines/auto-load.ts:50` (`comfyBlocked`)
  - `routines/execute.ts:98`
  - `link/link-client.ts:294` (reads the 409)

  MGEN-C-031/104 replaces the refusal with a hold, so these must collapse onto one predicate.
- `events/bus.ts` is a payload-free broadcast bus with a process-wide singleton (`bus.ts:63`). It coalesces keys over 150 ms and drops ordering. Job events need ordered, per-subscriber, visibility-filtered payloads with a snapshot on subscribe (MGEN-C-105, MGEN-C-108).
- `web/src/screens/SettingsScreen.tsx` is a 1913-line component that holds every draft. `web/src/lib/live-events.ts:26` keeps stream state in a module-level `let`.
- `chat/db.ts` `ConversationStore` is a 1710-line class covering chats, folders, routines, usage, memory and ext runs.

The new media code (`turbollm/src/media/`, `turbollm/web/src/media/`) is **greenfield** inside this weak host. It touches the weak code only through the small adapters listed in section 7.

## 2. Shape of the new code

### Daemon: `turbollm/src/media/` (new)

| Module | Layer | Owns | Requirements |
|---|---|---|---|
| `domain/job-state.ts` | pure | Job states and transition table. End states are absorbing. Cancel-on-ended is a no-op that answers the actual state. | C-013, C-044, C-102 (vector `mgen_job_state`) |
| `domain/submission.ts` | pure | Field-by-field validation that returns every failure. The limits come from the Values table. | C-011, C-103 (`mgen_submission`) |
| `domain/content-type.ts` | pure | Sniffs PNG/JPEG/WebP/GIF/MP4/WebM/text from leading bytes. Never trusts a name or a declared type. | C-011.2, C-051.1, C-055.2 (`mgen_content_type`) |
| `domain/media-limit.ts` | pure | One per-file cap `value:mgen.media.max_bytes`, plus the input-image limits. | C-051, C-055.3 (`mgen_media_limit`) |
| `domain/failure-reason.ts` | pure | Maps category to string key. Cuts detail to 500 characters. | C-014 (`mgen_failure_reason`) |
| `domain/percent.ts` | pure | Whole-workflow percent (executed nodes + sampling steps), clamped to never decrease. Keeps the fractional part. | C-040.2, C-105 (`mgen_percent`) |
| `domain/queue-model.ts` | pure | FIFO order, jobs-ahead, limit, request-key dedupe per credential. | C-012, C-020, C-021, C-022 (`mgen_queue`) |
| `domain/queue-phase.ts` | pure | Phase `idle`/`running`/`reloading`, including the gate-only-hold rule. | C-021.4, C-030.6-8 (`mgen_queue_phase`) |
| `domain/gpu-hold.ts` | pure | Counted-holder decisions (queue, gate node): unload on the first holder, reload on the last, a user load replaces the reload. | C-030, C-031.3, C-034, C-104 (`mgen_gpu_hold`) |
| `domain/model-wait.ts` | pure | Model wait state: `waiting_for_media` with count, `reloading` with model, or `comfyui_rendering`. | C-031.2/.4/.8 (`mgen_model_wait`) |
| `domain/availability.ts` | pure | Availability from config + health + link state. | C-002, C-004, C-006, C-110 (`mgen_availability`) |
| `domain/shares-gpu-default.ts` | pure | Default of `shares_gpu` from the ComfyUI address (loopback, IPv6 loopback, own LAN address; forwarding is never). | C-032.3 (`mgen_shares_gpu_default`) |
| `domain/access.ts` | pure | Capability and visibility decision per credential kind (owner, remote grant, link token). | C-070, C-071, C-111 (`mgen_access`) |
| `domain/grant-migration.ts` | pure | Recognises an exact previous-full-preset grant and adds `media:generate`. Idempotent. | C-070.6 (`mgen_grant_migration`) |
| `domain/restart-load.ts` | pure | The swap record against `autoLoadOnStart` produces exactly one load decision. | C-060.3/.5/.6 (`mgen_restart_load`) |
| `domain/status-view.ts` | pure | One status shape giving chip, panel and block parts. | C-080, C-112 (`mgen_status_view`) |
| `domain/storage-summary.ts` | pure | Counts each item once, excludes deleted items, filters by caller. | C-058 (`mgen_storage_summary`) |
| `domain/reference-rules.ts` | pure | Last-reference lifetime and cancellation of a running job with no reference. | C-053, C-108 (`mgen_reference_index`) |
| `domain/preview-throttle.ts` | pure | Per-subscriber latest-wins slot at `value:mgen.preview.max_per_s`. | C-042 (`mgen_preview_judge`) |
| `backend/contract.ts` | port | `MediaBackend`: `availability()`, `modes()`, `accept(job, inputs, workflow)`, ordered `events` (stage, step, total, preview, outputs, failure), `interrupt(jobId)`, `remove(jobId)`, `sharesGpu()`. | C-001, C-101 |
| `backend/comfyui/comfyui-client.ts` | adapter | ComfyUI HTTP + websocket protocol: prompt, upload, view (streamed, capped), interrupt, queue delete, history, upload delete. One client ID per instance. Follows only its own prompt IDs. Every fetch has a deadline. | C-106, C-113, C-082 |
| `backend/comfyui/comfyui-backend.ts` | adapter | Implements `MediaBackend` over the client. Reports `sharesGpu` from the setting. | C-001.2, C-003, C-014, C-043.2, C-050, C-051, C-082 |
| `backend/comfyui/comfyui-launcher.ts` | adapter | Starts a stopped local ComfyUI from its install location and waits for it with an injected clock. **Blocked**: the launch command is unspecified (SPEC-FEEDBACK SF-1). | C-003.1-.4 |
| `backend/forwarding/forwarding-backend.ts` | adapter | Implements `MediaBackend` over a Turbo Link. Checks the link API version and sends a request key. Mirrors host events into a local record and resyncs on reconnect. Queues deletes while offline. Never shares the GPU. | C-005-008, C-043.5, C-053.5/.9, C-055.4-.7, C-057.7, C-058.4, C-061, C-107 |
| `backend/forwarding/link-media-client.ts` | adapter | HTTP/SSE client for the host's `/api/link/v1/media-generation/*` and `/api/link/v1/media/*` routes (reuses `link/link-proxy.ts` transport and Turbo Link backoff). | C-107 |
| `backend/backend-selection.ts` | pure + wiring | Which backends the platform offers: desktop offers `comfyui` only (MGEN-W-001); the Android daemon offers `forward` only. Injected in boot (test-backend seam). | C-001, W-001 |
| `queue/generation-queue.ts` | service | The single owner of job transitions. Runs one job at a time. Takes and releases the queue holder on `GpuHold`. Renews the lease on job start and on every progress event. Sends every change to the event hub. Cancels a job when its last reference goes. | C-010-C-044, C-053.7/.8, C-103-105 |
| `queue/job-repository.ts` | data | Job records (SQLite table in the chat DB, see section 3): origin, credential identity, request key, mode, requested/resolved params, workflow name/version, ignored fields, media IDs, category/reason, per-state timestamps. | C-102, C-109 |
| `queue/swap-record.ts` | data | Durable pre-swap model + load options, written atomically before the queue takes the hold. Cleared after reload or a user's load. | C-060.3/.5, C-104, C-109 |
| `queue/recovery.ts` | service | Runs at boot before the queue accepts work. Marks non-ended local jobs `interrupted`, deletes partial/temp files, re-reads forwarded jobs from their host, reloads from the swap record and skips auto-load for that start. | C-060, C-061, C-109 |
| `store/media-repository.ts` | data | `media_items`, `media_references`, the reference triggers and the paged listing queries. | C-050.3, C-053, C-056, C-058, C-108 |
| `store/media-files.ts` | data | Private storage `<data>/media/<mediaId>`. Writes to temp + rename, streams with an abort at the cap, never uses a backend-supplied name. Reads by range. | C-050.1, C-051.2, C-052, C-108 |
| `store/media-store.ts` | service | Store, register (local and forwarded), read, list, delete, summary, orphan sweep step. Publishes `media.added`/`media.deleted` after commit. | C-050-C-058 |
| `events/media-event-hub.ts` | service | Typed per-subscriber relay on the existing event channel. Snapshot first, ordered per job, latest-wins previews, filtered by visibility. | C-004.2, C-021, C-040-042, C-057, C-105 |
| `model-hold.ts` | service | The engine-level hold rule. `whenModelMayLoad(signal)` waits on the gate's load block with no timeout and publishes the model wait state. Every request needing a chat model calls it instead of a busy refusal. | C-031, C-104 |
| `status.ts` | service | Builds `MediaGenerationStatus` (availability, phase, queue length, running stage + percent, hold reason, storage summary, link machine and state) for `/api/v1/status` and `/api/v1/media-generation/status`. | C-080, C-112 |
| `http/media-routes.ts`, `http/link-media-routes.ts`, `http/refusal.ts` | HTTP | Routes in section 5. Failure body `{ error: { category, code, reason, fields?, capability?, machine? } }`. | all route-level criteria |
| `job-log.ts` | service | One log line per state change (job ID, origin kind, mode, state, duration, category). Prompt text only when request-body logging is on (`observability/request-log.ts`). | C-081.3, C-112 |

Dependencies point inward. `domain/` imports nothing from Node, Hono, SQLite or the network. `queue/` and `store/` depend on `backend/contract.ts` and on ports (`Clock`, `IdSource`, `GpuHold`, `MediaEventSink`), never on ComfyUI or link types. Every outbound effect (fetch, fs, clock, random seed, process spawn) is injected.

### Web: `turbollm/web/src/media/` (new) and touched files

| Module | Owns | Requirements |
|---|---|---|
| `media/mgen-strings.ts` | The `mgen.*` catalogue, injected through a provider so a pseudo-locale catalogue can replace it. `formatWholePercent` (floor, `Intl.NumberFormat` percent with 0 fraction digits). Locale size formatting. | C-083, C-085, C-114 |
| `media/mgen-status-view.ts` | Pure mapping from status + events to chip, panel and block parts. Same rules as the daemon's `domain/status-view.ts`, and checked against the same vector file. | C-080, C-084.5 |
| `lib/mgen-api.ts` | Every network call of the media UI (the project rule keeps network in `lib/`). | W-003 |
| `lib/mgen-queries.ts` | react-query hooks for availability, status, settings, summary. | C-080, C-002.3 |
| `lib/mgen-events.ts` | Listener for the named `mgen.*` / `media.*` events on the one `/api/v1/events` stream, with snapshot handling on every (re)open. | C-080.7, W-002 |
| `media/MediaStatusChip.tsx` | `mgen.status.chip` (+ `.stage`, `.percent`, `.queue_length`). Keyboard reachable. Accessible name from `chip_label` or `chip_label_comfyui`. Polite live region only on appear and disappear. | C-080.3/.4/.5/.8/.10, C-084.3/.4/.5 |
| `media/MediaStatusPanel.tsx` | `mgen.status.panel`, `mgen.status.panel.close`. Escape closes the panel and returns focus to the chip. | C-080.1/.2/.4/.6/.9, C-084.3 |
| `media/MediaStatusDetails.tsx` | The shared rows `mgen.status.backend_state`, `.queue_length`, `.running_job`, `.gpu_held`, `.storage`, `.linked_machine`, used by both the panel and the block. | C-080.1/.6/.7/.9 |
| `media/MediaGenerationSection.tsx` | `mgen.settings.*` (section, backend radio group, options, modes, availability, setup message and controls, `shares_gpu`, link option/state on the Android view, ComfyUI address read-out). Polite announcement on availability change. | C-001.2, C-002.3, C-032, C-084.1/.2, W-001 |
| `media/MediaStatusBlock.tsx` | `mgen.status.block`, rendered inside the existing ComfyUI section. | C-080.1/.6/.7/.9/.10 |

## 3. Existing files that change

| File | Change | Why |
|---|---|---|
| `turbollm/src/engines/comfy-guard.ts` | Counted holders `{ queue, gateNode }` replace `held`. The first holder unloads (prompt-cache save as today), later holders do not. The last release reloads the suspended model or the user load requested meanwhile. The gate-node holder still obeys `comfyui.enabled`; the queue holder does not. The lease applies to each holder and is renewed by `renew(holder)`. `snapshot()` gains `holders`. A pending user load is kept as `pendingLoad` instead of the `LOAD_PAUSED` engine error, so a held load shows no failed-load state (C-031.3). Fixes suspected bug SB-2 as part of the refactor, under its own failing test. | C-030, C-031.3, C-034, C-104 |
| `turbollm/src/api/lifecycle-routes.ts` (`/api/v1/comfyui/acquire`, `/release`, lines 29-42) | Call `acquire('gateNode')` / `release('gateNode')`. The wire stays the same for the installed gate node v4. | C-034, gate-node driver |
| `turbollm/src/gateway/model-router.ts` (`:667`, `:832-835`, `:849-852`, `:859-862`, `route()` autoSwap-off branch `:229-235`, `notLoadedForCaller` `:610-631`) | Each busy refusal becomes `await modelHold.whenModelMayLoad(signal)` before the fast path, then routing goes on as today. The autoSwap-off branch also waits while a swap holds the primary. | C-031.1/.5/.6/.7 |
| `turbollm/src/services/engine-lifecycle.ts` (`startEngine` `:73`, `restartEngine` `:198-231`) | `startEngine`: the 409 `comfyui_busy` becomes "accept and record the load as the gate's `pendingLoad`" (202 as today). `restartEngine`: suspected bug SB-1 is out of scope unless the owner decides to fix it. If fixed, it goes through the same chokepoint. | C-031.3 |
| `turbollm/src/chat/chat-upstream.ts` (`resolveChatUpstream` `:79-135`) and the two turn routes in `chat/chat-routes.ts` (`:644`, `:793`) | The route awaits `modelHold.whenModelMayLoad` before resolving a local upstream. The chat SSE stays open with keep-alive comments while held. A failed reload ends the turn with `mgen.error.reload_failed`. | C-031.1/.4/.6/.8, C-033.1 |
| `turbollm/src/engines/auto-load.ts` (`runAutoLoad` `:43-62`, `planAutoLoad`) | Takes the recovery decision: skip the startup auto-load when a swap record was restored. | C-060.3/.5/.6 |
| `turbollm/src/boot.ts` (ComfyGuard construction `:289-292`, update scheduler `:890`, wiring) | Builds the media module: backend selection by platform, queue, store, hub, recovery before listen, model hold wired into router/chat/lifecycle. `BootOptions` gains `media?: { backends?, clock?, platform? }` for test-backend and the manual clock. | C-001.1, C-003.2, C-060, C-109 |
| `turbollm/src/test-support/test-daemon.ts` | Passes the `media` boot options through (test seam only). | test harness |
| `turbollm/src/deps.ts` | Adds the `media: MediaGeneration` facade (queue, store, hub, status, modelHold). | wiring |
| `turbollm/src/events/events-routes.ts` | The same `/api/v1/events` route, two relays. `InvalidationRelay` stays as it is for callers with config read. A new `MediaEventRelay` (from `media/events`) serves callers with `media:generate`: the first event is `mgen.snapshot`, then ordered `mgen.job`, `mgen.queue`, `mgen.availability`, `mgen.model_wait`, `mgen.preview`, `media.added`, `media.deleted`, filtered by the credential. | C-004.2, C-040-042, C-057, C-072.1, C-105, W-002 |
| `turbollm/src/auth.ts` (`requiredCapability` `:781-840`, `/api/v1/events` mapping `:809`, lanAuth refusal `:1119-1128`) | `/api/v1/media-generation/*` and `/api/v1/media*` map to `media:generate`. `/api/v1/events` admits `config:read` **or** `media:generate`: a small any-of return; each relay checks its own capability. The refusal on media paths uses the media failure shape (`permission_denied`, `mgen.error.permission_denied`, `capability`). Settings routes keep `config:write`. | C-070.1-.3, C-111, W-004.2 |
| `turbollm/src/link/types.ts` (`LINK_CAPABILITIES` `:7-16`), `link/capabilities.ts` (`LINK_PRESETS.full` `:31-37`) | Add `media:generate`. Full preset includes it; inference and server do not. | C-070.5 |
| `turbollm/src/config/config.ts` (normalize `:1404-1415`; one-time migration guarded by a migration marker, not by `SCHEMA_VERSION` alone) | New `mediaGeneration: { backend, sharesGpu: boolean \| null (null = default rule), linkId }`. One-time grant migration per `domain/grant-migration.ts`. | C-032.3, C-070.6, C-111 |
| `turbollm/src/config/settings-schema.ts` (`:306` comfyui row) and `contract/settings.ts` | New `mediaGeneration` row (config write). | C-070.3, C-032 |
| `turbollm/src/contract/status.ts` (`:219`, `:263`), `api/status-routes.ts` (`:120-125`) | `Status.mediaGeneration` from `media/status.ts`. `comfyui` gains `holders`. | C-112 |
| `turbollm/src/link/protocol.ts` (`LINK_API_VERSIONS` `:7`), `link/link-routes.ts` (hello `:221`, façade) | Advertise link API version 2 (= v1 + media generation) while still speaking 1. Mount `link-media-routes.ts` behind `requireCapability('media:generate')`. | C-006, C-107 |
| `turbollm/src/chat/db-migrations.ts` | New migration: `messages.media_refs TEXT` (JSON array of `{mediaId?, jobId}`), tables `media_items`, `media_references(media_id, conv_id, message_id)`, `media_job_references(job_id, conv_id, message_id)`, `generation_jobs`, and triggers `AFTER INSERT/DELETE/UPDATE OF media_refs ON messages` that keep the reference tables in the same statement. This follows the FTS trigger pattern already in `db.ts:562-570`. The triggers also mark an item deleted when its last chat reference goes, and record orphaned job IDs in `media_job_orphans` for the queue. | C-053, C-056.3-.5, C-108 |
| `turbollm/src/chat/db.ts` (`forkConversation` copy statement `:1378-1379`) | Add `media_refs` to the copied columns, so a fork's copies reference the same items (the trigger indexes them in the same transaction). | C-053.6, C-056.3/.4 |
| `turbollm/src/events/chat-store-announcer.ts` | After a chat write that can drop references (`deleteConversation`, `deleteMessage`, `deleteRoutineRuns`, edit/regenerate deactivation), call `media.afterChatWrite()`. This publishes `media.deleted` for items newly marked deleted and cancels orphaned jobs, after the commit. | C-053.1/.4/.7/.8, C-057.4/.8 |
| `turbollm/src/chat/attachment-janitor.ts` (`work` `:81-96`) | One more sweep step beside `sweepFolderFiles`: remove media files of items marked deleted for longer than `graceMs`. Grace is injectable as today. | C-053.2, C-054.2 |
| `turbollm/src/chat/retention.ts` | No change in behaviour. Its routine-run deletes reach the triggers through `deleteRoutineRuns`. See SPEC-FEEDBACK SF-2: the sweep never deletes ordinary chats. | C-053.3, C-057.4 |
| `turbollm/web/src/components/Shell.tsx` (`:111-114`) | A header row above the banners holds `<MediaStatusChip/>` on every shell screen, never on onboarding. | C-080.3, W-004 |
| `turbollm/web/src/screens/SettingsScreen.tsx` (`ComfyUiSection` `:899-1000`, render `:811-819`, category list `:125-133`) | `ComfyUiSection` root gets `data-testid="settings.comfyui.section"` and a focus target, and renders `<MediaStatusBlock/>`. `<MediaGenerationSection/>` is mounted (placement: SPEC-FEEDBACK SF-5). `?section=network&focus=comfyui` scrolls to the ComfyUI section and focuses it. | C-002.3, C-080.1, W-001 |
| `turbollm/web/src/lib/live-events.ts` (`applyInvalidation`) | Hands every non-`invalidate` event to `lib/mgen-events.ts`. Stream ownership stays here, and visibility-driven resubscribe gives W-002 its snapshot. | C-080.7, W-002 |
| `turbollm/web/src/lib/types.ts` | `Status.mediaGeneration`, media settings type. | C-080 |

## 4. New tables and files (persisted formats)

- Chat DB (`node:sqlite` desktop, sql.js Android):
  - `generation_jobs`
  - `media_items` (record fields of C-108 + `deleted_at`, `credential_id`)
  - `media_references`
  - `media_job_references`
  - `media_job_orphans`
  - `messages.media_refs`
  - forwarding device only: `forwarded_jobs` (local ID to host job ID) and `forwarded_deletes` (outbox)

  These live in one database, so the index changes in the same transaction as the chat write. Risk to check before code: sql.js on Android must have the JSON1 functions the triggers use. Otherwise the triggers fall back to a parsed-in-TS write inside the same `transaction()` (still one step).
- Files: `<data>/media/<mediaId>` (final), `<data>/media/.tmp/<uuid>` (partial, deleted at boot).
- Config: `<data>/media/swap-record.json` (atomic write), the `mediaGeneration` config block, and the grant-migration marker.

## 5. Entry points the tests drive

All routes are on the real daemon (`bootTestDaemon`, `bootDaemon`). No screen or class exists only for tests. The route names below are this plan's proposal; the test author binds to them.

### HTTP: owner key or remote-access credential (`/api/v1`, capability `media:generate`)

| Contract call (checks.md) | Route |
|---|---|
| `availability` | `GET /api/v1/media-generation/availability` → `{ state, modes?, machine?, linkState? }` |
| `submit` | `POST /api/v1/media-generation/jobs`. JSON body `{ mode, prompt, negative_prompt?, width?, height?, length_s?, seed?, steps?, workflow_id?, origin, request_key? }`, or multipart with an `input_image` part (declared type kept only for the record). Answers `{ id, state:'queued', jobs_ahead }` or a failure body. |
| `status` | `GET /api/v1/media-generation/jobs/:id` → the snapshot shape (state, stage, step, total, percent, jobs_ahead, preview ref, media IDs, record) |
| preview reference | `GET /api/v1/media-generation/jobs/:id/preview` → latest frame from memory; 404 after the end |
| `cancel` | `POST /api/v1/media-generation/jobs/:id/cancel` → `{ state }` (actual end state) |
| `queue_snapshot` | `GET /api/v1/media-generation/queue` → `{ phase, hold_reason, running?, queued, jobs[] }` |
| `model_wait_state` | `GET /api/v1/media-generation/model-wait` |
| status shape | `GET /api/v1/media-generation/status`, also embedded as `/api/v1/status.mediaGeneration` |
| `media_read` | `GET /api/v1/media/:id` (record or deleted marker / `host_unreachable`), `GET /api/v1/media/:id/file` (bytes, sniffed type) |
| `media_list` | `GET /api/v1/media?type=&origin=&chat=&cursor=&limit=` |
| `media_delete` | `DELETE /api/v1/media/:id` |
| `media_register` | `POST /api/v1/media` (multipart: file, origin, details, `request_key`) |
| `storage_summary` | `GET /api/v1/media/summary` |
| `settings_read` / backend change | `GET`/`PATCH /api/v1/settings` `mediaGeneration` (config read/write) |
| `link_grants` | existing link administration routes (`api/link-admin-routes.ts`) |

### HTTP: Turbo Link token (host side, façade `/api/link/v1`, `requireCapability('media:generate')`)

The same handlers, filtered to records that carry the token's identity (C-071):

- `POST /api/link/v1/media-generation/jobs`
- `GET /api/link/v1/media-generation/jobs/:id`, `/preview`
- `POST /api/link/v1/media-generation/jobs/:id/cancel`
- `GET /api/link/v1/media-generation/queue`
- `GET /api/link/v1/media-generation/events` (SSE, the same relay)
- `GET`/`POST /api/link/v1/media`, `GET /api/link/v1/media/:id`, `/file`, `DELETE /api/link/v1/media/:id`, `GET /api/link/v1/media/summary`

### Event channel

`GET /api/v1/events` (and the façade's events route for link tokens):

- `mgen.snapshot`, always first
- `mgen.job`: `{ id, state, stage, step, total, percent, jobs_ahead, end? }`
- `mgen.queue`: `{ phase, hold_reason, queued }`
- `mgen.availability`
- `mgen.model_wait`
- `mgen.preview`: `{ job, seq, mime, data }`
- `media.added` / `media.deleted`: `{ id, origin }` only

The existing `invalidate` events are unchanged.

### Chat writes (reference index fed by real chat writes)

- `DELETE /api/v1/conversations/:id`
- `DELETE /api/v1/conversations/:id/messages/:msgId`
- `POST /api/v1/conversations/:id/fork`
- `POST /api/v1/conversations/:id/regenerate`
- `PUT /api/v1/conversations/:id/messages/:msgId` / `continue { edit }`
- `POST /api/v1/conversations/:id/messages/:msgId/activate`
- `RetentionSweeper.sweep()` (`run: retention_sweep`)
- `AttachmentJanitor.run()` with a short `graceMs` (the orphan sweep)

Messages that reference media are written by media-generation/chat's forced `/image` reply, which does not exist until that target lands (SPEC-FEEDBACK SF-3).

### Gate node driver

The existing `POST /api/v1/comfyui/acquire` and `POST /api/v1/comfyui/release`, with `comfyui.enabled` on.

### Engine and model

- `chat_turn`: `POST /api/v1/conversations/:id/messages`
- `model_request`: `ModelRouter.route()` / `routeTo()` through `deps.modelRouter`
- `load_model`: `POST /api/v1/engine/start`
- Engine load/unload events: the Manager's status transitions and the `status` invalidation

### Boot and test seams

- `bootTestDaemon(configure, { media: { backends: { test: testBackend }, clock, platform: 'android' } })` for test-backend, the manual start clock and the F daemon.
- `TURBOLLM_COMFY_LEASE_MIN` (the existing override) for `measure:mgen-long-render-lease`.

### Web screens by test ID (`specs/media-generation/validation/test-ids.json`)

| Test ID | Component | Where |
|---|---|---|
| `mgen.settings.section`, `mgen.settings.backend`, `.backend.option.comfyui`, `.backend.option.forward`, `.modes`, `.availability`, `.setup.message`, `.setup.open_settings`, `.setup.open_link_settings`, `.shares_gpu`, `.link.option`, `.link.state`, `.comfyui_address` | `MediaGenerationSection` | Settings (SF-5) |
| `settings.comfyui.section` | existing `ComfyUiSection` | Settings > Network & sharing |
| `mgen.status.block` | `MediaStatusBlock` | inside `ComfyUiSection` |
| `mgen.status.chip`, `.chip.stage`, `.chip.percent`, `.chip.queue_length` | `MediaStatusChip` | `Shell` header row, every shell screen |
| `mgen.status.panel`, `.panel.close` | `MediaStatusPanel` | opened from the chip |
| `mgen.status.backend_state`, `.queue_length`, `.running_job`, `.gpu_held`, `.storage`, `.linked_machine` | `MediaStatusDetails` | inside the panel and the block (`within:`) |

## 6. Method-to-entry-point mapping

The Android-only methods are another target: `flow:mgen-android-settings-forward-only`, `-background-follow`, `-doze-and-network`, `-notification`, `-status`, and `measure:mgen-android-notification-rate`. The link-pair methods below run F as the TypeScript daemon booted with `media.platform: 'android'`.

| Method | Criteria | Entry points driven | Layer under test |
|---|---|---|---|
| flow:mgen-test-backend-four-modes | C-001.1 | boot seam `media.backends`, submit, event channel, Settings `mgen.settings.modes` | queue + contract |
| flow:mgen-settings-backend-web | C-001.2, W-001.1 | Settings UI `mgen.settings.backend*`, `.modes`; remote browser over LAN | backend-selection, MediaGenerationSection |
| contract:mgen-job-record-backend-parity | C-001.3 | submit/status on test-backend vs comfy-stub | job record shape |
| flow:mgen-not-configured | C-002.1-.3 | queue snapshot, submit, Settings `setup.message`, `setup.open_settings`, `settings.comfyui.section` focus | availability, refusal, Settings navigation |
| flow:mgen-autostart-local | C-003.1, C-004.2 | events subscribe, availability, submit; comfy-install launcher | launcher (**blocked SF-1**), hub |
| flow:mgen-autostart-timeout | C-003.2, C-003.4 | submit ×3, manual clock seam | launcher (**blocked SF-1**), queue run |
| flow:mgen-remote-unreachable | C-003.3 | submit, event channel | availability, ComfyUI backend |
| contract:mgen-availability-states | C-004.1 | availability, subscriber snapshot | availability |
| flow:mgen-forward-queue-order | C-005.1, C-022.2 | submit on F, queue on H | forwarding backend, host façade |
| flow:mgen-forward-events-mirror | C-005.2 | events on H and F | forwarding mirror, preview throttle |
| flow:mgen-forward-swap-sides | C-005.3, C-005.4 | submit on F; engine status on both | `sharesGpu=false` on F, GpuHold on H |
| inspect:mgen-forward-media-references | C-005.5 | storage probe, media read on F and H | forwarded references |
| flow:mgen-forward-setup-failures | C-006.1-.3 | submit/availability on F, queue on H | availability, link version check |
| flow:mgen-forward-link-drop | C-007.1, C-007.2 | proxy cut/restore, F job status/events | mirror + resync |
| flow:mgen-forward-retry-idempotent | C-007.3 | proxy drop, H request log | request key |
| flow:mgen-forward-media-host-offline | C-008.1 | media read on F | `host_unreachable` |
| contract:mgen-submit-answer | C-010.1, C-010.2 | submit, status | submit path |
| contract:mgen-submit-validation | C-011.1/.4/.5/.6 | submit + queue snapshot over `mgen_submission` | `domain/submission.ts` |
| contract:mgen-untrusted-input-image | C-011.2, C-011.3 | multipart submit | content-type, limits |
| contract:mgen-request-key | C-012.1, C-012.2 | concurrent submits as owner/remote | queue-model |
| flow:mgen-job-lifecycle | C-013.1-.4 | events, submit | queue run, resolved record |
| contract:mgen-ended-job-absorbs | C-013.5, C-044.1, C-044.2 | concurrent cancel, submit | job-state |
| flow:mgen-backend-failure | C-014.1, C-014.2 | submit, end events | failure-reason |
| flow:mgen-queue-fifo-mixed-origins | C-020.1, C-020.2 | submits (chat/api/link) | queue |
| flow:mgen-queue-position | C-021.1-.3 | submit ×4, queue snapshot, cancel | queue-model |
| contract:mgen-queue-limit | C-022.1 | submit, queue snapshot | queue-model |
| flow:mgen-swap-once-per-queue | C-030.1-.5 | submits with the gate toggle **off** | GpuHold queue holder |
| flow:mgen-chat-held-during-swap | C-031.1, C-031.2 | `chat_turn`, `model_wait_state`, `model_request` | ModelHold in chat route and router |
| flow:mgen-user-load-during-queue | C-031.3 | `POST /api/v1/engine/start` | GpuHold `pendingLoad` |
| flow:mgen-no-swap-cases | C-032.1, C-032.2 | submits; status panel | shares-gpu, status view |
| contract:mgen-shares-gpu-default | C-032.3 | fresh config + settings read | shares-gpu-default |
| flow:mgen-reload-failure | C-033.1, C-033.2 | held `chat_turn`, queue snapshot, media read | reload failure path |
| flow:mgen-gate-node-shared-hold | C-034.1, C-034.2 | gate acquire/release + submit | counted holders |
| measure:mgen-long-render-lease | C-034.3 | lease override env, 3-minute render | lease renewal on progress |
| flow:mgen-progress-events | C-040.1-.3 | events, submit | percent, end event |
| flow:mgen-snapshot-on-subscribe | C-041.1-.3 | status read + late subscribe | hub snapshot |
| flow:mgen-preview-delivery | C-042.1-.3 | events with a stalled subscriber | preview throttle |
| inspect:mgen-preview-not-stored | C-042.4 | preview route, storage probe | memory-only previews |
| flow:mgen-cancel | C-043.1-.4 | cancel queued/running/last | queue, GpuHold release |
| flow:mgen-forward-cancel | C-043.5 | cancel on F | forwarding cancel (+ queued while offline) |
| inspect:mgen-media-bytes-and-record | C-050.1-.4 | status poll, media read | media-files, store-before-done |
| flow:mgen-output-rejection | C-051.1, C-051.2 | submit; storage probe | output sniff + cap |
| flow:mgen-media-survives-restart | C-052.1 | daemon restart/kill, media read | persistence |
| flow:mgen-origin-lifecycle | C-053.1-.4, C-053.6 | chat deletes, fork, retention sweep, janitor | triggers + sweep (**depends on SF-2, SF-3**) |
| flow:mgen-origin-running-job | C-053.7, C-053.8 | chat delete during render | orphan job cancel (**SF-3**) |
| flow:mgen-forward-delete-offline | C-053.5, C-053.9 | F chat deletes, proxy, F restart | delete outbox (**SF-3**) |
| flow:mgen-media-delete | C-054.1-.3 | media delete, read, janitor | store delete |
| contract:mgen-media-register | C-055.1, C-055.2 | register | register path |
| contract:mgen-media-read-and-list | C-056.1-.5 | read, list with filters, concurrent register | listing + index (**SF-3** for fork/regenerate refs) |
| flow:mgen-restart-mid-queue | C-060.1, C-060.2, C-060.4 | kill/start, early submit | recovery before accept |
| flow:mgen-forwarding-device-restart | C-061.1 | F kill/start, status | forwarded re-read |
| contract:mgen-capability-routes | C-070.1-.4 | every `mgen_access` case per credential | auth mapping + refusal |
| inspect:mgen-link-presets | C-070.5 | link mint via Settings | presets |
| contract:mgen-link-visibility | C-071.1, C-071.2 | façade read/list/cancel as L1 | identity filter |
| flow:mgen-remote-browser-parity | C-072.1, C-072.2, W-003.1 | local + LAN browser, net-capture | hub, media read through daemon |
| measure:mgen-network-destinations | C-081.1 | net-capture | injected fetch to backend only |
| inspect:mgen-telemetry-payloads | C-081.2 | telemetry capture | no telemetry events from `media/` |
| inspect:mgen-log-privacy | C-081.3 | daemon log | job-log |
| flow:mgen-comfy-input-cleanup | C-082.1 | submit i2i, cancel | upload delete |
| a11y:mgen-settings-keyboard-labels | C-084.1 | keyboard, a11y tree on `mgen.settings.section` | MediaGenerationSection |
| a11y:mgen-availability-announcement | C-084.2 | live region log | MediaGenerationSection |
| flow:mgen-web-tab-catch-up | W-002.1 | browser offline/hidden, page marker | live-events resubscribe + snapshot |
| flow:mgen-queue-phase | C-021.4, C-030.6-.8 | events, queue snapshot sampling, gate acquire/release | queue-phase + counted holders |
| flow:mgen-held-through-reload | C-031.4 | `chat_turn`, `model_wait_state` | ModelHold |
| flow:mgen-gate-only-hold | C-031.4, C-031.6-.8 | gate acquire/release, `chat_turn`, `model_request`, `load_model` | ModelHold on gate-only hold |
| measure:mgen-hold-without-time-limit | C-031.5 | 65-minute hold | no timeout anywhere in the hold path |
| contract:mgen-media-size-limit | C-055.3 | register + generated at exactly 2 GiB | one limit |
| flow:mgen-forward-register | C-055.4-.7 | register on F, proxy, chat delete on F | forwarded register (**SF-3** for the delete half) |
| flow:mgen-media-notices | C-057.1-.4, .6, .8 | events + chat writes | hub, store notices (**SF-2, SF-3**) |
| contract:mgen-notice-visibility | C-057.5 | façade events as L1 | visibility filter |
| flow:mgen-forward-notices | C-057.7 | F events | republish on F |
| contract:mgen-storage-summary | C-058.1-.3 | summary as owner and L1, fork | storage-summary |
| flow:mgen-forward-storage-summary | C-058.4 | F summary, proxy | forwarded summary |
| flow:mgen-restart-reloads-swapped-model | C-060.3, .5, .6 | config, kill/stop/start, engine load events | swap record + auto-load skip |
| flow:mgen-link-token-migration | C-070.6 | previous-release config, submit per credential | grant migration |
| flow:mgen-status-chip | C-080.3-.5 | chip, panel on every shell screen | MediaStatusChip |
| flow:mgen-status-panel-and-block | C-080.1, .2, .6 | panel, Settings block (run B on F's web view) | MediaStatusDetails |
| flow:mgen-status-live-percent | C-080.7, C-085.1, C-085.2 | chip/panel/block text per step | `formatWholePercent`, live events |
| flow:mgen-status-gate-only | C-080.8-.10 | gate acquire/release, chip/panel/block | status view, hold reason |
| inspect:mgen-status-strings-from-keys | C-083.1 | pseudo-locale catalogue through the provider | mgen-strings |
| flow:mgen-status-locale | C-083.2 | browser locale de-DE | mgen-strings formatters |
| a11y:mgen-status-chip-keyboard | C-084.3 | keyboard on chip/panel | chip + panel focus |
| a11y:mgen-status-chip-announcements | C-084.4 | live region log | chip announcer |
| a11y:mgen-status-chip-comfyui-name | C-084.5 | a11y tree during a gate-only hold | chip name |
| flow:mgen-remote-status-chip | W-004.1, W-004.2 | local + remote browsers | chip from `/api/v1/media-generation/status` + events |

## 7. Refactors this plan depends on (in scope, each under tests first)

1. **Counted GPU holders in `ComfyGuard`.** The guard gains `acquire(holder)`, `release(holder)`, `renew(holder)`, `holders()`, `pendingLoad`. Safety net first: the existing `comfy-guard.test.ts` and `comfy-guard.swap.test.ts` must pass unchanged with `holder='gateNode'`. New failing tests come from `mgen_gpu_hold` gh-001 to gh-013. The SB-2 race gets its own failing test, and is fixed only if the owner decides so; if not, it is listed as tracked work. Bounded to `comfy-guard.ts`, `lifecycle-routes.ts` and the wiring in `boot.ts`.
2. **One gate-busy predicate: `ModelHold.whenModelMayLoad(signal)`** in `media/model-hold.ts`. It replaces the refusals at `model-router.ts:667/832/849/859`, `engine-lifecycle.ts:73` and `chat-upstream.ts` (the `model_not_loaded` path during a hold). The router's own swap logic is unchanged. Safety net: the existing `model-router.comfy-reload.test.ts` and `engine-lifecycle*.test.ts`. Assertions that encode the `comfyui_busy` refusal change meaning by spec (C-031). Those test edits belong to the test author's commit, not to this diff. Out of scope and left as they are: `diagnostics-routes.ts:239/247` (benchmark keeps refusing; not a model request), `boot.ts:890` (engine update), `routines/execute.ts:98`. They move to the predicate only via REFACTOR-PROPOSALS RP-4.
3. **Any-of capability on `/api/v1/events` and the media refusal shape** in `auth.ts`. A minimal change: `requiredCapability` keeps its signature for every other path. Safety net: `auth`/`routes` tests for remote grants.
4. **Typed relay beside `InvalidationRelay`** in `events-routes.ts`. The invalidation path stays byte-for-byte the same. Safety net: `events-routes.test.ts`, `bus.test.ts`, `live-events.test.tsx`.
5. **Fork copies `media_refs`** (`db.ts:1378`). One column added to an INSERT…SELECT. Safety net: `db.fork.test.ts`.
6. **Janitor media sweep step** (`attachment-janitor.ts`), added like `sweepFolderFiles`. Safety net: `attachment-janitor.test.ts`.

Larger refactors are not part of this diff. They are written as REFACTOR-PROPOSALS candidates RP-1 to RP-14 in `REFACTOR-PROPOSALS.md`, notably:

- RP-1: split `SettingsScreen`
- RP-3: replace `ComfyGuard`'s setter injection with constructor ports
- RP-4: move every remaining `comfyui_busy` site onto `ModelHold`
- RP-7: split `ConversationStore`
- RP-9: `live-events` module state

None blocks this feature: the new code sits behind the adapters above.

## 8. Behaviour this plan does not decide (blocked until the owner answers)

The questions are written in `SPEC-FEEDBACK.md`. No production code will be written for them until answered.

- **SF-1**: how TurboLLM starts a stopped local ComfyUI: which executable and arguments per platform, and which install location setting. Blocks C-003.1, .2, .4, the `stopped_startable`/`starting` availability path, and C-004.2. Everything else in C-003/C-004 (not configured, unreachable remote, ready) can proceed.
- **SF-2**: the existing retention sweep never deletes ordinary chats, only routine-run conversations beyond the kept count (`retention.ts:1-22`, `:111-127`). "A chat older than the retention period" does not exist. Affects C-053.3, C-057.4 (retention half), and ri-011/ri-012.
- **SF-3**: the parent's lifecycle, listing and notice flows need messages that reference media, made "through the daemon's own chat routes as media-generation/chat specifies them" (forced `/image`, fork and regenerate copies). That route is a later target. Affects C-053.*, C-056.3-.5, C-057.4/.8, C-055.7, C-058 (fork half), and the chat-origin parts of C-020.1 and C-071.
- **SF-4**: the installed gate node calls `acquire` for TurboLLM's own ComfyUI prompts too, because it hooks ComfyUI's PromptQueue. The queue's job would then also count as a gate-node hold, and a "ComfyUI rendering" gate-only hold could show briefly after each job.
- **SF-5**: where Settings > Media generation sits: a new settings category, or the existing "Network & sharing" pane next to ComfyUI.

## 9. Seams for the sub-features

- **media-generation/chat**:
  - submit with `origin {kind:'chat', conversation, message}`
  - `messages.media_refs` (the column the chat parts write and fork, edit and regenerate copy)
  - `ModelHold` (held turns)
  - model wait state and events
  - the `mgen.*` strings and `formatWholePercent`
  - job events for the progress card
- **media-generation/gallery**:
  - `GET /api/v1/media` filters (`type`, `origin`, `chat`), record/file reads, delete, summary
  - `media.added`/`media.deleted`
  - `register` for chat import
  - the media record's extension fields
- **media-generation/api**:
  - submit with `origin {kind:'api', request}`
  - the job status read
  - `ModelHold` for the `/v1` wire handling of a held request
- **media-generation/workflows**:
  - `MediaBackend.accept(job, inputs, workflow)` takes the resolved workflow
  - `domain/submission.ts` takes narrower per-workflow limits through a `WorkflowLimits` port
  - the job record's workflow name, version and ignored fields
- **media-generation/nsfw-blur**: extension fields on the media record, and the `media.added` hook.

## 10. Screen structure changes

Yes, the plan changes existing screens' structure:

- `Shell.tsx` gets a new shared header row above the engine banners for the status chip. The shell has no header row today (`Shell.tsx:111-114`). The chip and its panel are new UI on every shell screen.
- `SettingsScreen.tsx`:
  - the existing ComfyUI section gains the status block
  - a new Media generation section is added (placement SF-5; one option adds a settings category to the rail)
  - the ComfyUI section becomes a deep-link and focus target

## Suspected bugs

The sweep covered the code paths this feature and its refactors touch:

- `engines/comfy-guard.ts`, `api/lifecycle-routes.ts`
- `gateway/model-router.ts` (gate paths), `gateway/gate-errors.ts`
- `services/engine-lifecycle.ts`, `chat/chat-upstream.ts`
- `chat/db.ts` (delete, fork, message writes), `chat/retention.ts`, `chat/attachment-janitor.ts`
- `events/bus.ts`, `events/events-routes.ts`, `events/write-invalidation.ts`
- `link/capabilities.ts`, `link/types.ts`, `link/protocol.ts`
- `auth.ts` (`requiredCapability`, lanAuth refusal)
- `config/config.ts` (ComfyUI block), `engines/auto-load.ts`
- `comfyui/gate-template.ts`, `comfyui/gate-version.ts`, `api/status-routes.ts` (ComfyUI part)
- web `components/Shell.tsx`, `screens/SettingsScreen.tsx` (ComfyUI section), `lib/live-events.ts`

None is fixed in this plan. The owner decides each one.

### SB-1: Engines "Restart" reloads a model under a running ComfyUI render, outside the swap lock, and hides failures

- **Location:** `turbollm/src/services/engine-lifecycle.ts:198-219` (`restartEngine`, same-engine branch: `await d.manager.restart()` then `.catch(() => {})`). Compare `:146-148` and `:226-228`, which pass `beforeStart: () => d.comfy?.freeComfyUIBeforeLoad()` and run under `withSwapLock`.
- **What the code does today:**
  - When the model is restarted on the engine it last ran on, `Manager.restart()` is called with no hooks (`manager.ts:825-831`), so `ComfyGuard.freeComfyUIBeforeLoad()` / `refuseLoadWhileHeld()` never runs.
  - There is no `isBlocked()` check (unlike `startEngine:73`) and no router swap lock.
  - Any rejection (e.g. `no_such_model` from `restart()`) is swallowed silently.
- **Why it looks wrong:**
  - Every other load path refuses or pauses a load while ComfyUI holds the GPU (the guard's own comment: a load "must not spawn mid-render"), and asks ComfyUI to `/free` first.
  - This path spawns the LLM into VRAM ComfyUI is using, which risks an OOM or a thrash on either side.
  - It also races a concurrent gateway swap, which the swap lock exists to prevent.
  - The user gets a 202 and no error when the restart fails.
- **How to reproduce:**
  1. Turn on Settings > ComfyUI gate and load a model.
  2. `POST /api/v1/comfyui/acquire` (the model unloads; `/status` shows `comfyui.held: true`).
  3. Press Restart on the Engines card (`POST /api/v1/engine/restart`).
  4. The model spawns while `held` is still true. No test covers it: `grep comfy services/engine-lifecycle.restart.test.ts` finds nothing.
- **Severity:** Medium. GPU contention or OOM during a ComfyUI render; a silent failure on an error.
- **Suggested disposition:** fix now as a new criterion with a failing test, because the counted-hold refactor (section 7.1) touches this exact chokepoint. Otherwise track it as later work.

### SB-2: A gate `release` that arrives while `acquire` is still unloading leaves the GPU "held" with no lease, blocking every load until the next gate signal

- **Location:** `turbollm/src/engines/comfy-guard.ts`:
  - `acquire` `:176-247`: `held` is set only at the end (`:240`); the lease is armed at the start (`:180`)
  - `release` `:255-269`: `clearLease()` first, then returns early only when `!held && !suspended`
  - the `reload` catch `:373-386`
- **What the code does today:** if `release()` runs while `acquire()` is awaiting `stopAndWait` (or the capped slot save):
  - It clears the lease, takes `suspended`, and starts `reload()`.
  - The reload is refused, because `gpuClaimed()` is true while `acquiring !== null`, and the catch puts `suspended` back.
  - Then the pending `acquire()` finishes with `holdGpu(true)`.
  - The result is `held = true` with no lease timer and no release left to come.
- **Why it looks wrong:**
  - `isBlocked()` stays true indefinitely, so every model load answers `409 comfyui_busy` / "model swap paused" and the model is never reloaded.
  - The lease backstop exists precisely so the model "doesn't stay unloaded forever", but it was cleared.
  - Today it needs a release overlapping a slow acquire: the node's 60 s acquire timeout, a script, or two ComfyUI instances sharing one gate.
  - Once the generation queue drives acquire and release programmatically (cancel right after a start, MGEN-C-043.4), the overlap becomes routine.
- **How to reproduce:**
  1. In a unit test with a `Manager` stub whose `stopAndWait` resolves after a delay, call `guard.acquire()` and do not await it.
  2. Call `guard.release()`, then await the acquire.
  3. Observe `guard.isBlocked() === true` and that no lease timer is pending.
  4. Live: start `POST /api/v1/comfyui/acquire` with a model loaded and `cachePersist` on (the save takes up to `SAVE_CAP_MS`), and immediately `POST /api/v1/comfyui/release`.
- **Severity:** Medium today; High once the queue shares the gate.
- **Suggested disposition:** fix now inside refactor 7.1 as a new criterion with a failing test first. Release must also cancel or override a pending acquire, and the lease must not be lost.

### SB-3: The attachment janitor deletes the image files of a message whose attachments JSON fails to parse

- **Location:**
  - `turbollm/src/chat/attachment-janitor.ts:45-53` (`parseAttachments` returns `[]` on any parse error)
  - used by `collect()` at `:118-127`, which then passes `referenced` to `collectGarbage`
- **What the code does today:**
  - A row is selected because its text contains `"attachment:` (`messagesWithAttachment`).
  - If its JSON does not parse, its references are treated as none.
  - Files referenced only by that row are deleted once older than the grace period.
- **Why it looks wrong:** a failure to read which files a message needs is turned into "it needs none", so it fails open into permanent deletion of user images. The safe reading of an unparsable row that matched the reference needle is "keep every file". The same janitor will now also sweep media files (refactor 7.6), so the rule matters more.
- **How to reproduce:**
  1. Write a message row whose `attachments` column is `["attachment:<id>"` (truncated JSON, as after a partial write or a manual DB edit).
  2. Run `AttachmentJanitor.run()` with `graceMs: 0`.
  3. The file `<id>` is deleted although the message still names it.
- **Severity:** Low. It needs a malformed row, but the result is irreversible data loss.
- **Suggested disposition:** fix later as tracked work (a characterisation test, then keep files on parse failure and log the row). Or decide it is intended.
