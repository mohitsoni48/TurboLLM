# Checks · GPU guard split

How every criterion of `common.md` (and `web.md`, which has no overrides) is observed. Each method names the criteria it proves, its preconditions, its steps and what is observed. Steps are portable: they name the rig's operations below, never a test framework, so the test author binds them to the project's own test runner.

Pass rules for every method: a criterion passes only when every listed observation holds in one run; a timeout, a missing call, an unexpected extra call or a harness error is a failure, never a skip. Texts and numbers come from `common.md`, Values, verbatim.

**Characterisation order.** Every method marked *characterisation* (GPGS-C-001 to GPGS-C-009) is written first and must pass against the unchanged guard before any code moves; it then runs, with the same assertions, against the split guard. Only the rig's builder (below) differs between the two runs. A characterisation method that cannot pass against the unchanged guard is a defect in the method, never a reason to change the assertion. The methods of the reload outcome (GPGS-C-010, aligned with MGEN-C-036 and MGEN-C-116) and the engineering methods (GPGS-C-101 to GPGS-C-103) run against the split only. GPGS-C-010.2, GPGS-C-010.5, GPGS-C-010.6 and GPGS-C-010.7 are expected to fail on the unchanged guard (it leaves the model suspended with no holder, and only logs a reload it cannot run on its engine), and GPGS-C-103 is expected to fail on it too (it polls); each is checked once and recorded.

## Harness

- **guard rig**: one guard built over doubles for every collaborator, each recording every call in one ordered call log:
  - **configuration double**: ComfyUI enabled (the gate toggle), gate node path recorded or not, ComfyUI address, reverse gate on or off, prompt-cache opt-in, selected engine, data folder (a fresh temporary folder per run). Each value can change between steps.
  - **engine double**: a primary engine whose state (stopped, starting, running, stopping, error with a text) and current, restart and recorded load options are scripted. It records each force stop, start (with its report flag), load, restart, error clear and outcome report; it can hold a stop, a spawn (between the pre-start and pre-spawn checks) or a start's rejection until the test lets it go; it runs the pre-start and pre-spawn checks the guard hands it exactly where the real engine runs them; it announces each state change to subscribers and counts its subscribers. It records the failed-load state the guard puts it in (error state with the reason as its error text, the state MGEN-C-033 shows) apart from the paused text of a paused load.
  - **HTTP double**: records each request (method, address, headers, body, deadline) and answers per script: success, a status code, refused connection (the platform client's network-failure error), never answering until the request's deadline, or another error. It can hold an answer until told.
  - **manual clock**: current time (starts at 1 000 000 ms, never at zero), timers that fire only when the test advances the clock, a count of pending timers, and whether each timer is marked not to keep the process alive.
  - **pool-slot stopper, auto-tune, swap lock, engine lookup, reloaded-model notice doubles**: record each call; auto-tune reports running or not; the swap lock serialises the functions it is given and records enter and exit; the engine lookup answers from a scripted registry (engine identity, binary path), whose binary paths are real files in the run's temporary folder or deliberately missing.
  - **reload failure capture**: every reload failure the split guard reports for MGEN-C-116 (model, load options, reason), in order, read from the surface the split gives that record (the status and event channel carry it; their shape is media-generation's and is not asserted here).
  - **log capture**: every information and warning line, in order. An **announce line** is a guard line saying a model is being loaded again (today's texts: "reloading the previous model" and "loading the model whose load it paused"). **status invalidation capture**: every status invalidation announced. **change listener**: counts each change notice and records the guard's holders, held state and reload key at each notice.
  - **builder**: builds today's guard (its constructor plus its after-construction wiring) or the split guard (every collaborator at construction) over the same doubles. Nothing else in the rig knows which one it built.
- **guard vectors**: `vectors/gpgs_guard.json`, cases `gg-001` to `gg-073` (`gg-029`, `gg-033` and `gg-034` retired with GPGS-C-004.4 and GPGS-C-005.3; their behaviour is now `gg-064`, `gg-067` and `gg-068`), checked by `tools/reference/gpgs_guard.py`. A case's `input.build` says which guard it is run against: absent, both today's guard and the split (same effects and reads); `today`, today's guard only (`gg-035`, `gg-036`: behaviour GPGS-C-010.7 changes); `split`, the split only (`gg-063` to `gg-073`, GPGS-C-010). Each case lists the rig's initial state and operations; `effects` are the observable calls and log lines in order (stop, save, restore, start with its binary and report flag, resume, pool-slot stop, auto-tune cancel, held or not held, paused, deferred, load at once, warnings with their text, the not-selected log line of today's guard, the reloaded notice, and on the split `reload failed <model> (<options>): <reason>`, which stands for one reported failed reload: exactly one log line containing the model's name and the reason, the engine double's failed-load state with the reason, and exactly one entry in the reload failure capture with that model, those load options and that reason), `reads` are snapshots of the status and of the guard's queries (claimed, model loaded on release, deferred load). Operations named in the cases map onto the rig: `unload: "held"` holds the engine double's stop, `acquire_before_spawn` lands an acquire while the engine double holds the reload's spawn, `release_before_settle` releases that holder while the double holds the refused start's rejection, `stop_before_settle` stops the guard in that same window before that release, `acquire_before_running` lands an acquire while the reloaded engine is starting.
- **reverse gate vectors**: `vectors/gpgs_reverse_gate.json`, cases `rg-001` to `rg-013`, checked by `tools/reference/gpgs_reverse_gate.py`.
- **restore wait vectors**: `vectors/gpgs_restore_wait.json`, cases `rw-001` to `rw-012`, checked by `tools/reference/gpgs_restore_wait.py`.
- **stand-in engine**: the project's existing stand-in engine (a real engine manager over a stand-in server process that answers readiness and slot save and restore), for methods that need the real engine manager's pre-start, pre-spawn and outcome-report paths.
- **booted daemon**: the daemon booted by its real boot wiring in a temporary data folder, with the stand-in engine registered and selected, ComfyUI enabled with the gate toggle on and a gate node path recorded, the real gateway, registry and auto-tune runner.
- **source probe**: reads the guard's source files, the quality profile's checks (`.dexter/quality/web/profile.json`) and the version history of the named test files.

## Feasibility in the shipped app

Checked at revision 3 against the code the criteria touch, so every check can fail for the reason it names; the GPGS-C-010 entries were checked at revision 8 against the split already on the branch (`turbollm/src/engines/comfy-guard.ts`, `comfy-guard-reload.ts`, `comfy-guard-holders.ts`, `comfy-guard-ports.ts`), `turbollm/src/engines/manager.ts` and the media module's reading of the reload outcome (`turbollm/src/media/gpu-hold.ts`):

- `turbollm/src/engines/comfy-guard.ts` (736 lines, the whole guard): every characterised behaviour of GPGS-C-001 to GPGS-C-009 was traced to its line and ported into `tools/reference/gpgs_guard.py`; the five collaborators wired after construction (pool-slot stopper, auto-tune, swap lock, engine lookup, reloaded-model notice) are each skipped when missing today (`?.` calls at lines 291, 342, 423, 442, 457, 530), so GPGS-C-101.1 and GPGS-C-101.3 fail on today's guard for the reason they describe.
- The time since the last signal is computed only when the last signal time is non-zero (line 717). A manual clock at zero would read empty after an acquire, so the rig's clock starts at 1 000 000 ms.
- The engine manager's current options are empty for a stopping engine (`turbollm/src/engines/manager.ts`, `currentOpts`): a stopping model is force-stopped but is not the one reloaded (vector `gg-027`); GPGS-C-004.2 is observed as the force stop.
- GPGS-C-010.2 (which replaces the retired GPGS-C-004.4) can be reached only when the holder whose acquire refused a reload releases before that refused start settles: in `turbollm/src/engines/comfy-guard-reload.ts` the release then finds nothing suspended (`reloadForRelease` took it) and `settleFailure` puts the model back as suspended with no holder left, so the check fails on the current code for the reason it describes. The engine double holds the start's rejection to open that window (vector `gg-064`).
- GPGS-C-010.5 and GPGS-C-010.6 (which replace the retired GPGS-C-005.3): `isReloadable` in `comfy-guard-reload.ts` only logs an engine that is no longer selected, and GPGS-C-010.7: `checksFor` throws the engine gone text, which `settleFailure` only logs without the model's name. The engine manager (`turbollm/src/engines/manager.ts`) has no call that puts it in the failed-load state without a start attempt; the split may add one or reach the state through the start path, and the checks observe the engine's state, not the means.
- The reload failure record (model, load options, reason) is MGEN-C-116's; no surface for it exists in the guard today, and its status and event shape is media-generation's, so the checks read it from whichever surface the split gives it and assert only its model, options and reason.
- GPGS-C-010.8: today's guard writes its announce line after the selected-engine check (`reloadModel`, `resumePausedLoad`), so a model on an engine no longer selected may be reported with no announce line before it; the check pairs announce lines with outcomes and does not require an announce line before every failure.
- GPGS-C-010.9: a reload kept after a refusal and released after the guard stopped reaches the existing check that throws "the daemon is stopping", which logs the existing warning of GPGS-C-005.9 without naming the model; the check accepts that warning and asserts that nothing starts and no reload failure is reported (no failed-load state, nothing in the reload failure capture, no log line naming the model as failed).
- GPGS-C-010.4 sequences contain no start that rejects for another reason: reporting those failures is out of scope (common.md, Not in scope) beyond the existing log line of GPGS-C-005.10.
- GPGS-C-005.10: the guard logs a reload failure when the engine manager's start rejects (spawn, port or preflight failure, hook refusal). An engine that spawns and then fails its readiness ends in an error state without rejecting, and the guard logs nothing for it today; the check uses a rejecting start.
- GPGS-C-007.5: the platform HTTP client reports a refused connection, a reset connection and an unresolvable host as the same network-failure error, all silent today. The check exercises a refused connection (silent), the request deadline and a non-network error (one warning each), and does not assert on a reset or an unresolvable host.
- `turbollm/src/engines/slot-cache.ts`: the restore already logs its own warning on failure, without the model's name. GPGS-C-103.5 counts warnings that name the model: exactly one.
- `turbollm/src/engines/manager.ts` already offers a subscription to state changes (`onStateChange`, used by media generation), so GPGS-C-103 needs no change to the engine manager (RP-16 stays out of scope).
- `turbollm/src/boot.ts` lines 298 to 343: the guard is built with the configuration store and engine manager only, then wired with five setters after the gateway and auto-tune exist; GPGS-C-101.4 and GPGS-C-101.5 observe that wiring end to end.
- Checked at revision 11 against branch `media-generation` (97443040) and the QA evidence of candidate e8b635b6 (`dexter-reports/gpu-guard-split/web-typescript/e8b635b6fbc2265e735108b962787867d1f2886c.md`):
  - GPGS-C-101.5: with the engine removed from the registry the booted daemon starts nothing and writes `[comfy-guard] <model>: reload after ComfyUI failed: <engine gone text>` as an information line (`turbollm/src/engines/comfy-guard-reload-attempt.ts`, `writeLine`), and the engine manager is put in the failed-load state (`turbollm/src/engines/manager.ts`). This is the reported failed reload of GPGS-C-010.7 and MGEN-C-116, so `flow:gpgs-booted-reload` counts that line at any log level and expects the failed-load state, not a warning and a stopped engine.
  - The base commit before the split: the history was rewritten, so 884a1127 (884a11271b6c) is no longer an ancestor of the branch. Its rewritten copy e9c64de8 (e9c64de8c014) is a commit, is an ancestor of `media-generation`, has the same subject and the same tree a1fe0624 as 884a1127, so every file reads the same at both. Every comparison "before the split" (GPGS-C-102.3, GPGS-C-102.6) uses e9c64de8.
  - e9c64de8 is not on the first-parent line of `media-generation`: the first merge that brings it in is an integration merge (12379d6e, second parent 499c6709) that also carries other features, so "the files changed between e9c64de8 and that merge's second parent" lists other features' files. The split's diff is therefore read from the split's own commits (`contract:gpgs-caller-surface`). Its commits scoped only to gpu-guard-split change no source file outside the guard's files, boot wiring and tests. Two commits scoped to both media-generation and gpu-guard-split (86abbcd6, c8abbfe8) add the reload outcome surface MGEN-C-116 asks for (pending reload, reload failure and its subscriptions, load again, the engine state shown) and its readers in `api/reload-routes.ts`, `api/status-routes.ts`, `services/event-channel.ts`, `services/reload-status.ts`, `services/status-view.ts`, `media/gpu-hold.ts`, `engines/manager.ts` and others; no line of them removes or changes a call to an operation the guard had before the split.
  - GPGS-C-102.6: comparing every assertion line and test declaration of the twelve suites at e9c64de8 and on `media-generation`, ten suites are identical. Only `comfy-guard.swap.test.ts` and `gpu-start-paths.test.ts` differ, both in commit 30473205 ("align three parent tests with contract revision 48"), exactly as listed in `inspect:gpgs-existing-suites-unchanged`.
- `turbollm/src/gateway/model-router.ts`: the swap lock (`withSwapLock`), the pool-slot stop and the record of the reloaded model as the model last loaded exist and are what boot wires today.
- Existing suites named by GPGS-C-102.6: `turbollm/src/engines/comfy-guard.test.ts`, `turbollm/src/engines/comfy-guard.swap.test.ts`, `turbollm/src/gateway/model-router.comfy-reload.test.ts`, `turbollm/src/media/test/gpu-gate-node.test.ts`, `gpu-hold-time-limit.test.ts`, `gpu-lease.test.ts`, `gpu-model-hold-requests.test.ts`, `gpu-model-hold.test.ts`, `gpu-queue-phase.test.ts`, `gpu-start-paths.test.ts`, `gpu-swap.test.ts`, `vectors-gpu-hold.test.ts`. Their engine double has no state-change subscription and builds the guard with setters; both are construction, which GPGS-C-102.3 and GPGS-C-102.6 allow to change. Assertion changes that follow MGEN-C-116, GPGS-C-010.7 and MGEN-C-036.9 are allowed only as listed in `inspect:gpgs-existing-suites-unchanged`.
- `.dexter/quality/web/biome.jsonc`: 300 non-blank lines per file, 50 non-blank lines per function, cognitive complexity at the tool's default, suppression comments reported; test files are exempt from the size rules, the guard's source files are not.
- The restore deadline's exact boundary (a running change at exactly 130 000 ms) is not pinned by the spec; the checks use 129 999 ms and 130 001 ms.

## Methods

### flow:gpgs-replay-guard-vectors
**Criteria:** GPGS-C-001.1, GPGS-C-001.2, GPGS-C-001.3, GPGS-C-001.4, GPGS-C-001.5, GPGS-C-001.6, GPGS-C-001.7, GPGS-C-001.8, GPGS-C-001.9, GPGS-C-002.1, GPGS-C-002.2, GPGS-C-002.3, GPGS-C-002.4, GPGS-C-002.5, GPGS-C-002.6, GPGS-C-003.1, GPGS-C-003.3, GPGS-C-003.4, GPGS-C-004.1, GPGS-C-004.2, GPGS-C-004.3, GPGS-C-004.5, GPGS-C-004.6, GPGS-C-005.1, GPGS-C-005.2, GPGS-C-005.4, GPGS-C-005.5, GPGS-C-005.6, GPGS-C-005.8, GPGS-C-005.9, GPGS-C-005.10, GPGS-C-005.11, GPGS-C-005.12, GPGS-C-006.1, GPGS-C-006.2, GPGS-C-006.3, GPGS-C-006.4, GPGS-C-006.5, GPGS-C-006.6, GPGS-C-008.1, GPGS-C-008.2, GPGS-C-008.3, GPGS-C-009.1, GPGS-C-009.2 (characterisation)
**Preconditions:** guard rig; for each case of `vectors/gpgs_guard.json`, the configuration, registry, engine and auto-tune doubles set from its `input`, lease length from `input.lease` (construction value, else the environment value).
**Steps:**
```yaml
- forEachCase: {vectors: gpgs_guard, against: "today and split unless case.input.build names one"}
- build: {guard: rig, from: case.input}
- apply: {operations: case.input.ops, settleAfterEach: true}
- collect: {effects: callLogAndLog, reads: eachRead}
```
**Observed:** for every case the effects equal `expect.effects` in order, with no extra stop, start, save, restore, pool-slot stop or warning, and the reads equal `expect.reads` field by field. Covers positive cases (`gg-001`, `gg-003`), negatives (`gg-004`, `gg-009`, `gg-013`), boundaries (the lease at its length minus 1 ms and at its length in `gg-010` to `gg-012`; lease length values in `gg-016` to `gg-021`), interruptions (`gg-038` to `gg-041`, `gg-056` to `gg-059`) and concurrency (`gg-007`, `gg-062`). A case without `build`, or with `build: today`, passes on the unchanged guard before it is used; `build: split` cases are run by the GPGS-C-010 methods below against the split only, and `build: today` cases are not run against the split.

### flow:gpgs-acquire-resolves-after-stop
**Criteria:** GPGS-C-001.1, GPGS-C-001.2, GPGS-C-001.8 (characterisation)
**Preconditions:** guard rig, gate toggle on, engine double running model M with its stop held.
**Steps:**
```yaml
- call: {acquire: gateNode, save: first}
- expect: {first: pending, held: false, blocked: false, claimed: true, forceStops: 1}
- call: {acquire: queue, save: second}
- call: {acquire: gateNode, save: third}
- expect: {second: pending, third: pending, forceStops: 1}
- releaseStop: {}
- awaitAll: [first, second, third]
- read: status
- call: {acquire: queue, save: fourth}
- expect: {fourth: resolvedWithinTicks(1), forceStops: 1}
```
**Observed:** no acquire resolves while the stop is held (a resolve before it fails GPGS-C-001.1); after it, all three resolve, exactly one force stop was made (GPGS-C-001.8), and the status reads held and blocked true with holders gate node and queue; a later acquire while held resolves without any timer or engine call and makes no second stop (GPGS-C-001.2).

### flow:gpgs-release-not-held-before-wait
**Criteria:** GPGS-C-001.3, GPGS-C-001.4 (characterisation)
**Preconditions:** guard rig, gate toggle on, engine double running model M with load options O (context size, launch arguments), its start held.
**Steps:**
```yaml
- call: {acquire: gateNode}
- call: {acquire: queue}
- call: {release: gateNode}
- expect: {held: true, blocked: true, starts: 0, holders: [queue]}
- call: {release: queue, save: last}
- expectSynchronously: {held: false, blocked: false}
- expect: {starts: 1, startModel: M, startOptions: O}
- releaseStart: {}
- await: last
```
**Observed:** releasing one of two holders starts nothing and leaves the other listed and the guard held (GPGS-C-001.3); in the same turn as the last release call, before any wait, the guard reports not held and not blocked, and the engine double then receives one start with model M and options O exactly (GPGS-C-001.4).

### flow:gpgs-lease-timing
**Criteria:** GPGS-C-002.1, GPGS-C-002.2, GPGS-C-002.3, GPGS-C-002.4, GPGS-C-002.5 (characterisation)
**Preconditions:** guard rig, lease length 30 minutes given at construction, engine double running model M.
**Steps:**
```yaml
- call: {acquire: gateNode}
- advance: {ms: 1799999}
- expect: {holders: [gateNode], warnings: 0, starts: 0}
- advance: {ms: 1}
- expect: {holders: [], warningsNaming: {gateNode: 1}, starts: 1}
- call: {acquire: queue}
- advance: {ms: 1200000}
- call: {renew: queue}
- advance: {ms: 1799999}
- expect: {holders: [queue], warnings: 0}
- advance: {ms: 1}
- expect: {holders: [], warningsNaming: {queue: 1}}
- call: {renew: gateNode}
- expect: {holders: [], pendingTimers: 0}
- call: {acquire: gateNode}
- advance: {ms: 600000}
- call: {acquire: queue}
- advance: {ms: 1200000}
- expect: {holders: [queue], held: true, warningsNaming: {gateNode: 1}, pendingTimers: 1}
```
**Observed:** a lease fires at its length and not 1 ms before, releases only its holder, logs exactly one warning naming that holder and, as the last holder, starts the reload (GPGS-C-002.1); a renewal restarts the lease from the renewal (GPGS-C-002.2); the same holder's repeated acquire restarts it with no second force stop (run as vector `gg-012`, GPGS-C-002.3); a renewal for a non-holder leaves no holder and no pending timer (GPGS-C-002.4); one lease expiring leaves the other holder's lease pending and the guard held (GPGS-C-002.5).

### flow:gpgs-stop-clears-leases
**Criteria:** GPGS-C-002.6, GPGS-C-005.9 (characterisation)
**Preconditions:** guard rig, engine double running model M; second run with the engine double holding the reload's spawn.
**Steps:**
```yaml
- call: {acquire: gateNode}
- call: {stop: guard}
- expect: {pendingTimers: 0}
- advance: {ms: 3600000}
- expect: {starts: 0, warnings: 0, holders: [gateNode]}
# second run
- call: {acquire: gateNode}
- call: {release: gateNode, save: reload}
- expect: {spawnHeld: true}
- call: {stop: guard}
- releaseSpawn: {}
- await: reload
- expect: {spawned: 0, warningsContaining: {"the daemon is stopping": 1}, reloadSettled: resolved}
```
**Observed:** after the guard is stopped no lease timer is pending, an hour on the clock fires nothing and starts no reload (GPGS-C-002.6); a reload waiting to spawn when the guard stops spawns no engine process, and its release still settles without rejecting (GPGS-C-005.9).

### flow:gpgs-lease-process-exit
**Criteria:** GPGS-C-002.7 (characterisation)
**Preconditions:** a separate process that builds the guard with the real clock and doubles for every other collaborator, lease length 30 minutes, acquires as the gate node and then does nothing more.
**Steps:**
```yaml
- spawnProcess: {script: guard-acquire-then-idle, save: child}
- waitForLine: {process: child, text: "acquired"}
- waitForExit: {process: child, withinMs: 5000}
```
**Observed:** the process exits on its own within 5 s with exit code 0 while its lease is still pending (it would otherwise stay alive for 30 minutes). Control: the same script holding a plain 30-minute timer that keeps the process alive does not exit within 5 s, so the method can fail.

### flow:gpgs-paused-load-checks
**Criteria:** GPGS-C-003.1, GPGS-C-003.2 (characterisation)
**Preconditions:** guard over the stand-in engine (real engine manager), gate toggle on, reverse gate off; model M running; outcome reports recorded.
**Steps:**
```yaml
- holdEngineStop: {}
- call: {acquire: gateNode, save: acquiring}
- call: {load: P, save: loadP}
- await: loadP
- expect: {engineState: error, engineErrorText: "ComfyUI is rendering — model loading is paused until its queue finishes.", failedLoadReports: 0, spawned: 0}
- releaseEngineStop: {}
- await: acquiring
# second run: claimed between the pre-start and pre-spawn checks
- call: {load: Q, holdBetweenChecks: true, save: loadQ}
- call: {acquire: queue}
- releaseBetweenChecks: {}
- await: loadQ
- expect: {engineErrorText: "ComfyUI is rendering — model loading is paused until its queue finishes.", failedLoadReports: 0, spawned: 0}
```
**Observed:** a load whose pre-start check runs after an acquire began and before its unload ended is refused with the paused text verbatim, which the engine shows as its error, with no failed-load report and no engine process spawned (GPGS-C-003.1); a load that passed its pre-start check and meets a claim at its pre-spawn check is refused the same way (GPGS-C-003.2). Negative: with nothing claiming, the same load runs and its report says loaded.

### flow:gpgs-deferred-load
**Criteria:** GPGS-C-003.3, GPGS-C-003.4 (characterisation)
**Preconditions:** guard rig, engine double running model M.
**Steps:**
```yaml
- call: {deferLoad: D, save: whileIdle}
- expect: {whileIdle: false, deferredLoad: none, starts: 0}
- call: {acquire: queue, unload: held}
- call: {deferLoad: D, save: whileUnloading}
- expect: {whileUnloading: true, deferredLoad: D, starts: 0, loads: 0}
```
**Observed:** while nothing claims the GPU the guard refuses to defer (the caller loads at once) and records nothing (GPGS-C-003.4); once an acquire has begun, even before its unload ended, the load is recorded, the guard reports it as the deferred load and nothing starts (GPGS-C-003.3). Its use at release is vector `gg-031`.

### flow:gpgs-wait-for-free
**Criteria:** GPGS-C-003.5, GPGS-C-003.6, GPGS-C-003.7 (characterisation)
**Preconditions:** guard rig, engine double running model M, the reload's start held.
**Steps:**
```yaml
- call: {whenFree: {}, save: idle}
- expect: {idle: resolvedWithinTicks(1)}
- call: {acquire: gateNode}
- call: {acquire: queue}
- call: {whenFree: {}, save: waiting}
- call: {whenFree: {abortable: true}, save: aborted}
- abort: aborted
- expect: {aborted: resolvedWithinTicks(1), changeListeners: 1}
- call: {release: gateNode}
- expect: {waiting: pending}
- call: {release: queue}
- expect: {waiting: pending, reloadKey: M}
- releaseStart: {}
- expect: {waiting: resolved, changeListeners: 0}
```
**Observed:** with nothing claiming and no reload the wait resolves at once (GPGS-C-003.5); it stays pending while any holder remains and while the reload's start is unsettled, and resolves once both are over (GPGS-C-003.6); an aborted wait resolves at once and its change listener is removed (the listener count drops by one), and no listener remains after the last wait resolves (GPGS-C-003.7).

### flow:gpgs-change-notices
**Criteria:** GPGS-C-003.8, GPGS-C-003.9 (characterisation)
**Preconditions:** guard rig, engine double running model M with its stop and the reload's start held; change listener L1 and L2 subscribed, L2 then unsubscribed.
**Steps:**
```yaml
- call: {acquire: gateNode}
- expect: {noticesSince: {L1: ">=1", holderAdded: gateNode}}
- releaseStop: {}
- expect: {noticeWith: {L1: {held: true}}, invalidationsSince: 1}
- call: {acquire: queue}
- call: {release: gateNode}
- expect: {noticeWith: {L1: {holders: [queue]}}}
- call: {release: queue}
- expect: {noticeWith: {L1: {reloadKey: M}}, invalidationsSince: 1}
- releaseStart: {}
- expect: {noticeWith: {L1: {reloadKey: none}}, notices: {L2: 0}}
```
**Observed:** L1 is told when a holder is added, when the hold starts, when a holder is removed, when the reload starts (the reload key names M at that notice) and when it settles (the key is empty); L2, unsubscribed, is told nothing (GPGS-C-003.8). The hold starting and the last release each announce one status invalidation, and a step that does not change the held state announces none (GPGS-C-003.9).

### flow:gpgs-report-once
**Criteria:** GPGS-C-004.2, GPGS-C-004.3 (characterisation)
**Preconditions:** guard over the stand-in engine (real engine manager) with outcome reports recorded; the stand-in server answers readiness only when told.
**Steps:**
```yaml
- call: {load: M, save: loading}
- expect: {engineState: starting}
- call: {acquire: gateNode}
- await: loading
- expect: {forceStops: 1, reports: 0, suspended: M}
- call: {release: gateNode}
- answerReadiness: {}
- expect: {reports: [{model: M, loaded: true}]}
# second run: a running model
- call: {acquire: gateNode}
- call: {release: gateNode}
- expect: {reports: []}
# third run: a swap stopping the old model
- call: {load: N, holdOldStop: true}
- call: {acquire: queue}
- expect: {forceStops: 1, engineState: stopped}
```
**Observed:** a load that was starting when the unload force-stopped it reports nothing then, and its reload reports exactly once (GPGS-C-004.3); a model that was running is not reported again by its reload; a starting and a stopping primary are force-stopped like a running one (GPGS-C-004.2).

### flow:gpgs-reload-engine-checks
**Criteria:** GPGS-C-005.4, GPGS-C-005.5 (characterisation)
**Preconditions:** guard rig; registry with engine E1 whose binary is a real file B1 and engine E2; E1 selected; model M on E1 running.
**Steps:**
```yaml
- runVectors: [gg-035, gg-036, gg-037]
# moved binary, real files
- writeFile: B2
- call: {acquire: gateNode}
- registry: {E1: {binary: B2}}
- call: {release: gateNode}
- expect: {starts: [{model: M, binary: B2}]}
```
**Observed:** an engine removed, or moved to a missing binary, is not started, the warning carries the engine gone text with the engine's name verbatim and the primary stays stopped (GPGS-C-005.4; `gg-035` and `gg-036` on today's guard, and on the split as the reported failed reload of `flow:gpgs-reload-not-runnable-reported`); an engine that kept its identity and moved to an existing binary starts on the new binary (GPGS-C-005.5). The engine no longer selected is GPGS-C-010.5 and GPGS-C-010.6.

### flow:gpgs-reload-refused-by-render
**Criteria:** GPGS-C-005.6, GPGS-C-006.6 (characterisation)
**Preconditions:** guard over the stand-in engine, prompt-cache opt-in on, eligible model M running with a non-empty prompt cache; the reload's spawn can be held (between the load gate and the preflight).
**Steps:**
```yaml
- call: {acquire: gateNode}
- expect: {saves: 1}
- call: {release: gateNode, holdSpawn: true}
- call: {acquire: queue}
- releaseSpawn: {}
- expect: {spawned: 0, suspended: M, held: true, restores: 0}
- call: {release: queue}
- expect: {starts: [{model: M}], restores: 1}
# the acquire suspended a model loaded since
- call: {acquire: gateNode}
- call: {release: gateNode, holdSpawn: true}
- call: {load: X}
- call: {acquire: queue}
- releaseSpawn: {}
- expect: {suspended: X}
- runVectors: [gg-039, gg-040, gg-062]
```
**Observed:** an acquire landing before the reload spawns refuses it with no engine process spawned under the render; the same model, its report mark (vector `gg-039`) and its saved cache stay the ones the next release loads and restores (GPGS-C-005.6, GPGS-C-006.6); when that acquire suspended a model loaded since, that model is kept instead (vector `gg-062`); an acquire after the spawn and before the model runs makes no restore and the saved file is restored at the next release (vector `gg-040`, GPGS-C-006.6). The refusing holder releasing before the refusal settles is GPGS-C-010.2 (`flow:gpgs-refused-reload-kept`).

### flow:gpgs-reload-under-swap-lock
**Criteria:** GPGS-C-005.7 (characterisation)
**Preconditions:** guard rig with a swap lock that serialises; engine double running model M; the reload's start held.
**Steps:**
```yaml
- call: {acquire: gateNode}
- call: {release: gateNode}
- expect: {swapLock: entered, insideLock: start}
- call: {underSwapLock: gatewayLoadOfM, save: gateway}
- expect: {gateway: pending}
- releaseStart: {}
- await: gateway
- expect: {gatewaySawRunning: M, starts: 1, swapLockOrder: [reload, gateway]}
```
**Observed:** the reload's start runs inside the swap lock; a gateway load of the same model asked during the reload waits for it, then finds M running and starts nothing (one start in total). Run end to end in `flow:gpgs-booted-reload`.

### flow:gpgs-reloaded-notice
**Criteria:** GPGS-C-005.8 (characterisation)
**Preconditions:** guard rig, engine double running model M on engine E1.
**Steps:**
```yaml
- call: {acquire: gateNode}
- call: {release: gateNode}
- expect: {notices: [{model: M, engine: E1}]}
- runVectors: [gg-040]
- engineScript: {afterStart: {state: running, model: N}}
- call: {acquire: gateNode}
- call: {release: gateNode}
- expect: {noticesSince: 0}
```
**Observed:** the notice is given once, with M and E1, when M runs after the start settles and no acquire happened since the reload began; no notice when an acquire landed during the reload (`gg-040`) or when the model running after the start is another one.

### flow:gpgs-reload-failure-settles
**Criteria:** GPGS-C-005.10 (characterisation)
**Preconditions:** guard rig, engine double running model M whose next start rejects with "spawn failed: no free port".
**Steps:**
```yaml
- call: {acquire: gateNode}
- call: {release: gateNode, save: reload}
- await: reload
- expect: {reload: resolved, warningsContaining: {"spawn failed: no free port": 1}, held: false, claimed: false}
```
**Observed:** the release's promise resolves (never rejects), one warning carries the failure's message, and the guard is free afterwards. Negative: a reload refused by a new render logs no warning (vector `gg-038`).

### flow:gpgs-routine-restore
**Criteria:** GPGS-C-005.11 (characterisation)
**Preconditions:** guard rig; the routine's model R running, the user's displaced model U.
**Steps:**
```yaml
- runVectors: [gg-043, gg-044, gg-045, gg-046, gg-047, gg-048]
```
**Observed:** while held, restoring U in place of R returns true and the release starts U, with no restore of R's saved cache (`gg-043`; with the opt-in on, no restore request); over the routine's own paused swap the paused text is cleared and it returns true (`gg-046`); with another suspended model or another paused load it changes nothing and returns false (`gg-044`, `gg-047`); when not held, including while an acquire is still unloading, it returns false (`gg-045`, `gg-048`).

### flow:gpgs-reload-keys
**Criteria:** GPGS-C-005.12, GPGS-C-005.13 (characterisation)
**Preconditions:** guard rig, engine double running model M on the selected engine; the reload's start held.
**Steps:**
```yaml
- runVectors: [gg-049]
- expect: {reloadKey: none}
- call: {acquire: gateNode}
- expect: {reloadKey: none}
- call: {release: gateNode}
- expect: {reloadKey: M, modelLoadedOnRelease: none}
- releaseStart: {}
- expect: {reloadKey: none}
```
**Observed:** the model loaded on release is M while claimed, the paused load once one exists, empty on another selected engine and empty when not claimed (GPGS-C-005.12); the reload key is empty before and during the hold, names M from the release until the start settles, and is empty again after (GPGS-C-005.13).

### flow:gpgs-cache-save-order
**Criteria:** GPGS-C-006.1, GPGS-C-006.2, GPGS-C-006.3, GPGS-C-006.5 (characterisation)
**Preconditions:** guard over the stand-in engine, eligible model M running; the stand-in server's slot save answers per run: success, a failure status, or no answer until the save cap.
**Steps:**
```yaml
- forEach: {save: [success, failureStatus, noAnswer]}
- call: {acquire: gateNode}
- expect: {order: [saveRequest, forceStop]}
- call: {release: gateNode}
- expect: {restoreRequests: "1 for success, 0 otherwise"}
- setConfig: {promptCacheOptIn: false}
- call: {acquire: gateNode}
- call: {release: gateNode}
- expect: {saveRequests: 0, restoreRequests: 0}
- runVectors: [gg-052, gg-055]
```
**Observed:** the save request precedes the force stop and the stop follows in every answer case, no later than the save cap after the save began (GPGS-C-006.1); a failed or unanswered save leads to no restore request (GPGS-C-006.2); a starting model gets no save (`gg-052`, GPGS-C-006.3); with the opt-in off no save and no restore request is made (GPGS-C-006.5).

### flow:gpgs-cache-restore-match
**Criteria:** GPGS-C-006.4 (characterisation)
**Preconditions:** guard over the stand-in engine, opt-in on, eligible model M running.
**Steps:**
```yaml
- call: {acquire: gateNode}
- call: {release: gateNode}
- expect: {restoreRequests: [{file: savedFileOfM}]}
- runVectors: [gg-054]
- call: {acquire: gateNode}
- engineScript: {afterStart: {state: running, model: N}}
- call: {release: gateNode}
- expect: {restoreRequestsSince: 0}
```
**Observed:** the restore names the file saved from M and is made only while M runs with the cache key of that file; when another model, or M on a moved binary, runs after the start, no restore request is made.

### flow:gpgs-reverse-gate
**Criteria:** GPGS-C-007.1, GPGS-C-007.2, GPGS-C-007.3, GPGS-C-007.4, GPGS-C-007.5, GPGS-C-007.6 (characterisation)
**Preconditions:** guard rig, nothing claimed; for the refused and timeout answers also the real platform client against a closed local port and against a local socket that accepts and never answers.
**Steps:**
```yaml
- forEachCase: {vectors: gpgs_reverse_gate}
- build: {guard: rig, settings: case.input.settings, httpAnswer: case.input.answer}
- call: {preStartCheck: case.input.checks, concurrently: true, acquireDuringRequest: case.input.acquire_during_request}
- expect: {requests: case.expect.requests, warnings: case.expect.warnings, outcome: case.expect.outcome}
# real client
- call: {preStartCheck: 1, address: closedLocalPort}
- expect: {warnings: 0, outcome: "load goes on"}
- call: {preStartCheck: 1, address: silentLocalSocket}
- expect: {warnings: 1, outcome: "load goes on", requestEndedAfterMs: 10000}
```
**Observed:** for every case the requests (method, address with trailing slashes removed, JSON content type, body `{"unload_models": true, "free_memory": true}`, 10 000 ms deadline), the warning count and the outcome equal the vector (GPGS-C-007.1); no request when ComfyUI is disabled, the reverse gate is off, the address is empty or the GPU is claimed (GPGS-C-007.2); three concurrent checks make one request (GPGS-C-007.3); a non-success answer logs one warning containing its status code (GPGS-C-007.4); a refused connection is silent, the deadline and another error log one warning each, and every such check lets the load go on (GPGS-C-007.5); an acquire during the request makes the check refuse with the paused text (GPGS-C-007.6). With the real client the request to a silent socket ends at the 10 000 ms deadline, not before 9 900 ms.

### flow:gpgs-release-during-unload
**Criteria:** GPGS-C-008.1, GPGS-C-008.2, GPGS-C-008.3, GPGS-C-008.4 (characterisation)
**Preconditions:** guard rig, engine double running model M with its stop held; and the media generation method `flow:mgen-release-during-unload` (in `specs/media-generation/validation/checks.md`).
**Steps:**
```yaml
- run: {method: "media-generation flow:mgen-release-during-unload", against: splitGuard}
- runVectors: [gg-056, gg-057, gg-058, gg-059]
- call: {acquire: gateNode}
- call: {release: gateNode, save: early}
- expect: {early: resolvedWithinTicks(1), stopStillHeld: true}
- releaseStop: {}
```
**Observed:** MGEN-C-034.4 and MGEN-C-034.5 pass unchanged against the split guard (GPGS-C-008.1, also vectors `gg-058`, `gg-059`); when the release leaves the queue as holder its lease stays pending and its expiry reloads M (`gg-056`, GPGS-C-008.2); when it leaves no holder and nothing to load the guard ends not held, not claimed, with no pending timer (`gg-057`, GPGS-C-008.3); the release resolves while the stop is still held (GPGS-C-008.4).

### flow:gpgs-status-sequence
**Criteria:** GPGS-C-009.1, GPGS-C-009.2 (characterisation)
**Preconditions:** guard rig built twice, once as today's guard and once as the split, over the same doubles and the same manual clock start.
**Steps:**
```yaml
- forEach: {guard: [today, split]}
- runVectors: [gg-060, gg-061]
- collect: {statuses: eachRead}
- compare: {today: statuses, split: statuses}
```
**Observed:** both builds give the same statuses, equal to the vectors: the same field names and no others (enabled, installed, held, blocked, suspended model key, time since the last signal, holders) and the same values at idle, after the gate acquire, the queue acquire, the gate release and the queue release (GPGS-C-009.1); the time since the last signal is empty before any acquire or release and counts from the latest acquire or release afterwards, not from a renewal (GPGS-C-009.2).

### flow:gpgs-refused-reload-kept
**Criteria:** GPGS-C-010.1, GPGS-C-010.2, GPGS-C-010.3, GPGS-C-010.9 (split only)
**Preconditions:** split guard on the guard rig, gate toggle on, prompt-cache opt-in on, eligible model M on the selected engine E1 running with load options O; the engine double can hold the reload's spawn and the refused start's rejection.
**Steps:**
```yaml
- runVectors: [gg-063, gg-064, gg-065, gg-072, gg-073]
# the race, step by step
- call: {acquire: gateNode}
- call: {release: gateNode, holdSpawn: true, save: reload}
- call: {acquire: queue}
- releaseSpawn: {holdRejection: true}
- expect: {refusedStarts: 1, warnings: 0, failedLoadState: false, reloadFailures: 0}
- call: {release: queue}
- expect: {holders: [], starts: 0}
- releaseRejection: {}
- await: reload
- expect: {starts: [{model: M, options: O}], holders: [], suspendedModelKey: none, engine: running, restores: 1, warnings: 0, reloadFailures: 0}
# negative control: the holder still holds when the refusal settles
- call: {acquire: gateNode}
- call: {release: gateNode, holdSpawn: true}
- call: {acquire: queue}
- releaseSpawn: {}
- expect: {startsSince: 0, suspendedModelKey: M, held: true}
```
**Observed:** a reload refused by an acquire that landed before it spawned writes no warning or failure line, leaves the engine double out of the failed-load state and adds nothing to the reload failure capture, and its model (or the paused load, `gg-063`) is the one the next release loads (GPGS-C-010.1); when the refusing holder releases before the refusal settles, M starts again with options O and its saved cache is restored once the refusal settles, with no further acquire or release, and the status reads no holder and no suspended model (GPGS-C-010.2, `gg-064`); while that holder still holds, nothing starts until its release (control); a reload refused twice in a row is kept each time and starts once, after the release that leaves no holder (GPGS-C-010.3, `gg-065`); once the guard is stopped, a kept reload whose holder then releases, or whose refusing holder released in the window before the refusal settled, starts nothing and is not reported: no failed-load state, nothing in the reload failure capture, no log line naming M as failed; only the existing stopping warning of GPGS-C-005.9 may appear (GPGS-C-010.9, `gg-072`, `gg-073`). Fails on today's guard at the race (M left suspended with no holder).

### flow:gpgs-reload-not-runnable-reported
**Criteria:** GPGS-C-010.5, GPGS-C-010.6, GPGS-C-010.7 (split only)
**Preconditions:** split guard on the guard rig; registry with engine E1 (binary a real file B1) and engine E2; E1 selected; model M on E1 running with load options O; second part over the stand-in engine (real engine manager) with the same registry.
**Steps:**
```yaml
- runVectors: [gg-067, gg-068, gg-069, gg-070, gg-071]
# real engine manager
- call: {acquire: gateNode}
- setConfig: {selectedEngine: E2}
- call: {release: gateNode, save: reload}
- await: reload
- expect: {reload: resolved, spawned: 0, engineState: error, engineErrorContaining: [E1.name], logLinesNaming: {M.name: 1}, reloadFailures: [{model: M, options: O}]}
- call: {load: M}
- expect: {engineState: running}
- registry: {E1: removed}
- call: {acquire: gateNode}
- call: {release: gateNode}
- expect: {spawned: 0, engineErrorText: "<E1 name> was updated or removed while ComfyUI was rendering, so the model was not loaded again. Load it from Models.", reloadFailuresSince: [{model: M, options: O, reason: engineGoneTextOfE1}]}
```
**Observed:** a suspended model whose engine is no longer the selected engine is not loaded and is reported once: one log line naming the model and the reason (which names the engine; its wording is not pinned by the spec), the engine in the failed-load state with that reason, and one reload failure carrying the model, its load options and the reason (GPGS-C-010.5, `gg-067`); a paused load on an engine no longer selected has its paused text cleared and is reported the same way with its own options (GPGS-C-010.6, `gg-068`); an engine removed, or moved to a binary that does not exist, is not started and is reported the same way with the engine gone text, filled with the engine's name, verbatim as the reason, for a suspended model and for a paused load (GPGS-C-010.7, `gg-069` to `gg-071`). With the real engine manager no engine process is spawned, the engine status reads the failed-load state with the reason, and the release still settles without rejecting. Negative: a reload on the selected, registered engine reports nothing (`gg-003`). Fails on today's guard, which only logs.

### flow:gpgs-reload-outcome-sequences
**Criteria:** GPGS-C-010.4, GPGS-C-010.8 (split only)
**Preconditions:** split guard on the guard rig, gate toggle on, model M on the selected engine E1 running with options O; a seeded generator of operation sequences; the guard is never stopped.
**Steps:**
```yaml
- runVectors: [gg-064, gg-065, gg-066]
- forEach: {seed: "1..300"}
- generate: {ops: "4..12", from: [acquire queue, acquire gateNode, release queue, release gateNode, "release with acquire_before_spawn", "release with acquire_before_spawn and release_before_settle", "release with acquire_before_running", "user_load P", "defer_load D", "set selected E2", "set selected E1", "engine_removed E1"], seed: seed}
- apply: {operations: generated, settleAfterEach: true}
- apply: {releaseEveryRemainingHolder: true, settle: true}
- expect: {holders: [], reloadSettled: true}
- read: {engine: state, reloadFailures: since start, log: since start}
```
**Observed:** after every sequence, which ends with no holder and the reload's start settled, the model unloaded for the render, or the last load asked for meanwhile (paused or deferred), is running on the engine double, or a reload failure for it is in the reload failure capture with the engine in the failed-load state; never neither (GPGS-C-010.4, also `gg-064` to `gg-066`). In every run, each announce line is followed, before the next announce line and before the run ends, by exactly one outcome for that attempt: the model running, the attempt refused by a holder with the reload kept (the model is then the one loaded on release, or started again once no holder is left), or a reported failed reload; a run with an announce line and no outcome, or two outcomes, fails (GPGS-C-010.8). A failing seed is reported with its operation sequence so it can be replayed. Start rejections for other reasons are not generated (Feasibility).

### contract:gpgs-construction
**Criteria:** GPGS-C-101.1, GPGS-C-101.2
**Preconditions:** the split guard's builder and every unit's builder; the full set of collaborators of `common.md`, Terms (configuration store, engine manager, HTTP client, clock, pool-slot stopper, auto-tune, gateway swap lock, engine lookup, reloaded-model notice).
**Steps:**
```yaml
- forEach: {collaborator: allRequired}
- build: {guard: split, omit: collaborator, save: attempt}
- expect: {attempt: fails, errorNames: collaborator}
- build: {guard: split, omit: leaseLength}
- expect: {builds: true, leaseMs: 1800000}
- inspectPublicSurface: {guard: split}
- expect: {noOperationThatReplacesACollaborator: true}
```
**Observed:** leaving out any one required collaborator, as absent or as an empty value, makes building fail with an error whose message names that collaborator; nothing is built (GPGS-C-101.1); the optional lease length defaults to 30 minutes; the built guard's public operations include none that sets or replaces a collaborator, and the five setters of today's guard are gone (GPGS-C-101.2). Fails on today's guard, which builds with two collaborators.

### flow:gpgs-gateway-resolved-at-call
**Criteria:** GPGS-C-101.3
**Preconditions:** the split guard built with the collaborators that reach the gateway (pool-slot stop, swap lock, reloaded-model notice) resolved at call time, before the gateway is bound; engine double running model M.
**Steps:**
```yaml
- call: {acquire: gateNode, save: early}
- await: early
- expect: {early: rejected, errorNames: gateway}
- bindGateway: {}
- call: {release: gateNode}
- call: {acquire: gateNode}
- expect: {poolSlotStops: 1}
```
**Observed:** a call that needs the gateway before it is bound fails with an error naming the gateway, never a silent skip (no stop, no hold recorded as if it had worked is the failure being checked); once the gateway is bound the same calls reach it.

### flow:gpgs-booted-unload
**Criteria:** GPGS-C-101.4
**Preconditions:** booted daemon; a pool slot model S loaded beside the primary model M through the gateway; an auto-tune run started.
**Steps:**
```yaml
- daemon: {startAutoTune: true}
- call: {route: comfyAcquire, as: gateNode}
- expect: {autoTuneRunning: false, poolSlots: [], primary: stopped, processesExited: [S, M]}
```
**Observed:** in the booted daemon the acquire cancels the running auto-tune, force-stops the gateway's pool slot S and the primary M, and no engine process of either remains.

### flow:gpgs-booted-reload
**Criteria:** GPGS-C-101.5, GPGS-C-005.7
**Preconditions:** booted daemon, model M running on engine E1 through a gateway load; the stand-in server's readiness answer held during the reload.
**Steps:**
```yaml
- call: {route: comfyAcquire, as: gateNode}
- call: {route: comfyRelease, as: gateNode}
- call: {gatewayRequest: {model: M}, save: chat}
- expect: {chat: pending}
- answerReadiness: {}
- await: chat
- expect: {chat: answered, engineProcessesOf: {M: 1}, lastLoaded: {model: M, engine: E1}}
- call: {route: comfyAcquire, as: gateNode}
- registry: {E1: removed}
- read: {engineStarts: count, save: startsBefore}
- call: {route: comfyRelease, as: gateNode}
- await: {reloadSettled: true}
- expect: {engineStartsSince: {startsBefore: 0}, engineState: error, engineErrorText: "<E1 name> was updated or removed while ComfyUI was rendering, so the model was not loaded again. Load it from Models.", logLinesAnyLevelContaining: {[M.name, engineGoneTextOfE1]: 1}}
```
**Observed:** the reload runs under the gateway's swap lock: the gateway request for M made during the reload waits, is answered by the reloaded M and no second engine process of M is started (GPGS-C-005.7); the configuration records M on E1 as the model last loaded; with E1 removed from the registry during the next render the reload does not start, proving the engine is checked against the registry (GPGS-C-101.5), and it is reported as the failed reload of GPGS-C-010.7 and MGEN-C-116: the engine status reads the failed-load state (error) with the engine gone text, filled with E1's name, verbatim as its error text, and the daemon log (information, warning and error lines together) has exactly one line containing both M's name and that text. Fails if an engine process is started, if the engine reads stopped or running, if no such line is written, or if two are.

### inspect:gpgs-unit-files
**Criteria:** GPGS-C-102.1, GPGS-C-102.2
**Preconditions:** the split's source files: the holder unit, the reload unit, the reverse-gate unit, the prompt-cache unit and the composing guard.
**Procedure:** source probe: list the five files and count each file's non-blank lines; run the quality profile's `biome` and `rules` checks on exactly those files; search them for suppression comments of any tool.
**Reports:** five separate files, each at most 300 non-blank lines (GPGS-C-102.1); both checks pass with no finding, in particular no function over 50 non-blank lines and none over the cognitive complexity limit, and no suppression comment (GPGS-C-102.2). Boundary: a file of 301 non-blank lines fails.

### contract:gpgs-caller-surface
**Criteria:** GPGS-C-102.3
**Preconditions:** the public operations of today's guard (acquire, release, renew, wait for a free GPU, waits for the GPU, claimed, blocked, holder list, change subscription, defer a load, the deferred load, the pre-start and pre-spawn checks, the routine restore, model loaded on release, model reloading, status snapshot, stop), each with its parameter and result types, captured from the guard at commit e9c64de8 (the rewritten copy of 884a1127, same tree a1fe0624; see Feasibility), the guard before the split.
**Procedure:**
1. Source probe: confirm `e9c64de8` is a commit, its tree equals that of `884a1127`, and it is an ancestor of the candidate. If any of these fails, the check fails (it never falls back to another commit).
2. Capture the same operation list from the split guard on the candidate; run the project's type check (`typecheck`).
3. The split's commits: every non-merge commit reachable from the candidate and not from e9c64de8 whose subject's scope (the parenthesised part, as in `feat(gpu-guard-split):`) names `gpu-guard-split`. Allowed files: the guard's own files (`turbollm/src/engines/comfy-guard.ts` and `comfy-guard-*.ts`), `turbollm/src/boot.ts`, test files and test support, and anything outside `turbollm/src/`.
4. For each split commit scoped only to `gpu-guard-split`, list the files it changes outside the allowed files.
5. For each split commit whose scope also names `media-generation` (the MGEN-C-116 reload outcome that GPGS-C-010 cites), list the lines it removes or changes, outside the allowed files, that call an operation of the before-split list (Preconditions).
**Reports:** every operation of the before-split list keeps its name, parameters and result type, and the type check passes (operations added for MGEN-C-116 are not compared); step 4 lists no file; step 5 lists no line. The only caller lines the split changes are where the guard is built (boot wiring and the test doubles that build it). A renamed or removed operation, a changed result type, a file changed by a commit scoped only to the split, or a removed or changed call of an existing operation anywhere else fails. Boundary: a merge commit is never counted, so another feature merged beside the split does not count as the split's change; 884a1127 not being an ancestor of the candidate is expected and is not a failure.

### inspect:gpgs-unit-isolation
**Criteria:** GPGS-C-102.4, GPGS-C-102.5
**Procedure:** source probe on the split's tests: the holder unit's test file and the reverse-gate unit's test file; list what each imports and builds; run each alone with the network disabled.
**Reports:** the holder unit's tests build it with the manual clock and no engine manager, no HTTP client and no network access, and pass (GPGS-C-102.4); the reverse-gate unit's tests build it with the HTTP double and no engine manager, and pass (GPGS-C-102.5). An import of the engine manager, or a real timer, in either fails.

### inspect:gpgs-existing-suites-unchanged
**Criteria:** GPGS-C-102.6
**Procedure:** for each suite listed in Feasibility, compare its assertion lines and test declarations (every line that calls an assertion, with its expected values and message, and every test declaration with its name and any skip, todo or only mark) at commit e9c64de8 (the guard before the split; same tree as 884a1127) and on the candidate; run the suites. The comparison is an ordered list per suite; a difference passes only when it is one of the allowed changes below, exactly.
**Allowed changes** (each follows MGEN-C-116, GPGS-C-010.7 or MGEN-C-036.9; nothing else may differ):
- `turbollm/src/engines/comfy-guard.swap.test.ts`, test "an engine purged during a render: release does not start its missing binary, and the model stays unloaded":
  1. renamed to "MGEN-C-116 GPGS-C-010.7 an engine purged during a render: release does not start its missing binary, and reports a failed reload with the engine gone text";
  2. `assert.equal(manager.status().state, 'stopped', 'nothing was started')` and `assert.equal(manager.status().err, null)` removed (they encode the log-only outcome GPGS-C-010.7 replaces);
  3. `assert.equal(e.spawns(), 2)` gains the message `'GPGS-C-010.7: the missing binary was not started'`, with the same value 2;
  4. the failed reload is asserted through the shared check of item 9; the test's other assertions (`guard.isBlocked()` false, `guard.snapshot().suspendedModelKey` null) are unchanged.
- same file, test "an engine moved to a binary that is missing during a render: release does not start the old, deleted binary":
  5. renamed to "MGEN-C-116 GPGS-C-010.7 an engine moved to a binary that is missing during a render: release does not start the old, deleted binary, and reports a failed reload with the engine gone text";
  6. the same two assertions as item 2 removed;
  7. `assert.equal(e.spawns(), 1)` gains the message `'GPGS-C-010.7: neither the old, deleted binary nor the missing new one was started'`, with the same value 1;
  8. the failed reload is asserted through the shared check of item 9; its other assertions are unchanged.
- same file, a shared check used by those two tests only:
  9. exactly two new assertions: the engine status `{state, reason}` equals `{state: 'error', reason: 'Fake llama.cpp was updated or removed while ComfyUI was rendering, so the model was not loaded again. Load it from Models.'}` (MGEN-C-116, the failed-load state), and the reload failures reported since the test began, as `{model, reason}`, equal exactly one entry: model A with that same reason (GPGS-C-010.7).
- `turbollm/src/media/test/gpu-start-paths.test.ts`, test "MGEN-C-035.4 a same-engine restart that fails, with no hold or after being held, shows the failed-load state and never success" (name unchanged):
  10. `assert.equal(whileHeld.state, 'stopped', ...)` replaced by one assertion that `{state, error}` read while held equals `{state: 'reload_pending', error: null}` (MGEN-C-036.9: reload pending, never Stopped, no failed load while a holder remains). Every other assertion of the test is unchanged.
Lines that build the guard or its doubles, wait for settling, or capture reload failures may differ in any suite; they are not assertion lines.
**Reports:** every suite passes; for ten suites the assertion lines and test declarations are identical to e9c64de8; for the two suites above the differences are exactly items 1 to 10, no more and no fewer (a weakened, reworded or extra assertion, or a listed change that is missing, fails); no test is skipped, removed or marked to be skipped or only.

### flow:gpgs-restore-on-readiness
**Criteria:** GPGS-C-103.1, GPGS-C-103.2, GPGS-C-103.3, GPGS-C-103.4
**Preconditions:** split guard on the guard rig with the manual clock; opt-in on; eligible model M running; the engine double reports starting after the reload's start settles and changes state only when told.
**Steps:**
```yaml
- forEachCase: {vectors: gpgs_restore_wait}
- call: {acquire: gateNode}
- call: {release: gateNode}
- applyChanges: {from: case.input.changes, onManualClock: true}
- expect: {restoreAtMs: case.expect.restore_at_ms, carried: case.expect.carried}
- expect: {stateSubscribers: 0, pendingTimers: 0}
```
**Observed:** the restore request is made in the same turn as the running change, at its exact time on the manual clock, with no 500 ms (or any) interval advanced (GPGS-C-103.1, `rw-001` to `rw-003`); an error state ends the wait with no restore (GPGS-C-103.2, `rw-004`, `rw-005`); no running state by 130 000 ms after the start settled ends it with no restore, while one at 129 999 ms restores (GPGS-C-103.3, `rw-006` to `rw-008`); a new acquire ends it and carries the file (`rw-009`); after every case the engine double has no subscriber left from the wait and the clock has no pending timer (GPGS-C-103.4). Fails on today's guard, which polls every 500 ms.

### flow:gpgs-restore-failure-logged
**Criteria:** GPGS-C-103.5
**Preconditions:** split guard over the stand-in engine, opt-in on, eligible model M; the stand-in server's slot restore answers with a failure status in one run and drops the connection in another.
**Steps:**
```yaml
- forEach: {restore: [failureStatus, droppedConnection]}
- call: {acquire: gateNode}
- call: {release: gateNode, save: reload}
- await: reload
- expect: {reload: resolved, warningsNaming: {M.name: 1}, held: false}
- runVectors: [rw-012]
```
**Observed:** each failed restore logs exactly one warning containing the model's name (other warnings that do not name it are not counted), and the release's promise resolves; a successful restore logs no warning naming the model.
