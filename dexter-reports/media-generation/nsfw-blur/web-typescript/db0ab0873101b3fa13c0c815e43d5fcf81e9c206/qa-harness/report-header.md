# QA: media-generation/nsfw-blur, web-typescript, candidate db0ab0873101b3fa13c0c815e43d5fcf81e9c206

- Contract rev 8, target phase qa, revision 3, with 77 bound criteria (every MGNB-C-* and MGNB-W-001.1/.2).
- Branch `dexter/media-generation-nsfw-blur-web-typescript`. The candidate includes the verified api build a8dfa60e merged in, for MGNB-C-001.4.
- HEAD was the candidate before and after the runs. The working tree had no changes outside `dexter-reports/`, apart from three untracked `__pycache__` files that were already there.

Raw evidence is in `dexter-reports/media-generation/nsfw-blur/web-typescript/db0ab0873101b3fa13c0c815e43d5fcf81e9c206/`. The criterion-to-test map is `criterion-tests.json`. QA harnesses and the report generator are in `qa-harness/`.

## Verdict

**Not verified.** @@COUNTS@@ (77 criteria).

Each of these is blocked because the owner's input or the reference environment does not exist. The brief says the owner will waive them:

- **MGNB-C-008.6: blocked.** There is no labelled NSFW set and no signed tuning record (`specs/media-generation/nsfw-blur/evidence/tuning-record.json` is absent). `inspect-tuning-record.ts` failed twice for that reason.
- **MGNB-C-008.7: blocked.** There is no signed record and no calibration set. The one-place / Values-table half passes in `tuning.test.ts`.
- **MGNB-C-009.1: blocked.** There is no NSFW tuning image, no release build and no reference machine. `measure-offline-judging.ts` failed twice because `MGNB_OFFLINE_NSFW_IMAGE` is not set.
- **MGNB-C-009.2: blocked.** It has the same preconditions as 009.1, plus the online run with a baseline on the reference machine.

**The real classifier was exercised end to end.** The pinned Marqo nsfw-image-detection-384 ONNX model was fetched by `scripts/fetch-nsfw-classifier.mjs`, using its `installClassifier`, into `turbollm/.nsfw-classifier/`, which git ignores. The model's SHA-256 is e9350e57…c24d2 and it matched the manifest. It was installed into a scratchpad install directory, so the repo has no `dist/`.

`qa-harness/real-classifier-safe.qa.ts` then ran it, through onnxruntime-web in the classifier child process of the in-process dev daemon, on two safe photos (macOS Big Sur desktop pictures converted to PNG), with every non-loopback connection refused:

- Both images read `safe`, with reason empty and classifier version `marqo-nsfw-image-detection-384-onnx-8edc47ee`.
- Judging took 640 ms and 266 ms.
- The state read `ready`.
- No connection was opened.
- Result: `real-classifier-run1.tap`, exit 0.

## Pipeline (Dexter Phase 6 order)

1. **Static checks.** Quality profile web, digest 8a812c19, base 117d2107, on the 173 source files changed since the base (`changed-src.txt`):
   - typecheck, lint, web-typecheck and rule-tests: exit 0.
   - biome, react (ESLint) and rules (ast-grep) found 53, 4 and 7 error findings. Every one is in a file and count already in the profile's baseline: biome in auth/boot/config/gateway/server/App.tsx, react in App.tsx, rules in config/gateway/server/App.tsx/live-events.ts. There is **no new finding** (`static-findings-vs-baseline.json`).
   - Logs are `static-*.log` and exits are in `static-exits.txt`.
2. **Unit and vectors.**
   - Daemon `vectors-frame-verdict` and `vectors-judges`: 39/39 pass, exit 0 (`d1-vectors.tap`).
   - Web `blur-decision` and `classifier-line` vectors: 29/29 pass, exit 0 (`w0-vectors.log/.json`).
3. **Integration and flows.**
   - Daemon NSFW suite (10 files under `src/media/nsfw/test`, fake classifier, ffmpeg-written video fixtures): 38/38 pass, exit 0 (`d2-nsfw.tap`).
   - Web `src/media/nsfw` (9 files) plus the parent strings tests `mgen-strings.test.tsx` and `mgen-strings.vectors.test.ts`: 11 files, 103/103 pass, exit 0 (`w1-nsfw.log/.json`).
   - QA scripts `inspect-tuning-record.ts` and `measure-offline-judging.ts`: exit 1 twice each, blocked as described above.
4. **Screenshot and accessibility.**
   - `e2e/mgnb-card-blur.spec.ts` ran in Playwright 1.64.0 with Google Chrome 159 (channel `chrome`, headless). It used a temporary config outside the repo (`<scratchpad>/qa-nsfw/pw/qa.config.mjs`) and its own Vite dev server on port 5291, which was not reused and was stopped afterwards. All 3 tests pass (golden landscape, golden portrait, setting-off control), exit 0 (`e2e-run1.log`, `e2e-results.json`).
   - `python3 -B tools/reference/mgnb_golden.py --check` exit 0, so there is no golden drift (`golden-check.log`).
   - No baseline was recorded or updated.
   - The a11y methods (MGNB-C-013.1 to .3) are jsdom tests in the web suite.

A bound criterion is verified by the traced tests named in its section. Each such test carries the criterion ID in its name. For the flows that need browser rendering, the pixel half of "Blurred" is covered by the Chrome e2e on the card only. The other surfaces assert the blurred state hook, the overlay and the controls in jsdom, as the seam plan (section 5.5) set out.

## Regression

The comparison baselines are api candidate a8dfa60e and gallery 117d2107.

**Daemon.** 258 files in 3 batches (`regress-daemon-all.txt`, `regress-batch-a{a,b,c}`, logs `d3-regress-batch-a*.tap`, exits `d3.exit`). The list is:
- the api QA's 225-file regression list: parent, chat, workflows and gallery media, every `src/gateway/*.test.ts`, and `src/{auth,boot,server}*.test.ts`
- its 27-file api suite
- the 6 api vector files

Result: 2606 tests, 2597 pass, 6 fail, 3 skipped.
- **Failures:** exactly the known waived MGWF-C-004.1 to .5 and MGWF-C-012.2. They failed again on the single rerun of their two files (`d3-rerun-mgwf.tap`).
- **Skips:** the 3 env-gated MGAP long-hold measures, the same skips as in the api QA.
- **MGGL-C-043.2** (`import-archive`) passed this time.
- **Nothing newly red.**

**Web.** Full `npx vitest run`: 403 files, 5521 tests, 5493 pass, 2 fail, 26 skipped (`w2-web.log/.json`). The api baseline was 5429 tests; the 92 added are mostly the NSFW tests. The failing files were rerun once (`w2-rerun.log/.json`) and failed again:
- MGGL-C-061.1 `gallery-strings.test.tsx`: the known, waived SF-51.
- `src/lib/voice/vad/models-on-fixtures.test.ts`: `.voice-models/silero_vad.onnx` and `smart-turn-v3.onnx` are missing (VAD models not fetched, environment).

`use-chat-session` passed. **Nothing newly red.**

## Environment

- **Machine.** macOS Darwin 25.6.0 on Apple M4 Pro (arm64), Node v26.13.1 with tsx, ffmpeg 9.0.2 on PATH. Not a confirmed desktop reference machine, and no release build.
- **No native core.** Tests used `TURBOLLM_CORE_PATH=/private/tmp/claude-501/s/198593537894/scratchpad/corestub/core-stub.node` with `--test-concurrency=1`. Heavy runs went through `heavy.sh`.
- **Classifier.** The fake classifier was used for every daemon flow, as checks.md specifies. The real classifier was used only in the QA harness and in the blocked scripts.
- **Browser.** Headless Google Chrome 159 through Playwright 1.64.0.

## Housekeeping

- The temporary Playwright config, the classifier install and the safe test images are in the scratchpad (`<scratchpad>/qa-nsfw/`). The verified model copy stays in `turbollm/.nsfw-classifier/`, which git ignores.
- One orphaned `start-comfy.mts` stub (pid 58388) was left by this QA's regression batch ab after its parent test process exited. QA stopped it.
- QA's Python runs used `-B`.

