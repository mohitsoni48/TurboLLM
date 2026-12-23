# Test support · common

TurboLLM's tests for media generation, and a few chat tests next to them, rely on shared test support: fake daemons for the web pages, boot and restart helpers for the daemon, log capture, storage probes and credential helpers. Some of this support waits without a deadline, assembles the same boot seam three different ways, reaches into a private member, records a log line twice, or keeps the same fake state in two places. Three tests flake: the chat screen streaming tests, the chat session hook tests, and the gallery's stop-mid-import test (MGGL-C-043.2), which races the daemon's stop against the import. This feature makes the test support reliable and maintainable so that tests fail for a reason, never hang, and pass every time when the code is right. Users of TurboLLM see no change: production behaviour stays the same, and the only production code touched is a wider input type for the atomic file writer and where the toast host is mounted.

Scope: the owner-accepted refactor proposals in `REFACTOR-PROPOSALS.md`, cited by section and line because proposal numbers repeat across sections: nsfw-blur section RP-30, RP-31, RP-32 (web tests) and RP-10, RP-11, RP-12, RP-13 (daemon tests), lines 1073-1132; api section MGAP-RP-11 to MGAP-RP-15, lines 1314-1353; gallery section RP-13 (line 800), RP-15 (line 820) and RP-17 (line 841). The known flaky tests: the chat screen streaming tests, the chat session hook tests, and MGGL-C-043.2 (import archive, stop mid-import). Characterisation tests of current behaviour written before each change. Target web-typescript only (the desktop daemon and the web client), on branch `dexter/media-generation-nsfw-blur-web-typescript`, which holds every media-generation part; no merge to main.

Not in scope: any change to what TurboLLM does for its users (screens, HTTP answers, stored data, logs), apart from the two production changes named in TSUP-C-033 and TSUP-C-042, which keep observable behaviour the same; every other proposal in `REFACTOR-PROPOSALS.md`, in particular gallery RP-14 (an injected clock for a chat's updated time), RP-16 (chat import error and navigation), RP-18 (splitting the chat routes file) and the production refactors of the api and nsfw-blur sections; flaky tests other than the three named; the Android client and the phone's daemon; continuous-integration configuration, test runner upgrades and retry-on-failure settings (a retry hides a flake, it does not fix it); test coverage targets; new product behaviour tests.

Owns: the rules every test-support helper of the media-generation suites and of the three named flaky tests must follow (deadlines on waits, one boot seam, no private-member access, one fake daemon route table, one fake media store, one log capture, one ingress patch per daemon), and the stability bar of the three named flaky tests. It cites and does not restate: the behaviour each existing test checks (media-generation and its sub-features: api, chat, gallery, nsfw-blur, workflows; the chat screen), in particular MGGL-C-043 (an import interrupted by a stop leaves nothing behind), MGNB-C-002.4 (a refused settings write is shown), MGNB-C-014.1, MGGL-C-105 and MGAP-C-091 (log line counts).

Approved by: (pending owner review)

Platforms in scope: web-typescript (the desktop daemon and its web client). The mapping of each rule onto the files of this target is in `web.md`.

## Terms

- **Production behaviour**: everything a user or an external caller of TurboLLM can observe: pages, HTTP answers, stored data, files, log lines.
- **Test support**: helper code used only by tests (fake daemons, boot and restart helpers, rigs, probes, captures, scenes).
- **Boot seam**: the set of test-only options a test daemon is booted with (media backends, clock, platform, gallery, workflows, nsfw, gateway and any other boot option).
- **Deterministic wait**: a wait that ends on an observable condition (an event, a request, a count, a rendered element) and fails at a deadline with a message naming what it waited for. A fixed delay is not a deterministic wait.
- **Flaky test**: a test whose result changes between runs of the same code.
- **Consecutive clean runs**: repeated runs of a test file on unchanged code, in the suite's normal runner configuration (including its usual parallelism), each passing, with no retry.

## Values

Feature-local values, cited as `value:<key>`. Each marked `Assumption:` was not set by the owner.

| Key | Value | Note |
|---|---|---|
| `value:tsup.stable_runs` | 20 | Assumption: consecutive clean runs each formerly flaky test must pass |
| `value:tsup.wait.default_deadline_ms` | 15000 | From MGAP-RP-11; the same order as the existing harness waits |

## Product requirements

The "user" of this feature is the developer or agent running the tests; TurboLLM's own users see no change.

- **TSUP-C-001** Production behaviour does not change. Given the daemon and web suites that pass on the branch before this feature, When the refactor is complete, Then the same suites pass, every characterisation test written before a change passes both before and after it, and no product test had an assertion removed or weakened.
- **TSUP-C-002** Each named flaky test is stable. Given unchanged production code, When the chat screen streaming test file, the chat session hook test file, and MGGL-C-043.2 are each run `value:tsup.stable_runs` consecutive times, Then every run passes, without a retry and with the same assertions as before.

## Engineering requirements

- **TSUP-C-010** Engineering. Serves: TSUP-C-002. Every harness wait is a deterministic wait with a deadline. Given a test-support wait (for example the test backend's wait for accepted jobs), When the condition is met before the deadline, Then the wait resolves; When it is not met by the deadline (default `value:tsup.wait.default_deadline_ms`, overridable per call), Then the wait fails with a message naming what it waited for and how far it got, and the test file never hangs.
- **TSUP-C-011** Engineering. Serves: TSUP-C-002. The named flaky tests wait on conditions, not on time. Given the chat screen streaming tests and the chat session hook tests, When a test waits for a stream chunk, a release, a refusal or a re-render to take effect, Then it waits on the observable effect (or advances a controlled clock), and no fixed delay is used as a wait.
- **TSUP-C-012** Engineering. Serves: TSUP-C-002, TSUP-C-001. The stop-mid-import test controls the order of stop and import. Given MGGL-C-043.2, When the test stops the daemon mid-import, Then the import is held after its first item is registered until the stop has begun, so in every run the stop starts while the import is unfinished; and with no hold supplied the import runs exactly as before.
- **TSUP-C-020** Engineering. Serves: TSUP-C-001, TSUP-C-002. One boot seam. Given any media test daemon boot, restart, or link-pair restart, When it is built, Then one boot seam type and one builder are used for all three, and a restart keeps every seam the first boot had (backends, clock, platform, gallery, workflows, nsfw, other boot options).
- **TSUP-C-021** Engineering. Serves: TSUP-C-001. Boot options are checked. Given a test passes boot options to the media test daemon, When an option key is misspelt or of the wrong shape, Then the type check fails, and an option passed alongside the media seam never replaces the media seam whole.
- **TSUP-C-022** Engineering. Serves: TSUP-C-001. The GPU rig takes its engine and boot options. Given a test needs an engine that records requests or a gateway boot option, When it boots the GPU rig, Then it can pass the stand-in engine and boot options in, the stand-in engine takes its script at construction, and the held-request rig wraps the GPU rig instead of repeating its engine configuration and library mock.
- **TSUP-C-030** Engineering. Serves: TSUP-C-001. No test reaches a private member. Given a test that probes stored data, When it reads storage, Then it uses one shared read-only storage probe that opens the data folder's database file, and no test or helper reads a private field of a production object through a type cast.
- **TSUP-C-031** Engineering. Serves: TSUP-C-001. One ingress patch per daemon. Given a test opens one or more remote-access callers on a daemon, When the callers are created and closed in any order, Then the daemon's remote ingress is patched once and restored once at teardown, and callers only mint and use keys on it.
- **TSUP-C-032** Engineering. Serves: TSUP-C-001. A caller can revoke only its own key. Given two remote-access callers on one daemon, When one caller revokes its credential, Then only that caller's key is removed and the other caller still authenticates; closing a caller keeps its current behaviour.
- **TSUP-C-033** Engineering. Serves: TSUP-C-001. The atomic file writer takes bytes as well as text. Given a whole-file write through the sanctioned atomic writer, When it is given bytes, Then the file holds exactly those bytes; When it is given text, Then the file is the same as before this change.
- **TSUP-C-034** Engineering. Serves: TSUP-C-001. One daemon log capture records each log line once. Given a test captures the daemon log, When the daemon writes one line through the console or one direct write to an output stream, Then the capture holds exactly one entry for it, with its write time, passes the write through unchanged, and restoring the capture puts every patched output back. Every suite, including the nsfw-blur suites, uses this one capture.
- **TSUP-C-040** Engineering. Serves: TSUP-C-001, TSUP-C-002. One web fake daemon. Given a web test of media generation, When it installs fake daemon routes (generation, chat, gallery, cards, composer) or adds a route or a hold of its own, Then all of them register on one route table with one request log, in any order, and every handled request, including the status read, appears in that log once.
- **TSUP-C-041** Engineering. Serves: TSUP-C-001. One fake media store. Given web tests that seed media, When a media item is read by ID or seeded into a chat, Then the gallery's fake item store is the only store that answers it, and a chat's media part carries the same job ID as the item's record.
- **TSUP-C-042** Engineering. Serves: TSUP-C-001. The toast host is part of the app shell. Given a test renders the app without mounting a toast host of its own, When a settings write is refused, Then its refusal message is shown; and in the running app each toast is shown once, as before.
- **TSUP-C-043** Engineering. Serves: TSUP-C-001. The gallery's web test daemon is split by concern. Given the gallery's web fake daemon, When it is installed, Then it is installed through the same single entry point as today, and its item store, gallery routes, transfer routes and fake upload transport are separate modules.
- **TSUP-C-044** Engineering. Serves: TSUP-C-001. Chat import tests test behaviour, not route wiring. Given the chat import tests, When they exercise import, Then they do so over HTTP on a booted daemon, no test builds the chat route table by hand, and the import characterisation test still covers the same answers.

## Design

Design records (how, not what); each is covered by acceptance criteria.

- **TSUP-D-001** Characterise first: before each change, a characterisation test pins current behaviour; the full suites are the safety net named by each proposal.
- **TSUP-D-002** Deadlines everywhere: waits take a deadline with a default and reject with "<what> <got> of <wanted>"-style messages, like the existing event-log wait.
- **TSUP-D-003** Ordering by holds, not sleeps: races in tests are ordered with explicit holds on the boot seam or fake daemon (a test-only option with a no-op default), never by timing.
- **TSUP-D-004** One concept, one shape: one boot seam type and builder; one storage probe; one log capture; one ingress patch per daemon; one fake daemon route table and request log; one fake media store.
- **TSUP-D-005** Minimal production touch: only the atomic writer's input type and the toast host's mount point change in production code; both keep observable behaviour.
- **TSUP-D-006** Structure by concern: large test modules are split behind their existing entry points; tests reach behaviour over its public surface.

## Acceptance criteria

- **TSUP-C-001.1** The daemon suites that pass before the change pass after it.
- **TSUP-C-001.2** The web suites that pass before the change pass after it.
- **TSUP-C-001.3** Each characterisation test added for a change passes on the code before that change.
- **TSUP-C-001.4** Each characterisation test added for a change passes on the code after that change.
- **TSUP-C-001.5** No existing product test has an assertion removed or weakened (diff review of test files against the base).
- **TSUP-C-001.6** Production files changed are limited to the atomic writer, the app shell's toast host, the app entry point, and (if needed for TSUP-C-012) a test-only hold option whose default is a no-op.
- **TSUP-C-002.1** The chat screen streaming test file passes `value:tsup.stable_runs` consecutive clean runs.
- **TSUP-C-002.2** The chat session hook test file passes `value:tsup.stable_runs` consecutive clean runs.
- **TSUP-C-002.3** MGGL-C-043.2 passes `value:tsup.stable_runs` consecutive clean runs.
- **TSUP-C-002.4** The three formerly flaky tests keep every assertion they had before.
- **TSUP-C-010.1** The test backend's wait for accepted jobs resolves when the accepted count is reached before the deadline.
- **TSUP-C-010.2** The test backend's wait for accepted jobs rejects at the deadline with a message stating the accepted count and the wanted count.
- **TSUP-C-010.3** The default deadline of that wait is `value:tsup.wait.default_deadline_ms`, and a caller can pass a different one.
- **TSUP-C-010.4** No test-support wait in the daemon or web test support waits without a deadline.
- **TSUP-C-011.1** The chat screen streaming test file uses no fixed delay as a wait for an effect.
- **TSUP-C-011.2** The chat session hook test file uses no fixed delay as a wait for an effect.
- **TSUP-C-012.1** In MGGL-C-043.2 the daemon stop begins while the import is still unfinished, checked by a control assertion in every run.
- **TSUP-C-012.2** With no hold supplied, an archive import's answer and stored result are the same as before this change (characterisation test).
- **TSUP-C-020.1** Boot, restart and link-pair restart of a media test daemon all use the same boot seam type and builder.
- **TSUP-C-020.2** A restarted media test daemon keeps the gallery and workflows seams of its first boot.
- **TSUP-C-020.3** A restarted forwarding device of a link pair keeps its clock and nsfw seam (its fake classifier answers after restart).
- **TSUP-C-020.4** A restarted media test daemon keeps the backends, platform and other boot options of its first boot.
- **TSUP-C-021.1** A misspelt boot option key passed to the media test daemon fails the type check.
- **TSUP-C-021.2** A media seam and other boot options passed together both reach the booted daemon.
- **TSUP-C-022.1** The GPU rig boots with a stand-in engine passed in by the test.
- **TSUP-C-022.2** The GPU rig passes boot options given by the test to the daemon.
- **TSUP-C-022.3** The stand-in engine takes its script at construction, and no helper overwrites its script file on disk.
- **TSUP-C-022.4** The held-request rig holds no copy of the GPU rig's engine configuration or library mock.
- **TSUP-C-030.1** No test or test-support file reads a private field of a production object through a type cast.
- **TSUP-C-030.2** Every storage probe of the media suites goes through the one shared storage probe.
- **TSUP-C-030.3** The shared storage probe opens the database file read-only: a write through it is refused.
- **TSUP-C-031.1** Two remote-access callers on one daemon, closed in creation order, leave the daemon's ingress as it was before the first.
- **TSUP-C-031.2** Two remote-access callers on one daemon, closed in reverse order, leave the daemon's ingress as it was before the first.
- **TSUP-C-031.3** The ingress is patched once per daemon however many callers are opened.
- **TSUP-C-032.1** After one caller revokes its credential, a request with that credential is refused.
- **TSUP-C-032.2** After one caller revokes its credential, the other caller's request still authenticates.
- **TSUP-C-032.3** Closing a caller keeps its current behaviour (characterisation test).
- **TSUP-C-033.1** Bytes written through the atomic writer are read back identical, including bytes that are not valid text.
- **TSUP-C-033.2** Text written through the atomic writer produces the same file bytes as before the change.
- **TSUP-C-033.3** The nsfw-blur test install writes its fake model as bytes through the atomic writer.
- **TSUP-C-034.1** One console log call while capturing yields exactly one capture entry.
- **TSUP-C-034.2** One direct write to an output stream while capturing yields exactly one capture entry.
- **TSUP-C-034.3** Each capture entry carries its write time.
- **TSUP-C-034.4** Every captured write still reaches its output unchanged.
- **TSUP-C-034.5** After restore, console methods and stream writes are the ones present before capture.
- **TSUP-C-034.6** The nsfw-blur suites use the shared capture and no separate log capture helper remains.
- **TSUP-C-040.1** All web fake daemon layers and per-test routes register on one route table, and the page's network calls are replaced once.
- **TSUP-C-040.2** A route or hold added by a test takes effect whether it is added before or after the other layers are installed.
- **TSUP-C-040.3** A handled status read appears in the one request log.
- **TSUP-C-040.4** Each handled request appears in the request log exactly once.
- **TSUP-C-041.1** A media read by ID in web tests is answered by the gallery's fake item store only.
- **TSUP-C-041.2** A chat seeded with media carries, on each media part, the job ID of the item's record.
- **TSUP-C-042.1** Rendering the app without a test-mounted toast host, a refused settings write shows its refusal message.
- **TSUP-C-042.2** In the running app one toast call shows one toast (one toast host is mounted).
- **TSUP-C-042.3** No app-level test mounts a second toast host around the app.
- **TSUP-C-043.1** Gallery web tests install the gallery fake daemon through the same single entry point as before.
- **TSUP-C-043.2** The gallery fake daemon's item store, gallery routes, transfer routes and fake upload transport are separate modules.
- **TSUP-C-044.1** No chat import test builds the chat route table by hand.
- **TSUP-C-044.2** The chat import characterisation test passes over HTTP on a booted daemon and covers the answers the removed route-table tests checked.

## Design concerns

- `boundaries-and-data-ownership`: applies. TSUP-C-030 (storage read only through a read-only probe, never a private field), TSUP-C-041 (one fake media store), TSUP-C-040 (one route table), TSUP-C-043, TSUP-C-044.
- `concurrency-and-idempotency`: applies. TSUP-C-012 (stop versus import ordered by a hold), TSUP-C-031 (callers closed in any order), TSUP-C-040 (install order does not matter), TSUP-C-011.
- `lifecycle-recovery-and-persistence`: applies. TSUP-C-020 (a restart keeps every seam), TSUP-C-012 (stop mid-import), TSUP-C-034 (capture restore), TSUP-C-031 (ingress restored at teardown).
- `network-sync-and-ordering`: applies. TSUP-C-040 (every fake request logged once in one table), TSUP-C-010 (waits on events with deadlines).
- `performance-and-scalability`: applies. TSUP-C-002 (stability under the normal parallel runner), TSUP-C-010 (a missing effect fails at a deadline rather than hanging the file).
- `resource-use`: applies. TSUP-C-031 and TSUP-C-034 (patched globals restored), TSUP-C-030 (the probe opens storage read-only).
- `privacy-and-security`: applies. TSUP-C-032 (revoking one caller's credential leaves the other's intact and the revoked one refused); TSUP-C-001 (log privacy tests keep passing).
- `accessibility-and-localization`: does not apply. No user-visible text, layout or input changes; the toast host move (TSUP-C-042) shows the same messages in the same place.
- `observability-and-release`: applies. TSUP-C-010 (deadline failures name what was missing), TSUP-C-034 (exact log line counts become checkable), TSUP-C-001 (no production change; branch only, no merge to main).
