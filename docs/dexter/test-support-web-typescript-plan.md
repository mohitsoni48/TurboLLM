# Seam plan · test-support · web-typescript

- Feature: test-support, shared contract revision 5, target revision 2, phase implementation, 59 bound criteria (`TSUP-C-001.1` to `TSUP-C-044.2`).
- Branch: `dexter/test-support-web-typescript` at `157d0dcc` when this plan was written (based on `dexter/refactor-base`).
- `checks.md` names Base `db0ab087`. `git diff --stat db0ab087 157d0dcc -- turbollm` is empty, so every Base observation in `checks.md` holds on this branch's start. Only specs and documents differ.
- Mode: planning. No production code and no tests are written here. Every refactor below is a **proposal** that the owner accepts with this plan.

## 0. What was run for this plan

- `git merge --ff-only dexter/test-support-web-typescript` (fast-forward `cdc67d80..157d0dcc`).
- `run_dexter.py test-support --target web-typescript --full`.
- `turbollm/node_modules` and `turbollm/web/node_modules` linked from the main checkout (untracked).
- Web flake baseline at Base: `npx vitest run src/screens/ChatScreen.streaming.test.tsx src/lib/use-chat-session.test.tsx`, 3 runs, then 6 runs, then 8 runs (two at a time), plus 5 runs of the streaming file alone.
  - Result: 1 failed run in 22 runs of the pair, 0 of 5 alone.
  - The failing test was `ChatScreen — Escape while a reply is running > closing the Thread settings dialog with Escape does not stop the reply`. That test has **no fixed delay**. Its failure message was not captured (see TSUP-SB-2, TSUP-SF-1).
- Daemon flake baseline at Base: `TURBOLLM_CORE_PATH=<core stub> npx tsx --test --test-timeout=60000 --test-name-pattern="MGGL-C-043.2" src/media/gallery/test/import-archive.test.ts`, 7 runs.
  - Result: 7 of 7 pass.
  - Every run logs `ENOENT … gallery/imports/<id>.part`. The stopped daemon's import keeps running after the restarted daemon cleared the import folder (TSUP-SB-1). This is the race the flake comes from.
- A Node 26.13 probe of `node:sqlite`: `new DatabaseSync(path, { readOnly: true })` on a WAL database refuses `UPDATE` and `INSERT` with `ERR_SQLITE_ERROR attempt to write a readonly database`. It sees rows a second read-write connection commits afterwards.
- Nothing else was run: not the full suites, lint, the type checks or Playwright. This plan claims no criterion passes.

## 1. Assessment

The area is **weak**. It is test support written per sub-feature, and it copies itself:

- Six modules assemble daemon boot options by hand: `media-daemon.ts:106-117`, `forward-restart.ts:33-48`, `progress-restart.ts:47-66`, `gpu-rig.ts:377-399`, `store-access.ts:246-251` (`bootFromConfigDir`), `workflows/test/test-support/workflow-world.ts:173-187`. `capabilities-pair.ts:55` passes `boot: { media: … }`, which replaces the media seam whole.
- Three copies of "wait for the bind": `test-daemon.ts:75-81`, `forward-restart.ts:72-80`, `gpu-rig.ts` (`eventually`).
- Four condition-wait helpers with deadlines: `EventLog.waitFor`, `gpu-rig.ts eventually`, `jobs-capture.ts waitUntil`, `progress-jobs.ts:110`, `forward-wait.ts:8`. Three waits have no deadline at all.
- Two log captures (`jobs-capture.ts`, `nsfw/test/test-support/judge-log.ts`).
- Seven `fetch` stubs in `web/src/test/`, plus per-test fronts.
- Two fake media stores (`mgch-chat-daemon.ts media_items`, `mggl-gallery-daemon.ts items`).
- Private-field casts in `store-fixture.ts:279`, `nsfw/test/worker-order.test.ts:48` and `gallery/test/listing.test.ts:29`. The last is not in `checks.md`'s Base list, but TSUP-C-030.1 covers it.

New code goes behind the seams below. Every anti-pattern noticed and left alone is in `REFACTOR-PROPOSALS.md` (TSUP-RP-1 to TSUP-RP-8).

## 2. Who edits what

The gate makes test files (`*.test.ts`, `*.test.tsx`, `e2e/*.spec.ts`) read-only for the implementer. Helper modules under `test-support/` and `web/src/test/` (other than `setup.test.ts`) are test support, which the implementer writes. So the work splits:

- **Test author (test files):**
  - the characterisation tests;
  - the failing tests of each criterion;
  - every edit of an existing test file the criteria need: the ten fixed delays and the flaky Escape test (TSUP-C-011, TSUP-C-002), MGGL-C-043.2 with the import hold (TSUP-C-012), `storedVerdict` and `setUpdated` (TSUP-C-030), `revokeRemoteKeys` in `transfer.test.ts` (TSUP-C-032), the nsfw suites moving to `captureDaemonLog` (TSUP-C-034.6), dropping `withToaster` (TSUP-C-042.3), and retiring the route-table import tests (TSUP-C-044.1).
- **Implementer:** the test-support modules of section 4 and the two production changes of section 3.

TSUP-SF-2 asks the owner to confirm this split.

## 3. Production files (TSUP-C-001.6)

Only these four production files change:

| File | Change | Criterion |
|---|---|---|
| `turbollm/src/util/atomic-write.ts:10` | `data: string` becomes `data: string \| Uint8Array`. `writeFileSync` already takes both, so the body is unchanged. | TSUP-C-033 |
| `turbollm/web/src/App.tsx:366-371` | Adds `<Toaster />` (from `components/ui/sonner`) as a sibling of `<Shell>`, inside `TooltipProvider`. | TSUP-C-042 |
| `turbollm/web/src/main.tsx:8,33` | Removes the `Toaster` import and mount. | TSUP-C-042 |
| `turbollm/src/media/gallery/gallery-module.ts:20-25,60` and `turbollm/src/media/gallery/import/archive-import.ts:32-41,99-103` | The import hold. `GalleryBootOptions` gains `importHold?: ImportHold`. The module hands `boot?.importHold ?? NO_IMPORT_HOLD` to `ArchiveImports`. In `bring` the loop runs `await this.parts.hold.afterItem(brought.size)` after `brought.set(...)`. | TSUP-C-012 |

How the hold works:

- `interface ImportHold { afterItem(registered: number): Promise<void> }`.
- `NO_IMPORT_HOLD.afterItem = () => Promise.resolve()`. With no hold, the same statements run in the same order. The default adds one `await` of a resolved promise and no branch.
- `media-boot.ts` needs **no** change: it already passes `opts.media?.gallery` through as `boot` (`media-boot.ts:85`).

`turbollm/src/boot.ts` is not touched (vector `ps-003`).

## 4. Test-support seams (the entry points the tests drive)

Every seam is a real entry point: the booted daemon's HTTP surface, the real `bootDaemon`, the real `App`, the real gallery boot seam. No production class exists only for tests.

### 4.1 Deadlines: `turbollm/src/media/test/test-support/deadline.ts` (new; TSUP-C-010)

- `DEFAULT_WAIT_DEADLINE_MS = 15_000` (`value:tsup.wait.default_deadline_ms`).
- `untilDeadline<T>(settles: Promise<T>, what: string, progress: () => string, deadlineMs = DEFAULT_WAIT_DEADLINE_MS): Promise<T>`.
  - It rejects with `` `${what}: ${progress()} within ${deadlineMs} ms` ``, for example `test-backend: 1 of 2 accepted jobs within 500 ms`.
  - It clears its timer once settled, so the timer mock reports none pending.
- `class Signal`: `fire()`, and `wait(what, deadlineMs?)`. The timer starts only when someone waits, so an unawaited signal never rejects unhandled.
- Callers:
  - `test-backend.ts:139-143`: `waitForAccepted(count, deadlineMs = DEFAULT_WAIT_DEADLINE_MS)`. On the deadline the waiter is removed from `acceptWaiters`. The message reads `test-backend: <n> of <count> accepted jobs`.
  - `gpu-guard-double.ts:44-51`: `unloadBegun` becomes `Signal`-backed, `unloadBegun(deadlineMs?)`. `unloadEnds` becomes a hold with a deadline. Its rejection reads `the delayed unload was not finished by the test`, so a test that forgets `finishUnload()` fails instead of hanging.
    - Only lines 22-30, 44-51, 67 and 83 change. The test author changes `await g.unloadBegun` to `await g.unloadBegun()` in `gpu-gate-node.test.ts:61-84`.
    - See section 8 for the overlap with gpu-guard-split.
  - `progress-frames.ts:54,64-66`: `pulled` becomes `pulled(deadlineMs?)`.
  - `gpu-rig.ts:265-274`: `holdUnloads` gets the same hold deadline (TSUP-SF-3).
  - `gpu-rig.ts:257-262` `watchStarts` is an observation window, not a condition wait (TSUP-SF-3). It stays as it is, but its `delay(POLL_MS)` loop moves to `turn()` from the same file.
  - `eventually`, `waitUntil` and `EventLog.waitFor` keep their signatures and already reject with what they awaited.
- Web (`web/src/test/`): every hold that page code waits on gets a release-or-fail deadline: `mgch-composer-daemon.ts:168`, `mggl-gallery-daemon.ts:312` (moving into the transfer routes module) and `mgch-card-scene.ts:197`. The `FileReader` promises are not condition waits.

### 4.2 One boot seam: `turbollm/src/media/test/test-support/media-boot-seam.ts` (new; TSUP-C-020, TSUP-C-021)

```ts
import type { BootOptions } from '../../../boot'
import type { MediaBootOptions as DaemonMediaSeam } from '../../media-boot'   // production type, read only

/** The media seam: backends, clock, platform, workflows, workflowManifest, random, gallery, nsfw. */
export type MediaSeam = DaemonMediaSeam
/** Every other daemon boot option a test may set (gateway, autoLoad, ...). Leaving out `media` means a misplaced media
 *  key is an excess-property error. */
export type OtherBootOptions = Omit<Partial<BootOptions>, 'media' | 'store' | 'version'>
export interface BootSeam { media: MediaSeam; boot: OtherBootOptions }

/** The one builder: the inert test options, then `seam.boot`, then `media`. */
export function daemonBootOptions(store: ConfigStore, seam: BootSeam): BootOptions
/** Boots on `dataDir`'s config, waits for the bind, and returns a MediaDaemon that remembers `seam`. */
export function bootWithSeam(dataDir: string, seam: BootSeam): Promise<MediaDaemon>
export function mergeSeams(first: BootSeam, change?: Partial<{ media: Partial<MediaSeam>; boot: OtherBootOptions }>): BootSeam
```

`MediaDaemon` gains:

- `readonly seam: BootSeam`;
- an idempotent `stop()`. A second call returns the first promise and does not stop ticks or restore telemetry twice (TSUP-SB-3);
- `atStop(hook)`, used by the ingress patch (4.5).

All boot paths go through `bootWithSeam`:

- `bootMediaDaemon(opts)` writes the config as today, then calls it. `opts.boot` is typed `OtherBootOptions` (TSUP-C-021.1).
- `restartMediaDaemon(daemon, change?)` stops, then boots with `mergeSeams(daemon.seam, change)`. With no `change`, every seam of the first boot is kept: backends (the same instances), clock, platform, workflows, gallery, nsfw and other boot options (TSUP-C-020.2, TSUP-C-020.4).
  - The nsfw suites keep passing a new runtime as `change` (`nsfw/test/persistence.test.ts:56,65`, `setting.test.ts:114,118`).
- `bootOnDataDir(dataDir, seam)` and `rebootOnDataDir` (`progress-restart.ts`) delegate to it. `MediaSeam` in `forward-restart.ts` and `progress-restart.ts` becomes a re-export.
- `forward-pair.ts:111-113`: `restartForwarder()` calls `restartMediaDaemon(pair.forwarder)`, which keeps F's clock and nsfw seam (TSUP-C-020.3).
- `gpu-rig.ts:95-101,377-399`: the private `bootOnDataDir` copy goes. `reboot()` calls `restartMediaDaemon(this.daemon, { media: { backends: { test: backend } }, boot: { autoLoad: true } })`.
- `store-access.ts:246-268` (`bootFromConfigDir`), `workflow-world.ts:173-187` and `capabilities-pair.ts:55` (`boot: { media }` becomes `workflowManifest`) all use the builder.

How the tests drive it:

- TSUP-C-021.1: a daemon test under `src/media/test/` compiles source texts with `ts.createProgram`, using `tsconfig.json`'s options and a virtual file beside `media-daemon.ts`. Nothing deliberately wrong lives in the compiled sources.
- TSUP-C-020 and TSUP-C-021.2: `bootMediaDaemon` and `restartMediaDaemon`, then HTTP through `ContractClient`, the gallery's download address and `GET /api/v1/media-generation/status`.

### 4.3 GPU rig injection (TSUP-C-022)

- `gpu-stand-in.ts`: `StandInEngine` takes its script once, in `constructor(script = STAND_IN_SCRIPT)`, and writes `stand-in-engine.js` there. `control()` still writes only `control.json`.
- `api/test/test-support/held-engine.ts`: `ProbeEngine extends StandInEngine` with `super(PROBE_SCRIPT)`. The second write at `:109` goes (TSUP-C-022.3).
- `gpu-rig.ts` `GpuRigOptions` gains:
  - `engine?: StandInEngine` (default `new StandInEngine()`);
  - `boot?: OtherBootOptions`;
  - `backend?: 'test' | 'comfyui'`, because HeldRig selects ComfyUI with no address, which `comfyUrl` cannot express;
  - `autoSwap?: boolean`;
  - `modelProfile?: Record<string, unknown>`.
- **Library mock for two rigs at once.** `mockLibrary` now mocks `Scanner.prototype` per test, so a second rig would show its models to the first rig's daemon. The plan:
  - mock the prototype once per test, answering from `Map<Scanner, ModelEntry[]>`, keyed by `daemon.deps.scanner` after boot;
  - answer an instance not yet registered (the boot scan of the rig being booted) with the models of the rig whose boot is in progress (rigs boot one after another);
  - read no private `Scanner` field (TSUP-C-030.1).
- `held-rig.ts`: `HeldRig.boot` calls `GpuRig.boot(t, { engine: new ProbeEngine(), boot: opts.gateway ? { gateway: opts.gateway } : {}, … })` and keeps its own methods. `configureEngine` and `mockLibrary` are deleted from it (TSUP-C-022.4).
- The parent's process-wide `Manager.anyStarting()` (`settleStarts`) sees both rigs. The TSUP-C-022.3 test must not rely on `settleStarts` while two rigs run. This is noted for the test author.

### 4.4 Storage probe: `turbollm/src/media/test/test-support/storage-probe.ts` (new; TSUP-C-030), shared with media-store-integrity

```ts
export class StorageProbe {
  /** Opens `<dataDir>/turbollm.db` with `{ readOnly: true }`; the caller closes it (t.after). */
  static open(dataDir: string): StorageProbe
  static of(t: TestContext, daemon: { dataDir: string }): StorageProbe          // open + t.after(close)
  row<T>(sql: string, ...params: SQLInputValue[]): T | undefined
  rows<T>(sql: string, ...params: SQLInputValue[]): T[]
  columns(table: string): string[]                                            // PRAGMA table_info
  mediaItem(id: string): Record<string, unknown> | undefined
  /** media-store-integrity's record snapshot: id, deleted_at and, where the column exists, visible (else true). */
  mediaRecords(): { id: string; deletedAt: string | null; visible: boolean }[]
  /** Records plus the files in <data>/media (no .tmp, no workflows) and the names in <data>/media/.tmp. */
  storeSnapshot(): { records: …; files: string[]; temp: string[] }
  close(): void
}
/** Seeding a STOPPED daemon's data folder (nsfw pre-feature-store.ts). Read-write; refuses while the folder's
 *  daemon.pid names this process. */
export function editStoppedStore(dataDir: string, edit: (db: DatabaseSync) => void): void
```

- This is the only test module that opens `turbollm.db` (TSUP-C-030.2).
- `nsfw/test/test-support/pre-feature-store.ts:43` moves to `editStoppedStore` (TSUP-SF-4).
- The stored-time writes of `store-fixture.ts:253,274,278-280` (`rawDb`) and `gallery/test/listing.test.ts:28-31` use the public `daemon.deps.db.handle` (`chat/db.ts:722`). These are writes, not probes. `rawDb` is deleted.
- `worker-order.test.ts:46-50` `storedVerdict` becomes `StorageProbe.of(t, daemon).row(...)` (test author).
- `storedFiles` and `tempFiles` stay exported from `store-fixture.ts` and delegate to the probe's file listing, so existing imports keep working.
- TSUP-C-030.3 drives: a test-backend job through `ContractClient`, the probe's read, `UPDATE` and `INSERT` through `probe.row`/`rows` (refused), then `GET /api/v1/media/:id`.

### 4.5 Remote ingress: `store-access.ts` (TSUP-C-031, TSUP-C-032)

- A module-private `WeakMap<Deps, IngressPatch>`. The first `IngressCaller.open`/`forToken` on a daemon records `deps.remote` and installs the patch, once. Later callers reuse it. `close()` only marks the caller closed.
- The patch is restored once, at teardown. `MediaDaemon.stop()` runs its `atStop` hooks before `close()`.
- A caller on a daemon not built by `bootWithSeam` (a `Pick<TestDaemon, 'deps' | 'app'>`) must call the exported `restoreRemoteIngress(daemon)` in its teardown. Today every caller's daemon comes from the builder.
- `forToken` also records `c.remoteAccess.provider` and restores it with the patch (TSUP-SB-4).
- `revoke()`: finds this caller's key by `hashKey(token)` in `deps.store.snapshot().apiKeys`, then calls the real `DELETE /api/v1/keys/:id` as the owner on loopback (`api/keys-connect-routes.ts:75`). Only that key goes (TSUP-C-032).
- `jobs-api.ts:261`, `held-rig.ts:83` and `chat-media-rig.ts` keep calling `close()`. The order no longer matters.

### 4.6 Atomic writer bytes (TSUP-C-033)

- `nsfw/test/test-support/fake-classifier.ts` writes the fake model with `writeFileAtomicSync(path, bytes)`. The manifest's `sha256` is computed from the same bytes.

### 4.7 One log capture: `jobs-capture.ts` (TSUP-C-034)

- `captureDaemonLog()` wraps only `process.stdout.write` and `process.stderr.write`. The console writes through them, as `judge-log.ts` relies on, so each console call is one entry.
- Each write is one entry `{ stream, text, at }`: `text` is the chunk as UTF-8 without one trailing `\n` (vectors lc-001 to lc-007), and `at` is `Date.now()` taken inside the wrapper.
- `lines` stays as the list of entry texts, so existing `.lines` users keep working. `restore()` puts back the very functions recorded.
- `judge-log.ts` is deleted.
  - Its `verdictLines`, `verdictLinesOf` and `judgingLines` become functions over `LogCapture['entries']` in `nsfw/test/test-support/nsfw-judges.ts`.
  - `worker-log.ts` takes `LogCapture`.
  - The test author moves `judging.test.ts`, `forwarding.test.ts`, `persistence.test.ts` and `worker-order.test.ts` onto them.
  - The production `nsfw/judge-log.ts` (different folder) is untouched.

### 4.8 Import hold for MGGL-C-043.2 (TSUP-C-012): `gallery/test/test-support/import-gate.ts` (new)

- `class ImportGate implements ImportHold`, passed as `bootMediaDaemon({ gallery: { importHold: gate } })`, so the seam is kept on restart:
  - `reached(deadlineMs?)` resolves when `afterItem(1)` is called.
  - `release()` lets item 1 go on.
  - `holdLaterItemsUntil(promise)` keeps items 2 and later waiting until the given promise settles.
- The order the test records is section 6.3.

### 4.9 Web fake daemon: one route table, `turbollm/web/src/test/fake-daemon-table.ts` (new; TSUP-C-040)

- `fakeDaemonTable()` returns the test's table. It is created on first use and stubs `fetch` once.
  - `setup.ts` resets it `afterEach` (uninstall: `vi.unstubAllGlobals`, close streams).
  - It is the only `stubGlobal('fetch')` in `web/src/test` and `web/src/media` (inspect:tsup-fetch-replaced-once).
- `table.route(layer, handler)`.
  - `handler(request, next) => Promise<Response | null>`.
  - `layer` is one of `'test' | 'composer' | 'cards' | 'gallery' | 'chat' | 'generation'`.
  - Precedence is fixed by layer, never by install order. It is today's wrap order with per-test routes on top, so a front added first or last takes effect (TSUP-C-040.2).
  - Middleware (gallery `statusExtra`/`extraModels`, card `fork` copy) calls `next()`.
- `table.hold(match)` returns `release()`. Its deadline is the same as in 4.1. `blur-surfaces.test.tsx holdStatus` moves to it (test author).
- `table.requests` is the one request log. Every request the table receives is recorded once, at entry, with method, href, path and parsed body, including `/api/v1/status` (TSUP-C-040.3, TSUP-C-040.4).
  - The existing per-layer `requests` (`daemon.requests`, `chat.media.requests`, `galleryRequests`, card `routes.requests`) become read-only **views** that filter the one log as each does today (TSUP-SF-5).
- `installFakeDaemon`, `installChatDaemon`, `installGalleryDaemon`, `installCardRoutes`, `serveComposerRoutes`, `installWorkflowDaemon` and the downloads front of `mgwf-ui-downloads.ts` keep their names and arguments. They register on the table.

### 4.10 One media store (TSUP-C-041) and the gallery split (TSUP-C-043)

- `web/src/test/mggl-gallery-store.ts`: `GalleryItemStore`, the only fake item collection. It registers no route. The table owns one per test.
- `web/src/test/mggl-gallery-routes.ts`: listing, chats, item and file routes, including the only `GET /api/v1/media/:id`. It is registered (once per table) by both `installGalleryDaemon` and `installChatDaemon`.
- `web/src/test/mggl-transfer-routes.ts`: addresses, export plans, import queue and its hold.
- `web/src/test/fake-xhr.ts`: `fakeXhrClass`. It holds no collection and no route.
- `web/src/test/mggl-gallery-daemon.ts` keeps `installGalleryDaemon(...)` with the same parameters and only wires the four (TSUP-C-043.1).
- `mgch-chat-daemon.ts`: `media_items` goes. Chat seeding writes items into the gallery store.
- `mggl-scenes.ts:73` `chatWithMedia` and `mgnb-scene.ts:122` `chatWithResults` take the job ID from the seeded item's record (`record.job_id`), setting it on the record when the item is new (TSUP-C-041.2).

### 4.11 Toast host (TSUP-C-042)

- Production: section 3.
- Test author:
  - the characterisation (MGNB-C-002.4 with the test's own host, at Base);
  - `blur-setting.test.tsx:102-108` without `withToaster`;
  - `web/e2e/toast-host.spec.ts` on `playwright.config.ts` (the real `main.tsx`): count `section[aria-label^="Notifications"]` on chat and on Settings, intercept `PATCH /api/v1/settings` with the MGNB-C-002.4 refusal, and count toasts.

### 4.12 Chat import over HTTP (TSUP-C-044)

- Test author only:
  - first extend `src/chat/chat-import-routes.characterisation.test.ts` (booted `bootTestDaemon`, real `POST /api/v1/conversations/import`) with every answer listed in inspect:tsup-chat-import-over-http;
  - then, in a later commit, delete `chat-import.test.ts:433-508` (the `registerChatRoutes` part; the pure-function tests stay) and `chat-routes.import-files.test.ts`.

## 5. Order (characterisation first)

Each characterisation test is committed alone, in a test-only commit, before the commit that changes what it guards (TSUP-C-001.3).

1. **Test author, commit C (characterisation only):**
   - `src/util/atomic-write.characterisation.test.ts` (texts, multi-byte, overwrite, mode 0o600);
   - `src/media/gallery/test/import-unheld.characterisation.test.ts` (`export-three`, with and without media; answer, chat, items, temp folder, one log line);
   - `src/media/test/store-access.characterisation.test.ts` (closing a caller keeps its key);
   - `web/src/media/nsfw/blur-setting.characterisation.test.tsx` (the refusal with the test's own host);
   - the extended `chat-import-routes.characterisation.test.ts`.
   - Each must pass at that commit.
2. **Test author, commit T (failing tests):** the new flows of section 4, and the edits of existing test files listed in section 2. The retirement of the route-table import tests lands here, after commit C.
3. **Implementer, in this order, the full suites after each step:**
   1. `deadline.ts` and the waits of 4.1.
   2. The boot seam (4.2). It touches the most callers, and everything later boots through it.
   3. The GPU rig (4.3).
   4. The storage probe (4.4).
   5. Ingress (4.5).
   6. Atomic bytes (production) and the fake model (4.6).
   7. The log capture, and deleting `judge-log.ts` (4.7).
   8. The import hold (production) and `ImportGate` (4.8).
   9. The web table (4.9), then the store and split (4.10).
   10. The toast host (production, 4.11).
4. Repeat runner: 20 runs per flaky series (section 6) before hand-over.

## 6. Making each flaky test deterministic

### 6.1 `web/src/screens/ChatScreen.streaming.test.tsx` (TSUP-C-002.1, TSUP-C-011.1)

- `steppedStream` (lines 260-277):
  - `push(e)` waits until the generator has resumed past the `yield` of `e`. A counter is bumped after each `yield` returns, and `waitFor` watches it. That means the screen has taken `e` and asked for the next one.
  - `end()` waits for a `finished` flag set in the generator's `finally`.
  - No `setTimeout`.
- `heldRefusal().release` (line 393): `act(async () => { open(); await waitFor(() => expect(<the refusal's rendered effect>)) })`. The effect is the one the following assertion reads (the put-back composer text).
- Line 432: wait for the error's rendered effect (`engine crashed` notice or the live view ending), then assert the composer is empty. The assertion runs later than at Base, never earlier.
- Lines 647 and 677 (`refuse(); setTimeout 0` followed by negative assertions):
  - assert after a later **positive** effect that can only follow the handled refusal;
  - or await the rejected `refused` promise the screen itself awaits.
  - If neither gives an observable point, the test author raises it (TSUP-SF-1).
- Line 732: `await waitFor(() => expect(toastError).toHaveBeenCalledWith(...))`.
- The Escape-dialog test (lines 314-325), which failed once in 22 runs: capture the failure first with the repeat runner, then decide.
  - If it is the 1 s default `waitFor`/`findBy` deadline under the parallel pool, pass an explicit deadline. That is a deterministic wait with a deadline.
  - If it is product behaviour (Escape reaching the stop handler), it is TSUP-SB-2 and goes to the owner.

### 6.2 `web/src/lib/use-chat-session.test.tsx` (TSUP-C-002.2, TSUP-C-011.2)

- The session holds a burst's notifications with `setTimeout(…, 0)` (`chat-session.ts:164-172`). The three delays (lines 32, 56, 82) are replaced by a **controlled clock**:
  - `vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })` in those tests;
  - `await act(() => vi.runOnlyPendingTimersAsync())` where the delay was.
- In line 82's test (outside `act`), the render count is read after the pending timers ran. That is the same point as at Base, or later.
- Every Base assertion stays.

### 6.3 MGGL-C-043.2 (`src/media/gallery/test/import-archive.test.ts:219-241`; TSUP-C-002.3, TSUP-C-012.1)

Today `restartMediaDaemon(first)` runs as soon as `media.added` arrives, and nothing stops the import. The import may already have finished, or it runs on after the stop into the restarted daemon's folder (TSUP-SB-1). The new order:

1. Boot with `gallery: { importHold: gate }`. Start the import. `await gate.reached()` (deadline). Record `hold reached`.
2. Assert the import's answer has not settled (control). `const stopping = first.stop()`. Record `stop begun`.
3. `gate.holdLaterItemsUntil(stopping)`, then `gate.release()`. Record `hold released`.
   - Item 1 goes on. Item 2 cannot start until the store is closed, so the import can never write its chat before the stop. This removes the second race (import finishing before `db.close()`).
4. `await pending` (deadline). In process it settles with the connection error from `closeAllConnections`. Record `answer settled`. `await stopping`.
5. Wait until the stopped daemon's import has ended: `waitUntil(() => importTempFiles(first).length === 0, …)`.
   - The import's last statement removes its upload from that folder (`archive-import.ts:57`).
   - Item 2 fails on the closed store before it registers anything.
6. `restartMediaDaemon(first)`. The stop is idempotent (4.2) and the test backend is kept. Run the Base assertions unchanged.

The record reads `hold reached, stop begun, hold released, answer settled` in every run. TSUP-SF-6 asks the owner to accept the second gate.

## 7. Test IDs

This feature adds no UI and no test IDs. The end-to-end test counts sonner's notification region by its ARIA label, which the library sets.

## 8. Overlaps with parallel features

**gpu-guard-split** (`gpu-guard-double.ts`, test-author edits on both sides):

- GPGS changes the construction at `:82` and adds `onStateChange` to the manager double (`:59-73`).
- TSUP changes `:22-30` (the `SlowUnloadGuard` type), `:44-51` (the two promises become a `Signal` and a hold), `:67` (`await unloadEnds` becomes `await unloadEnds.wait()`) and `:83` (the return).
- The hunks are adjacent but do not overlap except `:67`, which sits inside the double GPGS edits. Whoever merges second rebases it by hand.
- No other shared file. TSUP does not touch `boot.ts`, `engines/`, `gateway/`, or `src/test-support/stand-in-engine.ts`.

**media-store-integrity** (MSTI plan §3, §9):

- **Storage probe.**
  - MSTI's plan reads `SELECT id, deleted_at, visible FROM media_items` through `deps.db.handle`. TSUP-C-030.2 forbids reads through the daemon's own handle in the media suites.
  - `StorageProbe.mediaRecords()` and `storeSnapshot()` (4.4) are built for MSTI's `msti_store_judge` input, including the `PRAGMA table_info` fallback when `visible` is missing at Base. MSTI should read through them.
  - MSTI's fault injector wraps `deps.db.handle.prepare` to fail **writes**. That is not a stored-row read, so TSUP-C-030.2 does not forbid it. It should live in its own `store-faults.ts`, as MSTI plans.
  - Recommendation: land TSUP's `storage-probe.ts` first, or let MSTI's test author create it with exactly the 4.4 interface. Whoever lands second adds methods, never a second module.
- **`archive-import.ts`.** TSUP adds the hold in `bring` (`:32-41` parts, `:99-103` loop). MSTI changes the delete call in `undo` (`:139-145`). The hunks are separate. Both features count `archive-import.ts` as an allowed production file only for their own change.
- **`media-daemon.ts`.** TSUP retypes `boot` and builds through `media-boot-seam.ts`. MSTI only calls `bootMediaDaemon`. If MSTI needs a boot option, it uses the typed `boot`, never `boot: { media }`.
- **`store-fixture.ts`.** TSUP deletes `rawDb`, moves the stored-time writes to `deps.db.handle`, and makes `storedFiles`/`tempFiles` delegate. MSTI reuses `storedFiles` and `runOrphanSweep` unchanged. No conflict beyond the import line.
- **`store-access.ts`.** TSUP changes how `IngressCaller` patches and adds `revoke()`. MSTI's remote-credential checks call `open` and `close` only. Their behaviour is kept, except that the ingress is restored at daemon stop rather than per caller.

**Recommendation:** merge test-support's helper changes (sections 4.2, 4.4, 4.5) before MSTI's test author starts on the characterisation suite, or have MSTI build against the interfaces above and rebase.

## Suspected bugs

Swept: the stop and restart path of `boot.ts close()`, `archive-import.ts`, `entry-import.ts`, `media-store.ts register`, `gallery-module.ts`, `media-boot.ts`, `atomic-write.ts`, `main.tsx`/`App.tsx`, `chat-session.ts` notify, every test-support module named in sections 4 and 6, and the two flaky web files. Each entry is behaviour at `157d0dcc`. None is fixed by this plan.

### TSUP-SB-1: A daemon stop leaves a running archive import going; it continues after the next daemon has booted on the same data folder

- **Location:** `turbollm/src/boot.ts:1284-1320` (`close()` stops the media module but neither aborts nor awaits an import); `turbollm/src/media/gallery/import/archive-import.ts:51-59,90-109` (no stop signal); `archive-import.ts:70-71` (the next boot clears the import folder).
- **Today:** a stop drops the import's connection, but its handler keeps running. The restarted daemon removes the import folder's files. The old import then fails on its own upload (`ENOENT … gallery/imports/<id>.part`). Or, while the old store is still open, it can go on registering items and writing extracted entries into a folder the new daemon already cleaned.
- **Why wrong:** in process (the restart keeper of `cli.ts`) the old import writes into the new daemon's data folder after its boot recovery ran. Temporary files can be left until the next boot, the log shows an unhandled error, and MGGL-C-043's "nothing left behind" holds only because a later sweep runs.
- **Reproduce:** run `MGGL-C-043.2` at Base (`tsx --test --test-name-pattern="MGGL-C-043.2" src/media/gallery/test/import-archive.test.ts`). Every run, 7 of 7, logs the `ENOENT` error after the second boot.
- **Severity:** low (desktop in-process restart; cleaned at the following boot).
- **Recommendation:** fix later as tracked work (an abort signal from `close()` into `ArchiveImports`, awaited before the store closes). It is outside TSUP's production scope. The test is made deterministic around it (section 6.3).

### TSUP-SB-2: "closing the Thread settings dialog with Escape does not stop the reply" failed once in 22 runs

- **Location:** `turbollm/web/src/screens/ChatScreen.streaming.test.tsx:314-325`, and the screen's Escape handling in `web/src/screens/ChatScreen.tsx` (a global Escape stops the reply; the dialog is expected to consume its own Escape, as the test states).
- **Today:** under two vitest processes at once, 1 of 22 runs failed this test. The message was not captured. Either the dialog had not closed within `waitFor`'s 1 s default, or `stopSpy` was called (Escape reached the stop handler).
- **Why wrong:** if it is the second case, a user pressing Escape to close a dialog sometimes stops a running reply. If it is the first, it is a test deadline, not a bug.
- **Reproduce:** run the pair `npx vitest run src/screens/ChatScreen.streaming.test.tsx src/lib/use-chat-session.test.tsx` repeatedly, two at a time, and keep the failing output.
- **Severity:** unknown until the message is captured. Medium if Escape stops the reply.
- **Recommendation:** have the test author capture the failure in the 20-run control series at Base before changing the test. If it is product behaviour, the owner decides (a new criterion with a failing test first).

### TSUP-SB-3: Stopping a test daemon twice restores the telemetry switch while another test daemon runs

- **Location:** `turbollm/src/test-support/test-daemon.ts:58-63,67-72`.
- **Today:** `stop()` calls `daemon.close()`, which is idempotent, but `restoreTelemetryEnv()` decrements the running count on every call.
- **Why wrong:** with two daemons running (a link pair), a second `stop()` of the first daemon brings the count to 0. `TURBOLLM_TELEMETRY` is restored (deleted) while the other daemon still runs, so its telemetry is no longer forced off.
- **Reproduce:** `bootTestDaemon()` twice, then `await a.stop(); await a.stop()`, then read `process.env.TURBOLLM_TELEMETRY`. It is unset while `b` runs.
- **Severity:** low (test-only; a test could send telemetry).
- **Recommendation:** fix now inside TSUP (test support, 4.2 makes `MediaDaemon.stop` idempotent). `test-daemon.ts` itself is outside `src/media/`, so a one-line guard there needs the owner's yes.

### TSUP-SB-4: Opening a remote-access caller changes the daemon's saved remote-access provider and never restores it

- **Location:** `turbollm/src/media/test/test-support/store-access.ts:45-47` (`forToken`: `c.remoteAccess.provider = 'cloudflare-quick'`).
- **Today:** the provider is written to `config.json` and stays after `close()`.
- **Why wrong:** a later restart on the same data folder (`restartMediaDaemon`) boots with a remote-access provider configured that the test never chose. Any boot path that acts on the configured provider can then try to reach the tunnel provider.
- **Reproduce:** `IngressCaller.open(daemon, [...]).close()`, then read `daemon.deps.store.snapshot().remoteAccess.provider` (`cloudflare-quick`), or `restartMediaDaemon(daemon)` and read the same.
- **Severity:** low (test only).
- **Recommendation:** fix now with TSUP-C-031: the patch records and restores the provider together with `deps.remote` (4.5).

Also seen and already filed: `archive-import.ts:71` `void rm(…)` at boot is MSTI-SB-7. It is not repeated here.

## Spec feedback (filed in SPEC-FEEDBACK.md)

TSUP-SF-1 to TSUP-SF-6, each with a recommendation:

- SF-1: the flake outside the ten delays.
- SF-2: who edits existing test files.
- SF-3: holds and observation windows under TSUP-C-010.4.
- SF-4: the offline seeding of `pre-feature-store.ts` under TSUP-C-030.2.
- SF-5: per-layer request views under TSUP-C-040.4.
- SF-6: the second gate in MGGL-C-043.2.
