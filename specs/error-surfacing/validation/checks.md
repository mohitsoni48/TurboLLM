# Checks · error surfacing

How every criterion of `common.md` and `web.md` is observed (`android.md` is a heading-only stub and declares none). Each method names the criteria it proves, its preconditions, its steps and what is observed. Steps use the parent's harness vocabulary (`specs/media-generation/validation/checks.md`, Harness) plus the additions below, select UI by test ID only (`test-ids.json`) and take text from the spec's Strings tables (`${string:<key>}`), so the test author can bind them to any stack.

Pass rules for every method: a criterion passes only when every listed observation holds in one run; a timeout, a missing line, a missing event or a harness error is a failure, never a skip. Values come from the Values table (`value:<key>`), never from the method. Every captured log is judged by vector judge `errs_warn_lines` (cases `wl-001` to `wl-024` fix pass and fail) with the planted secrets as its forbidden texts, which may appear in no line. A text a method forbids only in the site's own lines (the model name in a restore skip line, ERRS-C-001.11) goes in the judge's `forbidden_in_site_lines`, so other lines written around the failure, such as the reload's announce and outcome lines that name the model (MGEN-C-036.5, MGEN-C-116), are not judged by it. A characterisation method is run on the branch before the refactor and after it, and must pass on both; a method for a changed behaviour is run on the branch before the refactor once to confirm it fails there for the reason it names (its "Fails today" line), then must pass after.

## Harness

Reused from the parent: link-pair (H the media host, F the forwarding device, through the network proxy the test can cut and restore), contract client, event log, chat-model, engine restart, browser driver, restarts. Added here:

- **log capture**: every line the daemon process writes, with its stream (`daemon_stderr`, `daemon_stdout`) and level, and every message on the browser's developer console with its level (`browser_console`). On the daemon this is the one shared daemon log capture of test-support (TSUP-C-034), whose entries carry each line's stream and level; no second capture is written for this feature (ERRS-W-001.3, method `inspect:errs-one-log-capture`). In-process drivers capture the same through the daemon's log boundary, which the test author routes to the process's standard error in at least one run per site (method `flow:errs-daemon-stderr`). Lines are kept per test and judged by `errs_warn_lines`.
- **planted secrets**: the fixed texts `errs-secret-token-7f3a` (used as the link token, a grant token and an API key), `errs-secret-prompt-91c2` (a prompt), `errs-secret-content-4d8e` (file, message and attachment contents, and event data) and `errs-secret-key-2b6f` (a change key). Each forcing method places the ones its site touches into the failing operation's inputs; no warn line may contain any of them.
- **guard driver**: the ComfyUI guard built in a test with a scripted engine manager (state over time in milliseconds: starting, running, error; the model running, by its cache key; the running engine's address known or unknown), a test clock that advances the restore wait without real time, to the millisecond, a prompt-cache restore stub that answers, fails, or records each request, a reload that can be made to fail, and a gate acquire for a new render at a set time. The cache is saved from the model `errs-model-7c1a`, so a line naming the model can be found, and forbidden in the restore's skip lines only: the reload's announce line (`[comfy-guard] ComfyUI released the GPU — reloading <model>.`) and outcome line (`[comfy-guard] reloaded <model>.`) name it by MGEN-C-036.5 and MGEN-C-116 and are written in the same runs. Inputs are judged by vector `errs_restore_outcome`.
- **bus driver**: the daemon's invalidation bus with scripted subscribers that record every window of keys they are handed, and can be made to throw on every window or only on some.
- **stream driver**: an invalidation stream opened on a running daemon by a page-like client, whose connection can be made to fail on the next keep-alive or key write while it stays open, or ended by the client (aborted or closed) so writes after it fail; and a keep-alive interval the test can trigger.
- **relay driver**: one media relay on a running daemon with a page-like reader that can stop reading (the writes wait), read again, leave (the stream aborts), or make the next write fail while open; plus an event of a test-only kind whose data cannot be serialised (a value the event channel's serialiser rejects, carrying `errs-secret-content-4d8e`), and a snapshot builder that can be made to fail once. Captures are judged by vectors `errs_relay_backlog` and `errs_failure_log`.
- **chat DB fixture**: writes message rows into the chat database directly, including attachments values a chat write never produces (truncated JSON, a JSON object, a JSON null with trailing text, a list with a number, object, null or nested-list entry), and attachment files in the attachment folder with set modification times. Direct writes are the only way to make such a row, since the defect is stored data, not a request. Runs the attachment cleanup once on demand and records each sweep (media, folder files, thumbnails) it called. Captures are judged by vector `errs_attachment_collect`.
- **host stub**: in place of H where a method says so, a media host speaking the link's media routes (item record, item list by link identity with pages of a set size, delete, register, event stream) that records every request with its start and end time and can be scripted per request: answer live, answer the item deleted, answer 403 or 404, not answer (unreachable), hold a request until released, or fail the stream open; a delete request can be answered with any chosen status in turn (204, 401, 403, 404, 409, 500, 502, 503). It counts item record reads per media ID. Delete records are judged by `errs_delete_flush_judge` and, for scripted sequences, compared with `errs_delete_queue`; list and record-read behaviour by `errs_reconcile_plan`. On this target F becomes a forwarding device only through the desktop daemon's media-platform test seam (`web.md`, ERRS-SF-6): the forwarding methods run in-process on a linked pair booted with that seam, and the forwarding case of `flow:errs-daemon-stderr` runs F as a separate process started from a test entry with the same seam. No production switch is added.
- **channel driver**: one event channel connection on a running daemon, opened by a page-like client that hears invalidations and media events, with a keep-alive interval the test sets and triggers, a media snapshot builder that can be held until released or made to fail once, and a client that can leave (abort) at a chosen point: before the connected line is written, while the snapshot is held, or at the same moment the relay closes. It records the connection's timeline in the vocabulary of `errs_channel_end` (bus and relay subscriptions and releases, keep-alive start and stop, every write attempted, the page leaving, the relay closing, the stream ending), reading the invalidation bus's subscriber count and the media event hub's listener count before the connection, while it is open and after it ends. The hub's listener count is a test-only read the implementer adds beside the bus's existing one; it changes no behaviour. Timelines are judged by `errs_channel_end`.
- **browser stream end**: the browser driver's network layer (the network proxy between the browser and D) can end the event channel's response cleanly once, as the daemon ending it would, without closing the page.
- **config text fixture**: writes `config.json` in the data folder with a chosen text at mode 0644 before a start, and reads back the folder's files with their bytes and modes afterwards. Texts are judged by `errs_config_reset`.
- **follower log**: every link-state report F's link followers hear (`down`, `opened` and the drop), in order with time; judged by `errs_link_state`.
- **failure injection**: the daemon's file-system boundary for the config load, able to make the permission tightening or the removal of one named temp file fail with a chosen error code (`EPERM`, `EACCES`, `EROFS`); the in-process forwarding database, able to throw on the next queue read (as it does when closing).
- **classifier driver**: runs the classifier process with piped input and output, writes request lines, closes its input, and records answer lines and the exit status; and builds the request handler object directly in a test (ERRS-C-108). Transcripts are judged by `errs_classifier_transcript`. The model file is the test install's shipped classifier model, kept in `turbollm/.nsfw-classifier/`, which is untracked: it is present in the main checkout, and a worktree that runs this driver links that folder in from the main checkout first (ERRS-SF-11). Without it the driver stops with a harness error, which fails the method, never skips it.
- **chat files**: `errs-chat-valid.json` (a chat export naming the model `errs-absent-model`, which the machine does not have, with one message reading `errs fixture message`), `errs-chat-present.json` (the same naming the chat-model), `errs-chat-broken.json` (a chat export cut off mid-object, not valid JSON) and `errs-not-chat.json` (valid JSON that is not a chat export). Written at test time from these descriptions; none is committed.

Unless a method says otherwise: one desktop daemon D with the chat-model loaded, log capture on, and no forwarding.

## Feasibility in the shipped app

Checked at revision 3 against the branch `dexter/media-generation-nsfw-blur-web-typescript`, so every check can fail for the reason it names:

- `turbollm/src/engines/comfy-guard.ts` (`restoreAfterReady`, reload catch): the reload failure already writes `reload after ComfyUI failed` (ERRS-C-001.1 is characterisation); the error, timeout and different-model branches return with no line today, so flow:errs-restore-skip-reasons fails today for ERRS-C-001.2 to ERRS-C-001.4. The wait uses the wall clock and a fixed 130 s, so the guard driver needs the clock behind the guard's injected boundary; that seam is the implementer's, the observation is unchanged.
- `turbollm/src/engines/slot-cache.ts` (`restoreSlot`): a failed restore request already writes `could not restore the prompt cache` and the model keeps running (ERRS-C-001.6 characterisation).
- `turbollm/src/events/bus.ts` (`notifySafely`): one throwing subscriber already leaves the others their window (ERRS-C-002.1); the catch writes nothing today.
- `turbollm/src/events/events-routes.ts` (`InvalidationRelay.heartbeat`, `sendPending`): both writes swallow every failure today, open stream or not; keys heard later are still sent (ERRS-C-003.5).
- `turbollm/src/services/engine-lifecycle.ts` (`restartEngine`) and `turbollm/src/api/lifecycle-routes.ts`: Restart answers 202 before the reload, and a failure writes `engine restart failed` (ERRS-C-004 characterisation). The Engines card's test hooks `engines.card.restart` and `engines.card.load_error` are declared by the parent but not in the web code yet, so ERRS-C-004 is observed through the request and the daemon's engine status read, not the card.
- `turbollm/src/chat/attachment-janitor.ts` (`parseAttachments`, `backfill`, `collect`) and `turbollm/src/chat/attachments.ts` (`collectGarbage`): an unreadable value is read as an empty list today, so its files are collected (ERRS-C-005.1 fails today). Only rows holding `"attachment:` are read by the collection and only local rows holding `"data:image/` by the backfill; the vectors model exactly that. The janitor's log is wired to standard output (`boot.ts`, `log: (line) => console.log(line)`), so ERRS-W-001.1 fails today for its line until it is a warn line on standard error.
- `turbollm/src/media/backend/forwarding/forwarded-media.ts` (`followDeleted`, `flushDeletes`, `read`, `reachable`, `register`) and `forwarding.ts`: the flush is started and forgotten, a second call while one runs returns at once (so a delete made during a flush waits for the next event), stop does not wait for it, and `read` and `reachable` treat any 2xx as live. `register` sends the caller's key and answers an earlier item from the local record first (ERRS-C-009 characterisation).
- `turbollm/src/media/http/media-routes.ts` and `host-media.ts`: the host answers a deleted item's read with 200 and `deleted: true`, and lists items by link identity with a `next_cursor`, so the host stub's answers match the real host's and the reconciliation can page the list.
- `turbollm/src/media/backend/forwarding/host-connection.ts` and `forwarded-jobs.ts`: a failed first open reports nothing to followers today (ERRS-C-011.1 fails today); a drop reports `dropped` and jobs show `reconnecting`; `opened` delivers queued cancels, then deletes.
- `turbollm/src/media/events/media-relay.ts`: the pump's catch closes the relay with no line for every failure; the bounds are 1000 and 50 000 (`MAX_PENDING_EVENTS`, `MAX_PENDING_NOTICES`), equal to the Values table. The sink interface exposes no aborted state yet; telling gone from failed (ERRS-C-106) needs it, which the relay driver observes only through the warn lines and closes.
- `turbollm/src/config/config.ts` (dead save temp removal, permission tightening): both catches are comment-only today.
- `turbollm/src/media/nsfw/classifier/nsfw-classifier-child.ts`: the process exits on input close without waiting for its request chain, and its state is module-level (ERRS-C-013.1 and ERRS-C-108.1 fail today).
- `turbollm/web/src/media/gallery/transfer/useChatImport.ts` and `turbollm/web/src/screens/ChatScreen.tsx`: the import sends the file to the daemon, shows `mggl.import.result` on a refusal, and opens the imported chat; `namedModel` rethrows any failure other than a syntax or read error into a promise nothing handles (ERRS-C-008.4 fails today with an unhandled rejection). The model-mismatch banner has no test hook today: `chat.import.model_mismatch` is added as a test hook only (no visible change), and flow:errs-chat-import shows it present in a positive control, so its absence in ERRS-C-008.2 can fail.

Rechecked at revision 7 against `dexter/refactor-base` (`635f3e74`) for the criteria that revision adds or edits:

- `turbollm/src/engines/comfy-guard.ts` (`restoreAfterReady`): the deadline is `Date.now() + 130_000`, polled every 500 ms with `Date.now() > deadline`, so a wait with the engine never running ends at 130 500 ms, not at `value:errs.restore.deadline_ms` (ERRS-C-001.9 fails today; running at 130 000 ms is caught by the poll at that tick, ERRS-C-001.8). A null `manager.target()` returns with no line (ERRS-C-001.10 fails today). `turbollm/src/engines/slot-cache.ts` (`restoreSlot`) writes `could not restore the prompt cache` or `restore returned <status>` without the model's name (ERRS-C-001.7 fails today).
- `turbollm/src/services/engine-lifecycle.ts`: the line is `engine restart failed: <error>`, so its component `engine restart` is already in it (ERRS-C-004.3 stays characterisation).
- `turbollm/src/chat/attachment-janitor.ts` (`parseAttachments`): a list's non-text entries are filtered out, so a list naming a file with one number entry is read as naming that file and the run deletes others, and the backfill rewrites the row without the entry (ERRS-C-005.7 fails today). The backfill and the collection each read the row, so a row both meet would be met twice in one run (ERRS-C-005.8 guards the single line).
- `turbollm/src/media/backend/forwarding/forwarded-repository.ts` (`queuedDeletes`): `ORDER BY queued_at, media_id`, with `queued_at` from the injected clock, so deletes made in one held millisecond go in media ID order (ERRS-C-006.8 fails today when the IDs sort against the order made). `forwarded-media.ts` (`flushDeletes`): any answer other than unreachable marks the delete sent, so 403, 5xx, 401 and 409 lose it (ERRS-C-016.1 to ERRS-C-016.3 and ERRS-C-016.7 fail today).
- `turbollm/src/media/gallery/transfer/media-transfer-routes.ts`: one address route takes `purpose` `download` or `view` and checks the host through `hostOutOfReach` before issuing either, so both purposes go through the same host record read (ERRS-C-010.4).
- `turbollm/src/events/events-routes.ts` (`serveEventChannel`): `untilClientLeaves` registers its abort listener only after `: connected` and the feed's snapshot are written, so a page that leaves before then is never seen leaving and keeps its bus subscription, keep-alive and relay (ERRS-C-015.1 to ERRS-C-015.3 fail today); nothing ends the stream when the feed's relay closes, so the page keeps a stream with keep-alives and keys but no media events (ERRS-C-014.1, ERRS-C-014.2 fail today). `turbollm/src/events/bus.ts` already has `subscriberCount()`; `turbollm/src/media/events/media-event-hub.ts` has no listener count, hence the test-only read named under the channel driver.
- `turbollm/web/src/lib/sse.ts` (`subscribeSse`) and `turbollm/web/src/lib/live-events.ts` (`openStream`): a stream the daemon ends is reopened after the retry wait, `onClose` refetches every query and the reopen resyncs (ERRS-C-014.5 is characterisation).
- `turbollm/src/config/config.ts` (`ConfigStore.load`): `JSON.parse` of `null` succeeds and `raw.version` then throws before any backup, so the start fails (ERRS-C-017.1 fails today); the parse-failure path writes the `.broken-<seconds>` backup at mode 0600 and `turbollm/src/cli.ts` writes `config was reset; previous file backed up at <path>` (ERRS-C-017.3 characterisation for text that is not valid JSON).

## Methods

### flow:errs-restore-reload-fails
**Criteria:** ERRS-C-001.1
**Preconditions:** guard driver; the chat-model running; a render acquires the GPU with a prompt cache saved; the reload on release is scripted to fail with the message `errs forced reload failure`.
**Steps:**
```yaml
- guard: {acquire: render, cache: saved}
- guard: {release: render, reload: {fails: "errs forced reload failure"}}
- log: {judge: errs_warn_lines, expect: {source: daemon_stderr, count: 1, names: ["comfy-guard", "reload after ComfyUI failed", "errs forced reload failure"]}}
```
**Observed:** exactly one warn line with that text and the error's message (`errs_restore_outcome/ro-001`); no restore request recorded. Characterisation: passes before and after.

### flow:errs-restore-skip-reasons
**Criteria:** ERRS-C-001.2, ERRS-C-001.3, ERRS-C-001.4, ERRS-C-001.10, ERRS-C-001.11
**Preconditions:** guard driver; a cache saved on the way in from `errs-model-7c1a`; the reload succeeds.
**Steps:**
```yaml
- forEach: {case: [ro-002, ro-003, ro-006, ro-010, ro-011, ro-012, ro-013, ro-014, ro-015]}
  do:
    - guard: {script: "$case.input", release: render}
    - clock: {advance_ms: "value:errs.restore.deadline_ms plus 5000"}
    - guard: {record: [restore_requests, cache_file]}
    - log: {judge: errs_warn_lines, expect: "the line for $case.expect.warn, or count 0 when it is null; forbidden: planted; forbidden_in_site_lines: [errs-model-7c1a] when $case.expect.warn_names_model is false"}
```
**Observed:** for each case the restore request is sent or not and the warn reason is as `errs_restore_outcome` gives: the error state names the engine failing (ERRS-C-001.2); no running state before `value:errs.restore.deadline_ms` names the model not being ready in time (ERRS-C-001.3, `ro-003`, and `ro-015` with the error state reached only at the deadline); a different model's cache key names a different model running (ERRS-C-001.4, `ro-006`, and `ro-014` where the address is also unknown); the model running with the engine's address unknown names the address being unknown, with no restore request (ERRS-C-001.10, `ro-013`). Each skip line names the component and its reason, is the only warn line, and does not contain `errs-model-7c1a` (ERRS-C-001.11; `wl-013` and `wl-022` fix the judge's failing side), while the reload's announce and outcome lines written in the same run may name it and do not fail the case (`wl-021`; `wl-023` shows why the model is not listed among the planted secrets, `wl-024` that a planted secret in those lines still fails); the chat model is still running at the end. Negative controls `ro-010`, `ro-011` and `ro-012` write no line. Fails today: no line for `ro-002`, `ro-003`, `ro-006`, `ro-013` to `ro-015`.

### flow:errs-restore-deadline
**Criteria:** ERRS-C-001.8, ERRS-C-001.9
**Preconditions:** guard driver; a cache saved on the way in from `errs-model-7c1a`; the reload succeeds; the clock is advanced in single milliseconds around the deadline.
**Steps:**
```yaml
- forEach: {case: [ro-004, ro-016, ro-005, ro-003, ro-017]}
  do:
    - guard: {script: "$case.input", release: render, time: wait_began}
    - clock: {advance_ms: 129999}
    - guard: {record: [restore_requests, warn_lines], save: at_129999}
    - clock: {advance_ms: 1}
    - guard: {record: [restore_requests, warn_lines], save: at_130000}
    - clock: {advance_ms: 1}
    - guard: {record: [restore_requests, warn_lines], save: at_130001}
    - clock: {advance_ms: 5000}
    - guard: {record: [restore_requests, warn_lines], save: at_end}
```
**Observed:** with the engine running at exactly `value:errs.restore.wait_s` (130 000 ms, `ro-004`) or one millisecond earlier (`ro-016`), the restore request is sent and no skip line is written by `at_end` (ERRS-C-001.8). With the engine turning running at `value:errs.restore.deadline_ms` (`ro-005`) or never (`ro-003`), `at_130000` holds no skip line and no request, `at_130001` holds exactly the not-ready skip line, and `at_end` holds no restore request, the late running state included (ERRS-C-001.9). A new render at 130 000 ms (`ro-017`) is still seen: silent, cache kept. Fails today for ERRS-C-001.9: the wait ends at the next 500 ms poll after 130 000 ms, so `at_130001` holds no line.

### flow:errs-restore-new-render
**Criteria:** ERRS-C-001.5
**Preconditions:** guard driver; cache file `C` saved on the way in; the reloaded engine stays starting.
**Steps:**
```yaml
- guard: {release: render, reload: ok}
- clock: {advance_s: 10}
- guard: {acquire: render2}
- clock: {advance_s: "value:errs.restore.wait_s"}
- guard: {release: render2, engine: running}
```
**Observed:** no warn line about the restore during the wait (`ro-007`, `ro-008`); no restore request until render2's release; that release restores `C` itself (the restore stub records file `C`). Interruption: the same with render2 acquiring one tick before the engine turns running gives the same result. Characterisation.

### flow:errs-restore-request-fails
**Criteria:** ERRS-C-001.6, ERRS-C-001.7
**Preconditions:** guard driver; the cache saved from `errs-model-7c1a`; the engine running the same model 30 s after the reload; the restore stub answers with a network failure.
**Steps:**
```yaml
- guard: {release: render, reload: ok}
- clock: {advance_ms: 35000}
- api: {call: status, save: after}
- log: {judge: errs_warn_lines, expect: {source: daemon_stderr, count: 1, names: ["could not restore the prompt cache"]}}
- log: {judge: errs_warn_lines, expect: {source: daemon_stderr, count: 1, names: ["could not restore the prompt cache", "errs-model-7c1a"]}}
```
**Observed:** one restore request sent; a warn line saying the prompt cache could not be restored, with the failure's message (`ro-009`), and `after` shows the chat model running (ERRS-C-001.6, characterisation). Exactly one line about the restore is written in all, from whichever of the guard and the cache module writes it, and that line names `errs-model-7c1a` (ERRS-C-001.7, `wl-014`; `wl-015` is the failing control of two lines). Repeated with the stub answering 500: same, with the status in the line. Fails today for ERRS-C-001.7: the line does not name the model.

### contract:errs-bus-failing-subscriber
**Criteria:** ERRS-C-002.1, ERRS-C-002.2, ERRS-C-002.3, ERRS-C-109.1
**Preconditions:** bus driver; subscribers S1 (throws `errs forced listener failure` on every window) and S2 (records), subscribed in that order so S1 is handed each window first.
**Steps:**
```yaml
- bus: {emit: [conversations, "conversation:errs-secret-key-2b6f", status], window: 1}
- bus: {emitWindows: 99, keysPerWindow: 3}
- log: {judge: errs_warn_lines, expect: {source: daemon_stderr, count: 1, names: ["errs forced listener failure", "3"], forbidden: planted}}
```
**Observed:** S2 receives all three keys of the first window and every key of the next 99 (ERRS-C-002.1); exactly one warn line in all 100 windows (`errs_failure_log/fl-001`, `fl-002`), carrying the error's message and the count 3 and no key name, so `errs-secret-key-2b6f` is absent (ERRS-C-002.2, ERRS-C-002.3, ERRS-C-109.1). Concurrent: a third subscriber S3 that also throws adds exactly one more line of its own (`fl-003`). Fails today: no line.

### flow:errs-stream-write-failures
**Criteria:** ERRS-C-003.1, ERRS-C-003.2, ERRS-C-003.3, ERRS-C-003.4, ERRS-C-003.5, ERRS-C-106.1
**Preconditions:** stream driver on D; connections C1 to C4 open on the invalidation stream.
**Steps:**
```yaml
- stream: {conn: C1, leave: aborted}
- stream: {trigger: keep-alive}
- bus: {emit: [conversations]}
- stream: {conn: C2, failNextWrite: {while: open, message: "errs forced write failure"}}
- stream: {trigger: keep-alive}
- stream: {conn: C3, failNextWrite: {while: open, message: "errs forced write failure"}}
- bus: {emit: ["conversation:errs-secret-key-2b6f"]}
- stream: {conn: C3, failNextWrite: {while: open}}
- bus: {emit: [status]}
- bus: {emit: [downloads]}
- stream: {record: received}
```
**Observed:** C1's failed keep-alive and key write after it left write no line (ERRS-C-003.1, `fl-004`, `fl-005`); C2's keep-alive failure writes one line naming the keep-alive and `errs forced write failure` (ERRS-C-003.2, `fl-006`); C3's key write failure writes one line naming the invalidation write and the message, without `errs-secret-key-2b6f` (ERRS-C-003.3, `fl-007`); C3's second failure adds no line (ERRS-C-003.4, `fl-008`); C3 then receives `downloads` (ERRS-C-003.5), and C4 received every key. Classing (ERRS-C-106.1): a failure with the connection already aborted is silent and one with it open is logged (`fl-009`). Fails today for ERRS-C-003.2 to ERRS-C-003.4: no line.

### flow:errs-engine-restart-fails
**Criteria:** ERRS-C-004.1, ERRS-C-004.2, ERRS-C-004.3
**Preconditions:** D with the chat-model running; the engine's next start is scripted to fail with `errs forced start failure` after a 2 s delay.
**Steps:**
```yaml
- api: {call: engine_restart, save: answer, time: answered_at}
- waitFor: {engine_state: error, within_s: 30, time: failed_at}
- api: {call: status, save: after}
```
**Observed:** `answer` is accepted (202) and `answered_at` is before `failed_at` (ERRS-C-004.1); `after` shows the engine's failed-load state with the start's error (ERRS-C-004.2, MGEN-C-035); one warn line `engine restart failed` with the error, judged with `names: ["engine restart", "engine restart failed", "errs forced start failure"]` so `engine restart` is its component under ERRS-C-101 (ERRS-C-004.3, `wl-018`). Characterisation.

### flow:errs-janitor-malformed-row
**Criteria:** ERRS-C-005.1, ERRS-C-005.2, ERRS-C-005.3, ERRS-C-005.4, ERRS-C-005.7, ERRS-C-005.8, ERRS-C-107.1
**Preconditions:** chat DB fixture with the rows and files of vector cases `ac-002`, `ac-003`, `ac-004`, `ac-009` to `ac-013` (one case per run), message IDs as given, file ages set from `age_s`, grace period 3600 s; values hold `errs-secret-content-4d8e` inside the malformed text; media, folder-file and thumbnail sweeps present and recording.
**Steps:**
```yaml
- forEach: {case: [ac-002, ac-003, ac-004, ac-009, ac-010, ac-011, ac-012, ac-013]}
  do:
    - chatDb: {write: "$case.input"}
    - janitor: {run: once, save: summary}
    - storage: {list: attachments}
    - chatDb: {read: "rows of $case.expect.unchanged", bytes: true}
```
**Observed:** no attachment file is deleted, including files older than the grace period that no readable row names, and `summary` reports zero attachment files deleted (ERRS-C-005.1, ERRS-C-107.1); one warn line per warned ID, naming it, with no part of the value (ERRS-C-005.2, judged with `errs-secret-content-4d8e` forbidden); the rows in `unchanged` read back byte-for-byte as written (ERRS-C-005.3); the media, folder-file and thumbnail sweeps each ran once (ERRS-C-005.4). A list with a number, object, null or nested-list entry is malformed like any other: no file deleted, and a local inline-image row so built reads back byte-for-byte as written (ERRS-C-005.7, `ac-010` to `ac-013`). Each warned ID is judged with `count: 1` over the whole run, so a row both the backfill and the collection meet is named in exactly one line (ERRS-C-005.8, `ac-012`; `wl-019` is the failing control). Fails today: `f2.png` is deleted in `ac-002`, `ac-010` and `ac-013`, and the row of `ac-011` is rewritten without its object entry.

### flow:errs-janitor-readable-rows
**Criteria:** ERRS-C-005.5, ERRS-C-005.6
**Preconditions:** chat DB fixture.
**Steps:**
```yaml
- chatDb: {write: "ac-001 input"}
- janitor: {run: once}
- chatDb: {write: "ac-002 input"}
- janitor: {run: once}
- chatDb: {repair: m2, to: '["attachment:f1.png"]'}
- janitor: {run: once}
- chatDb: {write: "ac-002 input", then: {delete: m2}}
- janitor: {run: once}
- chatDb: {write: "ac-014 input"}
- janitor: {run: once}
```
**Observed:** files deleted equal `ac-001` (ERRS-C-005.5) and `ac-008` at the grace boundary; the malformed run deletes none; after the repair the run deletes as `ac-005`, and after the deletion as `ac-006` (ERRS-C-005.6). Boundary `ac-007`: a malformed row of another client that names no file does not stop the run. Control `ac-014` (ERRS-C-005.7): a list of text entries only, inline and referenced, is readable, and the run deletes `f2.png`.

### flow:errs-forward-delete-flush
**Criteria:** ERRS-C-006.1, ERRS-C-006.2, ERRS-C-006.3, ERRS-C-006.4
**Preconditions:** link-pair with H as the host stub; F holds items A, B and C on H.
**Steps:**
```yaml
- api: {call: media_delete, on: F, item: A}
- proxy: {cut: true}
- api: {call: media_delete, on: F, item: B}
- proxy: {restore: true}
- waitFor: {hostStub: {deleted: B}, within_s: 30}
- failureInjection: {forwardingDb: {throwOnNextQueueRead: "errs forced flush failure"}}
- api: {call: media_delete, on: F, item: C}
- forwarding: {read: queuedDeletes, save: queued_after_failure}
- proxy: {cut: true}
- proxy: {restore: true}
- waitFor: {hostStub: {deleted: C}, within_s: 30}
```
**Observed:** A reaches the host once while it is reachable (ERRS-C-006.1, `errs_delete_flush_judge/df-001`); B is not sent while cut and is sent after the link returns (ERRS-C-006.2, `df-010`); the forced flush failure writes one warn line with `errs forced flush failure` and `queued_after_failure` still holds C (ERRS-C-006.3, `df-006`, `df-007` as its failing control); the next link-up sends C (ERRS-C-006.4, `df-008`). The whole host record passes the judge with `is_complete` true. Today's code already logs and keeps the queue here; this method guards that the single flush task keeps it.

### flow:errs-forward-delete-refused
**Criteria:** ERRS-C-016.1, ERRS-C-016.2, ERRS-C-016.3, ERRS-C-016.4, ERRS-C-016.5, ERRS-C-016.6, ERRS-C-016.7
**Preconditions:** link-pair with H as the host stub, whose delete answers each case scripts per media ID (`$case.input.answers`, then 200); F holds items `a` and `b` on H, and `m-z`, `m-a`, `m-m` where a case names them; F's link token is `errs-secret-token-7f3a`.
**Steps:**
```yaml
- forEach: {case: [dq-001, dq-002, dq-003, dq-004, dq-005, dq-006, dq-007, dq-009, dq-010]}
  do:
    - forEach: {step: "$case.input.steps"}
      do:
        - when: {step: delete}
          do: [{api: {call: media_delete, on: F, item: "$step.delete"}}]
        - when: {step: cut}
          do: [{proxy: {cut: true}}]
        - when: {step: link_up}
          do: [{proxy: {restore: true}}, {waitFor: {follower: opened}}]
        - waitFor: {forwarding: flush_settled, within_s: 10}
    - hostStub: {record: delete_requests, save: requests}
    - forwarding: {read: queuedDeletes, save: queued}
    - api: {call: media_list, on: H, save: host_items}
    - log: {judge: errs_warn_lines, expect: "one line per $case.expect.warns entry naming [media], its media ID and its status; token forbidden"}
```
**Observed:** `requests` as (media ID, status) pairs, in order, equal `$case.expect.requests`; `queued` equals `$case.expect.queued_after`; the warn lines equal `$case.expect.warns`; and the host stub's timed record passes `errs_delete_flush_judge`. So: a 500 leaves the delete queued and the item still in `host_items` (ERRS-C-016.1, `dq-001`, `df-012`, `df-013` failing control; `dq-009` for 502); a 403 leaves it queued (ERRS-C-016.2, `dq-002`, `df-014`); the next delete or the next link-up sends it again and, answered 200, the item is gone from `host_items` and from `queued` (ERRS-C-016.3, `dq-003`, `dq-004`, `df-015`, `df-016` failing control); a 404 marks it sent and the next flush does not send it again (ERRS-C-016.4, `dq-005`, `df-017`, `df-018` failing control); each refusal writes exactly one line naming the media ID and the status, without `errs-secret-token-7f3a` (ERRS-C-016.5, `wl-016`, `wl-017` failing control); `b`, queued after a refused `a`, is sent by the same flush (ERRS-C-016.6, `dq-006`, `df-019`); 401 and 409 stay queued like 403 (ERRS-C-016.7, `dq-007`, `df-020`, `df-021` failing control); 204 is a success with no line (`dq-010`). Fails today for ERRS-C-016.1 to ERRS-C-016.3, ERRS-C-016.5 and ERRS-C-016.7: every answer but unreachable marks the delete sent, with no line.

### flow:errs-forward-delete-same-millisecond
**Criteria:** ERRS-C-006.8
**Preconditions:** link-pair with H as the host stub; F holds items with media IDs `m-z`, `m-a` and `m-m` on H; F's clock held still on one millisecond through the deletes.
**Steps:**
```yaml
- proxy: {cut: true}
- clock: {on: F, hold: true}
- api: {call: media_delete, on: F, item: m-z}
- api: {call: media_delete, on: F, item: m-a}
- api: {call: media_delete, on: F, item: m-m}
- forwarding: {read: queuedDeletes, save: queued_while_down}
- proxy: {restore: true}
- waitFor: {hostStub: {deleted: [m-z, m-a, m-m]}, within_s: 30}
```
**Observed:** `queued_while_down` is `m-z`, `m-a`, `m-m`, and the host receives the deletes in that order, as `errs_delete_queue/dq-008` gives, the record passing `df-022` (`df-023`, media ID order, is the failing control). Fails today: the queue is ordered by time and then media ID, so `m-a` goes first.

### flow:errs-forward-delete-concurrent
**Criteria:** ERRS-C-006.5, ERRS-C-103.1
**Preconditions:** link-pair with H as the host stub, which holds each delete request 300 ms; F holds items A, B and C.
**Steps:**
```yaml
- api: {call: media_delete, on: F, item: A}
- waitFor: {hostStub: {open_request: A}}
- api: {call: media_delete, on: F, item: B}
- api: {call: media_delete, on: F, item: C}
- waitFor: {hostStub: {deleted: [A, B, C]}, within_s: 10}
```
**Observed:** the host receives A, B, C exactly once each, in that order, with no two requests open at once (`df-002`; `df-003`, `df-004`, `df-005` are the failing controls), and B and C are sent by the flush that sent A before it settles, with no request gap longer than one round trip after A's answer (ERRS-C-103.1). Fails today: B and C wait for the next link event.

### flow:errs-forward-delete-stop
**Criteria:** ERRS-C-006.6, ERRS-C-006.7
**Preconditions:** link-pair with H as the host stub, which holds the first delete request until released; F holds items A and B.
**Steps:**
```yaml
- api: {call: media_delete, on: F, items: [A, B]}
- waitFor: {hostStub: {open_request: A}}
- restart: {daemon: F, stop: begin, save: stop_started}
- wait: {ms: 500}
- hostStub: {release: A, time: released_at}
- restart: {daemon: F, stop: await, time: stopped_at}
- restart: {daemon: F, start: true}
- waitFor: {hostStub: {deleted: B}, within_s: 30}
```
**Observed:** `stopped_at` is after `released_at` (ERRS-C-006.6) and the stop writes no warn line about the flush; after the restart, B is still queued on F and is sent once (ERRS-C-006.7); the host's record of the first run passes `df-011`, and over both runs each of A and B is answered ok exactly once. Fails today: stop returns before A's request ends.

### contract:errs-relay-write-failures
**Criteria:** ERRS-C-007.1, ERRS-C-007.2, ERRS-C-007.3, ERRS-C-106.1
**Preconditions:** relay driver on D; relays R1, R2 and R3 open with their first snapshot written.
**Steps:**
```yaml
- relay: {on: R1, reader: leave}
- events: {emit: mgen.job}
- relay: {on: R2, emitUnserialisable: errs.test}
- relay: {on: R3, snapshotFailsOnce: "errs forced snapshot failure", resync: true}
- events: {emit: mgen.job}
```
**Observed:** R1 closes with no warn line (ERRS-C-007.1, `fl-010`); R2 closes and one warn line names `errs.test` and the reason, without `errs-secret-content-4d8e` (ERRS-C-007.2, `fl-011`); R3 closes and one warn line names `mgen.snapshot` and `errs forced snapshot failure` (ERRS-C-007.3, `fl-012`); nothing more is written to any of the three (`fl-013`), and a fourth relay still receives the last `mgen.job`. Classing as in ERRS-C-106.1. Fails today for ERRS-C-007.2 and ERRS-C-007.3: they close with no line.

### contract:errs-relay-backlog
**Criteria:** ERRS-C-007.4, ERRS-C-007.5, ERRS-C-007.6, ERRS-C-007.7
**Preconditions:** relay driver on D; one relay with its first snapshot written, the reader stopped.
**Steps:**
```yaml
- forEach: {case: [rb-001, rb-002, rb-003, rb-004, rb-005, rb-006, rb-007]}
  do:
    - relay: {new: true, reader: stop}
    - events: {offer: "$case.input.offered"}
    - relay: {reader: resume, until: idle_or_closed, save: received}
```
**Observed:** `received` (as runs), whether the relay closed and the number of warn lines naming the bound `value:errs.relay.max_pending_notices` equal the case's expect: up to `value:errs.relay.max_pending_events` job events are all sent and one past it is replaced by one snapshot (ERRS-C-007.4, `rb-001`, `rb-002`), with every unsent `media.added`, `media.deleted` and `media.verdict` sent once in order before it (`rb-003`); the waiting preview frame is dropped and the next frame follows the snapshot (ERRS-C-007.5, `rb-004`, `rb-007`); one notice past `value:errs.relay.max_pending_notices` closes the relay (ERRS-C-007.6, `rb-005`, boundary `rb-006`) with one warn line naming the bound (ERRS-C-007.7). Fails today for ERRS-C-007.7 only.

### flow:errs-channel-relay-closed
**Criteria:** ERRS-C-014.1, ERRS-C-014.2, ERRS-C-014.4
**Preconditions:** channel driver on D with the relay driver's controls on the connection's relay; a page-like client that does not reopen; log capture.
**Steps:**
```yaml
- forEach: {cause: [backlog, write_failure, snapshot_failure]}
  do:
    - channel: {count: [bus_subscribers, hub_listeners], save: before}
    - channel: {open: true, waitFor: snapshot_written}
    - channel: {count: [bus_subscribers, hub_listeners], save: while_open}
    - when: {cause: backlog}
      do: [{relay: {reader: stop}}, {events: {offer: "value:errs.relay.max_pending_notices plus 1 media.added notices"}}, {relay: {reader: resume}}]
    - when: {cause: write_failure}
      do: [{relay: {emitUnserialisable: errs.test}}]
    - when: {cause: snapshot_failure}
      do: [{relay: {snapshotFailsOnce: "errs forced snapshot failure", resync: true}}]
    - waitFor: {channel: stream_ended, within_s: 10}
    - stream: {trigger: keep-alive}
    - bus: {emit: [conversations]}
    - channel: {count: [bus_subscribers, hub_listeners], save: after, record: timeline}
```
**Observed:** for every cause the client sees its response end (ERRS-C-014.1 for the backlog past `value:errs.relay.max_pending_notices`, ERRS-C-014.2 for the failed event write and the failed snapshot); no keep-alive and no change key is written to that connection after the end (ERRS-C-014.1); `after` has one bus subscriber fewer than `while_open` and the same as `before`, and the hub's listener count is back to `before` (ERRS-C-014.4); the timeline passes `errs_channel_end` (`ce-001`, `ce-004`, `ce-005`; `ce-002` and `ce-003` are the failing controls). The warn lines of ERRS-C-007.2, ERRS-C-007.3 and ERRS-C-007.7 are each still written once. Fails today: the relay closes and the stream stays open with keep-alives and keys (`ce-002`).

### flow:errs-channel-reopen
**Criteria:** ERRS-C-014.3
**Preconditions:** channel driver on D; a page-like client that reopens the event channel as soon as its stream ends; contract client.
**Steps:**
```yaml
- channel: {open: true, waitFor: snapshot_written}
- relay: {reader: stop}
- events: {offer: "value:errs.relay.max_pending_notices plus 1 media.added notices"}
- relay: {reader: resume}
- waitFor: {channel: stream_ended, within_s: 10}
- waitFor: {channel: reopened, within_s: 10, record: messages}
- api: {call: job_submit, save: job}
- waitFor: {channel: {event: mgen.job, job: "$job.id"}, within_s: 30}
```
**Observed:** the reopened stream receives the connected line, then one `mgen.snapshot`, then the job events of `job`, every one after the snapshot. Fails today: the first stream never ends, so there is no reopen.

### flow:errs-web-reconnect
**Criteria:** ERRS-C-014.5
**Preconditions:** browser driver on D's web UI with the network log on, through the network proxy; the Chats screen open with one conversation listed.
**Steps:**
```yaml
- waitFor: {net: {request: "event channel", state: open}}
- net: {mark: before_end}
- proxy: {endResponse: "event channel", how: clean_end}
- waitFor: {net: {request: "event channel", after: before_end, state: open}, within_s: 30}
- net: {requests: {after: before_end}, save: refetches}
```
**Observed:** after the daemon side ends the stream normally, the web app opens the event channel again, and `refetches` holds a fresh read of the data the screen shows (the conversation list) after the end; the conversation is still listed. Characterisation: passes before and after (the reopen and the refetch on close are today's).

### flow:errs-channel-early-leave
**Criteria:** ERRS-C-015.1, ERRS-C-015.2, ERRS-C-015.3, ERRS-C-015.4, ERRS-C-015.5
**Preconditions:** channel driver on D with the keep-alive interval set to 200 ms; log capture.
**Steps:**
```yaml
- channel: {count: [bus_subscribers, hub_listeners], save: before}
- channel: {open: true, snapshot: hold, waitFor: connected_written}
- channel: {leave: aborted}
- channel: {snapshot: release, waitFor: snapshot_settled}
- wait: {ms: 1000}
- channel: {count: [bus_subscribers, hub_listeners], save: after_snapshot_leave, record: timeline_snapshot}
- channel: {open: true, leave: before_connected}
- wait: {ms: 1000}
- channel: {count: [bus_subscribers, hub_listeners], save: after_early_leave, record: timeline_early}
- channel: {open: true, record: timeline_stay}
- api: {call: job_submit}
- waitFor: {channel: {event: mgen.job}, within_s: 30}
```
**Observed:** once the held snapshot settles, the bus subscriber count and the hub's listener count equal `before` (ERRS-C-015.1); after a leave before the connected line, they equal `before` too (ERRS-C-015.2); neither timeline holds a keep-alive write attempted after the leave, five intervals later (ERRS-C-015.3); no warn line is written by either leave (ERRS-C-015.4, `fl-015`, `fl-016`, judged with `count: 0` for `[events]` and `[media]`); the connection that stays receives the connected line, then its snapshot, then the job's events (ERRS-C-015.5). The timelines pass `errs_channel_end` (`ce-006`, `ce-008`, `ce-010`; `ce-007`, `ce-009` and `ce-011` are the failing controls). Fails today for ERRS-C-015.1 to ERRS-C-015.3: the leave is watched for only after the snapshot is written, so both early connections keep their subscriptions and keep-alive.

### contract:errs-channel-single-end
**Criteria:** ERRS-C-110.1
**Preconditions:** channel driver on D; the relay driver's backlog control.
**Steps:**
```yaml
- forEach: {order: [leave_then_close, close_then_leave], repeat: 20}
  do:
    - channel: {count: [bus_subscribers, hub_listeners], save: before}
    - channel: {open: true, waitFor: snapshot_written}
    - relay: {reader: stop}
    - events: {offer: "value:errs.relay.max_pending_notices media.added notices"}
    - channel: {sameTick: {order: "$order", leave: aborted, offer: "1 media.added notice"}}
    - wait: {ms: 500}
    - channel: {count: [bus_subscribers, hub_listeners], save: after, record: timeline}
```
**Observed:** in each of the 40 runs, `after` equals `before` for both counts, so the bus lost exactly one subscriber and the relay was unsubscribed once, and the timeline holds each release once (`ce-012`; `ce-013`, two releases, is the failing control). No warn line is written. This passes today with only the leave ending the connection; it guards the new relay-closed ending against releasing a second time.

### flow:errs-chat-import
**Criteria:** ERRS-C-008.1, ERRS-C-008.2, ERRS-C-008.3, ERRS-C-008.4, ERRS-W-001.2
**Preconditions:** browser driver on D's web UI with log capture of the developer console and of unhandled rejections; chat files.
**Steps:**
```yaml
- chooseFile: {id: chat.import.input, file: errs-not-chat.json}
- assertVisible: {id: mggl.import.result, text: "${string:mggl.import.invalid}"}
- chooseFile: {id: chat.import.input, file: errs-chat-broken.json}
- net: {assertRequest: "chat import upload", file: errs-chat-broken.json}
- assertNotVisible: {id: chat.import.model_mismatch, after_ms: 2000}
- chooseFile: {id: chat.import.input, file: errs-chat-valid.json}
- assertVisible: {id: chat.message, text: "errs fixture message"}
- assertVisible: {id: chat.import.model_mismatch}
- page: {initScript: "the file reader's text read throws TypeError('errs forced')"}
- chooseFile: {id: chat.import.input, file: errs-chat-present.json}
- net: {assertRequest: "chat import upload", file: errs-chat-present.json}
- assertVisible: {id: chat.message, text: "errs fixture message"}
```
**Observed:** the non-chat file shows `${string:mggl.import.invalid}` in `mggl.import.result` (ERRS-C-008.1); the broken file is uploaded and no mismatch banner appears, while the positive control with `errs-chat-valid.json` shows the banner (ERRS-C-008.2); a successful import opens the imported chat (ERRS-C-008.3); with the forced read failure the upload is still made, the chat opens, there is no unhandled rejection, and exactly one console line at warning level names the import and `errs forced` (ERRS-C-008.4, ERRS-W-001.2, `errs_warn_lines/wl-007`; `wl-008` fails an error-level line). Fails today for ERRS-C-008.4: an unhandled rejection and no warning line.

### contract:errs-forward-registration-key
**Criteria:** ERRS-C-009.1, ERRS-C-009.2, ERRS-C-009.3
**Preconditions:** link-pair with H real and a request recorder on the link; F's contract client registers a file with request key `errs-key-1`.
**Steps:**
```yaml
- api: {call: media_register, on: F, request_key: errs-key-1, save: first}
- api: {call: media_register, on: F, request_key: errs-key-1, save: retry}
- api: {call: media_list, on: H, as: "F's link identity", save: host_items}
- proxy: {cut: true}
- api: {call: media_register, on: F, request_key: errs-key-1, save: retry_cut}
- linkRecorder: {read: register_requests}
```
**Observed:** `retry.id` equals `first.id` and `host_items` holds one item for it (ERRS-C-009.1); `retry_cut.id` equals `first.id` and no request reached the proxy during the cut (ERRS-C-009.2); the one register request H received carries `request_key` `errs-key-1` (ERRS-C-009.3). Characterisation.

### flow:errs-host-record-read
**Criteria:** ERRS-C-010.1, ERRS-C-010.2, ERRS-C-010.3, ERRS-C-010.4, ERRS-C-010.5, ERRS-C-010.6
**Preconditions:** link-pair with H as the host stub; F holds item X on H, an event log subscribed on F.
**Steps:**
```yaml
- forEach: {case: [hr-001, hr-005, hr-006, hr-007, hr-008, hr-009, hr-010, hr-002, hr-003, hr-004]}
  do:
    - hostStub: {item: X, answer: "$case.input.host"}
    - api: {call: "media read, or media address with purpose download or view, per $case.input.operation", on: F, item: X, save: answer}
    - api: {call: media_list, on: F, save: device_list}
    - forwarding: {read: queuedDeletes, save: queued}
```
**Observed:** each answer matches `errs_host_record`: live answers the record (ERRS-C-010.1) and gives an address for either purpose (`hr-008`, `hr-010`); unreachable answers `host_unreachable` naming H's machine and 403 answers `forward_forbidden`, X staying in `device_list` (ERRS-C-010.5); 404 answers not found and X stays in `device_list` with no `media.deleted` (ERRS-C-010.6); host deleted answers the deleted view and X leaves `device_list` (ERRS-C-010.2), exactly one `media.deleted` for X on F's event log and X absent from `queued` and from the host stub's delete requests (ERRS-C-010.3); an address of an item the host answers deleted, asked with purpose `download` and with purpose `view`, answers not found (ERRS-C-010.4, `hr-003`, `hr-004`, run on fresh items X2 and X3 so the first deleted answer is the one observed). Fails today for ERRS-C-010.2 to ERRS-C-010.4: the record is answered as live.

### flow:errs-link-return-reconcile
**Criteria:** ERRS-C-010.7, ERRS-C-010.8, ERRS-C-010.9, ERRS-C-010.10, ERRS-C-010.11, ERRS-C-010.12, ERRS-C-010.13, ERRS-C-104.1
**Preconditions:** link-pair with H as the host stub listing each case's pages as given and answering each item record read as `$case.input.host_records` gives (`unreachable` as no answer, `forbidden` as 403, `not_found` as 404), counting record reads per media ID; F holds items as each `errs_reconcile_plan` case gives (items of link L2 recorded through a second link fixture); an event log on F.
**Steps:**
```yaml
- forEach: {case: [rc-001, rc-002, rc-003, rc-004, rc-005, rc-006, rc-007, rc-008, rc-009, rc-010, rc-011, rc-012, rc-013, rc-014]}
  do:
    - proxy: {cut: true}
    - hostStub: {list: "$case.input.pages", answerPages: "$case.input.pages_read", holdPage: 1}
    - proxy: {restore: true}
    - waitFor: {hostStub: {list_request: page_1}}
    - api: {call: media_register, on: F, when: "rc-005 or rc-014", save: late}
    - hostStub: {releasePage: 1}
    - waitFor: {forwarding: reconciled_or_stopped, within_s: 30}
    - api: {call: media_list, on: F, save: device_list}
    - hostStub: {record: [record_reads, list_requests, delete_requests], save: host_log}
```
**Observed:** the item record reads on the host stub (media IDs, once each), the items F deleted, the `media.deleted` notices (once each) and the absence of any delete request to the host match the case: an item gone from the host while the link was down is deleted and announced once (ERRS-C-010.7, `rc-001`, `rc-008`); listed items stay (ERRS-C-010.8, `rc-002`, `rc-006`); a list cut before its end deletes nothing (ERRS-C-010.9, `rc-003`, `rc-007`); an item registered while the listing was held stays (ERRS-C-010.10, `rc-005`); a list over several pages is requested to its last page before the first record read and the first delete, by the request times on the host stub (ERRS-C-104.1, `rc-004`, `rc-011`). Every delete follows a record read of that item answering deleted, even with a complete empty list (`rc-008`); an unlisted item whose read answers live stays in `device_list` with no `media.deleted` (ERRS-C-010.11, `rc-009`); unlisted items answering unreachable, 403 and 404 stay (ERRS-C-010.12, `rc-010`); each unlisted item is read exactly once and listed items, items of another link and items registered after the listing began are not read (ERRS-C-010.13, `rc-011`, `rc-012`, `rc-014`), and a list cut before its end reads none (`rc-013`). The reconciliation starts after the queued cancels and deletes went out (request order on the host stub). Fails today: nothing is reconciled and no record is read, so every case expecting a read or a delete fails; `rc-009` to `rc-011` and `rc-014` also fail a reconciliation that deletes every unlisted item without reading it.

### flow:errs-link-state-at-start
**Criteria:** ERRS-C-011.1, ERRS-C-011.2, ERRS-C-011.3, ERRS-C-011.6, ERRS-C-105.1
**Preconditions:** link-pair with H as the host stub failing every stream open; F stopped with one forwarded job J left `running` on H's side at its last stop; a follower log on F.
**Steps:**
```yaml
- restart: {daemon: F, start: true}
- waitFor: {hostStub: {stream_open_attempts: 4}, within_s: 60}
- api: {call: job_status, on: F, job: J, save: j_while_down}
- hostStub: {streamOpen: ok}
- waitFor: {follower: opened, within_s: 30}
```
**Observed:** followers hear `down` once after the first failed attempt (ERRS-C-011.1) and nothing more during the next three (ERRS-C-011.2); one warn line names H's machine for the first attempt and none for the rest (ERRS-C-011.3); `j_while_down` is the state J was restored with at start, not `reconnecting` (ERRS-C-011.6, compared with the same start on the branch before the refactor); the follower log is exactly `down`, `opened` (ERRS-C-105.1, `errs_link_state/ls-001` to `ls-003`). Fails today: followers hear only `opened`.

### flow:errs-link-state-characterisation
**Criteria:** ERRS-C-011.4, ERRS-C-011.5
**Preconditions:** link-pair with H real; F started with H up, a forwarded job J running, a cancel and a delete queued while the proxy is cut.
**Steps:**
```yaml
- proxy: {cut: true}
- waitFor: {follower: down}
- api: {call: job_status, on: F, job: J, save: j_dropped}
- api: {call: job_cancel, on: F, job: J2}
- api: {call: media_delete, on: F, item: A}
- proxy: {restore: true}
- waitFor: {follower: opened}
- linkRecorder: {read: [cancel_requests, delete_requests]}
```
**Observed:** on the drop followers hear it and `j_dropped` shows `reconnecting` naming H's machine (ERRS-C-011.5, `ls-005`); on the return followers hear `opened`, then the cancel of J2 and then the delete of A reach H, in that order (ERRS-C-011.4, `ls-004`, `ls-006`). Characterisation.

### flow:errs-config-load
**Criteria:** ERRS-C-012.1, ERRS-C-012.2, ERRS-C-012.3, ERRS-C-012.4
**Preconditions:** a data folder with `config.json` at mode 0644 holding the link token `errs-secret-token-7f3a` and a setting with a known value, and a dead save temp file `config.json.<dead pid>.tmp` holding `errs-secret-content-4d8e`; failure injection.
**Steps:**
```yaml
- forEach: {fail: [{chmod: EPERM}, {removeTemp: EACCES}, none]}
  do:
    - failureInjection: {configFs: "$fail"}
    - restart: {daemon: D, start: true}
    - api: {call: settings_read, save: settings}
    - restart: {daemon: D, stop: true}
```
**Observed:** with the tightening failing, D starts, `settings` holds the known value, and one warn line names the config path and `EPERM` (ERRS-C-012.1); with the temp removal failing, the load goes on and one warn line names the temp file's path and `EACCES` (ERRS-C-012.2); with neither failing, no warn line from the config load and the file ends at mode 0600 and the temp file gone (ERRS-C-012.3); no line contains `errs-secret-token-7f3a` or `errs-secret-content-4d8e` (ERRS-C-012.4). Fails today for ERRS-C-012.1 and ERRS-C-012.2.

### flow:errs-config-not-object
**Criteria:** ERRS-C-017.1, ERRS-C-017.2, ERRS-C-017.3, ERRS-C-017.4
**Preconditions:** config text fixture; D stopped; the default settings read once from D started on an empty data folder (`defaults`); log capture.
**Steps:**
```yaml
- forEach: {case: [cr-001, cr-002, cr-003, cr-004, cr-005, cr-006, cr-007, cr-008, cr-009, cr-010, cr-011]}
  do:
    - configText: {write: "$case.input.text", mode: "0644"}
    - restart: {daemon: D, start: true, save: started}
    - api: {call: status, save: status}
    - api: {call: settings_read, save: settings}
    - configText: {read: folder, save: files}
    - restart: {daemon: D, stop: true}
```
**Observed:** in every case D starts and answers its status (`$case.expect.starts`). Where the case expects `reset`: `settings` equal `defaults` (ERRS-C-017.1); exactly one `config.json.broken-<seconds>` file sits beside `config.json` holding the original text byte-for-byte at mode 0600, and `config.json` then holds the defaults (ERRS-C-017.2); one warn line on standard error says the config was reset and names that backup's path, judged with `names: ["config was reset", "<backup path>"]` (ERRS-C-017.3, characterised on `cr-009`, text that is not valid JSON, before and after the refactor). The values `null` (`cr-001`, `cr-002`) and every other value that is not an object, a number, text, `true`, `false`, an empty list and a list (`cr-003` to `cr-008`), are handled alike (ERRS-C-017.4). Controls `cr-010` and `cr-011`: an object is loaded, with no backup and no reset line. Fails today for `cr-001`: `null` passes the parse and the start throws on reading its version, with no backup.

### contract:errs-classifier-drain
**Criteria:** ERRS-C-013.1, ERRS-C-013.2, ERRS-C-013.3, ERRS-C-108.1
**Preconditions:** classifier driver; the shipped classifier model from `turbollm/.nsfw-classifier/`, linked into the worktree from the main checkout where the run is in a worktree (ERRS-SF-11); one test frame.
**Steps:**
```yaml
- classifier: {process: start, write: [{request: 1, load: shipped}, {request: 2, frame: test}], closeInput: true, save: t1}
- classifier: {process: start, closeInput: true, save: t2}
- classifier: {process: start, write: [{request: 1, frame: test}, {request: 2, unknown: true}, {request: 3, load: shipped}], closeInput: true, save: t3}
- classifier: {handler: new, as: A, write: [{request: 1, load: shipped}, {request: 2, frame: test}], save: ta}
- classifier: {handler: new, as: B, write: [{request: 1, frame: test}], save: tb}
```
**Observed:** `t1` has both answers in order, then exit 0 (ERRS-C-013.1, `errs_classifier_transcript/ct-001`; `ct-002`, `ct-003` are the failing controls); `t2` exits 0 with no answer (ERRS-C-013.2, `ct-004`, `ct-005`); `t3` answers the frame `ok: false` with an error and still answers 2 and 3 (ERRS-C-013.3, `ct-006`, `ct-008`); handler A scores the frame while handler B, made in the same test, answers `no model loaded` (ERRS-C-108.1, `ct-007`, `ct-009`). Concurrency: in `t1` the input closes before the load's answer is written. Fails today for ERRS-C-013.1 (the frame's answer is lost) and ERRS-C-108.1 (no handler object).

### inspect:errs-warn-line-sites
**Criteria:** ERRS-C-101.1
**Preconditions:** the test suites written for this feature.
**Steps:** list every in-scope site of the Scope: the reload, the four restore skips (engine failed, not ready in time, different model, engine address unknown) and the restore request (ERRS-C-001), the bus subscriber (ERRS-C-002), the stream's keep-alive and key write (ERRS-C-003), the engine restart (ERRS-C-004), the janitor's unreadable row (ERRS-C-005), the delete flush (ERRS-C-006) and a delete the host refuses (ERRS-C-016), the relay's write, snapshot and hard bound (ERRS-C-007), the import's model read (ERRS-C-008), the first failed stream open (ERRS-C-011), the config tightening and temp removal (ERRS-C-012), and the config reset of a file holding a value that is not an object (ERRS-C-017). For each, find the test that forces the failure and judges the captured log with `errs_warn_lines`.
**Observed:** every site has such a test, each passes with `count: 1` and names containing the component and the error's message or code (`wl-001` to `wl-004` fix the judge), and deleting the site's log call makes its test fail (shown by running each test once with the call removed).

### flow:errs-warn-line-privacy
**Criteria:** ERRS-C-101.2
**Preconditions:** every forcing method above, run with all four planted secrets placed in the inputs its site touches: the token as the link token (also for the refused deletes of ERRS-C-016), grant token and API key; the prompt in the chat, the job and the restore; the contents in the chat file, attachments, the config file, the temp file and the unserialisable event's data; the key in the change keys.
**Steps:**
```yaml
- forEach: {method: "every flow and contract above that forces a failure"}
  do:
    - run: "$method"
    - log: {judge: errs_warn_lines, expect: {forbidden: planted}}
```
**Observed:** no line written during any forcing run, at any source, contains any planted secret (`wl-005`, `wl-006`, `wl-011`, `wl-012`, `wl-017` fix the judge's failing side); identifiers the criteria name (message ID, media ID, machine name, file path) do appear.

### flow:errs-daemon-stderr
**Criteria:** ERRS-W-001.1
**Preconditions:** D started as a separate process with its standard output and standard error captured apart; link-pair with F as a separate process and H stopped.
**Steps:**
```yaml
- restart: {daemon: F, start: true}
- waitFor: {follower: down}
- chatDb: {on: D, write: "ac-002 input"}
- janitor: {on: D, run: once}
- failureInjection: {on: D, configFs: {chmod: EPERM}}
- restart: {daemon: D, stop: true, then: start}
```
**Observed:** F's first failed open line, D's unreadable-row line and D's config line each appear once on that process's standard error at warning level and not on its standard output (`wl-001`, `wl-004` as the failing control). Fails today for the janitor's line, which goes to standard output.

### inspect:errs-one-log-capture
**Criteria:** ERRS-W-001.3
**Preconditions:** the test suites written for this feature, and test-support's shared daemon log capture (TSUP-C-034).
**Steps:** list every place in this feature's tests that captures what the daemon writes; for each, find which capture it uses; search the feature's test code for any other replacement of the console methods or of the output streams' writes; run `flow:errs-config-load` once and read the captured entry of its tightening line.
**Observed:** every daemon line judged by this feature comes from the one shared capture, and no second capture or console or stream patch exists in the feature's tests; the tightening line's entry records its stream as standard error and its level as warning, and the judge reads those two fields, not the text (`wl-004` and `wl-020` are the failing controls for a line on the wrong stream or at the wrong level). Fails if any suite of this feature keeps a capture of its own.
