/**
 * Enum value lists shared across more than one event's field specs
 * (spec 24, ADR-333). Values are unchanged from the original `schema.ts` —
 * this file only relocates them so `events/*.ts` files can import a shared
 * list instead of each re-declaring it, which is exactly the kind of
 * parallel-hand-maintained-list drift (ADR-299 → ADR-323/332, "F1") this
 * whole redesign exists to stop.
 */

/** Product surfaces we count discovery/usage for. Closed set by construction —
 *  a repo name or a chat title can never be expressed as one of these. Every value
 *  `featureForPath` (feature-map.ts) can return must be listed here: `link` (Turbo
 *  Link) was mapped but missing, so its first-use claim was spent on an event the
 *  validator then rejected (feature-map.test.ts now checks the two agree). */
export const FEATURES = ['chat', 'code', 'research', 'artifacts', 'mcp', 'agents', 'autotune', 'skills', 'image', 'link'] as const

/** How a step or a load ended. */
export const OUTCOMES = ['ok', 'fail', 'cancelled'] as const

/** Why a load failed. Enum'd precisely so a failure can never carry a path or a
 *  driver string — `other` is the deliberate catch-all for the long tail. */
export const FAIL_REASONS = ['oom', 'no_engine', 'bad_gguf', 'unsupported_arch', 'unsupported_gpu', 'timeout', 'cancelled', 'other'] as const

/** Why provisioning a prebuilt engine failed (`onboarding_step: engine_install`
 *  only — see `classifyProvisionFailure`). A separate enum from `FAIL_REASONS`:
 *  installing an engine archive and loading a model fail in different ways
 *  (network/asset/platform vs. oom/arch/corruption), so the two vocabularies
 *  don't overlap much and shouldn't be merged into one. */
export const PROVISION_FAIL_REASONS = ['network', 'no_asset', 'unsupported_platform', 'disk_full', 'permission_denied', 'other'] as const

/** What caused an `engine_installed` event (2026-08-21 data-integrity audit).
 *  Without this, the unattended boot-time seed, a user clicking Install, a user
 *  clicking Update and the MLX/vLLM runtime installers were one indistinguishable
 *  event — so "installed an engine" counted a thing the product did by itself as a
 *  milestone the user had reached, and inflated the per-machine rate to 2.4.
 *  `build` additionally gives compile-from-source a SUCCESS signal: until now
 *  `build.onSettled` only ever emitted on failure, leaving 93 `build_failed`
 *  events with no denominator to divide by.
 *
 *  `auto_update` is the same distinction one level down, and exists because the
 *  first cut of this enum got it wrong: `update-apply.ts` hardcoded
 *  `user_update`, but its only caller is `UpdateScheduler`'s ~24h timer
 *  (cli.ts), so every unattended 3am engine swap was recorded as a user
 *  clicking Update. That is precisely the "count what the product did as
 *  something the user chose" error this whole enum was added to stop, so
 *  shipping it that way would have launched the field already dishonest.
 *  A user-initiated update comes through the routes instead, which tag
 *  `user_update` themselves. */
export const PROVISION_TRIGGERS = ['seed', 'user_install', 'user_update', 'runtime_env', 'build', 'auto_update'] as const

/** Usage counts are bucketed, never raw: a raw count is a behavioural fingerprint. */
export const COUNT_BUCKETS = ['1', '2-5', '6-20', '21-100', '100+'] as const

/**
 * Known failure classes. Never log text — a fingerprint the client already
 * recognises, or nothing at all.
 *
 * The last four were added 2026-09-07, when `other` was found to be the single
 * largest bucket in the whole `error` event (162 machines, 30 days) while
 * saying nothing at all. It was not one failure: it merged an auto-tune sweep
 * that exhausted its candidates with an engine error whose structured `code`
 * simply had no mapping, and nothing downstream could tell those apart.
 *
 * `autotune_exhausted` is the sweep case (`bench.ts`) — a search that ran out
 * of candidates without hitting OOM or a timeout, which is a normal, knowable
 * outcome rather than a crash. The other three are `LOAD_ERROR_CODES` members
 * that `classifyEngineErrorFingerprint` previously dropped on the floor. All
 * four are written by THIS codebase from a closed vocabulary, never by a
 * driver, a model file or a user, so naming them narrows the tail without
 * weakening ADR-299's no-free-form-strings rule — the same move
 * `model_load.errorCode` already made for the load path.
 *
 * `gateway_unreachable` has never been emitted by any client: it has no call
 * site anywhere in the tree (verified 2026-09-07; zero events in 90 days).
 * Gateway failures are genuinely uninstrumented, which is a real gap — but it
 * is a missing emitter, not a missing enum value, so the entry stays and the
 * gap is tracked separately. Never delete a name here to tidy up: old clients
 * keep sending it and the Worker would start rejecting them.
 */
export const ERROR_FINGERPRINTS = [
  'cuda_oom', 'engine_crash', 'engine_start_timeout', 'model_load_failed',
  'gateway_unreachable', 'download_failed', 'build_failed',
  'autotune_exhausted', 'engine_unsupported', 'model_not_loaded', 'load_failed',
  'other',
] as const

/** Consent levels, as sent by `consent_choice`. */
export const CONSENT_LEVELS = ['off', 'anon', 'full'] as const
