# Refactor proposals

Recorded while planning media-generation · web-typescript (`docs/dexter/media-generation-web-typescript-plan.md`). None of these is part of the feature diff. The small in-scope refactors are listed in that plan's section 7. "Blocks this feature?" is "no" for every entry: the new code reaches each area through an adapter.

## RP-1: Split `SettingsScreen` into per-category section components with their own form state

- **Where:** `turbollm/web/src/screens/SettingsScreen.tsx` (1913 lines; drafts `:160-420`, save `:291-360`, `ComfyUiSection` `:894-1000`).
- **Problem:** God component. It holds every category's drafts, dirty checks and save in one component, so one reason to change becomes many (code-quality: structure, one reason to change).
- **Evidence:** every new setting (this feature adds a section and a status block) edits the shared draft, dirty and save code paths. A missed `edited(...)` line silently drops a field from Save.
- **Proposal:** one component per category with its own `useSettingsDraft(slice)` hook. The page only routes between categories.
- **Safety net:** `SettingsScreen.test.tsx` plus a characterisation test per category saving exactly its fields.
- **Size and risk:** 1 large file; every settings feature depends on it.
- **Blocks this feature?** No (the new sections are separate components).

## RP-2: Counted GPU holders: move the rest of ComfyGuard's responsibilities out

- **Where:** `turbollm/src/engines/comfy-guard.ts:79-605`.
- **Problem:** One class owns the GPU hold, the prompt-cache save and restore, the reload policy (engine moved or removed, selected engine), the reverse `/free` gate and the lease. The plan adds counted holders (in scope). The remaining mixing stays.
- **Evidence:** 605 lines with five optional collaborators. The reload path alone spans `:278-387`.
- **Proposal:** `GpuHold` (holders, lease), `ReloadPolicy` (what to bring back), `PromptCacheKeeper` (save/restore), `ComfyFreeClient` (reverse gate), composed by a thin `ComfyGuard`.
- **Safety net:** `comfy-guard.test.ts`, `comfy-guard.swap.test.ts`, `model-router.comfy-reload.test.ts` unchanged.
- **Size and risk:** 1 file plus wiring in `boot.ts`; used by the router, lifecycle, auto-load, diagnostics and update scheduler.
- **Blocks this feature?** No.

## RP-3: Replace ComfyGuard setter injection with constructor ports

- **Where:** `turbollm/src/engines/comfy-guard.ts:137-159` (`setPoolStopper`, `setAutoTune`, `setSwapLock`, `setEngineLookup`, `setOnReloaded`); `boot.ts:289-292` and the later setter calls.
- **Problem:** Hidden, temporally coupled dependencies. Each is `null` until boot calls the setter, and every use is `?.` (code-quality: inject every boundary).
- **Evidence:** a guard built without a setter call silently skips pool stopping or the swap lock. A test or a new boot path that forgets one gets wrong behaviour with no error.
- **Proposal:** pass one `GuardPorts` object at construction. Break the router-guard cycle with a lazy port.
- **Safety net:** existing guard tests, plus a boot wiring test asserting every port is present.
- **Size and risk:** `comfy-guard.ts`, `boot.ts`, `model-router.ts`.
- **Blocks this feature?** No.

## RP-4: One gate-busy predicate for every remaining caller

- **Where:** `turbollm/src/api/diagnostics-routes.ts:239`, `:247`; `turbollm/src/boot.ts:890`; `turbollm/src/engines/auto-load.ts:50`; `turbollm/src/routines/execute.ts:98`; `turbollm/src/link/link-client.ts:294`. The refusal text "ComfyUI is rendering — model swap paused until its queue finishes." is duplicated at `turbollm/src/gateway/model-router.ts:668`, `:834`, `:851`, `:861`.
- **Problem:** The same rule (is the GPU held for ComfyUI?) is re-derived and worded per call site (one word per concept; no copy-paste).
- **Evidence:** the plan replaces the model-request sites with `ModelHold` (in scope). These callers would keep the old `isBlocked()` semantics, which ignore the queue's holder unless each is reviewed.
- **Proposal:** route every caller through `GpuHold.isHeld()` / `ModelHold`, with one shared refusal for the non-model callers (bench, engine update, routines).
- **Safety net:** each caller's existing test, plus one per caller with the queue holding.
- **Size and risk:** 6 files.
- **Blocks this feature?** No.

## RP-5: Make swallowed errors visible

- **Where:**
  - `turbollm/src/engines/comfy-guard.ts:492-496` (`restoreAfterReady` empty catch)
  - `turbollm/src/events/bus.ts:52-60` (`notifySafely`)
  - `turbollm/src/events/events-routes.ts:71` (`heartbeat` `.catch(() => {})`) and `:81-83`
  - `turbollm/src/services/engine-lifecycle.ts:218` (`.catch(() => {})`, see the plan's SB-1)
  - `turbollm/src/chat/attachment-janitor.ts:45-53` (parse failure → `[]`, the plan's SB-3)
- **Problem:** Swallowed failures (code-quality: errors).
- **Evidence:** a failed restart and a failed KV restore leave no log line; a malformed attachments row loses its files.
- **Proposal:** log each at warn with context, and fail closed where data is at stake.
- **Safety net:** a test per site asserting the log or behaviour.
- **Size and risk:** 5 files, small.
- **Blocks this feature?** No.

## RP-6: Process-wide event bus singleton

- **Where:** `turbollm/src/events/bus.ts:63-68` (`export const eventBus`, `emitInvalidation`); used from `comfy-guard.ts:31,170` and stores.
- **Problem:** Global mutable state reached through a module import, a hidden dependency.
- **Evidence:** tests that boot two daemons in one process (the link-pair harness) share one bus, so invalidations cross daemons.
- **Proposal:** construct the bus in boot and inject it (`Deps.events`). Keep `emitInvalidation` as a thin per-daemon adapter.
- **Safety net:** `bus.test.ts`, `events-routes.test.ts`, plus a two-daemon isolation test.
- **Size and risk:** every emitter.
- **Blocks this feature?** No. The media hub is injected per daemon from the start.

## RP-7: Split `ConversationStore`

- **Where:** `turbollm/src/chat/db.ts` (1710 lines: conversations, messages, folders, folder files, ext runs, memory, usage statistics, routines).
- **Problem:** God class.
- **Evidence:** every feature that stores anything chat-adjacent edits this class and its announcer map (`events/chat-store-announcer.ts`).
- **Proposal:** repositories per aggregate over one shared `SqlDb` handle and transaction helper. The media repository follows this shape from the start.
- **Safety net:** the existing `db.*.test.ts` suite.
- **Size and risk:** large; many callers.
- **Blocks this feature?** No.

## RP-8: `requiredCapability` as a table, with any-of support

- **Where:** `turbollm/src/auth.ts:781-840`.
- **Problem:** A long if-chain mapping a path to one capability. It cannot express "either of"; the plan adds one narrow any-of case for `/api/v1/events`.
- **Evidence:** every new surface edits the chain. Order matters (the `/api/v1/chat` versus `/api/v1/chat-agents` bug I4 is recorded in its comments).
- **Proposal:** an ordered route table `{ method, pattern, capabilities: AnyOf }` with tests generated from it.
- **Safety net:** the existing auth tests plus a table-driven test of every mapped path.
- **Size and risk:** 1 file; security-sensitive.
- **Blocks this feature?** No.

## RP-9: Module-level stream state in `live-events`

- **Where:** `turbollm/web/src/lib/live-events.ts:26` (`let streamOpen`), read by `pollWhileLive` and `liveEventsConnected`.
- **Problem:** Global mutable state (project rule dexter-no-module-let).
- **Evidence:** two React roots or tests in one module instance share the flag.
- **Proposal:** a small store (zustand or a context) owned by `useLiveInvalidation`.
- **Safety net:** `live-events.test.tsx`, `queries.status-cadence.test.tsx`.
- **Size and risk:** 1 file plus its readers.
- **Blocks this feature?** No.

## RP-10: Misleading `gatePath` documentation

- **Where:** `turbollm/src/config/config.ts:406-408` says "Absolute path to the ComfyUI `custom_nodes` dir"; `turbollm/src/api/lifecycle-routes.ts:95` stores `<custom_nodes>/turbollm_gate`.
- **Problem:** A comment that contradicts the code.
- **Evidence:** code deriving the ComfyUI root from it (SF-1) would go one level wrong. Uninstall deletes `gatePath` recursively, so a future writer that trusted the comment and stored `custom_nodes` would delete every custom node.
- **Proposal:** correct the comment, and add a typed accessor `comfyRootFromGatePath`.
- **Safety net:** a unit test of the accessor.
- **Size and risk:** trivial.
- **Blocks this feature?** No.

## RP-11: Redundant `blocked` field in the ComfyUI status

- **Where:** `turbollm/src/engines/comfy-guard.ts:69-70`, `:580-581`; `turbollm/src/contract/status.ts:268-269`.
- **Problem:** `blocked` is computed exactly as `held`; two names for one concept.
- **Evidence:** clients must guess which to read. The plan adds `holders`, which makes both derivable.
- **Proposal:** deprecate `blocked` in the status contract (keep it on the wire for older clients).
- **Safety net:** a status contract test.
- **Size and risk:** small; external clients may read it.
- **Blocks this feature?** No.

## RP-12: Environment read at module load

- **Where:** `turbollm/src/engines/comfy-guard.ts:57-60` (`TURBOLLM_COMFY_LEASE_MIN`); `turbollm/src/engines/auto-load.ts:52` (`TURBOLLM_ANDROID_SDK_SKIP_RESUME` read inside `runAutoLoad`).
- **Problem:** Hidden configuration dependencies outside the injected `ConfigStore` / boot options.
- **Evidence:** tests must mutate `process.env` before import.
- **Proposal:** pass both through boot options.
- **Safety net:** existing tests, adapted to pass options.
- **Size and risk:** small.
- **Blocks this feature?** No.

## RP-13: `Deps` as a service locator with optional members

- **Where:** `turbollm/src/deps.ts` (for example `comfy?: ComfyGuard` at `:80`), used as `d.comfy?.…` across routes.
- **Problem:** Hidden dependencies; every route reaches the whole graph, and optional members turn wiring errors into silent no-ops.
- **Evidence:** `d.comfy?.isBlocked()` reads "not blocked" when the guard is not wired.
- **Proposal:** route modules declare the narrow ports they need (as `AutoLoadDeps` already does, `auto-load.ts:19-40`).
- **Safety net:** per-route tests.
- **Size and risk:** large, incremental.
- **Blocks this feature?** No. The media routes take a narrow `MediaGeneration` port.

## RP-14: Shared mutable module state in the test daemon helper

- **Where:** `turbollm/src/test-support/test-daemon.ts:22` (`let telemetryBefore`).
- **Problem:** Module-level mutable state used to restore an env var across concurrent test daemons.
- **Evidence:** parallel test files in one process can restore the variable while another daemon runs.
- **Proposal:** a reference-counted helper object returned by a factory.
- **Safety net:** `test-daemon.test.ts`.
- **Size and risk:** small; test support only.
- **Blocks this feature?** No.

## RP-15: Split `ComfyGuard` (now about 720 lines) into a hold, a reload and a reverse-gate module

- **Where:** `turbollm/src/engines/comfy-guard.ts` (`acquire` / `unloadForHolders` cognitive complexity 34, `reload` 18 and 56 lines, `requestComfyUIFree` 16; the file was 605 lines before this feature and is over the 300-line budget either way).
- **Problem:** One class owns the counted holders, the leases, the unload with the prompt-cache save, the reload policy (paused load, deferred user load, suspended model, engine moved or removed), the reverse `/free` call and the setter-injected ports. The counted-holder refactor (plan 7.1) had to be added inside it.
- **Evidence:** biome `noExcessiveLinesPerFile`, `noExcessiveCognitiveComplexity` on `unloadForHolders`, `reload`, `requestComfyUIFree`; `restoreAfterReady` is a 500 ms polling loop with an empty `catch {}` (pre-existing).
- **Proposal:** `GpuHolders` (holders, leases, `whenFree`, `onChange`), `ModelReload` (the reload decision and start), `ReverseGate` (`/free`), wired through constructor ports (supersedes RP-3). Replace the readiness poll with `Manager.onStateChange` (added by this feature).
- **Safety net:** `comfy-guard.test.ts`, `comfy-guard.swap.test.ts`, `model-router.comfy-reload.test.ts`, `src/media/test/gpu-*.test.ts`.
- **Size and risk:** medium; behaviour-preserving.
- **Blocks this feature?** No.

## RP-16: Manager readiness and start settle by polling

- **Where:** `turbollm/src/engines/manager.ts` (`awaitNotStarting`, 200 ms `loadTiming.sleep` loop; static `loadGate` / `startsInFlight`).
- **Problem:** A start resolves up to 200 ms after the engine reports running, so anything chained on the start (the guard's reload end, `modelKeyReloading()`) lags the real state. The media queue phase had to follow `Manager.onStateChange` instead. The load gate is process-wide static state (also noted by the test author).
- **Proposal:** resolve starts from the readiness transition itself (a promise settled by the `state` setter), and make the load gate an injected instance.
- **Safety net:** `manager*.test.ts`, `model-router*.test.ts`, the GPU hold tests.
- **Size and risk:** medium.
- **Blocks this feature?** No.

## RP-17: The chat send route's handler

- **Where:** `turbollm/src/chat/chat-routes.ts` (the `POST /api/v1/conversations/:id/messages` handler, cognitive complexity 74, about 150 lines; the file is 1 780 lines with three `biome-ignore` suppressions flagged by `dexter-no-suppression-typescript`).
- **Problem:** Validation, upstream resolution, audio and vision refusals, persistence and the turn body live in one closure. The model hold (MGEN-C-031) had to be threaded through it as a `turnOn(upstream)` factory and a held branch.
- **Proposal:** a `SendTurn` service with `validate`, `resolveUpstream` (held or not), `persist` and `run` steps.
- **Safety net:** `chat-routes*.test.ts`, `gpu-model-hold.test.ts`.
- **Size and risk:** large.
- **Blocks this feature?** No.

## RP-18: `startEngine` / `restartEngine` complexity

- **Where:** `turbollm/src/services/engine-lifecycle.ts` (`startEngine` cognitive complexity 46, 63 lines).
- **Problem:** Validation, refusal mapping, side-model routing, the kill switch and three fire-and-forget load chains in one function; the hold (`heldOrLoad`) is the fourth concern added to it.
- **Proposal:** one `LoadRequest` decision (pure) plus one `runLoad(chain)` executor shared by start and restart.
- **Safety net:** `engine-lifecycle*.test.ts`, `lifecycle-routes.test.ts`, `link-routes.load.test.ts`, `gpu-start-paths.test.ts`.
- **Size and risk:** medium.
- **Blocks this feature?** No.

## RP-19: Test-author proposals carried over

- `comfy-guard.ts` reads `TURBOLLM_COMFY_LEASE_MIN` at module load (also RP-12): the lease test has to import the daemon after setting it. Proposal: read it in the constructor default.
- `manager.ts` static load gate (see RP-16).
- `chat-upstream.ts` answers 409 `model_not_loaded` while the GPU is held; the send route now holds plain text turns (MGEN-C-031), but `/continue`, regenerate, voice and image turns still refuse. Proposal: move the hold into `resolveChatUpstream` once RP-17 makes it awaitable.
- `chat-routes.ts` `restoreSetAside` (formerly `restoreUnproduced` inside `runGeneration`) swallows a failed undo with `catch { return false }` and logs nothing; proposal: log the error with the conversation and message IDs before ending the turn as before.
- `settings-schema.ts` PATCH accepts unknown fields silently; proposal: refuse them with `invalid_input`.
- `config.ts` writes its backup non-atomically (ast-grep `dexter-atomic-file-write` at `config.ts:884`, `:1125`); proposal: `writeFileAtomicSync`.
- `auth.ts` drops errors from key verification paths; proposal: log them with the key id.
- Pre-existing anti-patterns seen while working: `boot.ts` 1 300 lines with a 460-line `bootDaemon`; `auth.ts` 1 347 lines; `chat-store-announcer.ts` monkey-patches the store; `sqlite-adapter.ts` module-level `let androidOpenFn`; `MediaReferences.afterChatWrite` scans every unreferenced chat item after each chat write (fine at today's sizes, an index on `media_items(origin_kind, deleted_at)` would bound it); `config.ts` `normalize` complexity 145; `settings-schema.ts` 470 lines; `server.ts` `createApp` 68 lines and an unpiped file response (`server.ts:262`, ast-grep `dexter-stream-file-response`); `model-router.ts` 1 240 lines (`doLoad` complexity 39).

## RP-20: The rest of the chat-model hold (MGEN-C-031): voice, image and spoken turns, compact, routines

- **Where:** `turbollm/src/chat/chat-routes.ts`. Held since the third implementation pass: a plain text send (`POST .../messages`) and `POST .../continue` (Regenerate, Save & Resend, a plain continue) whose question carries no voice recording, both through `modelHold` / `turnUnlessHeld` / `heldTurn`; a held Regenerate or Save & Resend whose model does not come back shows what it set aside again (`restoreSetAside`, the same undo an engine refusal gets) before the `reload_failed` frame. Still refused with 409 `model_not_loaded` while the GPU is held: a send with images (`localEngineWithholdsVision`), with voice clips (`upstream.hearsAudio`), with a spoken reply (`prepareAudioReplyTurn`); a `/continue` whose question is a voice recording (`voiceRecordingRefusal`); `POST .../compact` (`chat-routes.ts` line ~1129); the voice turn's deferred title and memory call (`sideWorkCall`, skipped when the model is out); the agent-run title (`autoTitleFromConversation`); compaction's local summary (`chat-compaction.ts` ~512); Code sessions (`code/code-upstream.ts`, `code-routes.ts` ~710, ~1166); the external runs API (`ext/routes.runs.ts` ~285).
- **Problem:** MGEN-C-031 holds every request that needs the chat model during a swap or gate-only hold ("a chat turn or any other request"). The remaining paths decide a refusal from the real upstream (does it hear audio, see images, speak) before the turn's rows and files are written, and that upstream is not known until the hold ends. Holding them means deciding those refusals after the wait, when the stream is already open and the rows exist, so the refusal becomes an `error` frame and the written rows and files must be undone.
- **Evidence:** a voice-clip or image send made during a media render answers 409 `model_not_loaded` where the criterion asks for a held request; the parent's bound tests drive only plain text sends, so none fails. A held turn stopped during the wait (Stop) leaves its empty placeholder with `stats.aborted: false`, which the startup migration treats as unfinished (`UNFINISHED_REPLY`) rather than as stopped.
- **Proposal:** make upstream resolution awaitable (`await resolveHeldUpstream(d, model, signal)`, on `chat-hold.ts`), move the capability checks into the turn body as `error` frames that undo their rows and files (as `restoreSetAside` does for Regenerate), mark a placeholder stopped during the hold as aborted, and route compact, Code, the external runs API and the title calls through the same hold. Depends on RP-17.
- **Safety net:** `chat-routes*.test.ts`, `gpu-model-hold.test.ts`, the media-generation/api `/v1` hold tests; new characterisation tests for a held image send, a held voice send and a Stop during the hold.
- **Size and risk:** medium to large; touches the chat send path, Code sessions and the external runs API.
- **Blocks this feature?** Not the bound tests; MGEN-C-031 is incomplete until done.

- **Update (implementation rev 8, QA fix of adc48dc8):** done for every path listed above except routines. `chat/held-chat-model.ts` (`modelHold`, `afterChatHold`, `resolveChatUpstreamAfterHold`, `waitOutChatHold`) waits out the hold and then the manager's `whenModalitiesKnown`; image, voice-clip and spoken sends and a /continue on a voice question check their model after the wait (`sendRefusal`, `voiceRecordingRefusal`) and end with an `error` frame, removing the send's rows or restoring what /continue set aside (SPEC-FEEDBACK SF-19); chat compact, the voice title and memory calls, the agent-run title, Code session turns and compact and the External Chat API generate wait (SF-17 for their answer when the model does not come back). Still open: routines skip with `comfyui_busy` (SF-16); a held turn stopped during the wait still leaves its placeholder with `stats.aborted: false`; the held HTTP requests (compact, Code, External Chat API) stay open for the whole hold, which a proxy with an idle timeout may cut: a 202-and-follow shape for them would need the Code run manager and the external run manager to resolve their upstream after a wait (`resolveCodeUpstream` is synchronous).

## RP-21: `/api/v1/status.mediaGeneration` comes from a last-heard board

- **Where:** `turbollm/src/media/media-status.ts` (`MediaStatusBoard.known`), `turbollm/src/api/status-routes.ts`.
- **Problem:** `/api/v1/status` is synchronous and polled every few seconds, so its media part uses the availability last published on `mgen.availability` and, on a forwarding device, the host summary last read (null until the first full read). The first call starts a read and answers `starting`. No test covers this field.
- **Proposal:** have the backend switch and `ForwardLink` keep one brief-cached availability (MGEN-C-110), read by both the route and the board, and refresh the host summary on `media.added` / `media.deleted`.
- **Size and risk:** small.
- **Blocks this feature?** No.

## RP-22: Pre-existing findings in the web files this pass edited

- `web/src/lib/live-events.ts:27` module-level `let streamOpen` (ast-grep `dexter-no-module-let`); proposal: a small store (zustand, as `stores/ui`) the stream writes and `pollWhileLive` reads.
- `web/src/screens/SettingsScreen.tsx`: 1 900+ lines, `SettingsScreen` about 720 lines with cognitive complexity over the limit, `NumberField` sets state in an effect, two `eslint-disable` comments (`exhaustive-deps`), a raw `fetch` in the restart overlay (`dexter-web-network-in-lib`). This pass added only wiring there (category, test IDs, focus) and put the new UI in `web/src/media/*`. Proposal: one file per category pane, the draft/save machinery in a `useSettingsDrafts` hook, the restart poll in `lib/`.
- `web/src/components/Shell.tsx`: `NavRail` complexity and length over the limit; proposal: split the rail's badges into their own components.
- `web/src/screens/SettingsScreen.tsx` reads `?section=` from `window.location` during render (it has no router hook, and its tests render it without a router); proposal: take the category from `useSearchParams` once its tests render it in a router.

## RP-23: Missing test seams the MGEN-C-031 / MGEN-C-013.4 tests had to work around

- **Where:** `turbollm/src/chat/side-work.ts` (`VOICE_QUIET_MS`, `SideWorkQueue` built in `chat/chat-turns.ts:40` with no injectable timer or `quietMs`); `turbollm/src/media/queue/workflows.ts` and `media/media-boot.ts` (`MediaBootOptions` has `backends`, `clock`, `platform` but no workflows); `turbollm/src/engines/manager.ts:905-935` (the audio modality probe answers after `status()` already reports the model running); `turbollm/src/chat/chat-routes.ts` `sideWorkCall`, `autoTitle`, `extractMemoryFacts` (`catch { /* silently ignore */ }` swallows every failure, so a skipped call is invisible).
- **Problem:** hidden global timers and no injected clock (side work); no seam for the harness's workflows (checks.md flow:mgen-job-lifecycle needs "a workflow that ignores the negative prompt field"); a status that reads "running" before what the model takes is known; swallowed errors in the title and memory calls.
- **Evidence:** `gpu-model-hold-requests.test.ts` intercepts the global `setTimeout` for delays equal to `VOICE_QUIET_MS` to decide when a voice run went quiet; `jobs-lifecycle.test.ts` (MGEN-C-013.4) passes `media.workflows` through `test-support/media-daemon.ts`, a seam the daemon does not have yet; the hold tests wait for `status().model.audio` after `loadModel`, because a voice send made right after the load is refused `audio_unsupported` (a held voice turn released at the reload races the same probe).
- **Proposal:** inject the side-work queue's timer (or `quietMs`) through `ChatTurns`; add `workflows` to `MediaBootOptions` (test builds), used per mode in place of `defaultWorkflow`; have a held turn and `resolveChatUpstream` await the manager's modality answers (the "probes answered" promise that already exists) before deciding audio; log title and memory failures at debug level instead of swallowing them.
- **Safety net:** the tests named above; `chat/side-work.test.ts`, `manager.audio-input.test.ts`.
- **Size and risk:** small to medium; `chat-turns.ts`, `side-work.ts`, `media-boot.ts`, `workflows.ts`, `manager.ts`.
- **Blocks this feature?** The workflows seam blocks MGEN-C-013.4's test (it is red until the seam exists); the others no.
- **Update (implementation rev 8):** the workflows seam exists (`MediaBootOptions.workflows`, `workflowCatalogue`); a held turn and every held request now await `whenModalitiesKnown` (`chat/held-chat-model.ts`). Still open: the side-work timer injection and the swallowed title and memory failures.

## RP-24: Pre-existing findings in the files the rev 8 QA fix touched

- **Where:** `turbollm/src/code/code-routes.ts` (730 lines; `registerCodeRoutes` 473 lines; route handlers with cognitive complexity 20-55); `turbollm/src/ext/routes.runs.ts` (`registerExtRunRoutes` 141 lines, the generate handler complexity 69 and 99 lines; two `streamSSE` callbacks not wrapped in `holdOpen`, ast-grep `dexter-sse-hold-open` at the two `streamSSE` calls); `turbollm/src/chat/chat-routes.ts` (1 088 lines, three `biome-ignore`/suppression comments flagged by `dexter-no-suppression-typescript`, `body()` turns a malformed JSON body into `{}` with `catch { return {} }`); `turbollm/src/chat/side-work.ts` `runOne` (`catch {}` with a comment: a failed title or memory call leaves no trace); `turbollm/web/src/lib/mgen-stream.ts` `parseData` drops a malformed event silently; `turbollm/src/media/media-module.ts` constructor wiring 50 lines with a forward reference to `this.queue` inside `JobBook`'s `aheadOf`. `turbollm/web/src/lib/queries.ts` `useNetworkInfo`: its comment says the query is disabled by default, while `enabled` defaults to `true` (Settings' Network section and now the ComfyUI start fields read it).
- **Problem:** god files and god functions (one reason to change per type, short functions); swallowed errors (no swallowed errors); suppressions (no new suppressions, and the existing ones hide findings); streams not tied to the credential that admitted them (`holdOpen`).
- **Evidence:** every handler added to these files pushes them further over the size and complexity limits (this pass moved its new logic into `chat/held-chat-model.ts`, `localModelRefusal` and `modelRefusal` to keep the handlers' numbers where they were); a malformed chat body is answered as an empty one (for example `invalid_input: content required` rather than "malformed JSON"); a revoked External Chat API key keeps receiving a run's stream.
- **Proposal:** one module per route group with its handler bodies as named functions over a small request-parsing layer (chat: send, continue, compact, conversations; Code: sessions, compact/clear/resume, git; External Chat API: runs, chats); `body()` returns a result the routes answer as `invalid_input`; wrap the External Chat API streams in `holdOpen`; log side-work failures at debug level; give `MediaModule` a builder that wires the queue before the book.
- **Safety net:** the existing `chat-routes.*.test.ts`, `code-routes.*.test.ts`, `ext/routes.*.test.ts` suites; a characterisation test for a malformed JSON body on each route; a revoked-key test for the External Chat API stream.
- **Size and risk:** large; the three route files are the daemon's busiest, and the web UI, the Android app and external integrators depend on their answers.
- **Blocks this feature?** No.

## RP-25: `ChatScreen.tsx` is one 2 184-line component

- **Where:** `turbollm/web/src/screens/ChatScreen.tsx` (composer, `/` and `@` picker `:417-436`, send `:946-1135`, ready rule `:1266`, composer render `:2050-2135`); two lint suppression comments for hook dependencies.
- **Problem:** god component; network-free logic (command parsing, ready rule, picker) is mixed with rendering and effects, so it cannot be tested apart from the screen.
- **Evidence:** media-generation/chat needs the `/` list, a forced send and a new ready rule here; each would add to the same function.
- **Proposal:** split the composer (`ChatComposer` with `useComposerCommands`, `useSendMessage`) and the message list out of the screen; pure helpers for the ready rule and the picker. The chat plan does only the command hook (R5).
- **Safety net:** the `ChatScreen*.test.tsx` suite.
- **Size and risk:** large; the main screen of the app.
- **Blocks this feature?** No (R5 is enough).

## RP-26: `MessageBubble.tsx` holds every message kind in one file

- **Where:** `turbollm/web/src/screens/chat/MessageBubble.tsx` (1 252 lines: tool cards, streaming bubble, actions, variant switcher, empty and awaiting states).
- **Problem:** god file; the awaiting rule (`isAwaitingGeneration`, `:801-806`) reads an engine-wide flag, so a stopped held reply reads as generating (SB-5 in the chat plan).
- **Proposal:** one file per part kind (text, tool, generation), with the reply rendering its parts in order; the awaiting state read from the reply's own run.
- **Safety net:** `MessageBubble*.test.tsx`.
- **Size and risk:** medium.
- **Blocks this feature?** No; the chat plan puts generation parts in new files under `web/src/media/chat/`.

## RP-27: `runGenerationCore` is a 770-line function with a fixed upstream

- **Where:** `turbollm/src/chat/generation-core.ts` (`GenerationTurn.upstream` `:166`; the round loop; tool-call accumulation `:723-745`).
- **Problem:** god function; the upstream and request shaping are fixed for the whole turn, so a turn cannot continue on a model that was unloaded and loaded again; a streamed tool call with no `id` keeps an empty ID (SB-7 in the chat plan).
- **Proposal:** a round function over a per-round context (upstream, shaping, tools), the stream parser and the tool-call accumulator as their own modules; generate an ID for a call that has none.
- **Safety net:** `generation-core*.test.ts`, `chat-routes.generation.test.ts`, the routine and External Chat API run tests.
- **Size and risk:** large; every model turn goes through it.
- **Blocks this feature?** Partly: the chat plan's R1 (resume after parking) is the minimal slice of it.

## RP-28: Skill IDs are derived and written along three paths with no shared check, and import swallows errors

- **Where:** `turbollm/src/agents/agent-routes.ts` (`POST /api/v1/skills` `:65-82`, import, learn-folder `:84-140`), `turbollm/src/agents/skill-jobs.ts:43-53`, `turbollm/src/agents/skills.ts` (`SkillStore.write` `:140-145`, `importSkillsFromFolder` `:179-216`, `catch { return }` `:192`, `catch { /* skip */ }` `:198`).
- **Problem:** duplicated rules (each path calls `toSkillId` and checks, or not, on its own); swallowed read errors; a skipped built-in ID is counted nowhere (SB-6 in the chat plan).
- **Proposal:** `SkillStore.write` returns a refusal for an invalid, built-in or reserved ID and every path maps it; import returns `{ imported, skipped, refused: [{ id, reason }] }`.
- **Safety net:** `skills*.test.ts`, `agent-routes.skills*.test.ts`.
- **Size and risk:** small.
- **Blocks this feature?** The single check in `SkillStore.write` is in scope for MGCH-C-018; the rest is not.

## RP-29: The MGEN-C-115 test reference hook writes rows directly, not through the chat write

- **Where:** `turbollm/src/media/test-reference-hook.ts` (calls `repo.addRef` and `repo.copyRefs`).
- **Problem:** the parent's reference checks exercise a write path the release build does not have; once chat writes generation parts, the hook and the real path can drift.
- **Proposal:** after media-generation/chat lands, re-point the hook at the chat's `generation-parts-store.ts` (still test-only, MGEN-C-053.11), so the parent's checks run through the real write.
- **Safety net:** the parent's reference and delete tests (`media/test/*reference*`).
- **Size and risk:** small; test support only.
- **Blocks this feature?** No.

## RP-30: Tool approval text is hard-coded English

- **Where:** `turbollm/web/src/lib/tool-explain.ts` (`friendlyName`, `describeToolCall`), `turbollm/web/src/screens/chat/ToolApprovalBar.tsx`.
- **Problem:** user-facing strings not keyed, so a pseudo-locale check cannot cover the approval bar; MGCH-C-002.1 needs keyed text for the generate tools.
- **Proposal:** a keyed catalogue for tool descriptions; the chat plan keys only the generate tools.
- **Safety net:** `tool-explain.test.ts`.
- **Size and risk:** small to medium (many tools).
- **Blocks this feature?** No.

## RP-31: `mgen-stream.ts` ignores preview and model-wait events

- **Where:** `turbollm/web/src/lib/mgen-stream.ts` (`applyMgenEvent` updates status and followed jobs only).
- **Problem:** each new consumer must reread or subscribe again for `mgen.preview` and `mgen.model_wait`; the parent's status UI does not need them, the chat cards and waiting notice do.
- **Proposal:** the event applier writes per-job snapshots (state, progress, last preview) and the model wait state into the query cache; consumers read the cache.
- **Safety net:** `mgen-events.test.tsx`.
- **Size and risk:** small.
- **Blocks this feature?** No; the chat plan extends it.

## RP-32: Chat route error shapes differ from the media refusal shape

- **Where:** `turbollm/src/chat/chat-routes.ts` (`err()` gives `{error:{code,message}}`), `turbollm/src/media/api/failure.ts` (`failureBody` gives `{error:{category,code,reason,fields?,capability?}}`).
- **Problem:** a forced send answers with the media shape and every other send refusal with the chat shape, so one route has two error bodies, and clients branch on which key is present.
- **Proposal:** one refusal body for chat routes: `code` and `message` always, `category`, `fields` and `capability` when the refusal comes from media generation. `forcedResponse` in chat-routes.ts is the one place to change.
- **Safety net:** `src/chat/media/test/forced-refusals.test.ts`, `src/chat/*routes*.test.ts`.
- **Size and risk:** small code, medium client impact (web reads `error.message`).
- **Blocks this feature?** No.

## RP-33: `runGenerationCore` drops tool arguments it cannot parse without telling the model

- **Where:** `turbollm/src/chat/generation-core.ts`, the tool loop (`JSON.parse` of `tc.function.arguments` falls back to `{}`).
- **Problem:** a generate call whose arguments do not parse becomes a call with no prompt, refused `invalid_input` on `prompt`. The real cause (malformed JSON) is never named, so the model repeats the mistake.
- **Proposal:** a parse failure answers the call with a tool error naming the bad JSON, before policy and approval run.
- **Safety net:** `src/chat/generation-core*.test.ts`, `src/chat/media/test/tool-*.test.ts`.
- **Size and risk:** small.
- **Blocks this feature?** No.

## RP-34: The tool-call text parser holds back the last 29 characters of every delta

- **Where:** `turbollm/src/chat/` text tool-call parser (holds a tail as long as its longest opening tag, so a split tag is not shown).
- **Problem:** the text before a generate call reaches the reply slightly later than it is generated, and the hold length is a magic number tied to the tag list.
- **Proposal:** derive the hold from the tag list, and release the tail as soon as it cannot start a tag.
- **Safety net:** the parser's unit tests.
- **Size and risk:** small.
- **Blocks this feature?** No.

## RP-35: Telemetry, skill and distiller paths swallow errors

- **Where:** `turbollm/src/telemetry/*`, `turbollm/src/agents/skill-jobs.ts`, the distiller (`catch` blocks that log and keep going, or that only report `e.message`).
- **Problem:** a failure shows up as a missing result, not as an error, so a broken path stays hidden in tests.
- **Proposal:** each catch either handles a named, expected error or rethrows; the job's failure carries the cause.
- **Safety net:** `agent-routes.skills*.test.ts`, telemetry tests.
- **Size and risk:** small to medium.
- **Blocks this feature?** No.

## RP-36: Check-then-act on the chat slot and on stored request keys

- **Where:** `turbollm/src/chat/chat-routes.ts` (`chatTurns.held` read, then later `claim`), `turbollm/src/chat/media/forced-routes.ts` (`once`: an in-memory map of sends under way, then a stored-key lookup).
- **Problem:** both are correct only because the checks and the writes run on one event loop with no await between them. An await added between check and act (for example, an async attachment save moved earlier) would let two sends race.
- **Proposal:** one claim primitive per key that registers synchronously and returns the existing claim; the stored-key lookup is the fallback after a restart. A unique index on the stored request key would make the database enforce it.
- **Safety net:** `src/chat/media/test/forced-request-key.test.ts`, the chat in-flight tests.
- **Size and risk:** small.
- **Blocks this feature?** No.

## RP-37: Legacy size and complexity in the files this feature touched

- **Where:** `turbollm/src/chat/chat-routes.ts` (1 115 counted lines against 1 087 on the base; the route registrar is 505 lines (base 507); the send handler has complexity 49 and 72 lines (base 59 and 74), the continue handler 57 and 63 (base 60 and 63), the conversation read 53, the stream route 69, all over the limits on the base), `turbollm/src/chat/generation-core.ts` (`runGenerationCore` complexity 255), `turbollm/src/chat/db.ts` (1 069 lines), `turbollm/src/tools/execute-with-approval.ts` (complexity 51), `turbollm/src/tools/tool-registry.ts` (`buildToolDefinitions` 22, `executeTool` 69), `turbollm/src/server.ts` (`createServer` 69 lines).
- **Problem:** all of these were over the quality limits before this feature. This feature added only delegating lines: 28 counted lines in chat-routes.ts (its media calls, plus `sendReplyMode` and `regeneratedVariantGroup`, extracted so the send and continue handlers did not grow; the file itself still did, and only the split below brings it back), the parking hand-off in generation-core.ts (in `tool-parking.ts`), and the forced and media modules under `src/chat/media/`.
- **Proposal:** split chat-routes.ts by route (send, continue, stream, branch, export) and extract the tool loop of `runGenerationCore` into its own module with the parking step (RP-27).
- **Safety net:** `src/chat/**/*.test.ts`.
- **Size and risk:** large.
- **Blocks this feature?** No.

## RP-38: The forced-send key map is module state keyed by Deps

- **Where:** `turbollm/src/chat/media/forced-routes.ts` (`underWay`, a module-level `WeakMap<Deps, Map<…>>`).
- **Problem:** the map is per daemon only because it is keyed by `Deps`. It is still a hidden module singleton, not part of the wiring.
- **Proposal:** move it into `ChatTurns`, or into a small `ForcedSends` object on `Deps`, next to the other per-chat in-flight state.
- **Safety net:** `forced-request-key.test.ts`.
- **Size and risk:** small.
## RP-45: ChatScreen swallows failures with empty or comment-only catches

- **Where:** `turbollm/web/src/screens/ChatScreen.tsx` (`catch { /* non-fatal — proceed without memory */ }` around `listMemoryFacts` and `fetchSysInfo` in the agent build and the send path; bare `catch {}` blocks in the reasoning/thinking-budget storage readers and the file-attach reader).
- **Problem:** a failure leaves no trace (no log, no toast), so a broken memory or hardware read is invisible; the ast-grep rule `no empty catch` would flag each if the file were new.
- **Proposal:** a small `optionalRead(fn, label)` helper in `lib/` that logs with `console.warn` and returns `undefined`; the storage readers return a typed default after logging once.
- **Safety net:** `ChatScreen*.test.tsx`, `agent-conversation.test.ts`.
- **Size and risk:** small.
- **Blocks this feature?** No.

## RP-46: `sendMessage` takes 14 positional parameters

- **Where:** `turbollm/web/src/lib/chat-api.ts:180` (`sendMessage`), and its callers in `lib/chat-session.ts`.
- **Problem:** positional optionals (`images`, `textAttachmentNames`, voice flags, requestKey, ...) are easy to misorder and every new field touches every caller; the chat's forced send needed a separate function (`lib/mgch-api.ts` `sendForcedMessage`) partly for this reason.
- **Proposal:** one `SendMessageRequest` object; `sendForcedMessage` becomes the same call with `output` set.
- **Safety net:** `chat-api*.test.ts`, `chat-session*.test.ts`.
- **Size and risk:** small to medium (mechanical).
- **Blocks this feature?** No.

## RP-47: MessageBubble's user-facing text is hard-coded English

- **Where:** `turbollm/web/src/screens/chat/MessageBubble.tsx` (action titles, "Save & Resend", the empty-reply text, tool-call labels); `ToolApprovalBar.tsx` buttons ("Deny", "Allow once", ...). This pass keyed only the generate-tool approval summary (`media/chat/tool-approval.ts`).
- **Problem:** a pseudo-locale check cannot cover the chat bubble; follows RP-30.
- **Proposal:** a chat string catalogue next to `media/chat/mgch-strings.ts`, read through the same `useMgenText` fallback.
- **Safety net:** `MessageBubble*.test.tsx`, `ToolApprovalBar*.test.tsx`.
- **Size and risk:** medium (many strings).
- **Blocks this feature?** No.

## RP-48: ChatSession's frame handling is one long if/else chain

- **Where:** `turbollm/web/src/lib/chat-session.ts` (the stream loop; Biome cognitive complexity 75, 75 lines; the file is over 300 lines).
- **Problem:** each new frame (this pass added the generation frames through `isGenerationFrame` / `withGenerationFrame` in `lib/live-generation.ts`) grows the chain; ordering between branches matters silently.
- **Proposal:** a frame reducer table `Record<event, (live, data) => LiveState>` in its own module, like `live-generation.ts`; the session keeps transport and lifecycle only.
- **Safety net:** `chat-session*.test.ts`, `live-timeline.test.ts`, the mgch reply tests.
- **Size and risk:** medium.
- **Blocks this feature?** No.

## RP-49: `live-events.ts` keeps the stream state in a module-level `let`

- **Where:** `turbollm/web/src/lib/live-events.ts:27` (`let streamOpen = false`, read by `liveEventsConnected()`).
- **Problem:** module state outlives a render tree (tests, a remount) and is invisible to React; the chat's job card polling (`media/chat/useJobCard.ts`) depends on it to decide whether to poll.
- **Proposal:** keep the flag in a tiny store (`useSyncExternalStore`) owned by the live-events provider, reset on unmount.
- **Safety net:** `live-events*.test.ts`, `mgen-events.test.tsx`, `card-reopen.test.tsx`.
- **Size and risk:** small.
- **Blocks this feature?** No.

## RP-50: `mgen-stream.ts` `parseData` swallows malformed frames

- **Where:** `turbollm/web/src/lib/mgen-stream.ts` (`parseData`, `catch { return null }`).
- **Problem:** a malformed parent event is dropped without a trace, so a daemon/web contract drift shows only as a card that stops moving.
- **Proposal:** log once per event type with `console.warn` (the frame name and the parse error), then drop.
- **Safety net:** `mgen-events.test.tsx`.
- **Size and risk:** small.
- **Blocks this feature?** No.

## RP-51: ChatScreen and SettingsScreen carry suppressions, effect-dependency drift and a network call in a screen

- **Where:** `turbollm/web/src/screens/ChatScreen.tsx` (six `eslint-disable-next-line react-hooks/exhaustive-deps` at lines 292, 461, 625, 662, 949, 1529; one 1096-line component, cognitive complexity 209; `send` alone 97); `turbollm/web/src/screens/SettingsScreen.tsx` (suppressions at 292 and 1696; a raw `fetch('/api/v1/status')` in the restart overlay at 1709; 959 lines).
- **Problem:** suppressed dependency lists hide stale closures; the screen-level fetch bypasses `lib/` clients (the profile's network-in-lib rule). This pass kept new logic out of ChatScreen (`useComposerCommands`, `useForcedSend`, `useGenerationPanel`, `ComposerSuggestions`, `GenerationPanel`) and removed the old picker's effect, but the rest remains.
- **Proposal:** extract `useConversationCreation` (the creation block in `send`, which the panel in a new chat also needs: SF-38), `useComposerAttachments`, and `useReasoningPrefs`; move the restart poll into `lib/api.ts`.
- **Safety net:** `ChatScreen*.test.tsx`, `SettingsScreen*.test.tsx`, the mgch composer tests.
- **Size and risk:** large; do in steps.
- **Blocks this feature?** No.

## RP-52: MessageBubble reads refs and the clock during render and resets state in an effect

- **Where:** `turbollm/web/src/screens/chat/MessageBubble.tsx` (`useElapsed` reads `start.current` and `Date.now()` during render, lines 446-449; `useLayoutEffect` sets the edit draft with a suppression at 886-889; index keys at 282, 611, 678, 1030, 1038, 1043, 1165; floating promises at 1243, 1254).
- **Problem:** React Compiler rules (`react-hooks/refs`, `purity`, `set-state-in-effect`) flag each; index keys remount the wrong rows when a timeline block is inserted, which generation blocks now do.
- **Proposal:** elapsed time from a ticking state set in the interval; the edit draft seeded by keying the editor on the message id; stable block ids from the timeline.
- **Safety net:** `MessageBubble*.test.tsx`, the mgch reply tests.
- **Size and risk:** small to medium.
- **Blocks this feature?** No.

## RP-53: `chatSseEvents` is one function with cognitive complexity 52

- **Where:** `turbollm/web/src/lib/chat-api.ts:286` (now exported for `lib/mgch-api.ts`).
- **Problem:** reconnect, replay, parsing and error mapping in one generator; the forced send reuses it whole.
- **Proposal:** split into a line reader, a frame parser and the reconnect policy.
- **Safety net:** `chat-api*.test.ts`, `chat-session*.test.ts`.
- **Size and risk:** medium.

# Raised by media-generation/workflows

The RP numbers in this section are counted on their own: they come from the workflows build and overlap the numbers above. Refer to them as workflows RP-NN.

## RP-32: Split the download manager, inject its HTTP client, and stop swallowing its errors

- **Where:** `turbollm/src/downloads/downloads.ts` (1 665 lines): `DownloadManager` `:191-1330`; module-level mutable test seam `let downloadGet` and `setDownloadGetForTests` `:122-128`; swallowed errors in `settle` `:225-233` (observer errors dropped), `flushRescan` `:1168-1176` (rescan failure dropped), `assertDisk` `:765-770` (an unreadable free space skips the check, SB-9), `dropPart`'s later cleanup `:736-743`.
- **Problem:** one class owns HF expansion, queueing, concurrency, the disk guard, resume and validator checks, checksum, provenance, the library rescan and persistence (one reason to change becomes many); the HTTP client is global mutable state; failures are swallowed with no log (code-quality: structure, no hidden global state, no swallowed errors).
- **Evidence:** media-generation/workflows needs a second destination root, per-row options, failure codes and a new disk rule (workflows plan R1); each lands in the same 1 300-line class next to HF-specific rules. A test that forgets to reset `setDownloadGetForTests` leaks its fake into later tests in the same process. A failing rescan or observer leaves no trace.
- **Proposal:** `DownloadQueue` (rows, concurrency, persistence), `FileTransfer` (one ranged, validated, checksummed transfer with an injected `DownloadGet`), `DiskGuard` (the start-guard rule over a `FreeSpace` port), `HfExpansion` (repo to files) and `Provenance`; the manager composes them. Errors are logged at the boundary.
- **Safety net:** the existing download manager and `http-get` test files, plus characterisation tests for restore-as-paused, the 416 path and the `file_changed` path before any move.
- **Size and risk:** one file and its eight test files; onboarding, Discover, Import from URL, the Turbo Link downloads façade and media-generation/workflows depend on it.
- **Blocks this feature?** No: the workflows plan's R1 adds the few seams it needs under tests.

## RP-33: Untyped ComfyUI client errors, so every refusal reads as "unreachable"

- **Where:** `turbollm/src/media/backend/comfyui/comfyui-client.ts:49`, `:92` (any non-2xx answer becomes a plain `Error` with text), `turbollm/src/media/queue/job-runner.ts:42-44` (every rejection of `accept` fails the job as `backend_unreachable`).
- **Problem:** the client loses the difference between "ComfyUI did not answer" and "ComfyUI answered and refused" (code-quality: errors handled exactly as the spec's failure behaviour). The design side of SB-11 in the workflows plan.
- **Evidence:** a `/prompt` validation refusal ends the job with the reason "ComfyUI cannot be reached at the configured address", and the uploaded input is left behind (SB-11).
- **Proposal:** `ComfyUnreachable` (network, deadline) and `ComfyRefused` (status, ComfyUI's error type, node IDs without values) from the client; the backend maps them to `backend_unreachable` and `backend_failed` and removes an upload when the prompt never ran.
- **Safety net:** the parent's comfy-stub progress and jobs tests, plus a new test with comfy-stub refusing `/prompt`.
- **Size and risk:** small; the ComfyUI backend only.
- **Blocks this feature?** No.

## RP-34: Remove the legacy workflow override once the parent's test no longer needs it

- **Where:** `turbollm/src/media/queue/workflows.ts` (`GivenWorkflow`, `workflowCatalogue`), `turbollm/src/media/backend/comfyui/comfyui-graph.ts` (a graph built in code with a fixed checkpoint name `v1-5-pruned-emaonly.safetensors`), `MediaBootOptions.workflows` in `turbollm/src/media/media-boot.ts:25-26`.
- **Problem:** after media-generation/workflows these exist only so the parent's MGEN-C-013.4 test can give a workflow by field list; two ways to describe a workflow and two graph builders remain (code-quality: one source of truth, no dead code).
- **Evidence:** a test-only path in production wiring; a future change to resolution has to be made twice or the legacy path silently diverges.
- **Proposal:** the parent's MGEN-C-013.4 test uses a manifest workflow that leaves negative prompt unmapped, through the workflows manifest seam; then delete the override, the field-list resolution and `comfyui-graph.ts`.
- **Safety net:** the MGEN-C-013.4 test moved to the manifest seam first.
- **Size and risk:** small; test-support and the media boot.
- **Blocks this feature?** No.

## RP-35: Availability is pulled by readers, never watched

- **Where:** `turbollm/src/media/media-jobs.ts:31-43`, `turbollm/src/media/media-status.ts:37-47`, `turbollm/web/src/lib/mgen-queries.ts:12-20`.
- **Problem:** the availability every consumer shows depends on which client happened to read last; a change no one reads is never published (code-quality: one source of truth, explicit concurrency). The design side of SB-8 in the workflows plan.
- **Evidence:** SB-8; the parent's MGEN-C-004.2 passes only through the daemon's own launcher path.
- **Proposal:** one daemon-side availability watcher (the workflows plan's `availability-watch.ts`) owns the state; reads return its last value; `mgen.availability` is published from one place.
- **Safety net:** the parent's autostart and availability vector tests, and the status panel web test.
- **Size and risk:** small to medium; the status board, the chip and the chat setup card read it.
- **Blocks this feature?** No; the workflows plan adds the watcher, and moving every reader onto it is the rest.

## RP-36: The download seam cannot be restored, so a test double only resets it to the real client

- **Where:** `turbollm/src/downloads/downloads.ts:122-128` (`setDownloadGetForTests` returns nothing), `turbollm/src/media/workflows/test/test-support/model-host.ts:45-50` (stop resets to `httpGet`).
- **Problem:** a nested or overlapping double (ModelHost inside a test that already faked the download client) silently replaces the outer one on stop; the seam is hidden module state (code-quality: no hidden global state, deterministic tests).
- **Evidence:** the workflows tests start one ModelHost per test and depend on nothing else having set the seam; two hosts in one test would leave the second's routing undone wrongly.
- **Proposal:** `setDownloadGetForTests` returns the previous function (or a restore callback), and ModelHost restores what it replaced; better, RP-32's injected `DownloadGet` removes the module state.
- **Safety net:** the download manager and http-get test files; the workflows download tests.
- **Size and risk:** tiny; test seams only.
- **Blocks this feature?** No.

## RP-37: The remote-access test caller hides its ingress constants and takes only string bodies

- **Where:** `turbollm/src/media/test/test-support/store-access.ts:22-23` (`INGRESS_PORT`, `TUNNEL_HOST` not exported), `:62` (`body?: string`).
- **Problem:** a multipart import through a remote credential needs a cast (`body: formData as never`), and a second caller cannot reuse the ingress address without copying the literals (code-quality: one source of truth, types that say what is accepted).
- **Evidence:** the workflows access tests (MGWF-C-070) send `FormData` through `IngressCaller.response` with a cast.
- **Proposal:** type the body as `BodyInit`; export the two constants or a `remoteIngress()` descriptor.
- **Safety net:** the parent's store-access and remote-access tests.
- **Size and risk:** tiny; test-support only.
- **Blocks this feature?** No.

## RP-38: `finish()` renames over whatever already holds the destination name

- **Where:** `turbollm/src/downloads/downloads.ts:1148` (`renameSync(part, dest)` after verification).
- **Problem:** a file the user placed under the same name while the download ran is overwritten without a check (code-quality: never destroy user data implicitly). The design side of SB-12.
- **Evidence:** SB-12; `turbollm/src/downloads/downloads.disk-rule.test.ts` (SB-12 case).
- **Proposal:** finish with an exclusive link (`linkSync` then unlink the part, or `copyFile` with `COPYFILE_EXCL`) and fail the row with a named code when the name is taken; the media path reports it as present.
- **Safety net:** the download manager finish and checksum tests.
- **Size and risk:** small; all download callers (chat models, media models).
- **Blocks this feature?** No; SB-12's fix is this change.

## RP-39: The Downloads panel hard-codes English, telemetry and per-row rules in one 550-line view

- **Where:** `turbollm/web/src/screens/models/DownloadsPanel.tsx` (whole file; `track(...)` calls at `:157`, `:161`, `:196` and in every row button; literal English at `:303-335`, `:420-470`, `:512-525`; `canPause`/`canResume`/`canDiscard` computed inside `DownloadRow`).
- **Problem:** presentation, permission rules and telemetry side effects live in one component (code-quality: presentation renders state and forwards intent; every outbound effect behind an injected boundary); row actions are decided by origin only, with no notion of who may act on a row; every text is an English literal; the rows carry no test IDs the specs name (`downloads.panel`, `downloads.item`).
- **Evidence:** SF-31: a media model row shows Pause, Cancel and Discard to a browser without `config:write` (checked in a probe for this target: a `remote_with_media` credential sees `Pause | Cancel` on `mgwf_t2v_1b.safetensors`); "Pause all" and "Cancel all" act on media rows too. A translation of the panel is impossible without editing the view.
- **Proposal:** a pure `downloadRowActions(row, viewer)` deciding the offered actions (origin, row group, viewer capabilities), a strings catalogue for the panel's text, `track` injected through a prop or context, and the spec's test IDs on the panel and rows.
- **Safety net:** `DownloadsPanel.test.tsx` and `ModelsScreen.fleet.test.tsx` as they are, plus characterisation tests of today's per-status controls for local and remote rows.
- **Size and risk:** one file plus tests; Models > Discover and the fleet view depend on it.
- **Blocks this feature?** No; SF-31's read-only media rows can be added as a row rule, but the panel test IDs are needed (MGWF-C-023.2).

## RP-40: The web fake daemons cannot tell the page what its credential may do

- **Where:** `turbollm/web/src/test/mgen-fake-daemon.ts:270-283` (`mediaAllowed`, `configAllowed`, 403 on `/api/v1/status`, `/api/v1/settings`), `turbollm/web/src/test/mgwf-fake-daemon.ts:51-52` (`mayRead`, `mayWrite`).
- **Problem:** the fakes refuse by credential but expose no route the UI can read its own grant from, so a read-only UI (SF-35) can only infer it from refusals of unrelated routes (a hidden dependency between screens and the test double).
- **Evidence:** the SF-35 web test runs as `remote_with_media`; whatever the implementer chooses to learn the grant from (a capabilities field, a whoami route, a 403 probe) must also be added to the shared fake or the test cannot pass.
- **Proposal:** the daemon's credential self-description (which capabilities this request holds) as one read the web UI uses everywhere, served by the fakes from their `credential` option.
- **Safety net:** the parent's remote-browser tests (`mgen-events.test.tsx`, `SettingsScreen.media-generation.test.tsx`).
- **Size and risk:** small; shared test support and one daemon route.
- **Blocks this feature?** No, but the SF-35 test needs the implementer's choice mirrored in the shared fake.

## RP-41: The workflows test world changes process-wide state and cannot start ComfyUI

- **Where:** `turbollm/src/media/workflows/test/test-support/workflow-world.ts:173-205` (sets `process.env[TELEMETRY_ENV]` per world, restored only on stop; forces `startCommand: ''`); `reboot()` after `stop()` boots silently while the stub stays stopped.
- **Problem:** hidden global state in a test helper, and a missing option that makes one scenario untestable (code-quality: no hidden global state, test seams for every boundary).
- **Evidence:** two worlds in one process would share the telemetry setting; MGWF-C-005.5's "ComfyUI stopped across restart" step (vector ve-008) is skipped because a stopped ComfyUI can never be started.
- **Proposal:** pass the telemetry sink through boot options; add a `startCommand` option pointing at a launcher that starts the comfy-stub; make `reboot` start the stub or fail loudly.
- **Safety net:** the workflows defaults and readiness tests.
- **Size and risk:** tiny; test-support only.
- **Blocks this feature?** No.

## RP-42: Test-support event and stub plumbing that busy-waits or loses errors

- **Where:** `turbollm/src/media/test/test-support/comfy-stub.ts:205-212` (`waitForPrompts` spins on `setImmediate`), `:157-161` (a handler error becomes a 500 with no record in `requests`); `turbollm/src/media/test/test-support/event-log.ts:662-664` (`pump` rethrows inside a `void` promise: an unhandled rejection); `turbollm/src/media/test/test-support/store-access.ts` `StreamedEvents` constructor (same rethrow); `turbollm/src/media/test/test-support/contract-client.ts` (`JobRecord.workflow` has no `id`, `MediaFailure.fields` has no `code`/`params`).
- **Problem:** busy waiting, errors that surface as unrelated crashes, and contract types behind the spec (code-quality: no swallowed errors, explicit concurrency, types that say the truth).
- **Evidence:** the workflows tests cast around the old types; a stub handler failure shows only as a 500 to the daemon.
- **Proposal:** resolve waiters from the request handler; record handler errors; settle the pump promise into the waiters' rejection; update the contract-client types to the workflows contract.
- **Safety net:** the parent's comfy-stub and jobs tests.
- **Size and risk:** small; shared media test-support used by every media test.
- **Blocks this feature?** No.

## RP-43: `flushRescan` drops a failed library rescan without a trace

- **Where:** `turbollm/src/downloads/downloads.ts:1168-1176`.
- **Problem:** a swallowed error ("best-effort") with no log (code-quality: no swallowed errors). Covered in part by RP-32; recorded separately because it is a one-line fix.
- **Evidence:** a chat model that never appears after its download leaves no clue.
- **Proposal:** log the failure with the download ID at warn level.
- **Safety net:** the download manager finish tests.
- **Size and risk:** tiny.
- **Blocks this feature?** No.

## RP-44: Download tests sized from the real disk and reaching into private methods

- **Where:** `turbollm/src/downloads/downloads.enqueue.test.ts` (files sized as a fraction of real `statfs` free space; casts into the private `assertDisk`), the remaining cases of `turbollm/src/downloads/downloads.scale.test.ts`.
- **Problem:** tests depend on the machine's free space and on private internals (code-quality: deterministic tests, test through the public seam).
- **Evidence:** a disk filling or freeing during a run changes the outcome; the workflows disk-rule tests needed a `DiskSpace` patch of `node:fs` to be exact.
- **Proposal:** RP-32's `FreeSpace` port; move these cases onto it and the public `enqueue` API.
- **Safety net:** the cases themselves, run against the port before the move.
- **Size and risk:** two test files.
- **Blocks this feature?** No.

## RP-45: `DownloadsPanel.tsx` is over every size and complexity budget

- **Where:** `turbollm/web/src/screens/models/DownloadsPanel.tsx` (560 lines; `DownloadsPanel` 138 lines, cognitive complexity 24; `DownloadRow` 58 lines, complexity 28; five `forEach` callbacks that return a value).
- **Problem:** code-quality budgets (300 lines a file, 50 a function, complexity 15); all pre-existing. The workflows change added one `locked` flag (media model rows without configuration access, SF-31) and two test IDs.
- **Proposal:** split the bulk actions, the cancel confirmation and `DownloadRow`'s action set into their own modules; derive the row's available actions in one pure function (`rowActions(row, origin, locked)`) and test it directly.
- **Safety net:** `DownloadsPanel.test.tsx`, `WorkflowsSection.downloads.test.tsx`.
- **Size and risk:** medium; UI only.
- **Blocks this feature?** No.

## RP-46: Configuration access is inferred from the settings read

- **Where:** `turbollm/web/src/lib/config-access.ts`, used by the Workflows section and the Downloads panel.
- **Problem:** the page has no capability read of its own credential, so "may write configuration" is inferred from whether `GET /api/v1/settings` succeeded (a refusal of any kind reads as no access).
- **Proposal:** a small `GET /api/v1/auth/whoami` (or the capability list on the existing session read) the page reads once; `useConfigAccess` then reads it.
- **Safety net:** the SF-31/SF-35 web tests.
- **Size and risk:** small, daemon and web.
- **Blocks this feature?** No.

## RP-47: R1 landed inside the 1 700-line download manager

- **Where:** `turbollm/src/downloads/downloads.ts` (`enqueueGroup`, `assertDisk`/`unwrittenOnVolume`, `failureOf`, the source-change restart in `run()`, the SB-12 check in `finish()`).
- **Problem:** the plan's R1 asked for these under RP-32's split; they were added to the one class (file and `run()` far over the budgets, pre-existing). `run()` now restarts itself recursively for a media row whose source changed, and the short-body rule differs by `group` (a media row keeps its prefix, a chat row drops it).
- **Proposal:** RP-32's split (transfer, queue, disk guard as a `FreeSpace` port, persistence); give the per-row options one `RowPolicy` object (`keepPrefixOnShortBody`, `onSourceChange`, `rescan`) instead of reading `group`; turn the restart into a loop in the transfer step.
- **Safety net:** `downloads*.test.ts`, `mgwf-downloads`, `mgwf-download-recovery`, `mgwf-disk-guard`.
- **Size and risk:** medium; the download manager is shared by chat model downloads.
- **Blocks this feature?** No.

## RP-48: Model download events paced with wall-clock timers

- **Where:** `turbollm/src/media/workflows/model-downloads.ts` (`setInterval` ticker, `setTimeout` flush, `Date.now()` pacing).
- **Problem:** the media module injects a `MediaClock` elsewhere; these timers cannot be driven by a test clock, so the once-a-second rule is only testable in real time.
- **Proposal:** take the clock (and a scheduler) through `ModelDownloadsDeps`.
- **Safety net:** `mgwf-download-progress.test.ts`.
- **Size and risk:** small.

# Raised by media-generation/chat (continued)

These continue the chat numbering from the first part of this file.

## RP-54: `ChatMediaPort.chatReferencesMedia` runs SQL against the chat database inside the media port

- **Where:** `turbollm/src/chat/media/chat-media-port.ts` (`chatReferencesMedia`, a `JOIN` of `media_refs` and `messages` through `d.db.handle`).
- **Problem:** the port is the chat's door to the parent's media module; a raw query over the chat's own tables in it mixes two boundaries and bypasses the repository layer (`media-repository`, `db`), so a schema change to either table has to find this string.
- **Evidence:** the only query in the port; the same reference rows are written through `media.store.repo.addRef`.
- **Proposal:** a `referencesMediaInConversation(mediaId, convId)` read on the media repository (or the chat db), called by the port.
- **Safety net:** `src/chat/media/test/tool-input-reference.test.ts`, `vectors-input-reference.test.ts`.
- **Size and risk:** two files; small.
- **Blocks this feature?** No.

## RP-55: `usePanelForm` holds form values, the send lifecycle and file reading in one hook

- **Where:** `turbollm/web/src/media/chat/usePanelForm.ts` (values and Advanced state, the `SendState` of the last Generate, refusal-to-field mapping, `readImageFile` with `FileReader`).
- **Problem:** one hook with three reasons to change (form rules, send outcome handling, browser file access); the `FileReader` side effect is not behind an injected boundary, so the panel tests need real files for an input image.
- **Evidence:** the hook returns eleven members; refusal mapping (`REFUSED_FIELD`) and range text formatting sit beside the file reader.
- **Proposal:** `usePanelSend` (send state, refusal mapping) and a `readImageFile` in `lib/` passed in; `usePanelForm` keeps values and checks.
- **Safety net:** `web/src/media/chat/panel-*.test.tsx`.
- **Size and risk:** three files under `media/chat/`; nothing outside the panel depends on them.
- **Blocks this feature?** No.

## RP-56: The chat generate tools' type aliases sit between imports in `generate-tools.ts`

- **Where:** `turbollm/src/chat/media/generate-tools.ts` (`type TurnToolCall` and `type TurnToolOutcome` declared between import statements).
- **Problem:** the file no longer reads top-down (imports, then declarations); an import sorter would move them and split the block.
- **Evidence:** lines 7 to 10.
- **Proposal:** export `TurnToolCall` and `TurnToolOutcome` from `tools/turn-tool.ts` and import them.
- **Safety net:** `npm run typecheck`, `src/chat/media/test/tool-*.test.ts`.
- **Size and risk:** two files; none.
- **Blocks this feature?** No.

## RP-57: `agent-routes.ts` types its context as `any` behind a suppression, and runs learn-folder fire and forget

- **Where:** `turbollm/src/agents/agent-routes.ts` (`err(c: any, ...)` behind `eslint-disable-next-line @typescript-eslint/no-explicit-any` at line 16; `void (async () => { ... })()` in `POST /api/v1/skills/learn-folder`; that closure has cognitive complexity 75 and the registrar 97 lines).
- **Problem:** a suppression in production code and an untyped context (Errors, Comments and noise); a detached task with no owner or cancellation (Structure: never fire and forget).
- **Evidence:** the `rules` check counts the suppression as an inherited finding; a daemon shutdown during a folder distill leaves the agent task running with no way to stop it.
- **Proposal:** type `err` with Hono's `Context` (as `takenSkillIdError` now is) and drop the suppression; move learn-folder's import and distill into a `learnSkillsFromFolder` job in `skill-jobs.ts`, started and cancelled through the agent task registry.
- **Safety net:** `agent-routes.default-skills.test.ts`, `chat-agent-routes.body.test.ts`, `src/chat/media/test/reserved-skill-ids.test.ts`, plus a new test for learn-folder's done and fail lines.
- **Size and risk:** small for `err`; medium for the job (the Agents screen reads its task lines).
- **Blocks this feature?** No.

# Raised by media-generation/gallery

Recorded while planning `docs/dexter/media-generation-gallery-web-typescript-plan.md`. Numbering starts again at RP-1 for this section. The plan's section 7 marks RP-1, RP-4, RP-5 and RP-9 as in-scope extractions that the gallery depends on (R1 to R4), each done under tests first if the owner approves. The others are not part of the gallery diff.

## RP-1: Move conversation import out of `chat-routes.ts` into a typed module that creates a chat as one unit

- **Where:** `turbollm/src/chat/chat-routes.ts`: `POST /api/v1/conversations/import` (`:1330-1400`), plus `importOpenAiMessages`, `coerceContent` and `deriveTitle` (`:1402-1478`).
- **Problem:**
  - Two `any` returns sit behind lint-suppression comments, the file's three remaining ones (Errors, Comments and noise).
  - The conversation is created before the message loop, outside a transaction (SB-14).
  - The body is read without a size cap (SB-13).
  - Import logic sits in a 1 894-line route file.
- **Evidence:** a `null` entry in `messages` answers 500 and leaves a partial chat. The gallery needs to add an archive path and placeholders to this handler.
- **Proposal:**
  - `chat/chat-import.ts` exports `importSnapshot(db, payload, media?)` and `importOpenAi(db, messages, title?, model?)`. Both are typed and each runs in one `db.transaction`.
  - `chat/chat-import-routes.ts` registers the route before `registerChatRoutes`.
  - The JSON path gets whatever size cap the owner chooses for SB-13.
- **Safety net:** the existing chat import tests and the import-files route tests, plus characterisation tests of the pre-feature fixture (`specs/media-generation/gallery/validation/fixtures/pre-feature.turbollm-chat.json`) and of the OpenAI paths.
- **Size and risk:** three files. The web import UI depends on the route's answers, which stay the same.
- **Blocks this feature?** Yes, unless it is done as plan R1. Otherwise the archive import and the placeholders would grow the route file and its suppressions.

## RP-2: Build the export in a module with an injected clock and one file-name rule

- **Where:** `turbollm/src/chat/chat-routes.ts:1284-1306`: `new Date()` inline, title cleaning inline, the UTC date (SB-21).
- **Problem:**
  - The clock is called directly instead of through an injected boundary (Structure: every effect through a boundary).
  - The file-name rule is written inline, and the archive name needs the same rule.
- **Evidence:** the date in the name cannot be tested without faking the global clock, and it is the UTC date rather than the user's.
- **Proposal:** `chat/export-name.ts` builds `{title}-{yyyy-MM-dd}` for both export forms from an injected time and time zone. The route calls it.
- **Safety net:** the existing export route tests, plus a file-name test across midnight.
- **Size and risk:** two files. The downloaded name changes only if the owner decides SF-5 or SB-21.
- **Blocks this feature?** No.

## RP-3: Page downloads go through a Blob in page memory

- **Where:** `turbollm/web/src/lib/api.ts` `downloadWithAuth` (`:1245-1263`), used by `downloadChatExport` and `downloadBenchLog`.
- **Problem:** the whole response is read into page memory before it is saved, because an `<a href>` cannot send the API key header (Resource use).
- **Evidence:** a large export or log fills the tab's memory. MGGL-W-002 forbids this for media and exports.
- **Proposal:** every download asks the daemon for a short-lived, single-use address (the gallery's `transfer-addresses.ts`) and hands it to the browser's download manager.
- **Safety net:** the download cases of the web API tests and the bench-log download test.
- **Size and risk:** two web files, plus one daemon route for each remaining download.
- **Blocks this feature?** No. The gallery replaces only `downloadChatExport`.

## RP-4: The choice between the local store and forwarding for a registration lives in the HTTP route

- **Where:** `turbollm/src/media/http/media-routes.ts:87-101` (`register`).
- **Problem:** domain wiring sits in a route handler (Structure: layers by reason to change). An in-process caller such as the gallery import cannot register without copying the branch.
- **Evidence:** the forwarding branch has already drifted from the local one: it ignores the request key (SB-15).
- **Proposal:** `media/media-registrar.ts` with `register(details, source, credential) → MediaItem`, which chooses between `store.register` and `forwarding.media.register`. The route maps its errors to refusals.
- **Safety net:** the parent's `MGEN-C-055.*` tests.
- **Size and risk:** two files. The route's answers stay the same.
- **Blocks this feature?** Yes, unless it is done as plan R2.

## RP-5: The workspace mode is read from the path in two places, each defaulting to Chat

- **Where:** `turbollm/web/src/components/WorkspaceModeTabs.tsx` `workspaceModeOf` (`:80-84`) and `turbollm/web/src/screens/chat/ConversationSidebar.tsx` (`:394-396`).
- **Problem:** the same rule is copied in two places (Structure: one source of truth), and any path neither copy knows reads as Chat.
- **Evidence:** adding `/workspace/media` means editing both copies. If one is missed, the mode control marks Media while the sidebar behaves as in Chat, or the other way round.
- **Proposal:** `web/src/lib/workspace-mode.ts` exports `workspaceModeOf(pathname)`, and both files use it.
- **Safety net:** the WorkspaceModeTabs and ConversationSidebar component tests.
- **Size and risk:** three files.
- **Blocks this feature?** Yes, unless it is done as plan R3.

## RP-6: `ForwardedMedia.followDeleted` starts the delete flush and forgets it

- **Where:** `turbollm/src/media/backend/forwarding/forwarded-media.ts:109-115`. The flush is started as `flushDeletes()`, and its `.catch` only writes a console warning.
- **Problem:** fire and forget, with no named owner and no way to cancel (Structure). A failure becomes a console line and nothing else.
- **Evidence:** a flush that throws, for example because the database is closing at stop, is logged as a warning. Nothing retries until the next delete or link event.
- **Proposal:** the forwarding module owns one flush task. `followDeleted` and link-up events start it, and stop awaits it. A failure is recorded and retried on the next link event.
- **Safety net:** the parent's `MGEN-C-053.5/.9` and `MGEN-C-107` tests, plus MGGL-C-051.2.
- **Size and risk:** one file, plus `forwarding.ts`.
- **Blocks this feature?** No.

## RP-7: `MediaRelay.pump` swallows a failed write

- **Where:** `turbollm/src/media/events/media-relay.ts:90-92`: the catch only closes the relay.
- **Problem:** a swallowed error (Errors). The subscriber is closed silently, with no log line and no reason.
- **Evidence:** a write failure other than a closed socket silently stops every event to that page. An example is a serialisation error in an event's data.
- **Proposal:** catch only the closed-stream case. Log anything else with the event name, then close.
- **Safety net:** the parent's relay tests.
- **Size and risk:** one file.
- **Blocks this feature?** No.

## RP-8: The zip reader holds the whole archive in memory

- **Where:** `turbollm/src/engines/zip-reader.ts` (`readZipEntries(buf: Buffer)`, `inflateEntry(buf, entry)`).
- **Problem:** it works only on a buffer of the whole file (Resource use), so it cannot read a 4 GiB archive. The gallery adds a reader that works from a file descriptor (`media/gallery/zip/zip-file-reader.ts`), which leaves the project with two zip readers.
- **Evidence:** engine zip installs are buffered in full today. The gallery cannot reuse this reader.
- **Proposal:** once the gallery's reader exists, move engine install and release extraction onto it and delete the buffer reader. Keep the size caps and CRC checks.
- **Safety net:** the engine zip install, release install and import-cycle tests.
- **Size and risk:** three engine files. The reader must stay a leaf module, which the import-cycle test enforces.
- **Blocks this feature?** No.

## RP-9: Chat export and import handling sits in `ChatScreen`

- **Where:** `turbollm/web/src/screens/ChatScreen.tsx`: `handleExportChat` (`:697-700`) and `handleImportFile` (`:703-735`). The import handler reads the file into a string, parses the JSON and checks the model, all in the screen.
- **Problem:** presentation does data work: file reading, parsing and a network call (Structure). The whole file is held in page memory.
- **Evidence:** a 2 GiB with-media file cannot go through `file.text()`. The gallery needs an upload with progress and a refusal dialog.
- **Proposal:**
  - `useChatExport` owns the export dialog state and the address download.
  - `useChatImport` owns the import state and the XHR upload.
  - `ChatScreen` calls both hooks and keeps only the model-mismatch banner.
- **Safety net:** the import and export cases of the ChatScreen test suite.
- **Size and risk:** one large file. RP-45 and RP-51 already list its other findings.
- **Blocks this feature?** Yes, unless it is done as plan R4.

## RP-10: `requiredCapability` is a long if-chain with its policy in comments

- **Where:** `turbollm/src/auth.ts:787-855`.
- **Problem:** about 30 prefix tests run in sequence, and their order matters. For example, `/api/v1/media-generation/workflows/` must come before `isMediaPath`, and `/api/v1/chat-agents` before `/api/v1/chat`. The reasons for the order live only in comments (Functions: one level of abstraction; Comments).
- **Evidence:** every feature adds a branch, and one in the wrong place silently changes what a remote token may reach. The gallery's token-gated transfer route also has to go in the right place.
- **Proposal:** an ordered, typed route-policy table (a prefix or pattern, a method rule, a capability), plus a test that checks every mounted route against it.
- **Safety net:** the auth and route-capability tests, and each feature's remote-grant tests.
- **Size and risk:** one security-critical file; it needs a review.
- **Blocks this feature?** No.

## RP-11: The media store moves a file into place before its record commits

- **Where:** `turbollm/src/media/store/media-store.ts` `register` (`:96-109`) and `storeOutputs` (`:76-80`).
- **Problem:** a failed insert leaves the file system and the database out of step. The `catch` cleans up the staged path, which no longer exists after the rename, so that cleanup never removes anything.
- **Evidence:** SB-17. A failed registration leaves `<data>/media/<id>` behind until the sweep removes unnamed files.
- **Proposal:** insert the record in the transaction first, then rename the file. If the rename fails, delete the record in the same step. Otherwise remove the committed path in the `catch`.
- **Safety net:** the parent's `MGEN-C-050`, `MGEN-C-055` and storage-probe tests.
- **Size and risk:** one file.
- **Blocks this feature?** No.

## RP-12: Chat results read whole media files as Blobs

- **Where:** `turbollm/web/src/media/chat/useMediaItem.ts` (`useMediaFileUrl`), `lib/mgch-api.ts` (`readMediaFile`) and `GenerationResult.tsx`.
- **Problem:** Resource use. Every video shown is read into page memory, and seeking never reaches the daemon (SB-20).
- **Evidence:** a 1 GiB video adds about 1 GiB of page memory when its chat opens.
- **Proposal:** images keep the Blob, since they are small and the display caps their size. Videos use the gallery's view address (SF-4) as the element's source, so the browser streams them and seeks with range requests.
- **Safety net:** the chat card and result component tests.
- **Size and risk:** three web files.
- **Blocks this feature?** No.

## RP-13: The chat import tests build the route table by hand

- **Where:** `turbollm/src/chat/chat-import.test.ts` and `chat-routes.import-files.test.ts`. Both call `registerChatRoutes` directly.
- **Problem:** the tests are tied to where the route is registered, not to what it answers (Tests: behaviour over structure). Plan R1 moves the import route out of `chat-routes.ts`, and these tests then stop reaching it.
- **Evidence:** the new `chat/chat-import-routes.characterisation.test.ts` covers the same behaviour over HTTP on a booted daemon and passes today.
- **Proposal:** when R1 lands, delete the route-table parts of these two files, or rewrite them on the booted daemon. Keep the characterisation file as the safety net.
- **Safety net:** `chat-import-routes.characterisation.test.ts`.
- **Size and risk:** two test files. No production change.
- **Blocks this feature?** No.

## RP-14: No seam sets a chat's updated time

- **Where:** `turbollm/src/chat/db.ts`. `updated_at` is stamped from `new Date()` in several places (for example `:928`).
- **Problem:** time is read directly from the clock (Time: inject the clock). The gallery's chat rule ("the more recently updated fork", MGGL-C-006.4, ich-003) and its chat options (SF-15) depend on it. Tests either sleep or write SQL.
- **Evidence:** `gallery/test/listing.test.ts` sets `updated_at` through the raw `SqlDb` handle so that the ordering is deterministic.
- **Proposal:** give `ConversationStore` an injected `now()`, defaulting to the system clock, and pass the test daemon's clock in through `BootOptions`.
- **Safety net:** the db tests and the gallery listing tests.
- **Size and risk:** one production file, plus the boot wiring.
- **Blocks this feature?** No.

## RP-15: Revoking a remote credential in a test goes around the caller helper

- **Where:** `turbollm/src/media/test/test-support/store-access.ts` (`IngressCaller.close` restores the ingress setting and does not revoke the key).
- **Problem:** to revoke one caller's credential mid-test, a test has to call `revokeRemoteKeys` on the daemon's deps. That revokes every remote key, not just this caller's (Tests: helpers say what they do).
- **Evidence:** `gallery/test/transfer.test.ts` (the credential-bound download address) calls `revokeRemoteKeys` and asserts that exactly one key was removed.
- **Proposal:** `IngressCaller.revoke()` removes only this caller's key, and `close()` stays as it is.
- **Safety net:** the store-access users in `src/media/test`.
- **Size and risk:** one test-support file.

## RP-16: `ChatScreen.handleImportFile` loses the parse error and opens the chat by state only

- **Where:** `turbollm/web/src/screens/ChatScreen.tsx:703-735` (`catch {` around `file.text()` and `JSON.parse`), and `handleSelect` (`:749-765`).
- **Problem:**
  - Errors: the parse `catch` keeps no cause, so an unreadable file and a JSON syntax error show the same text and log nothing.
  - Navigation: the imported chat opens through `setActiveId`, so the address does not change (SF-32).
- **Evidence:** the R4 characterisation test (`media/gallery/transfer/chat-import-characterisation.test.tsx`) has to detect the opened chat from its read, not from the address.
- **Proposal:** R4 moves import into `useChatImport`, where the daemon answers `invalid` (MGGL-C-042.7) and the page no longer parses. Navigating to the address is left to the owner (SF-32).
- **Safety net:** the R4 characterisation test, plus `chat-import.test.tsx`.
- **Size and risk:** removed by R4.
- **Blocks this feature?** No.

## RP-17: The gallery test daemon is one large module

- **Where:** `turbollm/web/src/test/mggl-gallery-daemon.ts` (about 650 lines, written by the web test author).
- **Problem:** it holds the item store, listing and cursor rules, transfer addresses, export plans, import queue, branch routes and the fake `XMLHttpRequest` in one closure (Structure).
- **Evidence:** every gallery test file depends on it. Its routes follow the plan's section 5 wire shapes, which the implementer may adjust.
- **Proposal:** once the wire shapes settle, split it into `gallery-store`, `gallery-routes`, `transfer-routes` and `fake-xhr` modules behind the same `installGalleryDaemon` entry point.
- **Safety net:** the gallery test files themselves.
- **Size and risk:** test support only.
- **Blocks this feature?** No.

## RP-18: The chat routes file mixes every chat concern

- **Where:** `turbollm/src/chat/chat-routes.ts` (about 3 000 lines; Biome reports 10 findings, down from 11 now that the import route moved out).
- **Problem:** conversations, messages, turns, export, share and tool approvals live in one registration function (Structure). Before this change the import route read the whole body into memory with no cap and carried three lint suppressions.
- **Evidence:** the import route moved to `chat-import-routes.ts` and `chat-import.ts` (R1) without changing its answers. The characterisation test pins those answers.
- **Proposal:** move export, then share, then each turn route into its own module behind `registerChatRoutes`, the same way.
- **Safety net:** `src/chat/*.test.ts` and `chat-import-routes.characterisation.test.ts`.
- **Size and risk:** medium, one route group at a time.
- **Blocks this feature?** No.

## RP-19: The media store is at the file size cap

- **Where:** `turbollm/src/media/store/media-store.ts` (290 non-blank lines against the 300-line cap).
- **Problem:** registration, adoption of forwarded items, the orphan sweep, pins and the afterChatWrite rule share one class (Structure).
- **Evidence:** SB-17's message check, the import's deferred references and the export's pins all had to fit into it in this change.
- **Proposal:** move registration (staging, sniffing, the message check) into a `MediaRegistration` collaborator and keep the store as the record and file facade.
- **Safety net:** `src/media/test/store-*.test.ts` and the gallery import tests.
- **Size and risk:** medium.
- **Blocks this feature?** No.

## RP-20: A forwarded registration made up its own request key

- **Where:** `turbollm/src/media/backend/forwarding/forwarded-media.ts` `register`.
- **Problem:** it sent a fresh random request key to the host, so a retried registration on the device made a second item on the host (Correctness; SB-15). Fixed in this change by sending the caller's key and checking the local record first.
- **Evidence:** forwarding test SB-15.
- **Proposal:** none further; recorded as an anti-pattern to avoid: an idempotency key must come from the caller, never be minted below it.
- **Safety net:** SB-15.
- **Size and risk:** done.
- **Blocks this feature?** No.

## RP-21: The media relay dropped a pending preview slot on resync

- **Where:** `turbollm/src/media/events/media-relay.ts`.
- **Problem:** past its backlog bound the relay replaced the whole backlog with a snapshot, dropping `media.added` and `media.deleted` notices, and kept a stale latest preview (Correctness; SB-19).
- **Evidence:** `relay-backlog.test.ts`.
- **Proposal:** none further; fixed as SF-20 recommends (media notices are never dropped, a subscriber past a hard bound is closed).
- **Safety net:** `relay-backlog.test.ts`, `src/media/test/events-*.test.ts`.
- **Size and risk:** done.

### Status after the web implementation (web implementer)

- **RP-5:** done as R3. `web/src/lib/workspace-mode.ts` exports `workspaceModeOf`, and `WorkspaceModeTabs` and `ConversationSidebar` both use it. Both characterisation suites pass.
- **RP-9:** done as R4, in a different shape:
  - `media/gallery/transfer/useChatTransfer` (export dialog state and `useChatImport`) and `ChatTransferViews` hold the export and import;
  - `ChatScreen` keeps the model-mismatch banner and hands the picked file over;
  - the import error banner is replaced by the import result line.
- **RP-12:** done for videos only (SB-20). A chat video plays from a view address. Chat images are still read as Blobs through `useMediaFileUrl`.
- **RP-3:** the app no longer calls `downloadChatExport`. Export goes through an export address. `downloadWithAuth` and `downloadChatExport` stay because `lib/api.downloads` checks and `downloadBenchLog` use them.

## RP-25: Each Workspace mode screen builds its own two-column shell

- **Where:**
  - `turbollm/web/src/screens/routines/RoutinesPanel.tsx` (sidebar column, drawer, resize handle);
  - `turbollm/web/src/screens/ChatScreen.tsx` (the same block, about lines 1545-1600);
  - the new `turbollm/web/src/components/WorkspaceTwoColumnShell.tsx`, which the gallery uses.
- **Problem:** the same sidebar layout is copied in three places (Structure: one source of truth). A change to the drawer or the resize handle has to be made three times.
- **Evidence:** the gallery could not reuse either existing copy, because both are inlined in their screens.
- **Proposal:** move RoutinesPanel onto `WorkspaceTwoColumnShell`. Then move ChatScreen's sidebar block onto it too, passing its sidebar callbacks and the `embedded` mode through.
- **Safety net:** the RoutinesPanel and ChatScreen suites, and the gallery's workspace media mode suite.
- **Size and risk:** two screens. Medium, because the drawer's focus and the resize handle's state move.
- **Blocks this feature?** No.

## RP-26: `ConversationSidebar.tsx` is one large component with accessibility findings

- **Where:** `turbollm/web/src/screens/chat/ConversationSidebar.tsx`, about 1 040 lines (16 biome and 2 eslint findings before this change, unchanged by it):
  - `autoFocus` at lines 138, 626, 892 and 1007;
  - click handlers on static elements at 147, 905, 1000 and 1017;
  - `role` attributes where a semantic element exists at 117, 227 and 294;
  - the `ConversationSidebar` function (353) over the length and complexity limits;
  - `convs` and `folders` built inline and used as `useMemo` dependencies (432, 434).
- **Problem:** chat, code and routines lists, folder management, and the rename and delete flows all sit in one component (Structure). Keyboard and screen reader use rely on patterns the profile flags (Accessibility).
- **Proposal:** split it into per-mode list components (`ChatList`, `CodeSessionList`, `RoutineList`) behind the current header, and replace the clickable `div`s with buttons. Memoise `convs` and `folders` at their source.
- **Safety net:** the ConversationSidebar suites, including the sidebar mode characterisation.
- **Size and risk:** one large file. Medium.
- **Blocks this feature?** No.

## RP-27: `App.tsx` sets state synchronously in effects and keeps a suppression

- **Where:** `turbollm/web/src/App.tsx`:
  - a hook-dependency suppression at lines 158-160 (`downloadsQ` missing);
  - `setState` called synchronously inside effects at 204, 235 and 350;
  - `useExhaustiveDependencies` findings at 155, 204 and 348;
  - an aria property not supported by its role at 63.
- **Problem:** state worked out in effects renders twice and drifts from its source (Correctness). The suppression hides a stale closure.
- **Proposal:** work the onboarding and latch values out during render, or with `useSyncExternalStore` for the stored ones. Give the effect at 155 its real dependency list.
- **Safety net:** the App and onboarding suites.
- **Size and risk:** one file, small.
- **Blocks this feature?** No.

## RP-28: The Workspace mode control is a `div role="group"`

- **Where:** `turbollm/web/src/components/WorkspaceModeTabs.tsx:29` (biome `useSemanticElements`, present before this change).
- **Problem:** a group of navigation links is named by `aria-label` on a `div` (Accessibility). Biome suggests a `fieldset`. For links, a `nav` with `aria-label` is the better fit.
- **Proposal:** render the control as `<nav aria-label="Workspace mode">`. The suites then query the `navigation` role instead of `group`, so the change needs the test author to update the three suites that query `group`.
- **Safety net:** the WorkspaceModeTabs, workspace mode characterisation and workspace media mode suites.
- **Size and risk:** small, but it touches tests.
- **Blocks this feature?** No.

## RP-29: The gallery keeps its notice log beside React Query's infinite cache

- **Where:** `turbollm/web/src/lib/mggl-notice-log.ts` and `lib/mggl-stream.ts`.
- **Problem:** React Query's infinite query finishes a page read with the pages as they were when the read started. A `media.added` or `media.deleted` notice applied while a page read is under way is therefore overwritten. The fix keeps a per-stream log of added and deleted items and applies it again after every successful list update. That is a second source of truth beside the cache (Structure), bounded to the last 200 arrivals.
- **Evidence:** MGGL-C-003.2 (an add and two deletes while the fourth page is held) failed without it.
- **Proposal:** if more list-changing notices arrive, move the gallery's lists to a normalised store keyed by media ID, with the listing pages holding IDs only.
- **Safety net:** the gallery live and paging suites.
- **Size and risk:** small, gallery only.
- **Blocks this feature?** No.

## RP-30: The gallery's thumbnail maker hides why a thumbnail could not be made

- **Where:** `turbollm/src/media/gallery/thumbnails/thumbnail-maker.ts`: `firstFrame` (ffmpeg failure or timeout becomes null), `runWorker` (worker error, exit or timeout becomes `unavailable`), and `findOnPath` (reads `process.env.PATH` directly, cached for the daemon's life).
- **Problem:** every failure is collapsed to `unavailable` with nothing logged (Errors: no swallowed errors), and the PATH lookup is a hidden global read outside an injected boundary (Structure).
- **Evidence:** a broken ffmpeg, a corrupt video and a timed-out decode all look the same to the owner: a placeholder tile, with no log line to tell them apart. ffmpeg installed after the first lookup is not seen until a restart.
- **Proposal:** return a reason with `unavailable` (no ffmpeg, unreadable, timed out, too large) and log it once per item; take the ffmpeg locator as a constructor dependency.
- **Safety net:** the gallery thumbnail suites (`src/media/gallery/test/thumbnails*.test.ts`) plus a test with a fake locator.
- **Size and risk:** small, gallery only.
- **Blocks this feature?** No.

## RP-31: A download on a forwarding device cannot resume by `Range`

- **Where:** `turbollm/src/media/gallery/transfer/media-transfer-routes.ts` (the forwarded branch of the transfer route) and the link client's `mediaFile` read used by `turbollm/src/media/backend/forwarding/forwarded-media.ts:79`.
- **Problem:** the link read of a host file takes no range, so a view or download address on a forwarding device answers the whole file with 200 (SF-39, SF-61 note). The local and forwarded branches also build their headers separately.
- **Evidence:** a large download through a forwarding device that drops midway restarts from zero; seeking far ahead in a forwarded video waits for every byte before it.
- **Proposal:** pass the `Range` (and `If-Range`) through `ForwardedMedia.file` to the host's own media file route, relay its status, `content-range` and ETag, and build the transfer headers in one place for both branches.
- **Safety net:** the forwarding gallery suites and the transfer suite, plus a forwarded range test.
- **Size and risk:** medium: the link client, the host's media route and the transfer route.
- **Blocks this feature?** No (SF-61 recommendation covers the media host; the forwarded case is left to the owner).

# Raised by media-generation/nsfw-blur

Raised while planning `docs/dexter/media-generation-nsfw-blur-web-typescript-plan.md`. Numbering starts again at RP-1. None blocks the feature; the plan's in-scope steps R1 to R4 are the small parts it needs.

## RP-1: One media record lives in three query caches

- **Where:** `turbollm/web/src/lib/mggl-stream.ts` (`markDeleted`, `addItem`), `lib/mgch-stream.ts` (`mgchKeys.media`), `media/chat/useMediaItem.ts` (`useMediaRecord`), `media/gallery/use-gallery-queries.ts`.
- **Problem:** the same item's record is cached under `['mgch-media', id]`, `['mggl-item', id]` and inside every `['mggl-items', …]` page, so each notice must patch all three by hand (one source of truth per piece of state).
- **Evidence:** a delete notice already needs three writes; the verdict notice needs the same three; a fourth surface reading a fourth key would silently miss updates.
- **Proposal:** one normalised record cache keyed by media ID; lists and pages hold IDs only. In-scope step for now: R4 extracts `patchMediaRecord(qc, id, patch)`.
- **Safety net:** the gallery live and delete suites and the chat result suites.
- **Size and risk:** medium, chat and gallery web code.
- **Blocks this feature?** No.

## RP-2: `ForwardedMedia.read` and `reachable` ignore what the host answered

- **Where:** `turbollm/src/media/backend/forwarding/forwarded-media.ts:70-96`; `forwarded-jobs.ts:132-145` (`linkRestored`).
- **Problem:** two near-copies that treat any status below 300 as "present" and return the device's own record, discarding the host's body (which may say `deleted: true`); link return never reconciles items (one source of truth).
- **Evidence:** plan SB-1 and SB-2: items deleted on the host stay live on the forwarding device.
- **Proposal:** one `hostRecord(id)` read returning the parsed host view (`live`, `deleted`, `unreachable`, `forbidden`, `not_found`); `read`, `reachable` and `adoptOutputs` use it; on link return, page the host's list for this identity and mark missing or deleted items deleted.
- **Safety net:** the parent's forward-media, forward-delete and forward-link-drop suites, plus the SB-1 and SB-2 reproductions.
- **Size and risk:** medium, forwarding only.
- **Blocks this feature?** No.

## RP-3: `localItem` copies the host record field by field

- **Where:** `turbollm/src/media/backend/forwarding/forwarded-media.ts:211-233`.
- **Problem:** every field a consumer adds to the record (the gallery's `sha256`, this feature's verdict) has to be added here by hand or it is lost on the forwarding device (hidden coupling).
- **Evidence:** `sha256` is already dropped there; the verdict would be too without R3.
- **Proposal:** parse the host view once into a `MediaItem` with the same function the media read uses, then override only the device's own origin, credential and job ID.
- **Safety net:** the parent's forwarding media suites and the gallery's forwarding suite.
- **Size and risk:** small.
- **Blocks this feature?** No (R3 adds the verdict fields).

## RP-4: `mediaView` is one hand-built field list for every reader

- **Where:** `turbollm/src/media/http/media-views.ts:6-22`, used by the media routes, `host-media.ts` and `gallery/listing/gallery-listing.ts`.
- **Problem:** extension fields that consumers own (MGEN-C-108) must be written into the parent's view, coupling the parent to each consumer.
- **Evidence:** the gallery adds `sha256` outside it in its listing; this feature has to edit the view itself (R1).
- **Proposal:** a registered list of extension views the media module composes, each owned by its consumer.
- **Safety net:** the parent's store-listing and media-read suites.
- **Size and risk:** small to medium.
- **Blocks this feature?** No.

## RP-5: `applyMessage` grows one branch per sub-feature

- **Where:** `turbollm/web/src/lib/live-events.ts` `applyMessage`.
- **Problem:** an if-chain by event name or prefix (gallery observe, `mgen.`, `mgwf.`, and now `media.verdict` and `mgnb.`), each sub-feature editing the app's one stream module.
- **Evidence:** before this plan, a `media.verdict` event would have fallen into `applyInvalidation` and been dropped without a trace.
- **Proposal:** a table of handlers by event name or prefix, registered by each feature's stream module; an unknown event logged once.
- **Safety net:** the live-events, mgen-events and gallery live suites.
- **Size and risk:** small.
- **Blocks this feature?** No.

## RP-6: `HostConnection` reports no drop when the first open fails

- **Where:** `turbollm/src/media/backend/forwarding/host-connection.ts` (`connect`, `listen`).
- **Problem:** `dropped` fires only after a stream that was open closes, so a device that starts while its host is down hears neither `opened` nor `dropped` until the host returns; push consumers cannot tell "never connected" from "connected".
- **Evidence:** anything that shows link state from these callbacks (this feature's unreachable state line) must also read availability to be right at start.
- **Proposal:** report a `down` state after a failed first attempt, and `opened` on success, as one link-state stream.
- **Safety net:** the parent's forward-link-drop and forward-setup suites.
- **Size and risk:** small.
- **Blocks this feature?** No (the plan reads availability for the initial state).

## RP-7: Comment-only catches in `config.ts`

- **Where:** `turbollm/src/config/config.ts:1082` (`rmSync` of a dead save temp) and `:1154` (`chmodSync`), both `catch { /* best-effort */ }`.
- **Problem:** swallowed errors (code-quality: no swallowed errors).
- **Evidence:** a config file left with loose permissions after a failed `chmod`, or a temp file that keeps failing to go, leaves no log line.
- **Proposal:** log each at warn with the path and error code.
- **Safety net:** the config read suite with a failing fs stub.
- **Size and risk:** small.
- **Blocks this feature?** No.

## RP-8: Settings > Media generation renders defaults as stored values

- **Where:** `turbollm/web/src/media/MediaGenerationSection.tsx:16-75`.
- **Problem:** with no settings data (loading or refused) the section shows defaults as if stored and offers writes against them (plan SB-3). It also holds the platform's backend list and the availability announcer in the same component.
- **Evidence:** a forwarding device's section first shows "ComfyUI" selected.
- **Proposal:** an explicit unknown state (controls disabled until the read answers, or the reason it cannot), reading write access as RP-46 (workflows) proposes.
- **Safety net:** the parent's settings section and status panel suites.
- **Size and risk:** small.
- **Blocks this feature?** No.

## RP-9: One preview throttle per subscriber, documented as one per job

- **Where:** `turbollm/src/media/domain/preview-throttle.ts:1-2` (comment), `turbollm/src/media/events/media-relay.ts` (`dropPreviewOf` closes the shared throttle on any job's end).
- **Problem:** the comment says "one subscriber and one job"; the relay holds one throttle for all jobs and closes it whenever any job ends (misleading documentation; hidden coupling between jobs).
- **Evidence:** harmless while one job renders at a time; a second concurrent preview source would lose a waiting frame when the other job ends.
- **Proposal:** one throttle per job inside the relay, dropped with the job.
- **Safety net:** the parent's progress-preview and preview-judge suites.
- **Size and risk:** small.
- **Blocks this feature?** No.

## RP-30 (web tests): The web fake daemons are a stack of `fetch` stubs that each record requests by hand

- **Where:** `turbollm/web/src/test/mgen-fake-daemon.ts` (`installFakeDaemon`, `vi.stubGlobal('fetch')`), `mgch-chat-daemon.ts` (`installChatDaemon` wraps it, records every handled route except `/api/v1/status` into `media.requests`), `mggl-gallery-daemon.ts` (`installGalleryDaemon` wraps that, records into both `galleryRequests` and `chat.media.requests`), `mgch-card-scene.ts` (`installCardRoutes`), `mgch-composer-daemon.ts` (`serveComposerRoutes`), and per-test fronts such as the status hold in `media/nsfw/blur-surfaces.test.tsx`.
- **Problem:** each layer replaces the global `fetch` and must be installed in the right order; which requests are recorded, and where, differs per layer (hidden global state and order coupling).
- **Evidence:** a front installed before the gallery daemon is silently bypassed; a request answered by the chat layer for `/api/v1/status` is never recorded, so a "no request was sent" check cannot see it.
- **Proposal:** one fake daemon with one route table and one request log; each sub-feature registers its routes on it, and a test adds a route or a hold through the same table.
- **Safety net:** every web suite under `src/media/**` and `src/screens/SettingsScreen.media-generation.test.tsx` passes before and after.
- **Size and risk:** medium; test support only, shared by all media generation web suites.
- **Blocks this feature?** No.

## RP-31 (web tests): Two fake stores answer the same media read, and the gallery scenes give a reply's job another ID than its item's record

- **Where:** `turbollm/web/src/test/mgch-chat-daemon.ts` (`media_items` answers `GET /api/v1/media/:id`), `mggl-gallery-daemon.ts` (`items` answers the same route first), `mggl-scenes.ts` (`chatWithMedia` names the part's job `job-<chat>-<id>`, while the item's record read `job-${item.id}` until this target made it a field).
- **Problem:** one piece of fake state in two places, and fake data that contradicts itself (one source of truth per piece of state).
- **Evidence:** a reveal by job (MGNB-C-005.3, MGNB-C-108) needs the card's job and the record's `job_id` to agree; the nsfw tests had to add `chatWithResults` (`src/test/mgnb-scene.ts`) to seed them consistently.
- **Proposal:** the gallery's item store is the only media store of the fakes; `chatWithMedia` takes the job ID from the item it seeds.
- **Safety net:** the chat result suites and the gallery open-in-chat suite.
- **Size and risk:** small; test support only.
- **Blocks this feature?** No.

## RP-32 (web tests): The toast host sits outside `App`, so app-level tests cannot see refusals shown as toasts

- **Where:** `turbollm/web/src/main.tsx:33` (`<Toaster />`), every `toast.error(...)` of a settings write (for example `web/src/media/MediaGenerationSection.tsx`).
- **Problem:** a user-visible failure path renders only when `main.tsx` mounts the app, so tests rendering `App` (the media generation harnesses) see no refusal unless they mount their own `Toaster` (a hidden dependency between the screen and the entry point).
- **Evidence:** the MGNB-C-002.4 test wraps the app with a `Toaster` to observe "the refusal shown" (SPEC-FEEDBACK SF-31, web tests).
- **Proposal:** mount the toast host in the app shell (`App.tsx` or `Shell.tsx`), or give settings refusals an inline, test-ID'd message.
- **Safety net:** the parent's Settings tests and one test that a refused write shows its message.
- **Size and risk:** small.

## RP-10 (daemon tests): `captureDaemonLog` records each console line twice

- **Where:** `turbollm/src/media/test/test-support/jobs-capture.ts:96-125` (`captureDaemonLog`).
- **Problem:** it wraps both the console methods and `process.stdout`/`stderr.write`; the console writes through the wrapped stream, so every console line is recorded twice (a hidden side effect that makes counts wrong).
- **Evidence:** a check of "exactly one log line" (MGNB-C-014.1, MGGL-C-105) would count two. The nsfw tests use their own stream-only capture (`nsfw/test/test-support/judge-log.ts`) for that reason.
- **Proposal:** capture the two streams only, split into lines with their write time, and let both suites share it.
- **Safety net:** the parent's log privacy tests and the gallery's log-line tests, which only look for presence or absence today.
- **Size and risk:** small; test support only.
- **Blocks this feature?** No.

## RP-11 (daemon tests): `writeFileAtomicSync` takes text only

- **Where:** `turbollm/src/util/atomic-write.ts:10`.
- **Problem:** the one sanctioned whole-file writer accepts a `string`, so binary files (a model file, an image) cannot be written through it; callers either encode bytes as text or fall back to a raw write the quality rule forbids.
- **Evidence:** the nsfw test install writes its fake model as text to stay inside the rule.
- **Proposal:** accept `string | Uint8Array`.
- **Safety net:** the atomic-write tests with a binary case.
- **Size and risk:** small; every caller keeps working.
- **Blocks this feature?** No.

## RP-12 (daemon tests): Tests reach into `ConversationStore`'s private database handle

- **Where:** `turbollm/src/media/test/test-support/store-fixture.ts:278` (`rawDb`), `turbollm/src/media/nsfw/test/worker-order.test.ts` (`storedVerdict`, the storage probe of SF-11).
- **Problem:** hidden dependency on a private field through a type cast; a rename of the field breaks the storage probes with a runtime error instead of a type error.
- **Evidence:** every storage probe of the media suites uses this cast.
- **Proposal:** one test-only probe (`test-support/storage-probe.ts`) that opens the data folder's `turbollm.db` read-only, used by every suite.
- **Safety net:** the store and gallery suites that probe storage.
- **Size and risk:** small; test support only.
- **Blocks this feature?** No.

## RP-13 (daemon tests): The media boot seam is assembled three different ways in test support

- **Where:** `turbollm/src/media/test/test-support/media-daemon.ts` (`bootMediaDaemon`: builds `media`, then `...opts.boot` can replace it whole), `forward-restart.ts` (`MediaSeam`: no gallery or workflows seam, so a restart drops them), `forward-pair.ts` (`restartForwarder` passes only the platform, dropping F's clock and nsfw seam).
- **Problem:** one concept with three shapes (one word per concept); a restart silently boots without seams the first boot had.
- **Evidence:** this target had to add the `nsfw` seam in all three; a restarted forwarding device runs without its fake classifier.
- **Proposal:** one `MediaSeam` type and one builder used by boot, restart and the link-pair, keeping every seam across a restart.
- **Safety net:** the forwarding restart and progress restart suites.
- **Size and risk:** small; test support only.
- **Blocks this feature?** No.

# Raised while building media-generation/nsfw-blur · web-typescript

Recorded during implementation (contract revision 8). Numbering continues from the nsfw-blur planning entries (RP-1 to RP-9), as RP-40 onwards so it does not collide with the test authors' RP-10 to RP-32. None blocks the feature.

## RP-40: `media-store.ts` is over the 300-line cap

- **Where:** `turbollm/src/media/store/media-store.ts` (321 lines before this build, 323 after: the nsfw build adds `verdict: PENDING` to `describe`).
- **Problem:** the store holds item registration, the file layout, the orphan sweep and the delete path in one class.
- **Evidence:** quality rule noExcessiveLinesPerFile (300). Each sub-feature that adds a record field edits it.
- **Proposal:** move the orphan sweep and the file layout into their own modules; the store keeps registration and delete.
- **Safety net:** `src/media/store` tests and the gallery's sweep tests.
- **Size and risk:** small; one file, internal callers only.
- **Blocks this feature?** No.

## RP-41: The media status board takes the nsfw block by a setter

- **Where:** `turbollm/src/media/media-status.ts` (`showNsfw`), called from `src/media/nsfw/nsfw-module.ts`.
- **Problem:** the board is built before the nsfw module exists, so the nsfw block is injected after construction (setter injection), with an "off" default until then.
- **Evidence:** `MediaStatusBoard.read` reads `NSFW_OFF` if a status is read before `bootNsfw` runs.
- **Proposal:** build the nsfw state source first and pass it to the board's constructor in `media-boot.ts`.
- **Safety net:** `src/media/nsfw/test/setting.test.ts`, `classifier-state.test.ts` and the parent's status tests.
- **Size and risk:** small; boot order only.
- **Blocks this feature?** No.

## RP-42: `live-events.ts` keeps the stream state in a module-level `let`

- **Where:** `turbollm/web/src/lib/live-events.ts:30` (`streamOpen`), reported by the ast-grep rule `dexter-no-module-let-typescript`.
- **Problem:** module state shared by every hook instance and every test in a run.
- **Evidence:** existing finding; this build only adds one routing branch (`isMgnbEvent`) to `applyMessage`, as RP-5 describes.
- **Proposal:** keep the open state in the hook's ref or a small store passed to it; route sub-feature events through a registry (RP-5).
- **Safety net:** `lib/live-events.test.ts` and the sub-features' stream tests.
- **Size and risk:** small.
- **Blocks this feature?** No.

## RP-58 (nsfw-blur): Two build-time fetchers of SHA-256-pinned model files

- **Where:** `turbollm/web/scripts/fetch-voice-models.mjs` (voice models into `web/.voice-models/`) and `turbollm/scripts/fetch-nsfw-classifier.mjs` (the NSFW classifier into `.nsfw-classifier/` and `dist/nsfw/`).
- **Problem:** the same keep-if-hash-matches, download, verify, write-atomically steps exist twice (code-quality: no copy-paste). The voice script's messages name the voice models and `TURBOLLM_VOICE_MODELS_CACHE`, so the classifier fetch could not reuse it without misleading build output; it was written as a second, smaller script instead.
- **Evidence:** a fix to one (retry, offline hint, cache) has to be made twice; the classifier fetch has no retry and no shared cache folder, the voice fetch has both.
- **Proposal:** one `scripts/pinned-files.mjs` (kept, cached, fetched, verified, named by the caller's label and cache variable) used by both scripts; the release workflows cache `.nsfw-classifier/` keyed by `hashFiles('turbollm/nsfw-classifier.json')` as they do the voice models.
- **Safety net:** `web/scripts/fetch-voice-models.test.ts` as it is, plus the same cases for the classifier fetch (kept, fetched, checksum mismatch fails, offline message names the path, manifest written last).
- **Size and risk:** small; two build scripts and the release workflows (`ci-tests/voice-models-workflows.test.ts` checks the workflows).
- **Blocks this feature?** No.

## RP-59 (nsfw-blur): The classifier child exits on closed stdin without answering what it was asked

- **Where:** `turbollm/src/media/nsfw/classifier/nsfw-classifier-child.ts` (last line, `lines.on('close', () => process.exit(0))`; module-level `state`).
- **Problem:** requests still queued on `state.chain` are dropped when stdin closes; the loaded session lives in a module-level mutable object (code-quality: explicit concurrency, no hidden global state).
- **Evidence:** no effect in the daemon today, because `ChildClassifier.end()` rejects every waiter and kills the process when it closes stdin; but feeding the child a file of requests (the smoke run did) gets no answer at all unless stdin is held open.
- **Proposal:** on `close`, wait for `state.chain` before exiting; hold the session in a small class constructed by the entry, so a test can drive it without a process.
- **Safety net:** a test that sends a load and a frame then closes stdin and expects both answers.
- **Size and risk:** tiny; one file.

# Raised by media-generation/api

These were recorded while planning `docs/dexter/media-generation-api-web-typescript-plan.md`. They are numbered MGAP-RP-n so they do not collide with the other sections' RP-n. None of them is part of the feature diff; the small in-scope moves are R1 to R3 in the plan's section 6. Entries that already exist are not repeated:

- RP-2, RP-3 and RP-15: ComfyGuard
- RP-5: swallowed errors in the guard and the bus
- RP-8, and RP-10 of the gallery section: `requiredCapability` as a table

## MGAP-RP-1: Split the two `/v1` handlers into parse, route, call and relay steps

- **Where:** `turbollm/src/gateway/gateway.ts` (2255 lines). `gatewayV1Handler` runs from `:1031` to the end of its relay, more than 600 lines. The `/v1/messages` handler is `:277-945`.
- **Problem:** each handler is one function that parses, validates, routes, gates, calls upstream, records usage, logs and relays. This breaks "one thing per function" and "one level of abstraction". The plan needs both handlers to open a stream before routing, which is only possible after moving their post-route halves into functions (R1, R2).
- **Evidence:**
  - every gateway feature (audio, Jev, Turbo Link, code activity, request log, now held requests) adds branches to the same two functions;
  - the two protocols already differ by accident: the slot-wait option reaches only one (MGAP-RP-4);
  - the Anthropic stream opened before the slot wait (ADR-347) while the OpenAI one did not.
- **Proposal:** a request object per protocol (parsed body, requested model, flags), one `routeRequest`, one `callEngine` and one relay per protocol. Each step goes in its own module under `gateway/v1/`, and the handlers become a short pipeline.
- **Safety net:** every `gateway*.test.ts`, `anthropic*.test.ts` and `server.*.test.ts` suite, unchanged, plus a characterisation test per protocol of the exact frames and headers of a streamed and a non-streamed reply.
- **Size and risk:** one large file. Every `/v1` client and the Turbo Link façade depend on it, so the risk is high.
- **Blocks this feature?** No. R1 and R2 are moves only.

## MGAP-RP-2: Module-level mutable state in the gateway

- **Where:** `turbollm/src/gateway/gateway.ts:1001` (`unappliedLogged`, a process-wide `Set`) and `:1938` (`pendingCodeToolCalls`, a process-wide `Map` keyed by Code session).
- **Problem:** hidden global mutable state that outlives any daemon instance (Structure: state lives where its lifetime matches).
- **Evidence:**
  - two daemons booted in one test process share them;
  - a note logged once is never logged again after a settings change;
  - tests must reset them through exported helpers (`pendingCodeToolCallSessionCount`).
- **Proposal:** move both into a `GatewayState` object that is created per `registerGateway` call and passed to the handlers.
- **Safety net:** `gateway.code-activity.test.ts`, `code-activity-harness.test.ts`, `gateway.litert-lm-unapplied.test.ts`.
- **Size and risk:** small, one file.
- **Blocks this feature?** No.

## MGAP-RP-3: Swallowed errors in the gateway's stream callbacks and the request log

- **Where:**
  - `turbollm/src/gateway/gateway.ts:770` (`catch { /* swallow — stats are best-effort */ }`), `:776` (`setLiveGen`), `:782` (`observeCodeSessionTurn`), `:807` (`.catch(() => {})` on the last error write);
  - `turbollm/src/observability/request-log.ts` `notify` (`catch { /* a subscriber's own bug ... */ }`).
- **Problem:** failures are dropped with no log line (Errors: no swallowed errors).
- **Evidence:** a failing usage record, a Code-activity bug, or a throwing request-log subscriber leaves the Requests table or the stats silently wrong, with nothing in the daemon log to explain it.
- **Proposal:** keep the isolation (none of these may break the reply), but log each failure once at warn level with the request ID.
- **Safety net:** a test per site that injects a throwing callback and asserts both the reply and the log line.
- **Size and risk:** two files, small.
- **Blocks this feature?** No.

## MGAP-RP-4: The engine-slot wait limit and the keep-alive cadence cannot be set for the OpenAI path or from a booted daemon

- **Where:** `turbollm/src/gateway/gateway.ts:272` (`GatewayOptions.gateAcquireTimeoutMs`, used by `/v1/messages` only), `:1533` (`/v1/chat/completions` hard-codes `600_000`), `:955` (the `/v1/*` mount passes only `clientIdleMs`); `turbollm/src/server.ts:186` (`registerGateway(app, d)` with no options).
- **Problem:** one rule with two sources of truth, and a test seam that silently does nothing for one protocol (One word per concept; inject every boundary).
- **Evidence:** checks.md's slot-wait run assumed the option worked for chat completions (SF-62). A test that set it would pass for the wrong reason or time out after 10 minutes.
- **Proposal:** one `GatewayLimits` value (slot wait, keep-alive, client idle) read by both handlers and passed from `BootOptions`. The plan's R3 does the minimum: it passes the existing options through.
- **Safety net:** `gateway.queue-ping.test.ts`, plus a test that a short slot limit refuses on both protocols.
- **Size and risk:** small (`gateway.ts`, `server.ts`, `boot.ts`).
- **Blocks this feature?** No. R3 is in scope.

## MGAP-RP-5: `ModelRouter.route()` and `routeTo()` cannot be cancelled

- **Where:** `turbollm/src/gateway/model-router.ts:228-234` (`loadWhenFree`), `:241` (`route`), `:297` (`routeTo`); callers `gateway/gateway.ts:392`, `:1182`, the Jev endpoints and `link/link-routes.ts`.
- **Problem:** a long wait (a held swap, the swap lock, a load) has no `AbortSignal`, so the work continues after its caller is gone (Concurrency: cancel on scope end).
- **Evidence:** SB-26. A held request whose client left loads its model after the hold and evicts the model just reloaded.
- **Proposal:** `route(model, { embeddings, signal })`. The held wait and the swap-lock queueing leave on abort; a load that has already started runs to its end, as today.
- **Safety net:** `model-router*.test.ts` and `gateway.link.test.ts`, plus a test per wait point with an aborted signal.
- **Size and risk:** medium. The router and its five callers.
- **Blocks this feature?** No. The plan's hold step already ends the wait for `/v1` before `route()`.

## MGAP-RP-6: The generation queue's drain runs in the async context of the request that started it

- **Where:** `turbollm/src/media/queue/generation-queue.ts` (`pump` and `drain`, called from `submit`); the stores it inherits are `auth.ts` `noModelLoads` and `remoteGrant` (`AsyncLocalStorage`, `:1159-1185`).
- **Problem:** every later job of the run executes inside the first submitter's request context. This is a hidden dependency: correctness relies on no code on the drain path ever reading those stores (Structure: concurrency is explicit).
- **Evidence:** today nothing on the path reads them (verified for `GuardGpuHold`, `ComfyGuard` and the backends), so MGAP-C-108 holds. A future check added to the reload path or the backend start would apply a remote credential's "may not load models" to the owner's swap.
- **Proposal:** create an `AsyncResource` with the queue and run `drain` in its scope, so the queue's work runs in its own context.
- **Safety net:** a test in which a remote credential without `models:load` starts the run and the reload still loads the model (MGAP-C-070.5, MGAP-C-080.8).
- **Size and risk:** one file, small.
- **Blocks this feature?** No.

## MGAP-RP-7: `lanAuth` chooses the refusal shape with inline path tests

- **Where:** `turbollm/src/auth.ts` `holdToRemoteGrant` (moved out of `lanAuth` for RTMD-SF-INT-11; the remote-grant branch: the media failure body for `need === 'media:generate' || path === '/api/v1/events'`, otherwise the generic `forbidden` body).
- **Problem:** the refusal policy is spread between `requiredCapability` and ad-hoc conditions in the middleware (One reason to change). The plan must add one more condition (`/v1` media paths keep the generic body).
- **Evidence:** the `/v1` media paths map to `media:generate` but must answer the existing body (`common.md` Errors table, em-010). Without care they would take the media route body, which a test of either shape would catch only by chance.
- **Proposal:** the capability table (RP-8) carries the refusal shape per route group, and `lanAuth` only looks it up.
- **Safety net:** `auth.remote.test.ts`, `auth.lanauth-composed.test.ts`, the parent's `access-capability.test.ts`, and the API's access tests.
- **Size and risk:** one file, medium (every remote credential goes through it).
- **Blocks this feature?** No.

## MGAP-RP-8: Three ways to serve a stored media file

- **Where:**
  - `turbollm/src/media/http/media-routes.ts:61-69` (`/api/v1/media/:id/file`: no `Range`, no ETag);
  - `turbollm/src/media/gallery/transfer/media-transfer-routes.ts:132-160` (`Range`, `If-Range`, ETag);
  - the API's `GET /v1/videos/{id}/content`, which this plan adds with `Range` (MGAP-C-112).
- **Problem:** the same response is built in several places with different capabilities (no copy-paste).
- **Evidence:** the parent's media read cannot seek a video, the gallery's can, and the API needs a third copy of the header logic.
- **Proposal:** one `serveMediaFile(c, store, item, { range: boolean, etag: boolean })` in `media/http/`, used by all three. The plan reuses `byteRange` and keeps the API's copy small, ready to fold in.
- **Safety net:** the gallery transfer suite, the parent media read tests, and the API content tests (`mgap_byte_range`).
- **Size and risk:** three files, small.
- **Blocks this feature?** No.

## MGAP-RP-9: `MediaModule`'s constructor is the composition root, with forward references

- **Where:** `turbollm/src/media/media-module.ts:84-113`. Closures read `this.queue` before it is assigned (`aheadOf: (id) => this.queue.aheadOf(id)`, the `BackendStarter`'s `() => this.queue`), and `local` is used in a closure before its `const` line.
- **Problem:** temporal coupling hidden in construction order (Structure: inject dependencies). Reordering two lines turns a working daemon into a `TypeError` at the first job.
- **Evidence:** every sub-feature adds wiring here (workflows, gallery, and now the API module). Each addition must know which closures run during construction and which run later.
- **Proposal:** a `buildMediaModule(options)` function that constructs the parts in dependency order and passes ready objects. The class keeps only the public surface.
- **Safety net:** `boot.services-wiring.test.ts` and the parent's media suites.
- **Size and risk:** one file plus `media-boot.ts`, medium.
- **Blocks this feature?** No. The API module is built after `MediaModule` in `media-boot.ts`.

## MGAP-RP-10: Two hold waits with different predicates

- **Where:** `turbollm/src/gateway/model-router.ts:169-224` (`heldRequests`, `gpuHoldChanged`, `whileGpuHeld` on `isBlocked() || gpuClaimed()`) beside `turbollm/src/engines/comfy-guard.ts:203-223` (`whenFree` on `waitsForGpu()`, which also counts the reload).
- **Problem:** one rule, "wait until the GPU is free and the model is back", is implemented twice: with a setter-wired wake-up in the router and listeners in the guard (One word per concept; no copy-paste).
- **Evidence:** SB-22 (the router's version misses the reload) and SB-25.
- **Proposal:** the router awaits `comfy.whenFree(signal)` and drops its own set and `gpuHoldChanged` wiring (boot's `onChange` subscription).
- **Safety net:** `model-router.comfy-reload.test.ts` and the parent's `gpu-model-hold*.test.ts`, unchanged, plus the SB-22 test.
- **Size and risk:** the router and `boot.ts`, small.
- **Blocks this feature?** No.

## MGAP-RP-11: `TestBackend.waitForAccepted` waits with no deadline

- **Where:** `turbollm/src/media/test/test-support/test-backend.ts:136-140` (`waitForAccepted`).
- **Problem:** a wait without a deadline (Tests: a missing effect is a failure, never a hang). Every other harness wait (`EventLog.waitFor`, `eventually`) fails at a deadline naming what it waited for.
- **Evidence:** while writing the media API tests, a red run where the endpoint answered at once without making a job hung the whole file until the runner was killed, with no message saying what was missing. The API tests now poll `accepted` with their own deadline instead.
- **Proposal:** `waitForAccepted(count, deadlineMs = 15_000)` rejects with "test-backend accepted N of M jobs" at the deadline, like `EventLog.waitFor`.
- **Safety net:** the parent suites that call it (`gpu-*.test.ts`, `jobs-*.test.ts`), unchanged; they pass when jobs arrive.
- **Size and risk:** one test-support file, used by the parent, workflows, gallery and API suites.
- **Blocks this feature?** No.

## MGAP-RP-12: `IngressCaller` swaps `deps.remote` on the live daemon and restores it per caller

- **Where:** `turbollm/src/media/test/test-support/store-access.ts:44-59` (`IngressCaller.forToken`).
- **Problem:** hidden global state in the harness: each caller replaces the daemon's `deps.remote` and remembers the value it found, so two callers must be closed in reverse order or the ingress stays patched (Structure: every outbound effect through an injected boundary).
- **Evidence:** the API tests open two remote credentials (A and B) in one daemon; their teardown has to close them in reverse order (`bootApiWorld` in `media/api/test/test-support/jobs-api.ts`).
- **Proposal:** one ingress patch per daemon (`RemoteIngress.install(daemon)`, restored once in teardown), and callers that only mint keys on it.
- **Safety net:** the store-access users in `src/media/test`, `media/workflows/test`, `media/gallery/test` and `media/api/test`.
- **Size and risk:** one test-support file and its callers' setup lines.
- **Blocks this feature?** No.

## MGAP-RP-13: `captureDaemonLog` records each console line twice

- **Where:** `turbollm/src/media/test/test-support/jobs-capture.ts:96-125` (`captureDaemonLog`).
- **Problem:** it patches both the console methods and `process.stdout/stderr.write`, and a console call writes to the stream, so one log line becomes two entries (Names: the helper says "one entry per write" and gives two per line).
- **Evidence:** a check that counts lines ("exactly one summary line", MGAP-C-091) cannot use it; the API's log test records the console methods only.
- **Proposal:** record console calls and direct stream writes separately (`consoleLines`, `streamWrites`), or skip stream writes made from inside a patched console call.
- **Safety net:** `jobs-privacy.test.ts` and the other users, which search the lines and do not count them.
- **Size and risk:** one test-support file.

## MGAP-RP-14: The parent's GPU test rig cannot take an engine probe or gateway boot options

- **Where:** `turbollm/src/media/test/test-support/gpu-rig.ts` (`GpuRig.boot` builds its own `StandInEngine`; `configureEngine` and `mockLibrary` are private) and `gpu-stand-in.ts` (the engine script is a fixed string).
- **Problem:** hidden dependencies. The test cannot inject the engine or the daemon's boot options, so `media/api/test/test-support/held-rig.ts` repeats the rig's engine configuration and library mock (no copy-paste). `held-engine.ts` also swaps in its own script by overwriting the stand-in's file on disk.
- **Evidence:** held-text tests need an engine that records requests and answers embeddings, plus the `gateway` boot seam. Neither can be passed to `GpuRig`.
- **Proposal:** `GpuRig.boot` takes `engine?: StandInEngine` and `boot?: BootOptions`. `StandInEngine` takes its script as a constructor argument. `HeldRig` then becomes a thin wrapper over `GpuRig`.
- **Safety net:** the parent's `gpu-*.test.ts` and `media/api/test/held-*.test.ts`, unchanged.
- **Size and risk:** three test-support files, used by the parent GPU tests and the API tests. Small.
- **Blocks this feature?** No.

## MGAP-RP-15: `bootMediaDaemon`'s `boot` option is untyped

- **Where:** `turbollm/src/media/test/test-support/media-daemon.ts` (`MediaBootOptions.boot?: Record<string, unknown>`, cast to `BootOptions`).
- **Problem:** a misspelt boot option (for example `gatway`) is accepted without any error. A test then runs on defaults while believing it set a seam (fail fast at the boundary).
- **Evidence:** the held-streams slot-wait run and the held-other-model runs depend on `boot.gateway` actually arriving.
- **Proposal:** type it as `Partial<BootOptions>`.
- **Safety net:** a type check of every caller.
- **Size and risk:** one file. Small.
- **Blocks this feature?** No.

## MGAP-RP-16: A held stream runs the gateway's handler a second time on a copied context

- **Where:** `turbollm/src/gateway/held-requests.ts` (`heldStream`, `afterHold`, `freshContext`), called from `gateway.ts` `handleMessages` and `gatewayV1Handler` (`afterHold`).
- **Problem:** a held stream has to open before routing. The two handlers cannot be split without a large move (MGAP-RP-1), so a held request runs its handler again after the hold, on a new Hono `Context` whose `req.bodyCache` is copied from the first one. The handler is therefore entered twice (once to the hold point, once after the hold). It also relies on Hono's public `bodyCache` field, and it needs the `afterHold` flag and a `message_start` skip in the messages handler (one level of abstraction; hidden coupling to a framework detail).
- **Evidence:** a held messages stream failed with `TypeError: Response body object should not be disturbed or locked` until the handler got its own context: `streamSSE` sets headers on a context whose answer was already sent.
- **Proposal:** once MGAP-RP-1 exists, the hold becomes one pipeline step between parse and route, and the re-entry, the flag and the context copy go away.
- **Safety net:** `media/api/test/held-*.test.ts`, `gateway*.test.ts`, `anthropic*.test.ts`, unchanged.
- **Size and risk:** follows MGAP-RP-1. Medium.
- **Blocks this feature?** No.

## MGAP-RP-17: Two ways to delete a media item

- **Where:** `turbollm/src/media/store/media-store.ts` (`delete`, which marks the item and leaves its file for `sweepOrphans`, and `deleteNow`, added for `DELETE /v1/videos/{id}`, which also removes the file unless an export pins it).
- **Problem:** one concept, two code paths with different effects on disk (one word per concept). A future change to deletion, such as gallery logging or pins, has to be made in both.
- **Evidence:** MGAP-C-044.3 needs the stored file gone at once. The parent's route leaves it to the sweep.
- **Proposal:** one `delete(id, { removeFile })`, or have the parent's route remove the file at once too, if the gallery's undo window does not need it.
- **Safety net:** `media/test/media-*.test.ts`, the gallery suites and `media/api/test/videos-delete.test.ts`.
- **Size and risk:** one file. Small.
- **Blocks this feature?** No.

## MGAP-RP-18: Who may see a video is decided outside the parent's access rule

- **Where:** `turbollm/src/media/api/videos.ts` (`visible`: a remote caller sees only rows whose `credential` is its key ID, and the job is then read as `OWNER`) beside `turbollm/src/media/domain/access.ts` (`maySee`, which restricts only link credentials).
- **Problem:** two visibility rules for the same records (one source of truth per rule). The API reads jobs as the owner, so a change to `maySee` does not reach the video endpoints.
- **Evidence:** MGAP-C-046 (a remote credential sees its own videos only) has no counterpart in the parent's rule.
- **Proposal:** add the "remote sees its own" rule to `domain/access.ts` behind a flag the API passes, and read jobs with the caller's credential.
- **Safety net:** `media/api/test/videos-visibility.test.ts` and the parent's access tests.
- **Size and risk:** two files. Small.
- **Blocks this feature?** No.

## MGAP-RP-19: The router still has its own wake-up set beside the guard's (follows MGAP-RP-10)

- **Where:** `turbollm/src/gateway/model-router.ts` (`heldRequests`, `gpuHoldChanged`, `whileGpuHeld`).
- **Problem:** SB-22 and SB-25 are fixed in `primaryOrHeld`, the shared fallback for "no model named or auto-swap off" and "unknown alias". It waits on `primaryAway()` (the guard's `waitsForGpu`, plus `isBlocked`). Loads (`loadWhenFree`) still wait on `gpuHeld()` (`isBlocked || gpuClaimed`), because the router tests' guard fakes implement only those two methods. The router therefore has two predicates and its own wait set, woken by `boot.ts`'s `onChange` subscription. A router wait still cannot be cancelled (MGAP-RP-5). `held-requests.ts` waits on the guard directly, so there are three waits in all.
- **Evidence:** MGAP-RP-10, SB-26 (left for later by the owner).
- **Proposal:** as MGAP-RP-10: `whileGpuHeld(signal)` awaits `comfy.whenFree(signal)`, extended to count `isBlocked`, and `held-requests.ts` reuses it.
- **Safety net:** `held-router.test.ts`, `model-router*.test.ts`, the parent's `gpu-model-hold*.test.ts`.
- **Size and risk:** the router, the guard and boot. Small.
- **Blocks this feature?** No.

# Raised by chat-engine-fixes (validation)

Noticed while checking the chat-engine-fixes criteria against the code; none is in that feature's scope.

## CHEF-RP-1: Two web readers of one chat route's refusal body disagree, and the envelope reading is copied

- **Where:** `turbollm/web/src/lib/mgch-api.ts` (`refusalOf`: `category ?? code`, `reason ?? message`), `turbollm/web/src/lib/chat-api.ts` (`req`, `sendMessage`, `continueConversation`: `code`, `message`), and the same `env?.error?.code ?? 'http_error'` block copied 16 times across `agent-api.ts`, `api.ts`, `chat-api.ts`, `code-api.ts`, `folder-files-api.ts`, `jev-api.ts`, `link-api.ts`, `onboarding-api.ts`, `remote-api.ts`, `routine-api.ts`.
- **Problem:** copy-paste of one boundary concern; two readers of `POST /conversations/:id/messages` and `/continue` read different keys (one source of truth broken).
- **Evidence:** on the base commit a refused forced Regenerate or Save & Resend (read by `continueConversation`) toasts "Request failed with status 429." while the same refusal on a forced send (read by `refusalOf`) shows the parent's reason. Raised as an owner question by chat-engine-fixes.
- **Proposal:** one `readRefusal(res): ApiError` in `lib/` that every client uses, reading `code`, `message` and the optional media keys of CHEF-C-101 once.
- **Safety net:** the `*-api` tests, `mgch-api` tests, the forced send and Regenerate web tests, vector `chef_refusal_reading`.
- **Size and risk:** about 12 web files, mechanical; every screen showing an API error depends on it.
- **Blocks this feature?** No.

## CHEF-RP-2: The chat routes' `body()` turns an unparseable request body into `{}`

- **Where:** `turbollm/src/chat/chat-routes.ts` (`body<T>()`, `catch { return {} as T }`), used by `/continue` and other routes.
- **Problem:** a swallowed error: a malformed JSON body is treated as an empty one instead of being refused (fail fast at the boundary).
- **Evidence:** a client sending a truncated `/continue` body gets a plain continue (no `regenerate`, no `edit`), a different action from the one asked, with no error.
- **Proposal:** answer 400 `invalid_input` for a body that does not parse, as the send route's `readCappedJson` already does.
- **Safety net:** characterisation tests of `/continue` with an empty body (must keep working) and with a malformed one.
- **Size and risk:** one file; clients that send no body must still work.
- **Blocks this feature?** No.

## CHEF-RP-3: Three maps from failure category to HTTP status

- **Where:** `turbollm/src/media/http/refusal.ts` (`STATUS`, default 400), `turbollm/src/chat/media/forced-send.ts` (`REFUSAL_STATUS`, default 503), `turbollm/src/chat/media/chat-media-routes.ts` (`STATUS`, default 503).
- **Problem:** one rule held three times with different defaults (one source of truth).
- **Evidence:** a category missing from the chat maps (for example `not_configured` is 503 in all three, but `output_too_large` is 413 on the media routes and 503 on a chat route) answers a different status for the same refusal depending on the route.
- **Proposal:** the chat routes take the status from the parent's map through the chat media port.
- **Safety net:** `forced-refusals.test.ts`, `api-card-retry.test.ts`, the parent's refusal tests.
- **Size and risk:** three files, small.
- **Blocks this feature?** No.

## CHEF-RP-4: Download row actions have no test IDs

- **Where:** `turbollm/web/src/screens/models/DownloadsPanel.tsx` (row Pause, Resume, Cancel, Discard and Dismiss buttons, selected by their labels only).
- **Problem:** UI tests select them by visible label, which changes with wording and language.
- **Evidence:** chat-engine-fixes' flow for media model rows can only assert "no action within `downloads.item`".
- **Proposal:** `downloads.item.pause`, `.resume`, `.cancel`, `.discard`, `.dismiss` test IDs.
- **Safety net:** `DownloadsPanel.test.tsx`.
- **Size and risk:** one file, small.
- **Blocks this feature?** No.

# Raised by route-modules (planning, web-typescript)

## RTMD-RP-1: Credential and hold state is process-wide module state in `auth.ts`

- **Where:** `turbollm/src/auth.ts:1236` (`admissions` WeakMap), `:1247` (`heldStreams` Set), `:1280` (`heldTurns` Set). The route-modules plan adds an ext credential map beside them (plan 2.6).
- **Problem:** hidden global mutable state (code-quality: state that must survive lives where its lifetime matches the requirement, behind an injected boundary).
- **Evidence:** two daemons booted in one test process share these sets. `endStaleStreams(dA)` judges daemon B's streams against daemon A's key list and ends them.
- **Proposal:** a `CredentialHolds` object created by the boot wiring and placed on `Deps`, owning admissions, held streams and held turns; `holdOpen`, `holdTurn` and `endStaleStreams` become its methods.
- **Safety net:** `server.held-streams.test.ts`, `auth.test.ts`, the RTMD revoked-stream flows.
- **Size and risk:** `auth.ts` plus every `holdOpen` caller (chat, Code, events, diagnostics, ext): medium.
- **Blocks this feature?** No.

## RTMD-RP-2: Two presented-key parsers with different header precedence

- **Where:** `turbollm/src/auth.ts:387-393` (`presentedKey`) and `turbollm/src/ext/auth.ts:62-66` (`presented`).
- **Problem:** one rule held twice, and the copies differ (one source of truth). Suspected bug RTMD-SB-3 follows from it.
- **Evidence:** a request with `X-Api-Key: A` and `Authorization: Bearer B` is admitted on A and scoped to B's tenant.
- **Proposal:** `ext/auth.ts` uses `presentedKey`. Alternatively, refuse a request whose headers carry two different keys.
- **Safety net:** `ext/auth.test.ts`, `auth.test.ts` with a two-header case.
- **Size and risk:** two files, small. External integrators that send two headers might change tenant.
- **Blocks this feature?** No.

## RTMD-RP-3: The ext message create forwards through the whole app to reach generate

- **Where:** `turbollm/src/ext/routes.chats.ts:441-483` (`app.fetch(new Request(...))` with an internal-forward token header).
- **Problem:** a second dispatch through every middleware, with a secret header to skip the rate limiter and a response header (`X-Ext-User-Message-Id`) to carry an id back. This is hidden coupling between two routes through the HTTP layer.
- **Evidence:** the audit, request-id and rate-limit middlewares each need special cases for the forward (comments at `:115-160`), and the user message id is exposed on every generate answer.
- **Proposal:** once route-modules has the generate steps as functions (`ext/generate-steps.ts`), message create calls them directly with its own context.
- **Safety net:** `ext/routes.chats.test.ts` forward and audit cases, the RTMD ext corpus.
- **Size and risk:** two modules; behaviour must stay byte-equal on the wire (corpus).
- **Blocks this feature?** No.

## RTMD-RP-4: Code route registration mutates `Deps` and keeps state in a closure

- **Where:** `turbollm/src/code/code-routes.ts:683` (`d.deleteCodeSession = …` inside `registerCodeRoutes`) and `:321` (`compacting` Set in the closure).
- **Problem:** a hidden side effect of registration (a service locator filled in late), and per-session state that only the routes can see.
- **Evidence:** the retention sweep's Code deletion exists only if routes were registered (`deps.ts:149`); a second registration in one process replaces it.
- **Proposal:** the Code wiring (where `CodeRunManager` is built) creates the session deleter and a `CodeCompactions` registry, and passes both to the routes and to `Deps`.
- **Safety net:** `code-routes.delete-cleanup.test.ts`, `code-routes.compacting.test.ts`, `chat/retention.test.ts`.
- **Size and risk:** `code-routes.ts`, `cli.ts` or `boot.ts`, `deps.ts`: small to medium.
- **Blocks this feature?** No (the plan keeps both as they are).

## RTMD-RP-5: `registerCodeRoutesIfSupported` reads `process.platform` directly

- **Where:** `turbollm/src/server.ts:322-323`.
- **Problem:** a platform service read with no injected boundary (code-quality: every outbound effect through an injected boundary).
- **Evidence:** RTMD-C-001.7's "build without Code" can only be booted in a test by overriding `process.platform`, which affects everything else in the test process.
- **Proposal:** pass the platform (or a `codeSupported` flag) into `registerCodeRoutesIfSupported` from the boot.
- **Safety net:** `boot.test.ts`, the RTMD Code presence contract.
- **Size and risk:** two files, small.
- **Blocks this feature?** No.

## RTMD-RP-6: Structural tests that read source files by path

- **Where:** `turbollm/src/chat/chat-routes.test.ts:213-221`, `turbollm/src/chat/chat-agent-routes.body.test.ts:148-164`, `turbollm/src/util/daemon-ticks.test.ts:21-45`, `turbollm/src/ext/openapi.test.ts:157-214`.
- **Problem:** the tests pin where code lives rather than what it does, so a move breaks them with no behaviour change. `daemon-ticks.test.ts` fails on the current base already (`media/workflows/model-downloads.ts` is unlisted).
- **Evidence:** route-modules cannot split the chat routes without changing four of these tests (SPEC-FEEDBACK RTMD-SF-5).
- **Proposal:** replace the C1 text check with the behavioural decision flow, have the body-reader rule scan for any JSON body reader outside `api/`, and key the interval list by symbol or by a marker comment instead of file path.
- **Safety net:** the tests themselves, run before and after.
- **Size and risk:** test-only, small.
- **Blocks this feature?** No, but RTMD-SF-5 must be decided.

## RTMD-RP-7: Code session list reads each conversation twice

- **Where:** `turbollm/src/code/code-routes.ts:476-486` (`db.getConversation(r.convId)` in the filter and again in the map, for every agent run).
- **Problem:** N+1 store reads per sidebar poll (performance).
- **Evidence:** a machine with hundreds of agent runs does 2N conversation reads on every `GET /api/v1/code/sessions`.
- **Proposal:** one store query listing Code sessions with their mode.
- **Safety net:** `code-routes.test.ts` list cases, the RTMD Code corpus.
- **Size and risk:** `db.ts` and the sessions group, small.
- **Blocks this feature?** No.

## RTMD-RP-8: Folder deletion drops a failed blob removal without a trace

- **Where:** `turbollm/src/chat/chat-routes.ts:426` (`d.folderFiles.removeBlobs(files).catch(() => {})`).
- **Problem:** a swallowed error (code-quality: errors). The janitor sweeps later, so it is safe, but it is invisible.
- **Evidence:** a disk-full or permission failure on folder delete leaves no log line, and files linger until the next sweep with no clue why.
- **Proposal:** log one warn line naming the folder and the error (error-surfacing's ERRS-C-101 style).
- **Safety net:** `folders.test.ts` with a failing `removeBlobs`.
- **Size and risk:** one line, small.
- **Blocks this feature?** No.

# Raised while planning error-surfacing · web-typescript

Numbering is local to this feature (ERRS-RP-n). None blocks the plan (`docs/dexter/error-surfacing-web-typescript-plan.md`).

## ERRS-RP-1: No daemon warn boundary; failure lines go straight to `console`

- **Where:** `turbollm/src/engines/comfy-guard.ts:502`, `:686-691`, `:724-725`; `turbollm/src/engines/slot-cache.ts:155-163`, `:182-197`; `turbollm/src/media/backend/forwarding/forwarding.ts:120`, `host-connection.ts:72`, `forwarded-media.ts:152`; `turbollm/src/services/engine-lifecycle.ts:233`; against `ForwardedVerdictsDeps.warn` (`media/nsfw/forwarded-verdicts.ts:27`) and `AttachmentJanitorDeps.log`, which take a sink.
- **Problem:** hidden dependency on a global output (code-quality: every outbound effect behind an injected boundary); two styles side by side.
- **Evidence:** tests must patch `console` to see these lines (the shared capture records each twice today, RP-10); four features (error-surfacing, route-modules RTMD-C-013, chat-engine-fixes CHEF-C-104, downloads-safety) each add failure lines.
- **Proposal:** the `WarnLine` type and `stderrWarn` this plan adds in `src/observability/warn-line.ts`, taken at construction by every unit that writes a failure line; composition roots pass `stderrWarn`.
- **Safety net:** each site's existing suite with an injected recorder; the shared capture for the stderr route.
- **Size and risk:** about ten files, mechanical; other features' new lines should use it.
- **Blocks this feature?** No (this plan introduces the boundary for its own sites only).

## ERRS-RP-2: The attachment janitor sends failures and progress through one stdout sink

- **Where:** `turbollm/src/chat/attachment-janitor.ts:96-139` (`attachment cleanup failed`, `orphan sweep failed`, `thumbnail sweep failed` and the progress lines all via `log`); `turbollm/src/boot.ts:845` (`log: console.log`); `turbollm/src/chat/attachments.ts:326-330`, `:343-350` (`readdir`, `stat`, `unlink` failures swallowed).
- **Problem:** failures written at info level to standard output, and file-system failures swallowed (code-quality: errors).
- **Evidence:** an attachment folder that cannot be read collects nothing, silently, every day.
- **Proposal:** failures through the janitor's `warn` sink (added by this plan for unreadable rows only); `collectGarbage` reports read and removal failures.
- **Safety net:** the janitor and attachment store suites with a failing folder.
- **Size and risk:** two files, small.
- **Blocks this feature?** No.

## ERRS-RP-3: The event channel connection is assembled inline, and its sinks hide stream state

- **Where:** `turbollm/src/events/events-routes.ts:49-74` (`serveEventChannel`, `untilClientLeaves`), `:21-24` (`InvalidationSink`); `turbollm/src/media/events/media-relay.ts:15-17` (`MediaSink`), `:73-78` (`close`).
- **Problem:** one closure owns the subscription, heartbeat, feed and abort wait with no object to end it (code-quality: explicit concurrency, cancel on scope end); a relay cannot end its connection.
- **Evidence:** ERRS-SB-1 (a closed relay leaves the stream open) and ERRS-SB-2 (late abort registration leaks a connection).
- **Proposal:** an `EventChannelConnection` that registers its abort first, owns the heartbeat, subscription and feed, and exposes `end()` to the relay; sinks expose `aborted` and `closed`.
- **Safety net:** the events-routes suite, the parent's progress and store-notice suites, ERRS-C-007 suites.
- **Size and risk:** three files; the Turbo Link façade's media stream uses the same function.
- **Blocks this feature?** No.

## ERRS-RP-4: `ConfigStore.load` does file-system work with no boundary in a 2 275-line module

- **Where:** `turbollm/src/config/config.ts:1055-1086` (`sweepDeadSaveTmps`, over the complexity limit), `:1115-1163` (`load`: `readFileSync`, `statSync`, `writeFileSync`, `chmodSync` inline); the file size (Biome `noExcessiveLinesPerFile`), and `:889`, `:1139` (`dexter-atomic-file-write`).
- **Problem:** untestable side effects and a god module (code-quality: structure, boundaries).
- **Evidence:** the config-load failures of ERRS-C-012 can only be forced through a seam this plan has to add; ERRS-SB-9 (`null` config) sits in the same function.
- **Proposal:** split `config.ts` into schema and defaults, migration, validation and the store; the store takes a `ConfigFiles` boundary for every file operation (this plan adds it for two).
- **Safety net:** the eleven config suites plus a load characterisation over a temp dir.
- **Size and risk:** large; imported across the daemon.
- **Blocks this feature?** No.

## ERRS-RP-5: `slot-cache.ts` keeps a module-level map and a comment-only catch

- **Where:** `turbollm/src/engines/slot-cache.ts:125` (`savesStarted`), `:190-192` (`catch { /* best-effort cleanup */ }`).
- **Problem:** module-level mutable state shared by every guard in the process; swallowed removal failure.
- **Evidence:** two guards in one test process share save counts; a restore file that cannot be removed leaves no trace.
- **Proposal:** move the save counter into the prompt-cache unit gpu-guard-split creates; log the removal failure with the path and code.
- **Safety net:** gpu-guard-split's prompt-cache suites.
- **Size and risk:** small, after gpu-guard-split.
- **Blocks this feature?** No.

## ERRS-RP-6: The delete queue is re-read in full for every delete sent

- **Where:** `turbollm/src/media/backend/forwarding/forwarded-media.ts:180-182` (`nextDelete` reads `queuedDeletes(linkId)[0]`), `forwarded-repository.ts:74-77`.
- **Problem:** quadratic work for a long queue (code-quality: performance), next to the order defect ERRS-SB-4.
- **Evidence:** a device that comes back after deleting many items reads the whole queue once per item.
- **Proposal:** `nextQueuedDelete(linkId)` with `ORDER BY rowid LIMIT 1`.
- **Safety net:** ERRS-C-006 suites.
- **Size and risk:** one query; small.
- **Blocks this feature?** No.

## ERRS-RP-7: Two full host listings on every link return

- **Where:** `turbollm/src/media/nsfw/forwarded-verdicts.ts:126-136` (`catchUp`) and the reconciliation this plan adds (ERRS-C-104).
- **Problem:** the same pages are read twice per reconnect (code-quality: performance, one source of truth).
- **Evidence:** a device with thousands of items pages the host's list twice on every link return.
- **Proposal:** one listing pass in `Forwarding`'s `opened` step that hands each page to both the verdict catch-up and the reconciliation.
- **Safety net:** the MGNB forwarding suites and ERRS-C-010.7 to .10.
- **Size and risk:** two files; touches the nsfw-blur observer contract.

# Raised by chat-engine-fixes (web-typescript planning)

Noticed while writing `docs/dexter/chat-engine-fixes-web-typescript-plan.md`. None is in that feature's diff.

## CHEF-PLAN-RP-1: `ChatTurns` holds every per-chat runtime concern in one 387-line class

- **Where:** `turbollm/src/chat/chat-turns.ts`. It holds the slot, compaction tags, approval waits, generation parks, after-reply side work, reply saves, the heard ledger and turn tracking.
- **Problem:** one type with many reasons to change. It is over the profile's 300-line cap.
- **Evidence:**
  - chat-engine-fixes adds the one-step claim and the request-key registry here;
  - route-modules (RTMD-C-108) changes its side-work path;
  - both features edit one file in the same wave.
- **Proposal:** keep `ChatTurns` as the slot owner (claim, release, stop, slot state). Move the heard ledger, the reply saves and the after-reply side work into their own classes, which the daemon wiring builds beside it.
- **Safety net:** `chat-turns.test.ts`, `boot.chat-turns-wiring.test.ts`, `active-work.test.ts`, the chat route stop and heard tests.
- **Size and risk:** one file split into three or four, with every chat route and the active-work probe as callers. Medium.
- **Blocks this feature?** No.

## CHEF-PLAN-RP-2: Telemetry has no injected file system or clock, and keeps a module-level cache

- **Where:** `turbollm/src/telemetry/daily-usage.ts` (module `cache` map), `queue.ts`, `ledger.ts`, `log.ts`, `consent.ts` (direct `node:fs` and `Date`).
- **Problem:** hidden global state and outbound effects without a boundary.
- **Evidence:**
  - Tests must use real temp folders and permissions to force a failure.
  - The daily-usage cache survives between two daemons in one process.
  - chat-engine-fixes has to add a file port and a failure-log parameter to each function separately.
- **Proposal:** one `TelemetryStore` object per daemon, built by the boot wiring over a `TelemetryFiles` port and a clock. The queue, ledger, sent log and daily usage become its methods, and the `Emitter` and the uploader take it.
- **Safety net:** the existing `telemetry/*.test.ts` suites, plus the chat-engine-fixes telemetry tests.
- **Size and risk:** about eight files. Telemetry is best-effort, so the risk to users is low, but its privacy invariants (validate on enqueue) must be kept.
- **Blocks this feature?** No.

## CHEF-PLAN-RP-3: Detached work with no owner: part Retry follower, skill writing, learn-folder

- **Where:**
  - `turbollm/src/chat/media/chat-media-routes.ts:76-79` (`void follower.follow(...)` without a catch);
  - `turbollm/src/agents/skill-jobs.ts:29-57` (`void (async () => …)()`);
  - `turbollm/src/agents/agent-routes.ts:115-168` (the same pattern).
- **Problem:** fire and forget, with no owner to cancel on stop and no single place where a failure is logged.
- **Evidence:** CHEF-PLAN-SB-4 (an unhandled rejection when a Retry's part cannot be settled), and a daemon stop that cannot wait for these tasks.
- **Proposal:** one background-task runner, built by the daemon wiring, that starts a named task, reports its failure through `agentTasks` and the log, and is awaited (or aborted) at stop. RP-57 asks the same for agent routes; this extends it to the chat media Retry follower and to skill writing.
- **Safety net:** the Retry and Details tests (`api-card-retry.test.ts`), the skill task tests, and a stop-during-task test.
- **Size and risk:** three call sites and one new class. Small.
- **Blocks this feature?** No.

## CHEF-PLAN-RP-4: `Deps.agentTasks` is optional, so every task report is wrapped in `if (taskId)`

- **Where:** `turbollm/src/deps.ts:108`, and the call sites in `skill-jobs.ts` and `agent-routes.ts`.
- **Problem:** optional members of a service locator (RP-13), and silent branches.
- **Evidence:** CHEF-PLAN-SB-9: without the registry, a skill or learn-folder failure leaves no trace.
- **Proposal:** make the task state a required wiring member, with a no-op-free test double. Or have the runner of CHEF-PLAN-RP-3 own it.
- **Safety net:** the agent route and skill tests.
- **Size and risk:** `Deps` and its hand-built test copies (about 25 files). Medium, mechanical.
- **Blocks this feature?** No.

## CHEF-PLAN-RP-5: `MediaModule`'s constructor starts the forwarding connection

- **Where:** `turbollm/src/media/media-module.ts:110, 192-196` (`forwardingFor` calls `forwarding.start()`).
- **Problem:** a hidden side effect in a constructor. Building the module opens a network connection.
- **Evidence:**
  - a test that only needs the module's wiring on an android-platform build starts a host connection;
  - error-surfacing (ERRS-C-105) and chat-engine-fixes (the availability owner) both change this wiring.
- **Proposal:** the constructor wires the module, and `bootMedia` calls `module.start()` after `recover()`.
- **Safety net:** the forwarding boot tests (`forward-setup.test.ts`, `forward-link-drop.test.ts`).
- **Size and risk:** two files. Small.
- **Blocks this feature?** No.

## CHEF-PLAN-RP-6: `MediaStatusBoard.known()` starts a read from inside a getter

- **Where:** `turbollm/src/media/media-status.ts:65-78` (`known()` calls `refresh()`, which runs `read()` in the background).
- **Problem:** a hidden side effect in a read, plus a fire-and-forget whose failure is only a warn line.
- **Evidence:** `/api/v1/status` polling every few seconds triggers backend probes as a side effect of composing its answer, which is one source of the concurrent probes behind CHEF-PLAN-SB-2.
- **Proposal:** with the chat-engine-fixes availability owner in place, `known()` composes from the owner only. The watch, or an explicit boot read, fills the owner the first time.
- **Safety net:** the status board tests and the `/api/v1/status` media block tests.
- **Size and risk:** one file. Small.

# Raised by test-support (planning, web-typescript)

Seen while planning `docs/dexter/test-support-web-typescript-plan.md`. None blocks the feature.

## TSUP-RP-1: Telemetry switch saved and restored separately by six boot helpers

- **Where:** `turbollm/src/test-support/test-daemon.ts:21-72`, `src/media/test/test-support/forward-restart.ts:34-67`, `progress-restart.ts:48-53`, `gpu-rig.ts:378-398`, `store-access.ts:247-266`, `src/media/workflows/test/test-support/workflow-world.ts:173-174`.
- **Problem:** hidden global state (`process.env.TURBOLLM_TELEMETRY`) is changed in six places, with two policies: a running count, and "restore what I saw".
- **Evidence:** TSUP-SB-3: a second `stop()` restores the variable while another daemon runs.
- **Proposal:** one owner of the switch (count-based, idempotent per daemon) used by the one boot builder of TSUP-C-020. Section 4.2 of the plan removes five of the six. `test-daemon.ts` keeps the owner.
- **Safety net:** the daemon suites. A test that two daemons and a double stop leave the variable `off` until the last stops.
- **Size and risk:** test support only.
- **Blocks this feature?** No.

## TSUP-RP-2: Four condition-wait helpers

- **Where:** `gpu-rig.ts eventually`, `jobs-capture.ts:136-143 waitUntil`, `progress-jobs.ts:105-118`, `forward-wait.ts:1-20`.
- **Problem:** one concept with four shapes and messages; `waitUntil` measures with `Date.now()` (wall clock).
- **Evidence:** TSUP-C-010.4 has to inspect each separately.
- **Proposal:** all delegate to `test-support/deadline.ts` (plan 4.1), keeping their names.
- **Safety net:** the suites that use them.
- **Size and risk:** four small files.
- **Blocks this feature?** No.

## TSUP-RP-3: `TestBackend.accept` starts the render fire-and-forget

- **Where:** `turbollm/src/media/test/test-support/test-backend.ts:124` (`void this.render(run)`).
- **Problem:** fire and forget. An exception in `render` (for example a listener throwing) becomes an unhandled rejection with no job context.
- **Evidence:** not seen failing; a listener error would surface far from the job.
- **Proposal:** keep the render promise per running job. On rejection, emit a `failure` event naming the job.
- **Safety net:** the parent's job lifecycle suites.
- **Size and risk:** one file.
- **Blocks this feature?** No.

## TSUP-RP-4: `writeFileAtomicSync` swallows the temp-file clean-up failure

- **Where:** `turbollm/src/util/atomic-write.ts:19` (`catch { /* best-effort */ }`).
- **Problem:** a swallowed error. When both the write and the clean-up fail, the clean-up's cause is lost.
- **Evidence:** no failure seen; the quality rule names empty catches.
- **Proposal:** attach the clean-up error to the thrown one (`AggregateError` or `cause`).
- **Safety net:** `atomic-write.test.ts` and the TSUP characterisation.
- **Size and risk:** one production file. TSUP-C-001.6 allows only the input type change, so this is not done now.
- **Blocks this feature?** No.

## TSUP-RP-5: The daemon teardown swallows three failures

- **Where:** `turbollm/src/boot.ts:1306-1318` (`db.close`, `closeAllConnections`, `closeTerminalSockets` in `catch { /* best-effort */ }`).
- **Problem:** swallowed errors in the one teardown; a store that fails to close is invisible.
- **Evidence:** TSUP-SB-1 shows work continuing after close. A close failure would be just as silent.
- **Proposal:** log each failure with its step, then continue.
- **Safety net:** the boot and restart suites.
- **Size and risk:** `boot.ts`, shared by every daemon path.
- **Blocks this feature?** No.

## TSUP-RP-6: The chat session uses fixed timers for follow-up work

- **Where:** `turbollm/web/src/lib/chat-session.ts:167` (notify burst `setTimeout(…, 0)`), `:383` (`onActiveReplyDone` after 80 ms), `:538` (invalidate after 400 ms).
- **Problem:** time read and scheduled directly (no injected clock), so tests must either wait on real time or fake the global timers.
- **Evidence:** the three fixed delays of `use-chat-session.test.tsx` (TSUP-C-011.2).
- **Proposal:** give `ChatSession` an injected scheduler, with the real timers by default.
- **Safety net:** `use-chat-session.test.tsx`, the chat session suites.
- **Size and risk:** one web file. Production, so out of TSUP scope.
- **Blocks this feature?** No.

## TSUP-RP-7: `runOrphanSweep` builds the janitor through a cast

- **Where:** `turbollm/src/media/test/test-support/store-fixture.ts:220-226`.
- **Problem:** `daemon.deps as unknown as {...}` and `deps as unknown as AttachmentJanitorDeps` hide a dependency mismatch from the type checker.
- **Evidence:** a renamed `sweepOrphans` fails only at runtime, through the assertion.
- **Proposal:** type `deps.media.store` as the public `MediaStore` and pass exactly the janitor's declared deps.
- **Safety net:** the store sweep suites.
- **Size and risk:** one test-support file.
- **Blocks this feature?** No.

## TSUP-RP-8: An archive import cannot be stopped

- **Where:** `turbollm/src/media/gallery/import/archive-import.ts:51-109`, `turbollm/src/boot.ts:1284-1320`.
- **Problem:** long work with no cancellation tied to the daemon's lifetime (concurrency: cancel on scope end).
- **Evidence:** TSUP-SB-1.
- **Proposal:** `ArchiveImports` takes an abort signal from the media module's stop. `close()` waits for running imports to end before the store closes.
- **Safety net:** MGGL-C-043.2 made deterministic, and the TSUP import characterisation.
- **Size and risk:** two production files, shared with media-store-integrity.
- **Blocks this feature?** No.

# Raised by test-support (test authoring, web-typescript)

Seen while writing the failing tests of test-support. Entries already covered by a TSUP criterion are not repeated.

## TSUP-RP-9: `chat-media-rig.ts` repeats the GPU rig's engine set-up and overwrites the stand-in script

- **Where:** `turbollm/src/chat/media/test/test-support/chat-media-rig.ts:161-165` (library mock, own boot, write of `stand-in-engine.js` at :163).
- **Problem:** copy-paste of `gpu-rig.ts` and `held-rig.ts`, and a second writer of the stand-in script (shared state on disk).
- **Evidence:** the TSUP-C-022.3 scan (`gpu-rig-injection.test.ts`, "no helper other than the stand-in engine writes to a stand-in's script file") lists it; the seam plan section 4.3 names only `held-engine.ts`.
- **Proposal:** boot through `GpuRig.boot(t, { engine: new StandInEngine(CHAT_MEDIA_SCRIPT), boot })` like the held rig.
- **Safety net:** the chat media suites that use the rig.
- **Size and risk:** one test-support file.
- **Blocks this feature?** Yes for TSUP-C-022.3 as scanned: the plan must add this file to section 4.3, or the scan stays red.

## TSUP-RP-10: Fixed delays in web test support outside the ten named ones

- **Where:** `turbollm/web/src/test/mggl-gallery-daemon.ts:486` (`settle`, 20 ms), `web/src/test/mgch-card-scene.ts:198` (`holdNextCancel`, 20 ms), `web/src/media/nsfw/blur-surfaces.test.tsx:232-235` (20 ms after release).
- **Problem:** timing used as a wait for an effect.
- **Evidence:** the same pattern caused the use-chat-session flake (base run 4 of the SB-2 series).
- **Proposal:** wait on the effect (`waitFor`) or the table's hold release.
- **Safety net:** the gallery, card and blur suites.
- **Size and risk:** three files.
- **Blocks this feature?** No.

## TSUP-RP-11: `installFakeDaemon().uninstall()` removes every global stub

- **Where:** `turbollm/web/src/test/mgen-fake-daemon.ts:363` (`vi.unstubAllGlobals()`).
- **Problem:** hidden side effect: uninstalling one layer removes stubs other layers or the test installed.
- **Evidence:** layers installed after it silently lose their `fetch` stub when it uninstalls first.
- **Proposal:** the route table (TSUP-C-040) owns the only stub and its removal; layers unregister their routes only.
- **Safety net:** `fake-daemon-table.test.tsx`.
- **Size and risk:** one file.
- **Blocks this feature?** No.

## TSUP-RP-12: Module-level mutable state in the two formerly flaky web test files

- **Where:** `turbollm/web/src/screens/ChatScreen.streaming.test.tsx:78-210` (mock state reset by hand in `beforeEach`; ten Biome `useYield` findings on throwing generator stubs at 390, 403, 420, 500, 525, 587, 640, 666, 704, 733, present at Base); `turbollm/web/src/lib/use-chat-session.test.tsx:9` (`followCalls` never reset, so test 1 depends on order), `:65-67` (toggles `IS_REACT_ACT_ENVIRONMENT` by hand).
- **Problem:** global mutable state in tests; lint findings left in place.
- **Evidence:** order-dependent assertions; ten lint errors on the file.
- **Proposal:** build the mocks per test from a factory; reset `followCalls` in `beforeEach`; write the stubs as `async function*` that yield nothing before throwing, or plain functions returning a rejecting iterator.
- **Safety net:** the 20-run series of both files.
- **Size and risk:** two test files.
- **Blocks this feature?** No.

## TSUP-RP-13: Busy polls in daemon test waits

- **Where:** `turbollm/src/media/test/test-support/jobs-capture.ts:137-142` (`waitUntil`), `forward-wait.ts:20-29` (`until`), `src/test-support/test-daemon.ts:75-81` and `forward-restart.ts:72-80` (bind wait), `src/media/api/test/test-support/held-engine.ts:40` (`whenChatFree` polls `control.json` every 25 ms), `gpu-rig.ts:260` (`watchStarts` `delay(POLL_MS)`).
- **Problem:** polling on every event-loop turn or on a fixed period instead of being told; burns CPU on a shared machine.
- **Evidence:** the waits spin for their whole duration; TSUP-RP-2 covers only their four shapes.
- **Proposal:** subscribe to the event (daemon `listening`, event log, file watcher) and keep the deadline of `deadline.ts`.
- **Safety net:** the suites using them.
- **Size and risk:** five test-support files.
- **Blocks this feature?** No.

## TSUP-RP-14: Casts hide drift between test doubles and production types

- **Where:** `turbollm/src/media/test/test-support/gpu-guard-double.ts:59-82` (`as unknown as Manager`, `as unknown as CountedGuard`), `media-daemon.ts:111` (config cast to `Record<string, Record<string, unknown>>`), `store-access.ts:48` (`deps as unknown as { remote?: unknown }` though `Deps.remote` is public, `deps.ts:100`).
- **Problem:** the type checker cannot see a double drift from the type it stands for.
- **Evidence:** a renamed production member fails only at run time.
- **Proposal:** type the doubles as `Pick<…>` of the production interfaces; write `mediaGeneration` through the typed `Config`; assign `deps.remote` without a cast.
- **Safety net:** the GPU gate, media daemon and access suites.
- **Size and risk:** three test-support files; `gpu-guard-double.ts` is shared with gpu-guard-split.
- **Blocks this feature?** No.

## TSUP-RP-15: `nsfw` worker-order waits a fixed 1.5 s for things that must not happen

- **Where:** `turbollm/src/media/nsfw/test/worker-order.test.ts:20-24` (`quiet()`, `QUIET_MS = 1500`).
- **Problem:** an observation window measured in real time (TSUP-SF-3 class).
- **Evidence:** adds 1.5 s per use and can pass by luck on a slow machine.
- **Proposal:** drive the worker with the manual clock and assert after the clock passes the window.
- **Safety net:** the worker-order suite.
- **Size and risk:** one test file.
- **Blocks this feature?** No.

## TSUP-RP-16: Twenty-two daemon tests hand-roll their own stdout and stderr capture

- **Where:** for example `turbollm/src/cli-launch.home.test.ts:45-54`, `cli-launch.pi-search.test.ts:139-155`, `chat/db.test.ts`, `util/tether.test.ts`.
- **Problem:** copy-paste of global patching, each with its own restore.
- **Evidence:** inspect:tsup-one-log-capture had to be narrowed to media test sources and `test-support/` modules to stay within the feature.
- **Proposal:** move them to `captureDaemonLog` once it records entries.
- **Safety net:** each file's own tests.
- **Size and risk:** twenty-two test files outside the feature.
- **Blocks this feature?** No.

## TSUP-RP-17: `close()` leaves `daemon.pid` behind for an in-process daemon

- **Where:** `turbollm/src/boot.ts:1098` writes the pid file; only `cli.ts:527` removes it.
- **Problem:** stale state after a stop; anything reading the pid file in process cannot tell a stopped daemon from a running one.
- **Evidence:** plan 4.4's `editStoppedStore` rule ("refuse while daemon.pid names this process") would refuse every stopped in-process daemon's folder.
- **Proposal:** remove the pid file in `close()`; until then `editStoppedStore` keeps its own registry of running test daemons.
- **Safety net:** the boot and restart suites, `storage-probe.test.ts`.
- **Size and risk:** production `boot.ts`; out of TSUP scope.
- **Blocks this feature?** No (the implementer uses a registry).

# Raised by test-support (implementation, web-typescript)

## TSUP-RP-18: The gallery boot seam types its thumbnail maker as `unknown` and checks it by duck typing

- **Where:** `turbollm/src/media/gallery/gallery-module.ts:26` (`thumbnailMaker?: unknown`), `:53` and `:72-74` (`isMaker`).
- **Problem:** a boot option typed `unknown` and narrowed at run time; a test passing a maker of the wrong shape silently gets the real decoder instead of a type error (the type checker cannot see the seam).
- **Evidence:** the same pattern let a misspelt boot key reach the media test daemon unseen (TSUP-C-021.1); here a maker whose method is misnamed is ignored with no failure.
- **Proposal:** type the option as `ThumbnailMaker` and drop `isMaker`; the test-support `MediaSeam` then type-checks it.
- **Safety net:** the gallery thumbnail suites (`src/media/gallery/test/thumbnails*.test.ts`) and `boot-seam.test.ts`.
- **Size and risk:** one production file plus the test seams that pass a maker.
- **Blocks this feature?** No.

## TSUP-RP-19: The telemetry switch is a module-level mutable record

- **Where:** `turbollm/src/test-support/test-daemon.ts:22` (`let telemetryBefore`), read and reset at `:29-30` and `:117-120`.
- **Problem:** hidden global mutable state shared by every boot helper in the process; its life is "first holder to last release", which no type shows.
- **Evidence:** TSUP-SB-3 came from the same state handled in two places; `holdTelemetryOff()` now owns it, but any new helper can still reach the module variable.
- **Proposal:** a `TelemetrySwitch` class instance exported once (`hold(): () => void`), with the saved value and count as private fields.
- **Safety net:** `media-daemon-stop.test.ts` (double stop) and the boot-seam suite.
- **Size and risk:** one test-support file.
- **Blocks this feature?** No.

## TSUP-RP-20: `tunnelIngress()` builds a partial `RemoteControl` through a cast

- **Where:** `turbollm/src/media/test/test-support/store-access.ts:60-67` (`{ ingressPort, activeProvider, url, state } as RemoteControl`).
- **Problem:** a test double typed by a cast (TSUP-RP-14 class): a new required member of `RemoteControl` is not flagged.
- **Evidence:** auth.ts reads only these four members today; nothing makes the double fail when it reads a fifth.
- **Proposal:** type the double as `Pick<RemoteControl, 'ingressPort' | 'activeProvider' | 'url' | 'state'>` and narrow `deps.remote` to that pick where auth reads it.
- **Safety net:** `ingress-callers.test.ts`, `store-access.characterisation.test.ts`, the access suites.
- **Size and risk:** one test-support file, possibly `deps.ts` typing.
- **Blocks this feature?** No.

## TSUP-RP-21: The workflow world writes its own boot config next to `writeTestDataDir`

- **Where:** `turbollm/src/media/workflows/test/test-support/workflow-world.ts:122-129` (data folder, `config.json` with `defaultEngineSeeded`, `modelDirs`, `openBrowserOnStart`) and `:152-160` (`mediaGeneration` and `comfyui` through `as unknown as Record<string, Record<string, unknown>>`).
- **Problem:** copy-paste of the boot data-folder writer of `test-daemon.ts` (`writeTestDataDir`), and a second config cast (TSUP-RP-14).
- **Evidence:** the world now boots through `bootWithSeam`, so only the data-folder writer remains duplicated.
- **Proposal:** `writeTestDataDir((c) => { ... })` with typed `c.mediaGeneration` and `c.comfyui` updates.
- **Safety net:** the `src/media/workflows/test` suites.
- **Size and risk:** one test-support file.
- **Blocks this feature?** No.

## TSUP-RP-22: `ChatMediaRig` still boots outside `GpuRig.boot`

- **Where:** `turbollm/src/chat/media/test/test-support/chat-media-rig.ts` (boot through `bootMediaDaemon` inside `FixtureLibraries.of(t).whileBooting`).
- **Problem:** the engine and library set-up are now shared (TSUP-RP-9's in-scope part), but the boot, reboot and stop paths are still a second copy of the GPU rig's.
- **Evidence:** `api-card-retry.test.ts` reboots on a crash image inside a chat-media test, which is why `FixtureLibraries` falls back to the last-booted models for an unknown scanner.
- **Proposal:** `GpuRig.boot(t, { engine: new StandInEngine(SCRIPT_ENGINE_SOURCE), ... })` and expose the chat-only helpers on top; drop the fallback once every reboot goes through the rig.
- **Safety net:** the `src/chat/media/test` suites.
- **Size and risk:** one test-support file plus its users.
- **Blocks this feature?** No.

## TSUP-RP-23: Fixed 20 ms and 25 ms waits remain in the web fake daemon layers

- **Where:** `turbollm/web/src/test/mgch-chat-daemon.ts` (`settle()` after `LiveTurn.push/end/drop`, `publishJob`, `emit`), `web/src/test/mggl-gallery-daemon.ts` (`settle` after every notice), `web/src/test/mgch-card-scene.ts` (`holdNextCancel` release), `web/src/test/fake-xhr.ts` (25 ms per upload step).
- **Problem:** timing used as a wait for an effect (TSUP-RP-10 class); the holds now have deadlines, but the waits after them are still fixed.
- **Evidence:** the use-chat-session flake came from the same pattern; every push costs 20 ms in hundreds of web tests.
- **Proposal:** flush with `act(async () => {})` plus a `waitFor` on the effect the caller needs; drive the upload steps from the test (`stepUpload()`).
- **Safety net:** the chat, gallery, card and import suites, and the 20-run series.
- **Size and risk:** four test-support files, many callers.
- **Blocks this feature?** No.

## TSUP-RP-24: Gallery scenes seed an item twice

- **Where:** `turbollm/web/src/test/mggl-scenes.ts` (`chatWithMedia` seeds an item it does not find) and its callers in `web/src/media/gallery/*.test.tsx` and `web/src/media/chat/chat-video-address.test.tsx`, which then `seed` the same ID with its references and created time.
- **Problem:** the second seed silently replaces the first; the item's job ID matches the chat's part only because both use the default `job-<id>`.
- **Evidence:** a caller that gives the later seed its own `jobId` breaks the TSUP-C-041.2 rule with no error.
- **Proposal:** `chatWithMedia` takes the item fields in its plan (`media: { id, type, createdAt, refs }`) and seeds once; callers drop their second seed.
- **Safety net:** `media-store.test.tsx`, the gallery delete and open-in-chat suites.
- **Size and risk:** one scene module and about eight test call sites.
- **Blocks this feature?** No.

## TSUP-RP-25: `serveDownloads` keeps a parameter it no longer uses

- **Where:** `turbollm/web/src/test/mgwf-ui-downloads.ts` (`serveDownloads(_daemon, rows)`), called from `web/src/media/workflows/WorkflowsSection.downloads.test.tsx:167,180`.
- **Problem:** dead parameter; the route table records the requests, so the daemon is not needed.
- **Evidence:** kept so the committed failing tests' set-up lines stay unchanged.
- **Proposal:** drop the parameter and the two call-site arguments.
- **Safety net:** the downloads suite.
- **Size and risk:** one helper, two call sites.
- **Blocks this feature?** No.

## TSUP-RP-26: A restart's boot-time events other than verdicts can still be sent before the caller subscribes

- **Where:** `turbollm/src/media/test/test-support/media-boot-seam.ts` (`bootOnUsedFolder`, `JudgingHold`), `forward-restart.ts`, `progress-restart.ts`; the daemon event channel (`GET /api/v1/events`) keeps no replay.
- **Problem:** hidden ordering dependency. A boot on a used folder starts background work at once, and a test that subscribes after the boot returns misses whatever that work sends first. `JudgingHold` holds only the nsfw judging (through the classifier runtime seam); job resumption, forwarding catch-up and other boot work are not held.
- **Evidence:** MGNB-C-010.2/010.3/010.12 failed with no `media.verdict` within 15000 ms when the boot also waited for the model scan (53e17c23), and once under suite load with no scan wait at all.
- **Proposal:** a boot seam on the daemon that defers background start until a call (`BootOptions.holdBackground` released by the test), or event replay from a cursor on the event channel; then drop `JudgingHold`.
- **Safety net:** `persistence.test.ts`, `progress-restart.test.ts`, `forward-restart-seams.test.ts`, `api-card-retry.test.ts`, run 10 times each.
- **Size and risk:** daemon boot (`boot.ts`, `media-boot.ts`) and the restart helpers; every restart test depends on them.

## GPGS-RP-1: The slot-cache save and restore turn every failure into `false`, and the restore's file cleanup swallows its error

- **Where:** `turbollm/src/engines/slot-cache.ts:132-197` (`saveSlot`, `restoreSlot`), the comment-only `catch` around `rmSync` at `:190-193`.
- **Problem:** errors are flattened to a boolean, and one failure is swallowed with no log (code-quality: errors).
- **Evidence:** the guard's failed-restore warning (GPGS-C-103.5) can name the model but not the reason, which `restoreSlot` logs separately under `[slot-cache]` without the model; a cleanup failure that keeps stale cache files on disk leaves no trace until the TTL sweep.
- **Proposal:** return a result (`{ ok: true } | { ok: false, reason }`) so the caller logs one line with the model and the reason; log the cleanup failure at warn.
- **Safety net:** `slot-cache.test.ts`, `comfy-guard.stand-in.test.ts` (GPGS-C-006, GPGS-C-103.5), `comfy-guard.restore-wait.test.ts`.
- **Size and risk:** two files (`slot-cache.ts`, `comfy-guard-prompt-cache.ts`), small. Error-surfacing is the planned feature for it.
- **Blocks this feature?** No.

## GPGS-RP-2: What remains in the split ComfyUI guard

- **Where:** `turbollm/src/engines/comfy-guard.ts` (`leaseMinutesFromEnvironment`, `emitInvalidation('status')`, `snapshot()` `held` and `blocked`), `comfy-guard-holders.ts` (`whenFree`).
- **Problem:** (1) the lease length still falls back to `TURBOLLM_COMFY_LEASE_MIN`, now read when the guard is built instead of at module load (RP-12 is only half done: boot could pass it as `leaseMinutes`); (2) the held change is announced on the process-wide bus (RP-6); (3) `held` and `blocked` are the same value (RP-11); (4) `whenFree` with an already aborted signal waits for the GPU (GPGS-SB-4).
- **Evidence:** see RP-6, RP-11, RP-12 and the plan's GPGS-SB-4.
- **Proposal:** boot reads the environment and passes `leaseMinutes`; the rest as their own entries say (GPGS-SB-4 is the owner's "fix later").
- **Safety net:** the GPGS characterisation suites (`comfy-guard.characterisation.test.ts`, `comfy-guard.stand-in.test.ts`, `comfy-guard.construction.test.ts`).
- **Size and risk:** small, inside the five guard files and `boot.ts`.

# Raised by downloads-safety

Raised while planning downloads-safety · web-typescript at `731a03c0` (`docs/dexter/downloads-safety-web-typescript-plan.md`). Numbers carry the DLSF- prefix. Where an earlier entry already covers the problem, the entry here only records what changes for this feature.

## DLSF-RP-1: Split the download manager behind its public module (supersedes the scope of workflows RP-32 and RP-47 for this feature)

- **Where:** `turbollm/src/downloads/downloads.ts` (1 820 lines; `DownloadManager.run` `:934-1238`, 305 lines; `enqueue` `:323-467`, 145 lines; both over the complexity cap).
- **Problem:** one class holds HF address parsing, queueing, destinations, the disk rule, ranged resume and reply judgement, checksums, the finish, provenance, the held rescan and the list file (one reason to change becomes many). Every downloads-safety outcome (exclusive finish, warnings, bounded restart, row options, seams) would land inside `run()`.
- **Evidence:** the profile's per-file check reports 5 biome findings and 2 rule findings on this file; downloads-safety's scope names workflows RP-32 and RP-47.
- **Proposal:** the thirteen files of the plan's section 5.2 (`download-manager.ts`, `enqueue-targets.ts`, `hf-addresses.ts`, `file-transfer.ts`, `resume-reply.ts`, `final-name.ts`, `disk-guard.ts`, `download-list.ts`, `provenance.ts`, `library-rescan.ts`, `destinations.ts`, `download-warnings.ts`, `download-seams.ts`); `downloads.ts` re-exports today's public names so importers do not change. A pure move first, then the new outcomes.
- **Safety net:** the existing download test files and the downloads-safety characterisation suite (contracts DLSF-C-001 to DLSF-C-012), green on the baseline before the move and after it.
- **Size and risk:** one file into thirteen, no importer changes; medium risk, held by characterisation.
- **Blocks this feature?** Yes, by the quality ratchet: the new outcomes cannot be added to `run()` without raising its findings.

## DLSF-RP-2: Move the streaming multipart reader out of the media module

- **Where:** `turbollm/src/media/http/multipart.ts` (`readMultipart`, `multipartBoundary`), used by four media files; `turbollm/src/api/engine-registry-routes.ts:147-221` buffers the engine zip with `bodyLimit`, `parseBody` and `Buffer.from(await file.arrayBuffer())`.
- **Problem:** a general HTTP helper lives in a feature module, so the engine upload would have to import from `media/` to stream (layering); the engine route keeps the upload two to three times in memory.
- **Evidence:** DLSF-C-042.1 bounds the upload's memory; the engine route is the only multipart reader that buffers.
- **Proposal:** move the file to `turbollm/src/http/multipart.ts` unchanged, update the four media imports, and stream the engine upload through it to a staging file.
- **Safety net:** the media upload tests that drive `readMultipart`; the engine zip upload tests.
- **Size and risk:** one moved file, five import lines; low.
- **Blocks this feature?** Yes, for the streamed upload (plan step 7).

## DLSF-RP-3: Remove the module-wide download client once tests pass it to the constructor

- **Where:** `turbollm/src/downloads/downloads.ts:147-153` (`let downloadGet`, `setDownloadGetForTests`); `turbollm/src/media/workflows/test/test-support/model-host.ts` (sets it on start, resets to `httpGet` on stop).
- **Problem:** process-wide mutable test state (`no-module-let`); a test that sets it leaks into every manager in the process; ModelHost's reset overwrites whatever an enclosing test had set (workflows RP-36).
- **Evidence:** DLSF-C-103 requires per-manager sources and the nested restore; downloads-safety keeps the setter only while the existing tests move.
- **Proposal:** after the test author moves the tests onto the constructor's `get` seam, delete `setDownloadGetForTests` and the `let`.
- **Safety net:** every download and workflows test.
- **Size and risk:** two production lines and the test files that call the setter; low.
- **Blocks this feature?** No.

## DLSF-RP-28: The booted daemon's download manager can be given a source only through the module seam

- **Where:** `turbollm/src/boot.ts:283-288` (`new DownloadManager(...)` with no seams); `turbollm/src/boot.auto-load-wiring.test.ts` "a completed download rescans the library" (calls `setDownloadGetForTests` before `bootTestDaemon`).
- **Problem:** the boot builds the manager with the system's seams and exposes no way to pass its own (outbound effects not behind an injected boundary at the boot level). The only way to finish a download on a test daemon is the process-wide setter DLSF-RP-3 removes, so that removal is blocked by this test.
- **Evidence:** the wiring test used to call a private `onComplete` field, which broke with no compile error when the callback moved into `LibraryRescan`; the replacement drives a real completed download but has to reach the source through module state.
- **Proposal:** let `BootOptions` (test-only, like `listenPort`) carry `Partial<DownloadSeams>` and pass it to `new DownloadManager`; move the wiring test onto it, then do DLSF-RP-3.
- **Safety net:** `boot.auto-load-wiring.test.ts` and the downloads route tests on a test daemon.
- **Size and risk:** `boot.ts`, `test-support/test-daemon.ts`, one test; low.
- **Blocks this feature?** No.

## DLSF-RP-29: raw-tmp-guard reads a one-line `/** ... */` comment as code

- **Where:** `turbollm/src/test-support/raw-tmp-guard.test.ts` `isCommentLine` (only `//` and `*` starts count as comments).
- **Problem:** a check that misfires on comments: a doc comment naming the temporary-folder call is reported as a raw temp use, so authors reword true comments to satisfy the guard.
- **Evidence:** `engines/test/dlsf-zip-staging.test.ts:26` was flagged for a doc comment; the code below it already uses `tmpDir()`.
- **Proposal:** treat lines starting with `/*` as comment lines too, or scan the TypeScript AST as `raw-spawn-sites.ts` does; add a fixture test for both comment forms.
- **Safety net:** the guard's own run before and after (same offender list apart from comment-only lines).
- **Size and risk:** one test-support file; low.
- **Blocks this feature?** No.

## DLSF-RP-4: One archive reader for the gallery import and the engines

- **Where:** `turbollm/src/media/gallery/zip/zip-reader.ts` (file-based, no flags, no CRC check, no link support) and `turbollm/src/engines/zip-reader.ts` (buffer-based until this feature).
- **Problem:** two readers of the same format with different checks (one source of truth); a fix in one does not reach the other.
- **Evidence:** DLSF-C-107 states the one-reader guidance; gallery RP-8 raised the memory side.
- **Proposal:** once the engines reader reads from a file (plan step 7), move the gallery import onto it and delete the gallery reader. Requires `engines/zip-reader.ts` to stay a leaf, or a move to `src/zip/`.
- **Safety net:** the gallery import tests and the engines zip tests.
- **Size and risk:** two files and the gallery import; medium (import answers for odd archives may change).
- **Blocks this feature?** No.

## DLSF-RP-5: Swallowed errors in engine install clean-up

- **Where:** `turbollm/src/engines/zip-install.ts:202`, `:236`, `:303`, `:333`, `:339`, `:411`, `:469` (empty or comment-only `catch` blocks in the clean-up of abandoned installs and partial extractions).
- **Problem:** a clean-up that fails leaves folders behind with no trace (`no-empty-catch`).
- **Evidence:** the profile's rule scan counts 4 rule findings in this file.
- **Proposal:** report each failed clean-up as one `[engines] <operation> failed: <message>` warning, the same shape as DLSF-C-021.
- **Safety net:** `zip-install.test.ts`, `zip-install.gc.test.ts`.
- **Size and risk:** one file; low.
- **Blocks this feature?** No.

## DLSF-RP-6: Extract the run log answer from the diagnostics routes

- **Where:** `turbollm/src/api/diagnostics-routes.ts:276-282` (`GET /api/v1/bench/log` builds the answer inline).
- **Problem:** the run log address (DLSF-C-030) needs the same answer from the transfer route; duplicating it would split one rule.
- **Proposal:** `turbollm/src/api/run-log-answer.ts` with `runLogAnswer(c, bench)`; both routes call it.
- **Safety net:** the bench log route tests; the downloads-safety run log tests.
- **Size and risk:** one new file, one changed route; low.
- **Blocks this feature?** Yes (plan step 6).

## DLSF-RP-7: Move `saveFromAddress` out of the gallery

- **Where:** `turbollm/web/src/media/gallery/transfer-address.ts` (`saveFromAddress`).
- **Problem:** a general page helper sits in a feature folder; the model dialog would import from the gallery.
- **Proposal:** `turbollm/web/src/lib/save-from-address.ts`; the gallery and `lib/api.ts` import it.
- **Safety net:** the gallery transfer tests; the downloads-safety page flow.
- **Size and risk:** one moved function; low.
- **Blocks this feature?** Yes (plan step 6).

## DLSF-RP-8: Delete the Blob download path once the run log no longer uses it

- **Where:** `turbollm/web/src/lib/api.ts:1245-1263` (`downloadWithAuth`), `downloadChatExport` (only `api.downloads.test.ts` calls it).
- **Problem:** dead code after downloads-safety (gallery RP-3 is the design side).
- **Proposal:** delete both and their test cases.
- **Safety net:** web typecheck; no production caller.
- **Size and risk:** one file and one test file; low.
- **Blocks this feature?** No.

## DLSF-RP-9: The engine zip install test assumes `.so` on every non-Windows platform

- **Where:** `turbollm/src/engines/zip-install.test.ts` (`LIBS` fixture; the case at `:442`).
- **Problem:** on macOS the installer selects `.dylib`, so the test fails there; the suite is platform-dependent without saying so.
- **Evidence:** red on the baseline run on macOS (`installZipEngine: upload → extract …`).
- **Proposal:** build the fixture's library names from the same platform rule the installer uses, or skip the case off Linux with a stated reason.
- **Safety net:** the case itself on Linux.
- **Size and risk:** one test file; low.
- **Blocks this feature?** No.

## DLSF-RP-10: The download manager's own atomic write

- **Where:** `turbollm/src/downloads/downloads.ts:1501` (`writeFileAtomic`), duplicating `turbollm/src/util/atomic-write.ts` (`writeFileAtomicSync`).
- **Problem:** two implementations of the same rule (`atomic-file-write` finding).
- **Proposal:** use `writeFileAtomicSync` in `download-list.ts` and `provenance.ts` (part of DLSF-RP-1).
- **Safety net:** the restore tests; inspect:dlsf-download-list-writes.
- **Size and risk:** one function removed; low.
- **Blocks this feature?** No (done inside DLSF-RP-1).

## DLSF-RP-11: `httpGet` reads real time and resolves real names

- **Where:** `turbollm/src/downloads/http-get.ts` (connect and stall timers on the global `setTimeout`; no way to route a host name in tests).
- **Problem:** timeouts cannot be tested on a manual clock; the real client cannot be tested against named hosts.
- **Proposal:** `timers` in `HttpGetInit` (production passes the manager's clock) and test-only `connect` and `ca` (DLSF-SF-8).
- **Safety net:** `http-get.test.ts`.
- **Size and risk:** one file; low.
- **Blocks this feature?** Yes (DLSF-C-101 (4), DLSF-C-011).

## DLSF-RP-12: Swallowed errors in the download manager outside the warned failures

- **Where:** `turbollm/src/downloads/downloads.ts:257-263`, `:807-813`, `:1269-1277`, `:1300-1315`, `:1340-1344`, `:1358-1364` (empty or comment-only `catch` blocks).
- **Problem:** failures vanish with no trace (no swallowed errors). DLSF-C-021 and DLSF-C-023 cover the rescan, observer, removal, list, provenance and restore cases; any catch left after the split has no outcome named for it.
- **Evidence:** the downloads-safety failure-warning tests (`dlsf-failure-warnings.test.ts`, `dlsf-unreadable-list.test.ts`) see zero warnings for every one of those failures on the baseline.
- **Proposal:** while doing DLSF-RP-1, route every remaining catch through `download-warnings.ts`, or let it propagate; none stays empty.
- **Safety net:** the downloads-safety characterisation suite (`src/downloads/test/dlsf-char-*.test.ts`).
- **Size and risk:** the split files of DLSF-RP-1; low.
- **Blocks this feature?** No.

## DLSF-RP-13: Media model download pacing deps are wider than what pacing uses, and it stats files on every row change

- **Where:** `turbollm/src/media/workflows/model-downloads.ts:23-33` (deps take the whole `WorkflowCatalog` and `DownloadedFiles`), `:228-230` (sync `existsSync`/`statSync` on each row change).
- **Problem:** hidden, wide dependencies (interface segregation); sync file-system work on a hot path.
- **Evidence:** the pacing test doubles need casts to satisfy the deps (`src/media/workflows/test/test-support/dlsf-pacing-rig.ts`); a burst of row changes makes one sync stat each.
- **Proposal:** narrow deps to `{ publish, recheck, clock }`; check the file only when a row ends.
- **Safety net:** `dlsf-char-pacing.test.ts`, `dlsf-pacing-clock.test.ts`.
- **Size and risk:** one file and the media module wiring; low.
- **Blocks this feature?** No.

## DLSF-RP-14: Media file answer headers are built in three places

- **Where:** `turbollm/src/media/http/media-routes.ts:62-65`, `turbollm/src/media/http/host-media.ts:24-25`, `turbollm/src/media/gallery/transfer/media-transfer-routes.ts:139-146` (`localFile`), and `:127-130` (`hostStream` hard-codes 200; `:80` takes `content-length` from the local record, not the host).
- **Problem:** one rule (status, length, range, ETag) copied three times (one source of truth). DLSF-C-050 and DLSF-C-108 change that rule.
- **Evidence:** the forwarded and host file range tests (`dlsf-forwarded-ranges.test.ts`, `dlsf-host-media-file-ranges.test.ts`) fail on missing `accept-ranges`/`etag` in each of the three places.
- **Proposal:** one `mediaFileAnswer(request, file)` used by the three routes; the forwarded branch relays the host's status and headers instead.
- **Safety net:** the two range test files and the existing media route tests.
- **Size and risk:** three files; low.
- **Blocks this feature?** No, but doing it first avoids three copies of the new range rule.

## DLSF-RP-15: The transfer route swallows a body that does not parse

- **Where:** `turbollm/src/media/gallery/transfer/media-transfer-routes.ts:104` (`c.req.json().catch(() => null)`).
- **Problem:** swallowed error; a malformed request is indistinguishable from an empty one.
- **Proposal:** answer 400 with the parse reason.
- **Safety net:** the gallery transfer route tests.
- **Size and risk:** one line; low.
- **Blocks this feature?** No.

## DLSF-RP-16: Download address tokens share the media clock, and live shorter than the stall time

- **Where:** `turbollm/src/media/gallery/gallery-module.ts:55` (tokens on `boot.clock ?? options.clock`), `turbollm/src/media/gallery/transfer/transfer-tokens.ts:40` (60 s lifetime).
- **Problem:** a forwarded download cut by a 300 s stall (DLSF-C-051.2) cannot be resumed on the same address (DLSF-C-051.4): the address expired. The tests give the forwarder's tokens their own frozen clock to observe C-051.4 at all.
- **Evidence:** `src/media/test/dlsf-forwarded-stall.test.ts` (the `forwarderGallery` option in `forward-pair.ts`).
- **Proposal:** an owner decision on the address lifetime against the stall time (spec feedback), then tokens on their own injected clock.
- **Safety net:** the stall tests.
- **Size and risk:** two files; low code risk, spec decision needed.
- **Blocks this feature?** Yes for DLSF-C-051.4 as written; reported to the owner.

## DLSF-RP-17: Engine zip install keeps process-wide state and writes non-atomically

- **Where:** `turbollm/src/engines/zip-reader.ts:173` (`let crcTable`); `turbollm/src/api/engine-registry-routes.ts:139` (`engineWork.zipUploadInFlight` flag used as a lock), `:155-162` (`catch {}` turns any `parseBody` failure into 400 and loses the cause); `turbollm/src/engines/zip-install.ts:87` (a `biome-ignore`), `:228-234` (chmod error swallowed), `:229`, `:231`, `:446` (`writeFileSync` without the atomic writer), `:300` (`Date.now`), `:41-44` (comment says the cap is "enforced three times", one being the buffer check staging removes); `turbollm/src/engines/release-install.ts:178-188`, `:249-250` (clean-up `rmSync` failures swallowed; DLSF-RP-5 covers `zip-install.ts` only).
- **Problem:** global mutable state, swallowed errors, a lint suppression, direct clock, and a non-atomic marker write (a crash leaves a half-written marker).
- **Evidence:** the profile's rule scan; the archive characterisation suite needed fs-intercept to see the clean-up at all.
- **Proposal:** compute the CRC table as a module constant; an injected upload lock owned by the engine work queue; the atomic writer for markers; one `[engines]` warning per failed clean-up; the clock from deps; fix the comment.
- **Safety net:** `src/engines/test/dlsf-char-zip-upload.test.ts`, `dlsf-char-release-zip.test.ts` (Linux), `zip-install*.test.ts`.
- **Size and risk:** four files; low to medium.
- **Blocks this feature?** No.

## DLSF-RP-18: Test fakes for the engine routes and GitHub are built inline and duplicated

- **Where:** `turbollm/src/api/engines-zip-upload.test.ts:37-66`, `turbollm/src/engines/release-install.test.ts:91-117`, duplicated again in `turbollm/src/engines/test/test-support/archive-rig.ts`.
- **Problem:** copy-paste test doubles drift.
- **Proposal:** shared `src/engines/test/test-support/fake-engine-deps.ts` and `fake-github.ts`; the three files use them.
- **Safety net:** the three test files themselves.
- **Size and risk:** test files only; low.
- **Blocks this feature?** No.

## DLSF-RP-19: The temp-folder test helper starts a test harness on import

- **Where:** `turbollm/src/test-support/tmp.ts:14`, `:38` (module `let ownRoot`; calls `node:test`'s `after()` at import time).
- **Problem:** hidden side effect on import and global state; any non-test process that imports it (the archive memory measure's child run) starts a `node:test` run.
- **Proposal:** export `createTmpRoot(t)` that registers clean-up on the given test context; no import-time effect.
- **Safety net:** every test that uses `tmpDir`.
- **Size and risk:** one helper, many callers (mechanical); low.
- **Blocks this feature?** No.

## DLSF-RP-20: Media test helpers buffer whole bodies and read real time

- **Where:** `turbollm/src/media/test/test-support/forward-proxy.ts:128`, `:202` (LinkProxy buffers and stringifies each whole request body: `ERR_STRING_TOO_LONG` at 1 GiB), `:133` (`Date.now()`); `turbollm/src/media/test/test-support/forward-wait.ts:24-31` (`until()` busy-polls with `setImmediate`); `turbollm/src/media/test/test-support/media-daemon.ts:44` (`ManualClock.advance` re-sorts every timer per step); `turbollm/src/media/gallery/test/test-support/gallery-client.ts:155-159` (`transfer()` always reads the whole body).
- **Problem:** test setup that cannot drive large or timed transfers (weak fakes, real clock).
- **Evidence:** the forwarded memory measure had to raise caps and bypass these helpers.
- **Proposal:** stream bodies in LinkProxy and the gallery client; wait on events, not polling; a timer heap in the manual clock.
- **Safety net:** `forwarding.test.ts` and the gallery tests.
- **Size and risk:** test-support only; low.
- **Blocks this feature?** No.

## DLSF-RP-21: The auto-tune run log is private mutable state with no test seam

- **Where:** `turbollm/src/bench/bench.ts:235-237`, `:623` (run log filled only inside `run()`), `:563`, `:623` (`new Date()`), `:403-414` (`restoreHeld` swallows every error, so a corrupt held file reads as no file), `~:400` (`dropHeld` empty `catch`); `turbollm/src/bench/bench.keep-result.test.ts:37-40`, `:75-76` (stubs private methods).
- **Problem:** hidden mutable state, direct clock, swallowed errors; tests must reach into private fields (`src/api/test/test-support/run-log-fixture.ts`).
- **Proposal:** `BenchRunner.restoreRunLog(log)` (or a constructor option, like `restoreHeld`), the clock from deps, one warning when the held file cannot be read.
- **Safety net:** `dlsf-char-run-log-read.test.ts`, the bench tests.
- **Size and risk:** one file; low.
- **Blocks this feature?** No.

## DLSF-RP-22: Web dev and e2e setup is fixed to the user's daemon port, and the settings dialog has no hook

- **Where:** `turbollm/web/vite.config.ts:17-19` (proxy target fixed at `:6996`), `turbollm/web/playwright.config.ts:26-31` (the e2e suite talks to whatever daemon listens there, possibly the user's own), `turbollm/web/src/screens/ModelsScreen.tsx:1065-1070` ("Load settings" button, the only way into the detail dialog, has no test ID).
- **Problem:** tests can reach a real daemon (offline and deterministic tests); UI tests must select by visible label.
- **Proposal:** a proxy-target environment variable; e2e launches its own daemon; a `models.row.settings` test ID.
- **Safety net:** the web e2e suites.
- **Size and risk:** three files; low.
- **Blocks this feature?** No.

## DLSF-RP-23: Remote ingress test helper mutates shared config in place

- **Where:** `turbollm/src/media/test/test-support/store-access.ts:43-56` (`IngressCaller` changes `deps.remote` and the stored config, restores only last-in-first-out), `:23` (fixed port 46997); `turbollm/src/auth.ts:80-92` (`provisionTunnelApiKey` returns no key ID, so callers find it by name prefix).
- **Problem:** shared mutable test state; closing callers out of order corrupts it; a fixed port can collide.
- **Proposal:** each caller restores its own snapshot; port 0; return the key ID.
- **Safety net:** the remote access tests.
- **Size and risk:** two files; low.
- **Blocks this feature?** No.

## DLSF-RP-24: Download manager state named for the tests that reach it

- **Where:** `turbollm/src/downloads/download-manager.ts` (`records`, `controllers`, `runs`, `prefixHashes`,
  `provenanceList`, `saveProvenance`, `assertDisk`), shared with `download-rows.ts`, `row-runs.ts`, `prefix-hashes.ts`.
- **Problem:** the manager owns maps its collaborators work on, under the names older tests read or replace through
  casts (DLSF-SF-16). The tests pin private internals; the split cannot give each collaborator its own state.
- **Proposal:** once the tests use the seams, each collaborator owns its own map and the manager names none.
- **Safety net:** the download suites and the downloads-safety contracts.
- **Size and risk:** four files plus the tests; low.
- **Blocks this feature?** No.

## DLSF-RP-25: The sync Buffer zip API is kept only for the older unit tests

- **Where:** `turbollm/src/engines/zip-install.ts` (`extractZipFiles`, sync, writes with `writeFileSync`),
  `turbollm/src/engines/zip-reader.ts` (`inflateEntry`, `readZipEntries(Buffer)`), driven by `zip-install.test.ts`,
  `zip-reader.test.ts`, `zip-install.walk.test.ts`.
- **Problem:** production installs through `unpackZipFiles` and `extractZipAll` on the file; the sync Buffer path is a
  second implementation of the same writes, kept so those tests keep passing, and it carries two inherited
  `atomic-file-write` findings.
- **Proposal:** move the tests onto `unpackZipFiles`/`installZipEngine` with an archive path, then delete
  `extractZipFiles` and `inflateEntry`.
- **Safety net:** the archive contracts (`src/engines/test/dlsf-*.test.ts`) on Linux.
- **Size and risk:** two source files, three test files; low.
- **Blocks this feature?** No.

## DLSF-RP-26: Total deadlines left on other forwarded reads

- **Where:** `turbollm/src/media/gallery/export/chat-exports.ts:86` and `chat-file.ts:91`
  (`AbortSignal.timeout(30 * 60_000)` around `forwarded.file`), `turbollm/src/media/backend/forwarding/link-media-client.ts`
  (`register`, `TRANSFER_DEADLINE_MS`).
- **Problem:** the same class as DLSF-SB-9: a slow but moving export or registration is cut at 30 minutes. The media
  file read itself now has only the stall timer, so the exports' own deadline is the one that cuts.
- **Proposal:** drop the exports' total deadline (the read's stall timer covers a dead host); give the register
  upload a stall rule too.
- **Safety net:** the gallery export tests, the forwarded register tests.
- **Size and risk:** three files; low. Needs an owner decision for the upload.
- **Blocks this feature?** No.

## DLSF-RP-27: One stored-file answer once media-store-integrity lands

- **Where:** `turbollm/src/media/http/ranged-answer.ts` (this feature: `answerStoredFile`, `storedFileHeaders`,
  `spanAsked`, `onLastByte`), and media-store-integrity's planned `media/http/stored-file-answer.ts`.
- **Problem:** both features move the local serve branches of `media-routes.ts` `/:id/file` and the transfer route into
  a shared answer; built in parallel they would leave two.
- **Proposal:** when the two branches meet, keep one module (MSTI's name, this module's header builder and range rules,
  DLSF-C-108 over MSTI-C-004.2 as the owner decided).
- **Safety net:** the MSTI serve tests, `dlsf-host-media-file-ranges.test.ts`, `dlsf-forwarded-ranges.test.ts`,
  the gallery transfer tests.
- **Size and risk:** three files; low.
- **Status:** done in the merge of media-store-integrity: `ranged-answer.ts` is folded into
  `media/http/stored-file-answer.ts`; the forwarded relay builds its headers with `storedFileHeaders` and the route's
  `ServeRules`.

# Raised by media-store-integrity (planning, web-typescript)

Noticed while reading the files this feature touches (`docs/dexter/media-store-integrity-web-typescript-plan.md`). The refactors the plan itself depends on (module assembly, store split, one delete operation) are in that plan as R-A, R-B and R-C. They extend MGAP-RP-9, RP-19/RP-40 and MGAP-RP-17. The entries below are not done by this feature.

## MSTI-RP-1: Other modules reach into `MediaStore`'s internals

- **Where:** `turbollm/src/media/store/media-store.ts:69-73` (`readonly repo`, `readonly held`, `readonly pins`), used directly by `gallery/import/archive-import.ts:115-142` (`store.repo.addRef`, `store.held.delete`), `media-references.ts:20,33` (`store.repo.copyRefs`, `isReferenced`), `media-routes.ts:54,61` and `media-transfer-routes.ts:45,57,75` (`store.repo.isLive`), and `gallery/export/chat-exports.ts:69` (`store.pins.pin`).
- **Problem:** tell, don't ask. The store's repository and its mutable sets are public, so the store's rules (who may write a reference, when a held item is released) are spread across callers.
- **Evidence:** this feature must add a visibility rule to every reader of `media_items`. Every direct `repo` user is another place where that rule can be missed.
- **Proposal:** the store exposes intent methods (`isListed(id)`, `holdForImport(ids)`, `releaseImport(ids)`, `pinForExport(ids)`, `copyReferences(from, to)`), and `repo`, `held` and `pins` become private.
- **Safety net:** the gallery import, export and delete suites, the reference vectors, and the characterisation suite of this feature.
- **Size and risk:** about 8 files, mechanical; gallery and forwarding depend on them.
- **Blocks this feature?** No.

## MSTI-RP-2: Synchronous file-system calls on request paths of the media store

- **Where:** `turbollm/src/media/store/media-files.ts:44-45,51,92-99,111-118` (`rmSync`, `mkdirSync`, `statSync` in `exists`, `readdirSync` in `storedIds`). `exists` is called on every media file read (`MediaStore.file`, `storedPath`).
- **Problem:** blocking I/O on the event loop inside request handlers (Structure: explicit concurrency).
- **Evidence:** each file read or thumbnail request stats the file synchronously. On a slow or network disk this stalls every other request, and the orphan sweep lists the whole folder synchronously.
- **Proposal:** async `exists` and `storedIds`, with the read path opening the file once and answering not found on `ENOENT`, which also closes the exists-then-open race.
- **Safety net:** `store-*.test.ts`, `transfer.test.ts`, and this feature's serve characterisation checks.
- **Size and risk:** two files plus callers of `file()`, small.
- **Blocks this feature?** No.

## MSTI-RP-3: The orphan sweep runs one query per stored file

- **Where:** `turbollm/src/media/store/media-repository.ts:168-173` (`knownIds`).
- **Problem:** an N+1 query pattern (one `SELECT` per file name).
- **Evidence:** with 50 000 stored items each sweep runs 50 000 statements on the shared chat database.
- **Proposal:** query the IDs in chunks with `IN (…)`, as `gallery-queries.ts` already does (`IDS_PER_QUERY`).
- **Safety net:** the sweep checks of MGEN-C-054.2 and this feature's MSTI-C-002.9.
- **Size and risk:** one method, small.
- **Blocks this feature?** No.

## MSTI-RP-4: The video list reads every video, then every job, on each page

- **Where:** `turbollm/src/media/api/videos.ts:68-77`.
- **Problem:** `repo.listed()` loads every API video, then `visible()` re-reads each row and its job status. After filtering, `has_more` (computed before `visible()` drops rows whose job is gone) can disagree with the page.
- **Evidence:** O(all videos) per list call. A page can come back shorter than `limit` with `has_more: false` while more videos exist.
- **Proposal:** page in SQL (`ORDER BY created_at, id` with `after` and `limit`), read each row once, and compute `has_more` from the same filtered set.
- **Safety net:** `videos-list.test.ts`, `videos-list-vectors.test.ts`.
- **Size and risk:** two files, small.
- **Blocks this feature?** No.

## MSTI-RP-5: The progress floor of every video is kept in memory forever

- **Where:** `turbollm/src/media/api/video-object.ts:17-27` (`floors`). Only `delete` forgets an entry.
- **Problem:** unbounded process state, and reading an object writes to it (a read with a side effect; `video-endpoints.ts:46` calls `objectOf` only to read the status).
- **Evidence:** one map entry per video ever read during the process's life.
- **Proposal:** forget the floor when the job ends (the end state fixes the progress), and give the content route a status read without the floor write.
- **Safety net:** `videos-status.test.ts`, `videos-status-vectors.test.ts`.
- **Size and risk:** one file, small.
- **Blocks this feature?** No.

## MSTI-RP-6: `MediaModule.recover` awaits a synchronous call

- **Where:** `turbollm/src/media/media-module.ts:149` (`await this.files.clearTemp()`, which returns `void`).
- **Problem:** misleading code. It reads as if the cleanup were async and awaited.
- **Evidence:** readers assume ordering guarantees that come from synchronous calls, not from the `await`.
- **Proposal:** call it without `await`. This plan's boot cleanup (§5.6) touches the method anyway, so it can be fixed in scope.
- **Safety net:** the restart flows (MGEN-C-060.4).
- **Size and risk:** one line.
- **Blocks this feature?** No.

# Raised by media-store-integrity (test authoring, web-typescript)

Noticed while writing this feature's characterisation and integrity tests. None is done by this feature.

## MSTI-RP-7: `EventLog` offers no way to act on each event as it arrives

- **Where:** `turbollm/src/media/test/test-support/event-log.ts` (`waitFor`, `named`; no listener).
- **Problem:** a check that must act on arrival (read a file the moment its `media.added` lands: MGEN-C-057.1, MSTI-C-002.11, MSTI-C-007.4) has to chain `waitFor` calls with a "not yet handled" set, which every such test re-implements.
- **Evidence:** `msti-store-faults.test.ts` (`readEachOnArrival`) builds that loop; `msti-char-store.test.ts` chains two `waitFor` calls by hand for the same purpose.
- **Proposal:** `EventLog.onEvent(listener): () => void`, called from `take` after the event is recorded.
- **Safety net:** the event-log users in `media/test`, `api/test` and `gallery/test`.
- **Size and risk:** one file, small.
- **Blocks this feature?** No.

## MSTI-RP-8: `ApiClient.download` and `ApiClient.open` send requests with no deadline

- **Where:** `turbollm/src/media/api/test/test-support/jobs-api.ts` (`download`: `new AbortController().signal`; `open`: an abort the test must call).
- **Problem:** a daemon that never answers leaves the test hanging until the runner's own timeout, with no message naming the request (code-quality: every network call has a deadline; the profile's `dexter-fetch-deadline` rule applies to production code only, so test support slips past it).
- **Evidence:** a held request in `msti-api-delete.test.ts` that the store never released would hang for the whole test timeout.
- **Proposal:** give `download` a default deadline (`AbortSignal.timeout`) and `open` an optional one, failing with the method and path.
- **Safety net:** the api test suites.
- **Size and risk:** one file, small.
- **Blocks this feature?** No.

## MSTI-RP-9: The web UI's dev proxy hard-codes the daemon's port

- **Where:** `turbollm/web/vite.config.ts` (`server.proxy` targets `http://127.0.0.1:6996`).
- **Problem:** a browser suite that runs against its own test daemon cannot point the dev server at it without building a Vite server in code with an overriding proxy (`web/e2e/msti/test/msti-stack.ts`), and the default Playwright config talks to whatever daemon happens to run on 6996.
- **Evidence:** `web/playwright.config.ts` says its smoke test "only asserts on static chrome" because of this.
- **Proposal:** read the target from an environment variable (`TURBOLLM_DAEMON_ORIGIN`, default `http://127.0.0.1:6996`), so a suite can start `vite` with its daemon's origin.
- **Safety net:** `npm run dev` by hand, the e2e suites.
- **Size and risk:** one file, small.
- **Blocks this feature?** No.

# Raised by media-store-integrity (implementation, web-typescript)

Noticed while building this feature on `58e91260`. The refactors the plan depended on (R-A module assembly, R-B store split, R-C one delete operation) and MSTI-RP-6 (the awaited synchronous `clearTemp`) are done in this diff. The entries below are not.

## MSTI-RP-10: Two copies of "the item this credential may reach" in the media routes

- **Where:** `turbollm/src/media/http/media-routes.ts` (`visibleItem`) and `turbollm/src/media/gallery/transfer/media-transfer-routes.ts` (`visible`): the same refusal, lookup and per-record access check, written twice.
- **Problem:** copy-paste of an access rule (Structure: one source of truth). MSTI-C-105 moved the rule itself into `maySee`, but the lookup around it is still copied, so a change to who may reach an item must be made in both.
- **Evidence:** the two differ only in taking `MediaModule` or `MediaStore`; a fix to one silently misses the other.
- **Proposal:** one `reachableItem(c, store, credential, action)` in `http/route-access.ts`, used by both route files.
- **Safety net:** the characterisation serve and API suites, the gallery transfer and store access suites.
- **Size and risk:** three files, mechanical.
- **Blocks this feature?** No.

## MSTI-RP-11: The daemon has no injected log boundary, so each module picks its own sink

- **Where:** `turbollm/src/media/media-parts.ts` (the store's log writes `process.stderr` directly), `turbollm/src/media/gallery/gallery-log.ts` (`process.stdout.write`), the `JobLog` wiring (`console.info`), `media-transfer-routes.ts`, `forwarded-media.ts`, `generation-queue.ts` (`console.warn`).
- **Problem:** hidden global output (Structure: every outbound effect goes through an injected boundary). Lines reach the log through three different sinks, and checks that count lines must know which one a module uses, because `captureDaemonLog` records a `console` line twice (MGAP-RP-13).
- **Evidence:** MSTI-C-003.12 asks for exactly one line naming a failed removal; the store writes it to `process.stderr` only because a `console.warn` line would be counted twice.
- **Proposal:** one `DaemonLog` interface (`info`, `warn`) built at boot and passed to the media module's parts, writing one line per call; checks capture it directly.
- **Safety net:** the log-line checks of MGGL-C-107, MGAP-C-091 and MSTI-C-003.12.
- **Size and risk:** the media module's parts and the gallery, medium; no persisted format changes.
- **Blocks this feature?** No.

## MSTI-RP-12: Files removed synchronously by a delete and by a store rollback

- **Where:** `turbollm/src/media/store/media-files.ts` (`removeNow`, `discardNow`), called by `MediaStore.delete(id, 'now')` (the API video delete), the `MediaPlacement` rollback and the boot cleanup.
- **Problem:** blocking file-system calls on a request path (the same class as MSTI-RP-2). They keep the one delete operation synchronous for its synchronous callers (the chat write observer, the forwarded delete, the import undo) and make a rollback finish before the failure is reported, which MSTI-C-002.1 and MSTI-C-008.2 observe right after the answer.
- **Evidence:** unlinking a large file on a slow disk stalls every other request for that time; it happens only on an API video delete and on a failed or cancelled store.
- **Proposal:** with MSTI-RP-2, make `delete` async for its one `now` caller (the API delete awaits it already) and keep the rollback awaited before the store rejects, using `fs/promises.rm`.
- **Safety net:** the integrity API delete, store fault, cancel-while-saving and delete vector checks.
- **Size and risk:** two files, small.

## ERRS-RP-8: The prompt-cache restore wait reads the wall clock and a fixed 500 ms poll

- **Where:** `turbollm/src/engines/comfy-guard.ts` (`restoreAfterReady`: `Date.now() + 130_000`, `this.sleep(500)`).
- **Problem:** the deadline is checked only at the next poll, so the wait ends up to 500 ms late, and the time cannot be injected.
- **Evidence:** `comfy-guard.errs-restore.test.ts` drives it with node's mock timers; ERRS-C-001.9 fails today because no line is written at 130 001 ms.
- **Proposal:** take a clock (setTimeout and now) through the constructor or a setter, as `HostConnection` does, and wait on the engine's state change with one deadline timer instead of polling.
- **Safety net:** the restore suites of error-surfacing and the GPU guard suites.
- **Size and risk:** one method plus its wiring; medium, because gpu-guard-split is splitting this file.
- **Blocks this feature?** No (the tests use mock timers).

## ERRS-RP-9: `Manager.load` never rejects on a model that fails to start, so a caller's catch cannot report it

- **Where:** `turbollm/src/engines/manager.ts` (`load`, documented "Never throws on a model that simply fails to load"), `turbollm/src/services/engine-lifecycle.ts` (`restartEngine`'s `.catch` writing `engine restart failed`).
- **Problem:** the restart's catch is reached only for a thrown error (no model, busy), not for the start failure the Engines card's Restart usually meets; so the line checks.md treats as characterisation is not written.
- **Evidence:** `services/engine-lifecycle.errs.test.ts` (ERRS-C-004.3) fails today with no line, while the engine is in its error state.
- **Proposal:** `restartEngine` reads the outcome (`status()` after the load) and writes the line on `error`; or `load` returns the outcome.
- **Safety net:** `engine-lifecycle.restart.test.ts`, the restart suites of error-surfacing.
- **Size and risk:** small.
- **Blocks this feature?** Yes for ERRS-C-004.3 as written; the owner should confirm whether it is characterisation.

## ERRS-RP-10: The event channel registers its abort listener after the snapshot is written

- **Where:** `turbollm/src/events/events-routes.ts` (`serveEventChannel`: `onAbort` registered after `feed.start()` resolves).
- **Problem:** a page that leaves while the snapshot is written, or while events keep the pump busy, leaves its bus subscription, hub listener and keep-alive interval behind; `start()` may never resolve while events arrive.
- **Evidence:** `events-channel.errs.test.ts` (ERRS-C-015.1 to ERRS-C-015.3) and the 300 ms read ERRS-C-110.1 needs so `start()` settles first.
- **Proposal:** one ending path registered before the first write (ERRS-C-110); see also ERRS-RP-3.
- **Safety net:** the channel suites.
- **Size and risk:** medium; the channel is shared by every page.
- **Blocks this feature?** It is this feature (ERRS-SB-2).

## ERRS-RP-11: The link proxy and the error-surfacing tests reach the forwarding device's queue through its repository

- **Where:** `turbollm/src/test/test-support/errs/forward-driver.ts` (`queuedDeletes` builds a `ForwardedRepository` over F's database handle), `media/test/errs-forward-host-record.test.ts` (re-marks an item's link with SQL for the second-link case).
- **Problem:** no public read of the queued deletes or of an item's link exists, so tests reach the table through the repository class and a row update.
- **Evidence:** the two helpers above.
- **Proposal:** a read-only `queuedDeletes()` on `ForwardedMedia`, and a second link fixture in `forward-pair.ts`.
- **Safety net:** the forwarding suites.
- **Size and risk:** small.
- **Blocks this feature?** No.

# Raised while building error-surfacing · web-typescript

## ERRS-RP-12: The stream sinks' `aborted` and `closed` are optional because older tests' sinks lack them

- **Where:** `turbollm/src/events/events-routes.ts` (`InvalidationSink`), `turbollm/src/media/events/media-relay.ts` (`MediaSink`); the sinks of `src/events/events-routes.test.ts` and `src/media/gallery/test/relay-backlog.test.ts`.
- **Problem:** a sink that does not say whether its page has gone is treated as open, so a write failing on it is always logged; the type cannot require the flags because the two older test sinks (read-only for the implementer) do not have them.
- **Evidence:** typecheck failed on those two test files with the flags required.
- **Proposal:** the test author adds `aborted` and `closed` to those two sinks; the flags then become required on both interfaces.
- **Safety net:** the two suites above and `events-routes.errs.test.ts`, `errs-media-relay.test.ts`.
- **Size and risk:** two test files and two interface lines.
- **Blocks this feature?** No.

## ERRS-RP-13: `MediaRelay` takes six positional constructor parameters

- **Where:** `turbollm/src/media/events/media-relay.ts` (constructor: sink, viewer, clock, snapshot, afterSnapshot, warn).
- **Problem:** "few parameters" in the code-quality standard; the optional `afterSnapshot` and `warn` can only be given in order, so a caller wanting the warn line must pass the default snapshot follow-up.
- **Evidence:** `src/test/test-support/errs/relay-driver.ts` and `media-events.ts` construct it positionally.
- **Proposal:** `new MediaRelay(sink, { viewer, clock, snapshot, afterSnapshot?, warn? })`.
- **Safety net:** `errs-media-relay*.test.ts`, `relay-backlog.test.ts`, the event channel suites.
- **Size and risk:** one class, its two callers and one test driver (test author).
- **Blocks this feature?** No.

## ERRS-RP-14: The attachment janitor's `warn` falls back to standard error when a caller omits it

- **Where:** `turbollm/src/chat/attachment-janitor.ts` (`AttachmentJanitorDeps.warn?`), `src/chat/attachment-janitor.test.ts`, `src/chat/audio-reply-storage.test.ts`.
- **Problem:** the dependency is optional only because the older janitor tests build the janitor without it; a hidden default makes the boot wiring line removable without a failing test in those suites (the stderr process test still catches it).
- **Evidence:** typecheck failed on those tests with `warn` required.
- **Proposal:** the test author passes `warn` in the older janitor tests; `warn` becomes required.
- **Safety net:** the janitor suites and `src/test/errs/daemon-stderr.test.ts`.
- **Size and risk:** two test files, one interface line.
- **Blocks this feature?** No.

## ERRS-RP-15: The forwarding device's ordered-work failures still write through `console.warn`

- **Where:** `turbollm/src/media/backend/forwarding/forwarding.ts` (`takeInOrder`), `turbollm/src/engines/comfy-guard.ts` (every `console.warn`), `turbollm/src/engines/slot-cache.ts` (`restoreSlot`), `turbollm/src/services/engine-lifecycle.ts` (`engine load failed`).
- **Problem:** these sites are outside or beside this feature's warn boundary (ERRS-RP-1): their lines go to standard error but cannot be read through an injected `WarnLine`.
- **Evidence:** the restore failure line is asserted through the process-wide console capture only.
- **Proposal:** take `WarnLine` at construction as the new sites do; `ComfyGuard`'s after gpu-guard-split lands.
- **Safety net:** the comfy-guard, slot-cache and forwarding suites.
- **Size and risk:** small per site; `comfy-guard.ts` is being split by gpu-guard-split.
- **Blocks this feature?** No.

## ERRS-RP-16: Hook findings left in ChatScreen and App after their suppressions were removed

- **Where:** `turbollm/web/src/screens/ChatScreen.tsx` (refs assigned during render at `:163`, `:393`, `:1286` `sidebarHandlersRef.current = ...`, `:1433` `conversationRef.current = conversation`; synchronous setState in effects at `:140`, `:176`, `:362`, `:663`; `handleSelect`, `pressStop` and others used above their declarations at `:456`, `:637`, `:651`; `draftOnChange` missing `setPendingSkillIds` at `:411`; Biome `useExhaustiveDependencies` at `:176` (`activeId` listed but unread) and `:401`); `turbollm/web/src/App.tsx` (synchronous setState in effects at `:207`, `:238`, `:353`; Biome extra dependencies `pathname` at `:207` and `statusQ.dataUpdatedAt` at `:351`); `turbollm/src/config/config.ts` (`migrateDataDir`'s binPath rewrite failure is swallowed by a comment-only catch, `:891`).
- **Problem:** the error-surfacing pass removed all eight hook suppressions (six in ChatScreen, one in App) by moving the "read the latest value without re-running" parts into `useEffectEvent` handlers, and moved the reply-clip fetch to `web/src/lib/reply-clip-api.ts`. The listed findings were already there and remain: refs written during render and setState-in-effect break the React rules the profile enforces (eslint-plugin-react-hooks), and the swallowed catch hides a failed binPath repoint.
- **Evidence:** a ref written during render can be read by an event handler from a render React discarded; effects that only copy derived values into state cost an extra render per change; a failed binPath rewrite leaves engines pointing into the old data dir with no line saying so.
- **Proposal:** for the ref-latching patterns use `useEffectEvent` handlers as this pass did; derive the effect-copied state during render (or key the state by conversation id); declare handlers before the effects that use them; in `migrateDataDir` write a warn line through the config's `WarnLine` boundary in the catch.
- **Safety net:** `ChatScreen*.test.tsx`, `App*.test.tsx`, `config.*.test.ts`; add a characterisation test for the data-dir migration's binPath repoint failure first.
- **Size and risk:** two web files that chat-engine-fixes also edits (coordinate the order), one daemon function.
- **Blocks this feature?** No.

# Raised by route-modules (integration of the refactor base, web-typescript)

## RTMD-RP-INT-1: The split guard's units still reach the console for some lines

- **Where:** `turbollm/src/engines/comfy-guard.ts` (`GpuHolders` gets `warn: (text) => console.warn(text)`);
  `turbollm/src/engines/slot-cache.ts` (`restoreSlot`/`saveSlot` write `console.warn` and `console.log` directly).
- **Problem:** the merge gave `PromptCacheKeeper` a `WarnLine` port (ERRS-C-001 skip lines), but the holders' warn and
  slot-cache's restore failure line still go to the global console, so a test can read them only through the
  process-wide log capture. Breaks "every outbound effect goes through an injected boundary".
- **Evidence:** ERRS-C-001.7's line (`[slot-cache] could not restore ...`) and GPGS-C-103.5's warning are asserted
  through console capture; a parallel test writing to the console can pollute the count.
- **Proposal:** the guard takes one `warn: WarnLine` port (defaulting to `stderrWarn` at boot) and passes it to
  `GpuHolders`, `PromptCacheKeeper` and `restoreSlot`'s caller; slot-cache returns the failure reason instead of
  writing it.
- **Safety net:** `comfy-guard*.test.ts`, `comfy-guard.errs-restore*.test.ts`, `slot-cache` tests, warn-line-sites.
- **Size and risk:** four engine files and the guard builder used by tests.
- **Blocks this feature?** No.

## CHEF-TA-RP-1: Test-support reaches production state by patching instance methods

- **Where:** `turbollm/src/chat/test/test-support/intake-hold.ts` (wraps `deps.media.module.intake.accept`), `chef-retry-follow.test.ts` (wraps `deps.db.updateMessage`), `chef-claims.test.ts` CHEF-C-051.2 (replaces `deps.chatTurns` after boot to pass the planned `beforeClaim` option).
- **Problem:** the chat-engine-fixes checks need a held or refused parent intake, a throwing settle write and a delay before the slot claim, and the daemon offers no boot seam for any of them, so the tests patch live objects through casts.
- **Evidence:** each patch is undone in `t.after`, but a rename of the patched member fails at run time, not at type check; swapping `deps.chatTurns` after boot leaves the boot wiring holding the first instance.
- **Proposal:** offer the three as boot seams beside `MediaBootOptions.backends`: an intake decorator, a store fault hook and `ChatTurns` options in `BootOptions`, and move these tests to them.
- **Safety net:** the claims, Retry follow-up and forced send suites.
- **Size and risk:** boot seam plus three test-support helpers; low.
- **Blocks this feature?** No.

## CHEF-TA-RP-2: The comfy-stub has no fault script, so a front proxies it

- **Where:** `turbollm/src/media/test/test-support/comfy-fault-front.ts`, used by `engine-failure*.test.ts`.
- **Problem:** the stub can refuse a prompt but not an upload, cannot hold a prompt unanswered, answer one with no prompt ID or fail a delete, so a second HTTP server sits in front of it and pipes its event socket by hand.
- **Evidence:** the first version deadlocked teardown: the server's close waited on piped event sockets, and the daemon's stop waited on the held prompt.
- **Proposal:** add these faults to `ComfyStub` (`next({ upload: { status } })`, `holdPrompt`, `refuseDelete`) and drop the front.
- **Safety net:** the engine failure suites and the comfy-stub's own tests.
- **Size and risk:** one test-support class; low.
- **Blocks this feature?** No.

## CHEF-TA-RP-3: A boot that throws while building the media module leaves the test process running

- **Where:** `turbollm/src/boot.ts` (`bootDaemon`, media boot at line 397), `turbollm/src/media/media-module.ts:112` and `:172` (`MediaModule` builds `WorkflowsModule` in its constructor), `turbollm/src/media/test/test-support/media-boot-seam.ts` (`bootWithSeam`).
- **Problem:** errors are not cleaned up at the boundary: when `readManifest` throws inside the `MediaModule` constructor, what the boot had already started (listener, ticks, timers) is neither closed nor handed back, and `bootWithSeam` only releases the telemetry and data-folder holds.
- **Evidence:** a test given a manifest whose entry ID was not `default.<mode>` failed at once, then its process stayed alive until killed (node:test: "Promise resolution is still pending but the event loop has already resolved"), so one wrong fixture hangs a whole run.
- **Proposal:** `bootDaemon` closes everything it started when a later step throws (one `try`/`catch` around the steps after the bind, calling the same close as `stop`); build the media module's parts before the bind, or in a factory that cannot throw half-way.
- **Safety net:** a boot test that injects a throwing manifest and asserts the call rejects and no listener or timer is left (`process.getActiveResourcesInfo()` before and after).
- **Size and risk:** `boot.ts` and `media-module.ts`; every daemon test boots through them, medium.
- **Blocks this feature?** No.

## CHEF-TA-RP-4: Test support writes files and proxies streams outside the project's rules

- **Where:** `turbollm/src/chat/test/test-support/skill-tasks.ts:68` (`writeEntry`, `writeFileSync`), `turbollm/src/media/test/test-support/comfy-fault-front.ts:55-56` (`.pipe()` on the event socket) and `:114` (`fetch` with no deadline).
- **Problem:** the quality profile's rules (`dexter-atomic-file-write`, `dexter-stream-pipeline`, `dexter-fetch-deadline`) flag these lines; test support is held to the same rules as program code.
- **Evidence:** `ast-grep scan --config .dexter/quality/web/sgconfig.yml` reports the four lines; a stuck stub answer hangs the front's `fetch` with no deadline, which is how its first version deadlocked teardown (CHEF-TA-RP-2).
- **Proposal:** write fixture files with `writeFileAtomicSync`; join the sockets with `pipeline()` and destroy both on error; give the forwarding `fetch` `AbortSignal.timeout`.
- **Safety net:** the engine failure, availability and skill task suites that use these helpers.
- **Size and risk:** two test-support files; low.
- **Blocks this feature?** No.

## CHEF-TA-RP-5: The JSON completion tests patch the global fetch

- **Where:** `turbollm/src/agents/json-completion.test.ts:40-49` (`engine()` replaces `globalThis.fetch`), with `jsonCompletion` (`src/agents/json-completion.ts`) calling the global `fetch`.
- **Problem:** the engine call is not behind an injected boundary, so the tests change global state to observe it.
- **Evidence:** any other request made in the same process while a test runs (a daemon, a stub) is answered by the fake; the patch is restored in `t.after` only.
- **Proposal:** pass the completion call as a port (the `complete` seam of CHEF-C-043.2, plan 3.7), or a `fetchImpl` as `compactConversation` already takes, and drive these tests through it or through model-script.
- **Safety net:** the four tests of that file, unchanged in their assertions.
- **Size and risk:** one test file and the distiller and reviewer call sites; low.
- **Blocks this feature?** No.

## CHEF-TA-RP-6: The test boot copies the daemon's media seam field by field

- **Where:** `turbollm/src/media/test/test-support/media-daemon.ts` (`MediaBootOptions` and the `media: MediaSeam = { ... }` list in `bootMediaDaemon`), against `turbollm/src/media/media-boot.ts` (`MediaBootOptions`).
- **Problem:** the test options restate each daemon seam field and the boot copies them one by one, so a seam field the daemon gains is silently dropped (a hidden dependency kept in step by hand).
- **Evidence:** CHEF-IMPL-SF-4: `comfyDeadlines` was left out, so CHEF-C-062.1 and CHEF-C-062.2 ran on the 30 s production deadline and timed out; the engine failure rig hid it behind a cast.
- **Proposal:** type the test options' media part as `Partial<MediaSeam>` (its own fields: backend choice, ComfyUI settings, config) and pass that part through whole, so a new daemon seam field reaches the daemon with no test-support change.
- **Safety net:** `boot-seam.test.ts` (TSUP-C-020, TSUP-C-021) and `engine-failure.test.ts` CHEF-C-062.1 and CHEF-C-062.2.
- **Size and risk:** one test-support file and its callers' types; low.
- **Blocks this feature?** No (the missing field is passed now).

# Raised by chat-engine-fixes (implementation, web-typescript)

## CHEF-IMPL-RP-1: The telemetry failure log is one process-wide instance

- **Where:** `turbollm/src/telemetry/failure-log.ts` (`telemetryFailures`), used by every telemetry module's catch.
- **Problem:** the plan's seam table names `boot.ts` wiring for the clock and write; the modules are free functions with no deps object, so they share one module-level instance built on `Date.now` and `console.warn`. Two daemons in one test process share its rate limit.
- **Proposal:** a telemetry context built in `boot.ts` and handed to the queue, uploader, ledger and rollups, holding the log.
- **Safety net:** `chef-telemetry*.test.ts` and the telemetry suites.
- **Size and risk:** about a dozen telemetry modules; medium. **Blocks this feature?** No.

## CHEF-IMPL-RP-2: Turn admission is spread across three route modules

- **Where:** `turbollm/src/chat/chat-routes.ts` (send, continue, compact), `turbollm/src/chat/media/forced-routes.ts` (`holdingSlot`, `once`), `forced-send.ts`.
- **Problem:** each route claims the slot, maps the refusal and releases on its own failure paths; `chat-routes.ts` registers all handlers in one long closure with ten existing findings.
- **Proposal:** one `TurnAdmission` (claim, request key, refusal body, release on throw) that each route calls, and split `chat-routes.ts` per route group.
- **Safety net:** `chef-claims*.test.ts`, `chef-forced-keys`, the chat-routes and compaction suites.
- **Size and risk:** three files, medium. **Blocks this feature?** No.

## CHEF-IMPL-RP-3: The workflow resolver imports the ComfyUI graph builder until the override goes

- **Where:** `turbollm/src/media/workflows/workflow-resolver.ts` (`legacyIntake`) importing `backend/comfyui/comfyui-graph.ts`.
- **Problem:** a workflows module depends on a backend module, only for the test-build override (see CHEF-IMPL-SF-6).
- **Proposal:** delete both with the override once CHEF-C-070.3 is decided.
- **Size and risk:** small. **Blocks this feature?** No.
- **Status:** done in the CHEF-C-107 completion commit (58a5f3c1): `legacyIntake`, `queue/workflows.ts` and `comfyui-graph.ts` are deleted.

## RTMD-RP-INT-11: `lanAuth` is still one 63-line middleware of cognitive complexity 57

- **Where:** `turbollm/src/auth.ts` `lanAuth` (about lines 974-1144); the file is 598 counted lines against a 300 limit.
- **Problem:** one function decides cross-site refusal, the connect UI header, loopback trust, the Tailscale Serve identity, Cloudflare Access and the key check in sequence (one thing per function, short enough to read at a glance). Biome reports complexity 57 (max 15) and 63 lines (max 50).
- **Evidence:** every new admission rule lands inside it and raises the baselined finding: the CHEF-C-090.8 whoami early return took it from 73 to 76 and blocked the route-modules submit (RTMD-SF-INT-11) until the remote-grant branch was moved to `holdToRemoteGrant`.
- **Proposal:** a small pipeline of named admission steps (`refuseCrossSiteWrite`, `admitLocalCaller`, `admitServeIdentity`, `admitAccessLogin`, `admitByKey`), each returning a refusal, an admission or "not decided", with `lanAuth` running them in order; move them to an `auth/` module so `auth.ts` drops below the file limit.
- **Safety net:** `src/auth*.test.ts`, `src/link/link-auth.test.ts`, `src/server.ext-remote.test.ts`, `src/server.connect-ui-header.test.ts`, `src/server.api-cors.test.ts`, `src/server.app-proof.test.ts`, the media access tests and `src/chat/test/chef-whoami.test.ts`.
- **Size and risk:** one file split into a few; high (every request passes through it).
- **Blocks this feature?** No.

## RTMD-INT-RP-1: The ComfyUI guard units and the download manager log through the global console, so their test rigs patch it

- **Where:** `turbollm/src/engines/comfy-guard.ts:80` (holders `warn: console.warn`), `comfy-guard-reload.ts:150,184,197,211,270` and `comfy-guard-reverse-gate.ts:64-69` (direct `console.log`/`console.warn`); their rigs `turbollm/src/engines/test/test-support/guard-rig.ts` (`installCaptures` replaces `console.log/warn/error`) and `turbollm/src/downloads/test/test-support/download-harness.ts:306-311` (`captureConsoleWarnings` replaces `console.warn`).
- **Problem:** an outbound effect (the log) not behind an injected boundary; tests reach it by patching process-wide mutable state (code-quality: Structure, every outbound effect through an injected boundary).
- **Evidence:** the test-support inspection TSUP-C-034.6 had to list these two rigs by name (RTMD-SF-INT-7); a rig that patches the console hides every other line written during its tests, and two rigs active together would capture each other's lines.
- **Proposal:** give the guard units and the download manager one `WarnLine`/log port (the prompt-cache unit already takes `warn: WarnLine`), wired to `stderrWarn` at the composition root; the rigs pass a recording port and stop touching the console.
- **Safety net:** the gpgs_guard vector replay (comfy-guard.characterisation.test.ts) and the dlsf failure-warning tests, which already assert the exact lines.
- **Size and risk:** 4 production files of gpu-guard-split, 1 of downloads-safety, the two rigs; the guard's public surface (GPGS-C-102.3) is unchanged since ports are construction-time.
- **Blocks this feature?** no.

## RTMD-IMPL-RP-1: `code-run-manager.ts` turn method is one 225-line function

- **Where:** `turbollm/src/code/code-run-manager.ts:293-517` (the turn runner, cognitive complexity 38), `:343` (an inner function, complexity 28); the file has 309 non-blank lines. `:465` fires the session title with `void autoTitleFromConversation(...).then(...)`.
- **Problem:** functions over the profile's 50 lines and complexity 15; a fire-and-forget call (code-quality: never fire and forget).
- **Evidence:** RTMD-C-108 wanted the direct title call's failure reported at this call site; doing so would have meant cleaning the whole file's inherited findings inside a route refactor, so the report lives in `autoTitleFromConversation` instead (SPEC-FEEDBACK RTMD-IMPL-SF-6).
- **Proposal:** split the turn runner into named steps (prepare, run, persist, finish) and move the title mirror into a small `SessionTitleSync` that awaits the title and owns its failure.
- **Safety net:** `code-run-manager*.test.ts`, the RTMD Code stream flows and RTMD-C-013.6.
- **Size and risk:** one file, central to Code sessions: medium.
- **Blocks this feature?** No.

## RTMD-IMPL-RP-2: forced generation takes the HTTP request

- **Where:** `turbollm/src/chat/media/forced-routes.ts:24` (`forcedFromSend(c, d, convId, b)`), `:112` (`forcedFromContinue(c, d, conv, b, branchEdit)`).
- **Problem:** domain decisions (is this a forced generation, may the caller generate) read the Hono `Context` to get the credential; the send-turn validate step can only reach them through a port the route closes over the request.
- **Evidence:** `chat/routes/send-route.ts` builds `{ fromSend: (body) => forcedFromSend(c, d, convId, body) }` per request; a test of the validate step with a real forced port needs a request object.
- **Proposal:** the route reads the credential once (`chatMediaCredential(c, d)`) and passes it; `forcedFromSend(d, convId, body, credential)` takes no request.
- **Safety net:** the MGCH forced-send suites, RTMD-C-005.1 (forced-generation order).
- **Size and risk:** two functions and their callers: low.
- **Blocks this feature?** No.

## RTMD-IMPL-RP-3: the run step reaches the whole `Deps`

- **Where:** `turbollm/src/chat/send-turn/turn-ports.ts` (`TurnPorts.deps`), used by `run-turn.ts` and `chat-generation.ts runGeneration(d: Deps, …)`.
- **Problem:** the generation reads a dozen members of `Deps` (config, gate, manager, sandbox, tools, media, chat turns); the step's boundary is therefore the whole daemon, not named ports.
- **Evidence:** RTMD-IMPL-SF-1: a test that builds ports cannot tell which members the run needs, and the `store` name collides with the config store.
- **Proposal:** a `GenerationPorts` interface naming what `runGeneration` and `generation-core.ts` read (config snapshot, gate, engine status, tools, sandbox, media), built once by the boot wiring.
- **Safety net:** `chat-routes.generation.test.ts`, `chat-routes.persist.test.ts`, `generation-core*.test.ts`.
- **Size and risk:** `generation-core.ts` and its three callers (chat, routines, ext): medium.
- **Blocks this feature?** No.

## RTMD-IMPL-RP-4: `modelHold` is keyed on an upstream result's error code

- **Where:** `turbollm/src/chat/held-chat-model.ts:11` (`modelHold(d, resolved)` holds only when `resolved.code === 'model_not_loaded'`); `turbollm/src/chat/send-turn/turn-ports.ts` rebuilds a `ChatUpstreamResult` from a refusal to call it.
- **Problem:** whether a turn is held is decided by matching an error string, and the caller must reconstruct a result shape to ask.
- **Evidence:** the hold port in `turnPorts` passes `{ ok: false, status: 409, code, message }` only so `modelHold` can read `code`.
- **Proposal:** `modelHold(d, refusalCode: string | null)`, or `resolveChatUpstream` answering a `held` variant itself.
- **Safety net:** RTMD held-turns flows, MGEN-C-031 suites.
- **Size and risk:** two callers: low.

## RTMD-IMPL-CX-RP-1: Three JSON body readers for the routes in scope

- **Where:** `turbollm/src/code/routes/code-route-support.ts` `readCodeBody`, `turbollm/src/ext/ext-request.ts` `readExtBody`, the chat group's reader (chat builder), and `turbollm/src/api/http.ts` `jsonBody`/`body` for routes outside scope.
- **Problem:** one rule (empty, value, malformed) written per group (one source of truth); the brief for the parallel build forbade the plan's shared `api/request-body.ts`. `api/http.ts` `jsonBody` also catches every error, not only a parse failure, and reads it as `{}` (swallowed error).
- **Evidence:** the readers can drift (whitespace, a body stream error); the body-reader source scan in the chat agent route suite can no longer see them (RTMD-IMPL-CX-SF-1).
- **Proposal:** one `readJsonRequest(req): { kind: 'value' | 'empty' | 'malformed' }` in `api/` (plan 2.1), with each group mapping `malformed` to its own envelope; `jsonBody` keeps its `{}` answer but only for a `SyntaxError`.
- **Safety net:** the RTMD malformed-body flow, the corpus malformed cases, the `rtmd_body_read` vector judge, the `api/http` callers' suites.
- **Size and risk:** three readers and their callers, small; RTMD-C-011.7 pins the outside routes' answer.
- **Blocks this feature?** No.

## RTMD-IMPL-CX-RP-2: Two mechanisms end a held stream on a revoked key

- **Where:** `turbollm/src/ext/run-stream.ts` (`ExtKeyWatch` on `ConfigStore.onUpdate`) beside `turbollm/src/auth.ts` `holdOpen`/`endStaleStreams`.
- **Problem:** the same rule ("a stream ends when its credential goes") is kept in two places with different triggers (every settings write here, the key routes' explicit call there).
- **Evidence:** RTMD-IMPL-CX-SF-2; a stream from a LAN peer is ended by whichever fires first.
- **Proposal:** fold into RTMD-RP-1's `CredentialHolds`, which records the ext credential and is told of key changes once.
- **Safety net:** the RTMD ext revoked-stream and stream-viewer flows, the server held-streams suite.
- **Size and risk:** `auth.ts`, `ext/run-stream.ts`, `ext/mount.ts`; medium.
- **Blocks this feature?** No.

## RTMD-IMPL-CX-RP-3: `ExtRouteDeps` is declared twice, and `ExtDeps` a third time

- **Where:** `turbollm/src/ext/routes.chats.ts` and `turbollm/src/ext/routes.runs.ts` (`ExtRouteDeps`, the run one with `keys`), `turbollm/src/ext/mount.ts` (`ExtDeps`).
- **Problem:** one shape, three declarations that already differ (one word per concept, one source of truth).
- **Evidence:** a field added for one registrar (`keys`) is invisible to the other unless copied.
- **Proposal:** one `ExtSurfaceDeps` in a small `ext/ext-deps.ts`, used by both registrars and returned by `mountExtApi`.
- **Safety net:** typecheck, the ext mount and route suites.
- **Size and risk:** three files, small.
- **Blocks this feature?** No.

## RTMD-IMPL-CX-RP-4: Archiving a Code session fires its process release and forgets it

- **Where:** `turbollm/src/code/routes/session-routes.ts` `archiveSession` (`void releaseSessionProcesses(run.id)`, moved unchanged from `code-routes.ts:671`).
- **Problem:** fire and forget (code-quality: concurrency is explicit, never fire and forget); a failed release is seen by no one.
- **Evidence:** a release that rejects is lost, and the archive answers `{ ok: true }` either way.
- **Proposal:** await it (the delete path already does) or hand it to a tracked task that logs a failure once.
- **Safety net:** the Code release suite, the archive corpus case.
- **Size and risk:** one handler, small; the answer may come later by the release's duration.
- **Blocks this feature?** No.

## RTMD-IMPL-CX-RP-5: The ext generate and message-create paths still meet through `app.fetch`; the Code list still reads twice

- **Where:** `turbollm/src/ext/message-handlers.ts` `forwardToGenerate`; `turbollm/src/code/routes/session-routes.ts` `listSessions`.
- **Problem:** RTMD-RP-3 and RTMD-RP-7, unchanged by the move: now that generate is `generateTurn` (`ext/generate-steps.ts`), message create could call it directly; the list still reads each conversation twice.
- **Proposal, safety net, size:** as RTMD-RP-3 and RTMD-RP-7 (their `Where` lines name the old files).
- **Blocks this feature?** No.

## RTMD-TEST-RP-1: token usage stats read the wall clock and the process time zone directly

- **Where:** `turbollm/src/chat/usage-stats.ts:158`, `:195`, `:252-256`, `:444`, `:747` (`new Date()`, `getHours()`, `getDate()` on the process zone).
- **Problem:** the clock and the local zone are hidden dependencies, not an injected boundary (code-quality standard, Structure: every clock read goes through an injected boundary).
- **Evidence:** the route-modules corpus case `ch-tokens-usage` answered differently once the local hour changed (RTMD-IMPL-SF-4); the test now has to freeze `Date` globally and set `process.env.TZ` for the whole process to pin it.
- **Proposal:** `tokenUsageStats(range, now: Date, zone: string)` with the route passing the daemon's clock and the configured or system zone; the day and hour keys computed with `Intl.DateTimeFormat` in that zone.
- **Safety net:** the `ch-tokens-usage` corpus case (fixed clock and zone), the existing usage-stats suites.
- **Size and risk:** `usage-stats.ts`, `db.ts` (its facade), `chat/routes/memory-usage-routes.ts`: low.
- **Blocks this feature?** No.

## RTMD-TEST-RP-2: a stale comment in the agent body suite names `chat/chat-routes.ts`

- **Where:** `turbollm/src/chat/chat-agent-routes.body.test.ts:160-161`.
- **Problem:** the comment says chat-routes.ts checks the body shape itself; after route-modules no chat file declares its own `body<` reader (the expected list no longer names it). Comments that lie are noise (code-quality standard, Comments).
- **Evidence:** the expected list on line 163 dropped `chat/chat-routes.ts`; RTMD-C-002.10 to 002.14 allow only the list change, not the comment.
- **Proposal:** after route-modules lands, reword the comment to name `api/request-body.ts` as the chat routes' reader.
- **Safety net:** the test itself.
- **Size and risk:** one comment: none.
- **Blocks this feature?** No.

## RTMD-IMPL-INT-RP-1: `readCappedJson` survives only as an adapter for an existing suite

- **Where:** `turbollm/src/api/request-body.ts` `readCappedJson`, re-exported from `turbollm/src/chat/chat-routes.ts`.
- **Problem:** a second reading of the capped body (malformed read as `{}`) kept beside the one the send route uses (`readCappedJsonRequest`, malformed answered 400); production code exists only for a test (no dead code, one rule).
- **Evidence:** a later caller that picks `readCappedJson` by its name silently gets the pre-RTMD-C-011 rule back. It stays because the existing chat route suite pins its old shape and that assertion is not an allowed existing-suite change (RTMD-C-002.10 to 002.14).
- **Proposal:** when the owner allows that assertion to change, point it at `readCappedJsonRequest` (or the `rtmd_body_read` vectors) and delete the adapter and its re-export.
- **Safety net:** the `rtmd_body_read` vector judge, the RTMD malformed-body and send-route flows.
- **Size and risk:** two production lines and one test, small.
- **Blocks this feature?** No.

Status of RTMD-IMPL-CX-RP-1 after the integration: the Code (`readCodeBody`), ext (`readExtBody`) and chat (`readChatBody`) readers now each map one `readJsonRequest` reading (`api/request-body.ts`) to their own envelope; the body rule lives once. Still open from that entry: `api/http.ts` `jsonBody` catching every error, not only a `SyntaxError`.

## RTMD-TEST-RP-3: the Code stats and the Code session export name a day from the wall clock and the process zone

- **Where:** `turbollm/src/chat/usage-stats.ts:747` (`todayKey` from `new Date()`, `dayKey` with `getDate()` in the process zone) and `turbollm/src/code/session-export.ts:143` (the file name's day from `run.createdAt`, else `new Date()`).
- **Problem:** the clock and the local zone are hidden dependencies, not an injected boundary (code-quality standard, Structure). Same family as RTMD-TEST-RP-1, which covers the chat token usage.
- **Evidence:** the route-modules corpus cases `cd-stats`, `cd-presence-environment-host` and `cd-presence-environment-keyed` (a 180-day heatmap ending the recording day) failed their replay the day after they were recorded (route-modules QA part A, RTMD-C-011.8 and RTMD-C-002.8); `cd-export-markdown` (file name `A-Code-task-<UTC day>.md`) would have failed after the next UTC midnight. The cases now freeze `Date` and set `process.env.TZ` for the whole process to pin them.
- **Proposal:** `codeStats(range, now, zone)` and `codeSessionExportFilename(title, createdAt, now)` with the route passing the daemon's clock and the configured or system zone.
- **Safety net:** the four corpus cases above (fixed day), the existing usage-stats and session-export suites.
- **Size and risk:** `usage-stats.ts`, `db.ts` (its facade), `code/routes/environment-routes.ts`, `code/session-export.ts`, `code/routes/session-routes.ts`: low.
- **Blocks this feature?** No.

## RTMD-TEST-RP-4: the light-imports walker cannot resolve a JSON import, and route-modules keeps a second copy of it

- **Where:** `turbollm/src/code/shells/light-imports.test.ts` (`resolveRelative`, `HEAVY_SOURCES`) and `turbollm/src/rtmd/test/test-support/static-imports.ts`.
- **Problem:** the suite's resolver tries only `.ts`, `.tsx` and `index.ts`, so `boot.ts`'s chain fails with "cannot resolve ./manifest/default-workflows.json from media/workflows/shipped-manifest.ts" on the base commit and the candidate (a guard that errors checks nothing). Its `HEAVY_SOURCES` names `code/code-routes.ts` but not `code/routes/`. The route-modules tests may not change that suite (RTMD-C-002.10 to 002.14), so the walker is copied into `static-imports.ts`, which resolves a data import to itself (duplication, one rule in one place).
- **Evidence:** QA part A, RTMD-C-002.10 note on `code/shells/light-imports.test.ts`.
- **Proposal:** after route-modules lands, make the suite import `firstForbiddenChain` from one shared test-support module, add `/^code\/routes\//` to `HEAVY_SOURCES`, and delete `rtmd/test/code-routes-light-imports.test.ts`.
- **Safety net:** both suites' positive controls.
- **Size and risk:** two test files and one support module: none to production.
- **Blocks this feature?** No.

## RTMD-TEST-RP-5: the worktree guard reads one file of a route group that spans eight

- **Where:** `turbollm/src/code/worktree-wiring.test.ts:22` (`routes/turn-routes.ts`) and `turbollm/src/rtmd/test/code-worktree-wiring.test.ts`.
- **Problem:** the suite reads only `code/routes/turn-routes.ts`, which holds none of the seven operational calls, so two of its three guards check nothing (QA part A, RTMD-C-002.13). RTMD-C-002.13 lets the suite change one path literal only, so the same three predicates run again over the source probe's Code modules in a route-modules test (duplication).
- **Evidence:** QA part A RTMD-C-002.13.
- **Proposal:** after route-modules lands, have the suite read the Code entry point and every `code/routes/*.ts`, assert each operational call is seen at least once, and delete the route-modules copy.
- **Safety net:** the route-modules copy, which fails on a direct `run.repoRoot` at any call site.
- **Size and risk:** two test files: none to production.
- **Blocks this feature?** No.

## MGWF-VAL-RP-1 (media-generation/workflows): Settings sections copy their card, heading and spacing classes instead of sharing building blocks

- **Where:** `turbollm/web/src/screens/SettingsScreen.tsx` (every section, for example `:478-479`, `:581`, `:634`, `:991-992`, `:1140`, `:1641-1642`: `rounded-lg border border-border bg-panel p-4` and `mb-3 text-[13px] font-semibold uppercase tracking-wide text-faint` repeated as literal class strings), `turbollm/web/src/media/MediaGenerationSection.tsx:33-34`, `turbollm/web/src/media/workflows/WorkflowsSection.tsx:60-63` (its own `mt-6` inside the content pane's `gap-6`, a 15 px sentence-case heading) and `ModeRow.tsx:39-41`.
- **Problem:** copy-paste of presentation values; there is no section card, section header or secondary-action building block, so each section restates sizes and gaps (code-quality standard, Names and Functions: one concept, one place).
- **Evidence:** the Workflows section drifted from its siblings (heading size and case, double gap, primary Import button), which the owner reported at media-generation/workflows revision 16; MGWF-C-112 now requires the shared building blocks.
- **Proposal:** a `SettingsSectionCard` with a `SettingsSectionHeader` (heading plus optional end action) in `web/src/components/settings/`, used by every section; the content pane's gap stays the only spacing between sections.
- **Safety net:** golden:mgwf-section-layout's relations run against two other categories as well, and the existing `SettingsScreen*.test.tsx` suites.
- **Size and risk:** every Settings section file; visual only, no behaviour or persisted format.
- **Blocks this feature?** No. The Workflows implementation can introduce the shared blocks and use them; migrating the other sections is the rest of this proposal.

## MGWF-R18-RP-1 (media-generation/workflows): `isImageMode` means "takes an input image"

- **Where:** `turbollm/src/media/workflows/domain/values.ts:68-70`; callers `domain/mapping-check.ts:38`, `domain/proposal.ts:29`, `domain/size.ts:51`.
- **Problem:** the name says one thing and the function does another. `isImageMode(mode)` returns `takesInputImage(mode)`, which is true for image to image and image to video. This breaks the code-quality standard's naming rule: say why, one word per concept.
- **Evidence:** MGWF-C-066 and `tools/reference/mgwf_manifest_entry.py` use "image-mode entry" for the modes that make an image (text to image, image to image). Reusing `isImageMode` for MGWF-C-066's preset rule would give image to video the SD 1.5 presets and leave text to image out.
- **Proposal:** delete `isImageMode`. Callers use `takesInputImage` from `src/media/domain/values.ts`. The MGWF-C-066 code uses `!makesVideo(mode)`.
- **Safety net:** `vectors-mgwf-mapping-check.test.ts`, `vectors-mgwf-proposal.test.ts`, `vectors-mgwf-size.test.ts`.
- **Size and risk:** four files in one module, no public API.
- **Blocks this feature?** No. It may be done in scope while `values.ts` is open for revision 18.

## MGWF-R18-RP-2 (media-generation/workflows): Reading a default's state writes to disk

- **Where:** `turbollm/src/media/workflows/workflow-catalog.ts:106-123` (`defaultNow`, called by every capabilities read, job resolution and event publish); `defaults-in-effect.ts:32-38` (`write`, with its version-only equality, SB-13).
- **Problem:** a hidden side effect. A query decides the version in effect and persists the kept copy, and the persist is skipped by a partial equality check. This breaks the code-quality standard's rules: no hidden side effects, and one source of truth.
- **Evidence:** SB-13 (a stale kept copy survives a same-version content change). Every read performs file-system work. Whether the kept copy is up to date depends on which client read first.
- **Proposal:** decide and persist the version in effect once per node listing change (the listing's ready transition and each recheck) and once at boot. `defaultNow` then reads that state without writing. The store compares whole records (or a content hash), not version numbers.
- **Safety net:** `vectors-mgwf-version-in-effect.test.ts`, `mgwf-defaults.test.ts`, and the fallback flows (`flow:mgwf-fallback-*`).
- **Size and risk:** two files, plus the catalog's listing subscription. The resolver and capabilities read depend on it.
- **Blocks this feature?** No, if the two changed defaults get a new version number (plan R18.2).

## MGWF-R18-RP-3 (media-generation/workflows): Persisted and shipped workflow records are trusted by type casts

- **Where:**
  - `turbollm/src/media/workflows/defaults-in-effect.ts:44` (`JSON.parse(...) as DefaultInEffect`; `keptCopy` is used without checking its fields);
  - `domain/manifest.ts:45-50` (`json as {...}` and `raw.defaults as RawEntry[]`; `entry.models.map` throws a bare `TypeError` naming no entry when `models` is missing).
- **Problem:** the boundary does not fail fast with a clear error; the cast hides missing fields. This breaks the code-quality standard's errors rule: fail fast at the boundary.
- **Evidence:** a kept copy written before revision 18 has no `native`. The capabilities read would carry `undefined` where the contract says `null`, unless every reader remembers to default it. A malformed packaged manifest stops the boot with an error that names no entry.
- **Proposal:** `parseKeptCopy(json): WorkflowRecord | null` and `parseManifestEntry(json, index)`. Each checks the fields the record needs, fills documented defaults (`native: null`), and names the entry or file in its error.
- **Safety net:** `mgwf-defaults.test.ts` and `mgwf-manifest.test.ts`, plus new cases for a pre-revision-18 kept copy and a manifest entry without `models`.
- **Size and risk:** two files, small. Defaults and boot depend on them.
- **Blocks this feature?** No. The `native: null` default is part of plan R18.2.

## MGWF-R18-IMPL-RP-1 (media-generation/workflows): A failed download action is only written to the browser console

- **Where:** `turbollm/web/src/media/workflows/DownloadLines.tsx:13-15` (`act` catches the Pause, Resume, Cancel or Try again call and calls `console.warn`).
- **Problem:** the failure is swallowed (Errors rule). The user sees nothing.
- **Evidence:** with the daemon refusing a set action (403 without `config:write`, or 409 because the set has ended), the button does nothing visible. The section's other calls (Check again, Use for) show their failure as the section notice.
- **Proposal:** pass the section's failure callback into `DownloadLines`, like `useRowActions` does for the other calls.
- **Safety net:** a `WorkflowsSection.downloads.test.tsx` case answering the pause route with 409 and expecting the notice.
- **Size and risk:** two files. No other users.
- **Blocks this feature?** no.

## MGWF-R18-IMPL-RP-2 (media-generation/workflows): One `mgwf.import.drop_message` element carries every section failure

- **Where:** `turbollm/web/src/media/workflows/WorkflowsSection.tsx` (`notice` state; rendered with `data-testid="mgwf.import.drop_message"`). It holds the drop refusal, a failed Check again, a failed Use for and a failed import read.
- **Problem:** one name for several concepts (Names rule). The test ID says "drop message" for failures unrelated to dropping. A later failure silently replaces an earlier one.
- **Evidence:** a failed Check again shows under the drop-message test ID. Tests that look for it cannot tell which action failed.
- **Proposal:** a `sectionNotice` with a kind (`drop`, `call`), rendered under its own test ID per kind, cleared by the action that set it.
- **Safety net:** the existing import drop tests plus one per failing call.
- **Size and risk:** one component and its tests. The test ID is in `validation/test-ids.json`, so the spec owner decides.
- **Blocks this feature?** no.

## MGWF-R18-IMPL-RP-3 (media-generation/workflows): `useWorkflowAccess` takes `undefined` as "no read yet"

- **Where:** `turbollm/web/src/media/workflows/use-workflow-access.ts`.
- **Problem:** it passes a missing value as a signal (Errors rule). SB-15 needs to know that no read has answered. The parameter stays `string | null | undefined` because `web/src/lib/chef-config-access.test.tsx` (chat-engine-fixes, read-only here) calls it with a host string.
- **Evidence:** a caller that passes `read?.host` after a failed read gets `unknown`, which is right only by convention.
- **Proposal:** take the query state, `{ status: 'pending' | 'failed' } | { status: 'read'; host: string | null }`, once the chat-engine-fixes test is moved to it.
- **Safety net:** the `chef_config_access` vector test and the SB-15 cases in `WorkflowsSection.cards.test.tsx`.
- **Size and risk:** two files plus that test (another feature's).
- **Blocks this feature?** no.

## MGWF-R18-IMPL-RP-4 (media-generation/workflows): The manifest reader trusts stated presets; only the release check validates them

- **Where:** `turbollm/src/media/workflows/domain/manifest.ts` (`defaultRecord` passes `entry.presets` through) and `domain/workflow-record.ts` (`sizePresets` uses stated presets as they are). `domain/manifest-check.ts` checks them in tests only.
- **Problem:** packaging mistakes are refused at boot for the native size but not for the presets. One rule lives in two places.
- **Evidence:** a manifest listing two default presets boots. Its width default then comes from the first one marked default.
- **Proposal:** `readManifest` runs `nativeSizeProblems` on the raw JSON and refuses the manifest on any problem, as it does for a missing native size.
- **Safety net:** `vectors-mgwf-manifest-entry.test.ts` and `mgwf-manifest.test.ts`. Check that every fixture manifest passes the check first.
- **Size and risk:** one file. Every manifest seam user (chat and chat-engine-fixes tests) boots through it.
- **Blocks this feature?** no.

## MGWF-R18-IMPL-RP-5 (media-generation/workflows): `ItemButtons` takes six loose parameters

- **Where:** `turbollm/web/src/media/workflows/WorkflowItem.tsx` (`ItemButtons({ text, mode, active, imported, actions, name })`).
- **Problem:** too many parameters. `active` and `imported` are flags derived from the item the caller already has.
- **Proposal:** pass the `CardItem` and derive `active` and `imported` inside.
- **Safety net:** `WorkflowsSection.rows.test.tsx` MGWF-C-003.1, and the import and replace tests.
- **Size and risk:** one file.
- **Blocks this feature?** no.

## MGEN-R48-RP-1 (media-generation): the GPU hold has a pure model that production does not use

- **Where:** `turbollm/src/media/domain/gpu-hold.ts` (imported only by `turbollm/src/media/test/vectors-gpu-hold.test.ts`), compared with `turbollm/src/engines/comfy-guard-holders.ts` and `comfy-guard-reload.ts`, which run in the daemon.
- **Problem:** two implementations of one policy (counted holders, one unload, one reload, starts held). The vector suite proves the copy that does not ship (code-quality: one source of truth, no dead code).
- **Evidence:** the `mgen_gpu_hold` vectors pass while the real guard drops a refused reload (plan SB-4) and lets a job render without a hold (SB-5). The manual test found the bug the vectors could not.
- **Proposal:** have `GpuHolders` and `ModelReload` delegate their decisions to the pure model, as the revision 48 plan does for the pending reload (`engines/pending-reload.ts`), or delete the copy and run the vectors against the guard through `guard-rig.ts`.
- **Safety net:** `gpgs_guard` replay (`comfy-guard.characterisation.test.ts`), `vectors-gpu-hold.test.ts`, the `media/test/gpu-*.test.ts` flows.
- **Size and risk:** 3 production files; gpu-guard-split owns the guard units.
- **Blocks this feature?** No. The plan keeps the new pending-reload model used by production, so the pattern is not repeated.

## MGEN-R48-RP-2 (media-generation): engine state labels are hard-coded English and the rail chip is named by the wire enum

- **Where:** `turbollm/web/src/components/StateChip.tsx:4-10` (`LABELS`), `turbollm/web/src/components/Shell.tsx:322` (`aria-label={`Engine: ${engineState} — open Engines`}`), `screens/engines/EngineStatusHeader.tsx`, `screens/engines/MonitorTab.tsx`, `screens/EnginesScreen.tsx:772`.
- **Problem:** user-facing text not from a string catalogue, and an accessible name that differs from the visible label (code-quality: names; MGEN-C-083's rule applies only to the new `reload_pending` label).
- **Evidence:** a screen reader hears `running` where the pill shows `Running`. The pseudo-locale check of MGEN-C-036.10 can only pass for the new state, so the chip mixes catalogued and hard-coded labels.
- **Proposal:** one engine-state label catalogue that `StateChip` reads, with the accessible name built from the same label.
- **Safety net:** Shell and Engines screen render tests reading the chip's text and name.
- **Size and risk:** 5 web files; no wire change.
- **Blocks this feature?** No (the plan fixes only the rail chip's name, SB-8, if the owner says so).

## MGEN-R48-RP-3 (media-generation): a paused load is recognised by comparing the engine's error text

- **Where:** `turbollm/src/engines/comfy-guard-reload.ts:278-281` (`hasPausedLoad`: `status.err?.message === LOAD_PAUSED`), `comfy-guard-reverse-gate.ts:11`, `manager.ts` `load` catch (stores the paused text as `errInfo`).
- **Problem:** state carried as a display string. A paused load is an engine "error" whose message is compared to a constant (code-quality: no hidden state, booleans and records over sentinels).
- **Evidence:** any change to the paused text, or an engine error that happens to read the same, changes what a release loads. The UI shows a paused load as an `error` state with that text.
- **Proposal:** the Manager keeps an explicit "paused load" record (opts) beside its state. The guard reads it, and status shows it as a pending reload (fits MGEN-C-116's one record).
- **Safety net:** `gpgs_guard` gg-034 and the paused-load cases, `engine-lifecycle.restart.test.ts`.
- **Size and risk:** Manager, reload unit, reverse gate, status view; gpu-guard-split's vectors read the paused text.
- **Blocks this feature?** No.

## MGEN-R48-RP-4 (media-generation): the event channel takes one extra feed

- **Where:** `turbollm/src/events/events-routes.ts:30-38` (`EventsRouteOptions.feed`), `turbollm/src/media/http/media-channel.ts`.
- **Problem:** the channel's options are built for media alone. A second module with its own payload events (the reload failure, gated by `models:load`) has to be merged into the media feed or wrap it.
- **Evidence:** the reload event must not need `media:generate`, but `media-channel.ts` is the only feed.
- **Proposal:** `feeds: ChannelFeed[]`, each with its own admission check; `runConnection` starts and closes each.
- **Safety net:** `events-routes.test.ts`, `events-channel.errs*.test.ts`, the media event tests.
- **Size and risk:** 2 files plus their tests.
- **Blocks this feature?** No. Plan 11.3 E proposes this as the small in-scope change.

## MGEN-R48-RP-5 (media-generation, test support): fake daemons decide access by credential name, not by its capabilities

- **Where:** `turbollm/web/src/test/mgwf-fake-daemon.ts:50-51` (`mayRead`, `mayWrite` compare the credential name), `turbollm/web/src/test/mgen-fake-daemon.ts` (`configAllowed = credential === 'owner'`).
- **Problem:** a hidden rule: the fakes' access follows a name list, not `WHOAMI_CAPABILITIES`, which is what the daemon checks. A new credential (revision 48's `remote_models_load`) gets access it does not hold unless each fake is changed by hand.
- **Evidence:** `mayRead` lets `remote_models_load` read workflows although it holds no `media:generate`; `mediaAllowed` in the parent fake had the same flaw until revision 48's tests derived it from the capabilities.
- **Proposal:** one `holds(credential, capability)` helper over `WHOAMI_CAPABILITIES`, used by every fake route check.
- **Safety net:** the existing access tests of each sub-feature (`mgwf` config access, `Shell.media-status` remote credentials) pass before and after.
- **Size and risk:** 2 test-support files; the workflows branch owns `mgwf-fake-daemon.ts`.
- **Blocks this feature?** No.

## MGEN-R48-RP-6 (media-generation, test support): the GPU rig has no seam for the reload's settle point

- **Where:** `turbollm/src/media/test/gpu-reload-pending.test.ts` (the pr-005 race wraps `Manager.start` on the instance), `turbollm/src/media/test/test-support/gpu-rig.ts`.
- **Problem:** the "hold released before the refusal settles" race can only be placed by intercepting `manager.start`'s rejection, a test reaching inside the reload's call path.
- **Evidence:** a change of how `ModelReload` starts the model (for example through `load` or a new start port) silently stops the test from placing the release where SB-4 needs it.
- **Proposal:** once `PendingReload` takes outcomes through `apply({ op: 'outcome' })`, give the rig an outcome hook on the guard's log port (or the record) so the test releases on the "refused" outcome itself.
- **Safety net:** the pr-005 test in `gpu-reload-pending.test.ts` and vector pr-005.
- **Size and risk:** test support only.
- **Blocks this feature?** No.
## GPGS-RP-3 (gpu-guard-split): the guard's engine fakes are hand-cast partial Managers

- **Where:** `turbollm/src/engines/test/test-support/guard-doubles.ts` (`RigEngine.manager`, built as an object literal `as unknown as Manager`), `turbollm/src/engines/comfy-guard.test.ts:34-63` (`fakeManager`, passed as `mgr as never`), and the media GPU hold suites' engine doubles.
- **Problem:** each fake implements only the Manager calls the guard made when it was written and is cast past the type checker, so the guard's real dependency on the Manager is not a named interface (code-quality: data and platform access sit behind interfaces; no hidden dependencies).
- **Evidence:** GPGS-C-010 needs the guard to put the engine in the failed-load state (seam plan 11.3 B proposes `Manager.recordLoadFailure`). The rig's double now has it; `fakeManager` in `comfy-guard.test.ts` does not, and the type checker cannot say so. If the guard calls the new method, the not-selected tests in that file (`:136`, `:161`) throw a TypeError inside the reload, and GPGS-C-102.6 forbids editing their assertions.
- **Proposal:** a `GuardEngine` port in `comfy-guard-ports.ts` listing exactly the Manager calls the guard uses (status, currentOpts, restartOpts, clearError, stopAndWait, start, load, restart, onStateChange, recordLoadFailure). The Manager implements it, and every fake is typed against it without a cast.
- **Safety net:** the guard characterisation suite, `comfy-guard.test.ts`, `comfy-guard.swap.test.ts`, the media GPU hold suites, all unchanged in their assertions.
- **Size and risk:** the ports file, the guard, and every test that fakes the engine (about 12 files); construction only.
- **Blocks this feature?** No, but the implementer of GPGS-C-010 must keep the old fakes working, or raise the conflict as spec feedback.

## MGEN-R48-RP-7 (media-generation): the reload's loaded outcome comes from the engine state, not from the start returning

- **Where:** `turbollm/src/engines/comfy-guard-reload.ts` (`follow`, `onEngineState`) and `turbollm/src/engines/manager.ts:457-499`. `start` returns only after `awaitNotStarting`, which polls the state every 200 ms on `loadTiming`.
- **Problem:** `Manager.start` settles some time after the engine reads running. Under a test clock it does not settle until shutdown. An outcome taken from its return therefore comes late. As a workaround, the reload listens to the Manager's state while an attempt is the current one, and takes the loaded outcome at the change to running. Because the prompt-cache restore wait has its own readiness listener and GPGS-C-103.1 allows only one, the attempt settles its outcome as soon as its start returns and only then waits to restore the cache; a start that returns with the engine still starting is read as this attempt's load (`attemptEndOf`), including when the status names no model yet (the guard's test managers do that; the real Manager names it). A load that fails after that point reaches the failed-load state through the Manager but is not reported as a reload failure.
- **Proposal:** make `Manager.start` resolve on the state change itself (a promise the readiness check settles), so the guard can await it and drop the listener.
- **Safety net:** the parent reload flows and the 200-sequence test, the guard restore wait suite, and the Manager start tests.
- **Size and risk:** `manager.ts` and the guard. Every load goes through this start path.
- **Blocks this feature?** No.

## MGEN-R48-RP-8 (media-generation): `comfy-guard-reload.ts` is at the 300-line limit

- **Where:** `turbollm/src/engines/comfy-guard-reload.ts` has 300 non-blank lines (after the thrown-start outcome moved to `thrownEndOf` in `comfy-guard-reload-attempt.ts` and the stopping warning of MGEN-R48-IMPL-SF-2 was restored), and GPGS-C-102.1 allows 300: any further line fails it.
- **Problem:** the unit holds the choice of what to reload (deferred, paused or suspended: `takeChoice`, `reloadOnReleaseInstead`, `modelKeyLoadedOnRelease`) as well as the attempt and its outcomes. The next change will not fit.
- **Proposal:** move the choice, with its prompt cache file, into `comfy-guard-reload-choice.ts`. `ModelReload` keeps the unload, the attempt and the outcome.
- **Safety net:** the guard characterisation, reload outcome, swap and restore wait suites.
- **Size and risk:** two engine files; construction only.
- **Blocks this feature?** No.

## MGEN-R48-RP-9 (web): biome failures that were already in the files the backend rows and the notice touch

- **Where:** `turbollm/web/src/components/Shell.tsx`: NavRail is over 50 lines with complexity 20, Shell has complexity 16, and one hook has an extra dependency. `turbollm/web/src/screens/SettingsScreen.tsx` is 961 lines, with several functions over complexity 15. `turbollm/web/src/lib/api.ts` is 811 lines.
- **Problem:** these files already broke biome's size and complexity limits before this change. This change added the state label hook to NavRail, the notice to Shell, the row classes to the Theme row, and one request function to `api.ts`.
- **Proposal:** move NavRail's engine chip into its own component. Move SettingsScreen's General category into `screens/settings/GeneralSection.tsx`, built on `SettingRow`.
- **Safety net:** the Shell and Settings screen tests and the row layout end-to-end test.
- **Size and risk:** three files; construction only.
- **Blocks this feature?** No.

## MGEN-R48-RP-10 (web): accent-coloured text actions miss WCAG AA contrast in the light theme

- **Where:** every `text-accent` text action on a light surface, for example `turbollm/web/src/screens/models/LibraryDownloadsNotice.tsx:35` ("Show" on `bg-panel`) and about 120 other `text-accent` uses under `turbollm/web/src/screens`. Tokens in `turbollm/web/src/index.css:17` (`--accent: #c96442`).
- **Problem:** `--accent` on `--panel` (#ffffff) is 3.9:1 and on `--panel-2` (#f4f2ee) 3.5:1; normal-size text needs 4.5:1. `--on-accent` white on `--accent` is also 3.9:1. Dark passes (6.4:1). No existing token reaches 4.5:1 as accent text on the light panels (`--accent-hover` reaches 4.2:1).
- **Evidence:** axe-core flagged the reload notice's Load again button (MGEN-C-036.10). This change fixed that one control locally (ink on a panel button, as `MediaStatusChip` does) without touching tokens; the other accent actions still fail the same scan.
- **Proposal:** add a text-safe accent token (for example `--accent-ink`, light about #a34e30, dark = `--accent`) used for accent-coloured text, keeping `--accent` for fills and borders; or darken the light `--accent`. A design decision for the owner.
- **Safety net:** an axe scan per screen in light and dark (the browser checks already used for MGEN-C-036.10), plus screenshots of the primary buttons.
- **Size and risk:** `index.css` and every `text-accent` use; visual change across the app.
- **Blocks this feature?** No.

## MGEN-R48-RP-11 (media-generation): the reload notice moves focus by querying the document for `main`

- **Where:** `turbollm/web/src/media/ReloadNotice.tsx`, `dismiss` (`document.querySelector<HTMLElement>('main')`, then sets `tabIndex` on it).
- **Problem:** a hidden dependency on the shell's markup and a side effect on an element the component does not own (it mutates `main.tabIndex`). Breaks "no hidden side effects" and "outbound effects through an injected boundary".
- **Evidence:** a shell without a `main`, or a second `main`, silently leaves focus on the body after dismiss, which MGEN-C-036.10 forbids; nothing reports it.
- **Proposal:** the shell passes a focus target (a ref or an `onDismissed` callback that focuses its content region, which owns its own `tabIndex={-1}`).
- **Safety net:** the MGEN-C-036.10 dismiss-focus tests in `ReloadNotice.test.tsx` and the shell test.
- **Size and risk:** `ReloadNotice.tsx`, `Shell.tsx`; small.
- **Blocks this feature?** No.

## MGNB-RP-1 (media-generation/nsfw-blur): the blur row hand-writes its own row layout

- **Where:** `turbollm/web/src/media/nsfw/BlurSetting.tsx:29-48`.
- **Problem:** copies a title/control row with its own classes instead of `SettingRow`, so it drifts from the General row layout (see MGEN-R48-IMPL-SF-7 at 390 px); the help is a separate paragraph, not the switch's accessible description.
- **Evidence:** QA screenshot `settings-390-light.png` at e8b635b6: the blur checkbox at the right end while the shares-GPU checkbox stacks under its text.
- **Proposal:** render the row through `SettingRow` with the help as the description, once the owner decides MGEN-R48-IMPL-SF-7.
- **Safety net:** the MGNB blur-setting tests and a row layout check like `mgen-settings-row-layout.spec.ts`.
- **Size and risk:** one file; MGNB tests on the label structure.
- **Blocks this feature?** No.

## MGEN-R48-RP-12 (media-generation): the number of waiting jobs has two definitions

- **Where:** `turbollm/src/media/media-jobs.ts:60-66` (`queueSnapshot`: live jobs minus the runner's job) and `turbollm/src/media/queue/generation-queue.ts:44-46` (`waitingJobs`: jobs in state queued), read by `media-status.ts` (status read) and `queue-status.ts` (`mgen.queue`).
- **Problem:** one piece of state with two sources of truth; "running" is the runner's job, which `job-runner.ts:37` names only once the backend has the job, so a starting job is neither queued nor running in the snapshot.
- **Evidence:** real-app check of 0e9a8926: status `q:1, running:false` while the only job started ComfyUI, while `mgen.queue` said 0; the web reducer kept whichever came last. Pinned by `queue-count-running.test.ts`.
- **Proposal:** the queue owns one `waiting()` count and one `current()` job (set at `start`, cleared at end); the snapshot, the status read, the model wait and the event all read those.
- **Safety net:** `queue-count-running.test.ts`, `jobs-queue.test.ts`, the queue phase and model wait vectors.
- **Size and risk:** three daemon files; the snapshot shape is a wire contract, unchanged.
- **Blocks this feature?** No; the clarify fixes the count now, this records the single-owner design.
- **Status:** done in the rev 48 clarify implementation. `GenerationQueue` keeps its current job from `start` to the end (`runningId()`) and has one `waitingCount()` over `waitingJobs`. `MediaJobs.queueSnapshot` reads both, so the snapshot, the status read and the `mgen.queue` event share one count. The runner's own `runningJob()` is left as it is: cancel uses it to decide whether to interrupt the backend.

## MGEN-R48-RP-13 (media-generation, test support): the chat fake daemon derives the engine state from its loaded model

- **Where:** `turbollm/web/src/test/mgch-chat-daemon.ts`, the `/api/v1/status` and `/api/v1/models` routes of `installChatDaemon`.
- **Problem:** hidden derived state in a fake: the engine state is rewritten from `model` (running or stopped), so any other state a test sets through `options.engine` is lost unless the route special-cases it (reload pending now does).
- **Evidence:** a chat test asking for `reload_pending` got `stopped` until the route was taught that one state.
- **Proposal:** the chat daemon keeps one engine record (state, model, pending reload) that tests set through `setEngine`, and the status and model list read from it.
- **Safety net:** the mgch composer and wait tests, `composer-reload-pending.test.tsx`.
- **Size and risk:** one test-support file; every mgch chat test uses it.
- **Blocks this feature?** No.

## MGEN-R48-RP-14 (web): `ModelLoadMenu` is one 179-line component in a 327-line file

- **Where:** `turbollm/web/src/components/ModelLoadMenu.tsx`: the component function (about lines 40-470), with the label rule at `:102`.
- **Problem:** the profile's Biome size and complexity limits, already exceeded at 0e9a8926: function length 179 (max 50), cognitive complexity 28 (max 15), file length 327 (max 300), and two `useKeyWithClickEvents` findings. The trigger label, the keyboard highlight, the grouping of local and linked models, the eject row and the blocked reason all live in one function.
- **Evidence:** a change to what the trigger names, such as the clarify's "the picker shows the unloaded model's name", has to be made through a component prop (`loadedName`) because no separate trigger exists, and the screen has to know which name wins.
- **Proposal:** split it into `ModelPickerTrigger` (label, icon, blocked reason, test ID), `ModelPickerList` (groups, search, highlight) and a pure `pickerLabel({ loaded, remote, unloadedForRender, ejecting })`, which gets vector tests.
- **Safety net:** `ModelLoadMenu*.test.tsx`, `composer-reload-pending.test.tsx`, the chat and code screens' model picker tests.
- **Size and risk:** one component and its two callers (`ChatScreen`, `CodeHomeScreen`).
- **Blocks this feature?** No.

## MGEN-R48-RP-15 (web, test support): the media fake daemon sends a `running` job in `mgen.queue`, which the daemon never sends

- **Where:** `turbollm/web/src/test/mgen-fake-daemon.ts:359` (`apply` sends `mgen.queue { phase, hold_reason, queued, running, model }`), and every status flow that drives the chip through `publish(fake, rendering(...))` (`turbollm/web/src/test/mgen-status-surfaces.ts:12-20`).
- **Problem:** a fake whose wire differs from the real one. The daemon's `mgen.queue` is `{ phase, hold_reason, model, queued }` (`turbollm/src/media/queue/queue-status.ts:62-69`); the running job reaches the page only through `mgen.job` events. The fake also sets `model` while the queue is running, which the daemon sends only while reloading (`queue-status.ts:54`).
- **Evidence:** the chip tests passed while the real app showed "Freeing the GPU (unloading )" and "Rendering, step of": the fake always handed the page a running job with numbers and a model, so the empty placeholders never appeared.
- **Proposal:** the fake replays the daemon's event sequence for a scene change (job events from the job, queue events without `running`, `model` only while reloading), ideally from a recorded daemon capture checked by a contract test on both sides.
- **Safety net:** `Shell.media-status.test.tsx`, `Shell.media-status-freeing.test.tsx`, `MediaStatusPanel.test.tsx`, the Settings > ComfyUI status block tests.
- **Size and risk:** one test-support file; every web status flow uses it.
- **Blocks this feature?** No.

## MGEN-R48-RP-16 (web): stage text fills an unknown placeholder with an empty string

- **Where:** `turbollm/web/src/media/mgen-status-text.ts:152-161` (`StatusWords.stage`: `step: running?.step ?? ''`, `total: running?.total ?? ''`, `model: model ?? ''`); `turbollm/web/src/media/chat/card-view.ts:39-40` and `turbollm/web/src/media/chat/GenerationCard.tsx:31-33` (chat: `job.step ?? 0`, `job.model ?? ''`).
- **Problem:** a missing value is passed on as a signal (empty string or 0) instead of choosing a text that does not need it (code-quality: never pass null-like values as a signal).
- **Evidence:** "Rendering, step of" in the header chip before ComfyUI reports a sampling step, "Freeing the GPU (unloading )" in the chip and the chat card; the card would read "Rendering, step 0 of 0" in the same window.
- **Proposal:** one pure `stageText(job)` shared by the chip, the panel and the card that answers a keyed text whose placeholders are all known, and is vector-tested for the null cases.
- **Safety net:** `Shell.media-status-freeing.test.tsx`, `card-view.vectors.test.ts`, `card-strings.test.tsx`.
- **Size and risk:** three files across the parent and media-generation/chat.
- **Blocks this feature?** No.

## MGEN-R48-RP-17 (daemon and web): the job's wire fields are listed three times on the daemon and parsed twice

- **Where:** `turbollm/src/media/queue/job-book.ts` `snapshot()` (about lines 146-163) and `publish()` (about lines 198-215) build the same `id, state, stage, model, step, total, percent, jobs_ahead, end` fields; `turbollm/src/media/media-jobs.ts` `runningView()` builds a third subset; `turbollm/src/media/media-status.ts` `runningFrom()` and `turbollm/web/src/media/mgen-events.ts` `runningOf()` each parse a running job from an untyped record.
- **Problem:** copy-paste of one wire shape (code-quality: one source of truth per piece of state). The queue snapshot is typed `Record<string, unknown>`, so the status re-parses what the daemon itself built.
- **Evidence:** adding the freeing stage's `model` (MGEN-C-030.6) had to touch all five places; missing any one of them is how the real app showed "Freeing the GPU (unloading )" on one surface while another was right.
- **Proposal:** one `jobWire(job)` in the job book that both `snapshot()` and `publish()` spread, a typed `MediaRunningJob` built by the job book for the queue snapshot (so `runningFrom` disappears), and the web's `runningOf` kept as the only parser at the wire boundary.
- **Safety net:** the daemon's freeing-model progress suite and job lifecycle and snapshot suites under `src/media`, the web `mgen-events` suite and the Shell media status suites.
- **Size and risk:** four daemon files, one web file; the event and snapshot shapes are a public contract, so the change must keep every field.
## MGCH-R20-RP-1 (media-generation/chat): `ToolCallRecord` is declared twice

- **Where:** `turbollm/src/chat/db.ts:425-463` and `turbollm/web/src/lib/chat-types.ts:35-50`; `turbollm/src/contract/chat.ts` already holds `ToolOutput` for the same reason.
- **Problem:** one wire shape with two declarations, whose comments already differ (the web copy says `diff` is "not currently persisted", the daemon persists it). Breaks "one source of truth per piece of state".
- **Evidence:** revision 20 adds `notRun` and `awaitingApproval` to the stored call; with two declarations one side can miss a field and the type checker cannot tell. The Details crash (MGCH-C-038.3) came from the same pattern.
- **Proposal:** declare `ToolCallRecord` once in `src/contract/chat.ts`; `db.ts` and `chat-types.ts` re-export it. Planned as R3 of the revision 20 plan.
- **Safety net:** daemon and web type checks; `contract.test.ts`.
- **Size and risk:** three files, types only.
- **Blocks this feature?** No (the plan does it as R3).

## MGCH-R20-RP-2 (media-generation/chat): the approval executor reports outcomes as text and repeats its frame in seven branches

- **Where:** `turbollm/src/tools/execute-with-approval.ts:113-185` (seven `await sink({ event: 'tool_call', data: { ..., status: 'done', result } })` branches: MCP refused, sandbox refused, refused before policy, Deny policy, unattended, budget run out, timeout, deny).
- **Problem:** copy-paste of the terminal frame; the reason a call did not run exists only as result text, so callers cannot tell a deny from a stop or a timeout (the code-quality standard: one level of abstraction, no stringly-typed outcomes).
- **Evidence:** a Stop during the wait is reported as "Denied by user." with `status: 'done'` (plan SB-10); revision 20 needs the reason as data and has to add it to three of these branches.
- **Proposal:** a `GateOutcome` union (`ran`, `refused { reason }`, `not_run { reason: expired | declined | stopped }`) returned by one gate function, and one place that turns an outcome into the frame and the stored record.
- **Safety net:** the executor's tests and `tool-approval.test.ts`, plus characterisation of each branch's frame and result text before the change.
- **Size and risk:** one file and its two callers (`generation-core.ts`, routines' runner); shared by chat, routines and the External Chat API.
- **Blocks this feature?** No.

## MGCH-R20-RP-3 (media-generation/chat): no error boundary between a chat card and the page

- **Where:** `turbollm/web/src/media/chat/MessageGenerations.tsx`, `GenerationCard.tsx`, `ResultDetails.tsx`; the chat screen has no boundary around a reply's parts.
- **Problem:** a render error in one card unmounts the whole app (blank page), which the Details crash showed. Failure is not contained where it happens.
- **Evidence:** MGCH-C-094 (the flat Details answer threw while rendering and blanked the page).
- **Proposal:** a small error boundary per generation card that shows the card's own error text and logs the error; the shape check of MGCH-C-094 stays the first defence.
- **Safety net:** a Vitest render of a card whose child throws.
- **Size and risk:** one new component, one wrapper line.
- **Blocks this feature?** No.

## MGCH-R20-RP-4 (media-generation/chat): the approval registry is module-level mutable state

- **Where:** `turbollm/src/tools/approval-gate.ts:16` (`const pending = new Map()`), read and written by `waitForToolApproval`, `resolveToolApproval` and `pendingToolApprovalName`.
- **Problem:** hidden global state shared by every daemon instance in a process (tests boot several), not injected (the code-quality standard: every outbound effect and shared state behind an injected boundary).
- **Evidence:** two test daemons in one process share pending approvals keyed only by `<convId>:<callId>`; the approval wait's timer is a bare `setTimeout`, so tests of the one-minute wait (MGCH-C-090, MGCH-C-092) must mock global timers.
- **Proposal:** an `ApprovalRegistry` class with an injected clock, owned by `Deps`, passed to the executor and the approve route.
- **Safety net:** the approval gate's tests and the approve route's tests.
- **Size and risk:** the gate, the executor, the approve route, Code's ask mode (`code-session.ts`).
- **Blocks this feature?** No.

## MGCH-R20-RP-5 (media-generation/chat): the Details route builds its answer inline and reads the job as the owner

- **Where:** `turbollm/src/chat/media/chat-media-routes.ts:32-49`; `turbollm/src/chat/media/chat-media-port.ts:77-79`.
- **Problem:** an untyped wire answer built in the handler; the port offers only an owner read, so a route cannot ask with the caller's credential.
- **Evidence:** the flat answer drifted from the web client's type unnoticed (MGCH-C-038.3); plan SB-8 (the owner's visibility for any reader).
- **Proposal:** R1 of the plan types the answer; a `ChatMediaPort.statusFor(jobId, credential)` lets the route use the caller's visibility if the owner decides SB-8 is a bug.
- **Safety net:** `api-details.test.ts` on the new shape.
- **Size and risk:** two files.
- **Blocks this feature?** No.

## MGCH-R20-TA-RP-1 (media-generation/chat): the chat approval wait has no clock seam, so its tests mock the whole daemon's timers

- **Where:** `turbollm/src/tools/approval-gate.ts:54-61` (`setTimeout(..., waitMs)` inside `waitForToolApproval`) and `turbollm/src/tools/execute-with-approval.ts:156-170` (`Date.now()` for `budget.waitedMs`); used by `turbollm/src/chat/media/test/test-support/not-run.ts` (`expireApproval`).
- **Problem:** the wait's timer and its elapsed time read the global clock directly, not an injected boundary (standard: every outbound effect, including the clock, goes through an injected boundary).
- **Evidence:** a wait of one minute is the shortest the settings take, so the flow checks of an expired call (MGCH-C-090, .091.3, .092.1, .092.4) enable `t.mock.timers` for `setTimeout` across the in-process daemon while the call reaches the gate, then reset it; every other timer the daemon arms in that window is mocked too and dropped at the reset. It works today only because nothing else the turn needs is timed in that window.
- **Proposal:** give the chat turn's approval wait a clock port (a `ChatTurnsOptions`-style test option, or `Deps.clock`) that arms the timeout and reads elapsed time; the tests then end the wait through the port.
- **Safety net:** `chat-routes.approval-wait.test.ts`, `execute-with-approval.test.ts`, `approval-gate.test.ts` and the new `tool-not-run.test.ts`, passing before and after.
- **Size and risk:** two production files and the boot wiring; Code's ask mode shares `waitForToolApproval` (no limit there).
- **Blocks this feature?** No.

## MGCH-R20-TA-RP-2 (media-generation/chat): model-script reads a tool result by call ID only

- **Where:** `turbollm/src/chat/media/test/test-support/model-script.ts` (`toolResultFor`, `toolResults`).
- **Problem:** `toolResultFor(callId)` answers the first result with that ID in the last request that holds one, so two calls sharing an ID (MGCH-R20-SB-9) cannot be told apart through it; `tool-call-ids.test.ts` reads `toolResults()` by position instead.
- **Evidence:** with call ID `call_0` used in two rounds, `toolResultFor('call_0')` answers the first call's result even after the second ran.
- **Proposal:** key results by request index and position (`toolResultAt(request, position)`), and keep `toolResultFor` for the unique-ID case with an assertion that the ID is unique in that request.
- **Safety net:** the tests that call `toolResultFor` (tool-approval, tool-lifecycle, tool-not-run, tool-withheld) passing before and after.
- **Size and risk:** one test-support file.
- **Blocks this feature?** No.

## MGCH-R20-IMPL-RP-1 (media-generation/chat): `MessageBubble.tsx` holds the whole reply view in one file

- **Where:** `turbollm/web/src/screens/chat/MessageBubble.tsx` (747 counted lines; `MessageBubble` has cognitive complexity 84 over 147 lines; `ToolCallCard` and `InlineToolStep` are above 15).
- **Problem:** markdown rendering, tool cards, the live timeline, completed replies, edit mode, variants and research badges share one file, so each feature adds a branch to the same function (Biome `noExcessiveLinesPerFile`, `noExcessiveCognitiveComplexity` were already failing at base).
- **Evidence:** revision 20 added the chat-reply image rule, not-run rows in reply order and the leading-card spacing there; each raised an existing finding (complexity 75 to 84, 723 to 747 lines).
- **Proposal:** move `Markdown`/`ReplyMarkdown` to `screens/chat/Markdown.tsx`, tool rows to `screens/chat/tool-rows/`, and the completed-reply body (`text | segments | annotated`) to its own component chosen by a pure function.
- **Safety net:** the `src/screens/chat` and `src/media/chat` Vitest suites and the mgch Playwright checks.
- **Size and risk:** UI only, one screen; mechanical moves.
- **Blocks this feature?** No.

## MGCH-R20-IMPL-RP-2 (media-generation/chat): the approval executor grew three not-run branches

- **Where:** `turbollm/src/tools/execute-with-approval.ts` (`executeToolCallWithApproval` complexity 51 to 70, 80 to 91 lines).
- **Problem:** the not-run outcomes (`expired`, `declined`, `stopped`) are new branches beside the existing text-only ones; MGCH-R20-RP-2's `GateOutcome` would make them one return value.
- **Evidence:** this revision added `answerNotRun` and three call sites to it.
- **Proposal:** as MGCH-R20-RP-2.
- **Safety net:** `execute-with-approval.test.ts`, `tool-not-run.test.ts`, `tool-withheld.test.ts`.
- **Size and risk:** as MGCH-R20-RP-2.
- **Blocks this feature?** No.

## MGCH-R20-TA-RP-3 (media-generation/chat): the empty-reply extra pass overwrites the turn's usage

- **Where:** `turbollm/src/chat/generation-core.ts` (the BUG-001 extra pass, `finalUsage = chunk.usage` inside its read loop, about line 1105).
- **Problem:** the extra pass is a second engine request with no tools (`buildEngineRequest(..., 'none')`), yet its usage replaces the first round's, so the reply's stats (`promptTokens`, `genTokens`) describe a request the user never sees. One source of truth per piece of state is broken: the stats claim to be the turn's.
- **Evidence:** the 49eab8c1 real-app check read "885+512 tokens" on a new Default agent chat as "the generate tools were not sent"; 885 is the extra pass's prompt (system prompt and user message, no tools) and 512 its output. The first round did offer the tools (`web-composer-paths.test.ts` MGCH-C-001.1 web composer path).
- **Proposal:** keep the first round's usage as the turn's and record the extra pass separately (`stats.extraPass: { promptTokens, genTokens }`), or sum the two with the count of requests.
- **Safety net:** a generation-core test with a scripted empty first round asserting the stored stats name both requests.
- **Size and risk:** one function; the stats shape is read by the chat footer and the bench ledger (`bench_result{source:'chat'}`).
- **Blocks this feature?** No.
- **Status (chat-engine-fixes implementation rev 15):** done as CHEF-C-116 by the first option: the round's figures are kept and the extra pass's are not stored.

## MGCH-R20-TA-RP-4 (media-generation/chat): a chat request to mlx-lm with no max_tokens is cut at mlx-lm's 512-token default

- **Where:** `turbollm/src/chat/generation-core.ts` (`buildEngineRequest`: no `max_tokens` when Settings has no cap, `clampMaxTokens`), with the MLX engine (`mlx_lm/server.py`, `--max-tokens` default 512).
- **Problem:** "no cap" means "the engine's default", which is unlimited on llama-server and 512 on mlx-lm, so a thinking model's round ends mid-reasoning with no answer and no tool call. A hidden dependency on an engine default.
- **Evidence:** on the owner's dev build, both requests of the new-chat turn (`a0f3518c`) ended after about 422 words of reasoning, cut mid-sentence; the reply was empty and the BUG-001 extra pass ran. The engine's `server.py` reads `max_tokens` from the body, else `--max-tokens` (default 512).
- **Proposal:** when the turn has no cap, send the context room left (`ctxMax - promptTokens`) as `max_tokens` to engines whose default is finite (mlx, mlx-vlm), or start mlx-lm with `--max-tokens` set to the loaded context.
- **Safety net:** a generation-core test asserting the request body for engine kind `mlx` carries a `max_tokens` when Settings has none.
- **Size and risk:** request shaping for every MLX turn; routines and the gateway share `buildEngineRequest`.
- **Blocks this feature?** No, but it makes MGCH-C-001 look broken on MLX models.
- **Status (chat-engine-fixes implementation rev 15):** done as CHEF-C-114 (`src/chat/reply-length.ts`, marked kinds `mlx` and `mlx-vlm` in `engines/catalog.ts`).

## MGCH-R20-IMPL-RP-5 (media-generation/chat): the forced send's output is decided twice, and the command is parsed in two places

- **Where:** `turbollm/src/chat/media/forced-routes.ts:39` (`output: output === 'auto' ? leadingCommand(text)?.command ?? 'image' : output`) and `:167`; `turbollm/src/chat/media/domain/send-route.ts` (`forcedOutput`); `turbollm/web/src/media/chat/composer-commands.ts` (`leadingCommand`, `LEADING_TOKEN = /^\/(\S+)(?:\s+|$)/`, against the daemon's `/^\/(image|video)(?=\s|$)/`).
- **Problem:** `sendRoute` decides the forced output internally but returns only the mode, so the route handler re-derives the output from the text with its own fallback (`?? 'image'`), which is a second source of truth for the same decision. The web composer keeps its own command regex, which reads tokens differently from the API's (for example `/image\u00a0fox`).
- **Evidence:** MGCH-C-010.1 (web composer body) came from the composer and the API reading the same send differently; a later change to `forcedOutput` would silently disagree with the `output` logged and stored by `freshSend`.
- **Proposal:** `sendRoute` returns `output` on its `forced` route and the handlers use it; the composer's local check (MGCH-C-107) uses one shared command pattern exported from a module both packages import.
- **Safety net:** `vectors-send-route.test.ts` extended with the output; `forced-output.test.ts`; `composer-commands` unit tests on the token edge cases.
- **Size and risk:** two daemon files, one web file; the vector file is the test author's.
- **Blocks this feature?** No.

## MGCH-R20-TA-RP-5 (media-generation, parent): two definitions of "jobs queued" feed the status chip

- **Where:** `turbollm/src/media/media-jobs.ts:54-67` (`queueSnapshot`: `queued: live.length - (running ? 1 : 0)`, `running` from `queue.runningId()`), `turbollm/src/media/queue/generation-queue.ts:44-46` (`waitingJobs`: jobs whose state is `queued`, the `mgen.queue` event's count), `turbollm/src/media/queue/job-runner.ts:37` (the runner's current job is set only once `runner.run` starts, after the backend start and the GPU free).
- **Problem:** one piece of state (how many jobs wait) has two sources of truth that disagree while a job is `starting` or `freeing_gpu`: the snapshot counts it as queued and reports no running job, the event does not. The web reducer (`web/src/media/mgen-events.ts`) takes whichever came last, and `QueueStatus.publish` sends no new `mgen.queue` while its own count is unchanged, so a snapshot read during the start leaves the stale count shown.
- **Evidence:** real-app run of media-generation/chat at 4ad434a5: the header chip read "Queued, 1 ahead · 1 queued" while the only job was starting (`status.running` null falls back to `mgen.stage.queued` with `ahead` filled from the global count, `web/src/media/mgen-status-text.ts:123`, `src/media/domain/status-view.ts:54`), and "1 queued" during the render.
- **Proposal:** one queue count function in the queue (`waitingJobs`) used by both the snapshot and the event; the snapshot's `running` is the job that has left `queued`, whatever its state; the chip never fills `ahead` from the queue length.
- **Safety net:** a parent node test on comfy-stub with autostart reading `/api/v1/status` and the `mgen.queue` events while the only job is `starting` and while it renders (MGEN-C-021, MGEN-C-080.3).
- **Size and risk:** three parent files; every status reader (chip, panel, Settings > ComfyUI block, Android status) shares the shape.
- **Blocks this feature?** No (parent-owned).

## MGCH-R20-TA-RP-6 (media-generation/chat): the card turns an unknown step and total into 0, and freezes its live text at the stage change

- **Where:** `turbollm/web/src/media/chat/card-view.ts:41` (`step: job.step ?? 0, total: job.total ?? 0`), `turbollm/web/src/media/chat/GenerationCard.tsx:28-36` (`cardJob`, same coercion) and `:46-50` (`useAnnounced` stores the text of the render where the state changed).
- **Problem:** null used as a signal is coerced to a number the job never had, and the announcement copies a formatted stage text rather than deciding what to say from the job, so the parent's step-less stage-change event becomes "Rendering, step 0 of 0" in both the visible line and the live region, and the live region keeps it for the whole render.
- **Evidence:** real-app run at 4ad434a5, step1.log: visible "Rendering, step 0 of 0" for three seconds before step 1, live region "Rendering, step 0 of 0" until Done.
- **Proposal:** `CardJob.step` and `total` stay nullable; `cardView` answers the rendering stage without counts until the total is known (needs a spec decision on the text: the spec's only rendering string carries step and total); the announcement is chosen in `announcements.ts` from the job, not from rendered text.
- **Safety net:** `card-stages.test.tsx` MGCH-C-071.3 (both tests), `card-view.vectors.test.ts`.
- **Size and risk:** two chat web files.
- **Blocks this feature?** No.
- **Status (implementation of 4d3fef42):** the coercion is gone: `CardJob.step` and `total` stay undefined until the job reports them, `cardView` gives no rendering text without them and says so (`keepsEarlierStage`), and the card keeps its earlier stage line and announcement until the first step (SPEC-FEEDBACK MGCH-R20-IMPL-10). The announcement still copies formatted text in `GenerationCard.tsx` (`useShownStage`, `useAnnounced`), not a decision in `announcements.ts`; moving it there remains proposed.

## MGCH-R20-IMPL-RP-7 (media-generation/chat): the card reads the stored part state through an unchecked cast

- **Where:** `turbollm/web/src/media/chat/GenerationCard.tsx` `cardJob` (`part.lastState as CardJobState`, `job.state as CardJobState`), and the repeated `ReturnType<typeof useJobCard>` / `ReturnType<typeof useJobCard>['entry']` parameter types in the same file.
- **Problem:** a value from storage and from the parent's snapshot is cast to the card's state union without a check (fail fast at the boundary); the hook's return type has no name, so every sub-component restates it.
- **Evidence:** a stored part whose `lastState` is not one of the nine states (an older row, a typo in the daemon) reaches `cardView`'s exhaustive switch and makes `stageText` return undefined, which the card then renders as an empty stage, with no error anywhere.
- **Proposal:** a `cardJobState(value: string): CardJobState` parser in `card-view.ts` that maps an unknown state to a visible failure; export `JobCard` as the named return type of `useJobCard`.
- **Safety net:** a `card-view` unit test for an unknown stored state; `card-reopen.test.tsx`.
- **Size and risk:** two chat web files.
# Raised by media-generation/gallery (web-typescript, contract revision 26 planning)

## MGGL-R26-RP-1: The string lookup finds a missing key by comparing the answer with the key, across three chained hooks

- **Where:** `turbollm/web/src/media/gallery/mggl-strings.ts:76-85`, `turbollm/web/src/media/chat/mgch-strings.ts` (`useMgchText`), `turbollm/web/src/media/mgen-strings.ts:115-118`.
- **Problem:** each prefix's hook calls the one below it and treats "the answer equals the key" as "missing", then fills its own English text (Errors: a sentinel value as a signal). A translation whose text equals its key is indistinguishable from a missing one. Revision 26 adds plural forms, which need the raw template before filling, a fourth thing this chain has to carry.
- **Evidence:** the gallery's plural lookup has to call `t(key)` with no values to get the raw template, relying on `fillTemplate` leaving unknown placeholders in place.
- **Proposal:** one catalogue lookup, `lookup(key): string | undefined`, over the provider's catalogue and then the merged English tables of every prefix. `text(key, values)` and `countText(key, count, values)` are built on it.
- **Safety net:** `mgen-strings.test.tsx`, `mgen-strings.vectors.test.ts`, the gallery and chat strings suites and the pseudo-locale checks, all passing unchanged before the change.
- **Size and risk:** three files and their callers' imports. Low.
- **Blocks this feature?** No.

## MGGL-R26-RP-2: The sidebar resize handle swallows storage errors and cannot be used by keyboard

- **Where:** `turbollm/web/src/screens/chat/SidebarResizeHandle.tsx:19-26` (`readSavedSidebarWidth`, `catch` returning 224), `:57-61` (empty `catch` around `localStorage.setItem`), `:67-74` (`role="separator"` with no `tabIndex`, `aria-valuenow`, `aria-valuemin`, `aria-valuemax` or key handling).
- **Problem:** two failures are swallowed with no trace (Errors). A focusable-looking separator cannot be focused or moved by keyboard (Accessibility). The width bound is read from `window` inside the module rather than passed in, so the shells cannot clamp again on resize (suspected bug SB-7 of the gallery plan).
- **Evidence:** a disabled or full storage silently loses the chosen width on every visit. Keyboard users cannot resize the sidebar at all.
- **Proposal:** a `useSidebarWidth()` hook owning the saved width, its clamp on window resize and a visible-once warning when storage fails; the handle becomes a focusable separator with value attributes and ArrowLeft/ArrowRight steps.
- **Safety net:** characterisation tests of the saved-width read and write and of the drag, in the ChatScreen and workspace media mode suites.
- **Size and risk:** one file plus the two shells that use it (ChatScreen, WorkspaceTwoColumnShell). Low.
- **Blocks this feature?** No.

## MGGL-R26-RP-3: The chat result frame and the gallery viewer frame compute the same fit

- **Where:** `turbollm/web/src/media/chat/result-frame.ts` (planned on `fix/media-chat-web-typescript`, MGCH-C-093) and `turbollm/web/src/media/gallery/viewer-frame.ts` (planned here, MGGL-C-067).
- **Problem:** both scale an item's recorded width and height to a maximum height and a column width and set the frame's aspect ratio (Structure: one source of truth). They are built in parallel on two branches, so neither can import the other now.
- **Evidence:** a fix to one, such as the decoded-size fallback for a record with no size, would have to be made twice.
- **Proposal:** once both branches are merged, one `mediaFrame(size, maxHeightPx)` in `web/src/media/`, used by both; each keeps its own maximum.
- **Safety net:** the `mgch_result_frame` vector test and the gallery viewer-fit browser checks.
- **Size and risk:** two small pure modules and their two callers. Low.
- **Blocks this feature?** No.

## MGGL-R26-RP-4: The Workspace mode control repeats each segment's markup for the active and inactive cases

- **Where:** `turbollm/web/src/components/WorkspaceModeTabs.tsx:91-117` (`SegmentRow`), and the rail at `:120-139`.
- **Problem:** the active segment is a `span` and the others are `Link`s. The two branches copy the layout classes and content (copy-paste). Revision 26's equal widths, icons-only fallback and test IDs would have to be added to both branches.
- **Evidence:** the earlier `flex-auto`/`px-1.5` tuning had to be made in both branches; a missed one would make the active segment a different width (MGGL-W-001.7).
- **Proposal:** one `ModeSegment` component that renders a `Link` with `aria-current="page"` when active, or keeps the `span` but takes the shared classes and content from one place.
- **Safety net:** `WorkspaceModeTabs.test.tsx` and `workspace-mode-characterisation.test.tsx`.
- **Size and risk:** one file. Low. It can be done as part of the revision 26 change, which rewrites `SegmentRow` anyway.
- **Blocks this feature?** No.

## MGGL-R26-RP-5: The chat list toolbar is written twice in ConversationSidebar, once per layout

- **Where:** `turbollm/web/src/screens/chat/ConversationSidebar.tsx` (1 089 lines): the toolbar buttons at about `:555-565` and again at `:605-620`, both with `data-testid="chat.import.action"`, the same `title` text and the same handlers.
- **Problem:** copy-paste of the toolbar markup (Structure). Two elements can carry the same test ID on one screen, and a label or handler change must be made twice. Revision 26's overflow into More actions (MGGL-W-005.3, .4) and Media's Import (SF-1) would have to be built into both copies.
- **Evidence:** the two Import buttons differ only in `shrink-0`; the New folder button exists in one copy only.
- **Proposal:** one `ListToolbar` component fed by the pure `listToolbarLayout` (planned in `web/src/screens/chat/list-toolbar-layout.ts`), used by Chat and Media, with the More actions menu inside it.
- **Safety net:** `web/src/screens/chat/list-toolbar-layout.test.ts`, `web/src/media/gallery/gallery-media-import.test.tsx`, the Chat import tests and `web/e2e/mggl/test/mggl-sidebar.e2e.ts`.
- **Size and risk:** one file split in two, plus the Media shell. Low to medium.
- **Blocks this feature?** No, but it is the natural place to build MGGL-W-005.
- **Status (implementation, revision 26):** done. `web/src/screens/chat/SidebarListToolbar.tsx` is the one expanded toolbar, fed by `list-toolbar-layout.ts`, and used by Chat and Media. The collapsed rail keeps its own short column of icon buttons.

## MGGL-R26-RP-6: Each browser test stack boots its own daemon and Vite server with copied code

- **Where:** `turbollm/web/e2e/msti/test/msti-stack.ts` and `msti-daemon-entry.ts`; `turbollm/web/e2e/mggl/test/mggl-stack.ts` and `mggl-daemon-entry.ts` (added with the revision 26 gallery tests).
- **Problem:** the child-process start, ready-line wait, Vite dev server with the daemon proxy and teardown are copied between stacks (Structure: copy-paste in test code). A fix to one, such as the start deadline under a loaded machine, is missed in the other.
- **Evidence:** the mggl stack's start deadline had to be raised to 300 s on a busy machine; the msti stack still has its own value.
- **Proposal:** one `e2e/shared/daemon-stack.ts` taking the entry file, ready prefix, port and extra environment, used by both stacks.
- **Safety net:** the two stacks' own suites.
- **Size and risk:** test code only. Low.
- **Blocks this feature?** No.

## MGGL-R26-RP-7: ChatScreen and ConversationSidebar are too large to change safely

- **Where:** `turbollm/web/src/screens/ChatScreen.tsx` (2 184 lines) and `turbollm/web/src/screens/chat/ConversationSidebar.tsx` (1 060 lines). Revision 26 added the import handoff (`useImportHandoff`) to the first and the toolbar actions to the second.
- **Problem:** both files are far past the size the code-quality standard expects (Structure: god component). Both carry lint findings from before this change: Biome and react-hooks findings in `ChatScreen.tsx`, and a11y findings in `ConversationSidebar.tsx`. Every feature that touches chat adds to them.
- **Evidence:** `sh .dexter/quality/web/biome.sh` and `eslint.sh` on both files report the same findings at `49540282` and after this change.
- **Proposal:** take the import and export wiring (`useChatTransfer`, the handoff, the hidden input and the feedback lines) out of ChatScreen into one `ChatTransferArea` used by Chat and the Media shell. Split ConversationSidebar into the folder tree, the row and the sidebar frame.
- **Safety net:** `web/src/screens/chat/*.test.tsx`, `web/src/media/gallery/transfer/*.test.tsx`, `gallery-media-import.test.tsx`, `mggl-sidebar.e2e.ts`.
- **Size and risk:** large, medium risk. Several features change these files.
- **Blocks this feature?** No.

## MGGL-R26-RP-8: Media's import result reaches Chat through history state

- **Where:** `turbollm/web/src/media/gallery/transfer/imported-chat-handoff.ts`, `use-import-opening-chat.ts`, `ChatScreen.tsx` `useImportHandoff`.
- **Problem:** the skipped-items notice and the model mismatch ride in `location.state`, which ChatScreen reads once and then clears with a replace navigation. History state is a loose channel (Structure: hidden coupling): it is untyped at the boundary, and a result that arrives after the navigation has no way through (SPEC-FEEDBACK MGGL-R26-IMPL-8).
- **Proposal:** a small import-result store (one module-level store read with `useSyncExternalStore`), written by the import hook and read by the chat it opened, so a late result still lands.
- **Safety net:** `gallery-media-import.test.tsx` and the Chat import tests.
- **Size and risk:** three files. Low.
- **Blocks this feature?** No.

## ERRS-RP-17: The forward-delete queue cases sometimes hang until the 60 s test timeout

- **Where:** `turbollm/src/media/test/errs-forward-delete.test.ts` `queueCase` (lines 25-63), cases `dq-006` and `dq-007`.
- **Problem:** a case waits on the link pair (`deleteOnF`, `hostQuiet`, `within`) with no per-step deadline shorter than the test timeout, so a missed signal shows up only as `test timed out after 60000ms` with no step named (Structure: concurrency is not explicit about who waits for what; Errors: the failure is not reported at the step that failed).
- **Evidence:** at `2ad7a40b`, with the warn-line helper of that commit, `dq-006` timed out in one of two runs of `--test-name-pattern="dq-00[67]\)"`; with contract 12's helper, `dq-007` timed out in three of five whole-file runs and `dq-006` in one full ERRS run. The refusal lines for the hung case are written after the timeout, so the deletes do go out late.
- **Proposal:** give each wait in `queueCase` its own named deadline (as `within` already does for the link events) and have `hostQuiet` report which request is still open; then find the late flush in the forwarding queue.
- **Safety net:** the file's own 13 tests, run ten times in a row.
- **Size and risk:** one test file and possibly `forward-delete` queue code. Low.
- **Blocks this feature?** No, but QA runs of this file can be red for timing alone.

## CHEF-R15-RP-1: The extra pass is a second copy of the round's stream reader

- **Where:** `turbollm/src/chat/generation-core.ts:1055-1166` (the BUG-001 extra pass) against the round's reader at `651-816`.
- **Problem:** about 90 lines of SSE splitting, error-chunk handling, usage and timings capture, reasoning and parser events, abort hooks and the end-of-stream flush are written twice (one thing per function; no copy-paste). The copies have already drifted: the extra pass ignores HTTP errors (CHEF-R15-SB-1), never times its reasoning (CHEF-R15-SB-3) and emits no progress.
- **Evidence:** CHEF-C-116 has to change usage handling in the extra-pass copy only; every earlier reader fix (GitHub #177's `.catch()` on cancel, the stop-as-abort check) had to be made in both.
- **Proposal:** one `readRoundStream(res, sinks)` returning the round's text, reasoning, tool calls, usage, timings and prompt-progress figures; the round loop and the extra pass both call it and decide what to keep.
- **Safety net:** `generation-core*.test.ts`, `chat-routes.generation.test.ts`, `chat-routes.engine-error.test.ts`, `chat-routes.stop.test.ts`, the CHEF parser and interrupted-tail tests.
- **Size and risk:** one file, every streamed turn; medium to high. Part of RP-27.
- **Blocks this feature?** No.

## CHEF-R15-RP-2: The request token estimate is private to the LiteRT-LM module

- **Where:** `turbollm/src/engines/litert-lm-request.ts:262-274` (`messageText`), `turbollm/src/ext/context-limit.ts:18-22` (`estimateTokens`).
- **Problem:** the only adapter that makes `estimateTokens` safe on the loop's messages (null content, array parts, tool calls, past reasoning) is a private function of an engine module, so a second caller would copy it (no copy-paste; dependencies point inward).
- **Evidence:** CHEF-C-114 needs the same estimate for every request on a short-default engine; calling `estimateTokens` on the loop's messages directly throws on an assistant tool-call message (CHEF-R15-SB-7).
- **Proposal:** move `messageText` unchanged into `context-limit.ts` and add `estimateRequestTokens(messages, tools)`; `litertLmToolsFor` calls it.
- **Safety net:** the LiteRT-LM tool-fit tests (`litert-lm-request.test.ts`, `chat-routes.litert-lm-tools.test.ts`, `generation.litert-lm-tools.test.ts`) before and after the move.
- **Size and risk:** two files, small. **Blocks this feature?** No; the revision 15 plan does it as the first step of CHEF-C-114.
- **Status (implementation rev 15):** done: `estimateRequestTokens` and `estimateToolTokens` in `ext/context-limit.ts`; `litertLmToolsFor` calls them. `estimateTokens` itself still assumes string content (CHEF-R15-SB-7).

## CHEF-R15-RP-3: The reply stats are computed inline at the end of `runGenerationCore`

- **Where:** `turbollm/src/chat/generation-core.ts:1220-1291`.
- **Problem:** the stats rule (usage over timings, prompt-progress and delta-count fallbacks, LiteRT-LM prefill) reads a dozen turn-wide mutable variables inside the 770-line function, so it can only be tested by streaming a turn (one level of abstraction per function; pure where possible).
- **Evidence:** CHEF-C-116's rule is fixed by `chef_turn_figures` vectors that cannot be fed to it without a stream stub.
- **Proposal:** `reply-stats.ts` with a pure `replyStats(kept, turn)`; the loop gathers the kept round's figures and the turn's times and calls it.
- **Safety net:** `chat-routes.generation.test.ts`, `db.message-stats.test.ts`, the stats tests of the turn and the interrupted-turn suites, run before and after the move.
- **Size and risk:** one new file, one function shortened; small. **Blocks this feature?** No; the revision 15 plan does it before CHEF-C-116.
- **Status (implementation rev 15):** done: `src/chat/reply-stats.ts` `replyStats`. The kept-round figures are still turn-wide `let`s inside `runGenerationCore` (CHEF-R15-RP-1, RP-27).

## CHEF-R15-RP-4: A chat's sampling is spread over the engine request with no allow-list

- **Where:** `turbollm/src/chat/generation-core.ts:302-307` and `1380-1382`; `turbollm/src/chat/conversation-body.ts:14-18`.
- **Problem:** any key of a chat's stored sampling becomes a request field and overrides the request's own `model`, `messages`, `stream` and token-limit keys (fail fast at the boundary; one source of truth). The public API path already guards against this (`engineSampling` goes under the request fields).
- **Evidence:** CHEF-R15-SB-6: `{stream: false}` breaks the turn; `max_completion_tokens` bypasses the Settings cap on mlx-lm and vLLM.
- **Proposal:** validate sampling keys at the conversation body against the sampler names the engines take, and put the chat's sampling under the request's own fields as `engineSampling` is.
- **Safety net:** `conversation-body` tests, `chat-routes.conversation-body.test.ts`, the sampling tests per engine (`chat-routes.litert-lm-sampling.test.ts` and the BUG-006 mapping tests).
- **Size and risk:** two files; existing chats holding odd keys would be refused on their next edit. Medium.
- **Blocks this feature?** No.

# Raised by chat-engine-fixes test author (web-typescript, revision 15)

## CHEF-R15-TA-RP-1: Chat route tests rebuild the route dependencies by hand in each harness

- **Where:** `turbollm/src/chat/test/test-support/engine-kind-daemon.ts` (`deps`), `turbollm/src/chat/test/chat-routes.litert-lm-sampling.test.ts`, and the other route-level chat harnesses that build a `Deps` double field by field.
- **Problem:** `registerChatRoutes` takes a wide dependency object (registry, manager, model router, remote catalogue, tools, settings, store, approvals) with no test-support builder, so every route-level test writes its own partial double, casts it, and drifts from the real wiring (one source of truth; small seams). A field a new route reads fails at run time in some harnesses only.
- **Evidence:** writing the revision 15 harness needed a hand-made engine manager, model router and tool registry double; the linked-host path needed `modelRouter.resolveRemoteTarget` and `remoteCatalog.modelOn` found by reading the routes.
- **Proposal:** one `chatRouteDeps(overrides)` builder in `src/chat/test/test-support/` that returns a typed, complete double with real defaults (in-memory store, no tools, one local engine), used by the route harnesses.
- **Safety net:** the chat route suites that use their own doubles, run before and after each harness moves to the builder.
- **Size and risk:** test support only; small per harness. **Blocks this feature?** No.

## CHEF-R15-TA-RP-2: The test scratch root is named by `Date.now()`, so a test that mocks the clock loses its directory

- **Where:** `turbollm/src/test-support/scratch-roots.ts:17-20` (`createScratchRoot`) and `:46-51` (`isAbandoned`).
- **Problem:** the root's creation time is read from `Date.now()`; a test that mocks `Date` before its first `tmpDir` names the root by the mocked time, and every other test process then sweeps it as abandoned mid-run (ENOENT on the next `mkdtemp`). The failure appears only when several test files run together (no hidden coupling to global state).
- **Evidence:** the revision 15 reply-length tests failed with `ENOENT ... mkdtemp` in a combined run and passed alone, until `EngineKindDaemon.boot` took its directory before mocking the clock.
- **Proposal:** read the creation time from `performance.timeOrigin + performance.now()` (not mocked by `t.mock.timers` `Date`), or judge abandonment by the owner process only.
- **Safety net:** `src/test-support/tmp.test.ts` and `scratch-roots` tests.
- **Size and risk:** one file, small. **Blocks this feature?** No (worked around in the harness).

## CHEF-R15-TA-RP-3: The reply's Copy and Read aloud actions have no test IDs

- **Where:** `turbollm/web/src/screens/chat/MessageBubble.tsx:1225-1226` (`CopyButton`, `SpeakButton`).
- **Problem:** Edit has `chat.message.edit`, but Copy and Read aloud can only be found by their English accessible names, so a test of which actions a reply offers depends on wording (stable selectors).
- **Evidence:** the CHEF-C-098 SB-4 test finds them by role and name `Copy` and `Read aloud`.
- **Proposal:** add `chat.message.copy` and `chat.message.speak` to the components and to `validation/test-ids.json` of the owning feature.
- **Safety net:** the MessageBubble action tests.
- **Size and risk:** two attributes; small. **Blocks this feature?** No.

# Raised by chat-engine-fixes implementer (web-typescript, revision 15)

## CHEF-R15-IMPL-RP-1: Every feature's English strings are wired into the media string hook

- **Where:** `turbollm/web/src/media/mgen-strings.ts` (`useMgenText`: `catalogue[key] ?? MGEN_STRINGS[key] ?? MGWF_STRINGS[key] ?? CHEF_STRINGS[key]`), importing `media/workflows/mgwf-strings.ts` and, since this revision, `screens/chat/chef-strings.ts`.
- **Problem:** the media module is the owner of a fallback chain that each new feature extends by editing it, so a chat string makes the media module import from the chat screen (dependencies point the wrong way; one reason to change per module). The provider and hook keep their `mgen` names while serving every feature.
- **Evidence:** CHEF-C-098.10 needs `chef.reply.empty` replaceable through the one provided catalogue; the only way without a second provider was a fourth table in the media hook.
- **Proposal:** a neutral `lib/strings.ts` holding the provider, `fillTemplate` and a hook over a catalogue composed once at the app root from every feature's English table; `useMgenText` becomes an alias until callers move. Related: MGGL-R26-RP-1 (missing-key detection).
- **Safety net:** `mgen-strings.test.tsx`, `mgen-strings.vectors.test.ts`, `WorkflowsSection.strings.test.tsx`, `gallery-strings.test.tsx`, `chef-reply-notice.test.tsx` (CHEF-C-098.10).
- **Size and risk:** one new module, every `useMgenText` caller over time; small per step.
- **Blocks this feature?** No.

## CHEF-R15-IMPL-RP-2: The "visible text" of a reply is written three times

- **Where:** `turbollm/src/chat/think-utils.ts` (`stripThinkingBlocks`, `needsExtraPass`), `turbollm/web/src/screens/chat/visible-reply-text.ts` (added here for CHEF-C-098), `turbollm/web/src/lib/voice/speakable.ts:15` (its own `<think>` regex, which also drops an unclosed block).
- **Problem:** the daemon decides that a reply has no answer and the page decides what text a reply shows with separate copies of the same rule (one source of truth). The page's reply view also applies it only on the plain text path: the inline generate-call segments (`replySegments`) and the research annotations (`AnnotatedReply`, whose verdict offsets are into the stored content) still render the stored content as it is.
- **Evidence:** vectors rn-002 and rn-010 had to be satisfied on both sides; the copies already differ on an unclosed `<think>`.
- **Proposal:** one `visibleReplyText` in the shared contract folder (`@contract`, as `folder-files` is) used by the daemon's extra-pass trigger, the page's reply view and the speech text; the segment and annotation paths take visible offsets.
- **Safety net:** `think-utils` tests, `chef-reply-notice.test.ts`, `chef-reply-notice.test.tsx`, the speakable tests, the research annotation tests.
- **Size and risk:** three files and the segment helper; small to medium (annotation offsets).
- **Blocks this feature?** No.

## CHEF-R15-IMPL-RP-3: The LiteRT-LM prefill rule lives in the engine process module

- **Where:** `turbollm/src/engines/litert-lm.ts:433` (`litertLmPrefillStats`), imported by the pure `turbollm/src/chat/reply-stats.ts`.
- **Problem:** a pure stats rule sits in the module that starts the engine and writes its config files, so the reply stats module loads process and file-system code to use one arithmetic function (domain code imports no platform code).
- **Evidence:** `reply-stats.ts` is otherwise free of I/O and was written to be tested against `chef_turn_figures` without a stream.
- **Proposal:** move `litertLmPrefillStats` into `reply-stats.ts` (or a small `engines/litert-lm-stats.ts`) and re-export it from `litert-lm.ts` for its other callers.
- **Safety net:** the LiteRT-LM prefill tests and `chef-turn-figures.test.ts`.
- **Size and risk:** two files, small. **Blocks this feature?** No.


## CHEF-R18-RP-1: Request-log capture lives inside the chat's outbound call

- **Where:** `turbollm/src/chat/chat-upstream.ts` `callChatUpstream` (about lines 190-262); `turbollm/src/observability/request-log.ts` `drainOpenAiSseForLog` (273-320).
- **Problem:** one function owns the transport choice, the log entry's start, a `tee()` of the body, two drain variants (stream and JSON) and three separate `finalize` calls with an inline `try {} catch {}` that drops a non-JSON body silently. Two reasons to change in one function; the abort path of the log is nobody's (it lands in a generic `drain_error`).
- **Evidence:** CHEF-C-094.7 fails today because the drain's rejection on Stop is indistinguishable from a read failure; the stopped case needs a fourth finalize site unless capture is pulled out.
- **Proposal:** a `RequestLogCapture` (start, observe the body as a pass-through, finish once with ok, error or stopped) that both `callChatUpstream` and the gateway use; `callChatUpstream` keeps only the transport.
- **Safety net:** the request-log tests of chat and gateway, plus CHEF-C-094.7's tests.
- **Size and risk:** two modules and the gateway's capture; medium (gateway live counter rides on `onChunk`).
- **Blocks this feature?** No.

## CHEF-R18-TA-RP-1: The history checks read test files with regular expressions

- **Where:** `turbollm/src/chat/test/test-support/chef-history.ts` `testBlocks`, `assertionStatements`.
- **Problem:** test titles and blocks are found by matching text (`it(` or `test(` at a line start, the quote it opens), not by parsing the file. That is hidden fragility in a check that decides which tests a commit altered.
- **Evidence:** before revision 18, a title with an escaped quote (`'… the first round\'s …'`) was cut at the backslash, and a comment added above the next test counted as a change to the test before it. Both made CHEF-C-002.6 report commits that had listed their altered tests. Revision 18 patches both cases, but a template-literal title or a nested `it` would still be misread.
- **Proposal:** read test files with the TypeScript compiler API (`ts.createSourceFile`), take each `it`/`test` call's first argument as its title and its node text as its block, and compare normalised node text.
- **Safety net:** the existing CHEF-C-002.6 and CHEF-C-070.5 checks on today's history (they pass), plus a unit test of the reader on titles with escaped quotes, template literals and comments between tests.
- **Size and risk:** one test support file; only the chef history checks depend on it.
- **Blocks this feature?** no.

## CHEF-R18-TA-RP-2: The engine-kind test daemon keeps the request log off, unlike the app

- **Where:** `turbollm/src/chat/test/test-support/engine-kind-daemon.ts` (`requestLog` option, default false); `turbollm/src/observability/request-log.ts` `requestLogConfig` (a missing setting reads as off).
- **Problem:** the app's default is on (`config.ts`), so a chat turn in the app goes through `callChatUpstream`'s `tee()` and log drain, but every engine-kind test that does not ask for the log takes the untee'd path. A test can pass on a path users never take. Revision 18 kept the old default so the revision 15 tests stay on the path they were written against.
- **Evidence:** CHEF-C-094.7's defect (the log drain finalizing a stopped request as `drain_error`) shows only with the log on; no reply-length, notice or figures test would have noticed it.
- **Proposal:** default the engine-kind daemon's request log to on, as the app does, and run the reply-length, notice and figures tests that way; keep `requestLog: false` only for the log-off cases.
- **Safety net:** run every engine-kind test with the log on and off before switching the default; they should give the same results.
- **Size and risk:** one test support file; every engine-kind test uses it.
- **Blocks this feature?** no.


## CHEF-R18-IMPL-RP-1: The request log's copy of a non-streamed chat request cannot be cancelled by Stop

- **Where:** `turbollm/src/chat/chat-upstream.ts` `callChatUpstream`, the `stream !== true` branch (`new Response(b).text()`).
- **Problem:** the streamed copy now takes the turn's signal and cancels itself on Stop (CHEF-C-117), but the non-streamed copy is read whole with `text()`, which has no signal; on a runtime that does not error an aborted fetch's body (Node 18 on Android, CHEF-R18-SF-1) that copy keeps the engine body open. Its JSON parse also swallows a non-JSON body in an empty `catch` (logs status and timing only), the hidden-failure pattern.
- **Evidence:** today only callers that pass `d` with `stream: false` reach it (title, memory and compaction requests), which a chat Stop does not abort, so no user-visible case is known; a future non-streamed chat turn with the log on would hold the engine request after Stop.
- **Proposal:** fold it into CHEF-R18-RP-1's `RequestLogCapture`: one reader-based copy for both shapes that takes the signal, and a parse result that says "not JSON" instead of an empty catch.
- **Safety net:** a unit test of the copy with an open body and an aborted signal (the drain test of CHEF-C-117 as a model), and the request-log tests of chat.
- **Size and risk:** one function; small.
- **Blocks this feature?** no.

## CHEF-R18-IMPL-RP-2: The extra pass fills its figures through a mutating reader

- **Where:** `turbollm/src/chat/reply-stats.ts` `readPassFigures`; `turbollm/src/chat/generation-core.ts` extra pass (the `passFigures` record).
- **Problem:** the extra pass is a second copy of the round's stream reader (CHEF-R15-RP-1), so revision 18 had to give it its own figures record, filled chunk by chunk by a function that mutates its argument, beside the round's turn-wide `let`s (`finalUsage`, `finalTimings`, `lastPromptTotal`, `lastPromptCached`, `roundReported`).
- **Evidence:** two places read usage, timings and prompt progress from a chunk; a field added to one (CHEF-R18-SB-2's `delta.reasoning`) is easily missed in the other.
- **Proposal:** with CHEF-R15-RP-1's single stream reader, each request returns an immutable `RequestFigures` (usage, timings, prompt progress, pieces, reported), and `keptFigures` picks between the last round's and the extra pass's.
- **Safety net:** `chef-turn-figures.test.ts` (tf-001 to tf-010), `chat-routes.persist.test.ts` figures tests.
- **Size and risk:** `generation-core.ts` (RP-27 area); medium.
- **Blocks this feature?** no.
