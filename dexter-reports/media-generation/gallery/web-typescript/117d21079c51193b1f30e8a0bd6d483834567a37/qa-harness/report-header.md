# QA: media-generation/gallery, web-typescript, candidate 117d21079c51193b1f30e8a0bd6d483834567a37

- Contract rev 21, target phase qa, revision 7, with 141 bound criteria.
- Branch `dexter/media-generation-gallery-web-typescript`.
- HEAD was the candidate before and after the runs. The working tree had no changes outside `dexter-reports/` apart from three untracked `__pycache__` files that were already there.

Raw evidence is in `dexter-reports/media-generation/gallery/web-typescript/117d21079c51193b1f30e8a0bd6d483834567a37/`. The criterion-to-test map is `criterion-tests.json`, and the QA harnesses are in `qa-harness/`.

## Verdict

**Not verified.** 139 pass, 1 fail, 1 blocked, 0 flaky, 0 not run.

- **MGGL-C-061.1: fail.** The viewer control labels (Previous, Next, Play, Pause, Position, Volume) have no string keys. This is the open owner decision SF-51, and the web code is unchanged since 9dba783e.
- **MGGL-C-033.1: blocked (environment).** The bound measure's literal rule is that free space stays unchanged within 1 MiB. It failed in all 6 exports over 2 runs because this shared machine's free space drifts by hundreds of MB. The direct evidence shows no temporary copy: the data dir grew 0 bytes and no write stream opened during any export. Memory passes. The 9dba783e QA marked this criterion pass with a caveat; this report does not. To clear it, rerun on an isolated volume or an idle reference machine, or record a waiver.

Fixed since 9dba783e:

- **MGGL-C-020.5 now passes.** Download addresses answer Range with 206. A 1 GiB download dropped at its middle resumes on the same address (If-Range with a strong ETag) and on a fresh address, and the joined file's SHA-256 equals the source. Memory stays within the limit.
- **The raw-spawn guard regression is fixed.** `src/test-support/raw-spawn-guard.test.ts` passes, because ffmpeg now runs through `tetheredExecFile`.

`import-archive.test.ts` ran 4 times (once in the gallery suite and 3 times alone), and it passed 14/14 every time. MGGL-C-043.2 passed in all 4 runs. No flakiness was seen.

## Changes under test (9dba783e..117d2107)

- 29adb2e3 added three transfer tests (SF-61).
- 117d2107 changed `turbollm/src/media/gallery/transfer/{media-transfer-routes,transfer-tokens}.ts` and `thumbnails/thumbnail-maker.ts`:
  - Range and If-Range are now honoured on download addresses.
  - A single-use download token is spent once its last byte is delivered.
  - ffmpeg now runs via `tetheredExecFile`.
- Web code is unchanged.

## Pipeline (Dexter Phase 6 order)

1. **Static checks.** Quality profile web, digest 8a812c19, on this candidate:
   - typecheck, lint, web-typecheck and rule-tests: exit 0.
   - biome, react (ESLint) and rules (ast-grep) ran on the 168 source files changed since quality base 8a59ee6a. They found 102, 39 and 10 findings. Every finding is in a file and count already in the profile's baseline, so there is **no new finding**.
   - Logs are `static-*.log`, and the file list is `changed-src.txt`.
2. **Unit and vectors.** Daemon vectors `src/media/gallery/test/vectors-*.test.ts`: 82 tests, 82 pass, exit 0 (`d1-vectors.tap`).
3. **Integration and flows.**
   - **Daemon gallery suite.** 10 files plus `src/chat/chat-import-routes.characterisation.test.ts`: 105 tests, 105 pass, exit 0. This includes the 3 new transfer tests (`d2-gallery.tap`). `import-archive.test.ts` was then run alone 3 more times (`ia-run1..3.tap`, exit 0 each).
   - **Web gallery suite.** `src/media/gallery` plus two characterisation files outside it: 17 files, 123 tests, 122 pass. MGGL-C-061.1 failed and failed again on rerun (`w1-gallery.log/.json`, `w1-strings-rerun.log/.json`). The 9dba783e run's 18th file, `src/media/chat/chat-video-address.test.tsx`, carries no MGGL ID. It ran in the web regression and passed.
4. **Large-data and measure checks.** QA re-ran all of them on this candidate and did not reuse 9dba783e evidence:
   - Large fixtures came from `tools/reference/mggl_fixtures.py --large` and `qa-harness/prep_large.py` (`prep-large.log`). They were written to the scratchpad and deleted afterwards.
   - `qa-harness/large.qa.ts` (daemon side): `l-020.5.tap`, `l-rest.tap` and `l-rerun-033.tap`, with data in `large-results*.jsonl`.
   - `qa-harness/browser.qa.ts`: a production vite build (`vite-build.log`) in headless Google Chrome. Logs are `b-*.tap` and data is in `browser-results.jsonl`.
5. **Screenshot and accessibility.** No golden screenshots are bound to this target. The a11y methods are jsdom tests in `gallery-a11y.test.tsx`, and they pass.

A bound criterion is verified by the traced tests named in its section. Each such test carries the criterion ID in its name, or a QA harness record does.

## Regression (parent, chat and workflows on this branch)

- **Daemon.** 137 files, run in 3 batches (`regress-batch-0{0,1,2}`, logs `d3-regress-batch-0*.tap`, file list `regress-daemon-all.txt`). The list is unchanged from 9dba783e, since no test file other than transfer.test.ts changed. It covers:
  - every daemon test carrying an MGEN, MGCH or MGWF ID
  - every test under `src/media/test`, `src/media/workflows` and `src/chat/media`
  - `src/test-support/raw-spawn-guard.test.ts`

  Result: 1190 tests, 1184 pass, 6 fail. The 6 failures are exactly the known waived MGWF-C-004.1 to .5 and MGWF-C-012.2. **The raw-spawn guard passes**: "every raw spawn in src is a listed call site, and every listed one still exists".
- **Web.** The 30 web test files carrying MGEN, MGCH or MGWF IDs, plus `src/media/chat/chat-video-address.test.tsx`: 31 files, 214 tests, 214 pass, exit 0 (`w2-regress.log/.json`).

## Environment

- **Machine.** macOS Darwin 25.6.0 on Apple M4 Pro (12 cores, 48 GiB), Node 26 with tsx.
- **No native core.** Daemon tests used `TURBOLLM_CORE_PATH=/private/tmp/claude-501/s/198593537894/scratchpad/corestub/core-stub.node`. Every heavy run went through `heavy.sh`.
- **ffmpeg.** ffmpeg 9.0.2 is on PATH (`/opt/homebrew/bin/ffmpeg`), so the video thumbnail tests exercise the tethered ffmpeg path.
- **Daemon under test.** The measure harnesses use the test author's in-process test daemon, which is a dev build under tsx and not a release build. No project "desktop reference machine" was confirmed.
- **Browser.** Google Chrome headless through Playwright, with a fresh profile per run.
- **Shared machine.** Other agents ran at the same time, along with this QA's own concurrent jobs during the first export-streaming run. This is what affects the free-space reading in MGGL-C-033.1.

## Housekeeping

- The large fixtures, saved archives, browser profiles and web build (about 17 GiB) were written to and deleted from the scratchpad. Daemon temp dirs were removed by the test support.
- One orphaned `start-comfy.mts` stub (pid 97984) was left by this QA's regression batch after its parent test process exited. QA stopped it.
- Three untracked bytecode files, `tools/reference/__pycache__/{mgen_fixtures,mgen_spec_tables,spec_tables}.cpython-314.pyc`, were already present before this QA. QA's Python runs used `-B`.
