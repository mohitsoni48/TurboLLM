# QA report: media-generation/workflows / web-typescript / candidate 035f24f1

Candidate commit 035f24f1ea86a3fe241b9231899adc30c7ab67c9 (branch dexter/media-generation-workflows-web-typescript); HEAD checked with `git rev-parse HEAD` before and after the runs, branch not switched. Target phase qa, revision 5, contract 13, 145 bound criteria (MGWF-C and MGWF-W only; Dexter state in `035f24f1/state.json`).

## Environment

macOS (Darwin 25.6.0), Node v26.13.1. No TurboLLM native core: daemon tests ran with TURBOLLM_CORE_PATH=/private/tmp/claude-501/s/198593537894/scratchpad/corestub/core-stub.node (stand-in N-API core). No real ComfyUI and no GPU: tests use the project comfy-stub and a local model-host stub. No desktop reference machine and no 12 GiB GPU (MGWF_REFERENCE_COMFYUI unset). Browser flows run in jsdom (vitest + Testing Library + axe-core) against the fake daemon, not a real browser driver. Every heavy run held a slot of the shared heavy.sh. Free disk on the data volume about 170 GiB. One start-comfy.mts stub started by this session's autostart-timeout.test.ts run (pid 93212) was stopped; the five older stubs were left running.

## Pipeline

1. Static checks (quality profile .dexter/quality/web; logs in `035f24f1/static/`). typecheck exit 0; lint exit 0 (53 warnings, 172 infos); web-typecheck exit 0; rule-tests exit 0 (15 passed). File checks on the 169 changed TS/TSX files (merge base f04b0b80; `static/changed-files.txt`): biome exit 1, react exit 1, rules exit 1. Every finding is inherited: biome's findings (by rule and file) are identical to the same nine files at the merge base (`static/biome-base.log`); ast-grep findings are identical at the base (`static/rules-base.log`); the four react findings in SettingsScreen.tsx are at constructs present at the base (the branch changed 5 lines there). The counts per file equal the engine's recorded inherited_findings and no new finding exists. Static stage passes.
2. Unit, vectors, integration (daemon): cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-concurrency=1 --test-reporter=tap --test-timeout=300000 <file>, one file per process (`tools/run-daemon.sh`). Batch A, 17 MGWF vector files (`daemon/batch-a-vectors/`), all exit 0. Batch B, 18 mgwf-* files plus downloads.disk-rule and downloads.scale (`daemon/batch-b-mgwf/`): 18 exit 0, mgwf-edit-delete-active.test.ts and mgwf-manifest.test.ts exit 1. Both failing files ran once more (`daemon/batch-b-rerun/`) and failed the same tests again. MGWF daemon totals: 37 files, 400 tests, 394 pass, 6 fail (MGWF-C-004.1, .2, .3, .4, .5 and the MGWF-C-012.2 flow test), 0 skipped.
3. Web: cd turbollm/web && npx vitest run <the 15 web test files carrying MGWF or MGEN IDs> (`web/files.txt`): exit 0, 15 files, 115 tests pass (`web/web-run1.log`, `web/web-run1.json`).
4. Parent regression (media-generation, not bound to this target, not in the JSON): the parent QA's 66-file daemon set less the two 2 GiB files (store-register.test.ts, progress-outputs.test.ts, not run: not needed for this target's criteria), 64 files (`daemon/batch-c-parent/`): all exit 0, 582 tests, 582 pass, 0 fail, 0 skipped. Checked specifically: MGEN-C-001.4 (SettingsScreen.media-generation.test.tsx), MGEN-C-043.3 (progress-cancel), MGEN-C-060.4 (progress-restart), MGEN-C-011.5 and MGEN-C-011.6 (jobs-submission and submission vectors), MGEN-C-003.5 (autostart-unreachable and vectors) all pass. Map: `035f24f1/parent-criterion-tests.json`. The wider src/downloads suite beyond disk-rule and scale was not run.
5. Screenshot stage: no golden screenshot method is bound to this target; none run.

Criterion to test map: `035f24f1/criterion-tests.json`. Every bound criterion has at least one executed test carrying its ID.

## Summary

{SUMMARY}

Non-passing: {NONPASS}

MGWF-C-004.1 to .5: the owner's decision on this target waives these at verify until the default models are chosen (SF-27, SF-38); the actual results are recorded here, and the owner must record the waiver. MGWF-C-012.2: open spec conflict SF-45 with the parent's verified MGEN-C-003.5; the build keeps the parent behaviour.

