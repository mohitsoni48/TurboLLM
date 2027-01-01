# Checks · downloads safety

How every criterion of `common.md` and `web.md` of downloads-safety is observed (`android.md` is a stub with no criteria). Each method names the criteria it proves, its preconditions, its steps and what is observed. Rules with many cases are vectors in `vectors/`, checked by `tools/reference/dlsf_*.py`; a contract or flow that cites a vector case must observe the same outcome in the running daemon. Steps select UI by test ID only (`test-ids.json`) and take text from the spec's Strings table (`${string:<key>}`), so the test author can bind them to any stack.

Pass rules for every method: a criterion passes only when every listed observation holds in one run; a timeout, a missing event or a harness error is a failure, never a skip. Limits come from the Values table (`value:<key>`), never from the method. A characterisation criterion is also run against the baseline build: an observation that the baseline build fails means the method, not the refactor, is wrong, and is reported, never waived.

## Harness

Everything in media-generation's harness (`specs/media-generation/validation/checks.md`, Harness: link-pair, contract client, net-capture, browser driver, chat-model, restarts) is used as defined there, plus:

- **baseline build**: the daemon and web UI built from the base of this feature's branch, before any downloads-safety change, run on the same fixtures. Characterisation methods run on it once to show the check passes on today's behaviour.
- **download harness**: the daemon's model download manager, made with the seams DLSF-C-103 names: its HTTP source (the source stub below), its free-space reading (a value the test sets per folder, or the real volume where a method says so) and its clock and timer source (a manual clock the test advances). Its library rescan and settled observer are recording doubles the test can make throw. A fresh model folder and daemon data folder per test. Operations are the manager's own (enqueue a repo file, a raw address, a whole folder or a media model set; pause, resume, cancel, remove, pause all, stop, list, provenance) or the daemon's existing download routes, which call them. **restart** stops the manager (or hard-kills the daemon for crash cases) and makes a new one on the same data folder.
- **source stub**: HTTP servers on loopback answering as several origins: `huggingface.co` (the Hugging Face origin, reached through net-capture's name routing over TLS with the test certificate authority the daemon trusts in test builds), `cdn-lfs.dlsf.test`, `raw.dlsf.test`, `other.dlsf.test` and `models.dlsf.test`. Each serves fixture files with byte ranges, and per file can: send a strong ETag, a weak ETag, a Last-Modified, or none; ignore `Range`; answer a ranged request 416 with or without `bytes */<n>`; switch to another version (new bytes, new ETag) after a set request; answer a 206 that starts at another byte, stops short or names another full length; close the connection after a set byte count; send no length; throttle to a set rate; hold the body until released; and answer a chain of redirects. It records every request (origin, path, headers including `Authorization`, `Range`, `If-Range` and `Accept-Encoding`) and the bytes it sent.
- **fs-intercept**: wraps the daemon process's file-system calls on named paths (presence checks, opens, writes, closes, renames, links and removals, in every form the daemon uses) so a test can run an action immediately before or after a chosen call, or make a chosen call fail with a given error. It records every call on those paths in order.
- **slow volume**: a folder on a file system whose write rate the test sets (a rate-limited loopback device or write-throttling layer); the model folder is put there.
- **small volume**: a size-limited file system with a test-set free space that a filler file can use up mid-download.
- **memory probe**: samples a process's resident memory every 50 ms. Extra memory is the peak during the operation minus the level just before it started (Terms).
- **log probe**: captures every line the daemon writes to its log, with time and level. Every warning a method expects is also judged by the rule of `dlsf_warning_line` (one line, `[downloads]` prefix, the download ID where one row is concerned, a reason, and none of the run's secrets: the Hugging Face token `hf_DLSFTESTTOKEN0000` and every source address of the run).
- **staging probe**: lists every file under the daemon's data folder and its temporary folders, with sizes, before and after a request.
- **auto-tune fixture**: an auto-tune of the chat-model fixture run to completion through the existing auto-tune action, leaving the results dialog with a winning profile; the run log read (`GET` of the existing run log route) answers its log. The **held-result** variant restarts the daemon after the run finishes, so the results dialog comes back from the held result with no run log in memory.
- **archives**: `python3 -B tools/reference/dlsf_fixtures.py --zips <dir> --install-marker <marker file name> --engine-program <program>` writes `<case-id>.zip` for every case of `vectors/dlsf_zip_verdict.json`; `<program>` is the stand-in engine program the existing engine zip tests install (any program the engine probe accepts) and `<marker file name>` each of the app's install marker names in turn. `--large <dir>` writes `model-1gib.gguf`, `engine-stored-1536mib.zip`, `release-stored-1536mib.zip` and `release-deflated-1536mib.zip` and prints their SHA-256s, plus `release-link-2gib.zip` (DLSF-C-043.4: zv-016's members and a deflated link member declaring and producing `value:dlsf.zip.max_entry_bytes` of text) with the files it must write. The engine zip upload installs only the members the installer selects on Linux (every member of the server binary's folder and Linux shared libraries elsewhere, DLSF-SF-3), which the `written` lists of the upload cases follow; every upload method therefore runs on Linux, as release extraction does. Committed fixtures (`fixtures/`, `--check` fails on drift): `download-list-before.json`, the download list as the version before this refactor writes it, and `gguf-one-tensor.gguf`.
- **no-link volume**: a folder on a file system that cannot make hard links: a FAT32 image mounted as the model folder (a loop device on Linux, a disk image on macOS). In the unit suite the same method may instead run with fs-intercept failing every hard-link call on the model folder, once each with `EPERM`, `ENOTSUP` and `ENOSYS`; the method also runs once on the real FAT32 volume in the volume job, and both must pass.
- **child-process daemon**: the daemon run as a child process on the test's data folder, so fs-intercept's hook can kill it with `SIGKILL` between two named calls; restart starts a new child on the same folder.
- **host-media read**: the contract client's `GET` of the media host's media file read on its API (`/api/v1/media/<id>/file`, owner credential) and on the Turbo Link façade (`/api/link/v1/media/<id>/file`, a link token of the paired device), with any `Range` and `If-Range` the step names.
- **stall link-pair**: link-pair with F made with the media module's manual clock and scheduler (DLSF-C-109), and the link proxy able to hold H's answer before its headers, hold its body after a set byte count until released, and pace its body (one chunk per manual or real interval the step names). net-capture records when F's response to the browser ends and how many bytes it carried, and whether H's read was aborted.
- **release extraction**: the daemon extracts a release `.zip` itself only where it has no system extraction tool for it (Linux and the phone daemon; macOS uses its archive tool and Windows its own); release methods run on Linux, and once on the phone daemon, through the existing release install job with its download served by the source stub.

## Feasibility in the shipped app

Checked at revision 3 against the branch holding every media-generation part, and for the items added or edited at revision 7 against the base branch this feature now builds on, so every check can fail for the reason it names:

- `turbollm/src/downloads/downloads.ts`, `http-get.ts`: the download manager and its HTTP client exist with every characterised behaviour (`.part` beside the destination, `Range` plus `If-Range` on the strong validator, `fileVersion` checks, the 416 settle, media rows restarting on change, size, checksum, truncation and full-disk failures, the disk rule with the 1.1 margin rounded up, held rows, `download_in_progress`, 200 finished rows, 4096 folder files, a 15 s held rescan, provenance by destination, the manifest written through a temporary file and restored as paused, identity encoding, 20 redirects, credentials dropped on a cross-origin redirect, 10 s and 300 s timeouts). The new outcomes are observable and fail today: `finish()` checks `existsSync` and then `renameSync`, so a file created between them is replaced (contract:dlsf-never-replace step 2 fails); the rescan, the settled observer, the provenance write, the manifest write and the later `.part` removal each swallow their error in an empty `catch` (contract:dlsf-failure-warnings fails on the missing warning); the HTTP source is a module-level `setDownloadGetForTests` seam, free space is read with `statfsSync` and time from `Date.now()` and `setTimeout` (inspect:dlsf-download-seams fails); a media row restarting on change calls `run()` again with no once-per-attempt bound (contract:dlsf-changed-source counts requests).
- `turbollm/src/media/workflows/model-downloads.ts`: progress pacing reads `Date.now()` and schedules with `setTimeout`, not the media module's clock in `turbollm/src/media/clock.ts` (contract:dlsf-media-progress-pacing's manual-clock steps fail, and inspect:dlsf-media-pacing-clock).
- `turbollm/src/api/diagnostics-routes.ts` (`GET /api/v1/bench/log`, `no_bench_log`, the `autotune-<model>-<date>.json` disposition), `turbollm/web/src/lib/api.ts` (`downloadWithAuth` fetches the log with the API key and saves it through an object URL), `turbollm/web/src/screens/models/ModelDetailDialog.tsx` (the results dialog's Save with the run log checkbox, the toasts) and `turbollm/src/bench/bench.ts` (the run log lives in memory; a held result restored after a restart has none, so the no-log case is reachable): no run log address exists, so flow:dlsf-run-log-save fails on the script fetch and the object URL. The results dialog has no test hooks yet; `test-ids.json` names the ones to add.
- `turbollm/src/media/gallery/transfer/media-transfer-routes.ts`, `transfer-tokens.ts`, `byte-range.ts`: the token-gated transfer route, its single-use and bound-key rules and its byte ranges serve local items; the forwarded branch (`hostStream`) always answers 200 with the whole file and no `accept-ranges` or ETag, and `turbollm/src/media/http/media-routes.ts` `/:id/file` and `turbollm/src/media/backend/forwarding/link-media-client.ts` neither send nor honour `Range` (contract:dlsf-forwarded-ranges fails).
- `turbollm/src/api/engine-registry-routes.ts`, `turbollm/src/engines/zip-install.ts`, `zip-reader.ts`, `download.ts`, `release-install.ts`: the upload is read whole (`file.arrayBuffer()`) and both paths parse and inflate from one in-memory buffer (`readZipEntries(buf)`, `extractZipAll(await readFile(archive))`), so the memory measures fail at the large archive sizes; every refusal code, cap, the marker names and the link copy rule exist today. The release `.zip` is extracted by the daemon only on Linux and the phone (`zipExtractor`).
- Revision 7, `turbollm/src/downloads/downloads.ts`: `finish()` still checks `existsSync` then `renameSync` with no link, so contract:dlsf-never-replace-without-links passes its copied case on the baseline and fails the raced one, and contract:dlsf-finish-after-crash cannot reach its window on the baseline (the rename removes the partial name in the same call) while a link-only candidate without the same-file rule ends it `dest_exists`; `restore()` wraps `JSON.parse(readFileSync(manifest))` in an empty `catch` and returns, and the next `persist()` writes over the file, so contract:dlsf-unreadable-download-list fails on the missing warning and the lost bytes.
- Revision 7, `turbollm/src/engines/zip-reader.ts` and `zip-install.ts`: a link's text is inflated whole by `inflateEntry` (up to its declared size), the release path resolves it with `resolve()` (so `./` segments name the library) and the upload path by its file name (`followLink`), so a 4106-byte padded link is written as a copy today and contract:dlsf-zip-link-cap fails on zv-027 and zv-028; a link producing more than it declares throws `zip_too_large` and refuses the whole archive today (zv-029 fails); a stored member's count mismatch is `bad_zip` today (`verifiedMember`), so zv-024 and zv-025 pin it; `pickInstallFiles` selects only the binary's folder and this platform's libraries, hence the Linux-only upload methods and zv-008's member in `bin/`.
- Revision 7, `turbollm/src/media/http/media-routes.ts` (`/:id/file` answers 200 with the whole file, no `accept-ranges` and no ETag) and `turbollm/src/media/backend/forwarding/link-media-client.ts` (`mediaFile` aborts at `TRANSFER_DEADLINE_MS`, 30 minutes, whatever the flow, and has no stall timer): contract:dlsf-host-media-file-ranges and contract:dlsf-forwarded-long-transfer fail today. media-store-integrity's approved check for MSTI-C-004.2 (a ranged media file read answers 200 with the whole file) is not changed by this feature's validation; DLSF-C-108 supersedes that criterion, so the two cannot both pass on a candidate with DLSF-C-108, and contract:dlsf-host-media-file-ranges carries the superseding answer.
- `android/`: the phone daemon runs the same daemon code; no Android-only behaviour is checked, and `android.md` has no criteria.

## Methods

### contract:dlsf-resume-continues
**Criteria:** DLSF-C-001.1, DLSF-C-001.2, DLSF-C-001.3, DLSF-C-001.4, DLSF-C-007.1
**Preconditions:** download harness; source stub serving `owner/repo/model-Q4.gguf` (4 MiB, strong ETag `"a1"`, SHA-256 known to the row through the repo listing) from `huggingface.co`, throttled to 256 KiB/s; a second file `raw.gguf` from `raw.dlsf.test` that ignores `Range`.
**Steps:**
```yaml
- enqueue: {repo: owner/repo, file: model-Q4.gguf, save: row}
- waitFor: {row: $row, received_at_least: 1048576}
- listFolder: {save: during}
- pause: {row: $row}
- assert: {partial_file_size: "== row.received", row_status: paused}
- resume: {row: $row}
- waitFor: {row: $row, status: done}
- enqueue: {url: "https://raw.dlsf.test/raw.gguf", size: 4194304, save: raw}
- waitFor: {row: $raw, received_at_least: 1048576}
- pause: {row: $raw}
- resume: {row: $raw}
- waitFor: {row: $raw, status: done}
- repeat: {first_row: true, tamper: "flip one byte of the partial file while paused", save: tampered}
```
**Observed:** pausing keeps the partial file at the row's received length and the row `paused` (DLSF-C-007.1); the resume request carries `Range: bytes=<partial length>-` and `If-Range: "a1"`, the source sends only the rest, and the finished file's SHA-256 equals the source's (DLSF-C-001.1, vectors `dlsf_resume_reply/rr-001`, `rr-002`); `raw.dlsf.test` answers the resume 200, the partial file is discarded, received restarts from 0 and the finished file's bytes equal the source's (DLSF-C-001.2, `rr-003`); the listing taken while downloading holds `model-Q4.gguf.part` and no `model-Q4.gguf`, and after done the reverse (DLSF-C-001.3, `dlsf_transfer_end/te-001`); with one byte of the prefix flipped, the resumed row ends `error` with `${string:dlsf.error.checksum_failed}` though the source sent correct bytes after the prefix, while the untouched run ends `done` (DLSF-C-001.4, the prefix is hashed). Run on the baseline build too.

### contract:dlsf-restart-restores
**Criteria:** DLSF-C-002.1, DLSF-C-002.2, DLSF-C-002.3, DLSF-C-002.5
**Preconditions:** download harness; source stub throttled; rows: A downloading (`huggingface.co`), B paused with a partial file, C queued, D done, E cancelled, M a media model row of the `text_to_image` set from `models.dlsf.test` part-way.
**Steps:**
```yaml
- restart: {kind: [stop, hard_kill]}
- list: {save: restored}
- resume: {row: A}
- waitFor: {row: A, status: done}
- resume: {row: M}
- sourceStub: {file: M, switch_version: true}
- waitFor: {row: M, settled: true}
```
**Observed:** after either restart A, B, C and M read `paused` with received equal to their partial file's size (0 for C) (DLSF-C-002.1, vectors `dlsf_restore/rl-002`, `rl-003`); D and E are absent (DLSF-C-002.2, `rl-001`); A's resume asks for the bytes from its partial length and finishes with the source's bytes (DLSF-C-002.3); M still belongs to `text_to_image`, its finish requests no rescan, and its source change restarts it from byte 0 rather than failing it (DLSF-C-002.5, `rl-004`). Run on the baseline build too.

### contract:dlsf-legacy-download-list
**Criteria:** DLSF-C-002.4
**Preconditions:** a daemon data folder whose download list is `fixtures/download-list-before.json` with `${model_dir}` and `${comfy_models}` replaced by the test's folders; partial files of 1500 bytes for `model-Q4.gguf` and 700 bytes for `flux-vae.safetensors`, none for `raw.gguf`.
**Steps:**
```yaml
- startDaemon: {build: candidate}
- list: {save: restored}
- pause: {all: true}
- stopDaemon: {}
- startDaemon: {build: baseline, same_data_folder: true}
- list: {save: rolled_back}
```
**Observed:** the candidate restores exactly the three rows of the file, all `paused`, oldest first, with received 0, 1500 and 700, the rows with no file version included, and the media model row keeping its group, no-rescan mark and restart rule (DLSF-C-002.4, vector `dlsf_restore/rl-004`); the baseline build reads the list the candidate wrote and restores the same three rows (DLSF-C-102, both directions).

### contract:dlsf-416-settled
**Criteria:** DLSF-C-003.1, DLSF-C-003.2, DLSF-C-003.3, DLSF-C-003.4
**Preconditions:** download harness; rows each paused with a partial file as long as the source's file: P1 whose partial file matches its SHA-256; P2 whose partial file does not; P3 like P2 whose source then answers the request without a range 416 too. The source answers each resume 416 with `bytes */900` (P1: `bytes */<its length>`).
**Steps:**
```yaml
- resume: {row: P1}
- waitFor: {row: P1, settled: true}
- resume: {row: P2}
- sourceStub: {file: P2, hold_body: true}
- restart: {kind: hard_kill}
- list: {save: during_new_request}
- resume: {row: P2}
- waitFor: {row: P2, settled: true}
- resume: {row: P3}
- waitFor: {row: P3, settled: true}
```
**Observed:** P1 ends `done` with exactly one request made (DLSF-C-003.1, vector `dlsf_resume_reply/rr-005`); P2's partial file is removed and its next request has no `Range` and no `If-Range`, and it finishes with the source's bytes (DLSF-C-003.2, `rr-006`); P2's total reads 900 right after the 416, and also in the list restored by the restart taken while the request without a range was held (DLSF-C-003.3, `rr-006`, `rr-007`); P3 ends `error` with `${string:dlsf.error.http}` naming 416 and no partial file (DLSF-C-003.4, `rr-008`). Run on the baseline build too.

### contract:dlsf-changed-source
**Criteria:** DLSF-C-004.1, DLSF-C-004.2, DLSF-C-004.3, DLSF-C-004.4, DLSF-C-004.5
**Preconditions:** download harness; paused rows with partial files written under ETag `"a1"`: R (repo row with SHA-256), U (raw-address row with SHA-256), S (repo row whose source answers the resume 206 from another byte), M (media model row with SHA-256), H (row from a Hugging Face commit address, `/resolve/<commit>/`).
**Steps:**
```yaml
- sourceStub: {files: [R, U, M], switch_version: {etag: "\"b2\""}}
- sourceStub: {file: S, partial_reply_from: "partial length - 100"}
- sourceStub: {file: H, etag_only_changes: "\"b2\""}
- resume: {rows: [R, U, S, M, H]}
- waitFor: {rows: [R, U, S, M, H], settled: true}
```
**Observed:** R ends `error`, failure `source_changed`, code `file_changed`, `${string:dlsf.error.file_changed_repo}`, no partial file (DLSF-C-004.1, vector `dlsf_resume_reply/rr-009`); U the same with `${string:dlsf.error.file_changed_url}` (DLSF-C-004.2, `rr-010`); S ends `error` with `${string:dlsf.error.not_continuing}` and no partial file (DLSF-C-004.3, `rr-011` to `rr-016` for the other shapes); M is fetched again from byte 0 in the same attempt with exactly one more request, and ends `done` when the new version's SHA-256 is the row's, `error` with `${string:dlsf.error.checksum_failed}` when it is not, never looping when the source changes again (DLSF-C-004.4, `rr-017`, `rr-018`); H is not failed as changed: its 200 is written from byte 0 and its SHA-256 decides (DLSF-C-004.5, `rr-019`, `rr-020`). Run on the baseline build too, except M's request count, which DLSF-C-101 bounds anew.

### contract:dlsf-body-end-failures
**Criteria:** DLSF-C-005.1, DLSF-C-005.2, DLSF-C-005.3, DLSF-C-005.4, DLSF-C-005.5
**Preconditions:** download harness; source stub; a small volume for the full-disk case.
**Steps:**
```yaml
- case: {row: chat, source: "declares 4 MiB, closes after 3 MiB"}
- case: {row: media, source: "declares 4 MiB, closes after 3 MiB", then: try_again}
- case: {row: chat, source: "serves bytes whose SHA-256 differs from the row's"}
- case: {row: "raw gguf-one-tensor.gguf", source: "no length, closes after header + 100 bytes"}
- case: {row: chat, volume: small, free_after_start: 1048576}
```
**Observed:** the short chat body ends with `${string:dlsf.error.size_mismatch}`, failure `network`, received 0 and no partial file (DLSF-C-005.1, vector `dlsf_transfer_end/te-003`); the short media body ends with `${string:dlsf.error.media_incomplete}`, failure `network`, the partial file kept, and Try again asks for `Range: bytes=<3 MiB>-` and finishes (DLSF-C-005.2, `te-004`); the wrong hash ends with `${string:dlsf.error.checksum_failed}`, failure `checksum`, with neither `<name>.part` nor `<name>` in the folder (DLSF-C-005.3, `te-005`, `te-011`); the cut GGUF ends with `${string:dlsf.error.gguf_incomplete}` and its partial file kept (DLSF-C-005.4, `te-006`, `te-007`); the full disk ends with `${string:dlsf.error.storage_full}`, failure `insufficient_disk`, the partial file kept (DLSF-C-005.5, `te-008`). Run on the baseline build too.

### contract:dlsf-disk-rule
**Criteria:** DLSF-C-006.1, DLSF-C-006.2, DLSF-C-006.3, DLSF-C-006.4
**Preconditions:** download harness with the free space supplied per folder; a paused row with 5 GB left on the model folder's volume.
**Steps:**
```yaml
- setFreeSpace: {folder: model, bytes: 16000000000}
- enqueue: {url: "https://raw.dlsf.test/big.gguf", size: 10000000000, save: refused}
- enqueue: {url: "https://raw.dlsf.test/unknown.gguf", size: 0, save: unknown}
- sourceStub: {file: unknown.gguf, content_length: 3000000000}
- setFreeSpace: {folder: model, bytes: 3000000000}
- waitFor: {row: $unknown, settled: true}
- setFreeSpace: {folder: model, bytes: 4000000000}
- resume: {row: paused_5gb, save: resume_refused}
- setFreeSpace: {folder: model, unreadable: true}
- enqueue: {url: "https://raw.dlsf.test/any.gguf", size: 1, save: unreadable}
- repeatInProcess: {managers: 2, free_space: [16000000000, 1000], same_steps: true}
```
**Observed:** the first enqueue is refused with code `insufficient_disk`, `need` 16500000000, `free` 16000000000 and `${string:dlsf.error.insufficient_disk}`, and the list has no new row (DLSF-C-006.1, vectors `dlsf_disk_rule/dr-001` to `dr-003`, `dr-007`); the row of unknown length ends `error`, failure `insufficient_disk`, and the source stub sent no body byte that reached its partial file, which is empty or absent (DLSF-C-006.2, `dr-004`); the resume is refused with code `insufficient_disk` and the row is still `paused` with the same received bytes (DLSF-C-006.3, `dr-005`); the unreadable free space refuses with `${string:dlsf.error.free_space_unreadable}` and the log probe has exactly one warning naming the model folder (DLSF-C-006.4, `dr-006`); two managers in one process with different supplied free spaces each decide by their own value (DLSF-C-103). Run on the baseline build too, except the two-manager step.

### contract:dlsf-cancel-and-stop
**Criteria:** DLSF-C-007.2, DLSF-C-007.3, DLSF-C-007.4, DLSF-C-007.5
**Preconditions:** download harness with the recording settled observer; source stub throttled; fs-intercept on the partial files.
**Steps:**
```yaml
- enqueue: {url: "https://raw.dlsf.test/a.gguf", save: a}
- waitFor: {row: $a, received_at_least: 1048576}
- cancel: {row: $a}
- enqueue: {url: "https://raw.dlsf.test/b.gguf", save: b}
- fsIntercept: {path: "b.gguf.part", delay_open_ms: 2000}
- cancel: {row: $b, before: "the transfer's open of its partial file completes"}
- waitFor: {ms: 3000}
- enqueue: {urls: ["https://raw.dlsf.test/c.gguf", "https://raw.dlsf.test/d.gguf"], save: [c, d]}
- waitFor: {rows: [$c, $d], received_at_least: 1048576}
- stop: {save: stopped_at}
- sample: {partial_files: [c, d], every_ms: 50, for_ms: 3000}
- enqueue: {url: "https://raw.dlsf.test/e.gguf", source: "answers 500", save: e}
- enqueue: {url: "https://raw.dlsf.test/f.gguf", save: f}
- waitFor: {rows: [$e, $f], settled: true}
```
**Observed:** A reads `cancelled` with no partial file (DLSF-C-007.2); B reads `cancelled` and, after its delayed open finished, no `b.gguf.part` exists (DLSF-C-007.2); after the stop call completes, the sizes of `c.gguf.part` and `d.gguf.part` never change and fs-intercept records no write to either after the call returned (DLSF-C-007.3); the settled observer received `cancelled` for A and B (DLSF-C-007.4), `fail` for E and `ok` for F (DLSF-C-007.5). Run on the baseline build too.

### contract:dlsf-one-writer
**Criteria:** DLSF-C-008.1, DLSF-C-008.2, DLSF-C-008.3
**Preconditions:** download harness; a paused repo row P holding `owner/repo/model-Q4.gguf`; a downloading raw row from `raw.dlsf.test/model.gguf`; a failed row F whose file a new row N is downloading.
**Steps:**
```yaml
- enqueue: {repo: owner/repo, file: model-Q4.gguf, save: again}
- enqueue: {url: "https://other.dlsf.test/model.gguf", save: other}
- resume: {row: F, save: resumed}
- repeatOn: {file_system: "one that ignores letter case", names: ["Model.gguf", "model.gguf"]}
```
**Observed:** the enqueue creates no row and answers P as held (the list's length is unchanged) (DLSF-C-008.1, vectors `dlsf_one_writer/ow-001`, `ow-003`, `ow-008`); the other host's address is refused with code `download_in_progress` and `${string:dlsf.error.in_progress_other_url}` naming `model.gguf` (DLSF-C-008.2, `ow-002`); F's resume is refused with `${string:dlsf.error.in_progress}` and F stays failed (DLSF-C-008.3, `ow-004`, `ow-005`); on a file system that ignores case the two spellings are one file, and on one that does not they are two (`ow-006`, `ow-007`). Run on the baseline build too.

### contract:dlsf-queue-limits
**Criteria:** DLSF-C-009.1, DLSF-C-009.2, DLSF-C-009.3
**Preconditions:** download harness; the download concurrency setting at 2; source stub throttled.
**Steps:**
```yaml
- enqueue: {urls: 5 raw files, save: five}
- sample: {list: true, every_ms: 50, until: "all five done", also: "every row change"}
- seed: {finished_rows: 200, failed_rows: 3, oldest: done}
- enqueue: {url: "https://raw.dlsf.test/one-more.gguf", until: done}
- enqueue: {repo: owner/repo, subdir: folder, folder_files: 4097, save: folder}
```
**Observed:** no sample or row change shows more than two rows `downloading` at once, and all five finish (DLSF-C-009.1); after the 201st finished row the oldest done row is gone and all three failed rows are listed (DLSF-C-009.2, vectors `dlsf_queue_limits/ql-001` to `ql-003`); the 4097-file folder is refused with code `invalid_request` and creates no row, while 4096 files are accepted (DLSF-C-009.3, `ql-004`, `ql-005`). Run on the baseline build too.

### contract:dlsf-rescan-and-provenance
**Criteria:** DLSF-C-010.1, DLSF-C-010.2, DLSF-C-010.3, DLSF-C-010.4, DLSF-C-010.5
**Preconditions:** download harness with the manual clock and the recording library rescan; source stub with a three-file repo model (shards) whose files finish at manual times 1 s, 4 s and 9 s, a single-file model, and a media model set.
**Steps:**
```yaml
- enqueue: {repo: owner/single, file: single.gguf, until: done}
- enqueue: {repo: owner/sharded, file: "model-00001-of-00003.gguf"}
- advanceClock: {to_ms: 9000, releasing_files_at: [1000, 4000, 9000]}
- advanceClock: {by_ms: 15000}
- enqueue: {media_set: text_to_image, until: done}
- provenance: {save: before_restart}
- restart: {kind: stop}
- provenance: {save: after_restart}
```
**Observed:** the single file triggers exactly one rescan (DLSF-C-010.1, vector `dlsf_rescan_schedule/rs-001`); the three shards trigger exactly one rescan, at the 9 s mark when the last settles, and none at 16 s (DLSF-C-010.2, `rs-002`, and `rs-003` to `rs-005`, `rs-007`, `rs-008` for the other orders); the media set triggers none (DLSF-C-010.3, `rs-006`, `dlsf_transfer_end/te-002`); provenance lists `owner/single`, `single.gguf`, its SHA-256 and destination, one entry per destination after the same file is downloaded twice (DLSF-C-010.4); the same entries are listed after the restart (DLSF-C-010.5). Run on the baseline build too, with real time for the clock steps.

### contract:dlsf-token-and-redirects
**Criteria:** DLSF-C-011.1, DLSF-C-011.2, DLSF-C-011.3
**Preconditions:** download harness with the real HTTP client of the manager over net-capture's name routing; the Hugging Face token set to `hf_DLSFTESTTOKEN0000`; source stub redirect chains.
**Steps:**
```yaml
- enqueue: {url: "https://raw.dlsf.test/model.gguf", until: settled}
- enqueue: {repo: owner/repo, file: model.gguf, source: "huggingface.co redirects to cdn-lfs.dlsf.test", until: settled}
- enqueue: {url: "https://raw.dlsf.test/loop.gguf", source: "redirects 21 times", until: settled}
- enqueue: {url: "https://raw.dlsf.test/loop20.gguf", source: "redirects 20 times", until: settled}
```
**Observed:** the raw-address request carries no `Authorization` header (DLSF-C-011.1, vectors `dlsf_redirect_credentials/rc-001`, `rc-007`); the request to `huggingface.co` carries the token and the one to `cdn-lfs.dlsf.test` carries none, nor any later hop of the chain (DLSF-C-011.2, `rc-002` to `rc-004`); the 21-redirect source ends the row `error` after 21 requests and the 20-redirect one finishes (DLSF-C-011.3, `rc-005`, `rc-006`); every request asks for `Accept-Encoding: identity`. Run on the baseline build too.

### contract:dlsf-media-progress-pacing
**Criteria:** DLSF-C-012.1, DLSF-C-012.2, DLSF-C-012.3
**Preconditions:** the media module made with its manual clock and scheduler (DLSF-C-104); a media model set of `text_to_image` with two files, one part-way; an event log subscriber on the daemon event channel.
**Steps:**
```yaml
- rowChanges: {mode: text_to_image, count: 10, every_ms: 100, part_way: true}
- advanceClock: {by_ms: 1000}
- rowChanges: {mode: text_to_image, change: "the part-way file ends done", none_part_way: true}
```
**Observed:** the ten changes inside one interval give one progress event for `text_to_image` at once and none more until the clock reaches the interval (DLSF-C-012.1, vectors `dlsf_progress_pacing/pp-001`, `pp-002`, `pp-005`); advancing the manual clock by the interval with no further change sends one event carrying the tenth change, with no real time waited (DLSF-C-012.2, `pp-002`, `pp-004`); the file ending done with no file part-way is sent at once (DLSF-C-012.3, `pp-003`, `pp-006`). On the baseline build the same counts hold with real time.

### contract:dlsf-never-replace
**Criteria:** DLSF-C-020.1, DLSF-C-020.2, DLSF-C-020.3, DLSF-C-020.4, DLSF-C-020.5
**Preconditions:** download harness with the recording rescan; fs-intercept on the destination and its partial file; a 1 KiB `user-copy.gguf` whose SHA-256 is kept.
**Steps:**
```yaml
- enqueue: {repo: owner/repo, file: model.gguf, throttle: true, save: copied}
- copyFile: {from: user-copy.gguf, to: "model folder/owner/repo/model.gguf", while: "the row downloads"}
- waitFor: {row: $copied, settled: true}
- enqueue: {repo: owner/repo2, file: model.gguf, save: raced}
- fsIntercept: {path: "owner/repo2/model.gguf", before_call: "the call that takes the final name", after_every: "read of the destination", action: "create the file with user-copy.gguf's bytes"}
- waitFor: {row: $raced, settled: true}
- enqueue: {repo: owner/repo3, file: model.gguf, save: clean, until: settled}
```
**Observed:** for the copied case the file under the destination name still has `user-copy.gguf`'s SHA-256 and size, and the row reads `error` with code `dest_exists`, failure `other` and `${string:dlsf.error.dest_exists}` (DLSF-C-020.1, vectors `dlsf_transfer_end/te-009`, `te-010`); for the raced case, where the file appears after every presence check and immediately before the final-name call, the file is still `user-copy.gguf`'s bytes and the row ends `error` with code `dest_exists` (DLSF-C-020.2); in both, no `model.gguf.part` remains (DLSF-C-020.3); neither row is in provenance and the recording rescan received no request for them (DLSF-C-020.5); the clean row ends `done` with the source's SHA-256 and no partial file (DLSF-C-020.4, `te-001`). The copied case also passes on the baseline build; the raced case fails there (today's presence check, then replace).

### contract:dlsf-never-replace-without-links
**Criteria:** DLSF-C-020.6, DLSF-C-020.7
**Preconditions:** download harness with the recording rescan; the model folder on the no-link volume; fs-intercept on the destination and its partial file; a 1 KiB `user-copy.gguf` whose SHA-256 is kept.
**Steps:**
```yaml
- enqueue: {repo: owner/repo, file: model.gguf, save: clean, until: settled}
- enqueue: {repo: owner/repo2, file: model.gguf, throttle: true, save: copied}
- copyFile: {from: user-copy.gguf, to: "model folder/owner/repo2/model.gguf", while: "the row downloads"}
- waitFor: {row: $copied, settled: true}
- enqueue: {repo: owner/repo3, file: model.gguf, save: raced}
- fsIntercept: {path: "owner/repo3/model.gguf", before_call: "the call that takes the destination name", after_every: "read of the destination", action: "create the file with user-copy.gguf's bytes"}
- waitFor: {row: $raced, settled: true}
```
**Observed:** the clean row ends `done`, the file under the destination name has the source's SHA-256 and no `model.gguf.part` remains (DLSF-C-020.6, vector `dlsf_transfer_end/te-001`); for the copied case the file under the destination name still has `user-copy.gguf`'s SHA-256 and size, and the row ends `error` with code `dest_exists`, failure `other`, `${string:dlsf.error.dest_exists}` and no `model.gguf.part` (DLSF-C-020.7, `te-009`, `te-010`); the raced case, where the file appears after every presence check and immediately before the call that takes the name, ends the same way with the file still `user-copy.gguf`'s bytes (DLSF-C-020.7, the exclusive create fails on the name); neither failed row is in provenance or asked for a rescan. On the baseline build the clean and copied cases pass and the raced case fails (today's presence check, then replace).

### contract:dlsf-finish-after-crash
**Criteria:** DLSF-C-020.8
**Preconditions:** download harness on a child-process daemon; the model folder on an ordinary volume (hard links allowed); source stub serving `owner/repo/model.gguf` and `owner/repo2/model.gguf` (4 MiB each, SHA-256 known to the rows); fs-intercept on both destinations and their partial files.
**Steps:**
```yaml
- enqueue: {repo: owner/repo, file: model.gguf, save: own}
- fsIntercept: {path: "owner/repo/model.gguf", after_call: "the call that gives the destination its name", before_call: "the removal of the partial file's name", action: kill_daemon}
- listFolder: {path: "model folder/owner/repo", save: at_kill}
- restart: {kind: hard_kill}
- list: {save: restored}
- resume: {row: $own}
- waitFor: {row: $own, settled: true}
- enqueue: {repo: owner/repo2, file: model.gguf, save: other}
- fsIntercept: {path: "owner/repo2/model.gguf", after_call: "the call that gives the destination its name", before_call: "the removal of the partial file's name", action: kill_daemon}
- replaceWithCopy: {file: "model folder/owner/repo2/model.gguf", same_bytes: true, note: "a new file holding the same bytes, so not the partial file's own"}
- restart: {kind: hard_kill}
- resume: {row: $other}
- waitFor: {row: $other, settled: true}
```
**Observed:** `at_kill` holds both `model.gguf` and `model.gguf.part` (the window was reached); `restored` lists the row; after Resume it ends `done`, not `dest_exists`, `model.gguf` has the source's SHA-256 and no `model.gguf.part` remains (DLSF-C-020.8); the second row, whose destination was replaced by another file with the same bytes, ends `error` with code `dest_exists`, the copy is unchanged and no partial file remains (DLSF-C-101: only the same file is taken for the download's own). Not run on the baseline build: its rename removes the partial file's name in the same call, so the window does not exist there.

### contract:dlsf-failure-warnings
**Criteria:** DLSF-C-021.1, DLSF-C-021.2, DLSF-C-021.3, DLSF-C-021.4, DLSF-C-021.5, DLSF-C-021.6
**Preconditions:** download harness; log probe; the Hugging Face token `hf_DLSFTESTTOKEN0000`; every row downloads from `huggingface.co`, so its source address is a secret the log must not carry.
**Steps:**
```yaml
- rescan: {throws: "scan failed"}
- enqueue: {repo: owner/repo, file: a.gguf, until: settled, save: a}
- settledObserver: {throws: "observer failed"}
- enqueue: {repo: owner/repo, file: b.gguf, until: settled, save: b}
- enqueue: {repo: owner/repo, file: c.gguf, throttle: true, save: c}
- fsIntercept: {path: "c.gguf.part", fail: "every removal after the first", error: EACCES}
- cancel: {row: $c}
- waitFor: {row: $c, transfer_closed: true}
- snapshot: {file: download_list, save: list_before}
- makeUnwritable: {folder: "the download list's folder"}
- pause: {row: some_row}
- makeWritable: {folder: "the download list's folder"}
- replaceWithFolder: {file: provenance, nonempty: true}
- enqueue: {repo: owner/repo, file: d.gguf, until: settled, save: d}
```
**Observed:** A reads `done` and the log has exactly one warning for the rescan naming A's download ID and the reason (DLSF-C-021.1, vector `dlsf_rescan_schedule/rs-001` names the row a held rescan's warning carries); B's outcome is `done` as without the throw, with one warning naming B's ID (DLSF-C-021.2); C reads `cancelled` and one warning names C's ID and the failed removal (DLSF-C-021.3); the download list file is byte for byte `list_before` and one warning reports the failed list write (DLSF-C-021.4); D reads `done` and one warning names D's ID and the provenance write (DLSF-C-021.5); every captured warning passes `dlsf_warning_line` with the token and every source address as secrets, so none contains them (DLSF-C-021.6, `dlsf_warning_line/wl-001` to `wl-008`). Each row's status, failure code and message equal those of the same run with nothing failing. On the baseline build the outcomes hold and the warnings are missing (today's empty `catch` blocks).

### contract:dlsf-unreadable-download-list
**Criteria:** DLSF-C-023.1, DLSF-C-023.2, DLSF-C-023.3, DLSF-C-023.4, DLSF-C-023.5
**Preconditions:** download harness run as a user other than the superuser (so a removed read permission holds); log probe; fs-intercept on the download list's folder; `L` names the file the daemon keeps its download list in; `bad` is the bytes `{"version": 1, "entries": [` (a list cut mid-write); each case starts from a fresh data folder.
**Steps:**
```yaml
- case: {vector: ul-001, list_file: "L holds bad"}
  do:
    - start: {}
    - list: {save: rows_at_start}
    - listFolder: {path: "L's folder", with_bytes: true, save: folder_at_start}
    - enqueue: {url: "https://raw.dlsf.test/new.gguf", until: settled, save: new}
    - listFolder: {path: "L's folder", with_bytes: true, save: folder_after}
    - restart: {kind: stop}
    - list: {save: rows_after_restart}
- case: {vector: ul-001, variant: empty, list_file: "L is an empty file"}
  do: [start, list, listFolder]
- case: {vector: ul-002, list_file: "L holds a valid list of one paused row, its read permission removed"}
  do:
    - start: {}
    - list: {save: rows_at_start}
    - enqueue: {url: "https://raw.dlsf.test/new.gguf", until: settled}
    - restorePermission: {files: "every file in L's folder"}
    - listFolder: {path: "L's folder", with_bytes: true, save: folder_after}
- case: {vector: ul-003, list_file: absent}
  do: [start, list, {enqueue: {url: "https://raw.dlsf.test/new.gguf", until: settled}}, listFolder]
- case: {vector: ul-004, list_file: "L holds bad", fsIntercept: {fail: "every rename whose source is L", error: EACCES}}
  do:
    - start: {}
    - enqueue: {url: "https://raw.dlsf.test/new.gguf", throttle: true, save: new}
    - pause: {row: $new}
    - resume: {row: $new}
    - waitFor: {row: $new, settled: true}
    - readFile: {file: L, save: list_after}
- case: {vector: ul-005, list_file: "L holds a valid list, its read permission removed", fsIntercept: {fail: "every rename whose source is L", error: EACCES}}
  do: "as ul-004"
```
**Observed:** every case matches its `dlsf_unreadable_list` case. ul-001: `rows_at_start` is empty and the log probe has exactly one `[downloads]` warning saying the download list could not be read and why, judged by `dlsf_warning_line` (DLSF-C-023.1, `wl-009`); `folder_at_start` already holds a file other than `L` whose bytes equal `bad` and fs-intercept records that rename before any write of the list or its temporary file; `folder_after` still holds that file with `bad`'s bytes, and `L` parses and lists `new` (DLSF-C-023.2); after the restart `new` comes back and no warning is written. The empty file is handled the same way. ul-002: no row is restored, one warning is written, and the file set aside, before any list write, holds the old list's exact bytes (DLSF-C-023.3). ul-003: no `[downloads]` warning and no file in the folder but `L` (DLSF-C-023.4). ul-004 and ul-005: `L`'s bytes are unchanged after every row change, the log has the could-not-read warning and exactly one more saying the list is not being written (`wl-010`), and `new` ends `done` as it would with a writable list (DLSF-C-023.5). On the baseline build ul-003 passes and the others fail (today's empty `catch`, and the first list write replaces the file).

### measure:dlsf-download-memory
**Criteria:** DLSF-C-022.1, DLSF-C-022.2, DLSF-C-022.3
**Device:** the project's desktop reference machine; daemon release build; memory probe on the daemon; source stub on the same machine serving `model-1gib.gguf` (archives `--large`) with its SHA-256 at full loopback speed.
**Procedure:** (1) download it whole as a repo file with its SHA-256; (2) download it to half, pause, restart the daemon, resume (the half-size prefix is hashed first); (3) repeat (1) with the model folder on the slow volume set to a tenth of the measured network rate of (1). Three runs each.
**Reports:** extra memory per run and the finished file's SHA-256. Pass: every SHA-256 equals the source's, and the extra memory stays under `value:dlsf.daemon.max_extra_memory_bytes` in every run of (1) (DLSF-C-022.1), (2) (DLSF-C-022.2) and (3) (DLSF-C-022.3).

### flow:dlsf-run-log-save
**Criteria:** DLSF-C-030.1, DLSF-C-030.2, DLSF-W-001.1, DLSF-W-001.2
**Preconditions:** desktop browser on this computer; auto-tune fixture finished on the chat-model fixture; the browser driver records every request the page makes with its initiator (page script or download) and counts object URLs the page creates (a hook installed before the page loads); the run log read's answer (name from its disposition, bytes) fetched once by the contract client as `expected`.
**Steps:**
```yaml
- assertVisible: {id: models.tune_result.dialog}
- assertChecked: {id: models.tune_result.download_log}
- tapOn: {id: models.tune_result.save}
- waitForDownload: {save: saved}
- captureRequests: {save: requests}
- restartDaemon: {variant: held-result}
- assertVisible: {id: models.tune_result.dialog}
- tapOn: {id: models.tune_result.save}
- assertVisible: {id: app.toast, text: "${string:dlsf.error.no_bench_log}"}
- assertNoDownload: {for_ms: 3000}
```
**Observed:** the saved file's name is `expected`'s (`autotune-<model>-<yyyy-MM-dd>.json`) and its bytes equal `expected`'s (DLSF-C-030.1); with the held result and no run log, the toast shows `${string:dlsf.error.no_bench_log}` and the download manager records no file (DLSF-C-030.2); among `requests`, the page script made one request for a run log address with its credential, and the address itself was requested only by the browser's download, never by page script (DLSF-W-001.1); the page created no object URL during the save (DLSF-W-001.2). On the baseline build DLSF-C-030.1 and DLSF-C-030.2 pass and DLSF-W-001.1 and DLSF-W-001.2 fail (today's script fetch and object URL).

### flow:dlsf-run-log-remote
**Criteria:** DLSF-C-030.6
**Preconditions:** a remote browser on another device over LAN access with an API key; auto-tune fixture finished.
**Steps:**
```yaml
- assertVisible: {id: models.tune_result.dialog}
- tapOn: {id: models.tune_result.save}
- waitForDownload: {on: remote, save: saved}
```
**Observed:** the file is saved by the remote device's download manager on the remote device, with the run log read's name and bytes (DLSF-C-030.6); the daemon's computer gains no such file in its downloads folder; the page script made no request for the address (DLSF-W-001.1).

### contract:dlsf-run-log-address
**Criteria:** DLSF-C-030.3, DLSF-C-030.4, DLSF-C-030.5, DLSF-C-030.7
**Preconditions:** auto-tune fixture finished; contract client with the owner credential on this computer, a remote API key K, and each caller the run log read refuses today: no credential from LAN with API keys required, a revoked key, a Turbo Link token, and a remote credential without access to diagnostics; the daemon's clock settable in test builds.
**Steps:**
```yaml
- api: {call: run_log_address, as: owner, save: one}
- http: {get: $one.url, save: first}
- http: {get: $one.url, save: second}
- api: {call: run_log_address, as: owner, save: two}
- advanceClock: {by_s: "value:dlsf.address.lifetime_s + 1"}
- http: {get: $two.url, save: expired}
- api: {call: run_log_address, as: K, save: three}
- revokeKey: {key: K}
- http: {get: $three.url, save: revoked}
- api: {call: run_log_address, as: owner, save: four}
- restartDaemon: {}
- http: {get: $four.url, save: after_restart}
- forEach: {caller: refused_callers}
  do:
    - http: {get: "the run log read", as: $caller, save: "read_$caller"}
    - api: {call: run_log_address, as: $caller, save: "address_$caller"}
```
**Observed:** `first` is the run log with its name, `second` answers not found with no body (DLSF-C-030.3, vector `dlsf_run_log_address/ra-001`); `expired` answers not found (DLSF-C-030.4, `ra-002`, `ra-003`); `revoked` answers not found (DLSF-C-030.5, `ra-004`, `ra-006`); `after_restart` answers not found (DLSF-C-106, `ra-005`); for every refused caller the address request's status and error code equal the run log read's, and no address is issued (DLSF-C-030.7). Each address URL holds a token of at least 32 random bytes (43 or more base64url characters), different every time (DLSF-C-106).

### contract:dlsf-zip-upload-rules
**Criteria:** DLSF-C-040.1, DLSF-C-040.2, DLSF-C-040.3, DLSF-C-040.4, DLSF-C-040.5, DLSF-C-040.6, DLSF-C-040.7, DLSF-C-040.8, DLSF-C-040.9, DLSF-C-040.10, DLSF-C-040.11
**Preconditions:** Linux only (the upload cases follow the Linux selection; on macOS `lib/libbad.so` is not unpacked and on Windows the server binary has another name); archives `--zips` with the stand-in engine program; a remote browser credential allowed to upload engine zips (the existing upload's rules); a working zip install named like the uploads (`zv-001`'s install, started once); staging probe on the daemon data folder.
**Steps:**
```yaml
- forEach: {case: [zv-001, zv-002, zv-003, zv-004, zv-005, zv-007, zv-008, zv-009, zv-010, zv-011, zv-012, zv-013, zv-014, zv-015, zv-024, zv-025, zv-026]}
  do:
    - api: {call: engine_zip_upload, file: "$case.zip", name: "engine.zip", save: "answer_$case"}
    - listFolder: {path: "engines folder", save: "engines_$case"}
    - api: {call: engine_start, engine: "the working install", save: "start_$case"}
- runOn: {build: baseline, cases: [zv-001, zv-002, zv-015], save: baseline}
```
**Observed:** every answer matches its `dlsf_zip_verdict` case, and an install's folder holds exactly the case's `written` files plus the daemon's own marker: zv-001 and zv-002 install, with the same installed files (names, sizes, SHA-256) and the same probe result as the baseline build installs from the same archive (DLSF-C-040.1, DLSF-C-040.2); zv-003 answers 413 `zip_too_large` with `${string:dlsf.zip.too_large_upload}` and zv-004 is not refused for its size (DLSF-C-040.3); zv-005 answers 413 `zip_too_large` and fs-intercept on the install's temporary folder records no member written (DLSF-C-040.4, and zv-007 for the total); zv-008, whose `bin/liar.bin` the install unpacks, answers 413 `zip_too_large` and no install folder or temporary folder of it remains (DLSF-C-040.5); zv-009 answers 400 `bad_zip` while zv-010 installs (DLSF-C-040.6, and zv-011 for a malformed zip); zv-012 answers 400 `encrypted_zip` (DLSF-C-040.7); zv-013 answers 400 `unsupported_compression` (DLSF-C-040.8); zv-014 answers 400 `zip_crc_mismatch` and the working install still starts after it (DLSF-C-040.9); zv-015, run once per install marker name, installs and the marker file in the install holds the daemon's own content, not the archive member's (DLSF-C-040.10); zv-024 (a stored member holding more than it declares) and zv-025 (fewer) each answer 400 `bad_zip`, never 413, and leave no install folder or temporary folder of it (DLSF-C-040.11); zv-026 (a deflated member producing fewer than it declares) answers 400 `bad_zip` (DLSF-C-040). After every refusal the engines folder holds nothing new and the working install starts. Run on the baseline build too.

### contract:dlsf-release-zip-rules
**Criteria:** DLSF-C-041.1, DLSF-C-041.2, DLSF-C-041.3, DLSF-C-041.4, DLSF-C-041.5
**Preconditions:** release extraction on Linux; the release install job's download served by the source stub; archives `--zips`; fs-intercept on the destination's parent folder.
**Steps:**
```yaml
- forEach: {case: [zv-016, zv-017, zv-018, zv-019, zv-020, zv-022, zv-023]}
  do:
    - api: {call: release_install, asset: "$case.zip", save: "job_$case"}
    - waitFor: {job: "job_$case", settled: true}
    - listFolder: {path: "the extraction destination and its parent", save: "files_$case"}
- runOn: {build: baseline, cases: [zv-016], save: baseline}
```
**Observed:** zv-016's extraction holds exactly the case's `written` files with the archive's bytes, the same as the baseline build extracts (DLSF-C-041.1); zv-017 is refused with `bad_zip` and fs-intercept records no write outside the destination, `outside` not existing next to it (DLSF-C-041.2); zv-018 writes `lib/libggml.so.1` as a regular file whose bytes equal `lib/libggml.so` (DLSF-C-041.3); zv-019 writes neither link member (DLSF-C-041.5); zv-020 is refused with fs-intercept recording no member written (DLSF-C-041.4); zv-022 is refused (the CRC check applies); zv-023 writes no marker from the archive. Run once on the phone daemon too.

### measure:dlsf-archive-memory
**Criteria:** DLSF-C-042.1, DLSF-C-042.2, DLSF-C-042.4, DLSF-C-043.4
**Device:** desktop reference machine running Linux for every case; daemon release build; memory probe on the daemon; archives `--large`.
**Procedure:** (1) upload `engine-stored-1536mib.zip` through the engine zip upload from a remote browser credential and let it install; (2) install `release-stored-1536mib.zip` through the release install job; (3) the same with `release-deflated-1536mib.zip`; (4) the same with `release-link-2gib.zip`. Three runs each.
**Reports:** extra memory per run, the SHA-256 of `lib/blob.bin` as installed or extracted, and the files (4) wrote. Pass: (1) installs and its extra memory stays under `value:dlsf.daemon.max_extra_memory_bytes` (DLSF-C-042.1); (2) extracts with the same bound (DLSF-C-042.2); (3) extracts `lib/blob.bin` with the SHA-256 the generator printed and the same bound (DLSF-C-042.4); (4) extracts exactly the files the generator printed, with no file for `lib/libggml.so.1`, and the same bound (DLSF-C-043.4); every run.

### contract:dlsf-zip-staging-cleanup
**Criteria:** DLSF-C-042.3
**Preconditions:** Linux (zv-014 is refused only there); staging probe on the daemon data folder and its temporary folders; archives `--zips`.
**Steps:**
```yaml
- snapshot: {staging: true, save: before}
- api: {call: engine_zip_upload, file: zv-001.zip, save: installed}
- snapshot: {staging: true, save: after_install}
- api: {call: engine_zip_upload, file: zv-014.zip, save: refused}
- snapshot: {staging: true, save: after_refusal}
- api: {call: engine_zip_upload, file: zv-001.zip, abort_after_bytes: 200, save: aborted}
- snapshot: {staging: true, save: after_abort}
```
**Observed:** apart from the install itself, no file added between `before` and each later snapshot remains under the daemon's data folder or its temporary folders: no staged archive after the upload that installs, after the one refused, or after one whose request ended early (DLSF-C-042.3).

### contract:dlsf-zip-link-cap
**Criteria:** DLSF-C-043.1, DLSF-C-043.2, DLSF-C-043.3, DLSF-C-043.5
**Preconditions:** Linux; archives `--zips` with the stand-in engine program; release extraction through the release install job as in contract:dlsf-release-zip-rules; the engine zip upload as in contract:dlsf-zip-upload-rules; fs-intercept on the extraction destination and the install's temporary folder.
**Steps:**
```yaml
- forEach: {case: [zv-027, zv-029, zv-030]}
  do:
    - api: {call: release_install, asset: "$case.zip", save: "job_$case"}
    - waitFor: {job: "job_$case", settled: true}
    - listFolder: {path: "the extraction destination", with_bytes: true, save: "files_$case"}
- forEach: {case: [zv-028, zv-031]}
  do:
    - api: {call: engine_zip_upload, file: "$case.zip", name: "engine.zip", save: "answer_$case"}
    - listFolder: {path: "the install folder", with_bytes: true, save: "files_$case"}
- runOn: {build: baseline, cases: [zv-027, zv-028, zv-029, zv-030], save: baseline}
```
**Observed:** every outcome matches its `dlsf_zip_verdict` case. zv-027 extracts exactly `README.txt`, `bin/llama-server` and `lib/libggml.so`, and fs-intercept records no write to `lib/libggml.so.1` (DLSF-C-043.1); zv-028 installs and its folder holds exactly `llama-server`, `libggml.so` and the daemon's marker, no `libggml.so.1` (DLSF-C-043.2); zv-029, whose link declares 10 bytes and produces 5000, is not refused and writes the same files as zv-027 with no file for the link (DLSF-C-043.3); zv-030 writes `lib/libggml.so.1` as a regular file whose bytes equal `lib/libggml.so`, and zv-031 writes `libggml.so.1` in the install folder with `libggml.so`'s bytes (DLSF-C-043.5, the boundary at `value:dlsf.zip.max_link_bytes`). On the baseline build zv-030 passes, zv-027 and zv-028 fail (the padded link is copied today) and zv-029 fails (refused 413 today), so the check fails for the reason the criteria name. Run the release cases once on the phone daemon too.

### contract:dlsf-forwarded-ranges
**Criteria:** DLSF-C-050.1, DLSF-C-050.3, DLSF-C-050.4, DLSF-C-050.5, DLSF-C-050.6, DLSF-C-050.7
**Preconditions:** link-pair: forwarding device F and media host H; on H an image item and a 5 000 000-byte video item made by comfy-stub jobs submitted from F; contract client on F with a credential holding `media:generate`; net-capture counts the bytes H sends over the link proxy; H's request log records each media file read with its `Range` and `If-Range`. A second H of the baseline build (an older host that ignores `Range`).
**Steps:**
```yaml
- api: {call: media_address, item: video, purpose: download, save: d}
- http: {get: $d.url, range: "bytes=100-199", save: r1}
- http: {get: $d.url, range: "bytes=100-199", if_range: "\"other\"", save: r3}
- http: {get: $d.url, range: "bytes=5000000-", save: r4}
- api: {call: media_address, item: video, purpose: view, save: v}
- http: {get: $v.url, range: "bytes=-1048576", save: r6}
- forEach: {item: [image, video]}
  do:
    - http: {get: "a fresh download address of $item on F", save: "forwarded_$item"}
    - http: {get: "a download address of $item on H itself", save: "local_$item"}
- linkTo: {host: baseline}
- http: {get: "a fresh download address on F", range: "bytes=100-199", save: r5}
```
**Observed:** `r1` is 206 with `content-range: bytes 100-199/5000000` and exactly bytes 100 to 199 of H's file (DLSF-C-050.1, vector `dlsf_forwarded_range/fr-001`, `fr-011`, `fr-012`); `r3` is 200 with the whole file (DLSF-C-050.3, `fr-003`); `r4` is 416 with `content-range: bytes */5000000` and no body (DLSF-C-050.4, `fr-004`, `fr-005`); `r5`, through the older host, is 200 with the whole file and no `content-range` (DLSF-C-050.5, `fr-006`); `r6` is 206 with the last 1 048 576 bytes, H's request log shows the read asked for that span, and the link carried fewer than 1.1 MiB for it (DLSF-C-050.6, `fr-007`); for each item the forwarded and local answers carry the same content type, disposition, `x-content-type-options: nosniff`, `cache-control: no-store`, `accept-ranges: bytes` and ETag (DLSF-C-050.7, `fr-008` to `fr-010`).

### contract:dlsf-forwarded-resume
**Criteria:** DLSF-C-050.2, DLSF-C-050.10
**Preconditions:** link-pair as in contract:dlsf-forwarded-ranges; the 5 000 000-byte video on H.
**Steps:**
```yaml
- api: {call: media_address, item: video, purpose: download, save: d}
- http: {get: $d.url, abort_after_bytes: 2500000, save: part}
- http: {get: $d.url, range: "bytes=2500000-", if_range: "the ETag of part", save: rest}
- http: {get: $d.url, save: after_last_byte}
- api: {call: media_address, item: video, purpose: download, save: e}
- http: {get: $e.url, range: "bytes=0-99", save: early}
- http: {get: $e.url, range: "bytes=4999900-", save: last}
- http: {get: $e.url, save: spent}
```
**Observed:** `rest` is 206 from byte 2 500 000 and `part` joined with `rest` has H's file's SHA-256 (DLSF-C-050.2, `fr-002`); `after_last_byte` answers not found (DLSF-C-050.10); `early`, which did not deliver the last byte, leaves the address working, `last` delivers the last byte, and `spent` answers not found (DLSF-C-050.10).

### measure:dlsf-forwarded-memory
**Criteria:** DLSF-C-050.8, DLSF-C-050.11
**Device:** link-pair with F as the phone daemon on its reference device and H on the desktop reference machine; memory probe on F's daemon; storage probe on F.
**Procedure:** register the gallery fixtures' `video-1gib.mp4` (`python3 -B tools/reference/mggl_fixtures.py --large <dir>`, `value:dlsf.measure.large_file_bytes` long) as an item on H; download it through a download address on F three times, once resumed by `Range` from its middle; list F's storage before and after.
**Reports:** F's extra memory per run, the saved file's SHA-256, and every file added to F's storage. Pass: SHA-256 equals H's file every run, extra memory stays under `value:dlsf.daemon.max_extra_memory_bytes` in every run (DLSF-C-050.8), and F's storage gains no file of the item's size or bytes (DLSF-C-050.11).

### contract:dlsf-forwarded-host-unreachable
**Criteria:** DLSF-C-050.9
**Preconditions:** link-pair; a download address on F for an item on H.
**Steps:**
```yaml
- api: {call: media_address, item: image, purpose: download, save: d}
- linkProxy: {cut: true}
- http: {get: $d.url, save: unreachable}
- http: {get: $d.url, range: "bytes=0-99", save: unreachable_ranged}
```
**Observed:** both answers are the refusal with `string:mgen.media.host_unreachable`, as today, with no body bytes of the file (DLSF-C-050.9). Run on the baseline build too.

### contract:dlsf-host-media-file-ranges
**Criteria:** DLSF-C-050.12, DLSF-C-050.13
**Preconditions:** one daemon H acting as a media host (no forwarding), paired over Turbo Link with a device whose link token the contract client holds; on H a 5 000 000-byte video item and an image item made by comfy-stub jobs; host-media read on both mounts.
**Steps:**
```yaml
- forEach: {mount: [api, facade]}
  do:
    - http: {get: "the host-media read of the video on $mount", range: "bytes=100-199", save: "ranged_$mount"}
    - http: {get: "the host-media read of the video on $mount", range: "bytes=100-199", if_range: "\"<video id>\"", save: "same_version_$mount"}
    - http: {get: "the host-media read of the video on $mount", save: "whole_$mount"}
    - http: {get: "the host-media read of the image on $mount", save: "image_$mount"}
```
**Observed:** on both mounts `ranged` is 206 with `content-range: bytes 100-199/5000000`, `content-length: 100` and exactly bytes 100 to 199 of the stored file, and `same_version` the same (DLSF-C-050.12, vector `dlsf_forwarded_range/fr-001`); `whole` and `image` are 200 with the whole stored file, `accept-ranges: bytes` and ETag `"<media id>"` of their item (DLSF-C-050.13). On the baseline build every answer is 200 with the whole file and neither header, the answer MSTI-C-004.2 pinned and DLSF-C-108 supersedes; media-store-integrity's own check for MSTI-C-004.2 stays as that feature approved it.

### contract:dlsf-forwarded-stall
**Criteria:** DLSF-C-051.2, DLSF-C-051.3, DLSF-C-051.4
**Preconditions:** stall link-pair; the 5 000 000-byte video on H; contract client on F with a credential holding `media:generate`.
**Steps:**
```yaml
- api: {call: media_address, item: video, purpose: download, save: d}
- linkProxy: {hold_body_after_bytes: 1000000}
- http: {get: $d.url, stream: true, save: cut}
- waitFor: {response: cut, received_at_least: 1000000}
- advanceClock: {by_ms: "value:dlsf.forward.stall_timeout_ms - 1"}
- assert: {response: cut, still_open: true}
- advanceClock: {by_ms: 1}
- waitFor: {response: cut, ended: true}
- linkProxy: {release: true}
- http: {get: $d.url, range: "bytes=<bytes received by cut>-", save: rest}
- api: {call: media_address, item: video, purpose: download, save: e}
- linkProxy: {pause_body_after_bytes: [1000000, 2000000, 3000000], each_pause_ms: "value:dlsf.forward.stall_timeout_ms - 1"}
- http: {get: $e.url, advance_clock_through_pauses: true, save: paused}
- api: {call: media_address, item: video, purpose: view, save: v}
- linkProxy: {hold_answer: true}
- http: {get: $v.url, stream: true, save: no_answer}
- advanceClock: {by_ms: "value:dlsf.forward.stall_timeout_ms"}
- linkProxy: {release: true}
- api: {call: media_address, item: video, purpose: download, count: 2, save: [f1, f2]}
- linkProxy: {for: $f1, hold_body_after_bytes: 1000000}
- linkProxy: {for: $f2, pace_body: {chunk_bytes: 65536, every_manual_ms: 1000}}
- http: {get: [$f1.url, $f2.url], stream: true, advance_clock_ms_per_step: 1000, until: "both ended", save: [g1, g2]}
```
**Observed:** `cut` is still open one millisecond before `value:dlsf.forward.stall_timeout_ms` of silence and is ended by F at that mark, having carried 1 000 000 bytes and not the file's last byte, and net-capture shows H's read aborted (DLSF-C-051.2); `rest` answers 206 from that byte and `cut` joined with `rest` has H's file's SHA-256, so the cut left the address unspent (DLSF-C-051.4, vector `dlsf_forwarded_range/fr-002`); `paused` completes with H's SHA-256 though its body paused three times, each one millisecond short of the stall time (DLSF-C-051.3: the timer restarts on each chunk); `no_answer`, whose host sent no headers, is ended by F once the manual clock reaches the stall time, with no file bytes (DLSF-C-051, DLSF-C-109); of the two transfers at once, `g1` is cut at its own stall and `g2` completes with H's SHA-256 (one timer per transfer). Not run on the baseline build: it has no stall timer and no injected clock on F, so nothing there is cut for a stall.

### contract:dlsf-forwarded-long-transfer
**Criteria:** DLSF-C-051.1
**Preconditions:** link-pair in real time (no manual clock), run in the long job; the link proxy paces H's body of the 5 000 000-byte video so it ends 35 minutes after the request, a chunk at least every 10 seconds; net-capture records the time of F's first and last byte to the browser.
**Steps:**
```yaml
- api: {call: media_address, item: video, purpose: download, save: d}
- http: {get: $d.url, timeout_ms: 2400000, save: long}
```
**Observed:** `long` is 200, carries all 5 000 000 bytes with H's file's SHA-256, and its last byte arrives more than 30 minutes after the request, F never having ended it (DLSF-C-051.1). On the baseline build the transfer is cut at 30 minutes, so the check fails there for the reason the criterion names.

### inspect:dlsf-transfer-engineering
**Reviewer:** spec reviewer with the candidate source and the contract runs above.
**Procedure:** in the candidate, (1) every model download request sets identity encoding and the body is streamed to the partial file through a bounded read-ahead, never collected whole; (2) the final name is taken by making the destination a second name of the verified partial file with an operation that fails when the name exists, then removing the partial file's name; where the file system cannot make that second name, by creating an empty file under the destination name exclusively and then renaming the partial file over it; when the name exists and is the same file as the partial file (same device and file number) the partial file's name is removed and the row ends `done`, and any other file is never taken for the download's own; no presence check decides a replace; (3) the short-body and restart-on-change rules are read from options recorded on the row, and the restart is bounded to once per attempt; (4) the connect and stall timeouts and the redirect limit are `value:dlsf.http.connect_timeout_ms`, `value:dlsf.http.stall_timeout_ms` and `value:dlsf.http.max_redirects`, proved by a request to a stub that accepts no connection (fails after the connect timeout) and one that sends headers then stalls (fails after the stall timeout), with the manual clock.
**Reports:** file and line for each of (1) to (4), the two timeout runs, and fs-intercept's call record of one finish on an ordinary volume and one on the no-link volume. Pass: all four hold, and the call records show the exclusive operation on the destination name before the partial file's name is removed (DLSF-C-101), and `dlsf_resume_reply/rr-021` holds in a contract run.

### inspect:dlsf-download-list-writes
**Reviewer:** spec reviewer with the candidate source.
**Procedure:** fs-intercept hard-kills the daemon right after it writes the temporary file of the download list and before the rename, then restarts it; the same for provenance. Read the code path that resolves stop and pause all, the removal of a cancelled row's partial file, and the start's handling of a list that cannot be read or parsed; start twice, a second apart, each time with an unparseable list.
**Reports:** the list and provenance read after each kill, the names of the set-aside files, and file and line of each rule. Pass: each file after the kill is the previous whole file (DLSF-C-102); an unusable list is renamed in its folder to a name holding the time it was set aside, before the first list write of the run, the two starts leave two set-aside files both kept, and while the rename fails no list write is attempted (DLSF-C-102, DLSF-C-023); stop and pause all resolve only after every ended transfer has closed its file; the removal runs at once and again after the transfer closed; the concurrency limit is read on each start.

### inspect:dlsf-download-seams
**Reviewer:** spec reviewer with the candidate source.
**Procedure:** read how the download manager gets its HTTP source, free-space reading and clock and timer source; run two managers in one process with different HTTP sources and check each source's request log; if a process-wide seam remains, replace it twice nested and stop the inner replacement.
**Reports:** file and line of each injection; the two request logs; the nested replacement's outcome. Pass: each is supplied when the manager is made, each manager requested only from its own source, and stopping the inner replacement restores the outer one (DLSF-C-103).

### inspect:dlsf-media-pacing-clock
**Reviewer:** spec reviewer with the candidate source.
**Procedure:** read the media model download pacing for its time reads and its held-back send.
**Reports:** file and line. Pass: both go through the media module's injected clock and scheduler, with no direct read of the system clock or timer (DLSF-C-104).

### inspect:dlsf-warning-format
**Reviewer:** spec reviewer with the candidate source and the log probe captures of contract:dlsf-failure-warnings.
**Procedure:** read every place a dropped download failure is reported; run contract:dlsf-failure-warnings once more with the daemon's log write made to fail.
**Reports:** file and line of each report, the download list warnings of contract:dlsf-unreadable-download-list included. Pass: each is one `[downloads]` warning with the download ID where one row is concerned (the last row whose finish requested a held rescan), the kind of operation and the error's message, never request headers, the token or the source address (`dlsf_warning_line`); with the log write failing, every row's outcome is the same and the daemon keeps running (DLSF-C-105).

### inspect:dlsf-run-log-address-route
**Reviewer:** spec reviewer with the candidate source.
**Procedure:** read the run log address route and the transfer route serving it.
**Reports:** file and line. Pass: the token is at least 32 random bytes, bound to the asking credential or the owner, single-use and spent when its request starts, living `value:dlsf.address.lifetime_s`, held in memory only, served by the gallery's token-gated transfer route with the run log read's own answer and disposition; the page has no code path reading the address's body (DLSF-C-106).

### inspect:dlsf-zip-reader-leaf
**Reviewer:** spec reviewer with the candidate source.
**Procedure:** read the archive reader and its imports; read the upload route's body handling.
**Reports:** file and line. Pass: the reader works from a file, finds the end record within the last 64 KiB plus its fixed size, honours Zip64, checks every cap from the whole directory before unpacking, streams each member with its produced count capped at and compared with its declared size and its CRC-32 computed while it streams, a deflated member past its declared size refused 413 `zip_too_large` and any other count difference, a stored member's included, 400 `bad_zip`, reads a link's text only when its declared size is at most `value:dlsf.zip.max_link_bytes` with its inflation capped at that many bytes, and imports nothing else of the daemon; the upload streams to a staging file under the daemon's data folder with the cap enforced while it streams and removes it when the request ends; extraction still replaces the install only after a successful probe (DLSF-C-107).

### inspect:dlsf-forward-stall-timer
**Reviewer:** spec reviewer with the candidate source and the runs of contract:dlsf-forwarded-stall and contract:dlsf-forwarded-long-transfer.
**Procedure:** read the forwarding device's read of a media file from its host, its timer and its abort, and the thumbnail and event reads.
**Reports:** file and line. Pass: the media file read has no total deadline; one stall timer of `value:dlsf.forward.stall_timeout_ms` is started with the request and restarted on the answer's headers and on each body chunk, and when it fires it aborts the host read and ends the browser's response without its last byte; the timer reads the media module's injected clock and scheduler, with no direct read of the system clock or timer; the thumbnail and event reads keep the deadlines they have on the baseline build (DLSF-C-109).

### inspect:dlsf-transfer-headers-one-place
**Reviewer:** spec reviewer with the candidate source and contract:dlsf-forwarded-ranges.
**Procedure:** read the transfer route's local and forwarded branches, the media host's media file read on its API and on the Turbo Link façade, and the link read.
**Reports:** file and line. Pass: one function builds the transfer answer's headers for both branches; the host's media file read honours one `bytes=` span and `If-Range` with ETag `"<media id>"` on both mounts, serving several spans or another unit whole (`dlsf_forwarded_range/fr-008`, `fr-009`, and contract:dlsf-host-media-file-ranges); F passes `Range` and `If-Range` through and relays status, `content-length`, `content-range` and ETag; the relayed body is streamed and nothing of it is stored on F (DLSF-C-108).
