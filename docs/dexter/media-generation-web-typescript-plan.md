# Seam plan · media-generation (parent) · web-typescript

Bound to approved shared contract revision 38 (`specs/media-generation/common.md`, `web.md`, `validation/`), target revision 3, phase implementation. 178 criteria: every `MGEN-C-*` sub-criterion plus `MGEN-W-001.1` to `MGEN-W-004.2`. Scope is the parent only. The sub-features (chat, gallery, api, workflows, nsfw-blur) are later targets; section 9 names the seams they plug into.

The target covers the TypeScript daemon (`turbollm/src`) and the React web UI (`turbollm/web/src`). The link-pair flows run the forwarding device F as "the same daemon build run on the test host with its Android configuration" (checks.md, Harness). So the forwarding backend, the forwarded-job mirror and the forwarded-media references are TypeScript daemon code in this target. Only the Android app shell (notification line, Doze, `MGEN-A-*`) is outside it.

This is a plan only. No production code or tests were written. Nothing was run apart from reading the code and the specs, and the Dexter state command (`run_dexter.py media-generation --target web-typescript --full`).

**Revision 48 addendum.** Section 11 plans the criteria contract revision 48 adds (target revision 13): MGEN-C-036.1 to .10 with engineering MGEN-C-116, and MGEN-C-009.1 to .6 with MGEN-W-001.2. MGEN-C-001.2 and MGEN-W-001.1 are retired. Suspected bugs SB-4 to SB-9 come from that pass. Sections 1 to 10 are unchanged and still describe the revision 38 plan. For the revision 48 pass, too, nothing was run except reading code, specs and vectors and the Dexter state command.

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

## 11. Revision 48: model reload after a render, and the backend section rows

Bound to contract revision 48. Only the new and changed criteria need new tests. Every other criterion keeps its existing tests. The sub-features (chat, gallery, workflows) are changing in parallel on other branches, so this section touches parent-owned code only. The files it names are not files those branches own, with one exception: `Shell.tsx` mounts the chip that chat's and gallery's screens sit under, and the change there is one new sibling element (11.4).

### 11.1 Criteria and the existing tests they change

| Criteria | Method (checks.md) | Status |
|---|---|---|
| MGEN-C-036.1, .9 | flow:mgen-reload-after-queue | new |
| MGEN-C-036.2, .9 | flow:mgen-reload-after-gate | new |
| MGEN-C-036.3, .4, .9 | flow:mgen-reload-refused-kept | new |
| MGEN-C-036.4, .5 | flow:mgen-reload-never-dropped | new |
| MGEN-C-036.6, .7, .8, .9 | flow:mgen-reload-failure-notice | new |
| MGEN-C-036.10 | a11y:mgen-reload-notice | new |
| MGEN-C-036.1 to .9 | vector `mgen_pending_reload` (pr-001 to pr-014) | new |
| MGEN-W-001.2, MGEN-C-009.1, .2 | flow:mgen-settings-backend-web | rewritten (was MGEN-C-001.2, MGEN-W-001.1) |
| MGEN-C-009.3, .4 | flow:mgen-settings-row-layout | new |
| MGEN-C-009.5 | a11y:mgen-shares-gpu-description | new |
| MGEN-C-009.6 | flow:mgen-settings-backend-choice | new |
| MGEN-C-009.1, .2, .3, .6, MGEN-W-001.2 | vector `mgen_backend_section` (bs-001 to bs-004) | new |
| MGEN-C-084.1 (existing) | a11y:mgen-settings-keyboard | check changed: the backend choice left the Tab list; the read-only row is not a Tab stop |
| MGEN-C-083.1 (existing) | inspect:mgen-status-strings-from-keys | check changed: also the notice, the backend line, the modes line and the shares-GPU description |

Existing tests the test author must retire or update (they encode the retired behaviour):

- `turbollm/web/src/screens/SettingsScreen.media-generation.test.tsx:107` (MGEN-C-001.2) and `:127` (MGEN-W-001.1): retired criteria. They assert the radio `mgen.settings.backend.option.comfyui`.
- Same file `:195` (MGEN-C-084.1): lists `mgen.settings.backend.option.comfyui` among the section's controls. The revised check drops it.
- `turbollm/src/engines/comfy-guard.characterisation.test.ts`, which replays the gpu-guard-split vector `gpgs_guard`. Cases gg-029, gg-033 and gg-034 encode behaviour that MGEN-C-036 now forbids, so they fail once MGEN-C-036 is built. This is a cross-feature conflict for the owner (SPEC-FEEDBACK MGEN-R48-SF-1 and R48-SF-2). The implementer must not change those tests. The log wording in 11.3 B keeps every other `gpgs_guard` case green.

### 11.2 Assessment of the area

- `turbollm/src/engines/comfy-guard-reload.ts`: **weak**. The state "what to load when the hold ends" is spread across several places:
  - `suspended`, `isSuspendedLoad`, `deferred` and `reloading`
  - each run's `ReloadRun.isRefused`
  - the Manager's error text, which is compared to `LOAD_PAUSED` in `hasPausedLoad`

  Failures are `console.warn` only (`:211`). A model that crashes after its spawn is not logged by the guard at all. An engine that is no longer selected is only logged (`:268-272`). The refusal path drops the reload in one race (SB-4).
- `turbollm/src/engines/comfy-guard-holders.ts`: **healthy**. Counting and leases are clear. It is not changed beyond reading the new pending record through `hasSomethingToLoad`.
- `turbollm/src/media/gpu-hold.ts` (`GuardGpuHold`): **weak at the seam**. It decides "is there something to free" from the Manager's state, not from the guard (SB-5), and it reports any reload that ends without a running model as `reload_failed` (SB-6).
- `turbollm/src/media/domain/gpu-hold.ts`: **a pure model that production does not use**. Only `vectors-gpu-hold.test.ts` imports it, so its vectors can pass while the daemon fails (MGEN-R48-RP-1).
- `turbollm/web/src/components/StateChip.tsx`: **healthy**, small. Its labels are hard-coded English (MGEN-R48-RP-2).
- `turbollm/web/src/components/Shell.tsx`: **weak**. `NavRail` is over the complexity limits (RP-22). The chip button's accessible name is the raw enum (`Engine: ${engineState} — open Engines`, `:322`; SB-8).
- `turbollm/web/src/media/MediaGenerationSection.tsx`: **weak**. The platform's backend list is decided on the client from `bundledEnginesOnly` (SB-7). It shows defaults as stored values (RP-8). There is no row structure.
- `turbollm/web/src/screens/SettingsScreen.tsx`: **weak** (RP-22). Only a test hook and the shared row are touched there.
- The new parts are **greenfield**: the pending-reload decisions, the reload notice and the shared settings row.

### 11.3 Daemon (proposal)

**A. `turbollm/src/engines/pending-reload.ts` (new, pure, no imports from the engine or the network).** The one pending-reload record of MGEN-C-116, and the vector function `mgen_pending_reload`:

- **State:** the model and its load options. Phase is one of:
  - `waiting`: a holder remains, or a refused attempt waits
  - `loading`: an attempt is under way
  - `failed`: reported, kept only as the failure to show
- **`apply(op)` operations:**
  - `acquire` and `release`, with a holder count. The real guard feeds it "first holder unloaded" and "no holder remains" from `GpuHolders`, so the counting is not done twice in production.
  - `outcome loaded | refused | failed(reason)`
  - `user_load`, `load_again`, `dismiss`
- **What it returns:** the effects:
  - start an attempt now
  - log line (announce or outcome)
  - report a failure
  - clear the notice
- **Reads:**
  - `shownEngineState(managerState)`: `reload_pending` while `waiting`; `starting` while `loading`, even when the Manager still reads `stopped` before the spawn (pr-003 shows `starting` during the paused start); otherwise the Manager's state
  - `failure()`
- **Rules from MGEN-C-116:**
  - Refused keeps the record whatever else the gate keeps.
  - If no holder remains when a refusal settles, an attempt starts again at once (pr-005).
  - Every attempt has exactly one outcome.
  - A user load replaces the record (pr-011).
- Production uses this class, so the vectors test the code that ships. This is the opposite of `media/domain/gpu-hold.ts` (MGEN-R48-RP-1).

**B. `comfy-guard-reload.ts` `ModelReload` (refactor under the characterisation suites first, proposal).**

- **Record:** `suspended` and `isSuspendedLoad` become the `PendingReload` record. `settleFailure` is replaced by classifying the outcome:
  - `LoadPausedError` from the checks, with `run.isRefused`, means **refused**.
  - Every other throw means **failed**.
  - So does a start that resolves with the Manager in `error` (the spawned model died; today nothing is logged).
  - So does `!isReloadable(opts)` (pr-012; conflicts with gg-033, see R48-SF-2).
- **Log lines** go through an injected log port. This is RTMD-INT-RP-1 as an in-scope fix, wired to the console at the composition root so `guard-rig.ts`'s console capture still sees them. Wording chosen so `guard-rig.ts:guardLogEffect` maps them as today:

  | Line | Level |
  |---|---|
  | `[comfy-guard] ComfyUI released the GPU — reloading <model name>.` | log; replaces "the previous model" |
  | `[comfy-guard] reloaded <model name>.` | log |
  | `[comfy-guard] reload of <model name> refused: the GPU is held again.` | log |
  | `[comfy-guard] <model name>: reload after ComfyUI failed: <reason>` | warn; the rig's unanchored `/reload after ComfyUI failed: (.*)$/` still captures only the reason, so gg-035, gg-036, gg-041 and gg-042 keep their effects |

- **A failure that never reached the Manager's state** (thrown before the spawn: engine gone, no port, no such model) is recorded with a new `Manager.recordLoadFailure(opts, err)`. It sets `state = 'error'` and `errInfo` as `load()`'s catch does, so the existing failed-load state (`EngineLoadErrorBanner`, `engines.card.load_error`) shows it (MGEN-C-036.6, MGEN-C-033).
- **New collaborator `onReloadFailed({ model, options, reason })`.** The guard wires it to the status and the event channel (D, E).
- **`BusyError`** (another start got in first) and the daemon stopping (gg-041): their outcome is an open question (R48-SF-6). No code for it until the owner answers.

**C. `comfy-guard.ts` `ComfyGuard`.**

- **New reads:**
  - `pendingReload(): { modelKey, modelName, phase } | null`
  - `reloadFailure(): { modelKey, modelName, options, reason } | null`
  - `onReloadFailure(listener)`
- **New writes:**
  - `loadAgain()`: the recorded options through the ordinary start path. It runs under the router swap lock and through `heldOrLoad`/`deferLoad`, so while a holder remains it is deferred and reads `reload_pending` (pr-013).
  - `dismissReloadFailure()`, only if dismiss is daemon-wide (R48-SF-4).
- `snapshot().suspendedModelKey` keeps its meaning (the record's model while `waiting`). `gpgs_guard` reads it.

**D. Status (`turbollm/src/contract/status.ts`, `turbollm/src/services/status-view.ts`, `turbollm/src/api/status-routes.ts`).**

- `EngineState` gains `'reload_pending'`.
- `EngineRuntime` gains `pendingReload?: { modelKey, modelName }`.
- `EngineRuntime` also gains `reloadFailure?: { modelKey, modelName, reason }`, sent only to a reader holding `models:load` (the owner key always holds it).
- `buildModelStatus` takes the shown state from `PendingReload.shownEngineState`, so `/api/v1/status` and the Turbo Link façade agree (MGEN-C-112).
- **Consumers of `engine.state` to check for the new value:**
  - web: `ChatScreen`, `ModelsScreen`, `EnginesScreen`, `CodeSessionScreen`, `CodeHomeScreen`, `RemoteEngines`, `MonitorTab`, `EngineStatusHeader`, `TuneOfferStep`, `Shell`, `EngineLoadErrorBanner`, `lib/remote-models`, `lib/models-poll`, `lib/queries`
  - daemon: `cli-launch.ts:1202-1218, 1512, 1658`, `chat/held-chat-model.ts:39`, `bench/bench.ts`
  - outside this target: the Android `EngineService.kt:49` reads `LOADED_STATES`; `reload_pending` reads as "no model", as `stopped` does today
  - an older Turbo Link peer's UI shows an empty `StateChip` for an unknown state (`LABELS[state]` is undefined)

**E. Event channel.** The reload failure is sent as a payload event: proposed name `engine.reload_failed` with `{ model, model_key, options, reason }`, and `engine.reload_cleared` when the notice goes. Readers holding `models:load` get it, through a second channel feed:

- `events-routes.ts` `EventsRouteOptions.feed` takes one feed today. The proposal is a list (small change, under `events-routes.test.ts`).
- It must not ride the media feed, which needs `media:generate` (`media-channel.ts:15`).
- A `status` invalidation is also emitted, so polling clients re-read.
- A reader with `models:load` but without `config:read` gets neither the status nor the invalidations (R48-SF-7).

**F. Routes (proposal; the test author fixes the names).**

- `POST /api/v1/engine/reload-again` calls `guard.loadAgain()`. It answers 202, or 409 `nothing_to_reload` when no failure is recorded.
- `POST /api/v1/engine/reload-failure/dismiss`, only if dismiss is daemon-wide (R48-SF-4).
- `auth.ts` `requiredCapability`: both map to `models:load`. `/api/v1/engine/*` maps to nothing today, so a scoped remote credential cannot reach the Engines Restart either.

**G. `media/gpu-hold.ts` `GuardGpuHold`.**

- `acquire` counts "something to free" when the guard has a pending reload (`guard.pendingReload() !== null` or `guard.modelKeyReloading() !== null`), not only a running Manager. Then a job accepted while the reload has not spawned takes the hold, and the attempt is refused (pr-004, SB-5).
- `tellReload` tells the queue status `reload_failed` only on a reported failure (`onReloadFailure`), not when the reloading flag drops after a refusal (SB-6).

**H. Offered backends (MGEN-C-009.1, .6).**

- `MediaGenerationStatus` gains `offered: string[]`, computed by the daemon from the module's `platform`: `['comfyui']` on desktop, `['forward']` on Android.
- A test-builds-only boot option `media.offeredBackends` (next to `media.backends` in `media-boot.ts`) gives the two-backend configuration of flow:mgen-settings-backend-choice.
- Whether the settings write should refuse a backend that is not offered is an owner decision (SB-9).

### 11.4 Web (proposal)

- **`web/src/media/shell-engine-state.ts` (new, pure):** maps `status.engine` to `{ tone, labelKey }`. `reload_pending` maps to `mgen.engine.reload_pending`; every other state keeps the existing label.
- **`StateChip.tsx`** takes an optional `label` (and tone). Shell passes the `mgen.` string for `reload_pending`. The Engines screen keeps its labels.
  - The dot colour for `reload_pending` is a visual choice no check measures. Proposed: muted, no pulse, as `stopped`. Owner to confirm.
- **`Shell.tsx` `NavRail`:**
  - `data-testid="shell.engine_state"` on the existing chip button.
  - Its accessible name is built from the shown label (`Engine: <label> — open Engines`), so the sampler reads the same text in the label and the name.
- **`web/src/media/ReloadNotice.tsx` (new):**
  - Mounted in the `Shell` header row next to `MediaStatusChip`, inside the same `!onOnboarding` guard.
  - Test IDs: `mgen.reload.notice`, `mgen.reload.notice.text`, `mgen.reload.load_again`, `mgen.reload.dismiss`.
  - Text: `mgen.error.reload_failed` with `{model}`, then the reason, then two buttons: `mgen.reload.load_again` (`Load {model} again`) and `mgen.reload.dismiss`.
  - Data: `useStatus()`'s `engine.reloadFailure`, plus the `engine.reload_failed` event for immediacy.
  - Announced once through a polite live region keyed by the failure. It never takes focus.
  - After dismiss, focus moves to the shell's `main` (made focusable with `tabIndex={-1}`), a visible element.
- **`web/src/lib/api.ts`:** `reloadAgain()` and, if R48-SF-4 says daemon-wide, `dismissReloadFailure()`.
- **`web/src/media/mgen-strings.ts`:** add the following keys and drop the stale "provisional keys" comment:
  - `mgen.reload.load_again`
  - `mgen.reload.dismiss`
  - `mgen.engine.reload_pending`
  - `mgen.settings.backend_line`
  - `mgen.settings.modes_line`
  - `mgen.settings.shares_gpu_hint`
- **`web/src/components/settings/SettingRow.tsx` (new, presentational):**
  - Title (14 px, medium, ink) over a description (12 px, muted), with a control slot at the row's end.
  - The parts carry `data-part="title|description|control"` for the `measure` step.
  - The description's `id` is the control's `aria-describedby` (MGEN-C-114).
  - **Refactor it depends on (proposal):** General > Theme (`SettingsScreen.tsx:480-484`) is rendered through `SettingRow` and gets `data-testid="settings.general.theme_row"`. Then MGEN-C-009.4 compares two uses of one component. Its look at 1280 px is unchanged. Its look at 390 px depends on R48-SF-3.
- **`MediaGenerationSection.tsx`:**
  - The radio fieldset and the unlabelled modes line are replaced by:
    - `BackendRow` (`mgen.settings.backend_row`, title `mgen.settings.backend_row.title` = `Backend: {backend}`, description `mgen.settings.modes` = `Can make: {modes}`, no focusable element) when `status.offered` has one entry.
    - `BackendChoice` (`mgen.settings.backend`, a radio group named by its visible `mgen.settings.backend` label, options `mgen.settings.backend.option.<id>`) plus the same modes description when it has more.
    - `SharesGpuRow` (`mgen.settings.shares_gpu_row`, description `mgen.settings.shares_gpu_row.description`, checkbox `mgen.settings.shares_gpu` last).
  - `backendsFor(bundledEnginesOnly)` is removed.
  - `BlurSetting` (nsfw-blur's) is untouched.

### 11.5 Entry points the tests drive

| Method | Entry points | Seams |
|---|---|---|
| vector `mgen_pending_reload` | `PendingReload.apply` / reads (pure) | none |
| vector `mgen_backend_section` | the rendered `MediaGenerationSection` over the web fake daemon's status (`offered`, `backend`, `modes`) | `web/src/test/mgen-fake-daemon.ts` scene |
| flow:mgen-reload-after-queue | real daemon (`media/test/test-support/gpu-rig.ts` `GpuRig.boot`): `submit`, `/api/v1/status`, a model request through the router; web: `shell.engine_state` in the real `App` over the fake daemon | slow load: the rig's stand-in engine delay; sampler: status polled every 100 ms |
| flow:mgen-reload-after-gate | `POST /api/v1/comfyui/acquire` / `release` (`gpu-gate-node.ts` driver) | same |
| flow:mgen-reload-refused-kept | as above, plus `pause_before_spawn` | **`Manager.addStartListener`** (existing static seam, `manager.ts:241`): a listener that awaits a test gate. It runs inside `startInternal` after the load gate and before the guard's `beforeSpawn` check, which is exactly where checks.md places the pause. No new production hook. |
| flow:mgen-reload-never-dropped | seeded random ops over the same rig; log lines from the injected log port or the console capture | seed printed on failure |
| flow:mgen-reload-failure-notice | the rig with the stand-in made to fail its next load; `engine.reload_failed` on `/api/v1/events`; `POST /api/v1/engine/reload-again`; web: `mgen.reload.*` in the real `App`, local and remote credential scenes | the stand-in's failure switch (gpu-stand-in.ts) |
| a11y:mgen-reload-notice | `ReloadNotice` in the real `App` shell, jsdom live-region log, `user.tab()`, axe | `web/src/test/mgen-a11y.ts` |
| flow:mgen-settings-backend-web / -choice | real `App` > Settings > Media generation; `settings_read` through the fake daemon's settings route | fake daemon `offered` |
| flow:mgen-settings-row-layout | computed styles and boxes of `data-part` children in a browser run (jsdom computes no layout: this flow needs the Playwright suite or QA's browser run) | `settings.general.theme_row` |
| a11y:mgen-shares-gpu-description | real `App`, `toHaveAccessibleDescription`, Space toggles, settings write observed | none |

Test IDs added to the DOM: `mgen.settings.backend_row`, `.backend_row.title`, `.shares_gpu_row`, `.shares_gpu_row.description`, `settings.general.theme_row`, `shell.engine_state`, `mgen.reload.notice`, `.notice.text`, `mgen.reload.load_again`, `mgen.reload.dismiss`. The existing `mgen.settings.backend`, `.backend.option.*` and `.modes` stay, with the meaning test-ids.json now gives them.

### 11.6 Blocked until the owner answers (`R48-SF-n` is SPEC-FEEDBACK `MGEN-R48-SF-n`)

- R48-SF-1 and R48-SF-2: the gpu-guard-split vectors gg-029, gg-033 and gg-034 conflict with MGEN-C-036.4 and .6. Building the pending reload breaks an approved feature's tests.
- R48-SF-3: the row layout at 390 px. MGEN-C-009.3 puts the control at the row's end. MGEN-C-009.4 wants the Theme row's placement, and that row stacks its control under the text below 640 px.
- R48-SF-4: whether dismiss is per browser or daemon-wide, and whether it survives a page reload.
- R48-SF-5: what "load again" loads after the engine was switched (pr-012).
- R48-SF-6: the outcome of a `BusyError` and of a reload stopped by the daemon shutting down.
- R48-SF-7: who sees the notice when a credential has `models:load` but not `config:read`.

Code that depends on none of these may go ahead: A, the refusal half of B, C, D, G, H and the web rows at 1280 px.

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
- revision 48 pass:
  - `engines/comfy-guard-reload.ts`, `comfy-guard-holders.ts`, `comfy-guard-reverse-gate.ts`, `comfy-guard.ts`, and `manager.ts` (`start`, `startInternal`, `stopAndWait`, `status`)
  - `media/gpu-hold.ts`, `media/domain/queue-phase.ts`, `media/queue/generation-queue.ts` (`drain`, `runOne`), `media/swap-reload.ts`
  - `services/engine-lifecycle.ts` (`heldOrLoad`, `restartEngine`), `api/lifecycle-routes.ts`, `api/status-routes.ts`
  - `media/http/media-channel.ts`, `events/events-routes.ts`, `config/settings-schema.ts` (`mediaGeneration`), `sysinfo/sysinfo.ts` (`bundledEnginesOnly`)
  - web `components/StateChip.tsx`, `components/Shell.tsx` (`NavRail` chip), `components/EngineLoadErrorBanner.tsx`, `media/MediaGenerationSection.tsx`, `media/mgen-strings.ts`, `screens/SettingsScreen.tsx` (General > Theme)

None is fixed in this plan. The owner decides each one.

Already covered by revision 48 criteria, so not listed again as SB entries:

- a reload failure is only a console warning, with no failed-load state when it fails before the spawn (MGEN-C-036.6, .7)
- an engine no longer selected leaves the model unloaded with only a log line (pr-012)
- a spawned reload that crashes is not logged by the guard (MGEN-C-036.6)
- a pending reload reads Stopped in the shell (MGEN-C-036.9)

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

### SB-4: A refused reload whose hold is released before the refusal settles is never started again

- **Location:** `turbollm/src/engines/comfy-guard-reload.ts`:
  - `reloadForRelease` `:69-83` forgets `suspended` before the attempt
  - `checksFor` `:223-233` refuses
  - `settleFailure` `:209-219` puts the model back into `suspended`
  - `turbollm/src/engines/comfy-guard-holders.ts` `release` `:63-71`
- **What the code does today:**
  1. The last release forgets `suspended` and starts the reload.
  2. A new acquire lands before the spawn, and the check refuses the attempt (`LoadPausedError`).
  3. That holder releases while the rejection is still travelling through `start`, the swap lock and `underSwapLock`'s `finally`. `reloadForRelease` finds nothing to load (`suspended` is null, no deferred load, and the Manager is `stopped`, not in the paused error), so it starts nothing.
  4. Then `settleFailure` writes the model back into `suspended`. No holder remains and no release will come.
  5. The engine stays `stopped`. No line, failed-load state or notice tells the user.
- **Why it looks wrong:** this is the manual-test symptom: the log says the previous model is being reloaded, and the engine stays stopped with nothing reported. MGEN-C-036.4 (pr-005) requires a new attempt at once. The approved gpu-guard-split vector gg-029 encodes the dropped state (`holders: []`, `suspended_model_key: model-m`, nothing loaded), so its suite passes on this bug (SPEC-FEEDBACK MGEN-R48-SF-1).
- **How to reproduce:**
  - Unit: the gg-029 op sequence through `engines/test/test-support/guard-rig.ts`: `release` with `acquire_before_spawn: queue` and `release_before_settle: queue`. Then read `status()`: nothing is loading and nothing holds the GPU.
  - Live: register `Manager.addStartListener(() => gate)` to pause the reload's start. Release the queue. Send `POST /api/v1/comfyui/acquire`, resume the start, and send `POST /api/v1/comfyui/release` in the same tick. `/api/v1/status` then reads `engine.state: stopped` and `comfyui.held: false` indefinitely.
- **Severity:** High. The chat model is silently left unloaded after a render; any further chat waits on nothing or fails.

### SB-5: A job accepted while the reload has not spawned yet renders with no GPU hold, and the reload spawns during the render

- **Location:** `turbollm/src/media/gpu-hold.ts` `acquire` `:42-55`. Also `turbollm/src/engines/manager.ts` `startInternal` `:501-645`: `state` stays `stopped` until the spawn.
- **What the code does today:**
  1. `GuardGpuHold.acquire` reads the Manager. Until the reload's process is spawned, the Manager reads `stopped`, so `loaded` is null. `gpuClaimed()` is false after the last release.
  2. `acquire` returns without taking a hold, and the job renders.
  3. The reload's `beforeSpawn` check then finds nothing claiming the GPU and spawns the chat model into the VRAM the render uses.
  4. The reload also skips the reverse `/free` request: it is not in `checksFor`.
- **Why it looks wrong:** MGEN-C-035 says no load puts a model on the GPU during a render. MGEN-C-036.3 (pr-004, the job_lands run) expects this attempt to be refused and kept. The guard already knows a reload is under way (`modelKeyReloading()`), but the queue does not ask it.
- **How to reproduce:** in `GpuRig` with M loaded and shares GPU on:
  1. Pause the reload's start with `Manager.addStartListener`.
  2. Let job j1 end.
  3. Submit j2 and resume the start.
  4. The stand-in's starts log shows M started while j2 renders, and `status.mediaGeneration.hold_reason` is null during j2.
- **Severity:** Medium-High. VRAM contention or OOM on either side; the render runs without the hold the user turned on.

### SB-6: A refused reload is reported to the queue status as `reload_failed`, so the phase and the swapped-out model are cleared while the reload is still pending

- **Location:** `turbollm/src/media/gpu-hold.ts`:
  - `observe` `:72-94`: when `modelKeyReloading()` turns null, it calls `tellReload(state === 'running')`
  - `tellReload` `:97-101`
- Also `turbollm/src/media/queue/queue-status.ts` `apply` `:34-38` (`swapped = null`) and `media/domain/queue-phase.ts` `startReloadIfFree` `:58-62`.
- **What the code does today:**
  1. A refused attempt ends with the Manager `stopped`, so the queue status gets `reload_failed`.
  2. The phase tracker leaves `reloading` for `idle`, and `swapped` is cleared.
  3. When the hold that refused it is released and the model loads, nothing moves the phase back to `reloading`: `reloadPending` was already consumed.
- **Why it looks wrong:** a refusal is not a failure (MGEN-C-116). The status chip, which shows while the phase is not idle (MGEN-C-080), and the status panel say nothing is happening while the chat model is still waiting for, or doing, its reload. The model-wait state loses the model's name.
- **How to reproduce:** the gate_lands run of flow:mgen-reload-refused-kept, with a subscriber on `mgen.queue`. After the refusal, the phase reads `idle` and `model` reads `null` while the gate node holds. After the gate releases, the phase stays `idle` while M loads.
- **Severity:** Low-Medium. The status is wrong; nothing is lost.

### SB-7: The parent's own label for which backends a platform offers is decided in the browser from an unrelated flag, and can disagree with the daemon

- **Location:**
  - `turbollm/web/src/media/MediaGenerationSection.tsx:14-16, 23` (`backendsFor(!!useSysInfo().data?.bundledEnginesOnly)`)
  - `turbollm/src/sysinfo/sysinfo.ts:61` (`process.platform === 'android' && !!process.env.TURBOLLM_ANDROID_NATIVE_LIB_DIR`)
  - `turbollm/src/media/media-boot.ts:66` (`platform: … process.platform === 'android' ? 'android' : 'desktop'`)
- **What the code does today:** the section lists ComfyUI unless sysinfo says `bundledEnginesOnly`. The daemon decides whether it is a forwarding device from the boot option or `process.platform` alone. Before sysinfo answers, every device shows the desktop list.
- **Why it looks wrong:** MGEN-W-001 and MGEN-A-001 make the offered backends a property of the daemon's platform. The browser's guess disagrees in two cases:
  - the link-pair test device F (`media.platform: 'android'` on a desktop host)
  - an Android daemon started without the native library variable
  
  It also flashes a ComfyUI option on the phone while sysinfo loads.
- **How to reproduce:** boot a daemon with `media: { platform: 'android' }` on the test host and open Settings > Media generation. It shows the ComfyUI option selected, while the daemon forwards every job. Or throttle `/api/v1/sysinfo` on the phone and open the section.
- **Severity:** Low. A wrong label, not a wrong render.

### SB-8: The Engines chip in the navigation rail is named by the raw engine state, not by the label it shows

- **Location:** `turbollm/web/src/components/Shell.tsx:322` (`aria-label={`Engine: ${engineState} — open Engines`}`), compared with `StateChip.tsx:4-10` (`LABELS`).
- **What the code does today:** the visible pill reads `Running` or `Stopped`, while a screen reader hears `Engine: running — open Engines`, the wire enum.
- **Why it looks wrong:** a control's name should match its visible label. With `reload_pending` the name would read the enum `reload_pending`, not `string:mgen.engine.reload_pending`, so the a11y and pseudo-locale checks of MGEN-C-036.9/.10 would fail on it unless it changes.
- **How to reproduce:** render `App` with any status and read the accessible name of the rail's Engines button.
- **Severity:** Low (accessibility).

### SB-9: The settings write accepts a backend this platform does not offer, which leaves media generation not configured with no way back once the choice is a read-only line

- **Location:**
  - `turbollm/src/config/settings-schema.ts:337-340` accepts `comfyui` or `forward` on every platform
  - `turbollm/src/media/backend/backend-switch.ts:22-28`: `selected()` is null for a name the platform lacks, so availability reads `not_configured`
- **What the code does today:** a `PATCH /api/v1/settings` with `mediaGeneration.backend: 'forward'` on a desktop daemon is saved. Every submission is then refused as not configured. Today the user can click the ComfyUI radio to recover. After MGEN-C-009.1 there is no control, and the backend line names ComfyUI while the stored value is `forward`.
- **Why it looks wrong:** the stored choice can name a backend the platform does not offer. The UI then misreports it and cannot correct it.
- **How to reproduce:** as the owner, `curl -X PATCH …/api/v1/settings -d '{"mediaGeneration":{"backend":"forward"}}'` on a desktop daemon. Then `GET /api/v1/media-generation/status` reads `not_configured`, and Settings shows the ComfyUI radio unselected.
- **Severity:** Low-Medium (needs an API write or an old client; the result is a dead feature until fixed by API).
