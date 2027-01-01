# Checks · test support

How every criterion of `common.md` and its file mapping in `web.md` is observed. Each method names the criteria it proves, its preconditions, its steps and what is observed. This feature's "user" is the developer running the tests, so most methods run the test suites, the test support itself, or a scan of the test sources; only TSUP-C-033 and TSUP-C-042 touch production code. Paths are relative to `turbollm/` unless they start with `specs/` or `tools/`.

Pass rules for every method: a criterion passes only when every listed observation holds in one run; a timeout, a missing event, a runner crash or a harness error is a failure, never a skip. A run is never retried (a runner retry option turned on is a failure of the method). Values come from the Values table of `common.md` (`value:<key>`), never from the method.

## Terms of this file

- **Base**: commit `db0ab0873101b3fa13c0c815e43d5fcf81e9c206` on branch `dexter/media-generation-nsfw-blur-web-typescript`, the branch tip before this feature. **Candidate**: the commit QA verifies.
- **Daemon suites**: `npm test` in `turbollm/` (the daemon test runner in its normal configuration: per-file processes, `--test-timeout=60000`). **Web suites**: `npm test` in `turbollm/web/` (`vitest run`, its normal pool and parallelism).
- **Outcome table**: test full name (file plus the names of its enclosing blocks and the test) mapped to `pass`, `fail`, `skip` or `todo`, read from the runner's machine-readable reporter (the daemon runner's TAP or JUnit reporter, the web runner's JSON reporter), never from console text.
- **Media suites**: test and test-support files under `src/media/`, `web/src/media/` and `web/src/test/`, plus `src/chat/chat-import*.test.ts` and `src/chat/chat-routes.import-files.test.ts`.
- **Retired tests**: the tests in `src/chat/chat-import.test.ts` and `src/chat/chat-routes.import-files.test.ts` that build the chat route table by hand, removed under TSUP-C-044. No other test may be retired.
- **Characterisation test**: a test whose file name ends in `.characterisation.test.ts` or `.characterisation.test.tsx`, or whose name starts with `characterisation` or `R<n> characterisation`, added between Base and Candidate.

## Harness

Reused from the parent (`specs/media-generation/validation/checks.md`, Harness): test-backend, comfy-stub, link-pair, contract client, event log, restarts. Added here:

- **suite runner**: runs one suite or one file with its normal command and writes the outcome table plus the exit code; with a test name pattern it also writes which tests the pattern selected.
- **repeat runner**: runs the same command a given number of times on one unchanged checkout, one run after another, recording each run's exit code, retries (0 unless a runner option retried) and outcome table. It is judged by vector judge `tsup_stable_runs`.
- **source scan**: the reference scanners in `tools/reference/` run over test sources: `tsup_fixed_delay.py` (fixed delays used as waits) and `tsup_private_access.py` (private members read through a cast), each with its own vectors fixing pass and fail.
- **history walk**: `git log --reverse Base..Candidate` with each commit's changed files, used to find the commit that added each characterisation test and the change it guards, and renamed tests.
- **outcome compare**: vector judge `tsup_suite_compare` over two outcome tables. **Assertion compare**: vector judge `tsup_assertion_kept` over the assertion statements of each test at Base and at Candidate (each `expect(...)` chain and each `assert.*(...)` call, by test full name).

## Feasibility in the shipped app

Checked at revision 3 against the code each criterion touches, so every check can fail for the reason it names:

- `src/media/test/test-support/test-backend.ts:136-140`: `waitForAccepted(count)` has no deadline today, so flow:tsup-wait-accepted fails on Base.
- `web/src/screens/ChatScreen.streaming.test.tsx` lines 266, 274, 393, 432, 647, 677, 732 and `web/src/lib/use-chat-session.test.tsx` lines 32, 56, 82 await a promise settled by `setTimeout` (0 or 20 ms); neither file imports a test-only helper from the repository today. inspect:tsup-no-fixed-delay reports all ten on Base.
- `src/media/gallery/test/import-archive.test.ts:219-241` (MGGL-C-043.2) stops the daemon after the first `media.added` with nothing holding the import, so the stop can land after the import ends. `src/media/gallery/import/archive-import.ts` gets its parts from `GalleryModule` (`src/media/gallery/gallery-module.ts:60`), which already receives the gallery boot seam (`options.boot`, typed `GalleryBootOptions`, passed through `src/media/media-boot.ts:85`), so a test-only hold can reach the import through the boot seam with a no-op default: the spec's assumption is testable.
- `src/media/test/test-support/media-daemon.ts`: `{ media, ...opts.boot }` lets a `media` key in `boot` replace the seam whole, and `boot` is `Record<string, unknown>`; `forward-restart.ts` `MediaSeam` has no `gallery` or `workflows`; `forward-pair.ts` `restartForwarder` drops F's clock and nsfw seam. The project's type checker is a dependency with a programmatic interface, so a test can type-check a small source text without a deliberately wrong line in the compiled sources.
- `src/media/test/test-support/store-fixture.ts:278` (`rawDb`) and `src/media/nsfw/test/worker-order.test.ts:48` cast to reach `ConversationStore`'s `private db` (`src/chat/db.ts:698`). `store-fixture.ts:253,274` also write through it (setting stored times; gallery RP-14 is out of scope): those writes must stop using the private field too (TSUP-C-030.1), by any route that is not a cast, and are not probes. `storage-probe.ts` does not exist yet. The daemon uses the runtime's built-in SQLite, which can open a file read-only.
- `src/media/test/test-support/store-access.ts:44-59`: each `IngressCaller` replaces `deps.remote` and restores the value it saw, so closing in creation order leaves the ingress patched on Base. `close()` restores the ingress and does not revoke the key; `src/media/gallery/test/transfer.test.ts:121` revokes every remote key through `revokeRemoteKeys`.
- `src/util/atomic-write.ts:10`: `data: string`.
- `src/media/test/test-support/jobs-capture.ts:96-125` patches console methods and both stream writes, so one console line gives two entries on Base; `src/media/nsfw/test/test-support/judge-log.ts` is the separate stream-only capture whose shape (lines with their write time) the spec assumes.
- `web/src/test/mgen-fake-daemon.ts`, `mgch-chat-daemon.ts`, `mggl-gallery-daemon.ts`, `mgch-card-scene.ts`, `mgch-composer-daemon.ts` each stub `fetch`; `mgch-chat-daemon.ts` does not log `/api/v1/status`; `mgch-chat-daemon.ts` (`media_items`) and `mggl-gallery-daemon.ts` (`items`) both answer `GET /api/v1/media/:id`.
- `web/src/main.tsx:33` mounts the only `<Toaster />`; `web/src/media/nsfw/blur-setting.test.tsx:102-108` wraps the app with its own. The app shell is `web/src/App.tsx` and `web/src/components/Shell.tsx`; the toast library renders one notifications region per mounted host, even with no toast showing. `web/playwright.config.ts` serves the real entry point for end-to-end tests.
- `src/chat/chat-import-routes.ts` exists (the route move of gallery RP-13 has landed); `src/chat/chat-import.test.ts:451` and `src/chat/chat-routes.import-files.test.ts:30` call `registerChatRoutes` on a hand-built app. `src/chat/chat-import-routes.characterisation.test.ts` covers part of their answers today (see inspect:tsup-chat-import-over-http).

## Methods

### measure:tsup-daemon-suites-unchanged
**Criteria:** TSUP-C-001.1
**Preconditions:** a clean checkout of Base and of Candidate, dependencies installed from each one's lock file.
**Steps:**
1. Run the daemon suites at Base with the suite runner; keep the outcome table.
2. Run the daemon suites at Candidate; keep the outcome table.
3. Judge the two tables with `tsup_suite_compare`, `retired` set to the retired tests and `renamed` to the renames the history walk shows.
**Observed:** `holds` is true: every test passing at Base passes at Candidate, under its new name if renamed; only retired tests vanish. A test failing at Base is listed in the report, not judged.

### measure:tsup-web-suites-unchanged
**Criteria:** TSUP-C-001.2
**Preconditions:** as measure:tsup-daemon-suites-unchanged.
**Steps:** the same three steps with the web suites.
**Observed:** `holds` is true for the web suites; no web test is retired.

### measure:tsup-characterisation-before-after
**Criteria:** TSUP-C-001.3, TSUP-C-001.4
**Preconditions:** the history walk from Base to Candidate.
**Steps:**
1. List every characterisation test added between Base and Candidate, with the commit that added it.
2. For each, check that the commit adding it changes test files only, and find the first later commit that changes a file the test exercises (the change it guards).
3. Run the characterisation test alone at the commit that added it (before the change) and at Candidate (after every change).
**Observed:** every characterisation test passes at the commit that added it (TSUP-C-001.3) and at Candidate (TSUP-C-001.4). A characterisation test first committed together with, or after, the change it guards fails TSUP-C-001.3. At least these exist: the atomic writer's text bytes (contract:tsup-atomic-bytes), the archive import with no hold (contract:tsup-import-unheld), the caller close (flow:tsup-caller-revoke), the settings refusal shown in the app (flow:tsup-toast-in-app), and the chat import answers (`src/chat/chat-import-routes.characterisation.test.ts`, already at Base, extended before the route-table tests are removed).

### review:tsup-assertions-kept
**Criteria:** TSUP-C-001.5, TSUP-C-002.4
**Preconditions:** the assertion statements of every test in the daemon and web suites at Base and at Candidate, by test full name; the renames from the history walk.
**Steps:**
1. Judge them with `tsup_assertion_kept`, `retired` set to the retired tests.
2. A reviewer reads each lost assertion with the Base and Candidate versions of its test side by side.
3. For the three formerly flaky tests (every test in `web/src/screens/ChatScreen.streaming.test.tsx` and `web/src/lib/use-chat-session.test.tsx`, and MGGL-C-043.2), list every assertion at Base and point to it at Candidate.
**Observed:** every lost assertion has a replacement in the same test that asserts the same value or a stricter one (for example the same `expect` moved inside a `waitFor` or after an awaited event, or `toBe(1)` for a former `toBeGreaterThan(0)`); none is dropped, loosened (a wider matcher, a smaller count, an added `.skip`, `.todo` or condition around it) or moved to another test (TSUP-C-001.5). For the three formerly flaky tests every Base assertion is present at Candidate (TSUP-C-002.4); added control assertions are allowed. The reviewer's table (test, assertion at Base, assertion at Candidate, verdict) is the evidence.

### inspect:tsup-production-scope
**Criteria:** TSUP-C-001.6
**Preconditions:** `git diff --name-only Base..Candidate` from the repository root.
**Steps:**
1. Judge the changed paths with `tsup_production_scope`.
2. Read the diff of each allowed production file.
**Observed:** `within_scope` is true. In `src/util/atomic-write.ts` only the writer's input type and the write of bytes change. In `web/src/App.tsx` or `web/src/components/Shell.tsx` only the toast host's mount is added, and in `web/src/main.tsx` only its removal. In `archive-import.ts`, `gallery-module.ts` and `media-boot.ts` only an optional hold option is added and passed through; with no hold given the import path runs the same statements in the same order as at Base (the default is a no-op, not a different branch of the import).

### measure:tsup-stable-runs
**Criteria:** TSUP-C-002.1, TSUP-C-002.2, TSUP-C-002.3
**Preconditions:** a clean checkout of Candidate on a developer machine of the project's usual class, nothing else running the suites.
**Steps:**
1. With the repeat runner, run `npx vitest run src/screens/ChatScreen.streaming.test.tsx` in `turbollm/web/` `value:tsup.stable_runs` times; expected tests: every test of the file at Base.
2. The same for `src/lib/use-chat-session.test.tsx`.
3. With the repeat runner, run the daemon runner's normal command on `src/media/gallery/test/import-archive.test.ts` with the name pattern `MGGL-C-043.2` `value:tsup.stable_runs` times; expected test: MGGL-C-043.2.
4. Judge each series with `tsup_stable_runs`.
**Observed:** each series is `stable` with `clean_runs` equal to `value:tsup.stable_runs` and no unclean run: the runner exits 0 every time, retries nothing, runs every expected test and passes it (TSUP-C-002.1, TSUP-C-002.2, TSUP-C-002.3). A pattern selecting nothing, a skipped test, a timeout or a hang killed by the runner's file timeout ends the series. Control, reported but not required: the same series at Base, to show how often the file failed before.

### flow:tsup-wait-accepted
**Criteria:** TSUP-C-010.1, TSUP-C-010.2, TSUP-C-010.3
**Preconditions:** a test-backend on its own (no daemon needed) whose accepted jobs the test drives by handing jobs to it directly; the runner's timer mock for the deadline cases.
**Steps:**
1. Positive: call `waitForAccepted(2)`; hand it two jobs; await the wait.
2. Already met: hand it one job; call `waitForAccepted(1)`.
3. Concurrent: call `waitForAccepted(1)` and `waitForAccepted(3)` together; hand it one job; then two more.
4. Deadline: with the timer mock, call `waitForAccepted(2, 500)`; hand it one job; advance 499 ms, then 1 ms more.
5. Default: with the timer mock, call `waitForAccepted(1)` with no deadline and hand it nothing; advance `value:tsup.wait.default_deadline_ms` minus 1 ms, then 1 ms more.
**Observed:** step 1 resolves once the second job is accepted and not before (TSUP-C-010.1). Step 2 resolves at once. Step 3: the first wait resolves after one job while the second stays pending, and the second resolves after the third job. Step 4: still pending at 499 ms; at 500 ms it rejects with a message that names the test backend and states "1 of 2" accepted jobs (TSUP-C-010.2). Step 5: pending one millisecond before `value:tsup.wait.default_deadline_ms`, rejected at it with "0 of 1" (TSUP-C-010.3); with step 4 this shows a caller's deadline overrides the default. No step leaves a timer pending after it settles (the timer mock reports none).

### inspect:tsup-wait-deadlines
**Criteria:** TSUP-C-010.4
**Preconditions:** the Candidate sources of `src/media/test/test-support/` and `web/src/test/`.
**Steps:**
1. List every wait in those folders: each exported function or method that returns a promise settling on a condition of the system under test (an event, a request, a count, a render, a hold being reached), each promise whose resolver is stored for later (waiter lists, begin and finish pairs) and that a test awaits, and each polling loop that awaits a turn. Awaiting the end of an operation the helper itself started (a server listen or close, one request with its own abort deadline) is not a condition wait; a hold that the system under test waits on and the test releases is not a wait of the test.
2. For each wait, read its deadline: a parameter with a default, a fixed constant, or the deadline of the condition wait it delegates to (`EventLog.waitFor`, `eventually`, `waitUntil`, the web runner's `waitFor` with its timeout).
3. For each, point to one test-support check that the wait rejects at its deadline with a message naming what it waited for (flow:tsup-wait-accepted for the test backend).
**Observed:** no wait lacks a deadline. On Base these are known to lack one and must have one at Candidate: `test-backend.ts` `waitForAccepted`; `gpu-guard-double.ts` `unloadBegun` and `unloadEnds`; `progress-frames.ts` `pulled`. The rejection message of each names what was awaited.

### inspect:tsup-no-fixed-delay
**Criteria:** TSUP-C-011.1, TSUP-C-011.2
**Preconditions:** the Candidate sources of `web/src/screens/ChatScreen.streaming.test.tsx` and `web/src/lib/use-chat-session.test.tsx`, and of every test-only module from the repository they import (directly or through other test-only modules).
**Steps:**
1. Run `tsup_fixed_delay` on each file.
2. Run it on the same two files at Base (control).
**Observed:** no fixed delay in the streaming file or its test-only imports (TSUP-C-011.1), none in the session hook file or its test-only imports (TSUP-C-011.2). The control at Base reports the ten known delays, so the scan can fail. Waits left in the files are condition waits or a controlled clock being advanced. A fixed delay of zero counts: it waits on timing, not on the effect.

### flow:tsup-stop-mid-import-order
**Criteria:** TSUP-C-012.1
**Preconditions:** MGGL-C-043.2 as written at Candidate: a daemon booted with a test-backend and the import hold on its gallery boot seam; an archive of 200 media entries; an ordered record in the test of: hold reached, stop begun, hold released, import answer settled.
**Steps:**
1. Start the import of the archive.
2. Wait for the hold to be reached (the first item registered, `media.added` received) with a deadline.
3. Assert the import has not answered; begin the daemon stop.
4. Release the hold once the stop has begun; await the import answer (an answer or a connection error) with a deadline.
5. Restart and run the MGGL-C-043.2 assertions as before.
**Observed:** in every run the record reads: hold reached, stop begun, hold released, import answer settled; the import was unfinished when the stop began (the control assertion fails otherwise); the import answer settles within its deadline, so the test never hangs on a held import; the MGGL-C-043.2 assertions hold. Negative control (run once by the test author, not on every run): with the hold released before the stop begins and the import awaited, the control assertion fails, showing it can fail.

### contract:tsup-import-unheld
**Criteria:** TSUP-C-012.2
**Preconditions:** a characterisation test committed before the hold is added: a daemon booted without any hold importing the gallery fixture `export-three.turbollm-chat.zip` as the owner.
**Steps:**
1. Import the archive; read the answer.
2. Read the new chat (messages, media parts), the media list of that chat, the stored files and the import temp folder.
3. Boundary: import the same archive with "Import without media".
**Observed:** the answer status and body (`id` present, `skipped` 0), the chat's messages and parts, three listed items with the fixture's bytes, nothing left in the import temp folder, and one import log line are the same at the commit that adds the test and at Candidate (the characterisation passes both, measure:tsup-characterisation-before-after). Step 3 gives the same answer and stored result at both commits.

### inspect:tsup-one-boot-seam
**Criteria:** TSUP-C-020.1
**Preconditions:** the Candidate sources of `media-daemon.ts`, `forward-restart.ts`, `forward-pair.ts`, and every other module under `src/media/` test folders that boots or restarts a daemon.
**Steps:**
1. Find the boot seam type and the builder that turns it into the daemon's boot options.
2. Find every place that builds the daemon's `media` boot options or calls the daemon's boot.
**Observed:** one exported seam type and one builder; `bootMediaDaemon`, `restartMediaDaemon`, `bootOnDataDir` and `restartForwarder` all go through that builder; no other module assembles a `media` boot option by hand (`MediaSeam` as a second shape is gone).

### flow:tsup-restart-keeps-seams
**Criteria:** TSUP-C-020.2, TSUP-C-020.4
**Preconditions:** a media test daemon booted with: a test-backend instance; platform `android`; a gallery seam with its own manual clock; a test workflow for text to image that resolves a field to a value the built-in workflow does not use; one other boot option whose effect is observable (the gateway seam the held-text tests use, recording its calls).
**Steps:**
1. Restart the daemon with the restart helper, passing no seam again.
2. Submit a text to image job; wait for its end.
3. Ask for a download address of the job's item; read its expiry; advance the gallery clock past it; use the address.
4. Read the status and make one call that reaches the gateway seam.
**Observed:** the restarted daemon's job is accepted by the same test-backend instance (its accepted list grows); its record names the test workflow and the resolved value (workflows seam, TSUP-C-020.2); the address's expiry follows the gallery's manual clock and the address is refused once that clock passes it, not after real time (gallery seam, TSUP-C-020.2); the status shows the android platform's behaviour and the gateway seam records the call (TSUP-C-020.4). Negative control at Base: the restart loses the gallery and workflows seams.

### flow:tsup-forwarder-restart-keeps-seams
**Criteria:** TSUP-C-020.3
**Preconditions:** a link pair whose forwarding device F was booted with its own manual clock and the fake classifier as its nsfw runtime.
**Steps:**
1. Restart F with `restartForwarder`.
2. On F, start a timer-driven effect of the media module (a forwarded job's wait) and advance F's manual clock past it.
3. On F, have the fake classifier asked to judge (a forwarded item judged on F, or F's classifier state read).
**Observed:** the effect fires when F's manual clock is advanced and not with real time; the fake classifier records a load and a scored frame after the restart, and F's classifier state reads as the fake classifier's, not unavailable. Negative control at Base: after `restartForwarder` F's classifier state is unavailable.

### contract:tsup-boot-options-typed
**Criteria:** TSUP-C-021.1
**Preconditions:** a daemon test under `src/media/test/` that type-checks small source texts with the project's type checker (its programmatic interface, the settings of `tsconfig.json`) against the real `media-daemon.ts`, so no deliberately wrong line lives in the compiled sources.
**Steps:**
1. Check a text that calls `bootMediaDaemon` with a correct boot option.
2. Check a text with a misspelt boot option key (`gatway`).
3. Check a text with a known boot option of the wrong shape.
4. Check a text that passes a `media` key inside the other boot options.
**Observed:** step 1 has no diagnostics; step 2 has an error naming `gatway`; step 3 an error on that option; step 4 an error, unless the builder merges such a key into the seam instead of replacing it (then flow:tsup-boot-options-reach shows the seam kept and step 4 is not required). Control at Base: step 2 has no diagnostics (the option is `Record<string, unknown>`), so the check can fail.

### flow:tsup-boot-options-reach
**Criteria:** TSUP-C-021.2
**Preconditions:** a media test daemon booted with a test-backend in the media seam and, in the same call, the gateway boot option (recording its calls) and the gallery seam's manual clock.
**Steps:**
1. Submit a text to image job; wait for its end.
2. Make one call that reaches the gateway seam.
3. Ask for a download address and read its expiry.
**Observed:** the job is accepted by the given test-backend (media seam kept), the gateway records the call (other boot option kept), the expiry follows the manual clock. Both reach the daemon in one boot; neither replaced the other.

### flow:tsup-gpu-rig-injection
**Criteria:** TSUP-C-022.1, TSUP-C-022.2, TSUP-C-022.3
**Preconditions:** two stand-in engines constructed by the test, each with its own script (one answering embeddings and recording requests, one the default), in the same test process.
**Steps:**
1. Boot a GPU rig with the first engine and a gateway boot option (recording its calls).
2. Load a model and send one request that reaches the engine and one that reaches the gateway seam.
3. Boot a second GPU rig with the second engine while the first is running; send one request to it.
**Observed:** the first engine instance records the first rig's model start and request (TSUP-C-022.1); the gateway records its call (TSUP-C-022.2); each engine answers by its own script while both run, so neither script was replaced on disk by the other (TSUP-C-022.3, concurrent case). Negative control at Base: `GpuRig.boot` takes no engine and no boot options.

### inspect:tsup-gpu-rig-no-copies
**Criteria:** TSUP-C-022.3, TSUP-C-022.4
**Preconditions:** the Candidate sources of `src/media/test/test-support/gpu-rig.ts`, `gpu-stand-in.ts`, `src/media/api/test/test-support/held-rig.ts`, `held-engine.ts`.
**Steps:**
1. Read the stand-in engine's constructor and every write to its script path in the repository's test sources.
2. Read `held-rig.ts` and `held-engine.ts` for engine configuration and library mocking.
**Observed:** the stand-in engine takes its script as a constructor argument and writes it once while constructing; no other helper writes to a stand-in's script file (TSUP-C-022.3). `held-rig.ts` boots through `GpuRig` and holds no engine configuration, library mock or module mock of its own; `held-engine.ts` builds a stand-in engine with its script instead of overwriting a file (TSUP-C-022.4).

### inspect:tsup-no-private-reads
**Criteria:** TSUP-C-030.1
**Preconditions:** the Candidate sources of the media suites and of the three formerly flaky test files.
**Steps:**
1. List every `as unknown as` and `as any` cast in those files with the production type of the object cast.
2. For each production class involved, list its members declared `private`, `protected` or `#`.
3. Run `tsup_private_access` on each file with those members.
4. Control: run it at Base on `store-fixture.ts` and `worker-order.test.ts` with `ConversationStore`'s private members.
**Observed:** no finding at Candidate, including the stored-time writes of `store-fixture.ts`; the control reports `rawDb` and `storedVerdict`, so the scan can fail.

### inspect:tsup-one-storage-probe
**Criteria:** TSUP-C-030.2
**Preconditions:** the Candidate sources of the media suites.
**Steps:**
1. Find every place a test or helper reads stored rows: SQL text run through any handle, or a database file opened.
2. Find where the data folder's database file is opened.
**Observed:** every stored-row read goes through `src/media/test/test-support/storage-probe.ts`; it is the only test-only module that opens `turbollm.db` for reading; no test reads rows through the daemon's own handle (`deps.db.handle` or a store's private handle).

### flow:tsup-storage-probe-read-only
**Criteria:** TSUP-C-030.3
**Preconditions:** a media test daemon with one finished test-backend job.
**Steps:**
1. Open the storage probe on the daemon's data folder; read the job's media item row.
2. Through the probe, try an `UPDATE` of that row and an `INSERT` into the same table.
3. Read the row again through the contract client.
4. Concurrent: with a second job running, read through the probe again.
**Observed:** step 1 returns the row the contract client reports; step 2 is refused with a read-only error for both statements; step 3 shows the row unchanged; step 4's read succeeds while the daemon writes.

### flow:tsup-ingress-callers
**Criteria:** TSUP-C-031.1, TSUP-C-031.2, TSUP-C-031.3
**Preconditions:** a media test daemon; the test records the daemon's remote ingress value before the first caller and counts each replacement and restore of it (a recording property on the daemon's dependencies). Vectors `tsup_ingress` in-001 to in-005 fix the expected counts.
**Steps:**
1. Creation order: open callers A and B; each makes one authenticated remote call; close A, then B; tear down.
2. Reverse order: the same on a fresh daemon, closing B, then A.
3. Interleaved: open A and B, close A, open C, close C, close B; tear down.
4. In step 1, after closing A and before teardown, B makes one authenticated call.
**Observed:** after teardown the daemon's remote ingress is the very value recorded before the first caller, in step 1 (TSUP-C-031.1) and step 2 (TSUP-C-031.2); in each of steps 1 to 3 the ingress is replaced exactly once and restored exactly once, however many callers were opened (TSUP-C-031.3); step 4's call authenticates. Negative control at Base: step 1 leaves the ingress patched.

### flow:tsup-caller-revoke
**Criteria:** TSUP-C-032.1, TSUP-C-032.2, TSUP-C-032.3
**Preconditions:** a media test daemon with callers A and B open, each with media read capability, one media item stored. Vectors `tsup_ingress` in-006 to in-008.
**Steps:**
1. Revoke A's credential through A.
2. A reads the item; B reads the item; list the daemon's remote keys.
3. Repeat on a fresh daemon with B revoked instead, A reading.
4. Characterisation, committed before the change: open A, close A, list the daemon's remote keys.
**Observed:** A's read is refused as unauthenticated (TSUP-C-032.1); B's read is answered with the item (TSUP-C-032.2); exactly A's key is gone from the key list and B's remains; the same holds with the roles swapped. After close the caller's key is still in the key list, at Base and at Candidate (TSUP-C-032.3). What a closed caller's later requests get is not specified and not checked; the ingress across close is governed by TSUP-C-031.

### contract:tsup-atomic-bytes
**Criteria:** TSUP-C-033.1, TSUP-C-033.2
**Preconditions:** a temporary folder. A characterisation test committed before the change writes text through the writer.
**Steps:**
1. Bytes: write each of these and read the file back: empty bytes; the bytes `ff fe 00 80` (not valid text); 1 MiB of seeded pseudo-random bytes; bytes over an existing file.
2. Text (characterisation): write each of these and read the file's bytes: empty text; ASCII text; text with multi-byte characters (`zoë 日本 🙂`); a text over an existing file; a text with `mode` 0o600 on a new file.
3. Interruption: make the rename fail (the target is a folder); write bytes.
**Observed:** each byte file reads back identical to what was written, length and SHA-256 (TSUP-C-033.1). Each text file's bytes are its UTF-8 encoding and the same at the commit adding the characterisation and at Candidate, mode included (TSUP-C-033.2). Step 3 throws, leaves no temp file and leaves the target unchanged, as it does with text.

### inspect:tsup-fake-model-bytes
**Criteria:** TSUP-C-033.3
**Preconditions:** the Candidate sources of the nsfw-blur test install (the fake classifier install under `src/media/nsfw/test/`), and one install run.
**Steps:**
1. Read how the fake model file is written.
2. Run the install; hash the written model file.
**Observed:** the fake model is written with `writeFileAtomicSync` given bytes (not text encoded from bytes, not a raw file write); the file's SHA-256 equals the checksum the install manifest lists for it.

### flow:tsup-log-capture
**Criteria:** TSUP-C-034.1, TSUP-C-034.2, TSUP-C-034.3, TSUP-C-034.4, TSUP-C-034.5
**Preconditions:** `captureDaemonLog` at Candidate; the process's console methods and both stream write functions recorded before capturing; each stream's write wrapped below the capture by a recorder, so what reaches the real output is seen. Vectors `tsup_log_capture` lc-001 to lc-007 fix the entries and the pass-through.
**Steps:**
1. Capture; make each vector's writes (console calls with each method, direct writes to each stream, a write without a line end); read the entries and the recorder.
2. Note the time just before and just after each write.
3. Restore; compare the console methods and stream writes with the recorded ones; make one more console call.
4. A daemon writes one known log line while captured (a test-backend job's summary line).
**Observed:** each console call is exactly one entry (TSUP-C-034.1) and each direct write exactly one entry (TSUP-C-034.2), with the texts of the vectors; each entry's write time lies between the times noted before and after its write (TSUP-C-034.3); the recorder sees every chunk the vectors list, byte for byte, in order (TSUP-C-034.4); after restore every console method and stream write is the very function recorded before, and the extra call adds no entry (TSUP-C-034.5). Step 4 gives one entry for the daemon's line. Negative control at Base: lc-001 gives two entries.

### inspect:tsup-one-log-capture
**Criteria:** TSUP-C-034.6
**Preconditions:** the Candidate sources of every test and test-support file under `src/`.
**Steps:**
1. Find every assignment to a console method or to a stream's `write`.
2. Find every import of `judge-log`.
**Observed:** `src/media/nsfw/test/test-support/judge-log.ts` no longer exists and nothing imports it; the only module patching console methods or stream writes for log capture is `jobs-capture.ts`; the nsfw-blur suites (`src/media/nsfw/test/`) take their log lines from `captureDaemonLog`.

### flow:tsup-one-route-table
**Criteria:** TSUP-C-040.1, TSUP-C-040.2, TSUP-C-040.3, TSUP-C-040.4
**Preconditions:** a web test with the global `fetch` behind a recording property, so each replacement is counted; the fake daemon layers of generation, chat, gallery, cards and composer.
**Steps:**
1. Install all five layers; then add a per-test route and a hold on the status read.
2. Fresh test: add the per-test route and the hold first, then install the five layers.
3. In each, the page code sends one request per layer's route, one to the per-test route, and one status read; release the hold.
4. Read the request log.
**Observed:** `fetch` is replaced once in each test, whatever the order (TSUP-C-040.1); in both orders the per-test route answers its request and the hold holds the status read until released (TSUP-C-040.2); the status read is in the one request log (TSUP-C-040.3); each request appears in the log exactly once, with method and path, and no second log holds any of them (TSUP-C-040.4). Negative control at Base: a front installed before the gallery daemon is bypassed, and the status read is missing from the chat layer's log.

### inspect:tsup-fetch-replaced-once
**Criteria:** TSUP-C-040.1
**Preconditions:** the Candidate sources of `web/src/test/` and `web/src/media/`.
**Steps:** find every replacement of the global `fetch` (`stubGlobal('fetch'`, assignments to `globalThis.fetch` or `window.fetch`, spies on it).
**Observed:** exactly one, in the fake daemon's route table module; every layer and per-test front (including the status hold of `web/src/media/nsfw/blur-surfaces.test.tsx`) registers on the table instead.

### flow:tsup-one-media-store
**Criteria:** TSUP-C-041.1, TSUP-C-041.2
**Preconditions:** the web fake daemon with the gallery's item store; the chat scenes `chatWithMedia` (`mggl-scenes.ts`) and `chatWithResults` (`mgnb-scene.ts`).
**Steps:**
1. Seed two items through the gallery's item store; read each by ID over the fake daemon.
2. Seed a chat with media through each scene; read each media part's item by ID; read the chat's messages.
3. Change an item's record in the gallery store (for example its verdict); read it by ID again.
**Observed:** each read is answered from the gallery store's record, and after step 3 the read shows the change, which a second store would not (TSUP-C-041.1); every media part of the seeded chats carries the job ID that the item's record reads (TSUP-C-041.2). Negative control at Base: `chatWithMedia` gives the part a job ID unlike the record's.

### inspect:tsup-one-media-store
**Criteria:** TSUP-C-041.1
**Preconditions:** the Candidate sources of `web/src/test/`.
**Steps:** find every fake route answering `GET /api/v1/media/:id` and every fake collection of media items.
**Observed:** one route and one collection, both the gallery's item store; `mgch-chat-daemon.ts` keeps no `media_items` and seeds media into the gallery store.

### flow:tsup-toast-in-app
**Criteria:** TSUP-C-042.1
**Preconditions:** the MGNB-C-002.4 scene (remote browser, credential without config write, blur setting off) rendered through the app harness with no toast host of the test's own. A characterisation of the refusal (with the test's own host) is committed before the change.
**Steps:**
1. Toggle the blur switch.
2. Wait for the settings write to be answered.
**Observed:** the refusal message (the forbidden text MGNB-C-002.4 shows) is shown once in the document, the switch stays off and the fake daemon's setting is unchanged. Negative control at Base: the same render without a test host shows no refusal.

### flow:tsup-toast-running-app
**Criteria:** TSUP-C-042.2
**Preconditions:** the web app served by the end-to-end configuration (`web/playwright.config.ts`, the real entry point `web/src/main.tsx`); the daemon answers the page needs supplied by the end-to-end fixtures, and the media settings write answered by browser request interception with the refusal of MGNB-C-002.4.
**Steps:**
1. Open the app; count the toast hosts' notification regions on the chat screen, then on Settings.
2. On Settings > Media generation toggle the blur switch.
3. Count the toasts shown.
**Observed:** exactly one notification region on each screen; exactly one toast with the refusal text after the one refused write, not two as a second host would show. Negative control: the end-to-end test fails on a build where both the entry point and the shell mount a host.

### inspect:tsup-no-test-toast-host
**Criteria:** TSUP-C-042.3
**Preconditions:** the Candidate sources of `web/src/` test files and test harnesses.
**Steps:** find every test or harness that renders `App` (directly or through `mgen-app.tsx`, `mggl-app.tsx`, `mgch-chat-app.tsx`) and every `Toaster` mount in test code.
**Observed:** none of them mounts a `Toaster` around or beside `App`; the `withToaster` wrapper of `blur-setting.test.tsx` is gone. Tests that render a single component without the shell (for example the routines and code composer tests) may keep their own host.

### inspect:tsup-gallery-daemon-split
**Criteria:** TSUP-C-043.1, TSUP-C-043.2
**Preconditions:** the Base and Candidate sources of `web/src/test/` and every gallery web test file.
**Steps:**
1. List the import of the gallery fake daemon in each gallery web test file at Base and at Candidate, with the name and parameters of `installGalleryDaemon`.
2. List the modules behind `installGalleryDaemon` and what each holds.
**Observed:** every gallery web test imports `installGalleryDaemon` from `web/src/test/mggl-gallery-daemon.ts` as at Base, calls it with the same arguments, and imports none of the split modules directly (TSUP-C-043.1). Four separate modules hold the item store, the gallery routes, the transfer routes (addresses, export plans, import queue) and the fake upload transport (the fake `XMLHttpRequest`); the store module registers no route, the route modules hold no item collection of their own, and the transport module holds neither (TSUP-C-043.2). The web type check passes.

### inspect:tsup-chat-import-over-http
**Criteria:** TSUP-C-044.1, TSUP-C-044.2
**Preconditions:** the Base and Candidate sources of `src/chat/chat-import.test.ts`, `src/chat/chat-routes.import-files.test.ts` and `src/chat/chat-import-routes.characterisation.test.ts`.
**Steps:**
1. Find every call of `registerChatRoutes`, of the import route registration, or of a hand-built app in chat import tests at Candidate.
2. List the answers the retired route-table tests checked at Base and find, for each, an assertion of the characterisation test on a booted daemon over HTTP.
3. Run the characterisation test at Candidate.
**Observed:** no chat import test builds a route table by hand (TSUP-C-044.1); the pure-function tests of `chat-import.test.ts` may stay. The characterisation test passes over HTTP on a booted daemon and has an assertion for each answer the retired tests checked (TSUP-C-044.2): an export with tool calls imports with status 201, the tool call's `id`, `name`, `args` and `result` kept and its `files` and `outputs` left out; entries that are not objects (`null`, a number, an array) are skipped; no stored message names the other chat's file; a voice-only user message gets its transcript as its text and keeps the transcript; a user message with text and a transcript keeps both; an assistant reply keeps its text and has no transcript; an assistant entry's transcript is ignored; a transcript that is not a string (a number, an object) is ignored. At Base the characterisation covers only the voice-only message, the left-out `files` and `outputs`, the kept `name` and one non-object entry (a string), so the inspection fails there.
