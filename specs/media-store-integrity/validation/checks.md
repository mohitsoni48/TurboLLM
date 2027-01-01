# Checks · media store integrity

How every criterion of `common.md` is observed (`web.md` adds nothing; `android.md` is a stub). Each method names the criteria it proves, its preconditions, its steps and what is observed. Steps use the parent's harness vocabulary (`specs/media-generation/validation/checks.md`, Harness) and the gallery's and API's additions, plus the additions below; UI is selected by test ID only (`test-ids.json`) and values come from the Values tables (`value:<key>`), never from a method.

Pass rules for every method: a criterion passes only when every listed observation holds in one run; a timeout, a missing event, a fault that never fired or a harness error is a failure, never a skip. Each fault and hold below must be shown to have fired (the fault injector's log names the call it failed or held); a run in which it did not fire fails, so no check passes because the window it describes was never reached.

## Harness

Reused by name from the parent: comfy-stub, test-backend, contract client, event log, net-capture, storage probe, browser driver, chat fixture (with the test-only reference hook of MGEN-C-115), and the parent's fixtures (`output-with-metadata.png`, `output-second.png`). Restarts use the daemon's real stop, and a hard kill for crash cases; where a hard kill cannot be had in the test's own process, the crash image below stands in for it, as the parent's restart flows already do. From media-generation/gallery: the gallery seeder, the memory probe, and `video-1gib.mp4` (`python3 -B tools/reference/mggl_fixtures.py --large <dir>`). From media-generation/nsfw-blur: the fake classifier. From media-generation/api: the API client (calls `/v1/videos` as this computer with no key, as an ungranted key, or as remote-access credential A or B, each with or without `media:generate`), and `video-with-metadata.mp4`. Added here:

- **fixtures**: `fixtures/video-small.webm` (4096 bytes, sniffed `video/webm`) and `fixtures/image-4096.png`, written by `python3 -B tools/reference/msti_fixtures.py` (hashes in `fixtures/manifest.json`); test-time files from `--large <dir>`: `image-8mib-1.png` to `image-8mib-6.png` (8 MiB each, distinct bytes); and `video-seek.mp4`, a playable 60 s video of at least 64 MiB with its index at the start, made by the command in the manifest.
- **fault injector**: in the daemon under test, interposes on the file-system calls that put a file at a path in media storage (a move, rename, link or copy whose destination is `<media storage>/<media ID>`), on the file-system calls that remove a file at such a path, on the database statements that write the media record table, and on the database statements that write a generation job's record with state `done`. Armed by a step, it can: fail the Nth such call counted from arming, with an I/O error (`fault: {fail: move | remove | record_write | done_write, nth: N}`); hold the Nth file call before it runs, or after it has completed and before the store continues, until the test releases it (`fault: {hold: before_move | after_move, nth: N}`); take a crash image (below) at the Nth `done` write, before the statement runs and without waiting on the daemon's event handling, and then fail that write so the imaged daemon writes nothing more that counts (`fault: {crash_image_at: before_done_write, nth: N}`); and delay every such file call by a set time (`fault: {delay_moves_ms: T}`). Each arming is one-shot: once its Nth call has been failed, held or imaged, later calls run normally. It logs every call it saw, failed, held or imaged, with time, the media ID of the path or record, and the job ID of a `done` write. It is a harness in the test build only and adds no route.
- **crash image**: a copy of the daemon's data folder taken while a hold is in force, which is what a hard kill at that moment leaves on disk (no shutdown work runs). `daemon: {start_from: crash_image}` starts a fresh daemon on the copy; the held original is then closed without its result being read.
- **store snapshot**: one capture of the store as the judge `msti_store_judge` reads it: media IDs with a file in place and names in the temporary folder (storage probe), media IDs with a record not marked deleted, visible or not (read from the record table by the storage probe), the listing's IDs (contract client, all pages), the storage summary's count, and, after the attempt, the IDs whose media read returns the item and the IDs `media.added` named since the attempt began (event log). Every store flow takes one before arming the fault and one after the attempt ends (after the next start, for restarts), and feeds both to `msti_store_judge`, whose cases `sj-001` to `sj-037` fix pass and fail.
- **hold probe**: a test-only hook in the test build, adding no route, that reports the item IDs the media store holds in memory waiting for a chat reference (the deferred reference of an import's registration, MSTI-C-108) (`probe: {holds: deferred, save: x}`). It reads the holds and changes nothing.
- **daemon log capture**: every line the daemon under test writes to its log, with time, from a mark a step sets (`log: {mark: m}`, then `log: {read: daemon, since: m, save: x}`).
- **orphan sweep on demand**: runs the media step of the existing orphan sweep with a given grace period (`run: {orphan_sweep: {grace_ms: N}}`), as the parent's flows do.
- **build-branch base**: the commit of the build branch before this feature's first change, recorded by the test author in the characterisation suite's header as `base:` with its commit ID, and the commit that adds the characterisation checks, recorded as `pinned:`.

Unless a method says otherwise: desktop daemon D on test-backend (comfy-stub where a method names it), "Blur NSFW results" off, an event log subscribed as the owner before the first step, and every item stored under a chat message made by the chat fixture so the last-reference rule never removes it during a method.

## Feasibility in the shipped app

Checked against the build branch `dexter/media-generation-nsfw-blur-web-typescript` before this feature's first change:

- `turbollm/src/media/store/media-store.ts` (332 lines): `storeOutputs` and `register` move each staged file into place (`files.commit`) before the record transaction, and the `catch` discards only the staged path, which no longer exists after the move. A record write that fails therefore leaves `<data>/media/<id>` behind (the bug of MSTI-C-002), so flow:msti-register-record-write-fails, flow:msti-job-record-write-fails, flow:msti-restart-after-move and flow:msti-sweep-during-store fail on the unchanged code for the reason they name. `delete` marks only; `deleteNow` (API video delete) also removes the file unless pinned: MSTI-C-003.1 and MSTI-C-003.3 are today's outcomes. `sweepOrphans` removes every file in place that no record names, which is what removes a registration's file mid-store today (MSTI-C-002.9). The file is the one MSTI-C-001.4 measures over the line limit today.
- `turbollm/src/media/store/media-files.ts`: staging writes `<data>/media/.tmp/<uuid>` and `commit` is one rename into `<data>/media/<media ID>`, so the fault injector's move interposition sees every move into place; `clearTemp` at boot empties the temporary folder (MGEN-C-109).
- `turbollm/src/media/store/media-repository.ts`: the record table keeps `deleted_at` and `file_gone`; listing and summary read live records only, so a record in a not-visible state is a new state this feature adds.
- `turbollm/src/media/http/media-routes.ts`: the parent file read answers 200 with the stored type, `content-length` of the item's size and `nosniff`, ignores `Range`, and answers 404 `not_found` for a deleted item (MSTI-C-004.1, .2, .12). A registration whose store throws an unexpected error is not answered with an item.
- `turbollm/src/media/gallery/transfer/media-transfer-routes.ts`: the transfer route answers ranges (206 or 416 with `bytes */<size>`), the validator `"<media ID>"`, `If-Range`, `accept-ranges`, `cache-control: no-store` and the disposition, spends a download token only once the last byte is delivered, and answers 404 for an item deleted after the address was issued (MSTI-C-004.3 to .8, .12).
- `turbollm/src/media/api/http/video-endpoints.ts`: the API content answers `content-type: video/mp4` whatever the stored type and carries no `nosniff`, so contract:msti-api-content-headers fails today for MSTI-C-004.9 and .10 and passes only after the change; 416 names the size (MSTI-C-004.11). It uses the same byte-range parser as the gallery (`gallery/transfer/byte-range.ts`).
- `turbollm/src/media/api/videos.ts` and `turbollm/src/media/api/api-caller.ts`: a remote caller sees only rows it created and every job is read as `OWNER`; this computer with no key and an ungranted key see every video. `turbollm/src/media/domain/access.ts` `maySee` restricts only Turbo Link tokens, so a remote credential with `media:generate` reads any item through the parent media read today (MSTI-C-006.4). `completeInterruptedDeletes` runs at boot and calls `deleteNow`, so MSTI-C-003.7 is today's outcome.
- `turbollm/src/media/gallery/import/archive-import.ts`: a refusal partway (`unpacked_too_large` on the last entry) deletes every item the import registered through `store.delete`; gallery's `import-bomb-lying.turbollm-chat.zip` registers two 1.5 GiB entries before its third crosses `value:mggl.import.max_bytes`, so MSTI-C-003.8 has two items to roll back.
- `turbollm/src/media/media-module.ts`: closures read `this.queue` before it is assigned (MGAP-RP-9), which review:msti-module-assembly reads; flow:msti-module-first-job is the behaviour that would break if the order were wrong.
- `turbollm/web/src/media/chat/GenerationResult.tsx` and `useMediaItem.ts`: a done video's element (`mgch.result.video`, `preload="metadata"`) takes its source from a gallery view address, and an image (`mgch.result.image`) is read whole into a page object; a blurred or withheld item gets no source, so the chat flows run with blur off. MSTI-C-005 is therefore already in place and is pinned.
- `turbollm/src/media/domain/content-type.ts`: `video/webm` is sniffed from the EBML signature and accepted as an output, so a WebM output becomes a stored video for MSTI-C-004.9.

Re-read for the owner's revision (rev 7) on the build branch `dexter/refactor-base`:

- `turbollm/src/media/queue/job-runner.ts` (`save`) and `turbollm/src/media/queue/job-book.ts` (`apply`, `repo.save`): the job's `done` state is written after `storeOutputs` has committed and announced its items, as a separate step, so a failed `done` write (MSTI-C-007.1, .2) or a stop at it (MSTI-C-007.3) leaves listed, announced items today; flow:msti-job-done-write-fails and flow:msti-restart-at-done-write fail on the unchanged code for that reason (`sj-028`, `sj-031`). The `done` write is one database statement on the job table, which the fault injector's `done_write` interposition sees.
- `turbollm/src/media/queue/generation-queue.ts` (`cancel`) and `turbollm/src/media/domain/job-state.ts`: a cancel of a `saving` job ends it `cancelled` and aborts its signal, but `storeOutputs` checks the signal only before the moves, so outputs whose moves are under way are still recorded and announced (MSTI-SB-4); flow:msti-cancel-while-saving fails today at `after_move` (`sj-034`).
- `turbollm/src/media/api/videos.ts` (`delete`, `finishDelete`): the delete cancels the job and then deletes the media IDs of its record, which a cancelled job does not have, so outputs still being saved stay listed (MSTI-C-008.1, .2); and `deleteNow` awaits `files.remove`, so a removal that throws propagates and the delete answers a server error after marking (MSTI-C-003.10, the bug MSTI-SF-5 fixes). flow:msti-api-delete-while-saving and flow:msti-api-delete-removal-fails fail today for those reasons. `turbollm/src/media/store/media-files.ts` `remove` is one `rm` of `<media storage>/<media ID>`, which the fault injector's `remove` interposition sees.
- `turbollm/src/media/store/media-store.ts` (`register`) and `turbollm/src/media/gallery/import/entry-import.ts`: an import registers with `refs: 'deferred'`, and the store adds the item's ID to `held` before the record transaction, so a failed record write leaves the ID held (MSTI-SB-2). `held` has no reader outside the store's last-reference step, so MSTI-C-002.13 has no user-visible effect and is observed through the hold probe (inspect:msti-import-no-hold-left), as the owner accepted. `byRequestKey` reads the record table directly, which the retry of MSTI-C-002.14 reaches.
- `turbollm/src/media/gallery/transfer/media-transfer-routes.ts` and `turbollm/src/media/api/http/video-endpoints.ts`: both 416 answers are an empty body with only `content-range: bytes */<size>` (MSTI-C-004.14, today's outcome).
- The gallery's delete runs from its viewer (`mggl.viewer.delete`, then `mggl.delete.confirm`), selected by the gallery's own test IDs (MSTI-SF-6).

No criterion was found that the shipped app cannot exhibit.

## Methods

### inspect:msti-characterisation-first
**Criteria:** MSTI-C-001.1
**Procedure:**
1. Read `base:` and `pinned:` from the characterisation suite's header. Check that `pinned` descends from `base`, and that every commit from `base` (exclusive) to `pinned` (inclusive) changes test files only (no file under the daemon's or web UI's production source).
2. List the characterisation checks and the criterion IDs each names (in its test name). The set must contain every ID below; each must be named by at least one check that reaches the daemon or the browser UI.
   - media-generation: MGEN-C-050.1, MGEN-C-050.2, MGEN-C-050.3, MGEN-C-050.4, MGEN-C-051.1, MGEN-C-051.2, MGEN-C-052.1, MGEN-C-053.1, MGEN-C-053.2, MGEN-C-053.3, MGEN-C-053.4, MGEN-C-053.6, MGEN-C-054.1, MGEN-C-054.2, MGEN-C-054.3, MGEN-C-055.1, MGEN-C-055.2, MGEN-C-055.3, MGEN-C-056.1, MGEN-C-057.1, MGEN-C-057.2, MGEN-C-057.3, MGEN-C-057.4, MGEN-C-057.6, MGEN-C-058.1, MGEN-C-058.2, MGEN-C-060.4, MGEN-C-071.1.
   - media-generation/api: MGAP-C-042.1, MGAP-C-042.2, MGAP-C-042.3, MGAP-C-044.1, MGAP-C-044.2, MGAP-C-044.3, MGAP-C-044.4, MGAP-C-046.1, MGAP-C-046.2, MGAP-C-046.3, MGAP-C-046.4.
   - media-generation/gallery: MGGL-C-006.2, MGGL-C-008.6, MGGL-C-020.1, MGGL-C-020.4, MGGL-C-020.5.
   - media-generation/chat: MGCH-C-037.1, MGCH-C-037.2, MGCH-C-037.3, MGCH-C-037.4.
   - this feature's "today's outcome" criteria: MSTI-C-003.1, MSTI-C-003.3, MSTI-C-003.5, MSTI-C-003.7, MSTI-C-003.8, MSTI-C-003.9, MSTI-C-004.1, MSTI-C-004.2, MSTI-C-004.3, MSTI-C-004.4, MSTI-C-004.5, MSTI-C-004.6, MSTI-C-004.7, MSTI-C-004.8, MSTI-C-004.11, MSTI-C-004.12, MSTI-C-004.14, MSTI-C-005.1, MSTI-C-005.2, MSTI-C-005.3, MSTI-C-006.4, MSTI-C-006.5.
3. Check out `base`, add the characterisation checks from `pinned` only, and run them.
4. List every test ID the characterisation checks that drive the browser UI select.
**Observed:** every commit from `base` to `pinned` touches tests only; every listed ID is named by a characterisation check; every check passes on `base` in one run; every test ID a browser check selects is declared in `test-ids.json`, each gallery screen being selected by an ID taken from the gallery's own test IDs file and each chat result by an ID from the chat's, as that file's `sources` names them (MSTI-SF-6). Negative control: the suite run on `base` with a scratch change (never committed) that drops `x-content-type-options` from the parent file read fails the check of MSTI-C-004.1, showing the suite can fail.

### inspect:msti-characterisation-unchanged
**Criteria:** MSTI-C-001.2
**Procedure:**
1. On the candidate (the last commit of this feature), run every characterisation check listed by inspect:msti-characterisation-first.
2. Diff the characterisation test files between `pinned` and the candidate.
**Observed:** every check passes on the candidate in one run; the diff changes no assertion and no expected value (status, header, byte count, hash, notice count, state name, string key or test ID). Any other changed line is listed in the evidence with its reason; an edited expected value fails this method whatever the reason given.

### inspect:msti-characterisation-public
**Criteria:** MSTI-C-001.1, MSTI-C-001.2
**Procedure:** read the imports and calls of every characterisation check file.
**Observed:** each check reaches the daemon only through its public routes, event channel and the parent's test hooks named in the harnesses (reference hook, orphan sweep and retention sweep on demand, storage probe, fault injector), and the browser UI only through test IDs; none imports or calls a module of the media store, its parts, the serve, delete or access code, or the media module's build. A file that does is a finding.

### flow:msti-module-first-job
**Criteria:** MSTI-C-001.3
**Preconditions:** a fresh data folder; test-backend scripted to hold each render at step 1 until released.
**Steps:**
```yaml
- daemon: start
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "first"}, save: first}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "second"}, save: second}
- api: {call: job_status, job: $second, save: queued}
- stub: {release: $first, toStep: end}
- waitForEvent: {job: $first, end: true}
- stub: {release: $second, toStep: end}
- waitForEvent: {job: $second, end: true}
```
**Observed:** the first call the daemon receives after start is the first submit (net-capture of the contract client) and it is accepted; `queued` reads without error with jobs ahead equal to 1; both jobs end `done`; the daemon log has no uncaught error. Repeated 5 times on fresh data folders.

### review:msti-module-assembly
**Criteria:** MSTI-C-001.3
**Procedure:** a reviewer reads the media module's build step on the candidate and lists, for each part it creates, the parts passed to it and the line where each was created.
**Observed:** every part is created after each part passed to it; no part receives a callback or object that reads another part through a field or variable assigned after it (no forward reference); the media module's public surface (its exported members, as listed on `base`) is unchanged. Evidence: the list with file and line numbers.

### inspect:msti-store-file-lengths
**Criteria:** MSTI-C-001.4
**Procedure:** on the candidate, list the production source files of the media store's module folder (records, files and their layout, registration, the orphan sweep, pins, the store facade, and any other non-test file in that folder) and count each file's lines, blank and comment lines included.
**Observed:** each file has at most `value:msti.source.max_lines` lines; registration, the orphan sweep and the file layout are each in a file of their own (MSTI-C-106). Negative control: the same count on `base` reports `media-store.ts` over the limit.

### flow:msti-record-fields
**Criteria:** MSTI-C-001.5
**Preconditions:** "Blur NSFW results" on and the nsfw-blur fake classifier set to stall on every frame, so no verdict is written during the method; comfy-stub outputs `output-with-metadata.png` from a workflow with a known name and version.
**Steps:**
```yaml
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "a red fox", seed: 7}, save: job}
- waitForEvent: {job: $job, end: true}
- api: {call: media_read, item: $job.media[0], save: record}
- api: {call: register, as: owner, file: output-second.png, origin: chat, save: registered}
- api: {call: media_read, item: $registered.id, save: registered_record}
```
**Observed:** `record` holds the job ID, origin, mode, resolved parameters, workflow name and version, media type, byte size, width, height, duration (null for an image) and created time (MGEN-C-050.3), and `nsfw_verdict` reads `pending`; `registered_record` holds the same fields for a registration (job ID null) and reads `pending`. Repeated with a WebM output (`video-small.webm`): duration present.

### flow:msti-register-record-write-fails
**Criteria:** MSTI-C-002.1, MSTI-C-002.2
**Preconditions:** one item E stored before; store snapshot `before`; storage probe listing of the whole media storage, temporary folder included.
**Steps:**
```yaml
- fault: {fail: record_write, nth: 1}
- api: {call: register, as: owner, file: output-with-metadata.png, origin: chat, save: answer}
- probe: {storage: all, save: right_after}
- api: {call: media_list, save: listed}
- api: {call: storage_summary, save: summary}
- wait: {seconds: 2}
- snapshot: {store: after}
```
**Observed:** `answer` is a refusal (a status of 400 or more, carrying no media item); `right_after`, taken before any orphan sweep can run, holds exactly the files and temporary names it held before the registration (MSTI-C-002.1); `listed` and `summary` equal their `before` values and the event log holds no `media.added` since arming (MSTI-C-002.2); `msti_store_judge` passes with fault `record_write` (`sj-005`). Variant: the fault armed with `nth: 2`, so the write that makes the record visible fails: the same observations (`sj-010`). Boundary: the same registration with no fault is stored and shown (`sj-001`). Concurrency: two registrations sent together with the fault armed for one record write: exactly one is refused, the other is stored and shown, and nothing of the refused one remains.

### flow:msti-register-move-fails
**Criteria:** MSTI-C-002.3
**Preconditions:** one item E stored before; store snapshot `before`.
**Steps:**
```yaml
- fault: {fail: move, nth: 1}
- api: {call: register, as: owner, file: output-with-metadata.png, origin: chat, save: answer}
- api: {call: media_read, item: "the media ID in the fault log", save: read}
- snapshot: {store: after}
```
**Observed:** `answer` is a refusal carrying no item; `read` does not return an item for the media ID the store gave it (fault log); no listing, no summary and no `media.added` shows it; the record table holds no record for it; `msti_store_judge` passes with fault `move` (`sj-011`), so neither a record without a file nor a file without a record remains.

### flow:msti-job-record-write-fails
**Criteria:** MSTI-C-002.4
**Preconditions:** comfy-stub outputs `output-with-metadata.png`; store snapshot `before`.
**Steps:**
```yaml
- fault: {fail: record_write, nth: 1}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "a red fox"}, save: job}
- waitForEvent: {job: $job, end: true, timeout_s: 60}
- probe: {storage: all, save: right_after}
- snapshot: {store: after}
```
**Observed:** the job's end state is not `done` and the job lists no media items; `right_after` holds no file of its output and no new temporary name; `msti_store_judge` passes with fault `record_write` for a job (`sj-014`). Control: the next job, with no fault, ends `done` with its item shown.

### flow:msti-job-second-move-fails
**Criteria:** MSTI-C-002.5
**Preconditions:** comfy-stub outputs `output-with-metadata.png` and `output-second.png` for one job; store snapshot `before`.
**Steps:**
```yaml
- fault: {fail: move, nth: 2}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "two foxes"}, save: job}
- waitForEvent: {job: $job, end: true, timeout_s: 60}
- snapshot: {store: after}
```
**Observed:** the fault log shows the first output's move completed and the second's failed; the job's end state is not `done`; no item is listed, readable, counted or announced for either output; media storage holds no file of either; `msti_store_judge` passes with fault `move` (`sj-016`). Variant `nth: 1`: same observations.

### flow:msti-restart-after-record-commit
**Criteria:** MSTI-C-002.6
**Preconditions:** one item E stored before; store snapshot `before`.
**Steps:**
```yaml
- fault: {hold: before_move, nth: 1}
- api: {call: register, as: owner, file: output-with-metadata.png, origin: chat, wait: false}
- await: {fault: held}
- daemon: {crash_image: save}
- daemon: {start_from: crash_image}
- snapshot: {store: after}
```
**Observed:** precondition evidence: the crash image's record table holds a record for the held media ID in its not-visible state, and its file is not in place (otherwise the window was not reached and the run fails); after the start, no read, listing or summary shows an item for it, the record table holds no record for it, media storage holds no file for it, and no `media.added` or `media.deleted` names it; `msti_store_judge` passes with fault `restart_after_record` (`sj-018`).

### flow:msti-restart-after-move
**Criteria:** MSTI-C-002.7
**Preconditions:** one item E stored before; store snapshot `before`; the registration carries request key K.
**Steps:**
```yaml
- fault: {hold: after_move, nth: 1}
- api: {call: register, as: owner, file: output-with-metadata.png, origin: chat, request_key: K, wait: false}
- await: {fault: held}
- daemon: {crash_image: save}
- daemon: {start_from: crash_image}
- snapshot: {store: after}
- api: {call: register, as: owner, file: output-with-metadata.png, origin: chat, request_key: K, save: retry}
- api: {call: media_list, save: listed}
```
**Observed:** precondition evidence: the crash image holds the held media ID's file in place; after the start, no item for it is shown anywhere and media storage holds no file for it (`sj-020`; on the unchanged code the file stays with no record, `sj-021`); `retry` is stored with a new media ID, `listed` holds exactly one new item, it reads byte-identical to `output-with-metadata.png`, and exactly one `media.added` names it. Repeated with the retry sent twice: still one item.

### flow:msti-restart-job-saving
**Criteria:** MSTI-C-002.8
**Preconditions:** comfy-stub outputs `output-with-metadata.png` and `output-second.png` for one job; store snapshot `before`.
**Steps:**
```yaml
- forEach: {hold: [{hold: before_move, nth: 1}, {hold: after_move, nth: 1}, {hold: before_move, nth: 2}]}
- fault: $hold
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "two foxes"}, save: job}
- await: {fault: held}
- daemon: {crash_image: save}
- daemon: {start_from: crash_image}
- api: {call: job_status, job: $job, save: status}
- snapshot: {store: after}
```
**Observed:** for each hold point, `status` reads `interrupted` with no media items; no item and no file of either output exists; no temporary name remains; `msti_store_judge` passes with fault `restart_during_save` (`sj-023`).

### flow:msti-sweep-during-store
**Criteria:** MSTI-C-002.9
**Preconditions:** `image-8mib-1.png`; the orphan grace period set to zero for the sweep on demand.
**Steps:**
```yaml
- fault: {hold: after_move, nth: 1}
- api: {call: register, as: owner, file: image-8mib-1.png, origin: chat, wait: false, save: pending}
- await: {fault: held}
- run: {orphan_sweep: {grace_ms: 0}}
- fault: {release: all}
- api: {await: $pending, save: answer}
- api: {call: media_file_read, item: $answer.id, save: bytes}
```
**Observed:** the sweep ran while the file was in place (fault log and sweep log times); `answer` is stored; `bytes` has the SHA-256 of `image-8mib-1.png`; media storage holds its file after the sweep. On the unchanged code the sweep removes the file and the read fails, which is the failure this method exists to catch. Repeated with the sweep run at `before_move` instead: same result.

### flow:msti-listing-during-stores
**Criteria:** MSTI-C-002.10
**Preconditions:** `image-8mib-1.png` to `image-8mib-6.png`; comfy-stub outputs two images per job; every move into place delayed by 200 ms.
**Steps:**
```yaml
- fault: {delay_moves_ms: 200}
- api: {parallel: [{call: register, file: image-8mib-1.png}, {call: register, file: image-8mib-2.png}, {call: register, file: image-8mib-3.png}, {call: register, file: image-8mib-4.png}, {call: register, file: image-8mib-5.png}, {call: register, file: image-8mib-6.png}, {call: submit, body: {mode: text_to_image, prompt: "two foxes"}}]}
- api: {every_ms: 10, until: "all seven calls ended", do: [{call: media_list, save: listed}, {call: storage_summary, save: summary}, {call: media_file_read, items: $listed, save: reads}]}
- api: {call: media_read, items: "each media ID in the fault log whose move has not completed yet", save: pending_reads}
```
**Observed:** every item any listing returned reads its whole file successfully, with the SHA-256 it has at the end; every summary's count is at most the number of items the next listing returns, all of which read successfully; no media read of an item whose move had not completed returns it; at the end there are exactly 8 new items, each shown everywhere.

### flow:msti-added-after-readable
**Criteria:** MSTI-C-002.11
**Preconditions:** comfy-stub outputs two images per job; every move into place delayed by 200 ms; the event log's subscriber reads each named item's file as soon as its notice arrives.
**Steps:**
```yaml
- fault: {delay_moves_ms: 200}
- api: {call: submit, as: owner, save: job}
- api: {call: register, as: owner, file: output-second.png, origin: chat, save: registered}
- waitForEvent: {job: $job, end: true}
- events: {for: media.added, do: {call: media_file_read, item: $event.id}, save: reads}
```
**Observed:** three `media.added` arrive, one per item; each file read made on arrival succeeds with the stored bytes; none arrives before the fault log shows its item's move completed.

### flow:msti-restart-keeps-items
**Criteria:** MSTI-C-002.12
**Preconditions:** two done jobs (one image, one WebM video `video-small.webm`) and one registered image; every record and file hash captured.
**Steps:**
```yaml
- daemon: restart
- api: {call: media_read, items: all, save: after_stop}
- daemon: {crash_image: save}
- daemon: {start_from: crash_image}
- api: {call: media_read, items: all, save: after_crash}
- api: {call: media_file_read, items: all, save: bytes}
```
**Observed:** after a clean restart and after a crash image start, each item is listed, reads with the same bytes (hash) and a record equal to the captured one, and the summary equals the captured summary.

### inspect:msti-import-no-hold-left
**Criteria:** MSTI-C-002.13
**Preconditions:** the hold probe; the gallery's `export-three.turbollm-chat.zip` fixture; no import in progress; event log.
**Procedure:**
```yaml
- probe: {holds: deferred, save: before}
- fault: {fail: record_write, nth: 1}
- api: {call: chat_import, file: export-three.turbollm-chat.zip, save: answer}
- probe: {holds: deferred, save: after}
```
**Observed:** the fault log shows the first entry's registration record write failed and names its media ID F (otherwise the run fails); `after` holds no ID that `before` did not hold, so F is not held (MSTI-C-002.13); no `media.added` names F and no media read returns it. Variant: the same with `nth: 2`, so the write that makes the first entry's record visible fails: the same observations. Negative control: on `base`, which adds the hold before the record write, `after` holds F, so this method fails there for the reason it names. Code reading on the candidate: the import's deferred hold is added only after the transaction that makes the record visible has committed (inspect:msti-done-with-items).

### flow:msti-register-retry-during-store
**Criteria:** MSTI-C-002.14
**Preconditions:** one item E stored before; request key K; the event log.
**Steps:**
```yaml
- forEach: {hold: [{hold: before_move, nth: 1}, {hold: after_move, nth: 1}]}
- fault: $hold
- api: {call: register, as: owner, file: output-with-metadata.png, origin: chat, request_key: K, wait: false, save: first_pending}
- await: {fault: held}
- api: {call: register, as: owner, file: output-with-metadata.png, origin: chat, request_key: K, wait: false, save: retry_pending}
- wait: {seconds: 2}
- fault: {release: all}
- api: {await: $retry_pending, save: retry, then: {call: media_read, item: $retry.id, save: retry_read}}
- api: {await: $first_pending, save: first}
```
**Observed:** for each hold point, the fault log shows the first registration held with media ID H; `retry` is either a refusal carrying no item, or an item for which `retry_read`, sent as soon as `retry` arrived, returns that item not deleted (MSTI-C-002.14); `retry` never carries H while H's move into place has not completed (fault log times against the answer time). `first` is stored and reads byte-identical to `output-with-metadata.png`. A second item stored by the retry is allowed (MSTI-SB-3, out of scope) and is not judged. Variant: the retry sent at 0, 50, 100 and 150 ms after the hold with `delay_moves_ms: 200` instead of a hold: the same observation for every answer.

### flow:msti-single-delete-leaves-file
**Criteria:** MSTI-C-003.1
**Preconditions:** item X registered under a chat message; the orphan grace period at its shipped value.
**Steps:**
```yaml
- api: {call: media_delete, as: owner, item: X, save: answer}
- probe: {storage: files, save: right_after}
- run: {orphan_sweep: {grace_ms: "shipped"}}
- probe: {storage: files, save: after_early_sweep}
```
Then the gallery delete of a second item Y, made on the gallery's own screen:
```yaml
- ui: {open: "/workspace/media"}
- tapOn: {id: mggl.tile, within: "tile Y"}
- tapOn: {id: mggl.viewer.delete}
- tapOn: {id: mggl.delete.confirm}
- probe: {storage: files, save: gallery_right_after}
```
**Observed:** `answer` reads deleted; X's file is in `right_after` and in `after_early_sweep` (the sweep ran before the grace passed); one `media.deleted` names X (`msti_delete_effect/del-001`). The gallery delete of Y gives the same: Y leaves the grid, one `media.deleted` names Y and Y's file is in `gallery_right_after` (`del-003`); a repeated delete sends no second notice (`del-002`, `del-004`). Variant on a third item Z: with the fault injector armed to fail the next removal (`fault: {fail: remove, nth: 1}`), the single delete of Z still answers deleted, the fault log shows no removal attempted and the daemon log gains no removal failure line (`del-015`); the fault is disarmed before any sweep runs.

### flow:msti-api-delete-removes-file
**Criteria:** MSTI-C-003.2, MSTI-C-003.4, MSTI-C-003.6
**Preconditions:** an API video V created by an ungranted key and completed, comfy-stub outputting `video-with-metadata.mp4`; its media item M; the orphan sweep never run during the method.
**Steps:**
```yaml
- api: {call: storage_summary, save: before}
- http: {as: ungranted, method: DELETE, path: "/v1/videos/$V", save: answer}
- probe: {storage: files, save: at_answer}
- api: {call: storage_summary, save: after}
- events: {for: media.deleted, save: notices}
```
**Observed:** `at_answer`, taken right after the answer arrives and before any sweep, does not hold M's file (MSTI-C-003.2, `del-009`); exactly one `media.deleted` names M, and it arrives no later than 1 s after the answer (MSTI-C-003.4); `after` counts one item and its bytes fewer than `before` (MSTI-C-003.6).

### flow:msti-api-delete-pinned
**Criteria:** MSTI-C-003.3
**Preconditions:** an API video V, completed, its media item M; the reference hook adds a message to chat C referencing M; a with-media export of C started by the contract client reading 1 MiB every 50 ms; the orphan grace period shortened through its test setting.
**Steps:**
```yaml
- http: {as: ungranted, method: DELETE, path: "/v1/videos/$V", at: "after the export's first 1 MiB", save: answer}
- probe: {storage: files, save: at_answer}
- await: {export: end, save: archive}
- run: {orphan_sweep: {grace_ms: "shortened"}, after: "grace passed"}
- probe: {storage: files, save: after_grace}
```
**Observed:** `answer` is the deleted answer; M's file is in `at_answer`; the export finishes and its entry for M has M's byte size and SHA-256 (gallery `--inspect`); M's file is gone from `after_grace` (`del-010`).

### flow:msti-api-delete-parent-read
**Criteria:** MSTI-C-003.5
**Preconditions:** an API video V with prompt "a lighthouse at dusk", completed; its media item M.
**Steps:**
```yaml
- http: {as: ungranted, method: DELETE, path: "/v1/videos/$V"}
- api: {call: media_read, as: owner, item: M, save: read}
```
**Observed:** `read` answers deleted, with prompt "a lighthouse at dusk" and mode `text_to_video` (or the mode V was created with).

### flow:msti-api-delete-interrupted
**Criteria:** MSTI-C-003.7
**Preconditions:** an API video V, completed, its media item M; the fault injector set to fail the first media record write that marks M deleted (`fault: {fail: record_write, nth: 1, match: "mark deleted"}`).
**Steps:**
```yaml
- http: {as: ungranted, method: DELETE, path: "/v1/videos/$V", save: answer}
- daemon: {crash_image: save}
- daemon: {start_from: crash_image}
- probe: {storage: files, save: after_start}
- api: {call: media_read, as: owner, item: M, save: read}
```
**Observed:** precondition evidence: in the crash image V's API record carries its deleted marker and M is not marked deleted; after the start, with no orphan sweep run and the grace period at its shipped value, M reads deleted and its file is not in `after_start`; V answers 404 `not_found`.

### flow:msti-import-rollback-deletes
**Criteria:** MSTI-C-003.8
**Preconditions:** gallery's `import-bomb-lying.turbollm-chat.zip` (two 1.5 GiB entries register before the third crosses `value:mggl.import.max_bytes`); store snapshot before.
**Steps:**
```yaml
- api: {call: chat_import, file: import-bomb-lying.turbollm-chat.zip, save: answer}
- api: {call: media_list, save: listed}
- events: {for: [media.added, media.deleted], save: notices}
```
**Observed:** `answer` is refused as too large; the event log shows two `media.added` and then exactly one `media.deleted` for each of the two items; both read deleted; neither is listed or counted (`del-008`).

### flow:msti-chat-delete-last-reference
**Criteria:** MSTI-C-003.9
**Preconditions:** chat C, the only chat whose message references item X; the orphan grace period shortened.
**Steps:**
```yaml
- http: {as: owner, method: DELETE, path: "/api/v1/conversations/$C"}
- probe: {storage: files, save: right_after}
- run: {orphan_sweep: {grace_ms: "shortened"}, before: "grace passed"}
- probe: {storage: files, save: before_grace}
- run: {orphan_sweep: {grace_ms: "shortened"}, after: "grace passed"}
- probe: {storage: files, save: after_grace}
```
**Observed:** exactly one `media.deleted` names X; X's file is in `right_after` and `before_grace` and not in `after_grace` (`del-005`). The retention sweep removing a routine run's conversation gives the same (`del-006`).

### flow:msti-api-delete-removal-fails
**Criteria:** MSTI-C-003.10, MSTI-C-003.11, MSTI-C-003.12
**Preconditions:** an API video V with prompt "a lighthouse at dusk", created by an ungranted key and completed, comfy-stub outputting `video-with-metadata.mp4`; its media item M; the orphan grace period shortened through its test setting; no sweep run before the step that names one; the daemon log capture and the event log.
**Steps:**
```yaml
- api: {call: storage_summary, save: before}
- log: {mark: arm}
- fault: {fail: remove, nth: 1}
- http: {as: ungranted, method: DELETE, path: "/v1/videos/$V", save: answer}
- probe: {storage: files, save: at_answer}
- http: {as: ungranted, method: GET, path: "/v1/videos/$V", save: retrieve}
- http: {as: ungranted, method: DELETE, path: "/v1/videos/$V", save: repeat}
- api: {call: media_read, as: owner, item: M, save: read}
- api: {call: storage_summary, save: after}
- log: {read: daemon, since: arm, save: lines}
- run: {orphan_sweep: {grace_ms: "shortened"}, after: "grace passed"}
- probe: {storage: files, save: after_grace}
```
**Observed:** the fault log shows the removal of M's file was attempted and failed (otherwise the run fails). `answer` is 200 with the body `{ id, object: "video.deleted", deleted: true }`, its `id` being V's, and no other field, never a server error; `retrieve` answers 404 with code `not_found`; `repeat` answers 404 `not_found` (MGAP-C-044.4) (MSTI-C-003.10, `msti_delete_effect/del-013`). Exactly one `media.deleted` names M; `read` answers deleted; `after` counts one item fewer than `before`; M's file is in `at_answer` and not in `after_grace` (MSTI-C-003.11). `lines` holds exactly one line that names M's media ID and the failed removal (the injected I/O error), and no line holds the prompt "a lighthouse at dusk" or bytes of the file (MSTI-C-003.12). Control: the same delete of a second video with no fault removes its file before the answer and writes no removal failure line (`del-009`). Negative control: on `base` `answer` is a server error, which this method fails.

### inspect:msti-one-delete-operation
**Criteria:** MSTI-C-003.1, MSTI-C-003.2
**Procedure:** on the candidate, search the daemon's production source for every write of a media record's deleted marker and every removal of a file from media storage, and list the callers of the store's delete operation.
**Observed:** the deleted marker is written in one place, the store's delete operation; files are removed from media storage only by that operation (when asked to remove now) and by the orphan sweep and the start-up cleanup of MSTI-C-102; the callers are the single delete, the gallery delete, the last-reference rule, the retention sweep, the forwarded delete, the import rollback and the API video delete, and only the API video delete asks for removal now; a failed removal is handled inside that operation (the mark and the notice stand, one log line, the file left to the orphan sweep, the item reported deleted) and is never thrown to the API's delete (`del-001` to `del-015`).

### contract:msti-parent-file-read
**Criteria:** MSTI-C-004.1, MSTI-C-004.2
**Preconditions:** registered image I (`image-4096.png`) and video V (`video-with-metadata.mp4`).
**Steps:**
```yaml
- http: {as: owner, method: GET, path: "/api/v1/media/$I/file", save: image}
- http: {as: owner, method: GET, path: "/api/v1/media/$V/file", headers: {range: "bytes=100-199"}, save: ranged}
- http: {as: owner, method: GET, path: "/api/v1/media/$V/file", headers: {range: "bytes=20000-"}, save: past_end}
```
**Observed:** each answer equals `msti_serve_answer` for its input: `image` 200 with the stored bytes, `content-type: image/png`, `content-length: 4096`, `nosniff` (`sa-001`); `ranged` and `past_end` 200 with the whole file and no `content-range` (`sa-002`, `sa-003`).

### contract:msti-gallery-ranges
**Criteria:** MSTI-C-004.3, MSTI-C-004.4, MSTI-C-004.5, MSTI-C-004.6
**Preconditions:** registered video V (`video-with-metadata.mp4`, 16707 bytes); a fresh view address for each request.
**Steps:**
```yaml
- forEach: {case: [sa-004, sa-005, sa-006, sa-007, sa-008, sa-009, sa-010, sa-013, sa-014]}
- http: {as: owner, method: POST, path: "/api/v1/media/$V/address", body: {purpose: view}, save: address}
- http: {method: GET, path: $address.url, headers: "the case's range and If-Range, with the case's media ID replaced by V", save: answer}
```
**Observed:** each answer's status, listed headers and body bytes equal the case's expectation with V's ID as the validator (a 416 also with its empty body and absent headers, as contract:msti-unsatisfiable-form reads them): bytes 100 to 199 give 206 with exactly those 100 bytes and `content-range: bytes 100-199/16707` (MSTI-C-004.3); a range past the end gives 416 with `content-range: bytes */16707` (MSTI-C-004.4); every 200 and 206 carries the validator, `accept-ranges: bytes` and `cache-control: no-store` (MSTI-C-004.5); an `If-Range` other than the validator gives 200 with the whole file (MSTI-C-004.6).

### contract:msti-gallery-disposition
**Criteria:** MSTI-C-004.7
**Preconditions:** a done job's video V with a known mode and created time; page time zone `Europe/Berlin` sent with the address request.
**Steps:**
```yaml
- http: {as: owner, method: POST, path: "/api/v1/media/$V/address", body: {purpose: download, tz: Europe/Berlin}, save: download}
- http: {method: GET, path: $download.url, save: downloaded}
- http: {as: owner, method: POST, path: "/api/v1/media/$V/address", body: {purpose: view}, save: view}
- http: {method: GET, path: $view.url, save: viewed}
```
**Observed:** `downloaded` carries `content-disposition: attachment` with the file name `value:mggl.download.name` gives for V (vector `mggl_download_name` with V's record) (`sa-011`); `viewed` carries `content-disposition: inline` (`sa-008`); both bodies equal the stored file.

### contract:msti-download-spend
**Criteria:** MSTI-C-004.8
**Preconditions:** registered video V (`video-with-metadata.mp4`); one download address.
**Steps:**
```yaml
- http: {method: GET, path: $download.url, read_bytes: 8000, then: close}
- http: {method: GET, path: $download.url, headers: {range: "bytes=8000-"}, save: resumed}
- http: {method: GET, path: $download.url, save: after_last_byte}
```
**Observed:** `resumed` answers 206 with bytes 8000 to the end (`sa-012`); `after_last_byte` answers 404 once `resumed` had delivered the last byte.

### contract:msti-deleted-serve
**Criteria:** MSTI-C-004.12
**Preconditions:** registered video V with a view address issued; then V deleted through the parent delete.
**Steps:**
```yaml
- http: {method: GET, path: $view.url, save: gallery}
- http: {as: owner, method: GET, path: "/api/v1/media/$V/file", save: parent}
```
**Observed:** `gallery` answers 404 (`sa-018`); `parent` answers 404 with code `not_found` (`sa-019`). An API video deleted through `/v1/videos` answers its content 404 `not_found` (`sa-020`).

### contract:msti-api-content-headers
**Criteria:** MSTI-C-004.9, MSTI-C-004.10, MSTI-C-004.11
**Preconditions:** API videos created by an ungranted key and completed: W with comfy-stub outputting `video-small.webm`, P with `video-with-metadata.mp4`.
**Steps:**
```yaml
- http: {as: ungranted, method: GET, path: "/v1/videos/$W/content", save: webm}
- http: {as: ungranted, method: GET, path: "/v1/videos/$P/content", save: mp4}
- http: {as: ungranted, method: GET, path: "/v1/videos/$P/content", headers: {range: "bytes=1000-1999"}, save: ranged}
- http: {as: ungranted, method: GET, path: "/v1/videos/$P/content", headers: {range: "bytes=20000-"}, save: past_end}
```
**Observed:** `webm` answers 200 with `content-type: video/webm`, `x-content-type-options: nosniff` and the fixture's bytes (MSTI-C-004.9, MSTI-C-004.10, `sa-015`); `mp4` answers `video/mp4` with `nosniff`; `ranged` 206 with those bytes and `nosniff` (`sa-016`); `past_end` 416 with `content-range: bytes */16707` (MSTI-C-004.11, `sa-017`).

### contract:msti-unsatisfiable-form
**Criteria:** MSTI-C-004.14
**Preconditions:** registered video V (`video-with-metadata.mp4`, 16707 bytes); API videos created by an ungranted key and completed: P with comfy-stub outputting `video-with-metadata.mp4`, W with `video-small.webm` (4096 bytes); a fresh gallery address for each gallery request; the HTTP client keeps every response header and reads each body to its end.
**Steps:**
```yaml
- forEach: {case: [sa-005, sa-006, sa-021, sa-017, sa-022]}
- http: {as: owner, method: POST, path: "/api/v1/media/$V/address", body: {purpose: "view for gallery_view, download for gallery_download"}, when: "the case's route is a gallery route", save: address}
- http: {as: ungranted, method: GET, path: "$address.url, or /v1/videos/<P, or W for a 4096-byte case>/content", headers: {range: "the case's range"}, save: answer}
```
**Observed:** each answer equals the case's expectation of `msti_serve_answer`: status 416; `content-range` equal to `bytes */<size>` of that item; a body of zero bytes (no byte read before the end of the response, any `content-length` reading 0); and none of the case's `absent_headers` present (no content type, `nosniff`, disposition, validator, cache rule or `accept-ranges`) (MSTI-C-004.14). The same requests on `base` give the same answers, which the characterisation check pins. A download address answered 416 still serves a later whole-file request (no last byte was delivered).

### measure:msti-serve-memory
**Criteria:** MSTI-C-004.13
**Device:** the desktop test host with at least 8 GiB of memory; the daemon as a release build.
**Procedure:** store `video-1gib.mp4` as a registered item G and, through comfy-stub, as the output of an API video Q created by an ungranted key. With the memory probe sampling the daemon every 100 ms, read G through the parent media file read, G through a gallery download address, and Q through the API content, one at a time, each by a client reading 1 MiB every 5 ms; take the SHA-256 of each body. Repeat 3 times.
**Reports:** for each route and run, the daemon's peak resident memory minus its resident memory just before the read began, and the body's SHA-256. Pass: every body's SHA-256 equals the stored file's, and every growth is at most `value:mggl.export.max_memory_bytes`.

### inspect:msti-one-serve-step
**Criteria:** MSTI-C-004.1, MSTI-C-004.9, MSTI-C-004.10, MSTI-C-004.13
**Procedure:** on the candidate, list every daemon route that answers bytes read from this machine's media storage, and every place that builds a response from a stored media file read.
**Observed:** the parent's media file read, the gallery's transfer address and the API's video content each answer through the one serve step; no other code builds a response from a media storage read (the forwarding host stream, thumbnails and exports are outside it); ranges are parsed by the one existing byte-range parser; the serve step streams from media storage and reads no whole file into memory.

### flow:msti-chat-video-source
**Criteria:** MSTI-C-005.1, MSTI-C-005.2
**Preconditions:** comfy-stub outputs `video-seek.mp4`; a chat in tab B1; net-capture of the browser on.
**Steps:**
```yaml
- browser: {open: chat, send: "/video a lighthouse at dusk"}
- waitForEvent: {job: last, end: true}
- assertVisible: {id: mgch.result.video}
- readText: {id: mgch.result.video, attribute: src, save: source}
- browser: {element: mgch.result.video, set: {currentTime: "half its duration"}}
- wait: {until: "the element reports it can play at the new position", timeout_s: 30}
```
**Observed:** `source` is a gallery view address (it starts with the transfer path and was issued by an address request with purpose `view`); the browser made no request to the parent media file read (`/api/v1/media/<id>/file`) for the item (MSTI-C-005.1); after the seek the browser sent a request to the view address with a `Range` whose first byte is past the bytes already received, and it was answered 206 (MSTI-C-005.2). The browser page's memory (memory probe) grows by less than the file's size.

### flow:msti-chat-image-bytes
**Criteria:** MSTI-C-005.3
**Preconditions:** comfy-stub outputs `output-with-metadata.png`; a chat in tab B1.
**Steps:**
```yaml
- browser: {open: chat, send: "/image a red fox"}
- waitForEvent: {job: last, end: true}
- assertVisible: {id: mgch.result.image}
- browser: {element: mgch.result.image, read: source_bytes, save: shown}
```
**Observed:** the bytes behind the shown image's source have the SHA-256 of the stored file (storage probe) and of the fixture.

### contract:msti-api-visibility
**Criteria:** MSTI-C-006.1, MSTI-C-006.2, MSTI-C-006.3
**Preconditions:** remote-access credentials A and B, both with `media:generate`; video VA created by A and completed, video VB created by B; comfy-stub outputting `video-with-metadata.mp4`.
**Steps:**
```yaml
- http: {as: B, method: GET, path: "/v1/videos/$VA/content", save: b_content}
- http: {as: B, method: GET, path: "/v1/videos/00000000-0000-4000-8000-000000000000/content", save: unknown_content}
- http: {as: B, method: GET, path: "/v1/videos", save: b_list}
- http: {as: loopback, method: GET, path: "/v1/videos/$VA", save: local_retrieve}
- http: {as: loopback, method: GET, path: "/v1/videos", save: local_list}
- http: {as: loopback, method: GET, path: "/v1/videos/$VA/content", save: local_content}
```
**Observed:** `b_content` answers 404 with code `not_found`, the same status, code and body shape as `unknown_content` apart from the ID (MSTI-C-006.1, `msti_visibility/vis-006`); `b_list` holds VB and no video A created, on every page (MSTI-C-006.2); `local_retrieve` returns VA, `local_list` holds VA and VB, and `local_content` answers 200 with VA's bytes (MSTI-C-006.3, `vis-002`). Nothing changes: VA's job and media read the same afterwards.

### contract:msti-parent-read-remote
**Criteria:** MSTI-C-006.4
**Preconditions:** as contract:msti-api-visibility; VA's media item MA.
**Steps:**
```yaml
- http: {as: B, method: GET, path: "/api/v1/media/$MA", save: record}
- http: {as: B, method: GET, path: "/api/v1/media/$MA/file", save: file}
```
**Observed:** `record` returns MA's record and `file` its bytes (`vis-008`); a Turbo Link token reading the host's own item gets not found (`vis-010`, MGEN-C-071.1).

### contract:msti-api-permission
**Criteria:** MSTI-C-006.5
**Preconditions:** remote-access credential N without `media:generate`; video VA by A, completed.
**Steps:**
```yaml
- forEach: {call: [create, retrieve, list, content, delete]}
- http: {as: N, endpoint: $call, video: $VA, save: answer}
```
**Observed:** every answer is the permission refusal of MGAP-C-070 (status, code and body as that criterion's contract states); the create made no job; VA, its job and its media item read the same before and after.

### contract:msti-api-own-object
**Criteria:** MSTI-C-006.6
**Preconditions:** remote credential A creates video VA; comfy-stub holds its render at step 3 of 10.
**Steps:**
```yaml
- stub: {hold: $VA, atStep: 3}
- http: {as: A, method: GET, path: "/v1/videos/$VA", save: own}
- http: {as: ungranted, method: GET, path: "/v1/videos/$VA", save: other}
```
**Observed:** `own` and `other` have the same `status` (`in_progress`), the same `progress` and the same `turbollm` fields, field by field; `own` is not refused (`vis-005`). Repeated after the job ends: both read `completed` alike.

### inspect:msti-one-visibility-rule
**Criteria:** MSTI-C-006.1, MSTI-C-006.6
**Procedure:** on the candidate, read the API's video endpoints and the parent's access module.
**Observed:** the "own records only" decision is made by the parent's access rule, which the API calls asking for own records only; the API's video code compares no record creator with the caller itself; each video's job is read with the caller's credential, never as the owner; the parent's media routes do not ask for own records only (`vis-001` to `vis-012`).

### flow:msti-job-done-write-fails
**Criteria:** MSTI-C-007.1, MSTI-C-007.2
**Preconditions:** comfy-stub outputs `output-with-metadata.png` and `output-second.png` for one job; one item E stored before; store snapshot `before`; the event log.
**Steps:**
```yaml
- fault: {fail: done_write, nth: 1}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "two foxes"}, save: job}
- waitForEvent: {job: $job, end: true, timeout_s: 60}
- api: {call: job_status, job: $job, save: status}
- probe: {storage: all, save: right_after}
- snapshot: {store: after}
```
**Observed:** the fault log shows the `done` write of `job` failed and names the media IDs of both outputs' moves (otherwise the run fails). `status` is not `done` and lists no media IDs; no media read, listing or summary shows an item for either output ID, and no `media.added` names one (MSTI-C-007.1); `right_after`, taken before any orphan sweep can run, holds no file of either output and no new temporary name (MSTI-C-007.2); `msti_store_judge` passes with fault `done_write` (`sj-026`). Control: the next job, with no fault, ends `done` with both items shown (`sj-002`). Negative control: on `base`, which writes `done` after the items are committed and announced, the outputs stay listed and announced (`sj-028`), so this method fails there.

### flow:msti-restart-at-done-write
**Criteria:** MSTI-C-007.3
**Preconditions:** comfy-stub outputs `output-with-metadata.png` and `output-second.png` for one job; one item E stored before; store snapshot `before`.
**Steps:**
```yaml
- fault: {crash_image_at: before_done_write, nth: 1}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "two foxes"}, save: job}
- await: {fault: imaged}
- daemon: {start_from: crash_image}
- api: {call: job_status, job: $job, save: status}
- snapshot: {store: after}
```
**Observed:** precondition evidence: the fault log shows the crash image taken at `job`'s `done` write, after both outputs' moves (otherwise the run fails). After the start, `status` reads `interrupted` with no media IDs; no read, listing or summary shows an item for either output, no `media.added` or `media.deleted` names one, and media storage holds no file of either (MSTI-C-007.3); `msti_store_judge` passes with fault `restart_at_done_write` (`sj-030`; a job read `done` fails as `sj-031`, a not-visible record left behind as `sj-032`).

### flow:msti-job-read-while-saving
**Criteria:** MSTI-C-007.4
**Preconditions:** comfy-stub outputs `output-with-metadata.png` and `output-second.png` for one job; every move into place delayed by 200 ms; a second contract client subscribed to the job's event stream that, on the event in which the job reads `done`, at once reads every media ID it names.
**Steps:**
```yaml
- fault: {delay_moves_ms: 200}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "two foxes"}, save: job}
- api: {every_ms: 5, until: "the job has ended", do: [{call: job_status, job: $job, save: status}, {call: media_list, save: listed}, {call: media_file_read, items: "the media IDs of status when it reads done", save: reads}]}
```
**Observed:** in every poll, either `status` is not `done` and `listed` holds no output ID from the fault log, or `status` is `done`, names exactly the two output IDs, and each of `reads` returns its whole file with the SHA-256 of its fixture; every read the event-stream client made on the `done` event succeeds alike (MSTI-C-007.4). Repeated 20 times; any poll outside those two shapes fails the method. Concurrency: run while two registrations of `image-8mib-1.png` and `image-8mib-2.png` store at the same time: the same observation for the job. Code reading: inspect:msti-done-with-items.

### flow:msti-cancel-while-saving
**Criteria:** MSTI-C-008.3
**Preconditions:** comfy-stub outputs `output-with-metadata.png` and `output-second.png` for one job; one item E stored before; store snapshot `before`; the event log.
**Steps:**
```yaml
- forEach: {hold: [{hold: before_move, nth: 1}, {hold: after_move, nth: 1}, {hold: after_move, nth: 2}]}
- fault: $hold
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "two foxes"}, save: job}
- await: {fault: held}
- api: {call: cancel, as: owner, job: $job, save: cancel_answer}
- fault: {release: all}
- waitForEvent: {job: $job, end: true, timeout_s: 60}
- api: {call: job_status, job: $job, save: status}
- probe: {storage: all, save: right_after}
- snapshot: {store: after}
```
**Observed:** for each hold point (the last one after both outputs are in place), `cancel_answer` and `status` read `cancelled` and `status` lists no media IDs; no `media.added` names an output ID from the fault log, and none is listed, readable or counted (MSTI-C-008.3); `right_after`, taken before any orphan sweep, holds no file of either output; `msti_store_judge` passes with fault `cancel_while_saving` (`sj-033`; outputs still stored fail as `sj-034`, an end of `failed` as `sj-035`). Race: 20 runs with `delay_moves_ms: 200` and the cancel sent at a random moment from the first move to 600 ms after it: each run ends either `cancelled` with no item kept, or `done` with both items shown and a cancel answer of `done` (MGEN-C-043, the cancel came after `done`); never `cancelled` with an item kept.

### flow:msti-api-delete-while-saving
**Criteria:** MSTI-C-008.1, MSTI-C-008.2, MSTI-C-008.4
**Preconditions:** comfy-stub outputs `video-with-metadata.mp4`; one item E stored before; store snapshot `before`; the orphan sweep never run during the method; the event log.
**Steps:**
```yaml
- forEach: {hold: [{hold: before_move, nth: 1}, {hold: after_move, nth: 1}]}
- fault: $hold
- http: {as: ungranted, method: POST, path: "/v1/videos", body: {prompt: "a lighthouse at dusk"}, save: video}
- await: {fault: held}
- http: {as: ungranted, method: DELETE, path: "/v1/videos/$video.id", wait: false, save: delete_pending}
- wait: {seconds: 1}
- fault: {release: all}
- http: {await: $delete_pending, save: answer}
- probe: {storage: all, save: right_after}
- api: {call: media_list, filter: {origin: api}, pages: all, save: api_list}
- api: {call: media_list, pages: all, save: all_list}
- api: {call: storage_summary, save: summary}
- http: {as: ungranted, method: GET, path: "/v1/videos/$video.id/content", save: content}
- api: {call: job_status, as: owner, job: $video.id, save: status}
- snapshot: {store: after}
```
**Observed:** for each hold point, `answer` is 200 with the body `{ id: <video ID>, object: "video.deleted", deleted: true }` and `content` answers 404 with code `not_found` (MSTI-C-008.4); neither `api_list` nor `all_list` holds the output's media ID from the fault log, `summary` equals its `before` value and no `media.added` names it (MSTI-C-008.1); `right_after`, taken before any orphan sweep can run, holds no file of the output and no new temporary name (MSTI-C-008.2); `status` reads `cancelled` with no media IDs; `msti_store_judge` passes with fault `cancel_while_saving` (`sj-033`). Negative control: on `base` the output is stored after the delete and stays listed under origin `api` (`sj-034`), so this method fails there. Control: a delete that arrives after the job reads `done` deletes its item through the delete path and removes its file at once (flow:msti-api-delete-removes-file).

### inspect:msti-done-with-items
**Criteria:** MSTI-C-002.13, MSTI-C-007.1, MSTI-C-007.4, MSTI-C-008.3
**Procedure:** on the candidate, read the store's save of a job's outputs, the job runner's end of a save, the queue's cancel, and the store's registration with a deferred chat reference.
**Observed:** the job's `done` write runs inside the one transaction that makes the job's records visible, and nothing announces the items or publishes the job's `done` before that transaction commits; inside that transaction, before anything is made visible, the store checks whether the job was cancelled and, when it was, rolls back as a failed move does (records removed, staged and moved files deleted) and the job ends `cancelled`; a failure of the `done` write rolls back the same way; the job runner writes no second `done` after the store returns; a registration with a deferred reference adds its in-memory hold only after that transaction commits, and a failed registration adds none. Evidence: file and line of each step. Negative control: on `base` the `done` write is in `job-runner.ts` after `storeOutputs` returns, and the hold is added in `media-store.ts` before the record transaction.
