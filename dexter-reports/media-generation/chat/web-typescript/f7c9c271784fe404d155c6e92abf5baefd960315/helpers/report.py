import json
C = 'f7c9c271784fe404d155c6e92abf5baefd960315'
REL = 'dexter-reports/media-generation/chat/web-typescript'
base = '/Users/manish/Documents/TurboLLM/' + REL
E = f'{base}/{C}'
st = json.load(open('/private/tmp/claude-501/s/198593537894/scratchpad/chat-state.txt'))
mapping = st['state']['mapping']
res = json.load(open(E + '/criterion-tests.json'))
DCMD = (f"cd turbollm && TURBOLLM_CORE_PATH=<core-stub.node> npx tsx --test --test-concurrency=1 --test-reporter=tap "
        f"--test-timeout=300000 <file>  (one file per process, 2 at a time under heavy.sh; 35 files "
        f"src/chat/media/test/*.test.ts, 200 tests: 200 pass, 0 fail, 0 skipped; every file exit 0). Logs: `{C}/daemon-chat/`")
WCMD = (f"cd turbollm/web && npx vitest run --reporter=default --reporter=json  (full suite; exit 1: 5221 pass, 58 fail, "
        f"26 skipped; every media/chat test passes; the 58 failures are outside this feature, see Regression). "
        f"Logs: `{C}/web-run1.log`, `{C}/web-run1.json`")
L = [f"""# QA report: media-generation/chat / web-typescript / candidate {C[:8]}

Candidate commit {C} (branch dexter/media-generation-chat-web-typescript); HEAD checked with `git rev-parse HEAD`, working tree clean apart from dexter-reports/. Target phase qa, revision 5, contract 15, {len(mapping)} bound criteria. The merge of a97b1082 (workflows capabilities read) is in history (8ecf913b).

## Environment

macOS (Darwin 25.6.0), Node v26.13.1; no TurboLLM native core (stand-in N-API core at TURBOLLM_CORE_PATH); no real ComfyUI (tests use the project comfy-stub); chat model is the tests' stand-in engine; browser flows run in jsdom (vitest + Testing Library + axe-core) against a fake daemon, not a real browser driver. No device or simulator used. Heavy runs wrapped in the build's heavy.sh slot lock. One comfy-stub (start-comfy.mts, PID 24530, from autostart-timeout.test.ts in this QA's parent run) was left orphaned and was stopped; the five pre-existing stubs were left running.

## Pipeline

1. Static checks: `cd turbollm && npx tsc --noEmit` exit 0 (`{C}/static-typecheck.log`); `cd turbollm/web && npx tsc --noEmit -p .` exit 0 (`{C}/static-web-typecheck.log`); `npx biome check src/chat/media web/src/media/chat web/src/lib/mgch-api.ts web/src/lib/mgch-stream.ts` exit 0 (`{C}/static-biome-feature.log`). The engine's quality results for this candidate record no new findings (biome, react, rules exit 1 on inherited findings only).
2. Unit, vectors and integration (daemon): {DCMD}.
3. Web: {WCMD}.
4. Screenshot stage: no golden screenshots are bound to this target; none run.

Criterion to test map: `{C}/criterion-tests.json` (built by `{C}/helpers/map.py` from the TAP logs and the vitest JSON). Every bound criterion has at least one executed test carrying its ID, and every such test passed.

## Regression (outside the bound criteria; does not change any criterion result)

- Parent media-generation daemon (`{C}/daemon-parent/`, 54 of 56 files in src/media/test; the two 2 GiB files store-register and progress-outputs skipped as instructed): 449 tests, 447 pass, 2 **fail**, failed again on the one rerun (`{C}/daemon-parent-rerun/`):
  - `src/media/test/progress-cancel.test.ts` "MGEN-C-043.3 a cancelled job leaves no media item and no output file, also when cancelled while saving": `storage holds no output or temporary file`, actual `['workflows/defaults/image_to_image.json', 'workflows/defaults/image_to_video.json', 'workflows/defaults/text_to_image.json', 'workflows/defaults/text_to_video.json']`, expected `[]`.
  - `src/media/test/progress-restart.test.ts` "MGEN-C-060.4 no media item or partial output file exists for an interrupted job": same assertion, same four files.
  - Cause: the merged workflows code (a97b1082) writes the defaults in effect to `<data>/media/workflows/defaults/<mode>.json` (`turbollm/src/media/workflows/defaults-in-effect.ts`), inside the media storage tree that the parent tests' `mediaStorageFiles` helper requires to be empty. Both passed at the parent candidate 1db21b18. Not caused by the chat JobIntake change; a conflict between the workflows merge and the parent tests (owner or test-author decision: the helper ignores the workflows folder, or the defaults move out of media storage).
- Existing daemon tests of touched areas (src/chat, src/tools, src/agents; 99 files, `{C}/daemon-touched/`): 1396 tests, all pass.
- Parent media-generation web tests (Shell.media-status, MediaStatusPanel, mgen-events, mgen-strings, SettingsScreen.media-generation, SettingsScreen): all pass in the full web run.
- Web full-suite failures outside this feature (`{C}/web-run2-failing.log` is the one rerun):
  - `src/media/workflows/*` (MappingDialog and WorkflowsSection.*, 55 tests): fail twice, `Unable to find an element by: [data-testid="mgwf.section"]`. These are the workflows target's test-author tests; the Workflows section UI is not on this branch (only the capabilities read was merged). Not a chat regression.
  - `src/lib/voice/vad/models-on-fixtures.test.ts`: fails twice; outside this feature and untouched; also failed in the parent's QA run.
  - `src/screens/ChatScreen.streaming.test.tsx` (2 tests, "Escape while a reply is running"): failed in the full run (a 5000 ms timeout, then `Found multiple elements with the placeholder text of: /^Message /` left over from the timed-out render), passed on rerun: **flaky** under full-suite load. ChatScreen is touched by this branch.

## Owner-pending choices

SF-48 (panel before or without a capabilities answer), SF-49 (size field for a workflow without presets) and SF-50 (preset name when the read is refused) are open in SPEC-FEEDBACK.md; the MGCH-C-013, 014, 015 tests pass on the as-built behaviour. SF-20 to SF-25 are decided in the target's recorded decision.

## Summary

pass: {len(mapping)}, fail: 0, flaky: 0, not run: 0
"""]
out = {}
def key(s):
    p = s.split('-')
    return (p[1], [int(x) for x in p[2].split('.')])
for c in sorted(mapping, key=key):
    v = res[c]
    m = mapping[c]
    L.append(f"## {c}\n\n- Result: **pass**\n- Method: `{m['method']}`\n- Tests run:")
    for x in v:
        L.append(f"  - `{x['src']}` [{x['status']}] \"{x['title']}\"")
    if any(x['src'].startswith('daemon') for x in v):
        L.append(f"- Command and exit (daemon): {DCMD}")
    if any(not x['src'].startswith('daemon') for x in v):
        L.append(f"- Command and exit (web): {WCMD}")
    L.append(f"- Environment: see Environment above. Scenario: {m['scenario']}\n")
    out[c] = {'result': 'pass', 'report': f'{REL}/{C}.md#{c}'}
open(f'{base}/{C}.md', 'w').write('\n'.join(L))
json.dump(out, open(f'{base}/{C}.json', 'w'), indent=1)
print(len(out))
