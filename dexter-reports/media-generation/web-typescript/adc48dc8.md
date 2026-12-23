# QA report: media-generation / web-typescript / candidate adc48dc8

Candidate commit adc48dc8e46e49997cacdf8b29d6ee420c750267 (branch dexter/media-generation-web-typescript), HEAD verified with `git rev-parse HEAD`. Target phase qa, revision 7, contract 43, 194 bound criteria.

## Environment

macOS (Darwin 25.6.0), Node v26.13.1; no TurboLLM native core (stand-in N-API core at TURBOLLM_CORE_PATH answering coreInfo only) and no Rust toolchain; no real ComfyUI (tests use the project comfy-stub); chat model is the tests' POSIX stand-in engine, not a real model fixture; browser flows run in jsdom (vitest + Testing Library) against a fake daemon, not a real browser driver; link-pair runs both daemons in-process on this host; no Android device or emulator; no release build or desktop reference machine.

## Pipeline

1. Static checks (quality profile .dexter/quality/web): typecheck exit 0, lint exit 0 (warnings/infos only), web-typecheck exit 0, rule-tests exit 0 (15 passed). File checks on the 244 changed TS/TSX files: biome, react and rules exit 1 with findings only in the files and counts recorded as inherited by Dexter submit (no new findings). Logs: `static/`.
2. Unit, vectors, integration (daemon): cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0). Logs: `daemon-run1/` (summary.txt and one log per file).
3. Web: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass). Logs: `web-run1.log`, `web-run1.json`.
4. QA probes (not project tests), under `probes/`: image chat sends during a swap and during a gate-only hold; web UI build searched for the reference hook.
5. Screenshot stage: no golden screenshots are bound to this target; none run.

Criterion to test map: `criterion-tests.json` (every bound criterion has at least one executed, passing test carrying its ID). Full daemon suite outside the 65 changed files was not run.

## Summary

fail: 8, not run: 6, pass: 180

## MGEN-C-001.1

- Result: **pass**
- Method: `flow:mgen-test-backend-four-modes`
- Tests run (all passed): `src_media_test_jobs-lifecycle.test.ts.log` "MGEN-C-001.1 a test backend implementing only the backend contract runs a job of each of the four modes from queued to d"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A test backend that implements only the backend contract runs a job of each of the four modes from queued to done with no ComfyUI present. Preconditions: test-backend selected; no ComfyUI address set and no ComfyUI process on the machine; no chat model loaded. Observed: each of the four jobs passes from `queued` to `done` with at least one media item; net-capture shows no connection to any ComfyUI...

## MGEN-C-001.2

- Result: **pass**
- Method: `flow:mgen-settings-backend-web`
- Tests run (all passed): `src/screens/SettingsScreen.media-generation.test.tsx` "MGEN-C-001.2 shows the backend choice with the selected backend marked and the modes the backend reports"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: Settings > Media generation shows the backend choice with the selected backend marked and lists text to image, text to video, image to image and image to video as the modes it reports. Preconditions: desktop daemon; comfy-stub running; ComfyUI backend selected and ready. Observed: `mgen.settings.modes` lists text to image, text to video, image to image and image to video, the modes the backend rep...

## MGEN-C-001.3

- Result: **pass**
- Method: `contract:mgen-job-record-backend-parity`
- Tests run (all passed): `src_media_test_jobs-lifecycle.test.ts.log` "MGEN-C-001.3 swapping the test backend for the ComfyUI backend changes no consumer-visible job record field other than b"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Swapping the test backend for the ComfyUI backend changes no consumer-visible job record field other than backend-specific failure detail. Preconditions: the same scripted render (one image, seed 42, 20 steps) run once on test-backend and once on comfy-stub; then one failing render on each. Observed: the two done job records have the same field set, the same types and the same values for every fie...

## MGEN-C-001.4

- Result: **pass**
- Method: `flow:mgen-settings-category`
- Tests run (all passed): `src/screens/SettingsScreen.media-generation.test.tsx` "MGEN-C-001.4 the sidebar lists Media generation directly after Network & sharing, and it shows the backend section and n"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: The Settings sidebar lists a `string:mgen.settings.title` category directly after Network & sharing, and selecting it shows the Media generation backend section and no other category's sections. Preconditions: desktop browser on this computer, and the same check from a remote browser over LAN access with the owner key; ComfyUI backend selected. Observed: `categories`, read in order, holds `${strin...

## MGEN-C-002.1

- Result: **pass**
- Method: `flow:mgen-not-configured`
- Tests run (all passed): `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 vector:mgen_availability/av-001 no address"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_jobs-submission.test.ts.log` "MGEN-C-002.1 a submission with no ComfyUI address set is refused with category not_configured"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A submission with no ComfyUI address set is refused with category `not_configured`. Preconditions: ComfyUI backend selected; Settings > ComfyUI has no address; one job already done earlier in the run (so the queue snapshot has history to compare against). Observed: the submission is refused with category `not_configured` and reason `${string:mgen.error.not_configured}` (MGEN-C-002.1, vector `mgen_...

## MGEN-C-002.2

- Result: **pass**
- Method: `flow:mgen-not-configured`
- Tests run (all passed): `src_media_test_jobs-submission.test.ts.log` "MGEN-C-002.2 after a not_configured refusal the queue holds no job and no job record exists for it"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: After a `not_configured` refusal the queue holds no job and no job record exists for it. Preconditions: ComfyUI backend selected; Settings > ComfyUI has no address; one job already done earlier in the run (so the queue snapshot has history to compare against). Observed: `after` equals `before` and no job record with a new ID can be read or listed (MGEN-C-002.2)

## MGEN-C-002.3

- Result: **pass**
- Method: `flow:mgen-not-configured`
- Tests run (all passed): `src/screens/SettingsScreen.media-generation.test.tsx` "MGEN-C-002.3 with no ComfyUI address the category shows the not-configured setup, and its control opens Settings at the "
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: Settings > Media generation shows `string:mgen.setup.not_configured`, and activating `string:mgen.setup.open_settings` opens Settings at the ComfyUI section. Preconditions: ComfyUI backend selected; Settings > ComfyUI has no address; one job already done earlier in the run (so the queue snapshot has history to compare against). Observed: the setup message and the `${string:mgen.setup.open_settings...

## MGEN-C-003.1

- Result: **pass**
- Method: `flow:mgen-autostart-local`
- Tests run (all passed): `src_media_test_vectors-comfy-start.test.ts.log` "MGEN-C-003.1 vector:mgen_comfy_start/cs-001 local, both fields set, ComfyUI answers 3 s after the start: one start, the "; `src_media_test_vectors-comfy-start.test.ts.log` "MGEN-C-003.1 vector:mgen_comfy_start/cs-002 boundary: ComfyUI answers one second before the start timeout"; `src_media_test_autostart-local.test.ts.log` "MGEN-C-003.1 a job for a stopped local ComfyUI runs the start command once in the working folder, shows starting_backend"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A job for a configured, stopped, local ComfyUI with a start command and working folder set passes through stage starting_backend, the start command is run once in the working folder, and the job renders after ComfyUI answers. Preconditions: address `http://127.0.0.1:<port>`; comfy-launcher's start command and working folder set in Settings > ComfyUI, its program starting comfy-stub on that port af...

## MGEN-C-003.2

- Result: **pass**
- Method: `flow:mgen-autostart-timeout`
- Tests run (all passed): `src_media_test_autostart-timeout.test.ts.log` "MGEN-C-003.2 a started ComfyUI that does not answer within the start timeout fails the job with backend_start_failed, no"; `src_media_test_vectors-comfy-start.test.ts.log` "MGEN-C-003.2 vector:mgen_comfy_start/cs-003 started ComfyUI never answers: the job fails backend_start_failed at the tim"; `src_media_test_vectors-comfy-start.test.ts.log` "MGEN-C-003.2 vector:mgen_comfy_start/cs-004 ComfyUI answering only after the timeout is too late"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: When the started ComfyUI does not answer within `value:mgen.backend.start_timeout_s`, the job ends failed with category `backend_start_failed`. Preconditions: as flow:mgen-autostart-local, but the start program never answers; manual clock for the start wait where the build allows it, otherwise real time. Observed: one second before the timeout the first job is still starting (boundary); after it, ...

## MGEN-C-003.3

- Result: **pass**
- Method: `flow:mgen-remote-unreachable`
- Tests run (all passed): `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-003.3 vector:mgen_availability/av-015 silent remote address with a start command and working folder set is not st"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_autostart-unreachable.test.ts.log` "MGEN-C-003.3 a silent ComfyUI on another machine fails the job backend_unreachable and starts no process, with both star"; `src_media_test_vectors-comfy-start.test.ts.log` "MGEN-C-003.3 vector:mgen_comfy_start/cs-006 address on another machine with both fields set: no start, unreachable"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A job for a configured ComfyUI on another machine that does not answer ends failed with `backend_unreachable`, and no process is started, even with a start command and working folder set. Preconditions: address of another machine (a non-local address routed by the harness to a silent port); comfy-launcher's start command and working folder both set, so a wrong start would be visible; process probe...

## MGEN-C-003.4

- Result: **pass**
- Method: `flow:mgen-autostart-timeout`
- Tests run (all passed): `src_media_test_autostart-timeout.test.ts.log` "MGEN-C-003.4 three jobs queued while ComfyUI fails to start cause one start attempt and all end backend_start_failed"; `src_media_test_vectors-comfy-start.test.ts.log` "MGEN-C-003.4 vector:mgen_comfy_start/cs-005 three jobs behind a failed start: one attempt, all three fail with the same "; `src_media_test_vectors-comfy-start.test.ts.log` "MGEN-C-003.4 MGEN-C-003.6 vector:mgen_comfy_start/cs-011 two jobs behind a command that cannot be run both fail at once "
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Three jobs queued while ComfyUI is stopped and fails to start cause one start attempt, and all three end failed with `backend_start_failed`. Preconditions: as flow:mgen-autostart-local, but the start program never answers; manual clock for the start wait where the build allows it, otherwise real time. Observed: comfy-launcher recorded exactly one run and all three jobs end failed with `backend_sta...

## MGEN-C-003.5

- Result: **pass**
- Method: `flow:mgen-autostart-not-set`
- Tests run (all passed): `src_media_test_vectors-availability.test.ts.log` "MGEN-C-004.1 MGEN-C-003.5 vector:mgen_availability/av-005 silent local address with neither start command nor working fo"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-004.1 MGEN-C-003.5 vector:mgen_availability/av-013 silent local address with a start command but no working folde"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-004.1 MGEN-C-003.5 vector:mgen_availability/av-014 silent local address with a working folder but no start comman"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_autostart-unreachable.test.ts.log` "MGEN-C-003.5 a stopped local ComfyUI with the start command or working folder empty fails jobs backend_unreachable and s"; `src_media_test_vectors-comfy-start.test.ts.log` "MGEN-C-003.5 vector:mgen_comfy_start/cs-007 local with an empty start command: no start, unreachable"; `src_media_test_vectors-comfy-start.test.ts.log` "MGEN-C-003.5 vector:mgen_comfy_start/cs-008 local with an empty working folder: no start, unreachable"; `src_media_test_vectors-comfy-start.test.ts.log` "MGEN-C-003.5 vector:mgen_comfy_start/cs-012 two jobs on a local address with no start fields both fail unreachable, noth"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A job for a stopped ComfyUI on this machine with the start command or the working folder empty ends failed with `backend_unreachable`, and no process is started. Preconditions: address `http://127.0.0.1:<port>` with comfy-stub stopped; process probe on; three runs: start command empty and working folder set; start command set and working folder empty; both empty (the fresh configuration). Observed...

## MGEN-C-003.6

- Result: **pass**
- Method: `flow:mgen-autostart-cannot-run`
- Tests run (all passed): `src_media_test_autostart-timeout.test.ts.log` "MGEN-C-003.6 a start program or working folder that does not exist fails the jobs with backend_start_failed without wait"; `src_media_test_vectors-comfy-start.test.ts.log` "MGEN-C-003.6 vector:mgen_comfy_start/cs-009 a start command whose program does not exist fails at once, without waiting "; `src_media_test_vectors-comfy-start.test.ts.log` "MGEN-C-003.6 vector:mgen_comfy_start/cs-010 a working folder that does not exist fails at once, without waiting for the "; `src_media_test_vectors-comfy-start.test.ts.log` "MGEN-C-003.4 MGEN-C-003.6 vector:mgen_comfy_start/cs-011 two jobs behind a command that cannot be run both fail at once "
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A start command whose program does not exist, or a working folder that does not exist, ends the job failed with `backend_start_failed` without waiting for `value:mgen.backend.start_timeout_s`. Preconditions: address `http://127.0.0.1:<port>` with comfy-stub stopped; manual clock for the start wait, never advanced in this flow (where the build has no manual clock, real time with the job's end measu...

## MGEN-C-003.7

- Result: **pass**
- Method: `flow:mgen-start-settings`
- Tests run (all passed): `src_media_test_autostart-settings.test.ts.log` "MGEN-C-003.7 the start command and working folder are empty on a fresh configuration, stored with the ComfyUI settings a"; `src/screens/SettingsScreen.media-generation.test.tsx` "MGEN-C-003.7 both fields are shown in the ComfyUI section, empty on a fresh configuration, and saved values are shown un"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0) | cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: Settings > ComfyUI shows `string:mgen.settings.comfyui_start_command` and `string:mgen.settings.comfyui_working_folder`, empty on a fresh configuration, and values saved there are shown unchanged after TurboLLM restarts. Preconditions: desktop browser on this computer; a fresh configuration directory; comfy-launcher available. Observed: both fields are shown in the ComfyUI section with their label...

## MGEN-C-003.8

- Result: **fail**
- Method: `contract:mgen-start-settings-local-only`
- Tests run (all passed): `src_media_test_autostart-settings.test.ts.log` "MGEN-C-003.8 remote, LAN and Turbo Link clients are refused a change of the start command or working folder even with co"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-003.8 vector:mgen_access/ac-023 the local browser on this computer changes the start command"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-003.8 vector:mgen_access/ac-024 a remote browser with config:write is refused the start command"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-003.8 vector:mgen_access/ac-025 a LAN browser with the owner key is refused the start command"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-003.8 vector:mgen_access/ac-026 a Turbo Link token with config:write is refused the working folder"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

The daemon half passes (autostart-settings.test.ts and settings-equivalence.test.ts: remote, LAN and Turbo Link writes refused with 403 host_only, values unchanged; local write accepted). The browser half fails: the check requires that "in the remote browser both fields are shown read-only with `${string:mgen.settings.local_only}` and cannot be edited" (checks.md line 227 asserts `mgen.settings.local_only` visible within `settings.comfyui.section` on the remote browser). The web UI has no such state: `turbollm/web/src/media/ComfyUiStartFields.tsx` always renders both inputs editable (no readOnly, no local/remote check), the `mgen.settings.local_only` key is defined in `web/src/media/mgen-strings.ts:46` but rendered nowhere (grep of web/src and src finds no other use), and `SettingsScreen.tsx` has no remote-session check around `<ComfyUiStartFields />` (line 1112). A LAN browser with the owner key is therefore shown two editable fields whose save is then refused by the daemon. No bound test drives the remote browser view of these fields.

- Environment limits: see Environment above; scenario: A change of the start command or working folder from a remote or LAN browser or a Turbo Link credential is refused, even with config write, and the saved values are unchanged. Preconditions: start command and working folder saved from the local browser; credentials: a remote-access credential with config write and `media:generate`, the owner key used from a LAN browser, a Turbo Link token whose gr...

## MGEN-C-004.1

- Result: **pass**
- Method: `contract:mgen-availability-states`
- Tests run (all passed): `src_media_test_vectors-availability.test.ts.log` "MGEN-C-004.1 vector:mgen_availability/av-002 stopped local install with a start command and working folder set"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-004.1 vector:mgen_availability/av-003 running ComfyUI"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-004.1 vector:mgen_availability/av-004 silent remote address"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-004.1 MGEN-C-003.5 vector:mgen_availability/av-005 silent local address with neither start command nor working fo"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-004.1 MGEN-C-003.5 vector:mgen_availability/av-013 silent local address with a start command but no working folde"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-004.1 MGEN-C-003.5 vector:mgen_availability/av-014 silent local address with a working folder but no start comman"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_jobs-submission.test.ts.log` "MGEN-C-004.1 availability reads not_configured, stopped_startable, ready, unreachable for a silent remote and unreachabl"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Availability reads `not_configured` with no address, `stopped_startable` for a stopped local install with a start command and working folder set, `ready` for a running ComfyUI, `unreachable` for a silent remote address, and `unreachable` for a stopped local install with the start command or working folder empty. Preconditions: six configurations set in turn: no address; local address with comfy-la...

## MGEN-C-004.2

- Result: **pass**
- Method: `flow:mgen-autostart-local`
- Tests run (all passed): `src_media_test_autostart-local.test.ts.log` "MGEN-C-004.2 a subscriber hears availability go stopped_startable, starting, ready while ComfyUI is started, without pol"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Starting ComfyUI while a client is subscribed sends an availability change from `stopped_startable` to `ready` without the client polling. Preconditions: address `http://127.0.0.1:<port>`; comfy-launcher's start command and working folder set in Settings > ComfyUI, its program starting comfy-stub on that port after 3 s; comfy-stub not running; process probe on; a subscriber on the event stream bef...

## MGEN-C-005.1

- Result: **pass**
- Method: `flow:mgen-forward-queue-order`
- Tests run (all passed): `src_media_test_forward-queue.test.ts.log` "MGEN-C-005.1 a job forwarded while the media host has its own jobs queued starts after them, and F is told 2 ahead"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A job forwarded while the media host has one job queued from its own chat starts after that job. Preconditions: link-pair; H has one job queued behind a running job, both from H's own chat (comfy-stub renders slowly). Observed: on H the forwarded job starts after both H jobs, and F's answer reported 2 ahead (MGEN-C-005.1)

## MGEN-C-005.2

- Result: **pass**
- Method: `flow:mgen-forward-events-mirror`
- Tests run (all passed): `src_media_test_forward-queue.test.ts.log` "MGEN-C-005.2 the forwarding device receives the same stage, step, percent, position and preview events the media host se"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: The forwarding device receives the same stage, step, percent, position and preview events the media host sends for the job. Preconditions: link-pair; subscriber h1 on H and f1 on F, both following the forwarded job; comfy-stub script with 20 steps, 2 sampling passes and preview frames. Observed: the sequence of stage, step, total, percent and jobs-ahead values in f1 equals the sequence in h1 for t...

## MGEN-C-005.3

- Result: **pass**
- Method: `flow:mgen-forward-swap-sides`
- Tests run (all passed): `src_media_test_forward-queue.test.ts.log` "MGEN-C-005.3 the forwarding device's loaded chat model stays loaded throughout a forwarded job"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: The forwarding device's loaded chat model stays loaded throughout a forwarded job. Preconditions: link-pair; chat-model loaded on H with options O_H and on F with options O_F; H shares its GPU. Observed: F's engine log has no unload or load event during the job and F's model stays loaded with O_F (MGEN-C-005.3)

## MGEN-C-005.4

- Result: **pass**
- Method: `flow:mgen-forward-swap-sides`
- Tests run (all passed): `src_media_test_forward-queue.test.ts.log` "MGEN-C-005.4 the media host unloads its chat model before the forwarded render and loads the same model with the same op"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: The media host unloads and reloads its own chat model for a forwarded job as for a local one. Preconditions: link-pair; chat-model loaded on H with options O_H and on F with options O_F; H shares its GPU. Observed: H's engine log has one unload before the render and one load of the same model with O_H after it (MGEN-C-005.4)

## MGEN-C-005.5

- Result: **pass**
- Method: `inspect:mgen-forward-media-references`
- Tests run (all passed): `src_media_test_forward-media.test.ts.log` "MGEN-C-005.5 a forwarded job's media are stored on the media host with origin forwarded, and the forwarding device holds"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: The forwarded job's media items are stored on the media host with origin `forwarded` naming the link, and the forwarding device holds references to them, not copies. Assumption. Preconditions: after a forwarded job ends done, storage probe lists F's and H's media storage, and the media item record is read on H as owner. Observed: H stores the file and its record with origin `forwarded` naming the ...

## MGEN-C-006.1

- Result: **pass**
- Method: `flow:mgen-forward-setup-failures`
- Tests run (all passed): `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-006.1 vector:mgen_availability/av-008 no link chosen"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_forward-setup.test.ts.log` "MGEN-C-006.1 with no link chosen, a submission and availability on the forwarding device read forward_not_configured"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: With no link chosen, a submission is refused with `forward_not_configured`. Preconditions: F has the forwarding backend selected; three runs: no link chosen; link to H chosen with the proxy cut; link chosen whose token grant lacks `media:generate`. Observed: with no link, the refusal and availability are `forward_not_configured` with `${string:mgen.setup.forward_not_configured}` and the `${string:...

## MGEN-C-006.2

- Result: **pass**
- Method: `flow:mgen-forward-setup-failures`
- Tests run (all passed): `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-006.2 vector:mgen_availability/av-009 link offline"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_forward-setup.test.ts.log` "MGEN-C-006.2 with the chosen link offline, a submission is refused forward_unreachable naming the host's machine"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: With the chosen link offline, a submission is refused with `forward_unreachable` naming the link's machine. Preconditions: F has the forwarding backend selected; three runs: no link chosen; link to H chosen with the proxy cut; link chosen whose token grant lacks `media:generate`. Observed: offline, `forward_unreachable` whose reason names H's machine name (MGEN-C-006.2)

## MGEN-C-006.3

- Result: **pass**
- Method: `flow:mgen-forward-setup-failures`
- Tests run (all passed): `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-006.3 vector:mgen_availability/av-010 token without media:generate"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_vectors-availability.test.ts.log` "MGEN-C-002.1 MGEN-C-003.3 MGEN-C-003.5 MGEN-C-004.1 MGEN-C-006.1 MGEN-C-006.2 MGEN-C-006.3 vector:mgen_availability/av-0"; `src_media_test_forward-setup.test.ts.log` "MGEN-C-006.3 with a link token lacking media:generate, a submission is refused forward_forbidden and H's queue is unchan"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: With a link token whose grant lacks `media:generate`, a submission is refused with `forward_forbidden`, and the media host's queue is unchanged. Preconditions: F has the forwarding backend selected; three runs: no link chosen; link to H chosen with the proxy cut; link chosen whose token grant lacks `media:generate`. Observed: without the capability, `forward_forbidden` with `${string:mgen.error.fo...

## MGEN-C-007.1

- Result: **pass**
- Method: `flow:mgen-forward-link-drop`
- Tests run (all passed): `src_media_test_forward-link-drop.test.ts.log` "MGEN-C-007.1 cutting the link mid-render shows reconnecting on the forwarding device while the media host keeps renderin"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Cutting the link mid-render shows stage reconnecting on the forwarding device while the media host keeps rendering. Preconditions: link-pair; comfy-stub renders 60 steps at 200 ms each. Observed: while cut, F shows `${string:mgen.stage.reconnecting}` naming H's machine and H's step count keeps rising (MGEN-C-007.1)

## MGEN-C-007.2

- Result: **pass**
- Method: `flow:mgen-forward-link-drop`
- Tests run (all passed): `src_media_test_forward-link-drop.test.ts.log` "MGEN-C-007.2 a forwarded job that finished while the link was down shows done with its media on the forwarding device af"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A job that finished while the link was down shows done with its media on the forwarding device after reconnect. Preconditions: link-pair; comfy-stub renders 60 steps at 200 ms each. Observed: after restore F shows done with the same media item IDs H recorded, in its first snapshot after reconnecting, without a page reload (MGEN-C-007.2)

## MGEN-C-007.3

- Result: **pass**
- Method: `flow:mgen-forward-retry-idempotent`
- Tests run (all passed): `src_media_test_forward-link-drop.test.ts.log` "MGEN-C-007.3 a forwarded submission retried after a dropped answer creates one job on the media host"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A submission retried after a dropped response creates one job on the media host, not two. Preconditions: link-pair; the proxy is set to drop H's answer to the next submission after H has received it. Observed: H's request log shows the submission at least twice with the same request key; H's queue grew by exactly one job; F's job maps to that one host job.

## MGEN-C-008.1

- Result: **pass**
- Method: `flow:mgen-forward-media-host-offline`
- Tests run (all passed): `src_media_test_forward-link-drop.test.ts.log` "MGEN-C-008.1 reading a forwarded media item with the link offline answers host_unreachable naming the machine, and reads"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Reading a forwarded media item with the link offline returns `host_unreachable` naming the machine, and the same read succeeds after the link returns. Preconditions: link-pair; one forwarded job done on H. Observed: the first read answers `host_unreachable` with `${string:mgen.media.host_unreachable}` naming H's machine; the second returns bytes identical to H's file.

## MGEN-C-010.1

- Result: **pass**
- Method: `contract:mgen-submit-answer`
- Tests run (all passed): `src_media_test_jobs-submission.test.ts.log` "MGEN-C-010.1 a valid submission returns a job ID, state queued and a jobs-ahead count before any render starts"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A valid submission returns a job ID, state queued and a jobs-ahead count before any render starts. Preconditions: comfy-stub ready and set to hold every render at step 0 until released; one job already running. Observed: the answer arrives while comfy-stub has received no prompt for this job, and carries a job ID, state `queued` and jobs ahead 1 (MGEN-C-010.1)

## MGEN-C-010.2

- Result: **pass**
- Method: `contract:mgen-submit-answer`
- Tests run (all passed): `src_media_test_jobs-submission.test.ts.log` "MGEN-C-010.2 the job record holds the submitted mode, requested parameters and origin exactly as submitted"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: The job record holds the submitted mode, requested parameters and origin exactly as submitted. Preconditions: comfy-stub ready and set to hold every render at step 0 until released; one job already running. Observed: the record's mode, requested parameters and origin equal the submitted values field by field (MGEN-C-010.2)

## MGEN-C-011.1

- Result: **pass**
- Method: `contract:mgen-submit-validation`
- Tests run (all passed): `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 vector:mgen_submission/sub-001 valid text to image"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 vector:mgen_submission/sub-002 empty prompt"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 vector:mgen_submission/sub-003 missing prompt"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-004 prompt at max chars"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-005 prompt one over max chars"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-006 negative prompt may be empty"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-007 negative prompt one over max chars"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-012 valid image to image, WebP input"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-032 four bad fields at once"; `src_media_test_jobs-submission.test.ts.log` "MGEN-C-011.1 an empty prompt is refused with invalid_input naming prompt"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: An empty prompt is refused with `invalid_input` naming prompt. Preconditions: comfy-stub ready; two jobs queued. Observed: each answer equals the case's expectation: accepted, or refused `invalid_input` listing exactly the expected fields, each with `${string:mgen.error.field_invalid}` naming the field (empty prompt MGEN-C-011.1; input image by mode MGEN-C-011.4; length, steps, seed bounds and two...

## MGEN-C-011.2

- Result: **pass**
- Method: `contract:mgen-untrusted-input-image`
- Tests run (all passed): `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.2 vector:mgen_submission/sub-013 input of a type outside value:mgen.input.types"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.2 vector:mgen_submission/sub-014 input whose content is not an image"; `src_media_test_jobs-submission.test.ts.log` "MGEN-C-011.2 an input image whose content is not PNG, JPEG or WebP is refused naming the input image whatever its declar"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-001 PNG input"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-002 JPEG input"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-003 WebP input"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 vector:mgen_content_type/ct-004 GIF input declared as PNG"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 vector:mgen_content_type/ct-005 text input declared as PNG"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 vector:mgen_content_type/ct-006 PNG input declared as text keeps the sniffed type"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-008 backend MP4 output"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-009 backend WebM output"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-010 backend GIF output is an image"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-012 registered PNG"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-013 empty file"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-014 RIFF that is not WebP (WAV audio)"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: An input image whose content is not one of `value:mgen.input.types`, whatever its declared type, is refused naming the input image. Preconditions: comfy-stub ready. Inputs generated at run time: a PNG of exactly `value:mgen.input.max_bytes` bytes, one byte more, a PNG 8192x1 and 1x8193, and fixtures `input-gif-named.png` and `output-text-named.png` uploaded with a declared PNG type. Observed: the ...

## MGEN-C-011.3

- Result: **pass**
- Method: `contract:mgen-untrusted-input-image`
- Tests run (all passed): `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-004 prompt at max chars"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-005 prompt one over max chars"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-006 negative prompt may be empty"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-007 negative prompt one over max chars"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-012 valid image to image, WebP input"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.3 vector:mgen_submission/sub-015 input at max bytes"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.3 vector:mgen_submission/sub-016 input one byte over max bytes"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.3 vector:mgen_submission/sub-017 input side at max"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.3 vector:mgen_submission/sub-018 input height one over max side"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-032 four bad fields at once"; `src_media_test_jobs-submission.test.ts.log` "MGEN-C-011.3 an input image over the byte limit or with a side over the side limit is refused naming the input image"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: An input image larger than `value:mgen.input.max_bytes`, or with a side over `value:mgen.input.max_side`, is refused naming the input image. Preconditions: comfy-stub ready. Inputs generated at run time: a PNG of exactly `value:mgen.input.max_bytes` bytes, one byte more, a PNG 8192x1 and 1x8193, and fixtures `input-gif-named.png` and `output-text-named.png` uploaded with a declared PNG type. Obser...

## MGEN-C-011.4

- Result: **pass**
- Method: `contract:mgen-submit-validation`
- Tests run (all passed): `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-004 prompt at max chars"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-005 prompt one over max chars"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-006 negative prompt may be empty"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-007 negative prompt one over max chars"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.4 vector:mgen_submission/sub-008 image to image with no input image"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.4 vector:mgen_submission/sub-009 text to image with an input image"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.4 vector:mgen_submission/sub-010 image to video with no input image"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.4 vector:mgen_submission/sub-011 text to video with an input image"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-012 valid image to image, WebP input"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-032 four bad fields at once"; `src_media_test_jobs-submission.test.ts.log` "MGEN-C-011.4 an image mode with no input image and a text mode with one are each refused naming the input image"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: An image to image submission with no input image, and a text to image submission with one, are each refused naming the input image. Preconditions: comfy-stub ready; two jobs queued. Observed: each answer equals the case's expectation: accepted, or refused `invalid_input` listing exactly the expected fields, each with `${string:mgen.error.field_invalid}` naming the field (empty prompt MGEN-C-011.1;...

## MGEN-C-011.5

- Result: **pass**
- Method: `contract:mgen-submit-validation`
- Tests run (all passed): `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-004 prompt at max chars"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-005 prompt one over max chars"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-006 negative prompt may be empty"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-007 negative prompt one over max chars"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-012 valid image to image, WebP input"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.5 vector:mgen_submission/sub-019 length at lower bound"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.5 vector:mgen_submission/sub-020 length below lower bound"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.5 vector:mgen_submission/sub-021 length at upper bound"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.5 vector:mgen_submission/sub-022 length above upper bound"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.5 vector:mgen_submission/sub-023 steps bounds"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.5 vector:mgen_submission/sub-024 steps zero"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.5 vector:mgen_submission/sub-025 steps at 150"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.5 vector:mgen_submission/sub-026 steps at 151"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.5 vector:mgen_submission/sub-027 seed 0 and empty seed"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.5 vector:mgen_submission/sub-028 seed at max"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.5 vector:mgen_submission/sub-029 seed one over max"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.5 vector:mgen_submission/sub-030 negative seed"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.5 vector:mgen_submission/sub-031 two bad fields are both listed"; `src_media_test_vectors-submission.test.ts.log` "MGEN-C-011.1 MGEN-C-011.3 MGEN-C-011.4 MGEN-C-011.5 vector:mgen_submission/sub-032 four bad fields at once"; `src_media_test_jobs-submission.test.ts.log` "MGEN-C-011.5 a length, step count or seed outside its range is refused naming that field, and two bad fields are both li"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A length, step count or seed outside its range is refused naming that field, and a submission with two bad fields lists both. Preconditions: comfy-stub ready; two jobs queued. Observed: each answer equals the case's expectation: accepted, or refused `invalid_input` listing exactly the expected fields, each with `${string:mgen.error.field_invalid}` naming the field (empty prompt MGEN-C-011.1; input...

## MGEN-C-011.6

- Result: **pass**
- Method: `contract:mgen-submit-validation`
- Tests run (all passed): `src_media_test_jobs-submission.test.ts.log` "MGEN-C-011.6 after any invalid_input refusal the queue is unchanged"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: After any `invalid_input` refusal the queue is unchanged. Preconditions: comfy-stub ready; two jobs queued. Observed: after every refusal `after` equals `before` (MGEN-C-011.6)

## MGEN-C-012.1

- Result: **pass**
- Method: `contract:mgen-request-key`
- Tests run (all passed): `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-004 cancelling the run"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-006 a full queue accep"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 vector:mgen_queue/q-007 one request key twice makes one job"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-009 a repeated key aft"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-010 a repeated key on "; `src_media_test_jobs-submission.test.ts.log` "MGEN-C-012.1 submitting twice with one request key returns the same job ID and the queue grows by one"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Submitting twice with one request key returns the same job ID and the queue grows by one. Preconditions: comfy-stub ready and holding renders; an owner key and a remote credential with `media:generate`. Observed: the first two answers carry the same job ID and the queue grew by one (MGEN-C-012.1)

## MGEN-C-012.2

- Result: **pass**
- Method: `contract:mgen-request-key`
- Tests run (all passed): `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-004 cancelling the run"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-006 a full queue accep"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.2 vector:mgen_queue/q-008 same key from another credential is another request"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-009 a repeated key aft"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-010 a repeated key on "; `src_media_test_jobs-submission.test.ts.log` "MGEN-C-012.2 the same request key from a different credential is treated as a different request"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: The same request key from a different credential is treated as a different request. Preconditions: comfy-stub ready and holding renders; an owner key and a remote credential with `media:generate`. Observed: the remote credential's answer carries a new job ID (MGEN-C-012.2)

## MGEN-C-013.1

- Result: **pass**
- Method: `flow:mgen-job-lifecycle`
- Tests run (all passed): `src_media_test_jobs-lifecycle.test.ts.log` "MGEN-C-013.1 a job on an idle queue with a loaded chat model reports queued, starting, freeing_gpu, rendering, saving, d"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A job on an idle queue with a loaded chat model reports queued, starting, freeing_gpu, rendering, saving, done in that order. Preconditions: idle queue; chat-model loaded; shares GPU on; comfy-stub with a workflow that ignores the negative prompt field. Observed: s1's state events for the first job are exactly queued, starting, freeing_gpu, rendering, saving, done in that order (MGEN-C-013.1)

## MGEN-C-013.2

- Result: **pass**
- Method: `flow:mgen-job-lifecycle`
- Tests run (all passed): `src_media_test_jobs-lifecycle.test.ts.log` "MGEN-C-013.2 a job submitted with an empty seed records a resolved seed within the seed range, the seed the backend used"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A job submitted with an empty seed records a resolved seed within `value:mgen.seed.range`. Preconditions: idle queue; chat-model loaded; shares GPU on; comfy-stub with a workflow that ignores the negative prompt field. Observed: its record's resolved seed is an integer within `value:mgen.seed.range` and equals the seed comfy-stub received (MGEN-C-013.2)

## MGEN-C-013.3

- Result: **pass**
- Method: `flow:mgen-job-lifecycle`
- Tests run (all passed): `src_media_test_jobs-lifecycle.test.ts.log` "MGEN-C-013.3 a job submitted with seed 42 records seed 42"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A job submitted with seed 42 records seed 42. Preconditions: idle queue; chat-model loaded; shares GPU on; comfy-stub with a workflow that ignores the negative prompt field. Observed: the second job's resolved seed is 42 and comfy-stub received 42 (MGEN-C-013.3)

## MGEN-C-013.4

- Result: **not run**
- Method: `flow:mgen-job-lifecycle`
- Tests run (all passed): `src_media_test_jobs-lifecycle.test.ts.log` "MGEN-C-013.4 a done job records the workflow name and version that ran and the list of ignored fields"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

The flow's precondition, "comfy-stub with a workflow that ignores the negative prompt field", cannot be set up on this candidate: only the built-in default workflows exist (`turbollm/src/media/queue/workflows.ts`), and each lists `negative_prompt` among its fields, so `ignored_fields` can never list it. The bound test (jobs-lifecycle.test.ts) runs on the test backend, not comfy-stub, and asserts only that `workflow.name`/`version` are non-empty strings and that `ignored_fields` is an array; it does not check that `negative_prompt` is listed or that the workflow equals the one comfy-stub ran. The observation was not made.

- Environment limits: see Environment above; scenario: A done job records the workflow name and version that ran and the list of ignored fields. Preconditions: idle queue; chat-model loaded; shares GPU on; comfy-stub with a workflow that ignores the negative prompt field. Observed: each done record names the workflow and version comfy-stub ran and lists `negative_prompt` among ignored fields (MGEN-C-013.4)

## MGEN-C-013.5

- Result: **pass**
- Method: `contract:mgen-ended-job-absorbs`
- Tests run (all passed): `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-001 happy path with a swap"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-002 no swap skips freeing_gpu"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 vector:mgen_job_state/js-004 late progress and output after cancel"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-007 cancel on a failed job answers failed"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-008 a done after failed is dropped"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-009 cancel while saving interrupts once and"; `src_media_test_jobs-lifecycle.test.ts.log` "MGEN-C-013.5 a late progress or output event from the backend after a job ended cancelled leaves it cancelled with no me"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A late progress or output event from the backend after a job ended cancelled leaves it cancelled with no media. Preconditions: comfy-stub scripted to keep sending progress and an output file for 2 s after it receives an interrupt. Observed: job a ends cancelled and stays cancelled after the late progress and output; it has no media item and storage probe finds no file for it (MGEN-C-013.5)

## MGEN-C-014.1

- Result: **pass**
- Method: `flow:mgen-backend-failure`
- Tests run (all passed): `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-001 not_configured"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-002 backend_start_failed"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-003 backend_unreachable"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 vector:mgen_failure_reason/fr-004 backend_failed keeps a short message whole"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-007 forward_not_configured uses the setup string"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-008 forward_unreachable"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-009 forward_forbidden"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-010 queue_full"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-011 invalid_input uses field_invalid"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-012 output_unsupported"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-013 output_too_large"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-014 permission_denied"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-015 backend detail on another category is not kept"; `src_media_test_jobs-lifecycle.test.ts.log` "MGEN-C-014.1 a workflow that makes ComfyUI report an execution error ends failed with backend_failed and ComfyUI's messa"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A workflow that makes ComfyUI report an execution error ends failed with `backend_failed` and ComfyUI's message in the reason. Preconditions: comfy-stub scripted to report an execution error with message E1 (58 characters) on the first job and E2 (4000 characters) on the second. Observed: both end failed with `backend_failed`; first's reason is `${string:mgen.error.backend_failed}` with E1 whole a...

## MGEN-C-014.2

- Result: **pass**
- Method: `flow:mgen-backend-failure`
- Tests run (all passed): `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-001 not_configured"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-002 backend_start_failed"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-003 backend_unreachable"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.2 vector:mgen_failure_reason/fr-005 detail at the cap"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.2 vector:mgen_failure_reason/fr-006 detail over the cap is cut"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-007 forward_not_configured uses the setup string"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-008 forward_unreachable"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-009 forward_forbidden"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-010 queue_full"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-011 invalid_input uses field_invalid"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-012 output_unsupported"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-013 output_too_large"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-014 permission_denied"; `src_media_test_vectors-failure-reason.test.ts.log` "MGEN-C-014.1 MGEN-C-014.2 vector:mgen_failure_reason/fr-015 backend detail on another category is not kept"; `src_media_test_jobs-lifecycle.test.ts.log` "MGEN-C-014.2 a backend message longer than the detail limit is stored cut to that length"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A backend message longer than `value:mgen.failure.detail_max_chars` is stored cut to that length. Preconditions: comfy-stub scripted to report an execution error with message E1 (58 characters) on the first job and E2 (4000 characters) on the second. Observed: second's stored detail is the first `value:mgen.failure.detail_max_chars` characters of E2 (MGEN-C-014.2)

## MGEN-C-020.1

- Result: **pass**
- Method: `flow:mgen-queue-fifo-mixed-origins`
- Tests run (all passed): `src_media_test_vectors-queue.test.ts.log` "MGEN-C-020.1 vector:mgen_queue/q-001 chat A, chat B, API, linked device start in order"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-004 cancelling the run"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-006 a full queue accep"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-009 a repeated key aft"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-010 a repeated key on "; `src_media_test_jobs-queue.test.ts.log` "MGEN-C-020.1 jobs accepted from chat A, then chat B, then the API, then a linked device start in that order"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Jobs accepted from chat A, then chat B, then the API, then a linked device, start in that order. Preconditions: link-pair (this side is H); comfy-stub renders take 2 s; two chats A and B; an API credential. Observed: start times order the first four jobs A, B, API, linked (MGEN-C-020.1, model `mgen_queue/q-001`)

## MGEN-C-020.2

- Result: **pass**
- Method: `flow:mgen-queue-fifo-mixed-origins`
- Tests run (all passed): `src_media_test_jobs-queue.test.ts.log` "MGEN-C-020.2 at no moment do two jobs on one media host have state rendering"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: At no moment do two jobs on one media host have state rendering. Preconditions: link-pair (this side is H); comfy-stub renders take 2 s; two chats A and B; an API credential. Observed: across the whole run, sampling state every 50 ms and checking every state event, no two jobs are rendering at once, and comfy-stub never had two prompts executing (MGEN-C-020.2)

## MGEN-C-021.1

- Result: **pass**
- Method: `flow:mgen-queue-position`
- Tests run (all passed): `src_media_test_vectors-queue.test.ts.log` "MGEN-C-021.1 vector:mgen_queue/q-002 third job reports 2 then 1 ahead"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-004 cancelling the run"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-006 a full queue accep"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-009 a repeated key aft"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-010 a repeated key on "; `src_media_test_jobs-queue.test.ts.log` "MGEN-C-021.1 the third queued job reports 2 ahead, then 1 ahead after the first job ends"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: The third queued job reports 2 ahead, then 1 ahead after the first job ends. Preconditions: comfy-stub holds each render until released by the test. Observed: j3's answer reports 2 ahead (counting j1 and j2) and after j1 ends an event reports 1 ahead (MGEN-C-021.1, model `mgen_queue/q-002`)

## MGEN-C-021.2

- Result: **pass**
- Method: `flow:mgen-queue-position`
- Tests run (all passed): `src_media_test_vectors-queue.test.ts.log` "MGEN-C-021.2 vector:mgen_queue/q-003 cancelling a queued job lowers every later count by one"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-004 cancelling the run"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-006 a full queue accep"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-009 a repeated key aft"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-010 a repeated key on "; `src_media_test_jobs-queue.test.ts.log` "MGEN-C-021.2 cancelling a queued job lowers the jobs-ahead count of every later job by one"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Cancelling a queued job lowers the jobs-ahead count of every later job by one. Preconditions: comfy-stub holds each render until released by the test. Observed: cancelling queued j2 sends events lowering j3 and j4 by one each (MGEN-C-021.2, model `q-003`)

## MGEN-C-021.3

- Result: **pass**
- Method: `flow:mgen-queue-position`
- Tests run (all passed): `src_media_test_jobs-queue.test.ts.log` "MGEN-C-021.3 the queue snapshot names the running job and its stage and the number of queued jobs"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: The queue snapshot names the running job's stage and the number of queued jobs. Preconditions: comfy-stub holds each render until released by the test. Observed: the snapshot names j1's current stage and 3 queued jobs (MGEN-C-021.3)

## MGEN-C-021.4

- Result: **pass**
- Method: `flow:mgen-queue-phase`
- Tests run (all passed): `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-021.4 vector:mgen_queue_phase/qp-002 three jobs: running until the last ends, one reloading"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-021.4 MGEN-C-030.6 MGEN-C-030.7 MGEN-C-030.8 vector:mgen_queue_phase/qp-006 interruption: a job accepted while re"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-021.4 MGEN-C-030.6 MGEN-C-030.7 MGEN-C-030.8 vector:mgen_queue_phase/qp-007 a model load event with no swap pendi"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-021.4 MGEN-C-030.6 MGEN-C-030.7 MGEN-C-030.8 vector:mgen_queue_phase/qp-008 a second run reloads again"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-030.8 MGEN-C-021.4 vector:mgen_queue_phase/qp-009 the queue drains while the gate node still holds: idle, never r"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-021.4 vector:mgen_queue_phase/qp-011 control: the gate node releasing before the last job ends leaves the ordinar"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-021.4 MGEN-C-030.6 MGEN-C-030.7 MGEN-C-030.8 vector:mgen_queue_phase/qp-013 no swap: the gate node holding at the"; `src_media_test_gpu-queue-phase.test.ts.log` "MGEN-C-021.4 the queue phase reads running, then reloading until the model is loaded, then idle, each change sent"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: With the gate node not holding the GPU, the queue snapshot reads phase running while a job is queued or running, reloading from the moment the last job ends until the swapped-out model is loaded, and idle after that, and each phase change is sent on the event stream. Preconditions: chat-model M loaded with options O; ComfyUI address local and `${string:mgen.settings.shares_gpu}` on; every load of ...

## MGEN-C-022.1

- Result: **pass**
- Method: `contract:mgen-queue-limit`
- Tests run (all passed): `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-004 cancelling the run"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-022.1 vector:mgen_queue/q-005 the 50th job is accepted, the 51st refused, length unchanged"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-006 a full queue accep"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-009 a repeated key aft"; `src_media_test_vectors-queue.test.ts.log` "MGEN-C-012.1 MGEN-C-012.2 MGEN-C-020.1 MGEN-C-021.1 MGEN-C-021.2 MGEN-C-022.1 vector:mgen_queue/q-010 a repeated key on "; `src_media_test_jobs-queue.test.ts.log` "MGEN-C-022.1 with the queue at its limit a submission is refused with queue_full and the queue length is unchanged"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: With the queue at `value:mgen.queue.max_jobs`, a submission is refused with `queue_full` and the queue length is unchanged. Preconditions: comfy-stub holds renders; `value:mgen.queue.max_jobs` minus one jobs queued or running. Observed: `last` is accepted (boundary); `over` is refused with `queue_full` and `${string:mgen.error.queue_full}`; `after` equals `full`. Model: `mgen_queue/q-005`, `q-006`...

## MGEN-C-022.2

- Result: **pass**
- Method: `flow:mgen-forward-queue-order`
- Tests run (all passed): `src_media_test_forward-queue.test.ts.log` "MGEN-C-022.2 a forwarded submission to a full media host is refused queue_full on the forwarding device and changes noth"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A forwarded submission to a full media host is refused with `queue_full` on the forwarding device. Preconditions: link-pair; H has one job queued behind a running job, both from H's own chat (comfy-stub renders slowly). Observed: with H's queue full, F's submission is refused with `queue_full` and `${string:mgen.error.queue_full}` on F, and H's queue length is unchanged (MGEN-C-022.2)

## MGEN-C-030.1

- Result: **pass**
- Method: `flow:mgen-swap-once-per-queue`
- Tests run (all passed): `src_media_test_gpu-swap.test.ts.log` "MGEN-C-030.1 the chat model is unloaded before the backend starts the first render of a queue"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: The chat model is unloaded before the backend starts the first render of a queue. Preconditions: chat-model loaded with options O; ComfyUI address local, `${string:mgen.settings.shares_gpu}` on, and the Settings > ComfyUI gate toggle left at its default (off), so a swap that depends on that toggle fails; renders take 2 s. Observed: the engine's unload completed before comfy-stub received j1's prom...

## MGEN-C-030.2

- Result: **pass**
- Method: `flow:mgen-swap-once-per-queue`
- Tests run (all passed): `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.4 vector:mgen_gpu_hold/gh-001 one queue of three jobs: one unload, one reload with same options"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_gpu-swap.test.ts.log` "MGEN-C-030.2 three jobs queued back to back cause exactly one unload and one reload"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Three jobs queued back to back cause exactly one unload and one reload. Preconditions: chat-model loaded with options O; ComfyUI address local, `${string:mgen.settings.shares_gpu}` on, and the Settings > ComfyUI gate toggle left at its default (off), so a swap that depends on that toggle fails; renders take 2 s. Observed: for j1 to j3 the engine log has exactly one unload and one load (MGEN-C-030....

## MGEN-C-030.3

- Result: **pass**
- Method: `flow:mgen-swap-once-per-queue`
- Tests run (all passed): `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.3 MGEN-C-030.5 vector:mgen_gpu_hold/gh-002 the queue re-acquiring for later jobs never unloads again"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-030.3 vector:mgen_queue_phase/qp-003 a job accepted during the run keeps the phase running"; `src_media_test_gpu-swap.test.ts.log` "MGEN-C-030.3 a job accepted while the queue is still running runs before the reload"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A job accepted while the queue is still running runs before the reload. Preconditions: chat-model loaded with options O; ComfyUI address local, `${string:mgen.settings.shares_gpu}` on, and the Settings > ComfyUI gate toggle left at its default (off), so a swap that depends on that toggle fails; renders take 2 s. Observed: j4, accepted during the run, started before that load (MGEN-C-030.3)

## MGEN-C-030.4

- Result: **pass**
- Method: `flow:mgen-swap-once-per-queue`
- Tests run (all passed): `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.4 vector:mgen_gpu_hold/gh-001 one queue of three jobs: one unload, one reload with same options"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_gpu-swap.test.ts.log` "MGEN-C-030.4 after the queue drains the loaded model is the one unloaded, with the same load options"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: After the queue drains, the loaded model is the one unloaded, with the same load options. Preconditions: chat-model loaded with options O; ComfyUI address local, `${string:mgen.settings.shares_gpu}` on, and the Settings > ComfyUI gate toggle left at its default (off), so a swap that depends on that toggle fails; renders take 2 s. Observed: the model loaded afterwards is the unloaded one with optio...

## MGEN-C-030.5

- Result: **pass**
- Method: `flow:mgen-swap-once-per-queue`
- Tests run (all passed): `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.3 MGEN-C-030.5 vector:mgen_gpu_hold/gh-002 the queue re-acquiring for later jobs never unloads again"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_gpu-swap.test.ts.log` "MGEN-C-030.5 a steady stream of jobs keeps the model unloaded until the queue is empty, with no forced reload"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A steady stream of jobs keeps the model unloaded until the queue is empty, with no forced reload in between. Preconditions: chat-model loaded with options O; ComfyUI address local, `${string:mgen.settings.shares_gpu}` on, and the Settings > ComfyUI gate toggle left at its default (off), so a swap that depends on that toggle fails; renders take 2 s. Observed: during the 20-job stream, which never l...

## MGEN-C-030.6

- Result: **pass**
- Method: `flow:mgen-queue-phase`
- Tests run (all passed): `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-030.6 MGEN-C-030.7 vector:mgen_queue_phase/qp-001 one job with a swap: the job's end comes first, then reloading,"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-021.4 MGEN-C-030.6 MGEN-C-030.7 MGEN-C-030.8 vector:mgen_queue_phase/qp-006 interruption: a job accepted while re"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-021.4 MGEN-C-030.6 MGEN-C-030.7 MGEN-C-030.8 vector:mgen_queue_phase/qp-007 a model load event with no swap pendi"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-021.4 MGEN-C-030.6 MGEN-C-030.7 MGEN-C-030.8 vector:mgen_queue_phase/qp-008 a second run reloads again"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-021.4 MGEN-C-030.6 MGEN-C-030.7 MGEN-C-030.8 vector:mgen_queue_phase/qp-013 no swap: the gate node holding at the"; `src_media_test_gpu-queue-phase.test.ts.log` "MGEN-C-030.6 the first job reports freeing_gpu while unloading and the last job ends done before the model is loaded aga"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: The first job reports stage freeing_gpu while unloading, and the last job ends done, with its end event sent, before the swapped-out model has finished loading again. Preconditions: chat-model M loaded with options O; ComfyUI address local and `${string:mgen.settings.shares_gpu}` on; every load of M delayed by 5 s; comfy-stub holds every render until released; gate-node driver with the Settings > ...

## MGEN-C-030.7

- Result: **pass**
- Method: `flow:mgen-queue-phase`
- Tests run (all passed): `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-030.6 MGEN-C-030.7 vector:mgen_queue_phase/qp-001 one job with a swap: the job's end comes first, then reloading,"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-021.4 MGEN-C-030.6 MGEN-C-030.7 MGEN-C-030.8 vector:mgen_queue_phase/qp-006 interruption: a job accepted while re"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-021.4 MGEN-C-030.6 MGEN-C-030.7 MGEN-C-030.8 vector:mgen_queue_phase/qp-007 a model load event with no swap pendi"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-021.4 MGEN-C-030.6 MGEN-C-030.7 MGEN-C-030.8 vector:mgen_queue_phase/qp-008 a second run reloads again"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-021.4 MGEN-C-030.6 MGEN-C-030.7 MGEN-C-030.8 vector:mgen_queue_phase/qp-013 no swap: the gate node holding at the"; `src_media_test_gpu-queue-phase.test.ts.log` "MGEN-C-030.7 while the swapped-out model loads again the phase reads reloading naming the model and no job reads a non-e"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: While the swapped-out model is loading again after the last job, the queue phase reads reloading with `string:mgen.stage.reloading` naming the model, and no job reads a non-end state. Preconditions: chat-model M loaded with options O; ComfyUI address local and `${string:mgen.settings.shares_gpu}` on; every load of M delayed by 5 s; comfy-stub holds every render until released; gate-node driver wit...

## MGEN-C-030.8

- Result: **pass**
- Method: `flow:mgen-queue-phase`
- Tests run (all passed): `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-034.2 MGEN-C-030.8 vector:mgen_gpu_hold/gh-007 a gate node acquire during a queue: no unload, and no load starts "; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-status-view.test.ts.log` "MGEN-C-080.10 MGEN-C-030.8 vector:mgen_status_view/sv-007 the queue drained while the gate node still holds: ComfyUI ren"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-021.4 MGEN-C-030.6 MGEN-C-030.7 MGEN-C-030.8 vector:mgen_queue_phase/qp-006 interruption: a job accepted while re"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-021.4 MGEN-C-030.6 MGEN-C-030.7 MGEN-C-030.8 vector:mgen_queue_phase/qp-007 a model load event with no swap pendi"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-021.4 MGEN-C-030.6 MGEN-C-030.7 MGEN-C-030.8 vector:mgen_queue_phase/qp-008 a second run reloads again"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-030.8 MGEN-C-021.4 vector:mgen_queue_phase/qp-009 the queue drains while the gate node still holds: idle, never r"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-030.8 vector:mgen_queue_phase/qp-010 interruption: a job accepted during the gate-only hold after the drain runs,"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-030.8 vector:mgen_queue_phase/qp-012 the gate node releases while a job accepted after the drain still runs: the "; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-021.4 MGEN-C-030.6 MGEN-C-030.7 MGEN-C-030.8 vector:mgen_queue_phase/qp-013 no swap: the gate node holding at the"; `src_media_test_gpu-queue-phase.test.ts.log` "MGEN-C-030.8 when the last job ends while the gate node holds, the phase reads idle, no load starts, and reloading follo"; `src_media_test_vectors-model-wait.test.ts.log` "MGEN-C-030.8 MGEN-C-031.8 vector:mgen_model_wait/mw-006 the queue drained while the gate node still holds: the phase is "; `src_media_test_vectors-model-wait.test.ts.log` "MGEN-C-030.8 MGEN-C-031.4 vector:mgen_model_wait/mw-007 the gate node released after the queue drained: the phase is rel"; `src/media/mgen-status-view.vectors.test.ts` "MGEN-C-080.10 MGEN-C-030.8 vector:mgen_status_view/sv-007 the queue drained while the gate node still holds: ComfyUI ren"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0) | cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: When the last job ends while the gate node still holds the GPU, the queue phase reads idle and never reloading, no model load starts, and once the gate node releases the phase reads reloading with `string:mgen.stage.reloading` naming the swapped-out model until it is loaded, then idle. Preconditions: chat-model M loaded with options O; ComfyUI address local and `${string:mgen.settings.shares_gpu}`...

## MGEN-C-031.1

- Result: **fail**
- Method: `flow:mgen-chat-held-during-swap`
- Tests run (all passed): `src_media_test_gpu-model-hold.test.ts.log` "MGEN-C-031.1 a chat request made during a swap is held and answered after the reload, with no error"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

The bound test (gpu-model-hold.test.ts, plain text chat turn and model_request) passes. The criterion is not met for every chat request: a chat turn carrying an image sent through the daemon's own chat route during a swap is refused at once with 409 `model_not_loaded` instead of held. QA probe `dexter-reports/media-generation/web-typescript/adc48dc8/probes/probe-c031-image-send.test.ts`, run twice (logs `probe-c031-image-send.log`, `.run2.log`), exit 1 both times:
```
PROBE control (text): {"status":200,"ct":"text/event-stream","text":""}
PROBE image send: {"status":409,"ct":"application/json","text":"{\"error\":{\"code\":\"model_not_loaded\",\"message\":\"Load a model first.\"}}"}
```
Cause: `turbollm/src/chat/chat-routes.ts:754` takes the hold only for `audio.length === 0 && images.length === 0 && !replyAudio`; any other send returns the router's refusal (line 755). The implementer's own RP-20 (REFACTOR-PROPOSALS.md) lists the same gap for voice clips, spoken replies, `/continue` on a voice recording, compact, side-work calls, auto-title, compaction summary, Code sessions and ext/routes.runs.ts; only the image case was reproduced here.

- Environment limits: see Environment above; scenario: A chat request made during a swap is held and answered after the reload, with no error. Preconditions: as flow:mgen-swap-once-per-queue; three jobs queued and the model unloaded. Observed: after the reload the request completes with a normal reply (MGEN-C-031.1)

## MGEN-C-031.2

- Result: **pass**
- Method: `flow:mgen-chat-held-during-swap`
- Tests run (all passed): `src_media_test_gpu-model-hold.test.ts.log` "MGEN-C-031.2 while a request is held the model wait state reads waiting with the queued count, dropping as jobs end"; `src_media_test_vectors-model-wait.test.ts.log` "MGEN-C-031.2 vector:mgen_model_wait/mw-001 jobs remain: waiting with the jobs left"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: While a request is held, the model wait state reads waiting with the current number of queued jobs, and the number drops as jobs end. Preconditions: as flow:mgen-swap-once-per-queue; three jobs queued and the model unloaded. Observed: while held the chat turn receives no error and stays open (no refusal, no retry advice); w1 reads waiting with `${string:mgen.chat.waiting_for_media}` and count 2, w...

## MGEN-C-031.3

- Result: **pass**
- Method: `flow:mgen-user-load-during-queue`
- Tests run (all passed): `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-031.3 vector:mgen_gpu_hold/gh-008 a load of X during the queue replaces the reload"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_gpu-model-hold.test.ts.log` "MGEN-C-031.3 a load of model X requested during the queue leaves X loaded after the drain, and M is not loaded"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A load of model X requested during the queue results in X loaded after the queue drains, and the unloaded model is not loaded. Preconditions: chat-model M loaded; a second model fixture X; two jobs queued and the model unloaded. Observed: the load of X waits (no failed-load state) and after the queue drains X is loaded with the requested options; the engine log has no load of M after the unload. M...

## MGEN-C-031.4

- Result: **pass**
- Method: `flow:mgen-held-through-reload`
- Tests run (all passed): `src_media_test_gpu-model-hold.test.ts.log` "MGEN-C-031.4 a request held after the last job ended reads reloading naming the model until the model is loaded and it i"; `src_media_test_vectors-model-wait.test.ts.log` "MGEN-C-031.4 vector:mgen_model_wait/mw-002 the queue drained and the model is loading again: reloading naming the model"; `src_media_test_vectors-model-wait.test.ts.log` "MGEN-C-030.8 MGEN-C-031.4 vector:mgen_model_wait/mw-007 the gate node released after the queue drained: the phase is rel"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A request still held after the last job ended and no holder of the GPU remains reads the model wait state as reloading with `string:mgen.stage.reloading` naming the model, until the model is loaded and the request is answered. Preconditions: as flow:mgen-queue-phase, with the load of M delayed by 10 s and the gate node not holding, so no holder remains once the job ends; one job rendering and the ...

## MGEN-C-031.5

- Result: **not run**
- Method: `measure:mgen-hold-without-time-limit`
- Tests run (all passed): `src_media_test_gpu-hold-time-limit.test.ts.log` "MGEN-C-031.5 a request held for over an hour is still held, not refused, and is answered after the reload"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

measure:mgen-hold-without-time-limit requires the desktop reference machine and a release build with a 65-minute real render. Neither is available here. A stand-in (gpu-hold-time-limit.test.ts: the hour on a ManualClock and mocked timers, POSIX stand-in engine) ran and passed; it is recorded as supporting evidence only. Note also that the measure's request kinds (chat_turn, model_request) are plain text; held image/voice sends fail (MGEN-C-031.1).

- Environment limits: see Environment above; scenario: A request that needs the model and is held for longer than any client or engine timeout this feature could set (one hour with a stubbed slow queue) is still held, not refused, and is answered after the reload. Preconditions: chat-model loaded and shares GPU on; comfy-stub runs one job for 65 minutes, sending a progress event every 5 s (so the gate's lease backstop is renewed and never fires); afte...

## MGEN-C-031.6

- Result: **fail**
- Method: `flow:mgen-gate-only-hold`
- Tests run (all passed): `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-031.6 vector:mgen_gpu_hold/gh-012 a gate-only hold: the gate node's acquire unloads and its release reloads the s"; `src_media_test_gpu-model-hold.test.ts.log` "MGEN-C-031.6 during a gate-only hold a chat request for the unloaded model is held and answered after the release and re"; `src_media_test_vectors-model-wait.test.ts.log` "MGEN-C-031.6 MGEN-C-031.7 vector:mgen_model_wait/mw-004 the gate node released and nothing queued: not held"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

The bound test (plain text turn naming M during a gate-only hold) passes. A chat turn carrying an image naming the model the gate unloaded is refused with 409 `model_not_loaded` during the gate-only hold instead of held. QA probe `dexter-reports/media-generation/web-typescript/adc48dc8/probes/probe-c031-gate-image-send.test.ts`, run twice (exit 1 both): `PROBE gate image send (M): {"status":409,...,"code":"model_not_loaded"}` while the plain text control is held (200, event stream). Same cause as MGEN-C-031.1 (`chat-routes.ts:754`).

- Environment limits: see Environment above; scenario: During a gate-only hold, a chat request for the model the gate unloaded is held, not refused, and is answered after the gate node releases the GPU and the model is loaded again. Preconditions: gate-node driver with the Settings > ComfyUI gate toggle on; chat-model M loaded with options O; a second model fixture X; the generation queue empty, so the queue phase stays idle throughout, except in run ...

## MGEN-C-031.7

- Result: **fail**
- Method: `flow:mgen-gate-only-hold`
- Tests run (all passed): `src_media_test_gpu-model-hold.test.ts.log` "MGEN-C-031.7 during a gate-only hold a request naming another model is held and proceeds only after the release"; `src_media_test_vectors-model-wait.test.ts.log` "MGEN-C-031.6 MGEN-C-031.7 vector:mgen_model_wait/mw-004 the gate node released and nothing queued: not held"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

The bound test (model_request naming X during a gate-only hold) passes. A chat turn carrying an image and naming the other model X is refused with 409 `model_not_loaded` during the gate-only hold instead of held. QA probe `dexter-reports/media-generation/web-typescript/adc48dc8/probes/probe-c031-gate-image-send.test.ts`, run twice (exit 1 both): `PROBE gate image send (X): {"status":409,...,"code":"model_not_loaded"}`. Same cause as MGEN-C-031.1.

- Environment limits: see Environment above; scenario: During a gate-only hold, a chat request naming a model other than the one the gate unloaded is held, not refused, and proceeds only after the gate node releases the GPU. Preconditions: gate-node driver with the Settings > ComfyUI gate toggle on; chat-model M loaded with options O; a second model fixture X; the generation queue empty, so the queue phase stays idle throughout, except in run after_dr...

## MGEN-C-031.8

- Result: **pass**
- Method: `flow:mgen-gate-only-hold`
- Tests run (all passed): `src_media_test_gpu-model-hold.test.ts.log` "MGEN-C-031.8 during a gate-only hold, also after the queue drained, a held request reads ComfyUI rendering and never rel"; `src_media_test_vectors-model-wait.test.ts.log` "MGEN-C-031.8 vector:mgen_model_wait/mw-003 gate-only hold: ComfyUI rendering"; `src_media_test_vectors-model-wait.test.ts.log` "MGEN-C-030.8 MGEN-C-031.8 vector:mgen_model_wait/mw-006 the queue drained while the gate node still holds: the phase is "
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: While a request is held during a gate-only hold, including after the queue drained while the gate node still holds, the model wait state reads `string:mgen.status.comfyui_rendering`, never reloading, and the request stays held. Preconditions: gate-node driver with the Settings > ComfyUI gate toggle on; chat-model M loaded with options O; a second model fixture X; the generation queue empty, so the...

## MGEN-C-032.1

- Result: **pass**
- Method: `flow:mgen-no-swap-cases`
- Tests run (all passed): `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-032.1 vector:mgen_gpu_hold/gh-003 no model loaded: no unload, no load"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-queue-phase.test.ts.log` "MGEN-C-032.1 vector:mgen_queue_phase/qp-004 no swap: the phase goes straight back to idle"; `src_media_test_gpu-swap.test.ts.log` "MGEN-C-032.1 with no model loaded a queue runs with no load or unload"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: With no model loaded, a queue runs with no load or unload. Preconditions: two runs: no chat model loaded; chat-model loaded with `${string:mgen.settings.shares_gpu}` off. Observed: with no model loaded the engine log shows no load and no unload and no job shows stage freeing_gpu (MGEN-C-032.1)

## MGEN-C-032.2

- Result: **pass**
- Method: `flow:mgen-no-swap-cases`
- Tests run (all passed): `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-032.2 vector:mgen_gpu_hold/gh-004 shares_gpu off: the model stays loaded"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-status-view.test.ts.log` "MGEN-C-032.2 vector:mgen_status_view/sv-005 a job renders with the model kept loaded: chip shown, no GPU held line"; `src_media_test_gpu-swap.test.ts.log` "MGEN-C-032.2 with shares GPU off the loaded model stays loaded during a render"; `src/media/mgen-status-view.vectors.test.ts` "MGEN-C-032.2 vector:mgen_status_view/sv-005 a job renders with the model kept loaded: chip shown, no GPU held line"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0) | cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: With `string:mgen.settings.shares_gpu` off, the loaded model stays loaded during a render. Preconditions: two runs: no chat model loaded; chat-model loaded with `${string:mgen.settings.shares_gpu}` off. Observed: with the setting off the model reads loaded at every sample during the renders, and the chip shows the job with no GPU held line in the panel (MGEN-C-032.2, `mgen_status_view/sv-005`)

## MGEN-C-032.3

- Result: **pass**
- Method: `contract:mgen-shares-gpu-default`
- Tests run (all passed): `src_media_test_vectors-shares-gpu-default.test.ts.log` "MGEN-C-032.3 vector:mgen_shares_gpu_default/sg-001 127.0.0.1"; `src_media_test_vectors-shares-gpu-default.test.ts.log` "MGEN-C-032.3 vector:mgen_shares_gpu_default/sg-002 localhost"; `src_media_test_vectors-shares-gpu-default.test.ts.log` "MGEN-C-032.3 vector:mgen_shares_gpu_default/sg-003 IPv6 loopback"; `src_media_test_vectors-shares-gpu-default.test.ts.log` "MGEN-C-032.3 vector:mgen_shares_gpu_default/sg-004 another machine"; `src_media_test_vectors-shares-gpu-default.test.ts.log` "MGEN-C-032.3 vector:mgen_shares_gpu_default/sg-005 this machine's own LAN address"; `src_media_test_vectors-shares-gpu-default.test.ts.log` "MGEN-C-032.3 vector:mgen_shares_gpu_default/sg-006 host name of another machine"; `src_media_test_vectors-shares-gpu-default.test.ts.log` "MGEN-C-032.3 vector:mgen_shares_gpu_default/sg-007 forwarding never shares"; `src_media_test_gpu-swap.test.ts.log` "MGEN-C-032.3 on a fresh configuration the shares GPU setting reads on for 127.0.0.1 and off for another machine"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: On a fresh configuration with address 127.0.0.1 the setting reads on, and with another machine's address it reads off. Preconditions: fresh configuration directory for each case. Observed: reads on for 127.0.0.1 and off for the other machine's address. The full rule (localhost, IPv6 loopback, this machine's own LAN address, forwarding): vector file `mgen_shares_gpu_default`.

## MGEN-C-033.1

- Result: **pass**
- Method: `flow:mgen-reload-failure`
- Tests run (all passed): `src_media_test_gpu-model-hold.test.ts.log` "MGEN-C-033.1 a forced reload failure shows the existing failed-load state and the held chat request ends with reload_fai"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A forced reload failure shows the existing failed-load state, and a held chat request ends with `string:mgen.error.reload_failed`. Preconditions: chat-model loaded; the model file made unreadable by the harness after the unload; two jobs queued; one chat turn (`chat_turn`) held. Observed: the existing failed-load state is shown (the same state and wording a failed manual load shows), and the held ...

## MGEN-C-033.2

- Result: **pass**
- Method: `flow:mgen-reload-failure`
- Tests run (all passed): `src_media_test_gpu-model-hold.test.ts.log` "MGEN-C-033.2 after a failed reload the queue media items are all still readable"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: After a failed reload, the queue's media items are all still readable. Preconditions: chat-model loaded; the model file made unreadable by the harness after the unload; two jobs queued; one chat turn (`chat_turn`) held. Observed: `after` reads queue phase idle (vector `mgen_queue_phase/qp-005`); every media item of both jobs reads with its bytes (MGEN-C-033.2)

## MGEN-C-034.1

- Result: **pass**
- Method: `flow:mgen-gate-node-shared-hold`
- Tests run (all passed): `src_media_test_gpu-gate-node.test.ts.log` "MGEN-C-034.1 a job starting while the gate node holds causes no unload, and the model is reloaded only after both releas"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-034.1 vector:mgen_gpu_hold/gh-005 a job starting while the gate node holds causes no unload; reload after both re"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-034.1 vector:mgen_gpu_hold/gh-006 the gate node releasing first still waits for the queue"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-status-view.test.ts.log` "MGEN-C-034.1 vector:mgen_status_view/sv-004 a job renders while the gate node also holds: the job's stage, not ComfyUI r"; `src/media/mgen-status-view.vectors.test.ts` "MGEN-C-034.1 vector:mgen_status_view/sv-004 a job renders while the gate node also holds: the job's stage, not ComfyUI r"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0) | cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: A job starting while the gate node holds the GPU causes no unload, and the model is reloaded only after both the job and the gate node release. Preconditions: chat-model loaded; the gate node's acquire and release are driven by the harness as ComfyUI would call them. Observed: in A one unload (from the gate acquire), none when the job starts, and the load comes only after both the job ended and th...

## MGEN-C-034.2

- Result: **pass**
- Method: `flow:mgen-gate-node-shared-hold`
- Tests run (all passed): `src_media_test_gpu-gate-node.test.ts.log` "MGEN-C-034.2 a gate node acquire during a running queue causes no unload and the drain does not reload while it holds"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-034.2 MGEN-C-030.8 vector:mgen_gpu_hold/gh-007 a gate node acquire during a queue: no unload, and no load starts "; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-model-wait.test.ts.log` "MGEN-C-034.2 vector:mgen_model_wait/mw-005 the gate node holds while jobs run: the queue decides, waiting with the jobs "
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A gate node acquire during a running queue causes no unload, and the queue's drain does not reload while the gate node still holds. Preconditions: chat-model loaded; the gate node's acquire and release are driven by the harness as ComfyUI would call them. Observed: in B one unload (from the queue), none at the gate acquire, and no load at the queue's drain while the gate holds, one load after the ...

## MGEN-C-034.3

- Result: **not run**
- Method: `measure:mgen-long-render-lease`
- Tests run (all passed): `src_media_test_gpu-lease.test.ts.log` "MGEN-C-034.3 a video render longer than the gate lease backstop is not cut short by the backstop"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

measure:mgen-long-render-lease requires the desktop reference machine and a release build with the lease backstop shortened, and a 3-minute real render. Not available here. A stand-in (gpu-lease.test.ts, mocked timers, TURBOLLM_COMFY_LEASE_MIN override, control run with a silent render) ran and passed; supporting evidence only.

- Environment limits: see Environment above; scenario: A video render longer than the gate's lease backstop is not cut short by the backstop. Preconditions: chat-model loaded; submit a text to video job whose comfy-stub render lasts 3 minutes and sends a progress event every 5 s; record engine load events and the job's end. Observed: pass when no engine load occurs before the job ends and the job ends done. A control run with comfy-stub silent for 2 m...

## MGEN-C-034.4

- Result: **pass**
- Method: `flow:mgen-release-during-unload`
- Tests run (all passed): `src_engines_comfy-guard.swap.test.ts.log` "MGEN-C-034.4 a release landing while the render kills a starting load leaves no holder: the model is loaded again and re"; `src_media_test_gpu-gate-node.test.ts.log` "MGEN-C-034.4 a gate node release arriving while its own acquire is still unloading leaves no holder and the model is loa"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-034.4 vector:mgen_gpu_hold/gh-014 a gate node release arriving while its own acquire is still unloading leaves no"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-034.4 vector:mgen_gpu_hold/gh-015 boundary: the same release arriving just after unloading ends gives the same re"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A gate node release that arrives while that gate node's own acquire is still unloading the model leaves no holder: the model is loaded again once unloading ends, and a later model load is not held. Preconditions: chat-model M loaded with options O; a second model fixture X; ComfyUI address local and `${string:mgen.settings.shares_gpu}` on; the gate toggle on; every unload delayed by 5 s; comfy-stu...

## MGEN-C-034.5

- Result: **pass**
- Method: `flow:mgen-release-during-unload`
- Tests run (all passed): `src_media_test_gpu-gate-node.test.ts.log` "MGEN-C-034.5 a gate node release arriving while the queue acquire is still unloading leaves the queue the only holder"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-034.5 vector:mgen_gpu_hold/gh-016 a gate node release arriving while the queue's acquire is still unloading leave"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-034.5 vector:mgen_gpu_hold/gh-017 a stray gate node release during the queue's unload changes nothing"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A gate node release that arrives while the queue's acquire is still unloading the model leaves the queue as the only holder: no reload starts, and the queue's own release afterwards loads the model again. Preconditions: chat-model M loaded with options O; a second model fixture X; ComfyUI address local and `${string:mgen.settings.shares_gpu}` on; the gate toggle on; every unload delayed by 5 s; co...

## MGEN-C-034.6

- Result: **pass**
- Method: `flow:mgen-own-prompts-skip-gate`
- Tests run (all passed): `src_media_test_gpu-gate-node.test.ts.log` "MGEN-C-034.6 a TurboLLM job makes the installed gate node send no acquire and no release, and the hold reason reads queu"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: With the gate toggle on and the gate node installed, a TurboLLM job's render makes the gate node send no acquire and no release, and the GPU hold reason reads queue only throughout the job. Preconditions: gate-node host with the gate toggle on and the gate node of this release installed; chat-model M loaded with options O, every load of M delayed by 5 s; `${string:mgen.settings.shares_gpu}` on; co...

## MGEN-C-035.1

- Result: **pass**
- Method: `flow:mgen-restart-waits-on-hold`
- Tests run (all passed): `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-035.1 vector:mgen_gpu_hold/gh-018 a same-engine restart during a queue starts nothing until the queue releases, t"; `src_media_test_gpu-start-paths.test.ts.log` "MGEN-C-035.1 a same-engine Restart during a queue render starts no model process until the last job ends, then loads M o"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: During a render while the queue holds the GPU, the Engines card's Restart on the same engine starts no model process until the last job ends, and then loads the model once, in place of the reload. Preconditions: chat-model M loaded with options O on engine A; a second engine B registered that can run M; a second model fixture X; ComfyUI address local and `${string:mgen.settings.shares_gpu}` on; co...

## MGEN-C-035.2

- Result: **pass**
- Method: `flow:mgen-restart-waits-on-hold`
- Tests run (all passed): `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-035.2 vector:mgen_gpu_hold/gh-019 a same-engine restart during a gate-only hold starts nothing until the gate nod"; `src_media_test_gpu-start-paths.test.ts.log` "MGEN-C-035.2 a same-engine Restart during a gate-only hold starts no model process until the gate node releases"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: During a gate-only hold, the Engines card's Restart on the same engine starts no model process until the gate node releases the GPU. Preconditions: chat-model M loaded with options O on engine A; a second engine B registered that can run M; a second model fixture X; ComfyUI address local and `${string:mgen.settings.shares_gpu}` on; comfy-stub holds renders until released; process probe records eve...

## MGEN-C-035.3

- Result: **pass**
- Method: `flow:mgen-restart-waits-on-hold`
- Tests run (all passed): `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-035.3 vector:mgen_gpu_hold/gh-020 a load while the queue holds starts nothing before the release"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-035.3 vector:mgen_gpu_hold/gh-021 a restart on another engine while the queue holds starts nothing before the rel"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-035.3 vector:mgen_gpu_hold/gh-022 with the queue and the gate node both holding, a restart waits for the last of "; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-035.3 vector:mgen_gpu_hold/gh-023 a start during an unload in progress waits for the unload and the release"; `src_media_test_gpu-start-paths.test.ts.log` "MGEN-C-035.3 while the queue holds, a load, a restart on another engine and a same-engine restart start nothing before t"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: While the queue holds the GPU, a model load, a restart on another engine and a restart on the same engine each start no model process before the last holder releases. Preconditions: chat-model M loaded with options O on engine A; a second engine B registered that can run M; a second model fixture X; ComfyUI address local and `${string:mgen.settings.shares_gpu}` on; comfy-stub holds renders until r...

## MGEN-C-035.4

- Result: **pass**
- Method: `flow:mgen-restart-failure`
- Tests run (all passed): `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-035.4 vector:mgen_gpu_hold/gh-024 a same-engine restart that fails with no hold reads failed, never loaded"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-035.4 vector:mgen_gpu_hold/gh-025 a same-engine restart held by the queue that fails after the release reads fail"; `src_media_test_gpu-start-paths.test.ts.log` "MGEN-C-035.4 a same-engine restart that fails, with no hold or after being held, shows the failed-load state and never s"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A same-engine restart that fails, with no hold or after being held, shows the existing failed-load state with its reason, and no success is reported for it. Preconditions: chat-model M loaded on engine A; desktop browser on the Engines screen; subscriber s1 on the event channel; comfy-stub holds renders until released; two runs, each after the harness makes M's next load fail: no_hold (nothing hol...

## MGEN-C-040.1

- Result: **pass**
- Method: `flow:mgen-progress-events`
- Tests run (all passed): `src_media_test_progress-events.test.ts.log` "MGEN-C-040.1 a rendering job sends events carrying step, total and percent"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A rendering job's events carry step, total and percent. Preconditions: comfy-stub script: two sampling passes of 20 steps each, whose own step count restarts at 1 for the second pass; then one run that fails. Observed: rendering events carry step, total and percent (MGEN-C-040.1)

## MGEN-C-040.2

- Result: **pass**
- Method: `flow:mgen-progress-events`
- Tests run (all passed): `src_media_test_vectors-percent.test.ts.log` "MGEN-C-040.2 vector:mgen_percent/pc-001 rising"; `src_media_test_vectors-percent.test.ts.log` "MGEN-C-040.2 vector:mgen_percent/pc-002 second sampling pass computes lower: held"; `src_media_test_vectors-percent.test.ts.log` "MGEN-C-040.2 vector:mgen_percent/pc-003 repeated value"; `src_media_test_vectors-percent.test.ts.log` "MGEN-C-040.2 vector:mgen_percent/pc-004 over 100 is clamped"; `src_media_test_vectors-percent.test.ts.log` "MGEN-C-040.2 vector:mgen_percent/pc-005 fractional values are kept"; `src_media_test_progress-events.test.ts.log` "MGEN-C-040.2 the percent sent never decreases across a second sampling pass and never passes 100"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: The percent sent never decreases during a job, including across several sampling passes. Preconditions: comfy-stub script: two sampling passes of 20 steps each, whose own step count restarts at 1 for the second pass; then one run that fails. Observed: the percent sequence never decreases across the second pass and does not exceed 100 (MGEN-C-040.2, rule `mgen_percent`)

## MGEN-C-040.3

- Result: **pass**
- Method: `flow:mgen-progress-events`
- Tests run (all passed): `src_media_test_progress-events.test.ts.log` "MGEN-C-040.3 each job sends exactly one end event, with its media item IDs when done or category and reason when failed"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A job sends exactly one end event, and it carries the media item IDs when done or the category and reason when failed. Preconditions: comfy-stub script: two sampling passes of 20 steps each, whose own step count restarts at 1 for the second pass; then one run that fails. Observed: each job sends exactly one end event: ok's carries its media item IDs, bad's carries `backend_failed` and its reason, ...

## MGEN-C-041.1

- Result: **pass**
- Method: `flow:mgen-snapshot-on-subscribe`
- Tests run (all passed): `src_media_test_progress-events.test.ts.log` "MGEN-C-041.1 a status read mid-render returns stage, step, percent and a latest preview reference that reads as an image"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A status read mid-render returns the current stage, step, percent and a reference to the latest preview. Preconditions: comfy-stub renders 40 steps at 250 ms with a preview every 2 steps; one subscriber from the start. Observed: the status read returns stage rendering, the current step and percent and a reference to the latest preview that reads as an image (MGEN-C-041.1)

## MGEN-C-041.2

- Result: **pass**
- Method: `flow:mgen-snapshot-on-subscribe`
- Tests run (all passed): `src_media_test_progress-events.test.ts.log` "MGEN-C-041.2 a client subscribing mid-render first receives a snapshot equal to the status read"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A client that subscribes mid-render first receives a snapshot equal to the status read. Preconditions: comfy-stub renders 40 steps at 250 ms with a preview every 2 steps; one subscriber from the start. Observed: the first message `late` receives is a snapshot equal to `read` (MGEN-C-041.2)

## MGEN-C-041.3

- Result: **pass**
- Method: `flow:mgen-snapshot-on-subscribe`
- Tests run (all passed): `src_media_test_progress-events.test.ts.log` "MGEN-C-041.3 three clients following one job report the same stage and step at each event"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Two clients following one job report the same stage and step at the same moment. Preconditions: comfy-stub renders 40 steps at 250 ms with a preview every 2 steps; one subscriber from the start. Observed: from then on, at each event, `late`, `second` and the first subscriber report the same stage and step (MGEN-C-041.3)

## MGEN-C-042.1

- Result: **pass**
- Method: `flow:mgen-preview-delivery`
- Tests run (all passed): `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 vector:mgen_preview_judge/pv-001 judge self-check: one frame arrives and is delivered"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 MGEN-C-042.2 MGEN-C-042.3 vector:mgen_preview_judge/pv-006 judge self-check: a frame delivered twice fails"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 MGEN-C-042.2 MGEN-C-042.3 vector:mgen_preview_judge/pv-007 judge self-check: a frame delivered before it ar"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 MGEN-C-042.2 MGEN-C-042.3 vector:mgen_preview_judge/pv-008 judge self-check: two deliveries exactly one sec"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 vector:mgen_preview_judge/pv-001 throttle over these arrivals passes the judge: one frame arrives and is de"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 MGEN-C-042.2 MGEN-C-042.3 vector:mgen_preview_judge/pv-006 throttle over these arrivals passes the judge: a"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 MGEN-C-042.2 MGEN-C-042.3 vector:mgen_preview_judge/pv-007 throttle over these arrivals passes the judge: a"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 MGEN-C-042.2 MGEN-C-042.3 vector:mgen_preview_judge/pv-008 throttle over these arrivals passes the judge: t"; `src_media_test_progress-events.test.ts.log` "MGEN-C-042.1 a subscriber receives a preview frame after the backend sends one"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A subscriber receives a preview frame after the backend sends one. Preconditions: comfy-stub sends 10 preview frames per second for 30 s; subscriber p1 reads normally; subscriber p2 stops reading its stream for 10 s from second 5, then resumes. Observed: p1 received a frame after comfy-stub sent its first (MGEN-C-042.1)

## MGEN-C-042.2

- Result: **pass**
- Method: `flow:mgen-preview-delivery`
- Tests run (all passed): `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.2 vector:mgen_preview_judge/pv-002 judge self-check: ten frames a second, two delivered"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.2 vector:mgen_preview_judge/pv-003 judge self-check: three deliveries inside one second fail"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 MGEN-C-042.2 MGEN-C-042.3 vector:mgen_preview_judge/pv-006 judge self-check: a frame delivered twice fails"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 MGEN-C-042.2 MGEN-C-042.3 vector:mgen_preview_judge/pv-007 judge self-check: a frame delivered before it ar"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 MGEN-C-042.2 MGEN-C-042.3 vector:mgen_preview_judge/pv-008 judge self-check: two deliveries exactly one sec"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.2 vector:mgen_preview_judge/pv-002 throttle over these arrivals passes the judge: ten frames a second, two de"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.2 vector:mgen_preview_judge/pv-003 throttle over these arrivals passes the judge: three deliveries inside one"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 MGEN-C-042.2 MGEN-C-042.3 vector:mgen_preview_judge/pv-006 throttle over these arrivals passes the judge: a"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 MGEN-C-042.2 MGEN-C-042.3 vector:mgen_preview_judge/pv-007 throttle over these arrivals passes the judge: a"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 MGEN-C-042.2 MGEN-C-042.3 vector:mgen_preview_judge/pv-008 throttle over these arrivals passes the judge: t"; `src_media_test_progress-preview.test.ts.log` "MGEN-C-042.2 a subscriber receives at most value:mgen.preview.max_per_s preview frames per second, each the newest"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A subscriber receives at most `value:mgen.preview.max_per_s` preview frames per second per job. Preconditions: comfy-stub sends 10 preview frames per second for 30 s; subscriber p1 reads normally; subscriber p2 stops reading its stream for 10 s from second 5, then resumes. Observed: p1's and p2's logs, with comfy-stub's send log as `arrived`, pass vector judge `mgen_preview_judge`: no more than `v...

## MGEN-C-042.3

- Result: **pass**
- Method: `flow:mgen-preview-delivery`
- Tests run (all passed): `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.3 vector:mgen_preview_judge/pv-004 judge self-check: after a ten second stall only the newest frame is delive"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.3 vector:mgen_preview_judge/pv-005 judge self-check: a backlog delivered after a stall fails"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 MGEN-C-042.2 MGEN-C-042.3 vector:mgen_preview_judge/pv-006 judge self-check: a frame delivered twice fails"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 MGEN-C-042.2 MGEN-C-042.3 vector:mgen_preview_judge/pv-007 judge self-check: a frame delivered before it ar"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 MGEN-C-042.2 MGEN-C-042.3 vector:mgen_preview_judge/pv-008 judge self-check: two deliveries exactly one sec"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.3 vector:mgen_preview_judge/pv-004 throttle over these arrivals passes the judge: after a ten second stall on"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.3 vector:mgen_preview_judge/pv-005 throttle over these arrivals passes the judge: a backlog delivered after a"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 MGEN-C-042.2 MGEN-C-042.3 vector:mgen_preview_judge/pv-006 throttle over these arrivals passes the judge: a"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 MGEN-C-042.2 MGEN-C-042.3 vector:mgen_preview_judge/pv-007 throttle over these arrivals passes the judge: a"; `src_media_test_vectors-preview-judge.test.ts.log` "MGEN-C-042.1 MGEN-C-042.2 MGEN-C-042.3 vector:mgen_preview_judge/pv-008 throttle over these arrivals passes the judge: t"; `src_media_test_progress-preview.test.ts.log` "MGEN-C-042.3 a subscriber that stalls for ten seconds then resumes gets the latest frame, not the ones it missed"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A subscriber that stalls for ten seconds then resumes receives the latest frame, not the frames it missed. Preconditions: comfy-stub sends 10 preview frames per second for 30 s; subscriber p1 reads normally; subscriber p2 stops reading its stream for 10 s from second 5, then resumes. Observed: and after p2's stall its first frame is the newest at that moment, with no missed frames delivered (MGEN-...

## MGEN-C-042.4

- Result: **pass**
- Method: `inspect:mgen-preview-not-stored`
- Tests run (all passed): `src_media_test_progress-preview.test.ts.log` "MGEN-C-042.4 after a job ends no preview frame of it remains in storage or can be read"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: After a job ends, no preview frame of it remains in TurboLLM's storage or can be read. Preconditions: during a render with previews, record the preview reference from a status read; after the job ends, storage probe lists every file the daemon wrote during the job, and the preview reference is read again. Observed: no file written during the job holds preview bytes (compared by hash with every fra...

## MGEN-C-043.1

- Result: **pass**
- Method: `flow:mgen-cancel`
- Tests run (all passed): `src_media_test_progress-cancel.test.ts.log` "MGEN-C-043.1 cancelling a queued job removes it from the queue, it ends cancelled and its prompt never reaches ComfyUI"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-001 happy path with a swap"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-002 no swap skips freeing_gpu"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-043.1 vector:mgen_job_state/js-003 cancel while queued"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-007 cancel on a failed job answers failed"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-008 a done after failed is dropped"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-009 cancel while saving interrupts once and"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Cancelling a queued job removes it from the queue and it ends cancelled. Preconditions: chat-model loaded; shares GPU on; comfy-stub renders 30 steps at 200 ms and writes `fixtures/output-with-metadata.png`. Observed: q leaves the queue and ends cancelled, and comfy-stub never received its prompt (MGEN-C-043.1)

## MGEN-C-043.2

- Result: **pass**
- Method: `flow:mgen-cancel`
- Tests run (all passed): `src_media_test_progress-cancel.test.ts.log` "MGEN-C-043.2 cancelling a running job interrupts the backend render and the next queued job starts"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Cancelling a running job interrupts the backend render, and the next queued job starts. Preconditions: chat-model loaded; shares GPU on; comfy-stub renders 30 steps at 200 ms and writes `fixtures/output-with-metadata.png`. Observed: r's cancel reaches comfy-stub as an interrupt for r's prompt and n then starts (MGEN-C-043.2)

## MGEN-C-043.3

- Result: **pass**
- Method: `flow:mgen-cancel`
- Tests run (all passed): `src_media_test_progress-cancel.test.ts.log` "MGEN-C-043.3 a cancelled job leaves no media item and no output file, also when cancelled while saving"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A cancelled job leaves no media item and no output file. Preconditions: chat-model loaded; shares GPU on; comfy-stub renders 30 steps at 200 ms and writes `fixtures/output-with-metadata.png`. Observed: r and n have no media item and storage probe finds no output file for them (MGEN-C-043.3)

## MGEN-C-043.4

- Result: **pass**
- Method: `flow:mgen-cancel`
- Tests run (all passed): `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-043.4 vector:mgen_gpu_hold/gh-010 cancelling the only job releases and reloads"; `src_media_test_vectors-gpu-hold.test.ts.log` "MGEN-C-030.2 MGEN-C-030.3 MGEN-C-030.4 MGEN-C-030.5 MGEN-C-030.8 MGEN-C-031.3 MGEN-C-031.6 MGEN-C-032.1 MGEN-C-032.2 MGE"; `src_media_test_gpu-swap.test.ts.log` "MGEN-C-043.4 cancelling the only job of a queue loads the swapped-out model again"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Cancelling the only job of a queue loads the swapped-out model again. Preconditions: chat-model loaded; shares GPU on; comfy-stub renders 30 steps at 200 ms and writes `fixtures/output-with-metadata.png`. Observed: cancelling n, the last job, is followed by a load of the unloaded model (MGEN-C-043.4, model `mgen_gpu_hold/gh-010`)

## MGEN-C-043.5

- Result: **pass**
- Method: `flow:mgen-forward-cancel`
- Tests run (all passed): `src_media_test_forward-link-drop.test.ts.log` "MGEN-C-043.5 cancelling a forwarded job on the forwarding device cancels it on the media host, also when the cancel wait"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Cancelling a forwarded job on the forwarding device cancels it on the media host. Preconditions: link-pair; a forwarded job rendering on H. Observed: H's job ends cancelled, comfy-stub recorded one interrupt for it, and F shows cancelled. With the link cut at the moment of cancel, the cancel is delivered after reconnect and the same outcome follows (unless the job finished meanwhile, in which case...

## MGEN-C-044.1

- Result: **pass**
- Method: `contract:mgen-ended-job-absorbs`
- Tests run (all passed): `src_media_test_progress-cancel.test.ts.log` "MGEN-C-044.1 cancel on a done job leaves it done with its media and answers done"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-001 happy path with a swap"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-002 no swap skips freeing_gpu"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-044.1 vector:mgen_job_state/js-005 cancel on a done job"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-007 cancel on a failed job answers failed"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-008 a done after failed is dropped"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-009 cancel while saving interrupts once and"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Cancel on a done job leaves it done with its media and answers done. Preconditions: comfy-stub scripted to keep sending progress and an output file for 2 s after it receives an interrupt. Observed: cancelling done job b answers done, and b's media items still read (MGEN-C-044.1)

## MGEN-C-044.2

- Result: **pass**
- Method: `contract:mgen-ended-job-absorbs`
- Tests run (all passed): `src_media_test_progress-cancel.test.ts.log` "MGEN-C-044.2 two cancels of one running job produce one cancelled state and one backend interrupt"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-001 happy path with a swap"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-002 no swap skips freeing_gpu"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-044.2 vector:mgen_job_state/js-006 two cancels of a running job"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-007 cancel on a failed job answers failed"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-008 a done after failed is dropped"; `src_media_test_vectors-job-state.test.ts.log` "MGEN-C-013.5 MGEN-C-043.1 MGEN-C-044.1 MGEN-C-044.2 vector:mgen_job_state/js-009 cancel while saving interrupts once and"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Two cancels of one running job produce one cancelled state and one backend interrupt. Preconditions: comfy-stub scripted to keep sending progress and an output file for 2 s after it receives an interrupt. Observed: comfy-stub recorded exactly one interrupt for a, and both cancel answers state cancelled (MGEN-C-044.2)

## MGEN-C-050.1

- Result: **pass**
- Method: `inspect:mgen-media-bytes-and-record`
- Tests run (all passed): `src_media_test_progress-outputs.test.ts.log` "MGEN-C-050.1 a done job's media file is byte-identical to ComfyUI's file, embedded prompt and workflow included"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A done job's media file is byte-identical to the file ComfyUI produced, including its embedded prompt and workflow metadata. Preconditions: comfy-stub writes `fixtures/output-with-metadata.png` for job one and both `output-with-metadata.png` and `output-second.png` for job two, and delays each view download by 2 s; the harness polls the job status every 50 ms and, at the first done observation, re...

## MGEN-C-050.2

- Result: **pass**
- Method: `inspect:mgen-media-bytes-and-record`
- Tests run (all passed): `src_media_test_progress-outputs.test.ts.log` "MGEN-C-050.2 a workflow that writes two images yields two media items on one job"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A workflow that writes two images yields two media items on one job. Preconditions: comfy-stub writes `fixtures/output-with-metadata.png` for job one and both `output-with-metadata.png` and `output-second.png` for job two, and delays each view download by 2 s; the harness polls the job status every 50 ms and, at the first done observation, reads every media item. Observed: job two has two media it...

## MGEN-C-050.3

- Result: **fail**
- Method: `inspect:mgen-media-bytes-and-record`
- Tests run (all passed): `src_media_test_progress-outputs.test.ts.log` "MGEN-C-050.3 each media item record holds job, origin, mode, resolved parameters, workflow, type, size, dimensions and c"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

The bound test (progress-outputs.test.ts) checks only an image item (width 8, height 8, duration null) and passes. The criterion requires each item record to hold "width, height, duration for video". The store never records them for a video: `turbollm/src/media/store/media-store.ts:243` sets `durationS: null` for every item, and width/height come from `imageDimensions` (`store/image-dimensions.ts:18-23`), which returns null for any type other than PNG, GIF, JPEG and WebP. A done text-to-video or image-to-video job therefore records width, height and duration as null. Verified by code inspection; no bound test submits a video job and reads its item record.

- Environment limits: see Environment above; scenario: Each media item record holds its job ID, origin, mode, resolved parameters, workflow name and version, media type, byte size, width, height, duration for video, and created time. Preconditions: comfy-stub writes `fixtures/output-with-metadata.png` for job one and both `output-with-metadata.png` and `output-second.png` for job two, and delays each view download by 2 s; the harness polls the job sta...

## MGEN-C-050.4

- Result: **pass**
- Method: `inspect:mgen-media-bytes-and-record`
- Tests run (all passed): `src_media_test_progress-outputs.test.ts.log` "MGEN-C-050.4 a done job is observed only after all of its media items can be read"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A done job's state is observed only after all of its media items can be read. Preconditions: comfy-stub writes `fixtures/output-with-metadata.png` for job one and both `output-with-metadata.png` and `output-second.png` for job two, and delays each view download by 2 s; the harness polls the job status every 50 ms and, at the first done observation, reads every media item. Observed: every item read...

## MGEN-C-051.1

- Result: **pass**
- Method: `flow:mgen-output-rejection`
- Tests run (all passed): `src_media_test_progress-outputs.test.ts.log` "MGEN-C-051.1 a backend output whose content is text ends the job failed with output_unsupported, whatever its name or ty"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-001 PNG input"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-002 JPEG input"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-003 WebP input"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-051.1 vector:mgen_content_type/ct-007 backend output that is text named out.png"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-008 backend MP4 output"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-009 backend WebM output"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-010 backend GIF output is an image"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-012 registered PNG"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-013 empty file"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-014 RIFF that is not WebP (WAV audio)"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A backend output whose content is text, whatever its name or declared type, ends the job failed with `output_unsupported`. Preconditions: size-limit files generated; comfy-stub runs: job one outputs `fixtures/output-text-named.png` labelled image/png; job two streams `media-over-limit.mp4` (`value:mgen.media.max_bytes` plus one byte), slowly; job three streams `media-at-limit.mp4`. Observed: one e...

## MGEN-C-051.2

- Result: **pass**
- Method: `flow:mgen-output-rejection`
- Tests run (all passed): `src_media_test_vectors-media-limit.test.ts.log` "MGEN-C-051.2 vector:mgen_media_limit/ml-002 backend output one byte over"; `src_media_test_vectors-media-limit.test.ts.log` "MGEN-C-051.2 MGEN-C-055.2 MGEN-C-055.3 vector:mgen_media_limit/ml-005 the 25 MiB input image limit does not apply to reg"; `src_media_test_vectors-media-limit.test.ts.log` "MGEN-C-051.2 MGEN-C-055.2 MGEN-C-055.3 vector:mgen_media_limit/ml-006 the 25 MiB input image limit does not apply to bac"; `src_media_test_progress-outputs.test.ts.log` "MGEN-C-051.2 a backend output over value:mgen.output.max_bytes ends failed with output_too_large and leaves no partial f"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

The bound test asserts failed/output_too_large, the reason string, no item and no media, partial or temporary file. The "daemon stopped reading at the cap" observation is not asserted by the test; verified by inspection: `store/media-files.ts:46,132` stops the stream with MediaTooLargeError past the cap. The at-limit boundary job is covered by MGEN-C-055.3.

- Environment limits: see Environment above; scenario: A backend output over `value:mgen.output.max_bytes` ends the job failed with `output_too_large` and leaves no partial file. Preconditions: size-limit files generated; comfy-stub runs: job one outputs `fixtures/output-text-named.png` labelled image/png; job two streams `media-over-limit.mp4` (`value:mgen.media.max_bytes` plus one byte), slowly; job three streams `media-at-limit.mp4`. Observed: two ...

## MGEN-C-052.1

- Result: **pass**
- Method: `flow:mgen-media-survives-restart`
- Tests run (all passed): `src_media_test_progress-restart.test.ts.log` "MGEN-C-052.1 after a clean restart and after a crash each media item reads with the same bytes and record"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: After a restart each media item reads with the same bytes and record. Preconditions: three done jobs (two images, one video); records and file hashes captured. Observed: after a clean restart and after a hard kill, each item reads with the same bytes (hash) and a record equal to the captured one.

## MGEN-C-053.1

- Result: **pass**
- Method: `flow:mgen-origin-lifecycle`
- Tests run (all passed): `src_media_test_store-lifecycle.test.ts.log` "MGEN-C-053.1 deleting a chat removes at once from every listing its items no message of another chat references"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-054.1 vector:mgen_listing_judge/ls-008 judge self-check: an item marked deleted that is still listed"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-057.4 vector:mgen_reference_index/ri-001 deleting a chat whose three items no other chat references "; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-057.8 vector:mgen_reference_index/ri-002 deleting the source chat keeps the item a fork"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-053.3 MGEN-C-053.4 MGEN-C-053.5 MGEN-C-053.6 MGEN-C-053.7 MGEN-C-053.8 MGEN-C-053.9 MGEN-C-053.10 MG"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Deleting a chat removes from every listing at once those of its media items that no message of another chat references. Preconditions: chat fixture; the orphan grace period shortened through its existing test setting; storage probe on. Chats: C1 with reply r1 (items a1, a2, from a job whose origin is r1) and reply r2 (item b), both written by the reference hook; F1, a Fork from here of C1 at r1 th...

## MGEN-C-053.2

- Result: **pass**
- Method: `flow:mgen-origin-lifecycle`
- Tests run (all passed): `src_media_test_store-lifecycle.test.ts.log` "MGEN-C-053.2 after the orphan grace period the files of the deleted chat items no other message references are gone"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: After the existing orphan grace period, the files of the deleted chat's items that no other message references are gone from disk. Preconditions: chat fixture; the orphan grace period shortened through its existing test setting; storage probe on. Chats: C1 with reply r1 (items a1, a2, from a job whose origin is r1) and reply r2 (item b), both written by the reference hook; F1, a Fork from here of ...

## MGEN-C-053.3

- Result: **pass**
- Method: `flow:mgen-origin-lifecycle`
- Tests run (all passed): `src_media_test_store-lifecycle.test.ts.log` "MGEN-C-053.3 the retention sweep removes a routine-run conversation beyond the runs kept with its unreferenced items and"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.3 MGEN-C-057.4 vector:mgen_reference_index/ri-011 the retention sweep removes a routine-run conversation beyo"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-053.3 MGEN-C-053.4 MGEN-C-053.5 MGEN-C-053.6 MGEN-C-053.7 MGEN-C-053.8 MGEN-C-053.9 MGEN-C-053.10 MG"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.3 MGEN-C-057.4 vector:mgen_reference_index/ri-019 runs are kept per routine: two routines each keep their new"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A routine-run conversation that the retention sweep removes, because it is older than the runs kept for its routine, loses the media items no remaining message references, the same way as a deleted chat, and keeps an item a remaining message still references. Preconditions: chat fixture; the orphan grace period shortened through its existing test setting; storage probe on. Chats: C1 with reply r1 ...

## MGEN-C-053.4

- Result: **pass**
- Method: `flow:mgen-origin-lifecycle`
- Tests run (all passed): `src_media_test_store-lifecycle.test.ts.log` "MGEN-C-053.4 deleting one message removes only the items no other message references and keeps one an edited copy shares"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.4 MGEN-C-057.4 vector:mgen_reference_index/ri-004 deleting one message deletes only the items no other messag"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-053.3 MGEN-C-053.4 MGEN-C-053.5 MGEN-C-053.6 MGEN-C-053.7 MGEN-C-053.8 MGEN-C-053.9 MGEN-C-053.10 MG"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.4 vector:mgen_reference_index/ri-016 deleting the edited copy keeps the item its original message still refer"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Deleting one message removes only the media items that no other message references, and keeps one it shares with another message. Preconditions: chat fixture; the orphan grace period shortened through its existing test setting; storage probe on. Chats: C1 with reply r1 (items a1, a2, from a job whose origin is r1) and reply r2 (item b), both written by the reference hook; F1, a Fork from here of C...

## MGEN-C-053.5

- Result: **pass**
- Method: `flow:mgen-forward-delete-offline`
- Tests run (all passed): `src_media_test_forward-delete.test.ts.log` "MGEN-C-053.5 deleting on the forwarding device, while the media host is offline, the only chat referencing a forwarded i"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-053.3 MGEN-C-053.4 MGEN-C-053.5 MGEN-C-053.6 MGEN-C-053.7 MGEN-C-053.8 MGEN-C-053.9 MGEN-C-053.10 MG"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.5 MGEN-C-055.7 vector:mgen_reference_index/ri-015 on a forwarding device: deleting the only chat that referen"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Deleting, on the forwarding device while the media host is offline, a chat that holds the only reference to a forwarded item removes the host's item once the link returns. Preconditions: link-pair; chat fixture on F; a chat D1 on F with two forwarded items p and q on H, and DF, a Fork from here of D1 on F that copies only the reply holding p; H's orphan grace period shortened; H's request log on. ...

## MGEN-C-053.6

- Result: **pass**
- Method: `flow:mgen-origin-lifecycle`
- Tests run (all passed): `src_media_test_store-lifecycle.test.ts.log` "MGEN-C-053.6 after the source chat is deleted a fork keeps its items with the same IDs, files and origin, and deleting t"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.6 vector:mgen_listing_judge/ls-013 judge self-check: an item a fork still references, omitted after its sourc"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-057.8 vector:mgen_reference_index/ri-002 deleting the source chat keeps the item a fork"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.6 vector:mgen_reference_index/ri-003 after the source chat is deleted the fork still lists the item"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-053.3 MGEN-C-053.4 MGEN-C-053.5 MGEN-C-053.6 MGEN-C-053.7 MGEN-C-053.8 MGEN-C-053.9 MGEN-C-053.10 MG"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: After a chat whose item a fork references is deleted, the item stays readable and listed with the same media item ID, file and origin, and deleting the fork afterwards removes it. Preconditions: chat fixture; the orphan grace period shortened through its existing test setting; storage probe on. Chats: C1 with reply r1 (items a1, a2, from a job whose origin is r1) and reply r2 (item b), both writte...

## MGEN-C-053.7

- Result: **pass**
- Method: `flow:mgen-origin-running-job`
- Tests run (all passed): `src_media_test_store-running-job.test.ts.log` "MGEN-C-053.7 deleting the origin chat of a rendering job a fork references leaves it running, and it ends done with its "; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.7 vector:mgen_reference_index/ri-005 deleting the origin chat of a running job that a fork references leaves "; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.7 MGEN-C-053.8 vector:mgen_reference_index/ri-007 the job survives its origin chat and is cancelled when the "; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-053.3 MGEN-C-053.4 MGEN-C-053.5 MGEN-C-053.6 MGEN-C-053.7 MGEN-C-053.8 MGEN-C-053.9 MGEN-C-053.10 MG"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Deleting the origin chat of a rendering job that a fork's message references leaves the job running; it ends done and its media are stored and listed. Preconditions: chat fixture; comfy-stub holds every render at step 5 until released; storage probe on; subscriber s1 on the event channel. Chat C1 with a reply written by the reference hook and job j1 submitted with that reply as origin, rendering, ...

## MGEN-C-053.8

- Result: **pass**
- Method: `flow:mgen-origin-running-job`
- Tests run (all passed): `src_media_test_store-running-job.test.ts.log` "MGEN-C-053.8 deleting the origin chat of a job no other message references cancels it, and no media item or file of it i"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.8 vector:mgen_reference_index/ri-006 deleting the origin chat of a running job no other message references ca"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.7 MGEN-C-053.8 vector:mgen_reference_index/ri-007 the job survives its origin chat and is cancelled when the "; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-053.3 MGEN-C-053.4 MGEN-C-053.5 MGEN-C-053.6 MGEN-C-053.7 MGEN-C-053.8 MGEN-C-053.9 MGEN-C-053.10 MG"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Deleting the origin chat of a rendering job that no other message references cancels the job, and no media item or file of it is kept. Preconditions: chat fixture; comfy-stub holds every render at step 5 until released; storage probe on; subscriber s1 on the event channel. Chat C1 with a reply written by the reference hook and job j1 submitted with that reply as origin, rendering, and F1, a Fork f...

## MGEN-C-053.9

- Result: **pass**
- Method: `flow:mgen-forward-delete-offline`
- Tests run (all passed): `src_media_test_forward-delete.test.ts.log` "MGEN-C-053.9 deleting on the forwarding device a chat whose forwarded item a fork still references sends no delete for i"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-053.3 MGEN-C-053.4 MGEN-C-053.5 MGEN-C-053.6 MGEN-C-053.7 MGEN-C-053.8 MGEN-C-053.9 MGEN-C-053.10 MG"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.9 vector:mgen_reference_index/ri-014 on a forwarding device: deleting a chat whose forwarded item a fork on t"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: On a forwarding device, deleting a chat whose forwarded item a fork on the device still references sends no delete to the media host, and the item stays readable on the device. Preconditions: link-pair; chat fixture on F; a chat D1 on F with two forwarded items p and q on H, and DF, a Fork from here of D1 on F that copies only the reply holding p; H's orphan grace period shortened; H's request log...

## MGEN-C-053.10

- Result: **pass**
- Method: `flow:mgen-retention-keeps-ordinary-chats`
- Tests run (all passed): `src_media_test_store-lifecycle.test.ts.log` "MGEN-C-053.10 a retention sweep leaves every ordinary chat, however old, with all of its media listed and readable"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-053.3 MGEN-C-053.4 MGEN-C-053.5 MGEN-C-053.6 MGEN-C-053.7 MGEN-C-053.8 MGEN-C-053.9 MGEN-C-053.10 MG"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.10 vector:mgen_reference_index/ri-017 the retention sweep leaves every ordinary chat, however old, with all i"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.10 vector:mgen_reference_index/ri-018 a sweep with every routine within its runs kept removes nothing"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A retention sweep leaves every ordinary chat, however old, with all of its media items listed and readable. Preconditions: chat fixture with the runs-kept setting at N; storage probe on; orphan grace period shortened; ordinary chats O1 and O2 written by the reference hook while the daemon's clock read a date five years earlier, O1 with items o1 (shown branch) and o2 (a branch that is not shown, ma...

## MGEN-C-053.11

- Result: **pass**
- Method: `inspect:mgen-release-has-no-reference-hook`
- Tests run (all passed): `src_media_test_store-release-hook.test.ts.log` "MGEN-C-053.11 the release build contains no test-only reference hook: no module, code path or route of it"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

The daemon half is store-release-hook.test.ts (esbuild bundle per tsup.config.ts searched for the hook names, started daemon lists no hook route). The web UI half was checked by QA: `vite build` of the candidate web UI into the reports folder, searched for test-reference-hook / addReferencingMessage / copyReferencingMessage / test_reference: 0 matches (probes/web-build.log, probes/web-build-hook-search.txt; build output deleted after the search). The hook module is imported by no daemon module (grep). Not the shipped release package.

- Environment limits: see Environment above; scenario: A release build contains no test-only reference hook: no route, setting, flag or code path of the release build adds a media reference to a message other than the chat writes of media-generation/chat. Preconditions: build inspector on the release build of the daemon and the web UI, and on the test build as a control. In the test build, record the hook's route path, its handler and module names, an...

## MGEN-C-054.1

- Result: **pass**
- Method: `flow:mgen-media-delete`
- Tests run (all passed): `src_media_test_store-delete.test.ts.log` "MGEN-C-054.1 after deleting an item listings omit it and a read answers deleted with its prompt and mode"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-054.1 vector:mgen_listing_judge/ls-008 judge self-check: an item marked deleted that is still listed"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: After deleting an item, listings omit it and a read answers deleted with its prompt and mode. Preconditions: one image item from a chat message; grace period shortened. Observed: listings omit the item and its read answers deleted with `${string:mgen.media.deleted}`, its prompt and its mode (MGEN-C-054.1)

## MGEN-C-054.2

- Result: **pass**
- Method: `flow:mgen-media-delete`
- Tests run (all passed): `src_media_test_store-delete.test.ts.log` "MGEN-C-054.2 after deleting an item its file is gone from disk once the orphan grace period has passed"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: After deleting an item, its file is gone from disk once the orphan grace period has passed. Preconditions: one image item from a chat message; grace period shortened. Observed: after the grace period its file is gone (MGEN-C-054.2)

## MGEN-C-054.3

- Result: **pass**
- Method: `flow:mgen-media-delete`
- Tests run (all passed): `src_media_test_store-delete.test.ts.log` "MGEN-C-054.3 deleting an item twice answers deleted both times and changes nothing the second time"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Deleting an item twice answers deleted both times and changes nothing the second time. Preconditions: one image item from a chat message; grace period shortened. Observed: d2 answers deleted like d1 and changes nothing else: no listing, file or other item changes (MGEN-C-054.3)

## MGEN-C-055.1

- Result: **pass**
- Method: `contract:mgen-media-register`
- Tests run (all passed): `src_media_test_store-register.test.ts.log` "MGEN-C-055.1 registering a PNG under a chat message creates an item with a new ID that reads byte-identical and follows "
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Registering a PNG under a chat message creates an item with a new ID that reads byte-identical. Preconditions: a chat message as origin; ComfyUI backend selected (registration is local); size-limit files generated; files: `fixtures/input-4x4.png`, `fixtures/output-text-named.png` declared image/png, and `media-over-limit.mp4` (`value:mgen.media.max_bytes` plus one byte, the 2 GiB limit of `value:m...

## MGEN-C-055.2

- Result: **pass**
- Method: `contract:mgen-media-register`
- Tests run (all passed): `src_media_test_vectors-media-limit.test.ts.log` "MGEN-C-055.2 vector:mgen_media_limit/ml-004 registered file one byte over is refused"; `src_media_test_vectors-media-limit.test.ts.log` "MGEN-C-051.2 MGEN-C-055.2 MGEN-C-055.3 vector:mgen_media_limit/ml-005 the 25 MiB input image limit does not apply to reg"; `src_media_test_vectors-media-limit.test.ts.log` "MGEN-C-051.2 MGEN-C-055.2 MGEN-C-055.3 vector:mgen_media_limit/ml-006 the 25 MiB input image limit does not apply to bac"; `src_media_test_store-register.test.ts.log` "MGEN-C-055.2 registering a non-media file or one over value:mgen.register.max_bytes is refused and stores nothing"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-001 PNG input"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-002 JPEG input"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-003 WebP input"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-008 backend MP4 output"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-009 backend WebM output"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-010 backend GIF output is an image"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-055.2 vector:mgen_content_type/ct-011 registered file that is a script"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-012 registered PNG"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-013 empty file"; `src_media_test_vectors-content-type.test.ts.log` "MGEN-C-011.2 MGEN-C-051.1 MGEN-C-055.2 vector:mgen_content_type/ct-014 RIFF that is not WebP (WAV audio)"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Registering a file whose content is not an image or video, or that is larger than `value:mgen.register.max_bytes`, is refused and stores nothing. Preconditions: a chat message as origin; ComfyUI backend selected (registration is local); size-limit files generated; files: `fixtures/input-4x4.png`, `fixtures/output-text-named.png` declared image/png, and `media-over-limit.mp4` (`value:mgen.media.max...

## MGEN-C-055.3

- Result: **pass**
- Method: `contract:mgen-media-size-limit`
- Tests run (all passed): `src_media_test_vectors-media-limit.test.ts.log` "MGEN-C-055.3 vector:mgen_media_limit/ml-001 backend output of exactly the limit is accepted"; `src_media_test_vectors-media-limit.test.ts.log` "MGEN-C-055.3 vector:mgen_media_limit/ml-003 registered video of exactly the limit is accepted"; `src_media_test_vectors-media-limit.test.ts.log` "MGEN-C-051.2 MGEN-C-055.2 MGEN-C-055.3 vector:mgen_media_limit/ml-005 the 25 MiB input image limit does not apply to reg"; `src_media_test_vectors-media-limit.test.ts.log` "MGEN-C-051.2 MGEN-C-055.2 MGEN-C-055.3 vector:mgen_media_limit/ml-006 the 25 MiB input image limit does not apply to bac"; `src_media_test_store-register.test.ts.log` "MGEN-C-055.3 a registered video and a backend output of exactly value:mgen.media.max_bytes are both accepted: one per-fi"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A registered video of exactly `value:mgen.media.max_bytes` is accepted, and a backend output of exactly the same size is accepted too: generated and registered media share one per-file limit. Preconditions: ComfyUI backend selected; size-limit files generated; a chat message m1 as origin; comfy-stub scripted to stream `media-at-limit.mp4` as the output of one job; a PNG generated at test time of `...

## MGEN-C-055.4

- Result: **pass**
- Method: `flow:mgen-forward-register`
- Tests run (all passed): `src_media_test_forward-media.test.ts.log` "MGEN-C-055.4 registering a PNG on the forwarding device stores it on the media host as forwarded, with a reference and n"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: On a forwarding device, registering a PNG under a chat message stores the file on the media host with origin `forwarded` naming the link, the device holds a reference and no copy, and a read on the device returns bytes identical to the original. Preconditions: link-pair; chat fixture on F; F's link token carries `media:generate`; a chat D1 on F with messages m1 and m2, and no other chat on F refer...

## MGEN-C-055.5

- Result: **pass**
- Method: `flow:mgen-forward-register`
- Tests run (all passed): `src_media_test_forward-media.test.ts.log` "MGEN-C-055.5 a forwarded registration retried after a dropped answer creates one item on the media host"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: On a forwarding device, a registration retried after a dropped answer creates one item on the media host, not two. Preconditions: link-pair; chat fixture on F; F's link token carries `media:generate`; a chat D1 on F with messages m1 and m2, and no other chat on F referencing them; storage probe on F and H; H's orphan grace period shortened through its existing test setting. Observed: H's request l...

## MGEN-C-055.6

- Result: **pass**
- Method: `flow:mgen-forward-register`
- Tests run (all passed): `src_media_test_forward-media.test.ts.log` "MGEN-C-055.6 a forwarded registration with the media host offline is refused forward_unreachable naming the machine and "
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: On a forwarding device with the media host offline, a registration is refused with `forward_unreachable` naming the machine, and nothing is stored on the device or the host. Preconditions: link-pair; chat fixture on F; F's link token carries `media:generate`; a chat D1 on F with messages m1 and m2, and no other chat on F referencing them; storage probe on F and H; H's orphan grace period shortened...

## MGEN-C-055.7

- Result: **pass**
- Method: `flow:mgen-forward-register`
- Tests run (all passed): `src_media_test_forward-media.test.ts.log` "MGEN-C-055.7 deleting on the forwarding device the only chat that references a forwarded registered item deletes it on t"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-053.3 MGEN-C-053.4 MGEN-C-053.5 MGEN-C-053.6 MGEN-C-053.7 MGEN-C-053.8 MGEN-C-053.9 MGEN-C-053.10 MG"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.5 MGEN-C-055.7 vector:mgen_reference_index/ri-015 on a forwarding device: deleting the only chat that referen"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Deleting, on the forwarding device, the only chat that references a forwarded registered item deletes the item on the media host, as for a forwarded job's media. Preconditions: link-pair; chat fixture on F; F's link token carries `media:generate`; a chat D1 on F with messages m1 and m2, and no other chat on F referencing them; storage probe on F and H; H's orphan grace period shortened through its...

## MGEN-C-056.1

- Result: **pass**
- Method: `contract:mgen-media-read-and-list`
- Tests run (all passed): `src_media_test_store-listing.test.ts.log` "MGEN-C-056.1 a media read returns the stored bytes with an image or video content type, never one taken from a name"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A media read returns the stored bytes with an image or video content type. Preconditions: chat fixture; 2000 media items registered across three chats K1, K2 and K3 under messages written by the reference hook, 1500 images and 500 videos, with created times including ties; F2, a Fork from here of K1 through the real fork route that copies 10 of K1's items, plus 5 items registered in F2 itself; in ...

## MGEN-C-056.2

- Result: **pass**
- Method: `contract:mgen-media-read-and-list`
- Tests run (all passed): `src_media_test_store-listing.test.ts.log` "MGEN-C-056.2 a listing of 2000 items returns pages newest first, and a type filter returns only that type"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-056.2 vector:mgen_listing_judge/ls-001 judge self-check: two pages newest first"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-056.2 vector:mgen_listing_judge/ls-005 judge self-check: type filter returns only videos"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A listing of 2000 items returns pages newest first, and a type filter returns only that type. Preconditions: chat fixture; 2000 media items registered across three chats K1, K2 and K3 under messages written by the reference hook, 1500 images and 500 videos, with created times including ties; F2, a Fork from here of K1 through the real fork route that copies 10 of K1's items, plus 5 items registere...

## MGEN-C-056.3

- Result: **pass**
- Method: `contract:mgen-media-read-and-list`
- Tests run (all passed): `src_media_test_store-listing.test.ts.log` "MGEN-C-056.3 a listing filtered by a chat returns the items its messages reference, including one a fork copied in, and "; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-056.3 vector:mgen_listing_judge/ls-007 judge self-check: listing by referencing chat includes an item made in ano"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-056.3 vector:mgen_listing_judge/ls-011 judge self-check: an item made in a chat that no message of it references "; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-056.3 vector:mgen_reference_index/ri-010 a chat's filter returns an item made in another chat and copied in by a "; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-053.3 MGEN-C-053.4 MGEN-C-053.5 MGEN-C-053.6 MGEN-C-053.7 MGEN-C-053.8 MGEN-C-053.9 MGEN-C-053.10 MG"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A listing filtered by a chat returns the items its messages reference, including an item made in another chat and copied in by a fork, and no other item. Preconditions: chat fixture; 2000 media items registered across three chats K1, K2 and K3 under messages written by the reference hook, 1500 images and 500 videos, with created times including ties; F2, a Fork from here of K1 through the real for...

## MGEN-C-056.4

- Result: **pass**
- Method: `contract:mgen-media-read-and-list`
- Tests run (all passed): `src_media_test_store-listing.test.ts.log` "MGEN-C-056.4 an item referenced by messages of two chats appears once in an unfiltered listing and in the listing of eac"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-056.4 vector:mgen_listing_judge/ls-012 judge self-check: an item referenced by two chats listed twice in an unfil"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-056.4 vector:mgen_reference_index/ri-008 an item referenced by two chats is listed once, and under each chat's fi"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-053.3 MGEN-C-053.4 MGEN-C-053.5 MGEN-C-053.6 MGEN-C-053.7 MGEN-C-053.8 MGEN-C-053.9 MGEN-C-053.10 MG"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: An item referenced by messages of two chats appears exactly once in an unfiltered listing, and appears in the listing filtered by each of the two chats. Preconditions: chat fixture; 2000 media items registered across three chats K1, K2 and K3 under messages written by the reference hook, 1500 images and 500 videos, with created times including ties; F2, a Fork from here of K1 through the real fork...

## MGEN-C-056.5

- Result: **pass**
- Method: `contract:mgen-media-read-and-list`
- Tests run (all passed): `src_media_test_store-listing.test.ts.log` "MGEN-C-056.5 an item referenced only from a branch that is not shown is returned by the listing filtered by that chat"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-056.5 vector:mgen_listing_judge/ls-014 judge self-check: an item referenced only from a branch that is not shown "; `src_media_test_vectors-listing-judge.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-054.1 MGEN-C-056.2 MGEN-C-056.3 MGEN-C-056.4 MGEN-C-056.5 vector:mgen_listing_judge/ls-"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-056.5 vector:mgen_reference_index/ri-009 an item referenced only from a branch that is not shown is in its chat's"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-053.3 MGEN-C-053.4 MGEN-C-053.5 MGEN-C-053.6 MGEN-C-053.7 MGEN-C-053.8 MGEN-C-053.9 MGEN-C-053.10 MG"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: An item referenced only by a message on a branch of a chat that is not the shown branch is returned by the listing filtered by that chat. Preconditions: chat fixture; 2000 media items registered across three chats K1, K2 and K3 under messages written by the reference hook, 1500 images and 500 videos, with created times including ties; F2, a Fork from here of K1 through the real fork route that cop...

## MGEN-C-057.1

- Result: **pass**
- Method: `flow:mgen-media-notices`
- Tests run (all passed): `src_media_test_store-notices.test.ts.log` "MGEN-C-057.1 a job ending done with two items sends media.added for each, and a read of each named ID succeeds on arriva"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A job that ends done with two items sends `media.added` for each item to a subscribed client, and a read of each named ID succeeds when its notice arrives. Preconditions: chat fixture; owner subscriber s1 on the daemon event channel; the harness's notice handler reads or lists media the moment a notice arrives; chats written by the reference hook: C1 (message m1), C2 (messages a, b, c with one ite...

## MGEN-C-057.2

- Result: **pass**
- Method: `flow:mgen-media-notices`
- Tests run (all passed): `src_media_test_store-notices.test.ts.log` "MGEN-C-057.2 registering an item sends one media.added naming it"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Registering an item sends one `media.added` naming it. Preconditions: chat fixture; owner subscriber s1 on the daemon event channel; the harness's notice handler reads or lists media the moment a notice arrives; chats written by the reference hook: C1 (message m1), C2 (messages a, b, c with one item each, and an edit of b through the real message edit route whose copy b' references b's item), C3 (...

## MGEN-C-057.3

- Result: **pass**
- Method: `flow:mgen-media-notices`
- Tests run (all passed): `src_media_test_store-notices.test.ts.log` "MGEN-C-057.3 deleting one item sends one media.deleted naming it, and a listing made when it arrives omits the item"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Deleting one item sends one `media.deleted` naming it, and a listing made when it arrives omits the item. Preconditions: chat fixture; owner subscriber s1 on the daemon event channel; the harness's notice handler reads or lists media the moment a notice arrives; chats written by the reference hook: C1 (message m1), C2 (messages a, b, c with one item each, and an edit of b through the real message ...

## MGEN-C-057.4

- Result: **pass**
- Method: `flow:mgen-media-notices`
- Tests run (all passed): `src_media_test_store-notices.test.ts.log` "MGEN-C-057.4 chat, message and retention deletes send media.deleted once for each item no remaining message references, "; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-057.4 vector:mgen_reference_index/ri-001 deleting a chat whose three items no other chat references "; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.4 MGEN-C-057.4 vector:mgen_reference_index/ri-004 deleting one message deletes only the items no other messag"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.3 MGEN-C-057.4 vector:mgen_reference_index/ri-011 the retention sweep removes a routine-run conversation beyo"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-057.4 vector:mgen_reference_index/ri-012 an item referenced twice inside the deleted chat gets one notice"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-053.3 MGEN-C-053.4 MGEN-C-053.5 MGEN-C-053.6 MGEN-C-053.7 MGEN-C-053.8 MGEN-C-053.9 MGEN-C-053.10 MG"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.3 MGEN-C-057.4 vector:mgen_reference_index/ri-019 runs are kept per routine: two routines each keep their new"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Deleting a chat with three items no other chat references sends `media.deleted` for each of the three; deleting one message sends it only for the items no other message references; a routine-run conversation removed by the retention sweep sends it the same way for the items no remaining message references. Preconditions: chat fixture; owner subscriber s1 on the daemon event channel; the harness's ...

## MGEN-C-057.5

- Result: **pass**
- Method: `contract:mgen-notice-visibility`
- Tests run (all passed): `src_media_test_access-link.test.ts.log` "MGEN-C-057.5 a Turbo Link token subscribed to the event channel receives notices only for items it submitted or register"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-057.5 vector:mgen_access/ac-016 a link token receives the notice of an item it submitted"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-057.5 vector:mgen_access/ac-017 a link token never receives the notice of the host's own item"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A Turbo Link token subscribed to the event channel receives notices only for items it submitted or registered, never for the media host's own items. Preconditions: host H; owner subscriber so; link token L1 with `media:generate` subscribed to H's event channel as sl; one job from H's own chat; one job submitted and one item registered by L1. Observed: sl receives `media.added` for L1's job item an...

## MGEN-C-057.6

- Result: **pass**
- Method: `flow:mgen-media-notices`
- Tests run (all passed): `src_media_test_store-notices.test.ts.log` "MGEN-C-057.6 no media.added or media.deleted notice contains prompt text, parameters or file bytes"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: No `media.added` or `media.deleted` notice contains prompt text, parameters or file bytes. Preconditions: chat fixture; owner subscriber s1 on the daemon event channel; the harness's notice handler reads or lists media the moment a notice arrives; chats written by the reference hook: C1 (message m1), C2 (messages a, b, c with one item each, and an edit of b through the real message edit route whos...

## MGEN-C-057.7

- Result: **pass**
- Method: `flow:mgen-forward-notices`
- Tests run (all passed): `src_media_test_forward-media.test.ts.log` "MGEN-C-057.7 the forwarding device sends media.added and media.deleted for its forwarded items to its own clients, and n"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: On a forwarding device, a forwarded job ending done sends `media.added` to the device's own clients, and a delete of a forwarded item, including one made through the chat that holds it, sends `media.deleted` there. Preconditions: link-pair; owner subscriber f1 on F's event channel; a chat on F; H runs one job of its own chat during the flow. Observed: f1 receives one `media.added` naming F's refer...

## MGEN-C-057.8

- Result: **pass**
- Method: `flow:mgen-media-notices`
- Tests run (all passed): `src_media_test_store-notices.test.ts.log` "MGEN-C-057.8 deleting a chat whose item a fork still references sends no media.deleted for that item"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-053.6 MGEN-C-057.8 vector:mgen_reference_index/ri-002 deleting the source chat keeps the item a fork"; `src_media_test_vectors-reference-index.test.ts.log` "MGEN-C-053.1 MGEN-C-053.3 MGEN-C-053.4 MGEN-C-053.5 MGEN-C-053.6 MGEN-C-053.7 MGEN-C-053.8 MGEN-C-053.9 MGEN-C-053.10 MG"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Deleting a chat whose item a fork still references sends no `media.deleted` for that item. Preconditions: chat fixture; owner subscriber s1 on the daemon event channel; the harness's notice handler reads or lists media the moment a notice arrives; chats written by the reference hook: C1 (message m1), C2 (messages a, b, c with one item each, and an edit of b through the real message edit route whos...

## MGEN-C-058.1

- Result: **pass**
- Method: `contract:mgen-storage-summary`
- Tests run (all passed): `src_media_test_vectors-storage-summary.test.ts.log` "MGEN-C-058.1 vector:mgen_storage_summary/ss-001 three images of 1, 2 and 3 MB and one video of 10 MB"; `src_media_test_vectors-storage-summary.test.ts.log` "MGEN-C-058.1 MGEN-C-058.2 MGEN-C-058.3 vector:mgen_storage_summary/ss-004 an empty store"; `src_media_test_vectors-storage-summary.test.ts.log` "MGEN-C-058.1 MGEN-C-058.2 MGEN-C-058.3 vector:mgen_storage_summary/ss-005 a remote credential with media:generate counts"; `src_media_test_store-summary.test.ts.log` "MGEN-C-058.1 with images of 1, 2 and 3 MB and a 10 MB video stored the summary reads 4 items and 16 MB, 3 images and 6 M"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: With three images of 1, 2 and 3 MB and one video of 10 MB stored, the summary reads 4 items and 16 MB in total, 3 images and 6 MB, 1 video and 10 MB. Preconditions: chat fixture; empty media store; registered under one chat: three PNGs padded to 1, 2 and 3 MB and one MP4 padded to 10 MB (sizes in bytes as in vector `ss-001`; the check compares byte sums, so the display unit does not change it); li...

## MGEN-C-058.2

- Result: **pass**
- Method: `contract:mgen-storage-summary`
- Tests run (all passed): `src_media_test_vectors-storage-summary.test.ts.log` "MGEN-C-058.2 vector:mgen_storage_summary/ss-002 a deleted item leaves the summary before its file is removed"; `src_media_test_vectors-storage-summary.test.ts.log` "MGEN-C-058.1 MGEN-C-058.2 MGEN-C-058.3 vector:mgen_storage_summary/ss-004 an empty store"; `src_media_test_vectors-storage-summary.test.ts.log` "MGEN-C-058.1 MGEN-C-058.2 MGEN-C-058.3 vector:mgen_storage_summary/ss-005 a remote credential with media:generate counts"; `src_media_test_store-summary.test.ts.log` "MGEN-C-058.2 right after an item is deleted, and before the orphan sweep removes its file, the summary no longer counts "
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Right after an item is deleted, and before the orphan sweep removes its file, the summary no longer counts it. Preconditions: chat fixture; empty media store; registered under one chat: three PNGs padded to 1, 2 and 3 MB and one MP4 padded to 10 MB (sizes in bytes as in vector `ss-001`; the check compares byte sums, so the display unit does not change it); link token L1 with `media:generate` that ...

## MGEN-C-058.3

- Result: **pass**
- Method: `contract:mgen-storage-summary`
- Tests run (all passed): `src_media_test_access-link.test.ts.log` "MGEN-C-058.3 a Turbo Link token’s summary counts only the items it submitted or registered"; `src_media_test_vectors-storage-summary.test.ts.log` "MGEN-C-058.3 vector:mgen_storage_summary/ss-003 a link token counts only its own items"; `src_media_test_vectors-storage-summary.test.ts.log` "MGEN-C-058.1 MGEN-C-058.2 MGEN-C-058.3 vector:mgen_storage_summary/ss-004 an empty store"; `src_media_test_vectors-storage-summary.test.ts.log` "MGEN-C-058.1 MGEN-C-058.2 MGEN-C-058.3 vector:mgen_storage_summary/ss-005 a remote credential with media:generate counts"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-058.3 vector:mgen_access/ac-020 a link token may read its summary"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A Turbo Link token's summary counts only the items it submitted or registered. Preconditions: chat fixture; empty media store; registered under one chat: three PNGs padded to 1, 2 and 3 MB and one MP4 padded to 10 MB (sizes in bytes as in vector `ss-001`; the check compares byte sums, so the display unit does not change it); link token L1 with `media:generate` that registers a 0.5 MB image and a 7...

## MGEN-C-058.4

- Result: **pass**
- Method: `flow:mgen-forward-storage-summary`
- Tests run (all passed): `src_media_test_forward-media.test.ts.log` "MGEN-C-058.4 the forwarding device's storage summary equals the media host's summary for the link, and names the host wh"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: On a forwarding device the summary equals the media host's summary for that link, and reads `host_unreachable` naming the machine while the link is down. Preconditions: link-pair; F has two forwarded items on H; H has items of its own. Observed: `phone` equals `host` field by field and excludes H's own items; `offline` reads `host_unreachable` with `${string:mgen.media.host_unreachable}` naming H'...

## MGEN-C-060.1

- Result: **pass**
- Method: `flow:mgen-restart-mid-queue`
- Tests run (all passed): `src_media_test_progress-restart.test.ts.log` "MGEN-C-060.1 after a restart a job that was rendering reads interrupted"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: After a restart, a job that was rendering reads interrupted. Preconditions: chat-model loaded; one job rendering with comfy-stub mid-write of an output; two jobs queued. Observed: the rendering job reads interrupted with `${string:mgen.state.interrupted}` (MGEN-C-060.1)

## MGEN-C-060.2

- Result: **pass**
- Method: `flow:mgen-restart-mid-queue`
- Tests run (all passed): `src_media_test_progress-restart.test.ts.log` "MGEN-C-060.2 after a restart a job that was queued reads interrupted and is not run"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: After a restart, a job that was queued reads interrupted and is not run. Preconditions: chat-model loaded; one job rendering with comfy-stub mid-write of an output; two jobs queued. Observed: both queued jobs read interrupted and comfy-stub receives no prompt for them (MGEN-C-060.2)

## MGEN-C-060.3

- Result: **pass**
- Method: `flow:mgen-restart-reloads-swapped-model`
- Tests run (all passed): `src_media_test_gpu-start-paths.test.ts.log` "MGEN-C-060.3 after a restart during a swap with Load the last model at startup off, the pre-swap model is loaded again w"; `src_media_test_vectors-restart-load.test.ts.log` "MGEN-C-060.3 vector:mgen_restart_load/rl-001 swap in progress, setting off: the pre-swap model with its options"; `src_media_test_vectors-restart-load.test.ts.log` "MGEN-C-060.3 MGEN-C-060.5 MGEN-C-060.6 vector:mgen_restart_load/rl-005 no swap in progress, setting on: the existing sta"; `src_media_test_vectors-restart-load.test.ts.log` "MGEN-C-060.3 MGEN-C-060.5 MGEN-C-060.6 vector:mgen_restart_load/rl-006 no swap in progress, setting on with no last mode"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: After a restart during a swap with "Load the last model at startup" off, the model loaded before the swap is loaded again with the same load options. Preconditions: chat-model M with non-default options O; a second model X; comfy-stub renders 60 s; the engine's load events read from the first moment of each start. Observed: in swap_setting_off, after the start M is loaded with options equal to O, ...

## MGEN-C-060.4

- Result: **pass**
- Method: `flow:mgen-restart-mid-queue`
- Tests run (all passed): `src_media_test_progress-restart.test.ts.log` "MGEN-C-060.4 no media item or partial output file exists for an interrupted job"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: No media item or partial output file exists for an interrupted job. Preconditions: chat-model loaded; one job rendering with comfy-stub mid-write of an output; two jobs queued. Observed: storage probe finds no media item, output or temporary file for any of them (MGEN-C-060.4)

## MGEN-C-060.5

- Result: **pass**
- Method: `flow:mgen-restart-reloads-swapped-model`
- Tests run (all passed): `src_media_test_gpu-start-paths.test.ts.log` "MGEN-C-060.5 after a restart during a swap with Load the last model at startup on, the pre-swap model is loaded exactly "; `src_media_test_vectors-restart-load.test.ts.log` "MGEN-C-060.5 vector:mgen_restart_load/rl-002 swap in progress, setting on naming another model: only the pre-swap model"; `src_media_test_vectors-restart-load.test.ts.log` "MGEN-C-060.5 vector:mgen_restart_load/rl-003 swap in progress, setting on naming the same model: loaded once"; `src_media_test_vectors-restart-load.test.ts.log` "MGEN-C-060.3 MGEN-C-060.5 MGEN-C-060.6 vector:mgen_restart_load/rl-005 no swap in progress, setting on: the existing sta"; `src_media_test_vectors-restart-load.test.ts.log` "MGEN-C-060.3 MGEN-C-060.5 MGEN-C-060.6 vector:mgen_restart_load/rl-006 no swap in progress, setting on with no last mode"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: After a restart during a swap with "Load the last model at startup" on, the pre-swap model is loaded exactly once, with one load and no second load of another model. Preconditions: chat-model M with non-default options O; a second model X; comfy-stub renders 60 s; the engine's load events read from the first moment of each start. Observed: in swap_setting_on_other_model, and again with the setting...

## MGEN-C-060.6

- Result: **pass**
- Method: `flow:mgen-restart-reloads-swapped-model`
- Tests run (all passed): `src_media_test_gpu-start-paths.test.ts.log` "MGEN-C-060.6 after a clean restart with no swap in progress and Load the last model at startup off, no model is loaded a"; `src_media_test_vectors-restart-load.test.ts.log` "MGEN-C-060.6 vector:mgen_restart_load/rl-004 no swap in progress, setting off: nothing loads"; `src_media_test_vectors-restart-load.test.ts.log` "MGEN-C-060.3 MGEN-C-060.5 MGEN-C-060.6 vector:mgen_restart_load/rl-005 no swap in progress, setting on: the existing sta"; `src_media_test_vectors-restart-load.test.ts.log` "MGEN-C-060.3 MGEN-C-060.5 MGEN-C-060.6 vector:mgen_restart_load/rl-006 no swap in progress, setting on with no last mode"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: After a clean restart with no swap in progress and "Load the last model at startup" off, no model is loaded at start. Preconditions: chat-model M with non-default options O; a second model X; comfy-stub renders 60 s; the engine's load events read from the first moment of each start. Observed: in clean_setting_off no load event happens within 60 s and the status reads no model loaded (MGEN-C-060.6,...

## MGEN-C-061.1

- Result: **pass**
- Method: `flow:mgen-forwarding-device-restart`
- Tests run (all passed): `src_media_test_forward-link-drop.test.ts.log` "MGEN-C-061.1 a forwarding device restarted mid-render shows the forwarded job rendering, then done with its media"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A forwarding device restarted mid-render shows the forwarded job as rendering, then done with its media. Preconditions: link-pair; a forwarded job rendering on H. Observed: after F's restart the job reads rendering (never interrupted), then done with the media item IDs H recorded.

## MGEN-C-070.1

- Result: **pass**
- Method: `contract:mgen-capability-routes`
- Tests run (all passed): `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 vector:mgen_access/ac-002 remote credential without media:generate submits"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_access-capability.test.ts.log` "MGEN-C-070.1 a remote credential without media:generate is refused a submission, and no job is created"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A remote credential without `media:generate` is refused a submission, and no job is created. Preconditions: credentials: owner key; remote-access credential with grant `models:use`; remote-access credential with `media:generate`; link token with `media:generate`; link token without it; one done media item. Observed: each answer equals the case: the remote credential without `media:generate` is ref...

## MGEN-C-070.2

- Result: **pass**
- Method: `contract:mgen-capability-routes`
- Tests run (all passed): `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.2 vector:mgen_access/ac-003 media read refused"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.2 vector:mgen_access/ac-004 media list refused"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_access-capability.test.ts.log` "MGEN-C-070.2 a remote credential without media:generate is refused a media read and a media list"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A remote credential without `media:generate` is refused a media read and a media list. Preconditions: credentials: owner key; remote-access credential with grant `models:use`; remote-access credential with `media:generate`; link token with `media:generate`; link token without it; one done media item. Observed: it is refused a media read and a media list (MGEN-C-070.2)

## MGEN-C-070.3

- Result: **pass**
- Method: `contract:mgen-capability-routes`
- Tests run (all passed): `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.3 vector:mgen_access/ac-007 change of backend without config:write"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_access-capability.test.ts.log` "MGEN-C-070.3 a credential without config write is refused a change of the selected backend, and the setting is unchanged"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A credential without config write is refused a change of the selected backend. Preconditions: credentials: owner key; remote-access credential with grant `models:use`; remote-access credential with `media:generate`; link token with `media:generate`; link token without it; one done media item. Observed: a credential without config write is refused a change of the selected backend and the setting is...

## MGEN-C-070.4

- Result: **pass**
- Method: `contract:mgen-capability-routes`
- Tests run (all passed): `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.4 vector:mgen_access/ac-009 link token with media:generate submits"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.4 vector:mgen_access/ac-010 link token without media:generate"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_access-capability.test.ts.log` "MGEN-C-070.4 a Turbo Link token with media:generate can submit, and one without it cannot"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A Turbo Link token with `media:generate` can submit, and one without it cannot. Preconditions: credentials: owner key; remote-access credential with grant `models:use`; remote-access credential with `media:generate`; link token with `media:generate`; link token without it; one done media item. Observed: the link token with `media:generate` submits and the one without is refused (MGEN-C-070.4)

## MGEN-C-070.5

- Result: **pass**
- Method: `inspect:mgen-link-presets`
- Tests run (all passed): `src_media_test_access-link.test.ts.log` "MGEN-C-070.5 the Turbo Link full preset grants media:generate, and the inference and server presets do not"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

Turbo Link permission wording uses the implementer placeholders, kept by the owner's answer recorded in the coordinator session.

- Environment limits: see Environment above; scenario: The Turbo Link full preset grants `media:generate`, and the inference and server presets do not. Preconditions: mint one link token with each preset (full, inference, server) through Settings, and read each token's grant through the existing link administration contract. Observed: the full preset's grant contains `media:generate`; the inference and server grants do not.

## MGEN-C-070.6

- Result: **pass**
- Method: `flow:mgen-link-token-migration`
- Tests run (all passed): `src_media_test_access-link.test.ts.log` "MGEN-C-070.6 after upgrading, a link token minted earlier with the full preset carries media:generate and submits; infer"; `src_media_test_vectors-grant-migration.test.ts.log` "MGEN-C-070.6 vector:mgen_grant_migration/gm-001 full-preset link token minted before this release gains media:generate"; `src_media_test_vectors-grant-migration.test.ts.log` "MGEN-C-070.6 vector:mgen_grant_migration/gm-002 full preset recognised whatever the order, with kind link"; `src_media_test_vectors-grant-migration.test.ts.log` "MGEN-C-070.6 vector:mgen_grant_migration/gm-003 inference preset is unchanged"; `src_media_test_vectors-grant-migration.test.ts.log` "MGEN-C-070.6 vector:mgen_grant_migration/gm-004 server preset is unchanged"; `src_media_test_vectors-grant-migration.test.ts.log` "MGEN-C-070.6 vector:mgen_grant_migration/gm-005 a customised grant (full minus config:write) is unchanged"; `src_media_test_vectors-grant-migration.test.ts.log` "MGEN-C-070.6 vector:mgen_grant_migration/gm-006 a remote-access grant with the same capabilities is not a link token"; `src_media_test_vectors-grant-migration.test.ts.log` "MGEN-C-070.6 vector:mgen_grant_migration/gm-007 an owner key with no grant stays without a grant"; `src_media_test_vectors-grant-migration.test.ts.log` "MGEN-C-070.6 vector:mgen_grant_migration/gm-008 idempotent: running twice equals running once"; `src_media_test_vectors-grant-migration.test.ts.log` "MGEN-C-070.6 vector:mgen_grant_migration/gm-009 an empty grant stays empty"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: After upgrading to this release, a link token minted earlier with the full preset carries `media:generate` and can submit, while tokens minted earlier with the inference or server preset, or with a customised grant, do not gain it. Preconditions: a configuration directory written by the previous release (its own build, or its schema version) holding link tokens minted with the full, inference and ...

## MGEN-C-071.1

- Result: **pass**
- Method: `contract:mgen-link-visibility`
- Tests run (all passed): `src_media_test_access-link.test.ts.log` "MGEN-C-071.1 a Turbo Link token reading a media item made by the host’s own chat gets not found"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-071.1 vector:mgen_access/ac-011 link token reading the host chat's media"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A Turbo Link token reading a media item made by the host's own chat gets not found. Preconditions: H has a job running from its own chat with one done item from an earlier job; link token L1 with `media:generate`. Observed: the read answers not found (MGEN-C-071.1)

## MGEN-C-071.2

- Result: **pass**
- Method: `contract:mgen-link-visibility`
- Tests run (all passed): `src_media_test_access-link.test.ts.log` "MGEN-C-071.2 a Turbo Link token cancelling a job from the host’s own chat gets not found, and the job continues"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-071.2 vector:mgen_access/ac-012 link token cancelling the host chat's job"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"; `src_media_test_vectors-access.test.ts.log` "MGEN-C-070.1 MGEN-C-070.2 MGEN-C-070.3 MGEN-C-070.4 MGEN-C-003.8 MGEN-C-071.1 MGEN-C-071.2 MGEN-C-057.5 MGEN-C-058.3 vec"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A Turbo Link token cancelling a job from the host's own chat gets not found, and the job continues. Preconditions: H has a job running from its own chat with one done item from an earlier job; link token L1 with `media:generate`. Observed: and L1's listing omits the item; the cancel answers not found and the host job continues to done (MGEN-C-071.2)

## MGEN-C-072.1

- Result: **pass**
- Method: `flow:mgen-remote-browser-parity`
- Tests run (all passed): `src_media_test_access-remote-browser.test.ts.log` "MGEN-C-072.1 a remote client receives stage, step and preview events for a running job, the same sequence as a local one"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A remote browser receives stage, step and preview events for a running job. Preconditions: a browser connected over LAN access with a credential granting `media:generate`, and a local browser; net-capture on the remote browser; comfy-stub renders with previews. Observed: the remote browser receives stage, step and preview events for the running job, the same sequence as the local one (MGEN-C-072.1...

## MGEN-C-072.2

- Result: **pass**
- Method: `flow:mgen-remote-browser-parity`
- Tests run (all passed): `src_media_test_access-remote-browser.test.ts.log` "MGEN-C-072.2 a remote client’s media read returns bytes identical to a local read"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: A remote browser's media read returns bytes identical to a local read. Preconditions: a browser connected over LAN access with a credential granting `media:generate`, and a local browser; net-capture on the remote browser; comfy-stub renders with previews. Observed: both reads return identical bytes (MGEN-C-072.2)

## MGEN-C-080.1

- Result: **pass**
- Method: `flow:mgen-status-panel-and-block`
- Tests run (all passed): `src/media/MediaStatusPanel.test.tsx` "MGEN-C-080.1 while a job renders the status panel and the Settings > ComfyUI block each show the backend ready, the queu"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: While a job renders, the status panel and the Settings > ComfyUI status block each show the backend ready, the queue length and the GPU held. Preconditions: run A on the desktop browser: ComfyUI backend ready, chat-model loaded and shares GPU on, one job rendering held at a step and one queued, and the media store holding the four items of contract:mgen-storage-summary (4 items, 16 MB). Run B in t...

## MGEN-C-080.2

- Result: **pass**
- Method: `flow:mgen-status-panel-and-block`
- Tests run (all passed): `src/media/MediaStatusPanel.test.tsx` "MGEN-C-080.2 with the forwarding backend the status panel names the linked machine and whether it is reachable, live"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: With the forwarding backend selected, the status panel names the linked machine and whether it is reachable. Preconditions: run A on the desktop browser: ComfyUI backend ready, chat-model loaded and shares GPU on, one job rendering held at a step and one queued, and the media store holding the four items of contract:mgen-storage-summary (4 items, 16 MB). Run B in the Android app: link-pair with F ...

## MGEN-C-080.3

- Result: **pass**
- Method: `flow:mgen-status-chip`
- Tests run (all passed): `src_media_test_vectors-status-view.test.ts.log` "MGEN-C-080.3 vector:mgen_status_view/sv-001 a job renders with one queued: chip shows stage, whole percent and queue len"; `src_media_test_vectors-status-view.test.ts.log` "MGEN-C-080.3 vector:mgen_status_view/sv-002 idle with the GPU not held: no chip, panel reads idle"; `src_media_test_vectors-status-view.test.ts.log` "MGEN-C-080.3 MGEN-C-080.5 MGEN-C-080.8 MGEN-C-080.9 MGEN-C-080.10 MGEN-C-084.5 vector:mgen_status_view/sv-006 a queued j"; `src/media/mgen-status-view.vectors.test.ts` "MGEN-C-080.3 vector:mgen_status_view/sv-001 a job renders with one queued: chip shows stage, whole percent and queue len"; `src/media/mgen-status-view.vectors.test.ts` "MGEN-C-080.3 vector:mgen_status_view/sv-002 idle with the GPU not held: no chip, panel reads idle"; `src/media/mgen-status-view.vectors.test.ts` "MGEN-C-080.3 MGEN-C-080.5 MGEN-C-080.8 MGEN-C-080.9 MGEN-C-080.10 MGEN-C-084.5 vector:mgen_status_view/sv-006 a queued j"; `src/components/Shell.media-status.test.tsx` "MGEN-C-080.3 while a job renders the header chip shows its stage, whole-number percent and queue length on every shell s"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0) | cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: While a job renders, the header chip shows its stage, its percent as a whole number and the queue length, and the chip is absent when the queue phase is idle and the GPU is not held. Preconditions: desktop browser on the chat screen; chat-model M loaded and shares GPU on; the next load of M delayed by 5 s; comfy-stub holds renders step by step; nothing queued and the GPU not held. Observed: before...

## MGEN-C-080.4

- Result: **pass**
- Method: `flow:mgen-status-chip`
- Tests run (all passed): `src/components/Shell.media-status.test.tsx` "MGEN-C-080.4 activating the header chip opens the status panel, and closing it returns to the same screen without a page"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: Activating the header chip opens the status panel, and the panel can be closed back to the same screen. Preconditions: desktop browser on the chat screen; chat-model M loaded and shares GPU on; the next load of M delayed by 5 s; comfy-stub holds renders step by step; nothing queued and the GPU not held. Observed: activating the chip opens the panel, closing it returns to the chat screen with the s...

## MGEN-C-080.5

- Result: **pass**
- Method: `flow:mgen-status-chip`
- Tests run (all passed): `src_media_test_vectors-status-view.test.ts.log` "MGEN-C-080.3 MGEN-C-080.5 MGEN-C-080.8 MGEN-C-080.9 MGEN-C-080.10 MGEN-C-084.5 vector:mgen_status_view/sv-006 a queued j"; `src_media_test_vectors-status-view.test.ts.log` "MGEN-C-080.5 MGEN-C-080.10 vector:mgen_status_view/sv-008 reloading once no holder remains: chip and panel show the relo"; `src/media/mgen-status-view.vectors.test.ts` "MGEN-C-080.3 MGEN-C-080.5 MGEN-C-080.8 MGEN-C-080.9 MGEN-C-080.10 MGEN-C-084.5 vector:mgen_status_view/sv-006 a queued j"; `src/media/mgen-status-view.vectors.test.ts` "MGEN-C-080.5 MGEN-C-080.10 vector:mgen_status_view/sv-008 reloading once no holder remains: chip and panel show the relo"; `src/components/Shell.media-status.test.tsx` "MGEN-C-080.5 while the queue phase is reloading the chip and the panel show the reloading stage naming the model, and th"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0) | cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: While the queue phase is reloading, the header chip and the status panel show `string:mgen.stage.reloading` naming the model, and the chip disappears once the model is loaded. Preconditions: desktop browser on the chat screen; chat-model M loaded and shares GPU on; the next load of M delayed by 5 s; comfy-stub holds renders step by step; nothing queued and the GPU not held. Observed: after j2's en...

## MGEN-C-080.6

- Result: **pass**
- Method: `flow:mgen-status-panel-and-block`
- Tests run (all passed): `src/media/MediaStatusPanel.test.tsx` "MGEN-C-080.6 the status panel and the Settings > ComfyUI block show the storage summary item count and total size"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: The status panel and the Settings > ComfyUI status block show the storage summary's item count and total size. Preconditions: run A on the desktop browser: ComfyUI backend ready, chat-model loaded and shares GPU on, one job rendering held at a step and one queued, and the media store holding the four items of contract:mgen-storage-summary (4 items, 16 MB). Run B in the Android app: link-pair with ...

## MGEN-C-080.7

- Result: **pass**
- Method: `flow:mgen-status-live-percent`
- Tests run (all passed): `src/media/MediaStatusPanel.test.tsx` "MGEN-C-080.7 a step event changes the percent in the chip, the panel and the Settings > ComfyUI block without a page rel"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: A step event changes the percent in the chip, the panel and the Settings > ComfyUI status block without a page reload, and all three show the same value. Preconditions: desktop browser showing Settings > ComfyUI with the status block and the chip, and the panel opened from the chip (the panel and the block in two tabs of one browser where the panel covers the block); a page-lifetime marker in each...

## MGEN-C-080.8

- Result: **pass**
- Method: `flow:mgen-status-gate-only`
- Tests run (all passed): `src_media_test_vectors-status-view.test.ts.log` "MGEN-C-080.8 MGEN-C-080.9 MGEN-C-084.5 vector:mgen_status_view/sv-003 gate-only hold: ComfyUI rendering with no percent "; `src_media_test_vectors-status-view.test.ts.log` "MGEN-C-080.3 MGEN-C-080.5 MGEN-C-080.8 MGEN-C-080.9 MGEN-C-080.10 MGEN-C-084.5 vector:mgen_status_view/sv-006 a queued j"; `src/media/mgen-status-view.vectors.test.ts` "MGEN-C-080.8 MGEN-C-080.9 MGEN-C-084.5 vector:mgen_status_view/sv-003 gate-only hold: ComfyUI rendering with no percent "; `src/media/mgen-status-view.vectors.test.ts` "MGEN-C-080.3 MGEN-C-080.5 MGEN-C-080.8 MGEN-C-080.9 MGEN-C-080.10 MGEN-C-084.5 vector:mgen_status_view/sv-006 a queued j"; `src/components/Shell.media-status.test.tsx` "MGEN-C-080.8 during a gate-only hold the chip shows ComfyUI rendering with no percent and no queue length on every shell"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0) | cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: During a gate-only hold, the header chip shows `string:mgen.status.comfyui_rendering` with no percent and no queue length, and the chip disappears once the gate node releases the GPU. Preconditions: desktop browser on the chat screen with a page-lifetime marker; gate-node driver with the Settings > ComfyUI gate toggle on; chat-model M loaded and `${string:mgen.settings.shares_gpu}` on; every load ...

## MGEN-C-080.9

- Result: **pass**
- Method: `flow:mgen-status-gate-only`
- Tests run (all passed): `src_media_test_vectors-status-view.test.ts.log` "MGEN-C-080.8 MGEN-C-080.9 MGEN-C-084.5 vector:mgen_status_view/sv-003 gate-only hold: ComfyUI rendering with no percent "; `src_media_test_vectors-status-view.test.ts.log` "MGEN-C-080.3 MGEN-C-080.5 MGEN-C-080.8 MGEN-C-080.9 MGEN-C-080.10 MGEN-C-084.5 vector:mgen_status_view/sv-006 a queued j"; `src/media/MediaStatusPanel.test.tsx` "MGEN-C-080.9 during a gate-only hold the panel and the block show ComfyUI rendering as the running job and the GPU held"; `src/media/mgen-status-view.vectors.test.ts` "MGEN-C-080.8 MGEN-C-080.9 MGEN-C-084.5 vector:mgen_status_view/sv-003 gate-only hold: ComfyUI rendering with no percent "; `src/media/mgen-status-view.vectors.test.ts` "MGEN-C-080.3 MGEN-C-080.5 MGEN-C-080.8 MGEN-C-080.9 MGEN-C-080.10 MGEN-C-084.5 vector:mgen_status_view/sv-006 a queued j"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0) | cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: During a gate-only hold, the status panel and the Settings > ComfyUI status block show `string:mgen.status.running_job` with `string:mgen.status.comfyui_rendering` and show `string:mgen.status.gpu_held`. Preconditions: desktop browser on the chat screen with a page-lifetime marker; gate-node driver with the Settings > ComfyUI gate toggle on; chat-model M loaded and `${string:mgen.settings.shares_g...

## MGEN-C-080.10

- Result: **pass**
- Method: `flow:mgen-status-gate-only`
- Tests run (all passed): `src_media_test_vectors-status-view.test.ts.log` "MGEN-C-080.3 MGEN-C-080.5 MGEN-C-080.8 MGEN-C-080.9 MGEN-C-080.10 MGEN-C-084.5 vector:mgen_status_view/sv-006 a queued j"; `src_media_test_vectors-status-view.test.ts.log` "MGEN-C-080.10 MGEN-C-030.8 vector:mgen_status_view/sv-007 the queue drained while the gate node still holds: ComfyUI ren"; `src_media_test_vectors-status-view.test.ts.log` "MGEN-C-080.5 MGEN-C-080.10 vector:mgen_status_view/sv-008 reloading once no holder remains: chip and panel show the relo"; `src/media/MediaStatusPanel.test.tsx` "MGEN-C-080.10 when the queue drains while the gate node holds, chip, panel and block show ComfyUI rendering and never re"; `src/media/mgen-status-view.vectors.test.ts` "MGEN-C-080.3 MGEN-C-080.5 MGEN-C-080.8 MGEN-C-080.9 MGEN-C-080.10 MGEN-C-084.5 vector:mgen_status_view/sv-006 a queued j"; `src/media/mgen-status-view.vectors.test.ts` "MGEN-C-080.10 MGEN-C-030.8 vector:mgen_status_view/sv-007 the queue drained while the gate node still holds: ComfyUI ren"; `src/media/mgen-status-view.vectors.test.ts` "MGEN-C-080.5 MGEN-C-080.10 vector:mgen_status_view/sv-008 reloading once no holder remains: chip and panel show the relo"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0) | cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: When the queue drains while the gate node still holds the GPU, the header chip, the status panel and the Settings > ComfyUI status block show `string:mgen.status.comfyui_rendering` and not `string:mgen.stage.reloading`, then show `string:mgen.stage.reloading` naming the model once the gate node releases, and the chip disappears once the model is loaded. Preconditions: desktop browser on the chat s...

## MGEN-C-080.11

- Result: **pass**
- Method: `flow:mgen-own-prompts-skip-gate`
- Tests run (all passed): `src/media/MediaStatusPanel.test.tsx` "MGEN-C-080.11 with the gate toggle on, a TurboLLM job goes from its stages to reloading to idle and never shows ComfyUI "
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: With the gate toggle on and no render started directly in ComfyUI, a TurboLLM job's header chip, status panel and Settings > ComfyUI status block go from the job's stages to `string:mgen.stage.reloading` and then to idle, and never show `string:mgen.status.comfyui_rendering`. Preconditions: gate-node host with the gate toggle on and the gate node of this release installed; chat-model M loaded with...

## MGEN-C-081.1

- Result: **not run**
- Method: `measure:mgen-network-destinations`
- Tests run (all passed): `src_media_test_jobs-privacy.test.ts.log` "MGEN-C-081.1 during a job TurboLLM opens no network connection for it other than to the selected backend and the request"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

measure:mgen-network-destinations requires net-capture of the release daemon's outbound connections on the desktop reference machine (60 s idle baseline, then four jobs followed from a remote browser). Not available here. A stand-in (jobs-privacy.test.ts, in-process destination recording) ran and passed; supporting evidence only.

- Environment limits: see Environment above; scenario: During a job, TurboLLM opens no network connection for it other than to the selected backend and the requesting client. Preconditions: net-capture records the daemon's outbound connections during a 60 s idle baseline and during a 60 s run of four jobs (one per mode) followed from a remote browser; telemetry left at its default. Observed: pass when every connection opened during the job run and abs...

## MGEN-C-081.2

- Result: **pass**
- Method: `inspect:mgen-telemetry-payloads`
- Tests run (all passed): `src_media_test_jobs-privacy.test.ts.log` "MGEN-C-081.2 telemetry sent during a job contains no prompt text, no media and no job parameters"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: Telemetry payloads sent during a job contain no prompt text, no media and no job parameters. Preconditions: telemetry on, pointed at a capturing endpoint; run four jobs with the prompt `TELEMETRY-CANARY-7f3a` and seed 913577; capture every telemetry payload sent during and for 5 minutes after the jobs. Observed: no payload contains the canary text, the seed, any job parameter value, any media byte...

## MGEN-C-081.3

- Result: **pass**
- Method: `inspect:mgen-log-privacy`
- Tests run (all passed): `src_media_test_jobs-privacy.test.ts.log` "MGEN-C-081.3 with "Log prompts and responses" off the daemon log holds no prompt text from a job"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: With "Log prompts and responses" off, the daemon log holds no prompt text from a job. Preconditions: "Log prompts and responses" off; run two jobs with the prompt `LOG-CANARY-19c2`, one failing; read the daemon log. Then turn the setting on and repeat as a control. Observed: with the setting off, the log holds one line per job state change with job ID, origin kind, mode, state, duration and failur...

## MGEN-C-082.1

- Result: **pass**
- Method: `flow:mgen-comfy-input-cleanup`
- Tests run (all passed): `src_media_test_jobs-privacy.test.ts.log` "MGEN-C-082.1 after an image to image job the input TurboLLM uploaded is no longer in the ComfyUI input folder"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0)

- Environment limits: see Environment above; scenario: After an image to image job, the input TurboLLM uploaded is no longer in ComfyUI's input folder. Preconditions: comfy-stub keeps a real input folder and supports deleting uploads. Observed: after each job ends (done, and cancelled) the file TurboLLM uploaded is no longer in comfy-stub's input folder, and files placed there by others are untouched.

## MGEN-C-083.1

- Result: **fail**
- Method: `inspect:mgen-status-strings-from-keys`
- Tests run (all passed): `src/media/mgen-strings.test.tsx` "MGEN-C-083.1 every visible text of the Media generation category, chip, panel, block and start fields comes from an mgen"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

The bound test (mgen-strings.test.tsx) passes for the states it shows. The procedure also requires the start command and working folder fields "read-only in a remote browser with `${string:mgen.settings.local_only}`", and that state does not exist in the web UI (see MGEN-C-003.8), so that state's texts cannot be collected. The required control run (one string hard-coded by the harness, reported as a failure) is not part of the test either.

- Environment limits: see Environment above; scenario: Every visible text of the Settings > Media generation category, the status chip, the status panel, the Settings > ComfyUI status block and the start command and working folder fields comes from a `mgen.` string key. Preconditions: run the web UI with a pseudo-locale catalogue in which every `mgen.` string is wrapped in the markers `⟦` and `⟧` and lengthened by a third; show each parent-owned surfa...

## MGEN-C-083.2

- Result: **pass**
- Method: `flow:mgen-status-locale`
- Tests run (all passed): `src/media/mgen-strings.test.tsx` "MGEN-C-083.2 in de-DE the panel storage size uses a decimal comma and the percent the locale format with no decimals; en"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: In a locale with a comma decimal separator, the storage size in the status panel uses a comma, and the percent uses the locale's percent format with no decimal part. Preconditions: browser locale de-DE (comma decimal separator); media store holding three items totalling 1,500,000 bytes, so the size has a decimal part; one job rendering at a status percent of 42.7 (the script of flow:mgen-status-li...

## MGEN-C-084.1

- Result: **not run**
- Method: `a11y:mgen-settings-keyboard-labels`
- Tests run (all passed): `src/screens/SettingsScreen.media-generation.test.tsx` "MGEN-C-084.1 every control of Settings > Media generation is reached by Tab in order, has a label and works with the key"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

The keyboard and label part ran and passed (SettingsScreen.media-generation.test.tsx, jsdom + user-event). The check's observation "an automated accessibility scan of the section reports no violations at the project's configured level" was not run: no accessibility scanner (axe-core or similar) is installed in turbollm/web and no test performs a scan. The Android app view precondition is out of this target.

- Environment limits: see Environment above; scenario: Every control of Settings > Media generation can be reached and operated by keyboard and has a label. Preconditions: desktop browser and the Android app view; Settings > Media generation open with the ComfyUI backend, and on the phone with the forwarding backend and two links. Observed: every interactive element of the section (backend choice, `mgen.settings.shares_gpu`, `mgen.settings.setup.open_...

## MGEN-C-084.2

- Result: **pass**
- Method: `a11y:mgen-availability-announcement`
- Tests run (all passed): `src/screens/SettingsScreen.media-generation.test.tsx` "MGEN-C-084.2 a change of availability from starting to ready is announced once, politely"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: A change of availability from starting to ready produces one polite announcement. Preconditions: flow:mgen-autostart-local set-up; Settings > Media generation open; screen reader event capture (live region log) on. Observed: the live region log shows exactly one polite announcement for the change from starting to ready, and none while availability stays the same.

## MGEN-C-084.3

- Result: **not run**
- Method: `a11y:mgen-status-chip-keyboard`
- Tests run (all passed): `src/components/Shell.media-status.test.tsx` "MGEN-C-084.3 the chip is reached by Tab, is named by chip_label with stage, percent and queue length, opens the panel wi"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

The keyboard part ran and passed (Shell.media-status.test.tsx: Tab reaches the chip, name from chip_label, Enter and Space open the panel, Escape returns focus). The observation "an automated accessibility scan of the chip and the open panel reports no violations" was not run: no accessibility scanner is installed and no test performs one.

- Environment limits: see Environment above; scenario: The header chip is reachable by keyboard, its accessible name is `string:mgen.status.chip_label` with the current stage, percent and queue length, activating it with Enter or Space opens the panel, and Escape closes the panel and returns focus to the chip. Preconditions: desktop browser on the chat screen; one job rendering held at a step, one queued. Observed: the chip is reached by Tab; its acce...

## MGEN-C-084.4

- Result: **pass**
- Method: `a11y:mgen-status-chip-announcements`
- Tests run (all passed): `src/components/Shell.media-status.test.tsx` "MGEN-C-084.4 percent changes are not announced; the chip appearing and disappearing are each announced once, politely"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: Percent changes in the chip are not announced step by step; only the chip appearing and disappearing are announced, once each, politely. Preconditions: desktop browser with the live region log on; chip absent; comfy-stub renders 30 steps at 200 ms; no model loaded, so the chip disappears as soon as the job ends. Observed: the live region log holds exactly two announcements from the chip, both poli...

## MGEN-C-084.5

- Result: **pass**
- Method: `a11y:mgen-status-chip-comfyui-name`
- Tests run (all passed): `src_media_test_vectors-status-view.test.ts.log` "MGEN-C-080.8 MGEN-C-080.9 MGEN-C-084.5 vector:mgen_status_view/sv-003 gate-only hold: ComfyUI rendering with no percent "; `src_media_test_vectors-status-view.test.ts.log` "MGEN-C-080.3 MGEN-C-080.5 MGEN-C-080.8 MGEN-C-080.9 MGEN-C-080.10 MGEN-C-084.5 vector:mgen_status_view/sv-006 a queued j"; `src/media/mgen-status-view.vectors.test.ts` "MGEN-C-080.8 MGEN-C-080.9 MGEN-C-084.5 vector:mgen_status_view/sv-003 gate-only hold: ComfyUI rendering with no percent "; `src/media/mgen-status-view.vectors.test.ts` "MGEN-C-080.3 MGEN-C-080.5 MGEN-C-080.8 MGEN-C-080.9 MGEN-C-080.10 MGEN-C-084.5 vector:mgen_status_view/sv-006 a queued j"; `src/components/Shell.media-status.test.tsx` "MGEN-C-084.5 during a gate-only hold the chip is named chip_label_comfyui, and a rendering job names it chip_label"
- Command: cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-timeout=300000 --test-reporter=spec <file>  (one file per process, 4 in parallel; 65 files, 574 tests, 574 pass, 0 fail, 0 skipped; every file exit 0) | cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: During a gate-only hold, the header chip's accessible name is `string:mgen.status.chip_label_comfyui`. Preconditions: desktop browser on the chat screen; live region log on; gate-node driver with the gate toggle on; chat-model loaded; queue empty; comfy-stub ready and holding renders step by step. Observed: during the gate-only hold the chip's accessible name is exactly `${string:mgen.status.chip_...

## MGEN-C-084.6

- Result: **fail**
- Method: `a11y:mgen-start-fields-and-category-keyboard`
- Tests run (all passed): `src/screens/SettingsScreen.media-generation.test.tsx` "MGEN-C-084.6 the Media generation category and the start command and working folder fields are reached and operated by k"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

The bound test (SettingsScreen.media-generation.test.tsx) passes for the keyboard path, names and description on the local browser. Two observations are not met: "In a remote browser the read-only fields are still reached by Tab and expose `${string:mgen.settings.local_only}` in their description" fails because the fields are never read-only and never carry that description (see MGEN-C-003.8); and the automated accessibility scan of the sidebar and the ComfyUI section was not run (no scanner such as axe-core is installed in turbollm/web).

- Environment limits: see Environment above; scenario: The start command and working folder fields in Settings > ComfyUI and the Media generation category in the Settings sidebar can be reached and operated by keyboard and each has a label. Preconditions: desktop browser on this computer; Settings open on General; screen reader capture (accessibility tree snapshots) on. Observed: the Media generation category entry is reached by Tab in the sidebar's v...

## MGEN-C-085.1

- Result: **pass**
- Method: `flow:mgen-status-live-percent`
- Tests run (all passed): `src/media/MediaStatusPanel.test.tsx` "MGEN-C-085.1 a job at 42.7 percent shows 42 in the locale format in the chip, the panel and the block"; `src/media/mgen-strings.vectors.test.ts` "MGEN-C-085.1 vector:mgen_percent_display/pd-001 MGEN-C-085.1"; `src/media/mgen-strings.vectors.test.ts` "MGEN-C-085.1 MGEN-C-085.2 vector:mgen_percent_display/pd-003 finished rendering"; `src/media/mgen-strings.vectors.test.ts` "MGEN-C-085.1 MGEN-C-085.2 vector:mgen_percent_display/pd-004 start"; `src/media/mgen-strings.vectors.test.ts` "MGEN-C-085.1 MGEN-C-085.2 vector:mgen_percent_display/pd-005 below one"; `src/media/mgen-strings.vectors.test.ts` "MGEN-C-085.1 MGEN-C-085.2 vector:mgen_percent_display/pd-006 already whole"; `src/media/mgen-strings.vectors.test.ts` "MGEN-C-085.1 MGEN-C-085.2 vector:mgen_percent_display/pd-007 just under a whole number"; `src/media/mgen-strings.vectors.test.ts` "MGEN-C-085.1 MGEN-C-085.2 vector:mgen_percent_display/pd-008 notification example"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: A job whose percent is 42.7 shows 42 % (in the locale's format) in the header chip, the status panel and the Settings > ComfyUI status block. Preconditions: desktop browser showing Settings > ComfyUI with the status block and the chip, and the panel opened from the chip (the panel and the block in two tabs of one browser where the panel covers the block); a page-lifetime marker in each tab; comfy-...

## MGEN-C-085.2

- Result: **pass**
- Method: `flow:mgen-status-live-percent`
- Tests run (all passed): `src/media/MediaStatusPanel.test.tsx` "MGEN-C-085.2 a job at 99.9 percent shows 99, not 100"; `src/media/mgen-strings.vectors.test.ts` "MGEN-C-085.2 vector:mgen_percent_display/pd-002 never rounds up to 100"; `src/media/mgen-strings.vectors.test.ts` "MGEN-C-085.1 MGEN-C-085.2 vector:mgen_percent_display/pd-003 finished rendering"; `src/media/mgen-strings.vectors.test.ts` "MGEN-C-085.1 MGEN-C-085.2 vector:mgen_percent_display/pd-004 start"; `src/media/mgen-strings.vectors.test.ts` "MGEN-C-085.1 MGEN-C-085.2 vector:mgen_percent_display/pd-005 below one"; `src/media/mgen-strings.vectors.test.ts` "MGEN-C-085.1 MGEN-C-085.2 vector:mgen_percent_display/pd-006 already whole"; `src/media/mgen-strings.vectors.test.ts` "MGEN-C-085.1 MGEN-C-085.2 vector:mgen_percent_display/pd-007 just under a whole number"; `src/media/mgen-strings.vectors.test.ts` "MGEN-C-085.1 MGEN-C-085.2 vector:mgen_percent_display/pd-008 notification example"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: A job whose percent is 99.9 shows 99, not 100. Preconditions: desktop browser showing Settings > ComfyUI with the status block and the chip, and the panel opened from the chip (the panel and the block in two tabs of one browser where the panel covers the block); a page-lifetime marker in each tab; comfy-stub runs a 1000-step single-sampler render released one step at a time, so the percent moves i...

## MGEN-W-001.1

- Result: **pass**
- Method: `flow:mgen-settings-backend-web`
- Tests run (all passed): `src/screens/SettingsScreen.media-generation.test.tsx` "MGEN-W-001.1 on a desktop daemon the backend choice lists only ComfyUI, selected"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: Settings > Media generation on a desktop daemon lists only `string:mgen.settings.backend_comfyui`, selected. Preconditions: desktop daemon; comfy-stub running; ComfyUI backend selected and ready. Observed: the backend list has exactly one option, the ComfyUI one, marked selected (MGEN-W-001.1)

## MGEN-W-002.1

- Result: **fail**
- Method: `flow:mgen-web-tab-catch-up`
- Tests run (all passed): `src/media/mgen-events.test.tsx` "MGEN-W-002.1 a tab whose connection drops during a render and returns after the job finished shows it finished from the "
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

The bound test (mgen-events.test.tsx) passes: after the dropped connection returns (and in the hidden-tab variant) the page, not reloaded, shows the idle running line, the updated storage count and no chip. The criterion requires the tab to show "the job done with its media item IDs". The web client keeps no ended job: `turbollm/web/src/media/mgen-events.ts` `withJob` drops a job on its end state and `snapshotStatus` keeps only `snapshot.status`, so neither the done state of the job nor its media item IDs reach any element of the page. No web surface of this target shows the finished job with its items.

- Environment limits: see Environment above; scenario: A tab whose connection drops during a render and returns after the job finished shows the job done with its media item IDs, without a page reload. Preconditions: desktop browser following a running job; the browser's connection to the daemon cut by the harness. Observed: after the connection returns, the page (never reloaded: a page-lifetime marker set before the cut is still present) shows the jo...

## MGEN-W-003.1

- Result: **pass**
- Method: `flow:mgen-remote-browser-parity`
- Tests run (all passed): `src/media/mgen-events.test.tsx` "MGEN-W-003.1 a remote and a local browser follow a job through the daemon only and never address ComfyUI"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

Browser half in jsdom (mgen-events.test.tsx: no WebSocket/EventSource or request to any origin but the daemon, local and remote). Preview and media reads through the daemon for a remote credential: access-remote-browser.test.ts (MGEN-C-072.1 preview events, MGEN-C-072.2 identical bytes). No real-browser net-capture.

- Environment limits: see Environment above; scenario: During a job followed from a remote browser, the browser makes no request to the ComfyUI address, and its preview and media reads succeed through the daemon. Preconditions: a browser connected over LAN access with a credential granting `media:generate`, and a local browser; net-capture on the remote browser; comfy-stub renders with previews. Observed: the remote browser made no request to the Comf...

## MGEN-W-004.1

- Result: **pass**
- Method: `flow:mgen-remote-status-chip`
- Tests run (all passed): `src/components/Shell.media-status.test.tsx` "MGEN-W-004.1 during a render a remote browser with media:generate shows the same chip stage, percent and queue length as"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: During a render, a remote browser's header chip and a local browser's header chip show the same stage, percent and queue length. Preconditions: a local browser, a remote browser over LAN access with a credential granting `media:generate`, and a second remote browser whose credential lacks it; comfy-stub releases one step at a time; one more job queued. Observed: after each step the local and the r...

## MGEN-W-004.2

- Result: **pass**
- Method: `flow:mgen-remote-status-chip`
- Tests run (all passed): `src/components/Shell.media-status.test.tsx` "MGEN-W-004.2 a remote browser whose credential lacks media:generate shows no chip during a render"
- Command: cd turbollm/web && npx vitest run  (exit 1: 5051 pass, 1 fail, 26 skipped; the one failure is src/lib/voice/vad/models-on-fixtures.test.ts, outside this feature; all 66 media-generation web tests pass)

- Environment limits: see Environment above; scenario: A remote browser whose credential lacks `media:generate` shows no media generation chip. Preconditions: a local browser, a remote browser over LAN access with a credential granting `media:generate`, and a second remote browser whose credential lacks it; comfy-stub releases one step at a time; one more job queued. Observed: the browser without `media:generate` never shows the chip during the render...
