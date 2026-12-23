# QA: media-generation/gallery, web-typescript, candidate 9dba783e813ff84a30cf80a15523b71b3e7bf5c8

Contract rev 21, target phase qa, revision 5, 141 bound criteria. Branch `dexter/media-generation-gallery-web-typescript`. HEAD was checked to be the candidate before the runs, and the working tree had no changes outside `dexter-reports/`.

Raw evidence is in `dexter-reports/media-generation/gallery/web-typescript/9dba783e813ff84a30cf80a15523b71b3e7bf5c8/`. The criterion-to-test map is in `criterion-tests.json`, and the QA harnesses are in `qa-harness/`.

## Verdict

**Not verified.** 139 pass, 2 fail, 0 flaky, 0 not run:

- **MGGL-C-061.1: fail.** The viewer's control labels (Previous, Next, Play, Pause, Position, Volume) have no string keys. This is the open owner decision SF-51.
- **MGGL-C-020.5: fail.** Download addresses ignore byte ranges: a Range request answers 200 with the whole file, so a download cannot resume. The bound measure's resume run fails on both runs. Full downloads match the source hash and stay within the memory limit.

Regression outside the bound criteria: **`src/test-support/raw-spawn-guard.test.ts` fails on both runs.** The gallery's ffmpeg call `media/gallery/thumbnails/thumbnail-maker.ts#firstFrame:spawn` is a raw spawn that does not go through `util/tether.ts` and is not listed in `RAW_SPAWN_SITES` (`d3-regress.tap`, rerun `d4-rawspawn-rerun.tap`).

## Pipeline (Dexter Phase 6 order)

1. **Static checks (quality profile web, digest 8a812c19).** typecheck exit 0, lint exit 0, web-typecheck exit 0, rule-tests exit 0. biome, react (ESLint) and rules (ast-grep) ran on the 168 files changed since quality base 8a59ee6a. They found 102, 39 and 10 findings, all in files and counts already in the profile's baseline, so **no new finding**. Logs: `static-*.log`, file list `changed-files.txt`.
2. **Unit and vectors.** Daemon vectors: `src/media/gallery/test/vectors-*.test.ts`, 82 tests, 82 pass, exit 0 (`d1-vectors.tap`).
3. **Integration and flows.**
   - Daemon gallery suite: 10 files plus `src/chat/chat-import-routes.characterisation.test.ts`, 102 tests, 102 pass, exit 0 (`d2-gallery.tap`).
   - Web gallery suite: `src/media/gallery` plus three characterisation files, 18 files, 124 tests, 123 pass. One test fails, MGGL-C-061.1, and failed again on rerun (`w1-gallery.log/.json`, `w1-strings-rerun.log/.json`).
4. **Deferred large-data and measure checks**, run by QA with harnesses under `qa-harness/`:
   - `prep_large.py` and `large.qa.ts`: daemon-side, using the generator's `--large` files. Logs `l-*.tap`, data in `large-results*.jsonl`.
   - `browser.qa.ts`: a production web build in headless Google Chrome. Logs `b-*.tap`, data in `browser-results.jsonl`.
5. **Screenshot and accessibility.** No golden screenshots are bound to this target. The a11y methods are jsdom tests in `gallery-a11y.test.tsx` and pass.

The bound criteria are verified by the traced tests named in each section: a test carries the criterion ID in its name, or a QA harness record does.

## Regression (parent, chat and workflows builds on this branch)

- **Daemon.** 137 files: every daemon test carrying an MGEN, MGCH or MGWF ID, plus every test under `src/media/test`, `src/media/workflows` and `src/chat/media`. Result: 1190 tests, 1183 pass, 7 fail (`d3-regress.tap`, file list `regress-daemon-all.txt`).
  - Six failures are the known waived MGWF-C-004.1 to .5 and MGWF-C-012.2.
  - The seventh is the raw-spawn guard above, a regression from this branch.
  - `src/downloads` GGUF tests were not in the set. downloads.disk-rule and downloads.scale ran and pass.
- **Web.** The 30 web test files carrying MGEN, MGCH or MGWF IDs: 213 tests, 213 pass, exit 0 (`w2-regress.log/.json`, file list `regress-web-files.txt`).

## Environment

- **Machine.** macOS Darwin 25.6.0 on Apple M4 Pro (12 cores, 48 GiB). Node 26 with tsx. No native core: daemon tests used `TURBOLLM_CORE_PATH=/private/tmp/claude-501/s/198593537894/scratchpad/corestub/core-stub.node`. Every heavy run went through `heavy.sh`. ffmpeg is on PATH.
- **Daemon under test.** The measure harnesses use the test author's in-process test daemon, a dev build under tsx, not a release build. No project "desktop reference machine" was confirmed.
- **Browser measures.** They used a `vite build` of turbollm/web written outside the repo, Google Chrome through Playwright 1.64 (headless), and a fresh profile per run.
- **Shared machine.** Other agents ran on this machine at the same time, which matters for the free-space reading in MGGL-C-033.1.

## Housekeeping

- The large files (about 12 GiB of fixtures and archives) were written to and deleted from the scratchpad. Daemon temp dirs are removed by the test support.
- One orphaned `start-comfy.mts` stub (pid 30070), started by the regression run's jobs-submission test, was stopped.
- Three untracked bytecode files appeared during the fixture generation: `tools/reference/__pycache__/{mgen_fixtures,mgen_spec_tables,spec_tables}.cpython-314.pyc`, timestamped 19:56. QA did not remove them because it writes only under dexter-reports.
