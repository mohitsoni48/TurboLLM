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
