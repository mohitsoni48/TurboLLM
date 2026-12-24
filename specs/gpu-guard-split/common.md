# GPU guard split · common

The daemon's ComfyUI GPU gate (the "guard") hands the GPU between the chat model and image or video renders. It counts who holds the GPU (the generation queue and the ComfyUI gate node), unloads the chat model for the first holder, loads it again after the last release, refuses or defers model loads meanwhile, saves and restores the model's prompt cache around the unload, and asks ComfyUI to free its memory before a chat model loads (the reverse gate). Today one unit does all of this, and five of its collaborators are wired after construction and silently skipped when missing. This refactor splits it into a holder unit, a reload unit, a reverse-gate unit and a prompt-cache unit, composed by a thin guard that receives every collaborator when it is built. Behaviour stays the same. The requirements below first pin today's behaviour (characterisation: written as tests before any code moves), then state the only observable changes: a reload refused by a new render is kept and started again, and a reload that cannot run on its engine is reported as a failed reload, both to follow the approved media-generation rule (MGEN-C-036, MGEN-C-116, media-generation revision 48); a missing collaborator is an error, not a silent skip; the prompt-cache restore follows the engine's readiness change instead of a 500 ms poll; a failed restore is logged. Suspected bug SB-2 (a release arriving while an acquire is still unloading) was fixed on this branch under MGEN-C-034.4 and MGEN-C-034.5; this feature keeps that fix and pins the edges those criteria do not cover.

Scope: REFACTOR-PROPOSALS RP-2, RP-3 and RP-15 for the guard: counted holders and their leases, the wait for a free GPU and change notifications, the load refusal and deferred load while the GPU is claimed, the unload (auto-tune cancel, pool slots, paused loads), the reload decision (deferred load, paused load, suspended model, selected engine, engine removed or moved, new render during the reload, routine restore, daemon stopping), the reload outcome rule of MGEN-C-036 and MGEN-C-116 for the guard (refused reload kept and started again, engine not selected, removed or moved reported as a failed reload), the prompt-cache save and restore, the reverse `/free` call, the status snapshot, constructor-supplied collaborators and the boot wiring; SB-2 kept fixed; target web-typescript (daemon, desktop web).

Not in scope: moving the remaining busy-check callers (benchmark route, engine update scheduler, routines, link client) onto one predicate (RP-4); making the other swallowed errors visible (RP-5, except the restore failure in GPGS-C-103); the engine manager's own polling and its process-wide load gate (RP-16); suspected bug SB-1 (engine restart); any change to the acquire and release routes, their wire shape or their authorisation; any change to media-generation behaviour (MGEN-C-030 to MGEN-C-036, MGEN-C-104, MGEN-C-116), which is cited, never changed; the reload-failed notice, its actions, the reload pending engine state and the reload failure's status and event shape (MGEN-C-036, MGEN-C-116); reporting of reload failures other than an engine not selected, removed or moved (MGEN-C-036.6, MGEN-C-116), beyond the existing log line of GPGS-C-005.10; the user interface; Android (the on-device daemon builds the same code but is not a target of this feature); merging to the main branch.

Owns: the characterised behaviour of the existing ComfyUI GPU gate listed below, its split into units and its construction-time collaborators. It cites and does not restate: counted holders shared by the queue and the gate node, the release during unloading, the lease renewal on progress and the held-request wait (media-generation MGEN-C-031, MGEN-C-034, MGEN-C-104); the pending reload, its outcomes (loaded, refused, failed) and how a failed reload is reported (MGEN-C-036, MGEN-C-116); prompt-cache eligibility, the save cap, file naming and lifetime (the existing prompt-cache persistence, F-014); the ComfyUI settings (enabled, address, gate toggle, reverse gate, prompt-cache opt-in).

Approved by: (pending owner review)

Platforms in scope: web (the desktop daemon, `web.md`). Android: stub only.

## Terms

- **Holder**: who holds the GPU, one of `queue` (the generation queue) or `gateNode` (the ComfyUI gate node).
- **Claimed**: from the moment an acquire begins until the last release, counted only while a holder's hold applies (the queue's always; the gate node's only while the gate toggle is on).
- **Held** (also "blocked"): claimed and the unload for the holders has finished.
- **Suspended model**: the model and load options the unload stopped, which the last release loads again.
- **Paused load**: a load refused by the pre-start check while the GPU was claimed; the engine shows it with the paused text below, not as a failed load.
- **Deferred load**: a load asked for while claimed and recorded to run in place of the reload, with no engine error.
- **Collaborators (ports)**: the configuration store, the engine manager, the HTTP client, the clock, the pool-slot stopper, auto-tune, the gateway swap lock, the engine lookup and the reloaded-model notice, all required. The lease length is optional and defaults as in Values.

## Values

These existing texts and numbers are pinned verbatim. They are not localised today and this refactor does not change that.

- Paused text: "ComfyUI is rendering — model loading is paused until its queue finishes."
- Engine gone text: "<engine name> was updated or removed while ComfyUI was rendering, so the model was not loaded again. Load it from Models."
- Lease length: the environment value `TURBOLLM_COMFY_LEASE_MIN` in minutes when it is a positive number, else 30 minutes; a lease length given at construction overrides it.
- Reverse gate timeout: 10 000 ms. Reverse gate request: `POST {address}/free` (trailing slashes of the address removed), body `{"unload_models": true, "free_memory": true}`, content type JSON.
- Restore deadline: 130 000 ms after the reload's start settles.

## Characterisation (behaviour kept)

- **GPGS-C-001** Counted holders. Given the gate toggle is on and a chat model runs, When holders acquire and release, Then the first acquire unloads the model and later acquires do not, loads stay held while any holder remains, and the last release loads the same model with the same options (MGEN-C-104).
  - **GPGS-C-001.1** The first acquire force-stops the running model once and resolves only after the engine is stopped; the guard then reports held and blocked.
  - **GPGS-C-001.2** A second holder's acquire while held causes no second stop and resolves at once.
  - **GPGS-C-001.3** Releasing one of two holders leaves the guard held, starts no load and leaves the other holder listed.
  - **GPGS-C-001.4** The last release reports not held before its first wait, then starts the suspended model with the same model key and load options.
  - **GPGS-C-001.5** A gate node acquire while the gate toggle is off does nothing: no stop, no holder, no lease.
  - **GPGS-C-001.6** A queue acquire while the gate toggle is off stops the model and holds the GPU.
  - **GPGS-C-001.7** A gate node holder acquired while the toggle was on stops counting when the toggle is turned off: the guard reports not blocked and not claimed, and its holder stays listed.
  - **GPGS-C-001.8** Concurrent acquires while the unload runs share that one unload and all resolve after it.
  - **GPGS-C-001.9** A last release with nothing suspended, deferred or paused and nothing held starts no load.

- **GPGS-C-002** Leases. Given a holder holds the GPU, When no signal of that holder arrives for the lease length, Then that holder alone is released as if it had released, and a renewal or repeated acquire postpones it.
  - **GPGS-C-002.1** A holder's lease expiring releases that holder, logs one warning naming the holder, and, when it was the last holder, starts the reload.
  - **GPGS-C-002.2** A renewal for a holding holder before expiry restarts that holder's lease from the renewal.
  - **GPGS-C-002.3** A repeated acquire by the same holder restarts its lease and causes no stop.
  - **GPGS-C-002.4** A renewal for a holder that does not hold the GPU creates no holder and no lease.
  - **GPGS-C-002.5** One holder's lease expiring leaves the other holder's lease running and the guard held.
  - **GPGS-C-002.6** After the guard is stopped, no lease fires and no reload starts.
  - **GPGS-C-002.7** A pending lease does not keep the daemon process alive on its own.

- **GPGS-C-003** Loads while claimed. Given a holder has begun to acquire, When a model load reaches its pre-start or pre-spawn check, or a load is asked for, Then it is refused as a paused load or recorded as the deferred load, never started under the render.
  - **GPGS-C-003.1** A load whose pre-start check runs after an acquire began but before its unload ended is refused with the paused text, and the engine shows that text as its error, not as a failed-load report.
  - **GPGS-C-003.2** A load whose pre-spawn check runs while claimed is refused the same way.
  - **GPGS-C-003.3** A deferred load asked for while claimed is recorded, starts nothing, and is reported by the guard as the deferred load.
  - **GPGS-C-003.4** A deferred load asked for while nothing claims the GPU is refused by the guard (the caller loads at once) and nothing is recorded.
  - **GPGS-C-003.5** The wait for a free GPU resolves at once when nothing claims it and no reload runs.
  - **GPGS-C-003.6** The wait for a free GPU resolves only once no holder remains and the reload's start has settled.
  - **GPGS-C-003.7** Aborting the wait for a free GPU resolves it at once and removes its listener.
  - **GPGS-C-003.8** Change listeners are told when a holder is added, when a holder is removed, when the hold starts, when the reload starts and when it settles; an unsubscribed listener is not told.
  - **GPGS-C-003.9** Each change of the held state announces a status invalidation.

- **GPGS-C-004** The unload. Given a first acquire, When it frees the GPU, Then auto-tune is cancelled, a running, starting or stopping primary engine is force-stopped, pool slots are force-stopped, and only one model is kept as the suspended model.
  - **GPGS-C-004.1** A running auto-tune is cancelled, and its probe model is not kept as the suspended model.
  - **GPGS-C-004.2** A primary engine in the starting or stopping state is force-stopped like a running one.
  - **GPGS-C-004.3** A load that was starting when the unload stopped it is marked so that its reload reports its outcome exactly once; a model that was running is not reported again by its reload.
  - **GPGS-C-004.4** Retired: it pinned a model left suspended with no holder after the holder whose acquire refused the reload released before the refusal settled, which MGEN-C-036 and MGEN-C-116 (media-generation revision 48) replace by starting the refused reload again; replaced by GPGS-C-010.2.
  - **GPGS-C-004.5** The pool-slot stopper runs on every first acquire, and pool-slot models are not kept for the reload.
  - **GPGS-C-004.6** With no engine running, the first acquire stops nothing and still holds the GPU.

- **GPGS-C-005** Reload decision. Given the last holder releases, When the guard loads a model again, Then it loads the deferred load if any, else the paused load, else the suspended model, only on the engine the user selected, never on a removed or vanished engine binary, and never under a new render.
  - **GPGS-C-005.1** A deferred load wins over a paused load and a suspended model: the paused text is cleared from the engine, the suspended model and its saved cache are dropped, and the deferred load starts and reports its outcome.
  - **GPGS-C-005.2** A paused load wins over the suspended model, restarts with the options it was asked with, and its saved cache is not restored.
  - **GPGS-C-005.3** Retired: it pinned a log-only outcome for a model whose engine is no longer the selected engine, which MGEN-C-036 and MGEN-C-116 (media-generation revision 48) replace by a reported failed reload; replaced by GPGS-C-010.5 and GPGS-C-010.6.
  - **GPGS-C-005.4** A model whose engine was removed during the render is not loaded, the reload fails with the engine gone text, and the model stays unloaded.
  - **GPGS-C-005.5** A model whose engine kept its identity but moved to another binary that exists loads on the new binary.
  - **GPGS-C-005.6** An acquire landing before the reload spawns refuses the reload, and the same model, its report mark and its saved cache stay the ones the next release loads, unless that acquire suspended a different model.
  - **GPGS-C-005.7** The reload's start runs under the gateway swap lock: a gateway request for the same model made during the reload waits and finds it running, with no second copy loaded.
  - **GPGS-C-005.8** The reloaded-model notice is given with the model key and engine only when that model runs once the start settles and no new acquire happened since the reload began.
  - **GPGS-C-005.9** Once the guard is stopped, a reload still waiting to spawn spawns nothing.
  - **GPGS-C-005.10** A reload failure not caused by a new render is logged as a warning and the release still settles without rejecting.
  - **GPGS-C-005.11** A routine's restore refused while held makes the release load the routine's displaced model instead of the routine's model, and returns true; when the release already has another paused load or another suspended model, it is left alone and returns false; when not held, it returns false.
  - **GPGS-C-005.12** The key of the model the release will load is reported while claimed by the same rule as the reload (paused load, else suspended model, only on the selected engine), and is empty when not claimed.
  - **GPGS-C-005.13** The key of the model being reloaded is reported from the reload's start until its start settles, and is empty otherwise.

- **GPGS-C-006** Prompt cache. Given the prompt-cache opt-in is on and the running model is eligible (F-014), When the first acquire unloads it and the last release loads it back, Then its cache is saved before the stop within the save cap and restored only into the same model once it runs.
  - **GPGS-C-006.1** The save is requested before the stop, and the stop follows whether the save succeeds or not.
  - **GPGS-C-006.2** A failed or skipped save leads to no restore request.
  - **GPGS-C-006.3** A model that was starting, not running, at the unload gets no save.
  - **GPGS-C-006.4** The restore is requested only when the running model's cache key equals the saved file's key.
  - **GPGS-C-006.5** With the opt-in off, no save and no restore request is made.
  - **GPGS-C-006.6** A new acquire before the reloaded model runs makes no restore, and the saved file is carried to the next release when that acquire saved none.

- **GPGS-C-007** Reverse gate. Given ComfyUI is enabled with the reverse gate on and an address set, When a model load runs its pre-start check while nothing claims the GPU, Then the guard asks ComfyUI to free its memory once and the load goes on whatever the answer.
  - **GPGS-C-007.1** The request is the reverse gate request of Values, with the reverse gate timeout.
  - **GPGS-C-007.2** With ComfyUI disabled, the reverse gate off, no address, or the GPU claimed, no request is made.
  - **GPGS-C-007.3** Concurrent pre-start checks share one request.
  - **GPGS-C-007.4** A non-success answer logs one warning with the status and the load goes on.
  - **GPGS-C-007.5** A refused connection is silent and the load goes on; any other failure, including the timeout, logs one warning and the load goes on.
  - **GPGS-C-007.6** The pre-start check refuses with the paused text when an acquire began during the request.

- **GPGS-C-008** Release during unloading (SB-2, kept fixed). Given an acquire is still unloading, When a release arrives, Then it is applied once the unloading ends, as MGEN-C-034.4 and MGEN-C-034.5 state, and the hold is never left without a holder or a lease.
  - **GPGS-C-008.1** MGEN-C-034.4 and MGEN-C-034.5 hold unchanged after the split.
  - **GPGS-C-008.2** When a release during unloading leaves another holder, that holder's lease is still running and its expiry loads the model again.
  - **GPGS-C-008.3** When a release during unloading leaves no holder and nothing to load, the guard ends not held, not claimed and with no lease running.
  - **GPGS-C-008.4** The release itself settles without waiting for the unloading to end.

- **GPGS-C-009** Status. Given any sequence of the above, When the status is read, Then it has the same fields and values as today: enabled, installed (a gate node path is recorded), held and blocked (both the held state), the suspended model key, the time since the last acquire or release signal (empty before any), and the holders.
  - **GPGS-C-009.1** The status reads the same fields with the same values as before the split for the fixed sequence: idle, gate acquire, queue acquire, gate release, queue release.
  - **GPGS-C-009.2** The time since the last signal is empty before any acquire or release, and counts from the latest acquire or release afterwards.

## Aligned with media-generation (behaviour changed)

- **GPGS-C-010** Reload outcome. Given a reload is pending after a render (MGEN-C-036), When an attempt to start it is refused by a new hold or its engine is no longer the selected engine, was removed, or was moved to a binary that does not exist, Then the guard follows MGEN-C-116: a refused attempt keeps the pending reload and the release that next leaves no holder starts it again, never dropped; an attempt that cannot run on its engine is not loaded and is reported as a failed reload, not only logged.
  - **GPGS-C-010.1** A reload refused because an acquire landed before it spawned reports no failure: no failure log line, no failed-load state and no reload failure (MGEN-C-036.3).
  - **GPGS-C-010.2** When the holder whose acquire refused the reload releases before the refusal settles, leaving no holder, the same model is started again with the same load options once the refusal settles, with no further acquire or release, and it is not left suspended with no holder.
  - **GPGS-C-010.3** A reload refused several times in a row is started again after each release that leaves no holder, until it runs or fails.
  - **GPGS-C-010.4** While the guard is not stopped, after any sequence of acquires, releases and refused reloads that ends with no holder and the reload's start settled, the model unloaded for the render, or the load asked for meanwhile, is running or a reload failure is reported; never neither (MGEN-C-036.4).
  - **GPGS-C-010.5** A model whose engine is no longer the selected engine when the reload runs is not loaded and is reported as a failed reload as MGEN-C-116 states: one daemon log line naming the model and the reason, the existing failed-load state, and a reload failure with the model, its load options and the reason.
  - **GPGS-C-010.6** A paused load whose engine is no longer the selected engine when the reload runs is not loaded, its paused text is cleared, and it is reported as a failed reload as in GPGS-C-010.5.
  - **GPGS-C-010.7** A model whose engine was removed, or moved to a binary that does not exist, during the render is reported as a failed reload as in GPGS-C-010.5, with the engine gone text as the reason.
  - **GPGS-C-010.8** Each daemon log line saying a model is being loaded again is followed by exactly one outcome for that attempt: the model running, the attempt refused with the reload kept, or a reported failed reload (MGEN-C-036.5).
  - **GPGS-C-010.9** Once the guard is stopped, a refused reload is not started again and no reload failure is reported for it. Assumption: see the summary.

## Engineering (the changes)

- **GPGS-C-101** Engineering. Serves: GPGS-C-001, GPGS-C-004, GPGS-C-005, GPGS-C-007. Every collaborator is supplied when the guard is built (RP-3, as superseded by RP-15). Given a guard is built, When one of its collaborators is missing, Then building it fails with an error that names the collaborator, and no behaviour is ever silently skipped. The gateway, which is built after the guard, is reached through a collaborator resolved when it is first called.
  - **GPGS-C-101.1** Building the guard without any one of the required collaborators fails and names it.
  - **GPGS-C-101.2** The guard offers no way to replace a collaborator after it is built.
  - **GPGS-C-101.3** Calling a collaborator that resolves the gateway before the gateway is bound fails with an error naming it, never a silent skip.
  - **GPGS-C-101.4** In a booted daemon, a render's unload stops the gateway's pool slots and cancels a running auto-tune.
  - **GPGS-C-101.5** In a booted daemon, the reload after a render runs under the gateway's swap lock, checks the engine against the engine registry, and the gateway records the reloaded model as the model last loaded.

- **GPGS-C-102** Engineering. Serves: GPGS-C-001, GPGS-C-002, GPGS-C-003, GPGS-C-005, GPGS-C-006, GPGS-C-007, GPGS-C-009. The guard is split into a holder unit (holders, leases, the wait for a free GPU, change notifications), a reload unit (the reload decision and start), a reverse-gate unit and a prompt-cache unit, composed by a thin guard whose operations and status are the same as today for every caller. Given the split, When the project's quality checks and existing tests run, Then they pass with no suppression.
  - **GPGS-C-102.1** Each unit and the composing guard are separate source files of at most 300 non-blank lines each.
  - **GPGS-C-102.2** No function in those files exceeds the quality profile's limits on function length (50 lines) and cognitive complexity, and none carries a rule suppression.
  - **GPGS-C-102.3** Every operation the router, the engine lifecycle, auto-load, diagnostics, the benchmark, the update scheduler, the acquire and release routes, the status route, the media module and every other caller use on the guard keeps its name, arguments and result; those callers change only where the guard is built.
  - **GPGS-C-102.4** The holder unit is exercised in tests with no engine manager, no network and a manual clock.
  - **GPGS-C-102.5** The reverse-gate unit is exercised in tests with a fake HTTP client and no engine manager.
  - **GPGS-C-102.6** The existing guard, swap, reload-routing and media GPU hold test suites pass with their assertions unchanged.

- **GPGS-C-103** Engineering. Serves: GPGS-C-006. The restore after the reload follows the engine's readiness change instead of a 500 ms poll (RP-15). Given a saved cache and a reload, When the engine reports running, Then the restore is requested at that change; an error state, a new acquire or the restore deadline ends the wait with no restore, and a failed restore is logged.
  - **GPGS-C-103.1** The restore request is made when the engine reports running, with no polling interval elapsed on the manual clock.
  - **GPGS-C-103.2** An engine error state ends the wait with no restore request.
  - **GPGS-C-103.3** No running state within the restore deadline ends the wait with no restore request.
  - **GPGS-C-103.4** Once the wait ends for any reason, its readiness listener is removed and no timer remains.
  - **GPGS-C-103.5** A restore that fails logs one warning naming the model and does not fail the release. Assumption: see the summary.

## Design (decision records)

- **GPGS-D-001** Holder unit: holders, per-holder leases on an injected clock, the claimed and held states, the wait for a free GPU, change notifications, and the release-during-unloading rule (SB-2).
- **GPGS-D-002** Reload unit: the unload (auto-tune, primary stop, pool slots, paused-load mark) and the reload decision and start (deferred, paused, suspended; selected engine; engine gone or moved; refusal by a new render; routine restore; daemon stopping), with one outcome per attempt (loaded, refused and kept for the next release that leaves no holder, or failed and reported) as MGEN-C-116 states.
- **GPGS-D-003** Reverse-gate unit: the `/free` request, its collapse of concurrent calls, its timeout and its non-fatal failures, and the pre-start and pre-spawn checks.
- **GPGS-D-004** Prompt-cache unit: the capped save before the stop, the carry of the saved file across a refused reload, and the restore on the engine's readiness change.
- **GPGS-D-005** Composing guard: built with every collaborator; exposes today's operations and status; the gateway is reached through collaborators resolved at call time; boot supplies them all.

## Design concerns

- **boundaries-and-data-ownership**: applies. The guard owns no engine state; it reads and drives the engine manager through ports. Each unit owns one responsibility and receives its collaborators at construction. GPGS-C-101, GPGS-C-102.
- **concurrency-and-idempotency**: applies. Concurrent acquires share one unload, a release during unloading is applied once, concurrent reverse-gate calls share one request, a new render refuses a pending reload, which is kept and started again by the release that next leaves no holder, including when the refusing holder releases before the refusal settles, the reload runs under the swap lock. GPGS-C-001, GPGS-C-003, GPGS-C-005, GPGS-C-007, GPGS-C-008, GPGS-C-010.
- **lifecycle-recovery-and-persistence**: applies. The lease backstop releases a holder that vanished, stopping the guard clears leases and pending reloads, the saved cache file is carried across a refused reload, a refused reload is never dropped and the unloaded model ends running or with a reported failure (MGEN-C-036). The swap record and boot recovery are media-generation's (MGEN-C-060), unchanged. GPGS-C-002, GPGS-C-005, GPGS-C-006, GPGS-C-010.
- **network-sync-and-ordering**: applies. The reverse `/free` call has a deadline and never blocks a load; the cache save is capped. GPGS-C-006, GPGS-C-007.
- **performance-and-scalability**: applies. The restore no longer lags readiness by up to one poll interval. GPGS-C-103.
- **resource-use**: applies. No polling timer during the restore wait, listeners and timers removed when waits end, leases never keep the process alive. GPGS-C-002, GPGS-C-003, GPGS-C-103.
- **privacy-and-security**: excluded. No new data, endpoint, credential or log content: the acquire and release routes and their authorisation are unchanged, and log lines carry only model and engine names as today; the reload failure reported for an engine not selected, removed or moved carries the model, its load options and the reason only, as MGEN-C-116 defines.
- **accessibility-and-localization**: excluded. No user interface changes; the paused and engine gone texts are pinned verbatim and stay unlocalised, as today.
- **observability-and-release**: applies. The status snapshot and the existing log lines are kept, a failed restore becomes visible, a reload that cannot run on its engine is reported as a failed reload and every announced reload is followed by its outcome (MGEN-C-036, MGEN-C-116), and the change ships with no flag, migration or wire change. GPGS-C-009, GPGS-C-010, GPGS-C-103.
