# Seam plan · gpu-guard-split · web-typescript

Bound to the approved shared contract revision 5 (`specs/gpu-guard-split/common.md`, `web.md`, `validation/checks.md`, `validation/trace.md`, `validation/vectors/gpgs_guard.json`, `gpgs_reverse_gate.json`, `gpgs_restore_wait.json`). Target revision 2, phase implementation, 78 bound criteria: GPGS-C-001.1 to GPGS-C-009.2 (characterisation) and GPGS-C-101.1 to GPGS-C-103.5 (engineering).

Branch `dexter/gpu-guard-split-web-typescript` at `157d0dcc` (based on `dexter/refactor-base`). This is a plan only. No production code and no tests were written. What was run is listed in section 10.

The feature has no screen. There are no web (vitest) test IDs and no `data-testid` hooks. Section 6 lists the test files and test-name prefixes instead.

## 1. Assessment of the area

**Weak.** `turbollm/src/engines/comfy-guard.ts` has 736 lines and one class, `ComfyGuard`. That class owns:

- the counted holders and their leases (`acquire`, `release`, `renew`, `armLease`, `clearLease`, `:254-355`, `:721-735`);
- the wait for a free GPU and the change notices (`whenFree`, `onChange`, `waitsForGpu`, `:194-223`);
- the unload (`unloadForHolders`, `:278-338`);
- the reload decision and start (`releaseAll`, `reloadForRelease`, `reload`, `onEngineNow`, `reloadOnReleaseInstead`, `:359-553`);
- the prompt-cache save and restore (inside `unloadForHolders` `:301-319`, `restoreAfterReady` `:596-624`);
- the reverse `/free` gate (`freeComfyUIBeforeLoad`, `requestComfyUIFree`, `:637-700`);
- the status snapshot (`:702-713`).

Anti-patterns, with their lines:

- **Setter injection with silent skips.** `setPoolStopper`, `setAutoTune`, `setSwapLock`, `setEngineLookup`, `setOnReloaded` (`:153-175`). Every use is `?.` (`:284-285`, `:335`, `:416`, `:435`, `:450`, `:523`). This is RP-3. GPGS-C-101 fixes it.
- **Hidden clock.** `Date.now()` and `setTimeout` are called directly (`:257`, `:314`, `:348`, `:597`, `:609`, `:627`, `:710`, `:723`).
- **Environment read at module load.** `LEASE_MINUTES` (`:57-60`, RP-12).
- **Polling.** `restoreAfterReady` waits for readiness with a 500 ms `setTimeout` loop that is not `unref`'d (`:598-611`, `:626-628`). RP-15 and RP-16 cover it, and GPGS-C-103 fixes it.
- **Swallowed failure.** There is an empty `catch {}` around `restoreSlot` (`:619-623`), and `restoreSlot` never throws anyway. It returns `false` after logging a warning that does not name the model (`slot-cache.ts:173-197`). RP-5 covers it, and GPGS-C-103.5 fixes it.
- **Size and complexity.** The file is over the 300-line budget. Cognitive complexity is too high in `acquire`/`unloadForHolders` (34), `reload` (18, 116 lines) and `requestComfyUIFree` (16). This is RP-15, and GPGS-C-102.1 and GPGS-C-102.2 fix it.
- **Process-wide bus.** `emitInvalidation('status')` is imported from the events bus (`:31`, RP-6). It is kept: the status invalidation (GPGS-C-003.9) is observed through it, and RP-6 is out of scope.
- **Redundant status field.** `held` and `blocked` both read `isBlocked()` (`:707-708`, RP-11). It is kept, because GPGS-C-009 pins the fields.

The callers are healthy enough to stay untouched. They use the guard only through its public operations (section 3). Only the places that build the guard change.

## 2. Target shape (proposal: the refactor this plan depends on, RP-2/RP-3/RP-15)

There are five source files, each at most 300 non-blank lines (GPGS-C-102.1). They stay next to the existing file, so that no caller's import path changes (GPGS-C-102.3: `../engines/comfy-guard` keeps resolving to the composing guard).

| File | Unit (class) | Owns | Collaborators it receives at construction |
|---|---|---|---|
| `turbollm/src/engines/comfy-guard.ts` (kept, rewritten) | `ComfyGuard`, the composing guard | Today's public operations and status, delegated to the units. The port types (`ComfyGuardPorts`, `GuardClock`, `GuardGateway`), the construction-time check that every port is present, the late-bound gateway (`bindableGateway()`) and `systemGuardClock`. It also keeps re-exporting `GpuHolder`, `ComfyStatus` and `FetchImpl`. | All of `ComfyGuardPorts` (below) |
| `turbollm/src/engines/comfy-guard-holders.ts` (new) | `GpuHolders`, the holder unit (GPGS-D-001) | Holders, per-holder leases on the clock, `held`, `acquiring`, the claimed and held predicates, the last signal time, the acquire count (the "render" generation), change listeners, `whenFree`, and the SB-2 rule (a release during unloading is applied when the unloading ends) | `clock`, `leaseMs`, `isGateOn(): boolean`, `isReloading(): boolean`, `unload(): Promise<void>`, `reloadForRelease(): Promise<void>`, `hasSomethingToLoad(): boolean`, `announceHeldChange(): void` (the composing guard maps it to `emitInvalidation('status')`), `warn` |
| `turbollm/src/engines/comfy-guard-reload.ts` (new) | `ModelReload`, the reload unit (GPGS-D-002) | The unload (auto-tune cancel, primary force stop with the paused-load mark, pool slots), the suspended model and its report mark, the deferred load, the reload decision (deferred, paused, suspended, selected engine, engine gone or moved, refusal by a new render, the daemon stopping), the reload key, the routine restore and the model loaded on release | `store`, `manager`, `autoTune`, `stopPoolSlots`, `swapLock`, `engineLookup`, `onReloaded`, `fileExists` (today's `existsSync`), the prompt-cache unit, and from the holder unit `isClaimed()`, `isHeld()` and `acquireCount()` |
| `turbollm/src/engines/comfy-guard-reverse-gate.ts` (new) | `ReverseGate`, the reverse-gate unit (GPGS-D-003) | The `/free` request, how concurrent calls share it, its 10 000 ms deadline, its non-fatal failures, and the pre-start check (`freeComfyUIBeforeLoad`) and pre-spawn check (`refuseLoadWhileHeld`) with the paused text | `store`, `http`, `isClaimed()` |
| `turbollm/src/engines/comfy-guard-prompt-cache.ts` (new) | `PromptCacheKeeper`, the prompt-cache unit (GPGS-D-004) | The capped save before the stop (`saveSlot`), the saved file, carrying it across a refused reload, the restore on the engine's readiness change (`manager.onStateChange`) with the 130 000 ms deadline on the clock, and the warning that names the model when a restore fails | `store`, `manager`, `http`, `clock`, `onAcquire(listener)` (the holder unit's acquire notice) |

### Ports (GPGS-C-101.1)

```ts
export interface ComfyGuardPorts {
  store: ConfigStore                       // configuration store
  manager: Manager                         // engine manager
  http: FetchImpl                          // HTTP client (reverse gate, slot save and restore)
  clock: GuardClock                        // { now(): number; setTimeout(fn, ms): { unref?(): void }; clearTimeout(handle): void }
  stopPoolSlots: () => Promise<void>       // pool-slot stopper
  autoTune: { isRunning(): boolean; cancel(): void }
  swapLock: <T>(fn: () => Promise<T>) => Promise<T>
  engineLookup: (id: string) => Engine | undefined
  onReloaded: (modelKey: string, engineId: string) => void   // reloaded-model notice
  leaseMinutes?: number                    // optional, see Values
}
export class ComfyGuard { constructor(ports: ComfyGuardPorts) }
```

- **Missing port.** A port that is `undefined` or `null` makes the constructor throw `Error('ComfyGuard needs <port name>')`, where the name is the property name above (for example `ComfyGuard needs swapLock`). Nothing is built (GPGS-C-101.1).
- **No setters.** The five setters are removed, and no method replaces a port (GPGS-C-101.2).
- **Lease length.** `leaseMinutes` comes from the port when given. Otherwise it is `TURBOLLM_COMFY_LEASE_MIN` read when the guard is built (not at module load), when that is a positive number. Otherwise it is 30. The result is clamped to at least 1 ms, as today.
- **Timers.** `GuardClock` has the same shape as `media/clock.ts`'s `MediaClock` but is declared in the engines layer, because engines must not import media. The guard calls `unref?.()` on every handle it gets, as today (`:727`). The rig's manual clock can therefore observe the unref (GPGS-C-002.7). `systemGuardClock` wraps `Date.now`, `setTimeout` and `clearTimeout`.
- **Request deadline.** The `/free` request keeps passing `signal: AbortSignal.timeout(10_000)` in its options, exactly as today (`:681`). This also satisfies the project rule `dexter-fetch-deadline`. The rig records the deadline by spying `AbortSignal.timeout`, which must give the same reading on today's guard and on the split (see GPGS-SF-4).

### The gateway, which is built after the guard (GPGS-C-101.3)

`bindableGateway()` returns `{ ports: { stopPoolSlots, swapLock, onReloaded }, bind(gateway: GuardGateway) }`.

- `GuardGateway` is a structural interface in the engines layer: `poolEngineIds()`, `stopPoolSlotsOnEngine(id, { force: true })`, `withSwapLock(fn)` and `reloadedAfterRender(key, engineId)`. `ModelRouter` satisfies it without change, so `model-router.ts` is not edited.
- Each port resolves the bound gateway when it is called. Before `bind`, a call throws `Error('ComfyGuard: the gateway is not bound yet')`, so a call made too early rejects the acquire or release with that error (GPGS-C-101.3).
- The pool-stop body that `boot.ts:326-328`, `test-support/stand-in-engine.ts:100-102` and `model-router.comfy-reload.test.ts:76-78`/`:204-206` repeat today moves into this binding once.

### Boot wiring (GPGS-C-101.4, GPGS-C-101.5), `turbollm/src/boot.ts:295-343`

```ts
const gateway = bindableGateway()
const comfy = new ComfyGuard({ store, manager, http: globalThis.fetch, clock: systemGuardClock, autoTune: bench,
  engineLookup: (id) => registry.get(id), ...gateway.ports })
const modelRouter = new ModelRouter(store, registry, manager, scanner, comfy, remoteCatalog)
gateway.bind(modelRouter)
comfy.onChange(() => modelRouter.gpuHoldChanged())
```

The five setter calls (`:300`, `:326`, `:331`, `:334`, `:337`) go. Nothing else in `boot.ts` changes. `comfy.stop()` at `:1299` and `comfy.isBlocked()` at `:903` stay.

### Composition (how the units talk)

1. **Acquire.** `GpuHolders.acquire(holder)` counts the holder, arms its lease and, for the first holder, calls `unload()`. `unload()` is `ModelReload.unload()`, which asks `PromptCacheKeeper.saveBeforeStop(opts)` before the force stop.
2. **Last release.** `GpuHolders.release(holder)` reads "not held" at once, announces it, and calls `reloadForRelease()`, which is `ModelReload.reloadForRelease()`. `hasSomethingToLoad()` is the reload unit's "suspended, deferred or paused" test. It keeps today's asymmetry: `release()` does not consult the paused load (`:351`), and the end of the acquire does (`:274`).
3. **Waits.** `waitsForGpu()` is `GpuHolders.isClaimed() || ModelReload.reloadingKey() !== null`. `whenFree` listens to the holder unit's notices, and the reload unit's reload start and settle are announced through the same listener set (GPGS-C-003.8).
4. **Restore after the reload.** The reload unit calls `PromptCacheKeeper.restoreWhenRunning(start, file, render)`:
   - It checks the state once at once (`rw-003`, `rw-005`).
   - Otherwise it subscribes to `manager.onStateChange`, ends on `running` (restore if `slotCacheKey(currentOpts)` equals the file), on `error`, on a new acquire (through `onAcquire`), or at the deadline timer (130 000 ms on the clock).
   - When it ends, it always unsubscribes and clears the timer (GPGS-C-103.4).
   - A `restoreSlot` that returns `false` logs one warning naming `opts.model.name` (GPGS-C-103.5).
5. **Carrying the file across a new acquire (GPGS-C-006.6, `rw-009`).**
   - Today the poll decides the carry after the new acquire's unload has set `suspended` (`:604`).
   - The holder notice that ends the event-driven wait fires *before* that unload starts (`holders.add` then `changed()`, `:259-262`). Deciding the carry at the notice would lose the file.
   - So the keeper keeps the file as a carry candidate. The next unload's save step decides: its own saved file if it saved one, else the candidate when the suspended model is the reload's start options, else none. This reproduces `:604` and "an acquire still saving overwrites this" without a race.

## 3. Callers and their operations (GPGS-C-102.3)

The composing guard keeps every operation below with its name, parameters and result type. None of these files is edited.

| Caller | Operations |
|---|---|
| `api/lifecycle-routes.ts:31-40` (acquire, release routes) | `acquire('gateNode')`, `release('gateNode')`, `snapshot()` |
| `api/status-routes.ts:121` | `snapshot()` |
| `api/diagnostics-routes.ts:239-245` (benchmark) | `isBlocked()`, `freeComfyUIBeforeLoad()` |
| `engines/auto-load.ts:50`, `:86`, `:271` | `isBlocked()`, `freeComfyUIBeforeLoad()` (as `Pick<ComfyGuard, ...>`) |
| `services/engine-lifecycle.ts:126-239` | `isBlocked()`, `freeComfyUIBeforeLoad()`, `deferLoad(opts)` |
| `gateway/model-router.ts:223-907` | `gpuClaimed()`, `isBlocked()`, `waitsForGpu()`, `modelKeyLoadedOnRelease()`, `reloadOnReleaseInstead(key, opts)`, `modelKeyReloading()`, `freeComfyUIBeforeLoad()`, `refuseLoadWhileHeld()` |
| `gateway/held-requests.ts:76-92` | `isBlocked()`, `waitsForGpu()`, `modelKeyLoadedOnRelease()`, `modelKeyReloading()`, `onChange(fn)` |
| `media/gpu-hold.ts:32-82` | `onChange`, `gpuClaimed`, `acquire('queue')`, `release('queue')`, `renew`, `holderList`, `modelKeyReloading` |
| `media/chat-hold.ts:7-24` | `waitsForGpu`, `whenFree(signal)`, `modelKeyLoadedOnRelease`, `modelKeyReloading` (as `Pick`) |
| `media/swap-reload.ts:12` | `freeComfyUIBeforeLoad` (as `Pick`) |
| `media/media-boot.ts:44`, `deps.ts:81` | the `ComfyGuard` type |
| `boot.ts:339`, `:903`, `:1299` | `onChange`, `isBlocked`, `stop` |

`deferredLoad()` keeps its signature too. Only the vectors read it today.

## 4. Places that build the guard (only these change)

**Production:**

- `turbollm/src/boot.ts:298-343`: the implementer changes this (section 2).

**Tests and test helpers.** These are test files, read-only to the implementer, so the test author changes them (see the order in section 5 and GPGS-SF-1):

| File | Construction sites today |
|---|---|
| `turbollm/src/engines/comfy-guard.test.ts` | 37 `new ComfyGuard(...)` (`:86` to `:789`). `setAutoTune` at `:250` and `:265`, `setPoolStopper` at `:547`. Fake managers have no `onStateChange`. The cache cases (`:368`, `:446`, `:644`, `:728`, `:764`) need one that announces `running`. |
| `turbollm/src/engines/comfy-guard.swap.test.ts` | 6 `new ComfyGuard` (`:62`, `:108`, `:170`, `:201`, `:237`, `:297`), 5 `setEngineLookup` (`:415` to `:521`) |
| `turbollm/src/gateway/model-router.comfy-reload.test.ts` | `:68`, `:195` and the setters at `:76-80`, `:204-208` |
| `turbollm/src/test-support/stand-in-engine.ts` | `realEngineSetUp`, `:83-105` (used by `routines/*.test.ts`, `services/engine-lifecycle.restart.test.ts`, `gateway/model-router.test.ts`) |
| `turbollm/src/media/test/test-support/gpu-guard-double.ts` | `:82` (used by `media/test/gpu-gate-node.test.ts`). Its manager double has no `onStateChange`. |
| `turbollm/src/gateway/gateway.errors.test.ts` | `:911`, `:968` |
| `turbollm/src/api/routes.test.ts` | `:574` |
| `turbollm/src/bench/bench.runner.test.ts` | `:157-158` (with `setAutoTune`) |
| `turbollm/src/boot.services-wiring.test.ts` | `:24-52` reads the private fields `swapLock`, `engineLookup` and `onReloaded` of the built guard. These fields stop existing after the split (GPGS-SF-1). |

The media suites `gpu-hold-time-limit`, `gpu-lease`, `gpu-model-hold-requests`, `gpu-model-hold`, `gpu-queue-phase`, `gpu-start-paths`, `gpu-swap` and `vectors-gpu-hold` get their guard from the booted daemon or the GPU rig. They need no construction change once `boot.ts` is changed.

## 5. Order of work (characterisation first)

1. **Test author commit (required before any code moves).**
   - **One construction helper.** Write `turbollm/src/test-support/comfy-guard-builder.ts`: `buildComfyGuard(parts)` takes the full port set and builds whichever guard the source offers. If `ComfyGuard.prototype` still has `setSwapLock`, it builds today's guard: the constructor, then the five setters. Otherwise it builds the split guard with every port. Move every construction site in section 4 onto it. Then the existing suites run unchanged against both guards, and only their construction lines differ (GPGS-C-102.6).
   - **The guard rig.** Write `turbollm/src/test-support/comfy-guard-rig.ts` with the doubles of `checks.md`, Harness. Its `builder` is the same helper.
   - **Characterisation suites** for GPGS-C-001 to GPGS-C-009 (section 6). They must pass on today's guard.
   - **Engineering suites** for GPGS-C-101 to GPGS-C-103. They fail on today's guard for the reasons `checks.md` names.
2. **Implementer, before any edit:** run the whole set and record:
   - existing suites: 145 pass (section 10);
   - characterisation: all pass on `157d0dcc`'s guard;
   - engineering: they fail. GPGS-C-101.1 fails because the constructor takes two arguments. GPGS-C-102.1 fails because the files are missing. GPGS-C-103.1 fails because the restore waits for the 500 ms poll.

   If a characterisation test fails on today's guard, stop and report it as a test defect (`checks.md`, Characterisation order).
3. **Ports first** (GPGS-C-101). Give `ComfyGuard` the `ComfyGuardPorts` constructor, `bindableGateway`, `systemGuardClock` and the build-time lease read, and remove the setters and `?.`. Change `boot.ts`. Run everything: the builder now takes the split branch.
4. **Extract `GpuHolders`** (holders, leases on the clock, `whenFree`, notices, SB-2 rule). Run the characterisation suites.
5. **Extract `ReverseGate`.** Run the suites.
6. **Extract `PromptCacheKeeper`**, still with today's poll, moved as is onto the clock. Run the suites. Then replace the poll with the readiness wait and the restore warning (GPGS-C-103). Run the suites.
7. **Extract `ModelReload`** (unload and reload). `ComfyGuard` is now delegation only. Run the suites.
8. **Quality.** Run the profile's `typecheck`, `lint`, `biome` and `rules` on the five files. Count non-blank lines. Check that no suppression is added.

Every step keeps the characterisation suites green. A step that would need a characterisation assertion changed stops and is reported.

## 6. Test files and test IDs

Test names start with the criterion ID, as the project's suites do (for example `MGEN-C-034.4 ...`). The test author chooses the exact names. These are the files and the methods they bind:

| File (new) | Methods (checks.md) | Criteria |
|---|---|---|
| `src/engines/comfy-guard.characterisation.test.ts` | flow:gpgs-replay-guard-vectors (gg-001 to gg-062), flow:gpgs-acquire-resolves-after-stop, flow:gpgs-release-not-held-before-wait, flow:gpgs-lease-timing, flow:gpgs-stop-clears-leases, flow:gpgs-deferred-load, flow:gpgs-wait-for-free, flow:gpgs-change-notices, flow:gpgs-reload-engine-checks, flow:gpgs-reload-under-swap-lock, flow:gpgs-reloaded-notice, flow:gpgs-reload-failure-settles, flow:gpgs-routine-restore, flow:gpgs-reload-keys, flow:gpgs-release-during-unload, flow:gpgs-status-sequence | GPGS-C-001.*, 002.1-002.6, 003.3-003.9, 004.*, 005.* (except 005.7 end to end), 006.* (vector parts), 008.*, 009.* |
| `src/engines/comfy-guard.stand-in.test.ts` (stand-in engine, real `Manager`) | flow:gpgs-paused-load-checks, flow:gpgs-report-once, flow:gpgs-reload-refused-by-render, flow:gpgs-cache-save-order, flow:gpgs-cache-restore-match, flow:gpgs-restore-failure-logged | GPGS-C-003.1, 003.2, 004.2-004.4, 005.6, 006.1-006.6, 103.5 |
| `src/engines/comfy-guard.lease-exit.test.ts` + `src/test-support/guard-acquire-then-idle.ts` (child script, run with `tsx`) | flow:gpgs-lease-process-exit, with its control | GPGS-C-002.7 |
| `src/engines/comfy-guard.reverse-gate.test.ts` | flow:gpgs-reverse-gate (rg-001 to rg-013, plus the real client against a closed port and a silent socket) | GPGS-C-007.* |
| `src/engines/comfy-guard.construction.test.ts` | contract:gpgs-construction, flow:gpgs-gateway-resolved-at-call | GPGS-C-101.1-101.3 |
| `src/boot.comfy-guard.test.ts` (booted daemon, `test-support/test-daemon.ts` plus the stand-in engine) | flow:gpgs-booted-unload, flow:gpgs-booted-reload | GPGS-C-101.4, 101.5, 005.7 |
| `src/engines/comfy-guard-holders.test.ts` | inspect:gpgs-unit-isolation (holder half). It builds `GpuHolders` with the manual clock and no manager or HTTP. | GPGS-C-102.4 |
| `src/engines/comfy-guard-reverse-gate.test.ts` | inspect:gpgs-unit-isolation (reverse-gate half). It builds `ReverseGate` with the HTTP double and no manager. | GPGS-C-102.5 |
| `src/engines/comfy-guard.restore-wait.test.ts` | flow:gpgs-restore-on-readiness (rw-001 to rw-012) | GPGS-C-103.1-103.4 |
| `src/engines/comfy-guard.source.test.ts` | inspect:gpgs-unit-files, contract:gpgs-caller-surface (surface captured from `157d0dcc`), inspect:gpgs-existing-suites-unchanged | GPGS-C-102.1-102.3, 102.6 |

Seams the tests drive are only the real ones: the `ComfyGuard` public operations, the five unit classes and their constructors, `bindableGateway`, `systemGuardClock`, the HTTP routes `/api/v1/comfyui/acquire|release` on the booted daemon, and `Manager` through the stand-in engine. No new screen, route or production class exists only for tests.

## 7. Overlaps with the features built in parallel

- **test-support** (TSUP): **real file overlap on `turbollm/src/media/test/test-support/gpu-guard-double.ts`.**
  - TSUP adds deadlines to `unloadBegun` and `unloadEnds` (TSUP `checks.md:113`).
  - This feature changes its construction line `:82` and adds `onStateChange` to its manager double.
  - Both are test-author edits. Whichever merges second rebases a small, non-conflicting hunk. Coordinate the merge order.

  TSUP changes `src/media/test/test-support/gpu-rig.ts`, `gpu-stand-in.ts`, `media/api/test/test-support/held-rig.ts` and `held-engine.ts` (TSUP-C-022). This feature does not touch them. TSUP's scope vector `ps-003` forbids TSUP from editing `turbollm/src/boot.ts`, so the boot change here does not collide. TSUP's `media-boot.ts` hold option does not touch the guard type import at `:5`/`:44`.
- **downloads-safety** (DLSF): **no shared file in the diff.**
  - DLSF edits `turbollm/src/bench/bench.ts`, which is the auto-tune collaborator here. Only `isRunning()` and `cancel()` are used, and DLSF must keep them.
  - DLSF edits `turbollm/src/api/diagnostics-routes.ts`, which calls `isBlocked()` and `freeComfyUIBeforeLoad()`. Both stay.
  - DLSF may also change `turbollm/src/media/clock.ts`. This plan does not import it (`GuardClock` is separate) to avoid that coupling.
- **media-store-integrity** (MSI): no overlap. Its files are all under `media/store`, `media/http`, `media/gallery` and `media/api`.

## 8. Refactor proposals this plan relies on or adds

- **Relies on:**
  - RP-2, RP-3 and RP-15 (the scope of this feature).
  - RP-5, only for the restore site (GPGS-C-103.5).
  - RP-12 for the lease environment read: the read moves to construction, which tests can observe only through the vectors' environment cases (GPGS-SF-3).
- **Left as is and already recorded:**
  - RP-4: other busy-check callers.
  - RP-6: `emitInvalidation` is a process-wide bus.
  - RP-11: `held` equals `blocked`.
  - RP-13: `Deps.comfy` is optional.
  - RP-16: `Manager` readiness polling and the static load gate.
- **No new proposal.** The only new duplication found, the pool-stop body repeated in boot and two test helpers, is removed by `bindableGateway` within this target.

## Suspected bugs

Numbering is local to this feature (GPGS-SB-n). It does not collide with media-generation's SB-1 (engine restart) and SB-2 (release during unloading, already fixed and pinned by GPGS-C-008), which the spec cites.

Swept:

- `engines/comfy-guard.ts` (all of it);
- `engines/slot-cache.ts` (`saveSlot`, `restoreSlot`);
- `engines/manager.ts` (`onStateChange`, `stopAndWait` with `onPausedLoad`, `start`, `load`, `restart`, `clearError`, `currentOpts`, `restartOpts`, `target`);
- `boot.ts:295-343` and `close()` (`:1285-1300`);
- `api/lifecycle-routes.ts` (acquire and release routes);
- `media/chat-hold.ts`, `media/gpu-hold.ts`, `gateway/held-requests.ts`, `gateway/model-router.ts:215-235` (hold predicates);
- `config/config.ts` (ComfyUI address validation).

None of these is fixed by this plan. Most of them are pinned as characterisation, so fixing one would change an approved assertion. The owner decides each one.

### GPGS-SB-1: With the gate toggle turned off during a gate-node hold, a later queue acquire does not unload a model loaded meanwhile

- **Location:** `comfy-guard.ts:263` (`if (this.held) return`) with `:184-186` (`holdCounts`) and `:654-656` (`gpuClaimed`).
- **Today:** After the gate node holds, `held` stays `true` while the toggle is off. Loads are no longer refused (GPGS-C-001.7), so the user can load model N. A queue acquire then adds the holder and returns at `:263` with no unload, because `held` is still `true` internally.
  - The render runs with N on the GPU, and the guard reports held and blocked.
  - At the release, the reload starts the suspended model M while N runs. The Manager refuses or swaps, and the guard logs "reload after ComfyUI failed".
  - The gate node's lease also still fires after 30 minutes and reloads M even though the user moved on.
- **Why wrong:** "held" is meant to mean "unloaded for the holders" (Terms), but here N is loaded while the guard says held. A render with a chat model resident is what the guard exists to prevent (VRAM contention, out-of-memory in ComfyUI).
- **Reproduce:**
  1. Gate on, model M running.
  2. `acquire('gateNode')`, and wait for it.
  3. Set `comfyui.enabled = false`.
  4. Load N through the load route. It succeeds.
  5. `acquire('queue')`.
  6. Observe: no force stop, N still running, and `snapshot().blocked === true`.
- **Severity:** Medium. It needs a toggle change mid-render, but the result is a render competing with a resident model.
- **Recommendation:** Fix later as tracked work (a new criterion after this refactor). Fixing it now changes no pinned vector directly (gg-006 stops at the read), but it changes the unload rule, which this refactor must keep.

### GPGS-SB-2: A reload refused by a new render, whose holder releases before the refusal settles, leaves the chat model unloaded with nothing holding the GPU

- **Location:** `comfy-guard.ts:351` (release with nothing suspended yet) and `:508-512` (the refusal records `suspended` afterwards). Also `:287` (`cachedFile = null` on the next unload).
- **Today:** The refusing holder's release finds nothing suspended and starts no reload. The refusal then records M as suspended. The guard ends with `holders: []`, not claimed, and `suspendedModelKey: 'model-m'` (vector gg-029, first read).
  - Nothing loads M until some later render's release.
  - If that later render's unload happens, it also clears the carried saved cache (`:287`), so M's prompt cache is lost.
- **Why wrong:** The user's chat model stays unloaded indefinitely after every render has ended, and the status reports a suspended model while nothing is held. GPGS-C-004.4 and gg-029 pin it as characterisation ("the refusal keeps the model afterwards").
- **Reproduce:** vector gg-029. The engine double holds the reload's spawn, a queue acquire lands, the queue releases while the double holds the refused start's rejection, then the double lets it reject. Read the status: not claimed, M suspended, no start.
- **Severity:** Medium. The window is narrow (Run (Instant) auto-queue makes it reachable), and the model does not come back on its own.
- **Recommendation:** Fix later as a new criterion. When the refusal records the model and no holder remains, start the reload. Keep GPGS-C-004.4 as pinned for this refactor.

### GPGS-SB-3: The model loaded on release and the routine restore ignore a deferred load, which in fact wins at release

- **Location:** `comfy-guard.ts:578-582` (`modelKeyLoadedOnRelease`) and `:537-553` (`reloadOnReleaseInstead`), against `:370-379` (`reloadForRelease`, where the deferred load wins).
- **Today:**
  - While a deferred load D is recorded, `modelKeyLoadedOnRelease()` returns the paused load or the suspended model M.
  - `reloadOnReleaseInstead` returns `true` and makes U the suspended model.
  - At release the deferred load D starts, M or U is dropped, and `suspended` is cleared.
- **Why wrong:**
  - Gateway callers that may not load models are told that waiting brings M back (`held-requests.ts:82`, `model-router.ts:666`), but D comes back.
  - The routine believes the user's U is restored, but it is not.
  - GPGS-C-005.12 pins "paused load, else suspended model", which differs from the reload rule it says it follows (deferred first).
- **Reproduce:**
  1. M running, `acquire('queue')`.
  2. `deferLoad(D)`.
  3. Observe: `modelKeyLoadedOnRelease() === 'model-m'`.
  4. `release('queue')`.
  5. Observe: D starts and M does not.
- **Severity:** Low to medium. A held gateway request then finds D, not the model it waited for. With auto-swap off it fails "not loaded".
- **Recommendation:** Fix later as a new criterion (and a spec change to GPGS-C-005.12, see GPGS-SF-2). This refactor keeps it.

### GPGS-SB-4: `whenFree` with an already aborted signal waits until the GPU is free

- **Location:** `comfy-guard.ts:205-218`.
- **Today:** `signal.addEventListener('abort', done, { once: true })` on a signal that is already aborted never fires (checked on Node: a late listener is not called). The wait stays pending, with its change listener registered, until no holder remains and the reload settles.
- **Why wrong:** A chat turn whose Stop or client disconnect happened before the wait began (`media/chat-hold.ts:23-25`) hangs for the whole render. It also keeps a listener and the request's resources.
- **Reproduce:**
  1. `acquire('queue')`.
  2. `const c = new AbortController(); c.abort()`.
  3. `guard.whenFree(c.signal)`.
  4. Observe: the promise stays pending, and the listener count is one higher until `release('queue')` and the reload settle.
- **Severity:** Low.
- **Recommendation:** Fix now as a small new criterion (check `signal.aborted` first). It is not covered by any vector, so it changes no characterisation. Otherwise, fix later.

### GPGS-SB-5: A failed unload leaves the holder listed and the GPU claimed but not held

- **Location:** `comfy-guard.ts:264-271` (a rejection from `unloadForHolders` propagates after `acquiring = null`) with `:654-656`.
- **Today:** If `stopAndWait` or the pool-slot stopper rejects, the acquire rejects, but its holder stays in `holders` with its lease armed.
  - `isBlocked()` is `false` and `snapshot().blocked` is `false`.
  - `gpuClaimed()` is `true`, so every load is refused with the paused text until a release or the lease (30 minutes).
  - The suspended model and the saved cache stay as the half-done unload left them.
- **Why wrong:** The status says not blocked while loads are refused as "ComfyUI is rendering". The acquire route answers 500 to the gate node, which then renders anyway. With GPGS-C-101.3 this path becomes reachable on purpose (the gateway is not bound yet).
- **Reproduce:**
  1. A manager double whose `stopAndWait` rejects.
  2. `acquire('gateNode')` rejects.
  3. Observe: `holderList()` is `['gateNode']`, `isBlocked()` is `false`, and `refuseLoadWhileHeld()` throws the paused text.
- **Severity:** Low. It needs an engine stop failure.
- **Recommendation:** Fix later as tracked work. Decide whether a failed unload drops the holder or holds anyway. That is a product decision.

### GPGS-SB-6: An acquire arriving after the guard is stopped arms a new lease, which later fires a reload attempt

- **Location:** `comfy-guard.ts:716-719` (`stop`) and `:254-258` (`acquire` does not check `stopped`). In boot, `comfy.stop()` runs in `close()` (`boot.ts:1299`) before the listener and `manager.shutdown()` have finished.
- **Today:** An acquire route call landing during shutdown re-arms a lease. When it expires, `release` runs `reload`, which throws "the daemon is stopping" and logs "reload after ComfyUI failed: the daemon is stopping". The timer is `unref`'d, so the process can still exit.
- **Why wrong:** GPGS-C-002.6 says no lease fires after the guard is stopped. This path breaks that for acquires that arrive late.
- **Reproduce:**
  1. `guard.stop()`.
  2. `guard.acquire('gateNode')`.
  3. Advance the clock 30 minutes.
  4. Observe: one lease warning and one "daemon is stopping" warning.
- **Severity:** Low.
- **Recommendation:** Intended or fix later. The window is only during close.

### GPGS-SB-7: The restore poll runs for up to 130 s after shutdown and keeps the process alive

- **Location:** `comfy-guard.ts:598-611`, `:626-628`.
- **Today:** The poll ends only on `running`, `error`, a new acquire or the deadline. After `manager.shutdown()` the state is `stopped`, so the loop keeps sleeping 500 ms (a timer that is not `unref`'d) until 130 s have passed. The guard's `stop()` does not end it.
- **Why wrong:** A daemon closed while a restore wait was pending cannot exit by draining its event loop for up to 130 s.
- **Reproduce:**
  1. Opt-in on, eligible M with a slow readiness.
  2. Acquire, then release.
  3. While the engine is starting, close the daemon.
  4. Observe: the process lingers until the deadline.
- **Severity:** Low.
- **Recommendation:** GPGS-C-103 removes the poll, and the deadline timer goes through the clock with `unref`. Whether `stop()` should also end the wait is GPGS-SF-5.

### GPGS-SB-8: The `/free` response body is never read

- **Location:** `comfy-guard.ts:677-692`.
- **Today:** The answer's status is read, but its body is neither consumed nor cancelled. The Node fetch (undici) keeps the connection busy until the body is garbage collected.
- **Why wrong:** Repeated loads (LLM and image alternation) can leave sockets to ComfyUI held open. This is a slow resource leak.
- **Reproduce:**
  1. Point the reverse gate at a local server that answers `/free` with a body.
  2. Run many pre-start checks.
  3. Observe the open sockets with `lsof` before garbage collection.
- **Severity:** Low.
- **Recommendation:** Fix later as tracked work. The HTTP port's result type (`{ ok, status }`) would need a `body` cancel. Out of this refactor.

## Spec feedback

Recorded in `SPEC-FEEDBACK.md` under "gpu-guard-split · web-typescript (planning)".

- **GPGS-SF-1:** Existing tests that build or inspect the guard outside the GPGS-C-102.6 list.
  - Recommendation: the test author moves every construction site onto one builder that builds today's or the split guard (section 5).
  - Recommendation: the test author rewrites `boot.services-wiring.test.ts:24-52` to observe behaviour (or retires it in favour of flow:gpgs-booted-reload), since it reads private fields that the split removes.
- **GPGS-SF-2:** GPGS-C-005.12 pins a key rule that differs from the reload rule (GPGS-SB-3). Recommendation: keep it for this refactor, and correct it in the next revision together with the fix.
- **GPGS-SF-3:** The lease environment cases (gg-016 to gg-021) on today's guard. Today the environment is read at module load. Recommendation: the characterisation test loads a fresh module per case. The split reads it at construction, which is otherwise not observable.
- **GPGS-SF-4:** The `/free` deadline (`timeout_ms`) is observable only by spying `AbortSignal.timeout`. Recommendation: accept that as the rig's way to record it, and the split keeps the same call.
- **GPGS-SF-5:** The restore wait does not end on a `stopped` engine or on the guard's `stop()`. Recommendation: also end it on the guard's `stop()` (no restore request after stop), and leave `stopped` as is.
- **GPGS-SF-6:** The file count of GPGS-C-102.1 ("five files"). Recommendation: allow a sixth, types-only `comfy-guard-ports.ts` if the composing guard with the port types and the gateway binding would pass 300 non-blank lines. The plan aims to stay at five.

## What was run

- `git merge --ff-only dexter/gpu-guard-split-web-typescript`: fast-forwarded to `157d0dcc`.
- `python3 -B /Users/manish/Documents/dexter/run_dexter.py gpu-guard-split --target web-typescript --full`: phase implementation, contract rev 5, 78 bound criteria.
- I linked the main checkout's `turbollm/node_modules` into the worktree (untracked) and ran the existing guard suites with `TURBOLLM_CORE_PATH` set to the core stub:
  - Command: `npx tsx --test --test-timeout=60000` on `comfy-guard.test.ts`, `comfy-guard.swap.test.ts`, `model-router.comfy-reload.test.ts`, the nine `media/test/gpu-*.test.ts` and `vectors-gpu-hold.test.ts`, and `boot.services-wiring.test.ts`.
  - Result: 145 tests, 145 pass, 0 fail, 0 skipped.
- `node -e` probes:
  - A listener added to an already aborted `AbortSignal` is not called (GPGS-SB-4).
  - `fetch` of a URL with no scheme throws `TypeError`. I then dropped that as a suspected bug, because `config.ts:1828` already refuses such an address.
- Not run: typecheck, lint, biome, rules (no code changed); the characterisation and engineering suites (not written yet).
