# QA: media-generation/api, web-typescript, candidate a8dfa60eaf9bba01ce65bbf207e125574aa7856b

- Contract rev 12, target phase qa, revision 3, with 125 bound criteria (MGAP-C-*).
- Branch `dexter/media-generation-api-web-typescript`, in the main checkout.
- HEAD was the candidate before and after the runs. The only changes outside `dexter-reports/` were three untracked `__pycache__` files that were already there.

Raw evidence is in `dexter-reports/media-generation/api/web-typescript/a8dfa60eaf9bba01ce65bbf207e125574aa7856b/`. The criterion-to-test map is `criterion-tests.json`, and the QA harnesses are in `qa-harness/`.

## Verdict

**Not verified.** 123 pass, 2 blocked, 0 fail, 0 flaky, 0 not run.

- **MGAP-C-030.1 and MGAP-C-080.7: blocked (reference machine).** Their bound method, measure:mgap-long-holds, requires a release build on the desktop reference machine, and neither is available here.
  - QA ran the whole procedure at scale 1 on this machine, in real time with production timeouts, using the in-process dev daemon. Every run passed:
    - run 1: 15 minutes
    - run 2: 20 minutes
    - run 3: 20 minutes, gate only
    - the separate images-long-hold measure: 15 minutes
  - The measurement of record is still owed. The owner can waive it on this evidence or have it run on the reference machine.

Gaps in the candidate's own tests, which QA closed with its own harnesses (each passed):

- **MGAP-C-060.1, 060.2, 081.2.** The tests leave out the method's sdk-client steps, because the project does not declare `openai`. QA ran them with openai 6.26.0 from `turbollm/node_modules` (`qa-harness/sdk-client.qa.ts`, `q-sdk.tap`).
- **MGAP-C-041.5.** The test covers only the real stop. QA ran the method's hard-kill step with the parent's crash model, `crashImageOf` (`qa-harness/video-crash.qa.ts`, `q-041.5-crash.tap`).

## Pipeline (Dexter Phase 6 order)

1. **Static checks.** Quality profile web, digest 8a812c19, base 39c6d274. Run by `qa-harness/static.sh`, logs `static-*.log`, exits in `static.exit`.
   - typecheck, lint, web-typecheck and rule-tests: exit 0.
   - biome and rules (ast-grep) ran on the 76 source files changed since base (`changed-src.txt`). They found 36 and 3 errors. Each file's count is at or below the profile's inherited count, so there is **no new finding**.
   - react did not run: the candidate changes no web file.
2. **Unit and vectors.** `src/media/api/test/*-vectors.test.ts`: 171 tests, 171 pass, exit 0 (`d1-vectors.tap`).
3. **Integration and flows.** The 28 other `src/media/api/test/*.test.ts` files (`d2-files.txt`): 147 tests, 144 pass, 3 skipped, exit 0 (`d2-api.tap`). The 3 skips are the measure runs, which are gated on `MGAP_MEASURE_LONG_HOLDS=1`; QA ran them separately (below).
4. **QA harnesses:**
   - `q-041.5-crash.tap`: 1/1 pass.
   - `q-sdk.tap`: 4/4 pass.
5. **Measures, at scale 1:**
   - `MGAP_MEASURE_LONG_HOLDS=1 MGAP_LONG_HOLDS_SCALE=1 npx tsx --test --test-concurrency=1 --test-timeout=0 src/media/api/test/held-long-holds.test.ts`: 4/4 pass, exit 0, 3311 s (`m-held-long-holds.tap`).
   - `MGAP_LONG_HOLD_MINUTES=15 npx tsx --test --test-timeout=0 src/media/api/test/images-long-hold.measure.ts`: 1/1 pass, exit 0, 915 s (`m-images-long-hold.tap`).
6. **Screenshot and accessibility.** None are bound: this sub-feature has no screen.

A bound criterion is verified by the traced tests named in its section. Each such test carries the criterion ID in its name.

## Regression

- **Daemon.** 225 files in 3 batches (`regress-daemon-all.txt`, `regress-batch-0{0,1,2}`, logs `d3-regress-batch-0*.tap`, exits `d3.exit`). The list is:
  - the gallery QA's 137-file list (parent, chat and workflows media)
  - the gallery suite `src/media/gallery/test`
  - every `src/gateway/*.test.ts`: gateway, anthropic, model-router and the rest
  - `src/{auth,boot,server}*.test.ts`

  Result: 2288 tests, 2281 pass, 7 fail.
  - **6 known failures:** MGWF-C-004.1 to .5 and MGWF-C-012.2, owner-waived on workflows. The same 6 failed on gallery candidate 117d2107.
  - **1 flaky:** MGGL-C-043.2 (`import-archive.test.ts`) failed in batch 01 and passed 14/14 when run alone (`ia-rerun.tap`).
    - First lines: `uncaughtException ENOENT ... gallery/imports/<id>-2`, then `Error: database is not open at MediaRepository.byRequestKey ... EntryImporter.register`. This is a race between the stop and an in-flight import write.
    - Since 117d2107 the candidate's only change in the media store is an added method, `MediaStore.deleteNow`, and the import path is unchanged. The gallery QA saw 4/4 passes, so this is intermittent and not shown to be caused by this candidate. It is still reported.
  - **Nothing else newly red.** All gateway, anthropic, model-router, auth, boot and server tests pass.
- **Web.** Full `npx vitest run` in `turbollm/web` (`w1-web.log/.json`): 5429 tests, 5400 pass, 3 fail, 26 skipped. The failed files were rerun once (`w1-rerun.log/.json`):
  - `src/lib/use-chat-session.test.tsx`: failed, then passed (flaky).
  - MGGL-C-061.1 `gallery-strings.test.tsx`: failed twice. This is the known open gallery fail, SF-51.
  - `src/lib/voice/vad/models-on-fixtures.test.ts`: failed twice, because `.voice-models/smart-turn-v3.onnx` is missing from this machine (environment).

  The candidate changes no file under `turbollm/web` since 117d2107, so no web failure is newly red because of it.
- **Aborted run.** QA's first regression attempt is `aborted-d3-no-file-list.tap`. macOS `split` rejected `-n`, so it started the whole default suite with no file list, and QA stopped it. It is not counted.

## Environment

- **Machine.** macOS Darwin 25.6.0 on Apple M4 Pro (arm64), Node v26.13.1 with tsx. Not a confirmed desktop reference machine.
- **No native core.** `TURBOLLM_CORE_PATH=/private/tmp/claude-501/s/198593537894/scratchpad/corestub/core-stub.node`.
- **Runs.** `--test-concurrency=1`, and every heavy run went through `scratchpad/heavy.sh`.
- **Daemon under test.** The test author's in-process api-daemon (`test-support/test-daemon.ts`), a dev build under tsx, with test-backend as the media backend.
- **Shared machine.** Other agents ran at the same time.
- **Orphan process.** A `start-comfy.mts never` stub (pid 15625, from a test daemon started at 00:55) was seen orphaned during the run. It was gone by the end, and QA did not stop it.
