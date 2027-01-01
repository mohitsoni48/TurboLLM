# Seam plan · error-surfacing · web-typescript

Bound to the approved shared contract revision 5 (`specs/error-surfacing/common.md`, `web.md`, `validation/checks.md`, `validation/trace.md`, `validation/test-ids.json`, the ten `validation/vectors/errs_*.json` judges and `tools/reference/errs_*.py`). Target phase implementation, 78 bound criteria: ERRS-C-001.1 to ERRS-C-013.3, ERRS-C-101.1 to ERRS-C-109.1 and ERRS-W-001.1, ERRS-W-001.2.

Branch `dexter/error-surfacing-web-typescript` at `be04395b` (based on `dexter/refactor-base`). This is a plan only. No production code and no tests were written. Section 11 lists what was run.

Numbering in this file is local to the feature: suspected bugs ERRS-SB-n, spec feedback ERRS-SF-n (written to `SPEC-FEEDBACK.md`), refactor proposals ERRS-RP-n (written to `REFACTOR-PROPOSALS.md`). The parent's SB-1 (engine restart) and the gallery and nsfw-blur RP numbers the spec cites keep their own meaning.

## 1. Assessment of the area

The feature touches twelve small areas, not one module. Per area:

| Area | Files | Assessment | Anti-patterns (file:line) |
|---|---|---|---|
| Prompt-cache restore | `src/engines/comfy-guard.ts`, `src/engines/slot-cache.ts` | **Weak** (736-line god class; gpu-guard-split replaces it) | silent returns in `restoreAfterReady` `:605-616`; comment-only catch `:619-623`; wall clock and fixed 500 ms poll `:597-611`; module-level `savesStarted` map in `slot-cache.ts:125`; comment-only catch `slot-cache.ts:190-192` |
| Invalidation bus | `src/events/bus.ts` | **Healthy** | comment-only catch `notifySafely` `:52-59`; process-wide singleton `eventBus` `:63` (already RP-6) |
| Invalidation stream | `src/events/events-routes.ts` | **Healthy, one defect** | `.catch(() => {})` `:92`; comment-only catch `:102-104`; late `onAbort` registration `:61-63`, `:72-74` (ERRS-SB-2); sink interface has no aborted state `:21-24` |
| Engine restart | `src/services/engine-lifecycle.ts`, `src/api/lifecycle-routes.ts` | Weak (already RP-18) | fire-and-forget IIFE `:221-233` with `${e}` formatting; no change planned (characterisation only) |
| Attachment janitor | `src/chat/attachment-janitor.ts`, `src/chat/attachments.ts`, `src/boot.ts:840-846` | **Healthy, fail-open defect** | `parseAttachments` reads anything unreadable as `[]` `:51-58`; one `log` sink for info and failures, wired to stdout `boot.ts:845`; `collectGarbage` and `removeIfOlder` swallow `readdir`/`stat`/`unlink` failures `attachments.ts:326-330`, `:343-350` |
| Forwarding device | `src/media/backend/forwarding/forwarded-media.ts`, `forwarding.ts`, `host-connection.ts`, `forwarded-repository.ts`, `forwarded-jobs.ts`, `link-media-client.ts` | **Healthy structure, weak failure handling** | fire-and-forget flush `forwarded-media.ts:152`; `flushing` flag returns instead of going round again `:167`; stop does not wait `:160-162`, `forwarding.ts:99-103`; `read` and `reachable` duplicate the host-answer mapping and treat any 2xx as live `:71-97`; first failed open reports nothing `host-connection.ts:77-93`; queue read re-reads the whole queue per delete `forwarded-repository.ts:74-77` with a same-millisecond order defect (ERRS-SB-4) |
| Host answers on the device | `src/media/http/host-media.ts`, `src/media/gallery/transfer/media-transfer-routes.ts`, `src/media/gallery/export/chat-exports.ts` | Healthy | none beyond the `HostRead` union they consume |
| Media relay | `src/media/events/media-relay.ts`, `src/media/http/media-events.ts` | **Healthy, one defect** | `catch { this.close() }` with no line `:116-117`; `close()` does not end the page's stream (ERRS-SB-1); shared preview throttle (already nsfw-blur RP-9) |
| Config load | `src/config/config.ts` | **Weak** (2 275 lines, 11 Biome and 2 ast-grep findings before any change) | comment-only catches `:1084`, `:1156`; direct `node:fs` calls with no boundary in `load` and `sweepDeadSaveTmps`; `sweepDeadSaveTmps` over the cognitive-complexity limit (`:1055`) |
| Classifier process | `src/media/nsfw/classifier/nsfw-classifier-child.ts` | **Weak** | module-level `state` `:38`; `process.exit(0)` on input close without waiting for the chain `:113` |
| Chat import (web) | `web/src/media/gallery/transfer/useChatImport.ts`, `web/src/screens/ChatScreen.tsx` | `useChatImport` healthy; `ChatScreen.tsx` weak (already RP-25, RP-45, RP-51) | `namedModel` rethrows into a floating promise `useChatImport.ts:55-58`, `:109-111`; banner set from the model read, not from the import outcome (ERRS-SB-8) |

Conclusion: new code meets the standard behind small seams; `config.ts` and `ChatScreen.tsx` get the smallest possible hunks; the guard site waits for gpu-guard-split (section 8).

## 2. Criterion to site map

| Criteria | Site after the change | Kind |
|---|---|---|
| ERRS-C-001.1, .5, .6 | prompt-cache unit (`comfy-guard-prompt-cache.ts`, from gpu-guard-split) and `slot-cache.ts` `restoreSlot` | characterisation |
| ERRS-C-001.2 to .4 | prompt-cache unit's wait endings (error, deadline, different cache key) | change: one warn line each |
| ERRS-C-002.*, ERRS-C-109.1 | `EventBus.subscribe` / `deliver` | change: one line per subscriber lifetime |
| ERRS-C-003.*, ERRS-C-106.1 | `InvalidationRelay.heartbeat`, `sendPending` | change: classify gone or failed, one line per connection |
| ERRS-C-004.* | `restartEngine` | characterisation only, no code change |
| ERRS-C-005.*, ERRS-C-107.1 | `AttachmentJanitor.backfill`, `collect`, new `readAttachmentList` | change: fail closed, warn by message ID, warn sink to stderr |
| ERRS-C-006.*, ERRS-C-103.1 | new `DeleteFlush` single task in `forwarded-media.ts`; `Forwarding.settled()`; boot close | change |
| ERRS-C-007.1 to .3 | `MediaRelay.pump`, `messages` | change: classify, warn with event name |
| ERRS-C-007.4 to .6 | `MediaRelay.event`, `resync` | characterisation |
| ERRS-C-007.7 | `MediaRelay.event` notice bound | change: one warn line |
| ERRS-C-008.*, ERRS-W-001.2 | `useChatImport.pick` / `namedModel`; banner test hook in `ChatScreen.tsx` | change (008.4) and test hook |
| ERRS-C-009.* | `ForwardedMedia.register` | characterisation |
| ERRS-C-010.1 to .6 | new `readHostRecord` used by `ForwardedMedia.read` and `reachable`; `hostRecord` in `host-media.ts` | change |
| ERRS-C-010.7 to .10, ERRS-C-104.1 | new `LinkReconciliation` run from `Forwarding`'s `opened` step after cancels and deletes | change |
| ERRS-C-011.*, ERRS-C-105.1 | `HostConnection.connect` link-state report; `Forwarding` forwards `down` to observers only | change |
| ERRS-C-012.* | `ConfigStore.load` and `sweepDeadSaveTmps` through a `ConfigFiles` boundary | change |
| ERRS-C-013.*, ERRS-C-108.1 | new `ClassifierRequests` object; the child entry drains before exit | change |
| ERRS-C-101.*, ERRS-W-001.1 | every site above writes through an injected `WarnLine` whose production value is `console.warn` (standard error) | change |

## 3. Files that change

### 3.1 New production files

| File | Holds | Collaborators |
|---|---|---|
| `turbollm/src/observability/warn-line.ts` | `type WarnLine = (line: string) => void`; `export const stderrWarn: WarnLine` (`console.warn`, which Node writes to standard error); `errorText(error: unknown): string` (the message or code, never the error object's other fields); `oncePer()` helper returning a `WarnLine` that writes at most once (ERRS-C-109) | none |
| `turbollm/src/chat/attachment-list.ts` | `readAttachmentList(json): { kind: 'list'; attachments: string[] } \| { kind: 'unreadable' }` (fail closed, ERRS-C-107) | none |
| `turbollm/src/media/backend/forwarding/host-record.ts` | `readHostRecord(client, mediaId): Promise<HostRecord>` with `HostRecord = 'live' \| 'deleted' \| 'unreachable' \| 'forbidden' \| 'not_found'` (ERRS-C-104) | `LinkMediaClient.mediaRecord` |
| `turbollm/src/media/backend/forwarding/delete-flush.ts` | `DeleteFlush`: one task per daemon, `request()` starts it or asks it to go round again, `settled()` for stop, failure logged and queue kept (ERRS-C-103) | `ForwardedRepository`, `ForwardLink`, `WarnLine` |
| `turbollm/src/media/backend/forwarding/link-reconciliation.ts` | `LinkReconciliation.reconcile(link)`: snapshot this link's live items, page the host list to its end, delete the unnamed ones through `ForwardedMedia.hostDeleted` (ERRS-C-104) | `ForwardedRepository`, `MediaStore`, `LinkMediaClient.mediaList` |
| `turbollm/src/media/nsfw/classifier/classifier-requests.ts` | `ClassifierRequests`: arrival-order answers, own loaded model, `take(line)`, `drained()` (ERRS-C-108) | injected `importRuntime`, `readModel` |

### 3.2 Changed production files

| File | Change | Lines today |
|---|---|---|
| `turbollm/src/engines/comfy-guard-prompt-cache.ts` (after gpu-guard-split) | each wait ending writes its line: error → `[comfy-guard] prompt-cache restore skipped: the engine failed`; deadline → `... the model was not ready in time`; different key → `... a different model is running`; new acquire → nothing. Lines do not name the model (keeps `gpgs_restore_wait` `warnings_naming: []` true for rw-004, rw-007, rw-008, rw-010). Deadline is strict (more than 130 000 ms), see ERRS-SF-2. Takes `warn: WarnLine` | today's equivalent `comfy-guard.ts:596-624` |
| `turbollm/src/engines/slot-cache.ts` | only if the owner chooses option (b) of ERRS-SF-1 | `:173-198` |
| `turbollm/src/events/bus.ts` | `EventBus` takes `warn: WarnLine` (default bound at the singleton, `:63`); each subscription gets its own once-only failure line `[events] invalidation listener failed (<n> keys): <message>` | `:28-31`, `:44-59` |
| `turbollm/src/events/events-routes.ts` | `InvalidationSink` gains `readonly aborted: boolean; readonly closed: boolean` (hono's `SSEStreamingApi` has both); `InvalidationRelay` takes `warn` and classifies: gone (aborted or closed) silent, otherwise one line per connection naming `keep-alive` or `invalidation write`, never the keys; `EventsRouteOptions.warn` | `:21-24`, `:77-107` |
| `turbollm/src/chat/attachment-janitor.ts` | `AttachmentJanitorDeps.warn: WarnLine`; backfill skips and warns an unreadable row; collect records unreadable rows and, if any, deletes no attachment file (summary `deleted: 0`) while the folder-file, media and thumbnail sweeps still run; one line per message ID per run: `[attachments] message <id> has unreadable attachments; nothing collected` | `:26-41`, `:51-58`, `:142-162` |
| `turbollm/src/boot.ts` | janitor `warn: stderrWarn` (`:840-846`); push `deps.media?.module.settled()` into `stopping` before `db.close()` (`:1297-1305`) | two hunks |
| `turbollm/src/media/backend/forwarding/forwarded-media.ts` | `followDeleted` calls `DeleteFlush.request()`; `flushDeletes` becomes `await flush.requestAndSettle()`; `read` and `reachable` use `readHostRecord`; `deleted` calls `hostDeleted` and answers the deleted kind; `HostRead` gains `{ kind: 'deleted' }`; `stop()` stops further sends; `settled()` | `:28-34`, `:42-49`, `:71-97`, `:147-182` |
| `turbollm/src/media/backend/forwarding/forwarding.ts` | `opened` step: cancels, then deletes (awaiting the flush), then reconciliation; `HostListener.down` forwarded to observers only (not to jobs, ERRS-C-011.6); `settled()`; options take `warn` | `:57-74`, `:99-103` |
| `turbollm/src/media/backend/forwarding/host-connection.ts` | link state `'down' \| 'opened' \| null`, reported only on change; the first failed open (refused, unreachable or thrown) reports `down` and writes `[media] the media host <machine> cannot be reached; retrying`; a drop sets state `down` | `:15-19`, `:68-108` |
| `turbollm/src/media/backend/forwarding/forwarded-repository.ts` | `liveItemsOn(linkId)` query for the reconciliation snapshot; order fix only if the owner decides ERRS-SB-4 | `:60-84` |
| `turbollm/src/media/http/host-media.ts` | `hostRecord` answers `deletedView` of the re-read item on `deleted` | `:12-17` |
| `turbollm/src/media/gallery/transfer/media-transfer-routes.ts` | `hostRefusal` handles `deleted` as not found (type widening only) | `:121-125` |
| `turbollm/src/media/gallery/export/chat-exports.ts` | none in code (`deleted` already falls to `null`); listed because its `HostRead` switch is re-checked | `:93-102` |
| `turbollm/src/media/events/media-relay.ts` | `MediaSink` gains `aborted`, `closed`; constructor takes `warn`; `pump` catch classifies (gone silent; otherwise `[media] event stream write failed (<event name>): <reason>`, no data), the snapshot builder failure names `mgen.snapshot`; the notice bound close writes `[media] event stream closed: more than 50000 media notices unsent` | `:15-17`, `:40-49`, `:59-78`, `:108-130` |
| `turbollm/src/media/http/media-events.ts`, `media-channel.ts` | pass `warn` to `MediaRelay` | `:25-38` |
| `turbollm/src/media/media-module.ts` | pass `warn` to `Forwarding`; `settled()` delegating to `forwarding?.settled()` | `:158-164`, `:192-196` |
| `turbollm/src/config/config.ts` | `ConfigStore.load(path, options?: { files?: ConfigFiles; warn?: WarnLine })`; `ConfigFiles = { chmod(path, mode): void; remove(path): void }`; the chmod and the temp removal go through it and warn `[config] could not tighten <path>: <code>` / `[config] could not remove <path>: <code>`; extract `tightenConfigMode` and `removeDeadSaveTmp` so `load` stays under 50 lines and `sweepDeadSaveTmps` loses complexity | `:1055-1086`, `:1115-1163` |
| `turbollm/src/cli.ts` | none (default options) | `:320` |
| `turbollm/src/media/nsfw/classifier/nsfw-classifier-child.ts` | entry only: builds one `ClassifierRequests`, writes answers in order, on input close awaits `drained()` and the last write's callback, then exits 0 | whole file (113 lines) |
| `turbollm/web/src/media/gallery/transfer/useChatImport.ts` | `pick` handles the model read's unexpected failure: `console.warn('[chat import] reading the file for its model failed: ' + String(error))`; no rejection escapes; the upload is unaffected | `:49-59`, `:107-113` |
| `turbollm/web/src/screens/ChatScreen.tsx` | `data-testid="chat.import.model_mismatch"` on the banner `div` only | `:1784` |
| `docs/stack-decision.md` | one row: warn lines on standard error through `console.warn` behind `WarnLine` (no new library) | append |

No route, wire shape, string or user-visible text changes. No new dependency.

## 4. Entry points the tests drive

Only real seams. No new screen, route or test-only production class.

| Method (checks.md) | Entry point and seam | Proposed test file (test names start with the criterion ID) |
|---|---|---|
| flow:errs-restore-reload-fails, flow:errs-restore-skip-reasons, flow:errs-restore-new-render, flow:errs-restore-request-fails | `ComfyGuard.acquire` / `release` of the split guard built with the gpu-guard-split guard rig (manual `GuardClock`, engine double with `onStateChange`, `http` stub for slot save and restore), `warn` injected; one run routed to `console.warn` for stderr | `src/engines/comfy-guard.errs-restore.test.ts` |
| contract:errs-bus-failing-subscriber | `new EventBus(windowMs, warn)`, `subscribe`, `emit` | `src/events/bus.errs.test.ts` |
| flow:errs-stream-write-failures | `InvalidationRelay` with a scripted `InvalidationSink` (aborted, closed, fail next write); plus `serveEventChannel` on a booted daemon for C1 leaving and C4 delivery (hono's stream cannot fail a write while open, ERRS-SF-3) | `src/events/events-routes.errs.test.ts` |
| flow:errs-engine-restart-fails | `POST /api/v1/engine/restart` on a booted daemon with the stand-in engine scripted to fail; `GET /api/v1/status` | `src/services/engine-lifecycle.errs.test.ts` |
| flow:errs-janitor-malformed-row, flow:errs-janitor-readable-rows | `AttachmentJanitor.run()` over a real `ConversationStore` in a temp data dir; rows written with the store's own database handle (chat DB fixture), file ages by `utimes`; recording sweeps; `warn` injected | `src/chat/attachment-janitor.errs.test.ts` |
| flow:errs-forward-delete-flush, -concurrent, -stop | `bootLinkPair` (`forward-pair.ts`) with the host stub in place of H, `DELETE /api/v1/media/:id` on F, the proxy cut and restore, F's restart helpers; failure injection through F's `SqlDb` handle throwing on the queue read | `src/media/test/errs-forward-delete.test.ts` |
| contract:errs-relay-write-failures, contract:errs-relay-backlog | `MediaRelay` with a scripted `MediaSink` (reader stop and resume, aborted, fail next write) and a snapshot builder that fails once; a fourth relay through `mediaFeed` on the booted daemon | `src/media/test/errs-media-relay.test.ts` |
| flow:errs-chat-import | `openGalleryApp` (vitest, real app over the gallery fake daemon), `chat.import.input`, spies on `console.warn` and `unhandledrejection`; the forced read failure by replacing `FileReader.prototype.readAsText` to throw `TypeError('errs forced')` | `web/src/media/gallery/transfer/chat-import-errs.test.tsx` |
| contract:errs-forward-registration-key | `bootLinkPair` with H real, `POST /api/v1/media` on F with a request key, link recorder | `src/media/test/errs-forward-register.test.ts` |
| flow:errs-host-record-read | `bootLinkPair` with host stub; `GET /api/v1/media/:id`, `POST /api/v1/media/:id/address` on F; F's event log | `src/media/test/errs-host-record.test.ts` |
| flow:errs-link-return-reconcile | `bootLinkPair` with host stub paging the list and holding page 1 | `src/media/test/errs-link-reconcile.test.ts` |
| flow:errs-link-state-at-start, -characterisation | `bootLinkPair` with the host stub failing every stream open; follower log as a `HostObserver` passed to `Forwarding.follow` | `src/media/test/errs-link-state.test.ts` |
| flow:errs-config-load | `ConfigStore.load(path, { files, warn })` in a temp dir, then a daemon booted with that store and `GET /api/v1/settings` | `src/config/config.errs-load.test.ts` |
| contract:errs-classifier-drain | the child process (`tsx nsfw-classifier-child.ts`, piped) and `new ClassifierRequests(...)` twice in one test | `src/media/nsfw/classifier/classifier-drain.errs.test.ts` |
| flow:errs-daemon-stderr | D as a child process (the real CLI entry with a temp `--config`); F as a child process running a test entry script that boots with `media.platform: 'android'` (ERRS-SF-6) | `src/errs-daemon-stderr.test.ts` |
| inspect:errs-warn-line-sites, flow:errs-warn-line-privacy | the suites above, judged with `errs_warn_lines` | each suite's judge call; a list test in `src/errs-sites.test.ts` |

Log capture: the TSUP shared capture (`captureDaemonLog`, TSUP-C-034) extended with each entry's stream and level, not a second helper (ERRS-SF-10).

## 5. Test IDs

From `validation/test-ids.json`:

- `chat.import.input`: exists (`ChatScreen.tsx:1776`).
- `chat.message`: exists (message list).
- `mggl.import.result`: exists (`ChatTransferViews`).
- `chat.import.model_mismatch`: **new test hook**, added to the existing model-mismatch banner `div` at `ChatScreen.tsx:1784`. No visible change; flow:errs-chat-import shows it present in a positive control (`errs-chat-valid.json`) so its absence can fail.

The daemon methods select nothing by test ID.

## 6. Characterisation order

1. Link the main checkout's `turbollm/node_modules` and `turbollm/.nsfw-classifier/` into the worktree (untracked). Set `TURBOLLM_CORE_PATH` to the core stub.
2. Test author writes the characterisation criteria first and runs them on this branch unchanged: ERRS-C-001.1, .5, .6 (after gpu-guard-split, on the split guard), 002.1, 003.1, 003.5, 004.*, 005.4, 005.5, 006.1, 006.2, 006.7, 007.1, 007.4 to .6, 008.1 to .3, 009.*, 010.1, 010.5, 011.4, 011.5, 012.3, 013.2, 013.3. All must pass before any production edit.
3. Test author writes the change criteria and confirms each fails for the reason its "Fails today" line gives.
4. Build in this order, running the characterisation suites after each step:
   1. `warn-line.ts`, then the bus (ERRS-C-002) and the stream (ERRS-C-003): smallest, no dependency.
   2. Attachment janitor and its boot wiring (ERRS-C-005, ERRS-W-001.1 for its line).
   3. Config load (ERRS-C-012).
   4. Classifier requests and child entry (ERRS-C-013).
   5. Media relay (ERRS-C-007).
   6. Forwarding: host record read (ERRS-C-010.1 to .6), then the single delete flush and stop (ERRS-C-006), then link state (ERRS-C-011), then reconciliation (ERRS-C-010.7 to .10), in that order because the reconciliation runs after the flush in the `opened` step and uses `hostDeleted`.
   7. Chat import (ERRS-C-008) and the test hook.
   8. Prompt-cache restore lines (ERRS-C-001.2 to .4) on top of gpu-guard-split's prompt-cache unit.
   9. stderr process check (ERRS-W-001.1) and the site inventory (ERRS-C-101.1).
5. Profile checks after every step: `npm run typecheck`, `npm run lint`, web `tsc`, `biome.sh` and ast-grep on changed files.

## 7. Refactors the plan depends on (proposals)

- **Depends on gpu-guard-split** (GPGS-C-101 to GPGS-C-103): the restore wait moves into `comfy-guard-prompt-cache.ts` on the manual `GuardClock` with event-driven readiness. ERRS-C-001.2 to .4 are written into that unit. Building them into today's 500 ms poll would be thrown away by the split and would conflict with it line for line.
- **Depends on test-support** TSUP-C-034 (one log capture, written once per line) and TSUP's typed boot seam and `forward-pair.ts` / `forward-restart.ts` fixes. ERRS adds stream and level to that capture's entries (ERRS-SF-10).
- **Depends on media-store-integrity** MGAP-RP-17 (one delete path): ERRS-C-010's device delete must go through that path via `hostDeleted`. MSI also edits `media-module.ts`, which ERRS touches for wiring.
- **Proposal, in scope (small):** `WarnLine` boundary in `src/observability/warn-line.ts`. Every in-scope site takes it at construction; composition roots pass `stderrWarn`. Precedent: `ForwardedVerdictsDeps.warn`. Moving the other `console.*` sites onto it is ERRS-RP-1, not done here.
- **Proposal, in scope (small):** `ConfigFiles` boundary for the two best-effort file operations of `ConfigStore.load`, with two extracted helpers so the touched functions meet the 50-line and complexity limits. The rest of `config.ts` is untouched (ERRS-RP-4).
- **Proposal, in scope:** the sinks of the event channel (`InvalidationSink`, `MediaSink`) expose `aborted` and `closed` (ERRS-C-106 needs them). Hono's `SSEStreamingApi` already has both, so no adapter is needed.

## 8. Overlaps with other features and recommended build order

| Feature (wave) | Shared files or contracts | Conflict | Order |
|---|---|---|---|
| gpu-guard-split (1) | `comfy-guard.ts` (split into five units), `slot-cache.ts`, `boot.ts` | **Real.** ERRS-C-001 lives in the split's `comfy-guard-prompt-cache.ts`. GPGS-C-103.5 (its plan section 2.4) already makes the prompt-cache unit log one warning naming the model when `restoreSlot` returns false; today `restoreSlot` also logs `[slot-cache] could not restore the prompt cache`, so after the split a failed restore writes **two** lines, against ERRS-C-101's "one warn line" and ERRS-C-001.6 (ERRS-SF-1). GPGS vectors rw-004, rw-007, rw-008, rw-010 expect no warning naming the model, so ERRS skip lines must not name it. The deadline boundary differs: ERRS ro-004 restores at exactly 130 s, GPGS's plan sets a 130 000 ms timer (ERRS-SF-2). `boot.ts` close: different hunks. | GPGS **before** ERRS-C-001. Other ERRS steps do not wait for it. |
| test-support (1) | `jobs-capture.ts` `captureDaemonLog`, `forward-pair.ts`, `forward-restart.ts`, `media-daemon.ts` | **Real, test-only.** TSUP-D-004 allows one log capture; ERRS needs stream and level per line. ERRS's link-pair flows reuse TSUP's fixed restart helpers. | TSUP **before** ERRS tests. |
| media-store-integrity (1) | `media-store.ts` delete path, `media-module.ts`, `media-routes.ts`, `media-transfer-routes.ts` | **Real.** ERRS's `hostDeleted` and reconciliation delete through the store; MSI makes one delete path. ERRS widens `HostRead`, read in `media-transfer-routes.ts`, which MSI also edits. Note: MSI is in phase review (rev 8) with its target stale, so wave 1 is not done until it is re-approved and rebuilt. | MSI **before** ERRS step 4.6. |
| downloads-safety (1) | `link-media-client.ts` (adds byte ranges to `mediaFile`), `media-routes.ts`, `media-transfer-routes.ts`, `media/clock.ts` | Small. ERRS calls `mediaRecord` and `mediaList` unchanged; hunks differ. DLSF's own failure log lines should use the same `WarnLine` convention (ERRS-RP-1). | DLSF before ERRS is cleanest; either order merges with small rebases. |
| route-modules (2) | none in code (chat, Code and External Chat API routes) | Convention only: RTMD-C-013 adds a side-call failure line. | Parallel with ERRS. |
| chat-engine-fixes (2) | `ChatScreen.tsx` (CHEF changes config access and refusal reading; ERRS adds one attribute), `forwarded-jobs.ts` (CHEF moves availability publishing; ERRS does not edit it), `media-boot.ts` (CHEF; ERRS does not edit it), telemetry and skill error lines (CHEF-C-041, CHEF-C-104) | Small: one-line hunk in `ChatScreen.tsx`. CHEF-C-104's "daemon log line" should use the same warn boundary and stream. | Parallel; merge ERRS after CHEF. |

**Recommended order:** wave 1 (gpu-guard-split, test-support, media-store-integrity once re-approved, downloads-safety) merged first. Then ERRS in wave 2, beside route-modules and chat-engine-fixes, merged last of wave 2. ERRS steps 4.1 to 4.5 and 4.7 depend on nothing in wave 2 and may start as soon as test-support is merged. Steps 4.6 and 4.8 wait for media-store-integrity and gpu-guard-split. `SPEC-FEEDBACK.md` and `REFACTOR-PROPOSALS.md` are appended at the end by every feature, so the merges conflict there by position only; resolve by keeping both sections.

## 9. Suspected bugs

Swept: `comfy-guard.ts` (`restoreAfterReady`, reload catch), `slot-cache.ts` (`restoreSlot`), `bus.ts`, `events-routes.ts`, hono 4.13.13 `utils/stream.js` and `helper/streaming/sse.js`, `engine-lifecycle.ts` (`restartEngine`), `attachment-janitor.ts`, `attachments.ts` (`collectGarbage`), `forwarded-media.ts`, `forwarding.ts`, `host-connection.ts`, `forwarded-repository.ts`, `forwarded-jobs.ts` (`linkDropped`, `linkRestored`), `link-media-client.ts`, `server-sent-events.ts`, `forwarded-verdicts.ts`, `host-media.ts`, `media-routes.ts`, `media-transfer-routes.ts`, `chat-exports.ts` (`hostOutOfReach`), `media-relay.ts`, `media-events.ts`, `preview-throttle.ts`, `config.ts` (`sweepDeadSaveTmps`, `ConfigStore.load`), `cli.ts:312-327`, `nsfw-classifier-child.ts`, `useChatImport.ts`, `ChatScreen.tsx:701-715`, `:1781-1792`, `boot.ts:840-846`, `:1285-1310`. None is fixed by this plan; each waits for the owner.

### ERRS-SB-1: A closed media relay leaves the page's stream open, so the page silently stops getting media events

- **Where:** `turbollm/src/media/events/media-relay.ts:73-78` (`close`), `:116-117` (pump catch), `:60-63` (notice bound); `turbollm/src/media/http/media-events.ts:25-38`; `turbollm/src/events/events-routes.ts:49-70`.
- **Today:** `MediaRelay.close()` only marks the relay closed and drops its queue. Nothing ends the SSE response. `serveEventChannel` keeps awaiting the client's abort, the heartbeat keeps the connection alive, and invalidations still flow.
- **Why wrong:** the relay's own header says a subscriber too far behind "is closed, and reconnects to a snapshot". The page never learns it was closed, so it never reconnects. It keeps a live-looking connection that will never carry another `mgen.*` or `media.*` event until the page is reloaded. ERRS-C-007.2, .3 and .6 add lines to these closes but do not change this.
- **Reproduce:** open `/api/v1/events` as a page with `media:generate`; stop reading; publish 50 001 `media.added` notices; resume reading: the stream is still open, receives keep-alives and invalidations, and no further media event even after new jobs. The same holds after a write that throws (an unserialisable event).
- **Severity:** medium-high (gallery and job cards stop updating silently; rare trigger).

### ERRS-SB-2: An event channel connection whose client leaves during its first writes never ends

- **Where:** `turbollm/src/events/events-routes.ts:53-69` and `untilClientLeaves` `:72-74`; hono `StreamingApi.onAbort` / `abort` (`node_modules/hono/dist/utils/stream.js`).
- **Today:** the abort listener is registered only after `await stream.write(': connected')` and `await feed?.start()` (the media snapshot). Hono's `abort()` calls the subscribers present at that moment, once; a listener added later is never called.
- **Why wrong:** if the page leaves while the snapshot is being built, `untilClientLeaves` never resolves. The `finally` never runs: the bus subscription, the heartbeat interval and the media feed (relay, event subscription and availability watch membership) stay for the life of the daemon.
- **Reproduce:** hold the media snapshot builder (slow `media.snapshot`), open `/api/v1/events`, abort the request before the snapshot resolves, release it: `eventBus.subscriberCount()` stays 1 and the media hub keeps the relay subscribed.
- **Severity:** medium (a leak per occurrence; a page reload during a slow snapshot triggers it).

### ERRS-SB-3: A queued delete the host refuses is dropped as if sent

- **Where:** `turbollm/src/media/backend/forwarding/forwarded-media.ts:170-174`.
- **Today:** any answer that is not `unreachable` marks the delete sent (`deleteSent`), including 403 (token without the grant), 401, 409 and 5xx.
- **Why wrong:** the item stays live on the host while the device believes the delete went out. It is never retried. A 404 (already gone) is the only refusal that means "done".
- **Reproduce:** link-pair; make H answer `DELETE /v1/media/:id` with 500 once; delete item A on F: F's queue is empty, A is still listed on H, and no later link event sends it.
- **Severity:** medium (data stays on the host the user deleted it from).

### ERRS-SB-4: Deletes made in the same millisecond are sent in media-ID order, not in the order made

- **Where:** `turbollm/src/media/backend/forwarding/forwarded-repository.ts:74-77` (`ORDER BY queued_at, media_id`), `queueDelete` `:70-72`.
- **Today:** `queued_at` is the clock's millisecond; ties break by media ID (random UUIDs).
- **Why wrong:** ERRS-C-006.5 requires each delete to reach the host "in the order they were made". Two deletes in one millisecond (a multi-select delete, or the test clock, which does not advance between calls) go out in an arbitrary order, so ERRS-C-006.5 can pass or fail by chance of the IDs.
- **Reproduce:** with F's media clock frozen, delete items with IDs `z…` then `a…`: the host stub receives `a…` first.
- **Severity:** medium for this feature (flaky ERRS-C-006.5; owner decision needed before step 4.6), low for users. Fix would be ordering by insertion (`rowid`).

### ERRS-SB-5: Deletes queued for a link that is no longer the chosen one are never sent

- **Where:** `turbollm/src/media/backend/forwarding/forwarded-media.ts:165-170`; `forwarding.ts:63-67`.
- **Today:** the flush reads only `queuedDeletes(chosen.id)`. Items stay recorded on their original link (`forwarded_media.link_id`).
- **Why wrong:** after the user chooses another link for media generation, deletes queued for the old host (made while it was down, or of items on it) stay queued for ever, and the old host keeps the items.
- **Reproduce:** link-pair with links L1 (chosen) and L2; cut L1, delete an item on L1; choose L2; restore L1: the delete is never sent.
- **Severity:** low (needs two links).

### ERRS-SB-6: A forwarded job the host no longer knows stays `reconnecting` for ever

- **Where:** `turbollm/src/media/backend/forwarding/forwarded-jobs.ts:138-142` (`linkRestored`).
- **Today:** on link return each live job is read; a non-2xx answer (404 after the host lost or pruned the job) is ignored.
- **Why wrong:** the job keeps the `reconnecting` state the drop gave it, and the job card shows "reconnecting to <host>" although the link is back.
- **Reproduce:** link-pair; start a job on F; cut the link; delete the job's record on H (or restart H with a fresh data dir); restore the link: F's job status stays `reconnecting`.
- **Severity:** low-medium.

### ERRS-SB-7: Stopping the forwarding device does not wait for ordered work under way, and its failures after stop are silent

- **Where:** `turbollm/src/media/backend/forwarding/forwarding.ts:99-103` (`stop`), `:112-122` (`inOrder`, `takeInOrder`).
- **Today:** `stop()` sets `stopped` and returns. Work already running in the tail (a job adoption, `linkRestored`, an observer's catch-up) continues while the boot closes the database; its failure is then not logged (`if (!this.stopped)`).
- **Why wrong:** a job's `done` adoption interrupted by the database close is lost silently; the next start re-reads it only if the host still reports it.
- **Reproduce:** link-pair; hold H's `GET /v1/media/:id` during a job's `done` adoption on F; stop F: the stop completes while the adoption is pending, the database closes, and no line is written.
- **Severity:** low.

### ERRS-SB-8: The model-mismatch banner says "The chat was imported" when the import was refused

- **Where:** `turbollm/web/src/media/gallery/transfer/useChatImport.ts:107-113`; `turbollm/web/src/screens/ChatScreen.tsx:706-714`, `:1781-1792`.
- **Today:** `pick` reads the file's model and uploads it in parallel; `onModelMissing` sets the banner as soon as the model read finishes, whatever the upload's outcome. A slow model read of file A can also set the banner after file B was picked.
- **Why wrong:** the banner text claims success ("The chat was imported — select a different model") next to a refusal line (`mggl.import.result`).
- **Reproduce:** on a forwarding device with the host down, import a chat file naming a model this machine lacks: the refusal dialog and the "imported" banner show together.
- **Severity:** low-medium (misleading text).

### ERRS-SB-9: A config file holding `null` stops the daemon with an uncaught error

- **Where:** `turbollm/src/config/config.ts:1133-1148` (`JSON.parse` at `:1134`, then `raw.version` at `:1148`); `turbollm/src/cli.ts:316-326`.
- **Today:** `JSON.parse('null')` succeeds, so the broken-file backup path is skipped; `raw.version` then throws `TypeError`, which `configAccessProblem` does not recognise, so `cli.ts` rethrows.
- **Why wrong:** an unreadable config is meant to be backed up and replaced by defaults (the `catch` branch); this one ends the start instead.
- **Reproduce:** write `null` to `config.json`; start the daemon: it exits with `TypeError: Cannot read properties of null (reading 'version')`.
- **Severity:** medium (no start; rare, from hand edits).

### ERRS-SB-10: A job's end drops another job's waiting preview frame

- **Where:** `turbollm/src/media/events/media-relay.ts:94-99` (`dropPreviewOf` calls `throttle.close()` for any job).
- **Today and why wrong:** one throttle serves every job of a subscriber; any job's end clears the frame waiting for another job. Already recorded as nsfw-blur RP-9 (design); listed here because the behaviour is wrong when two jobs preview at once.
- **Reproduce:** two jobs previewing on one relay faster than the throttle; end job 1 while job 2's frame waits: job 2's frame is not delivered until its next one.
- **Severity:** low.

### ERRS-SB-11: A failed invalidation write loses its keys

- **Where:** `turbollm/src/events/events-routes.ts:95-107`.
- **Today:** `pending` is cleared before the write; on failure the keys are gone and only later keys are sent (ERRS-C-003.5 pins that).
- **Why wrong:** a page whose write failed while open misses that refetch until its safety-net poll. Only reachable with a sink that rejects (hono's does not, ERRS-SF-3).
- **Reproduce:** `InvalidationRelay` with a sink failing the next write; `hear(['conversations'])`, then `hear(['status'])`: the sink receives only `["status"]`.
- **Severity:** low.

### ERRS-SB-12: A verdict follow reads the chosen link, not the item's own link

- **Where:** `turbollm/src/media/nsfw/forwarded-verdicts.ts:113-118` (`followVerdict`), `:126-136` (`catchUp`).
- **Today:** both read through `deps.chosen()`, while the item may live on another link (`forwarded_media.link_id`).
- **Why wrong:** after the chosen link changes, pending items on the old host are read from the new host (404) and stay pending.
- **Reproduce:** items pending on L1; choose L2; a verdict announcement or reconnect on L1 never updates them.
- **Severity:** low.

Covered by the spec, so not listed as bugs: the flush that forgets its promise and skips deletes made during it (ERRS-C-006.5, .6), the stop that drops an answered delete (ERRS-C-006.7, df-011), the classifier exit (ERRS-C-013.1), the first failed open (ERRS-C-011.1), any 2xx read as live (ERRS-C-010.2).

## 10. Spec feedback

Written to `SPEC-FEEDBACK.md` under "error-surfacing · web-typescript (planning, contract revision 5)", ERRS-SF-1 to ERRS-SF-11. Two need an owner decision before the matching build step: ERRS-SF-1 (one or two restore failure lines, step 4.8) and ERRS-SF-5 (reconciliation keyed on the link while the host lists by identity, step 4.6). ERRS-SB-4 also needs a decision before step 4.6.

Refactor proposals written to `REFACTOR-PROPOSALS.md` under "Raised while planning error-surfacing · web-typescript": ERRS-RP-1 (no warn boundary), ERRS-RP-2 (janitor failures on stdout, swallowed file-system failures), ERRS-RP-3 (event channel connection assembled inline), ERRS-RP-4 (`config.ts` size and file-system work), ERRS-RP-5 (`slot-cache.ts` module state), ERRS-RP-6 (delete queue re-read per delete), ERRS-RP-7 (two host listings per link return). Anti-patterns already recorded and not repeated: RP-6 (bus singleton), RP-18 (`restartEngine`), RP-25, RP-45, RP-51 (`ChatScreen.tsx`), nsfw-blur RP-9 (shared preview throttle), RP-10 (double log capture).

## 11. What was run

- `git merge --ff-only dexter/error-surfacing-web-typescript` (fast-forward to `be04395b`).
- `python3 -B /Users/manish/Documents/dexter/run_dexter.py error-surfacing --target web-typescript --full` (phase implementation, criteria map read).
- Biome profile check (`.dexter/quality/web/biome.sh`) and ast-grep rules on the 17 files this plan touches, before any change: zero findings in all but `config.ts` (11 Biome, 2 ast-grep), `boot.ts` (9 Biome), `ChatScreen.tsx` (29 Biome, 9 ast-grep) and `comfy-guard.ts` (5 Biome).
- `npx tsx --test src/events/bus.test.ts src/events/events-routes.test.ts src/chat/attachment-janitor.test.ts src/media/test/forward-delete.test.ts src/media/test/forward-link-drop.test.ts` with `TURBOLLM_CORE_PATH` set to the core stub: 33 tests, 33 passed (baseline of the existing suites around the sites).
- Not run: the full suite, typecheck, lint, the web vitest suite. No criterion was run, so none is claimed.
