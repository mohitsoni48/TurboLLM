# Seam plan · media-store-integrity · web-typescript

- Feature: media-store-integrity, shared contract revision 5, target revision 2, phase implementation, 48 bound criteria (`MSTI-C-001.1` to `MSTI-C-006.6`).
- Branch: `dexter/media-store-integrity-web-typescript`, at `157d0dcc` when this plan was written. This is the **build-branch base** that the characterisation suite records as `base:`.
- Mode: planning. No production code or tests are written here. Every refactor below is a **proposal** that the owner accepts with this plan.

What was run for this plan:

- `git merge --ff-only dexter/media-store-integrity-web-typescript`.
- `run_dexter.py media-store-integrity --target web-typescript --full`.
- A baseline subset: `npx tsx --test src/media/test/store-*.test.ts src/media/api/test/videos-*.test.ts src/media/gallery/test/transfer.test.ts src/media/gallery/test/delete.test.ts`, with `TURBOLLM_CORE_PATH` set to the core stub. Result: 78 tests, 78 pass, 0 fail.
- A Node 26 probe: patching `require('fs/promises').rename` and then calling `module.syncBuiltinESMExports()` is seen by an ES module that imported `{ rename } from 'node:fs/promises'` beforehand. The fault injector below relies on this.

Nothing else was run: not the full suite, lint, typecheck or the Playwright suite. This plan claims no criterion passes.

## 1. Assessment

The area is **weak**:

- `store/media-store.ts` is 332 lines, over the 300-line cap. It holds registration, staging, content checks, storing, deleting, listing, the summary and the orphan sweep.
- The file is moved into place before its record commits (RP-11, the bug of MSTI-C-002).
- There are three serve copies (`media-routes.ts`, `media-transfer-routes.ts`, `video-endpoints.ts`) and two delete methods (`delete`, `deleteNow`).
- The API's visibility rule is outside `domain/access.ts` (`videos.ts:83`, `api/domain/video-list.ts`).
- `MediaModule`'s constructor reads `this.queue` and `local` before they are assigned (MGAP-RP-9).

New code goes into small parts behind the existing `MediaStore` facade. Weak code that this target does not need stays as it is and is recorded in `REFACTOR-PROPOSALS.md` (section "media-store-integrity").

## 2. Entry points the tests drive (real, already shipped)

Every check drives the booted daemon. Daemon tests use `bootMediaDaemon` and `rebootOnDataDir` and call the routes in process. The browser checks use Playwright against a booted daemon. No new screen, route or class is invented for tests.

| Surface | Entry point (file) | Criteria |
|---|---|---|
| Registration | `POST /api/v1/media` (`media/http/media-routes.ts` → `MediaStore.register`) | 001.5, 002.1-.3, .6, .7, .9-.12 |
| Job output store | `POST /api/v1/media/jobs` submit → `JobRunner.save` → `MediaStore.storeOutputs` (`queue/job-runner.ts:84`) | 001.3, 001.5, 002.4, .5, .8, .10, .11 |
| Media read / file / list / summary / delete | `GET /api/v1/media/:id`, `/:id/file`, `GET /api/v1/media`, `/summary`, `DELETE /api/v1/media/:id` (`media-routes.ts`) | 002.*, 003.1, 003.5, 004.1, .2, .12, 006.4 |
| Gallery transfer | `POST /api/v1/media/:id/address`, `GET /api/v1/media-transfer/:token` (`gallery/transfer/media-transfer-routes.ts`) | 004.3-.8, .12, .13, 005.1, .2 |
| API videos | `POST/GET/DELETE /v1/videos[/:id[/content]]` (`api/http/video-endpoints.ts` → `api/videos.ts`) | 003.2-.7, 004.9-.11, .13, 006.1-.6 |
| Chat delete / retention | `DELETE /api/v1/conversations/:id`, the retention sweep through `store-fixture.ts` (`MediaReferences.messagesDeleted` → `MediaStore.afterChatWrite`) | 003.9 |
| Chat import | `POST` chat import with `import-bomb-lying.turbollm-chat.zip` (`gallery/import/archive-import.ts` `abandon` → `undo`) | 003.8 |
| Event channel | `media.added` / `media.deleted` through `EventLog.subscribe` | 002.2, .11, 003.4, .8, .9 |
| Boot recovery | `bootMedia` → `MediaModule.recover()` → `ArchiveImports.recover()` → `Videos.completeInterruptedDeletes()` (`media/media-boot.ts:76-90`) | 002.6-.8, .12, 003.7 |
| Orphan sweep on demand | `deps.media.store.sweepOrphans(graceMs)` through `AttachmentJanitor` (existing `store-fixture.ts:223`) | 002.9, 003.1, .3, .9 |
| Chat result (browser) | `GenerationResult.tsx` elements `mgch.result.video` and `mgch.result.image` | 005.1-.3, MGCH-C-037.* |
| Gallery viewer (browser) | the gallery IDs from `specs/media-generation/gallery/validation/test-ids.json`: `mggl.viewer.media`, `mggl.viewer.play`, `mggl.viewer.seek`, `mggl.viewer.download`, `mggl.viewer.delete`, `mggl.delete.confirm`, `mggl.viewer.deleted` | MGGL-C-006.2, 008.6, 020.1, 020.4 (characterisation) |

**Test IDs.** This feature adds none. It reads `mgch.result.video` and `mgch.result.image` (from `specs/media-store-integrity/validation/test-ids.json`) and the gallery IDs above for the pinned gallery criteria (MSTI-SF-6).

## 3. Harness the checks need (test author; test files only, no production seam)

1. **Fault injector**: `turbollm/src/media/test/test-support/store-faults.ts` (new).
   - **File calls.** It wraps `fs.promises.rename`, `link`, `copyFile` and `cp` from `createRequire(import.meta.url)('fs/promises')`, then calls `syncBuiltinESMExports()`. This reaches `media-files.ts`'s `import { rename } from 'node:fs/promises'` on base and after the refactor.
     - It counts only calls whose destination is `<daemon.dataDir>/media/<uuid>`. It is scoped to one daemon's data folder, so a daemon started from a crash image in the same process is not affected.
     - It supports `fail: move` (rejects with an `EIO` error), `hold: before_move | after_move` (awaits a test-released gate before or after running the real call), and `delay_moves_ms`.
     - It logs `{time, call, mediaId, outcome}`.
     - It restores the originals and calls `syncBuiltinESMExports()` again on `disarm()`. `disarm()` also releases every held call, so a stopped original never hangs.
   - **Record writes.** It wraps `daemon.deps.db.handle.prepare`, a public getter (`chat/db.ts:722`). The statement it returns has a `run` that counts statements writing `media_items` (`/^\s*(INSERT|UPDATE|DELETE)\b[\s\S]*\bmedia_items\b/i`, plus an optional `match`, for example `SET deleted_at` for "mark deleted"). On the Nth such statement it throws an `SQLITE_IOERR`-shaped error. Because `MediaRepository` keeps the same `SqlDb` object, the wrap reaches it on base and after the split. Statements are prepared on every call today (`media-repository.ts`), so wrapping `prepare` catches every one.
   - It needs no production change. That is required, because MSTI-C-003.7 is a characterisation check that must pass on base. It adds no route and no boot option, which keeps test-support's "one boot seam" rule (TSUP-C-020).
2. **Crash image**: the existing `crashImageOf(dataDir)` and `rebootOnDataDir` (`media/test/test-support/progress-restart.ts`), reused unchanged. Order: take the image while a hold is in force, `disarm` the injector, stop the original without reading its result, then start a daemon from the image.
3. **Storage probe and store snapshot**: the files in `<data>/media` (excluding `.tmp` and `workflows`) and the names in `.tmp` (`storedFiles` in `store-fixture.ts`). Records are read with `SELECT id, deleted_at, visible FROM media_items` through `deps.db.handle`. On base, where `visible` does not exist, the probe reads `PRAGMA table_info` and treats every row as visible. The snapshot feeds `msti_store_judge` (`tools/reference/msti_store_judge.py` vectors `sj-001` to `sj-025`). Coordinate with test-support's shared `storage-probe.ts` (TSUP-C-030, §9).
4. **Orphan sweep on demand**: `runOrphanSweep(daemon, graceMs)` from `store-fixture.ts`, unchanged.
5. **Fixtures**: run `python3 -B tools/reference/msti_fixtures.py` for `image-4096.png` and `video-small.webm`, and `--large <dir>` for `image-8mib-1..6.png` and `video-seek.mp4` (needs ffmpeg on the host; MSTI-SF-7). `video-1gib.mp4` comes from `mggl_fixtures.py --large`.
6. **Browser launcher for MSTI-C-005 and the pinned MGCH/MGGL criteria**:
   - New test-only files: `turbollm/web/e2e/msti/daemon-launch.ts` and a Playwright config `turbollm/web/playwright.msti.config.ts`.
   - The launcher boots a test daemon with the comfy-stub on a free port, using `TURBOLLM_CORE_PATH` on machines without a native core. It then starts Vite programmatically with `createServer({ configFile: 'vite.config.ts', server: { proxy: { '/api': …, '/v1': … } } })`, so the dev proxy points at that daemon without editing `vite.config.ts`, which is hard-coded to :6996.
   - Net-capture is Playwright's `page.on('request')`. The page memory probe is CDP `Performance.getMetrics`.
7. **Memory probe for MSTI-C-004.13**: the gallery's existing memory probe, used in a `*.measure.ts` file like `api/test/images-long-hold.measure.ts`.

## 4. Test files and order (characterisation first)

**Commit 1: the characterisation suite only.** Its header carries `base: 157d0dcc…` and `pinned: <this commit>`. It is test files plus test-support only, so inspect:msti-characterisation-first passes. Proposed files:

| File | Criteria named in test names |
|---|---|
| `src/media/test/characterisation/msti-char-store.test.ts` | MGEN-C-050.1-.4, 051.1, .2, 052.1, 055.1-.3, 056.1, 057.1-.4, .6, 058.1, .2, 060.4, 071.1 |
| `src/media/test/characterisation/msti-char-delete.test.ts` | MGEN-C-053.1-.4, .6, 054.1-.3, MSTI-C-003.1, .3, .5, .7, .8, .9 |
| `src/media/test/characterisation/msti-char-serve.test.ts` | MSTI-C-004.1-.8, .11, .12, MGAP-C-042.1-.3 |
| `src/media/test/characterisation/msti-char-api.test.ts` | MGAP-C-044.1-.4, 046.1-.4, MSTI-C-006.4, .5 |
| `web/e2e/msti/msti-char-chat.spec.ts` | MGCH-C-037.1-.4, MSTI-C-005.1-.3 |
| `web/e2e/msti/msti-char-gallery.spec.ts` | MGGL-C-006.2, 008.6, 020.1, 020.4 |
| `src/media/test/characterisation/msti-char-memory.measure.ts` | MGGL-C-020.5 |

The test author runs them on `157d0dcc` and records the run. A failure means the suite is wrong, not the code. The negative control in inspect:msti-characterisation-first removes `x-content-type-options` in a scratch change that is never committed.

**Commit 2: failing tests for the non-characterisation criteria**:

- `src/media/test/integrity/msti-store-faults.test.ts`: 002.1-.5, .9-.11
- `msti-store-restart.test.ts`: 002.6-.8, .12
- `msti-module.test.ts`: 001.3, 001.5
- `msti-store-lengths.test.ts`: 001.4. It counts lines under `src/media/store/`; on base it must report `media-store.ts` over the limit.
- `msti-api-delete.test.ts`: 003.2, .4, .6
- `msti-api-content.test.ts`: 004.9, .10
- `msti-api-visibility.test.ts`: 006.1-.3, .6
- `msti-vectors.test.ts`: `msti_serve_answer`, `msti_delete_effect`, `msti_visibility` through the routes, and `msti_store_judge` as the judge

Expected red on base:

- 001.4;
- 002.1, .3 (record left), .4, .7, .9 (the file is moved before the record);
- 002.6 (no not-visible record in the crash image);
- 004.9, .10.

Already true on base (kept as guards): 001.3, 001.5, 002.2, .10-.12, 003.2, .4, .6, 006.1-.3, .6.

**Then production, in this order, each step green on every characterisation check before the next:**

1. **Module assembly** (MSTI-C-105, MGAP-RP-9). Pure refactor.
2. **One visibility rule** (MSTI-C-105, MSTI-C-006). Same answers.
3. **One delete operation** (MSTI-C-103, MSTI-C-003). Same effects.
4. **One serve step** (MSTI-C-104). Adds the two API assumptions of MSTI-C-004.9 and .10.
5. **Store split** (MSTI-C-106, MSTI-C-001.4). Pure move.
6. **Record-then-file ordering, the not-visible state and boot cleanup** (MSTI-C-101, MSTI-C-102, MSTI-C-002). This is the bug fix.

The split comes before the fix so that the fix lands in a small new file, not in the 332-line one.

## 5. Changes by requirement

### 5.1 Module assembly (MSTI-C-105, second half). Proposal R-A

Today (`media-module.ts:97-109`):

- `JobBook` takes `aheadOf: (id) => this.queue.aheadOf(id)`.
- `QueueStatus` takes `() => this.queue.waitingCount()`.
- `BackendStarter` takes `() => local` and `() => this.queue`, while `const local` is declared on line 109.

The real cycles are book ↔ queue and starter ↔ jobs ↔ queue. Proposed build step: `turbollm/src/media/media-parts.ts`, `buildMediaParts(options)`. It creates the parts in this order:

1. `MediaEventHub`, `MediaFiles`, `MediaStore`, `JobRepository`, `BackendSwitch`, `JobLog`.
2. **`QueueModel`**, lifted out of `GenerationQueue`'s private field (`generation-queue.ts:45`) and passed in.
3. `JobBook`, taking `aheadOf: (id) => model.aheadOf(id)` from the model that already exists.
4. `QueueStatus`, taking `waitingJobs(model, book)`, a pure function moved from `GenerationQueue.waitingCount`.
5. **`BackendAvailability`**: `availability()` and `noteAvailability()` moved out of `MediaJobs` (`media-jobs.ts:32-43`). It needs only the backend and the events.
6. `BackendStarter(backend, availability, book)`. It returns `'ready' | 'failed' | 'start_failed'`, and the queue calls its own `failWaiting` on `start_failed` (today the starter calls `queue().failWaiting`).
7. `GenerationQueue({ model, book, … })`.
8. `MediaJobs({ availability, queue, … })`, which keeps its `JobService` methods by delegating.
9. Forwarding, workflows, `JobIntake`, `AvailabilityWatch`, `MediaStatusBoard`.

`MediaModule` keeps every public member (`events`, `store`, `jobs`, `forwarding`, `queue`, `status`, `backend`, `statusBoard`, `workflows`, `intake`, `acceptanceLock`, `capabilities`, `availabilityWatch`, `snapshot`, `workflowSnapshot`, `orphanFollower`, `recover`, `stop`) and assigns them from the built parts.

Files: `media-module.ts`, new `media-parts.ts`, `queue/generation-queue.ts`, `queue/job-book.ts` (deps only), `queue/backend-starter.ts`, `queue/queue-status.ts` (deps only), `media-jobs.ts`, and new `queue/backend-availability.ts`. The existing MGAP-RP-9 entry says "one file plus media-boot.ts"; the real cycles need these queue files too. Safety net: flow:msti-module-first-job and the parent's jobs, queue, progress and gpu suites.

### 5.2 One visibility rule (MSTI-C-105, MSTI-C-006)

`domain/access.ts`:

```ts
export type VisibilityScope = 'all_records' | 'own_records'
export function maySee(credential: MediaCredential, recordIdentity: string | undefined, scope: VisibilityScope = 'all_records'): boolean
```

It encodes `msti_visibility` `vis-001` to `vis-012`: a link token sees only its own records; with `own_records`, a remote credential also sees only its own. `decideAccess` keeps its signature (pinned by `vectors-access.test.ts`).

`api/videos.ts`:

- `visible()` replaces `caller.kind === 'remote' && row.credential !== caller.identity` with `!maySee(caller.credential, row.credential, 'own_records')`.
- It reads the job with `jobs.status(id, caller.credential)` instead of `OWNER`.
- `answerOf` (create) also uses the caller's credential.
- `finishDelete` cancels with the caller's credential. At boot (`completeInterruptedDeletes`) it uses `OWNER` (MSTI-SF-4).

`api/domain/video-list.ts` keeps `listVideos(records, caller, query)` (pinned by the `mgap_video_list` vectors). Its filter maps `caller.kind` to a credential kind (`loopback`/`ungranted` → `owner`) and calls `maySee(…, 'own_records')`. The parent's routes call `maySee` without a scope.

### 5.3 One delete operation (MSTI-C-103, MSTI-C-003)

`MediaStore.delete(id: string, fileRemoval: 'by_sweep' | 'now'): boolean` is synchronous. It:

1. marks the record deleted once (`repo.markDeleted`, the only writer of `deleted_at`);
2. announces `media.deleted` after the mark commits;
3. for `'now'`, when the item is not pinned, removes the file with a synchronous unlink (`MediaFiles.removeNow`) and calls `repo.markFileGone` before it returns.

Synchronous keeps the sync callers sync: the chat write observer, the forwarded delete and the import undo. A removal error propagates, as `deleteNow`'s does today (MSTI-SB-6).

`afterChatWrite` calls `delete(id, 'by_sweep')` for each unreferenced, unheld item. `deleteNow` is removed. Callers:

| Path | File | Removal |
|---|---|---|
| single and gallery delete | `media/http/media-routes.ts:71` | `by_sweep` |
| last reference and retention sweep | `MediaStore.afterChatWrite` via `media-references.ts` | `by_sweep` |
| forwarded delete | `backend/forwarding/forwarded-media.ts:157` | `by_sweep` |
| import rollback | `gallery/import/archive-import.ts:142` | `by_sweep` |
| API video delete and its boot completion | `api/videos.ts:111` | `now` |

### 5.4 One serve step (MSTI-C-104, MSTI-C-004, MSTI-C-005)

New file `turbollm/src/media/http/stored-file-answer.ts`:

```ts
export interface ServeRules {
  ranges: 'single_range' | 'whole_file'
  validator: 'media_id' | 'none'
  disposition?: string
  cache?: 'no-store'
  onLastByte?: () => void
}
/** The answer for a stored local file; null when its file is not in place (each route answers its own not found). */
export function answerStoredFile(c: Context, store: MediaStore, item: MediaItem, rules: ServeRules): Response | null
```

- It always sets `content-type: item.mediaType`, `x-content-type-options: nosniff` and the length of the body sent.
- With `single_range`, it sets `accept-ranges: bytes`, uses the existing `gallery/transfer/byte-range.ts` (`mgap_byte_range`), honours `If-Range` only when the validator is on, and answers 416 with `content-range: bytes */<size>` before it checks the file, as today.
- It streams `store.file()` through `Readable.toWeb`. `onLastByte` moves here from `media-transfer-routes.ts:164-179`.

Callers:

| Route | Rules |
|---|---|
| Parent file read | `whole_file`, no validator; 404 `not_found` JSON on null (`media-routes.ts:58-66`) |
| Transfer local branch | `single_range`, `media_id`, disposition, `no-store`, spend on last byte; empty 404 on null (`media-transfer-routes.ts:133-160`, `localFile`/`rangeAsked` removed) |
| API content | `single_range`, no validator (`video-endpoints.ts:41-64`). The status for `call.log.end` is read from the response. This gives `video/webm` and `nosniff`, the two `Assumption:` details. |

The forwarded `hostStream` stays outside the step.

`web/src/media/chat/GenerationResult.tsx` and `useMediaItem.ts` are not changed (MSTI-C-005 is already in place on base).

### 5.5 Store split (MSTI-C-106, MSTI-C-001.4). Proposal R-B

Files under `src/media/store/`, with estimated lines:

| File | Contents | Est. lines |
|---|---|---|
| `media-store.ts` (facade) | `storeOutputs`, `register` (delegates), `adoptRemote`, `get`/`view`/`file`/`storedPath`, `delete`, `list`, `summary`, `afterChatWrite`, `sweepOrphans` (delegates), `recoverStopped` | ~200 |
| `media-registration.ts` | the registration part: request key, the message check, `drainSource`, staging with the content check (`stageMedia`), `describe`, `sizeAndDuration`, `heldCreatedAt`, `MediaRejectedError` | ~140 |
| `media-placement.ts` | the record-then-file sequence of §5.6, shared by both stores | ~110 |
| `orphan-sweep.ts` | the orphan sweep | ~50 |
| `media-layout.ts` | the file layout: data/media and .tmp paths, the ID pattern, `pathOf`, `storedIds` (MSTI-SF-2) | ~40 |
| `media-files.ts` | stage, commit, read, remove, `withReader`, using the layout | ~120 |
| `media-cursor.ts` | encode and decode of the list cursor | ~25 |

`media-store.ts` re-exports `MediaRejectedError`, `drainSource`, `JobFacts` and `RegisterInput`, so the eight importers listed by `grep` (`entry-import.ts`, `media-routes.ts`, `forwarded-media.ts`, `job-runner.ts`, …) compile unchanged. `MediaItem.verdict` and every record field stay as they are (MSTI-C-001.5).

### 5.6 Record, then file, then visible (MSTI-C-101, MSTI-C-102, MSTI-C-002)

- **Schema step 6** (`media-schema.ts`, appended): `ALTER TABLE media_items ADD COLUMN visible INTEGER NOT NULL DEFAULT 1;`. Every existing row is visible. The not-visible state is a row in `media_items`, which the checks require: "the crash image's record table holds a record … in its not-visible state", and a fault with `nth: 2` hits "the write that makes the record visible".
- **Repository** (`media-repository.ts`):
  - `insertStoring(item, requestKey)` writes `visible = 0`.
  - `insert` stays `visible = 1` for `adoptRemote`.
  - New: `makeVisible(ids)`, `removeStoring(ids)`, `storingIds()`.
  - `LIVE`, `get`, `byRequestKey` and `unreferencedChatItems` add `visible = 1`.
  - `knownIds` and `deletedWithFiles` do not change: a not-visible record keeps its file from the sweep and is not deleted.
  - `nsfw/verdict-repository.ts` `PENDING_LIVE` adds `AND visible = 1`, so the judge never reads a file that is not in place.
  - `gallery/listing/gallery-queries.ts` needs no change, because references are written only in the visibility transaction.
- **`media-placement.ts` `place(entries, references)`**:
  1. Transaction 1: `insertStoring` for every item. On failure, discard the staged files and rethrow.
  2. `files.commit` each staged file in order, recording which moved. On failure, roll back.
  3. Transaction 2: `makeVisible(ids)`, plus the references (`refsFollowJob` for a job, `addRef` for a chat registration). On failure, roll back.
  4. Announce `media.added` for each item.

  Rollback has two steps. First one transaction, `removeStoring(ids)`. Then remove every moved file, then discard every remaining staged file. After that it rethrows the original error. If cleanup itself fails, it throws an `AggregateError` of both errors; nothing is swallowed. A record that cleanup could not remove stays not visible and is removed at the next start. `held.add` for a deferred chat registration moves after transaction 2 (MSTI-SB-2).
- **Boot cleanup** (`MediaModule.recover()`, before `clearTemp`, in the same step as MGEN-C-109): `store.recoverStopped()` takes `storingIds()`, removes each file in place, deletes those records in one transaction, and sends no notice. Files are removed before records, so a stop during cleanup repeats it at the next start. Deleting the row releases its request key (MSTI-C-102).
- **Jobs.** `JobRunner.save` stays as it is. A failed store makes `storeOutputs` throw, so the job ends `failed` (`backend_failed`), which is "not done". The job's `done` write is a separate statement after transaction 2 (MSTI-SB-1, MSTI-SF-3).

## 6. Files this target changes (summary)

**Daemon:**

- New: `media/media-parts.ts`, `media/queue/backend-availability.ts`, `media/http/stored-file-answer.ts`, `media/store/media-registration.ts`, `media-placement.ts`, `orphan-sweep.ts`, `media-layout.ts`, `media-cursor.ts`.
- Changed in `media/`: `media-module.ts`, `media-jobs.ts`, `domain/access.ts`, `nsfw/verdict-repository.ts`.
- Changed in `media/queue/`: `generation-queue.ts`, `job-book.ts`, `queue-status.ts`, `backend-starter.ts`.
- Changed in `media/store/`: `media-store.ts`, `media-files.ts`, `media-repository.ts`, `media-schema.ts`.
- Changed in `media/http/`: `media-routes.ts`.
- Changed elsewhere in `media/`: `gallery/transfer/media-transfer-routes.ts`, `api/http/video-endpoints.ts`, `api/videos.ts`, `api/domain/video-list.ts`, `gallery/import/archive-import.ts`, `backend/forwarding/forwarded-media.ts`.

**Web:** no production change.

**Docs:** `docs/stack-decision.md` gets an entry for the not-visible column and the in-process fault injector.

## 7. Refactors this plan depends on (proposals for the owner)

- **R-A**, module assembly (§5.1): wider than MGAP-RP-9 states. It is needed for MSTI-C-001.3 and review:msti-module-assembly.
- **R-B**, store split (§5.5), including the separate `media-layout.ts` (MSTI-SF-2).
- **R-C**: `MediaStore.delete` gets a second, required parameter, and `deleteNow` goes away. Every caller is listed in §5.3.

## 8. Risks

- `syncBuiltinESMExports` patching is process-wide. A test that fails without `disarm()` leaks the patch into later tests in the same file. The injector must `disarm` in `t.after`.
- `crashImageOf` copies a live SQLite file in WAL mode. The parent flows already rely on this.
- The 1 GiB measure and `video-seek.mp4` need disk space and ffmpeg. The fixtures say so; neither is a criterion skip.

## 9. Overlap with features that may be built in parallel

- **downloads-safety**:
  - It touches `media/http/media-routes.ts` (`/:id/file` forwarded ranges), `gallery/transfer/media-transfer-routes.ts` (the forwarded `hostStream` branch) and `gallery/transfer/byte-range.ts` (checks.md line 31). This plan rewrites the local branch of both routes into `stored-file-answer.ts`. That is a merge conflict and a design overlap: forwarded ranges should reuse the same range rules.
  - It also touches `media/clock.ts`; no overlap there.
  - Recommendation: build media-store-integrity first, then rebase downloads-safety onto the serve step.
- **test-support**:
  - TSUP-C-012 adds an import hold seam to `gallery/import/archive-import.ts`. This plan changes the delete call in `undo` there; the conflict is small.
  - TSUP-C-020 types `media-daemon.ts` and the boot seam.
  - TSUP-C-030 replaces `store-fixture.ts` `rawDb` with a shared `storage-probe.ts` on `turbollm.db`. This plan's probe and fault injector use `deps.db.handle` (a public getter) and should live in, or next to, that `storage-probe.ts`.
  - TSUP-C-031 changes `store-access.ts` `IngressCaller`, which the remote-credential checks here use.
  - Recommendation: agree one `storage-probe.ts` and land test-support's helper changes first, or have this feature's test author build on `store-fixture.ts` as it is and rebase.
- **gpu-guard-split**: production `engines/comfy-guard.ts`, `engines/manager.ts`, `gateway/model-router.ts`, `boot.ts`, plus the `src/media/test/gpu-*.test.ts` suites. There is no production file overlap. R-A changes `GenerationQueue`'s constructor dependencies, which the gpu suites reach only through a booted daemon, so no test edit is expected. Run the gpu suites after R-A.

## Suspected bugs

Each entry is existing behaviour on `157d0dcc`. None is fixed by this plan. The owner decides each one.

### MSTI-SB-1: A job's items become visible before its `done` state is saved (crash window)
- **Location:** `media/queue/job-runner.ts:84-85`, `media/store/media-store.ts:95-99`.
- **Today:** `storeOutputs` commits the records and announces `media.added`. Only after it returns does `book.apply(job, 'done')` save the job record.
- **Why wrong:** a stop between the two leaves visible, announced items while boot recovery marks the job `interrupted` with `media_ids: []`. MSTI-C-002.8 says a stop while saving leaves the job interrupted with no item. The new order keeps this window between transaction 2 and the `done` save.
- **Reproduce:** widen the fault injector's record-write match to `generation_jobs` and fail the write that saves `done` (the first `generation_jobs` write after `media.added`). The job's stored state stays `saving`. Take a crash image and start from it: the job reads `interrupted` with no media IDs, and its item is listed and readable.
- **Severity:** medium (rare, data stays consistent but contradicts the job's state).
- **Recommendation:** fix now as a new criterion. Write the job's `done` record inside transaction 2 (the placement takes a callback run in that transaction). See MSTI-SF-3.

### MSTI-SB-2: A failed deferred registration leaves its ID in `MediaStore.held`
- **Location:** `media/store/media-store.ts:121`.
- **Today:** `held.add(item.id)` runs before the record transaction. If that transaction throws, the ID stays in the set for the life of the process.
- **Why wrong:** in-memory state for an item that does not exist. It is harmless today, but it is a leak and a trap for any reader of `held`.
- **Reproduce:** an import (deferred refs) whose record write fails (fault `record_write`). Read `deps.media.store.held` afterwards: the ID is in it.
- **Severity:** low.
- **Recommendation:** fix in scope as part of §5.6 (move after transaction 2). It needs no new criterion because no user observes it.

### MSTI-SB-3: Concurrent registrations with the same request key store two items
- **Location:** `media/store/media-store.ts:109` (`byRequestKey` before staging); `media-schema.ts:49` (the index on `(credential, request_key)` is not unique).
- **Today:** the lookup happens before an `await` (staging). Two requests with key K that arrive together both miss and both store.
- **Why wrong:** MGEN-C-055.5 says a retried registration with the same key answers the item already made.
- **Reproduce:** send two `POST /api/v1/media` with the same request key at the same moment, each with an 8 MiB file. Two items are listed.
- **Severity:** medium (duplicate items on a client retry storm).
- **Recommendation:** fix later as tracked work (RP-36 class). One option is a claim per key in memory plus a partial unique index. Not in this feature's scope.

### MSTI-SB-4: Cancelling or API-deleting a job while it saves can strand its items
- **Location:** `media/queue/job-runner.ts:83-88`; `media/store/media-store.ts:92`.
- **Today:** `storeOutputs` checks the abort signal once, after staging. A cancel (for example `DELETE /v1/videos/:id`, which cancels the job) during the moves or the transaction lets the store finish and announce `media.added`. The job then ends `cancelled` with `media_ids: []`, and `Videos.finishDelete` finds no media IDs to delete.
- **Why wrong:** an API video that the caller deleted leaves an `api`-origin item that is listed, counted in the summary and kept on disk forever. Nothing references it, and the sweep does not remove live items.
- **Reproduce:** set fault `delay_moves_ms: 2000`, create an API video, send `DELETE /v1/videos/:id` once the job is `saving`, then read `GET /api/v1/media?origin=api`. The item is listed.
- **Severity:** medium.
- **Recommendation:** fix now as a new criterion. The placement checks the signal before transaction 2 and rolls back.

### MSTI-SB-5: `completeInterruptedDeletes` re-runs every API delete ever made, at every boot
- **Location:** `media/api/videos.ts:102-104`; `api-video-repository.ts:35-37`.
- **Today:** `deleted()` returns every row with `deleted_at` set, and no marker records that a delete finished. Each boot cancels each job again and calls `deleteNow` for each media item (an `rm` and a `file_gone` write).
- **Why wrong:** boot time and writes grow without bound with the number of deleted videos.
- **Reproduce:** create and delete 500 API videos, restart, and count `UPDATE media_items SET file_gone` statements during boot (fault-injector log): about 500.
- **Severity:** low.
- **Recommendation:** fix later (a `delete_finished` marker).

### MSTI-SB-6: An API video delete answers an error after it has deleted
- **Location:** `media/store/media-store.ts:188-193`; `media/api/videos.ts:93-98`.
- **Today:** the video is marked and the media item marked and announced, and only then is the file removed. If the removal throws (Windows `EBUSY`/`EPERM` while a gallery view or parent read is streaming the file), the request answers 500 although the video is deleted. `file_gone` stays 0.
- **Why wrong:** the caller is told the delete failed when it succeeded. A retry answers 404.
- **Reproduce (Windows host):** start a slow `GET /api/v1/media/:id/file` of the video, then `DELETE /v1/videos/:id`: 500. A second DELETE answers 404.
- **Severity:** low to medium (Windows only).
- **Recommendation:** decide the intended answer. Recommended: answer deleted and leave the file to the sweep (record the failure in the log). Spec question MSTI-SF-5.

### MSTI-SB-7: The import folder cleanup at boot does not await its removals
- **Location:** `media/gallery/import/archive-import.ts:71` (`void rm(…)`).
- **Today:** each leftover entry is removed fire-and-forget.
- **Why wrong:** a failing `rm` (`EPERM`) becomes an unhandled rejection during boot, which can stop the daemon, and boot continues before the folder is clean.
- **Reproduce:** leave a read-only directory inside `<data>/media/imports` (or the import temp folder) and start the daemon. The process logs an unhandled rejection.
- **Severity:** low.
- **Recommendation:** fix later (await all, then log the failures).

### MSTI-SB-8: An import that fails with an unexpected error keeps its registered items until restart
- **Location:** `media/gallery/import/archive-import.ts:101-107`.
- **Today:** only `ForwardRefusal` and `unpacked_too_large` abandon the import. Any other error (a disk error, a record write) is rethrown with the registered items still in `held` and the journal row still open.
- **Why wrong:** the items and files stay until the next boot's journal recovery, and the in-memory `held` set keeps them out of the orphan rule.
- **Reproduce:** import an archive with fault `{fail: record_write, nth: 2}` (the second entry's record). The first item's record and file remain until restart.
- **Severity:** low.
- **Recommendation:** fix later (abandon on any error).

### MSTI-SB-9: A gallery download address is spent when the server reads the last byte, not when the client receives it
- **Location:** `media/gallery/transfer/media-transfer-routes.ts:164-179` (`onLastByte`).
- **Today:** `delivered()` runs once the file stream ends, after the last chunk has been enqueued into the response, before the socket has flushed it.
- **Why wrong:** a client that drops in that window cannot resume: its next `Range` request answers 404. MGGL-C-104 says the token is spent once a response delivered the last byte.
- **Reproduce:** request a download address, read to the last 64 KiB, close the socket just before the final chunk arrives (throttled client), then send `Range: bytes=<n>-`. The answer is 404.
- **Severity:** low.
- **Recommendation:** intended or fix later. The serve step keeps today's behaviour (MSTI-C-004.8 pins it).

### MSTI-SB-10: An unknown `after` or cursor silently restarts the list at the first page
- **Location:** `media/api/domain/video-list.ts:47` (`findIndex(...) + 1` gives 0 for an unknown ID); `media/store/media-store.ts:324-331` (`decodeCursor` gives `undefined`).
- **Today:** `GET /v1/videos?after=<deleted or unknown id>` and `GET /api/v1/media?cursor=garbage` return the first page.
- **Why wrong:** a client paging with an ID that was deleted mid-listing loops forever. A refusal or an empty page would be correct.
- **Reproduce:** list `/v1/videos?limit=1`, delete the returned video, then list with `after=<its id>`. The first page comes back again.
- **Severity:** low.
- **Recommendation:** fix later (spec question for media-generation/api).

## 10. Spec feedback

These entries are also written to `SPEC-FEEDBACK.md` under "media-store-integrity · web-typescript (planning)":

- **MSTI-SF-1**: characterisation checks are a dedicated suite (§4) and do not reuse the parent's tests.
- **MSTI-SF-2**: "file layout is its own part" is read as a new `media-layout.ts`.
- **MSTI-SF-3**: MSTI-C-002.8's window after the visibility transaction (MSTI-SB-1).
- **MSTI-SF-4**: the credential used when the boot completes an interrupted API delete.
- **MSTI-SF-5**: what an API delete answers when the file removal fails (MSTI-SB-6).
- **MSTI-SF-6**: `test-ids.json` lists only the chat IDs, but the pinned gallery criteria need the gallery's IDs.
- **MSTI-SF-7**: `video-seek.mp4` and the browser checks need ffmpeg and a daemon behind Vite.
- **MSTI-SF-8**: headers on a 416 answer from the serve step.
- **MSTI-SF-9**: a request key held by a not-visible record during a store.
