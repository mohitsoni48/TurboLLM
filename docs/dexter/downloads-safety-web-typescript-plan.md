# Seam plan · downloads-safety · web-typescript

- Feature: downloads-safety, shared contract revision 5 (spec approval `737b2604770a`, checks approval `ba23ec6ea5c8`), target revision 2, phase implementation, 102 bound criteria (`DLSF-C-001.1` to `DLSF-C-050.11`, `DLSF-W-001.1`, `DLSF-W-001.2`).
- Branch: `dexter/downloads-safety-web-typescript`, at `731a03c0` when this plan was written. That commit is the **baseline build** the characterisation methods name (checks.md, Harness: "baseline build").
- Mode: planning. No production code or tests are written here. Every refactor below is a **proposal** the owner accepts or refuses with this plan.

What was run for this plan:

- `git merge --ff-only dexter/downloads-safety-web-typescript` (fast-forward `cdc67d80..731a03c0`).
- `run_dexter.py downloads-safety --target web-typescript --full` (phase implementation, contract 5, quality platform `web`).
- `git show dexter/media-store-integrity-web-typescript:docs/dexter/media-store-integrity-web-typescript-plan.md` (the MSTI plan, at `b81d61f4`).
- A baseline subset with `TURBOLLM_CORE_PATH` set to the core stub: `npx tsx --test src/downloads/*.test.ts src/engines/zip-*.test.ts src/engines/download.extract.test.ts src/media/gallery/test/transfer.test.ts`. Result: 262 tests, 257 pass, 5 fail. The 5 failures are environmental on this machine, not caused by any change: three GGUF-of-unknown-length cases and one 416 restart case in `downloads.http.test.ts` (the core stub does not parse GGUF headers, so `ggufCutShort` answers differently), and `installZipEngine: upload → extract …` in `zip-install.test.ts`, whose `LIBS` fixture names `.so` files for every non-Windows platform although `isPlatformLib` selects `.dylib` on macOS (a test-fixture platform assumption; see DLSF-RP-9).
- The profile's per-file checks (`biome.sh`, `ast-grep scan`) on every existing file this plan touches, to count the inherited findings the ratchet holds (section 8).

Nothing else was run: not the full suite, not `typecheck`, `lint` or `web-typecheck`, not Playwright, no measure. This plan claims no criterion passes.

## 1. Assessment

The area is **weak**:

- `downloads/downloads.ts` is 1 820 lines; `DownloadManager.run()` is 305 lines (`:934-1238`) and `enqueue()` 145 lines (`:323-467`), both over the complexity cap. It holds HF address parsing, queueing, the disk rule, ranged resume, validator checks, checksums, finishing, provenance, the rescan and persistence (workflows RP-32, RP-47).
- Process-wide state: `let downloadGet` with `setDownloadGetForTests` (`:147-153`), which returns nothing (workflows RP-36); free space read by `statfsSync` (`freeBytesAt`, `:1428-1438`); time from `Date.now()`/`new Date()`/`setTimeout` throughout.
- Swallowed failures: `settle` (`:257-263`), `dropPart`'s later removal (`:807-813`), `flushRescan` (`:1269-1277`), `saveProvenance` (`:1309-1315`), `persist` (`:1340-1344`), `restore` (`:1360-1364`), `loadProvenance` (`:1300-1307`).
- `finish()` checks then renames (`:1244-1249`, workflows RP-38).
- `media/workflows/model-downloads.ts` paces with `Date.now()`, `setTimeout` and `setInterval` beside an injected `MediaClock` (workflows RP-48).
- `engines/zip-reader.ts` works only on a whole-archive `Buffer`; the upload route buffers the body up to three times (`bodyLimit`, `parseBody`, `file.arrayBuffer()` and `Buffer.from`) (gallery RP-8).
- The page saves the run log through a Blob and an object URL (`web/src/lib/api.ts:1245-1263`, gallery RP-3).
- The forwarded branch of the transfer route always answers 200 with the whole file and no `accept-ranges` or ETag (`gallery/transfer/media-transfer-routes.ts:77-81`, `:127-130`); `LinkMediaClient.open` turns every non-2xx into `refused` (`link-media-client.ts:109-121`) (gallery RP-31).

New code goes into small files with injected boundaries. The download manager is split behind its existing public API (DLSF-RP-1) before the new outcomes land, so they land in small files and not in `run()`.

## 2. Entry points the tests drive (real, already shipped)

No new screen is invented. Every entry point below exists today, except the run log address route (DLSF-C-106 requires it) and the constructor seams (DLSF-C-103 requires them).

| Surface | Entry point (file) | Criteria |
|---|---|---|
| Download manager | `DownloadManager` (`downloads/downloads.ts`, re-exported unchanged after the split): `enqueue`, `enqueueGroup`, `pause`, `resume`, `cancel`, `remove`, `pauseAll`, `stop`, `list`, `provenance`, `onSettled`, `onRowsChanged`, and the constructor's `onComplete` (library rescan) | C-001 to C-012, C-020 to C-022 |
| Download routes | `GET/POST/DELETE /api/v1/downloads*` (`api/downloads-hf-routes.ts`), the Turbo Link downloads façade (`link/`), which call the manager | C-006.1, C-008, C-009.3 (route-level refusal codes) |
| Media model downloads | `WorkflowsModule.downloads` (`media/workflows/model-downloads.ts`): `accept`, `action`, `rowsChanged`; events `mgwf.download` on the media event channel | C-002.5, C-004.4, C-005.2, C-010.3, C-012 |
| HTTP client | `httpGet` (`downloads/http-get.ts`) as the manager's default source | C-011, C-101 (4) |
| Run log read | `GET /api/v1/bench/log` (`api/diagnostics-routes.ts:276-282`) | C-030.1, C-030.7 |
| Run log address (new) | `POST /api/v1/bench/log/address` → `{ url, expires_at }` (`TransferAddress`, `contract/media-gallery.ts`), served by `GET /api/v1/media-transfer/:token` | C-030.3 to C-030.7, C-106 |
| Auto-tune results dialog (browser) | `AutoTuneResultDialog` and `onTuneSave` in `web/src/screens/models/ModelDetailDialog.tsx:518-538`, `:1210-1316`; `downloadBenchLog` in `web/src/lib/api.ts:1271-1274` | C-030.1, C-030.2, C-030.6, W-001.1, W-001.2 |
| Engine zip upload | `POST /api/v1/engines/zip` (`api/engine-registry-routes.ts:147-221`) → `installZipEngine` (`engines/zip-install.ts`) | C-040, C-042.1, C-042.3 |
| Release zip extraction | the release install job (`api/engine-release-routes.ts` → `installReleaseAsset`, `engines/release-install.ts:133`) → `extractArchive` → `extractZipAll` (`engines/download.ts:528-534`) on Linux and the phone | C-041, C-042.2, C-042.4 |
| Transfer addresses | `POST /api/v1/media/:id/address`, `GET /api/v1/media-transfer/:token` (`gallery/transfer/media-transfer-routes.ts`) on the forwarding device | C-050 |
| Media host file read | `GET /api/v1/media/:id/file` and `/api/link/v1/media/:id/file` (`media/http/media-routes.ts:58-66`, one handler on both mounts) | C-050.1 to C-050.6, C-108 |
| Link read | `LinkMediaClient.mediaFile` (`backend/forwarding/link-media-client.ts:95-97`) via `ForwardedMedia.file` (`forwarded-media.ts:80-82`) | C-050, C-108 |

### Test IDs

From `specs/downloads-safety/validation/test-ids.json`. Each is added as `data-testid` on an element that already exists, with no visible change:

| ID | Element (file) |
|---|---|
| `models.detail.dialog` | the model dialog's `SheetContent` (`ModelDetailDialog.tsx:546`) |
| `models.detail.autotune` | the auto-tune start button inside `AutoTune` (`ModelDetailDialog.tsx:1341` onward) |
| `models.tune_result.dialog` | `AlertDialogContent` of `AutoTuneResultDialog` |
| `models.tune_result.download_log` | the "Download run log" checkbox `input` (`:1308`) |
| `models.tune_result.save` | the `AlertDialogAction` Save button (`:1312`) |
| `app.toast` | the toasts `onTuneSave` raises (success, save failure, run log failure), through Sonner's per-toast `testId` option (sonner 2.0.8 renders it as `data-testid` on the toast `li`) |

## 3. Harness the checks need (test author; test files only unless marked)

1. **Download harness** (`turbollm/src/downloads/test-support/download-harness.ts`, new). It makes a manager with the DLSF-C-103 seams: the source stub's `get`, a per-folder free space map, a manual clock, a recording rescan and settled observer that a test can make throw, and the log probe as the warning sink. Fresh model and data folders per test. Two modes, chosen by the test run, because the characterisation methods also run on the baseline build, where no seam exists:
   - `seamed` (candidate): seams passed to the constructor (section 5.1).
   - `baseline`: the module seam `setDownloadGetForTests`, real time, and free space supplied by patching `fs.statfsSync` through `createRequire(import.meta.url)('fs')` plus `syncBuiltinESMExports()` (the same technique as the workflows `DiskSpace` patch and the MSTI fault injector). The steps the checks exempt on baseline (two managers, manual-clock steps, M's request count) are skipped only in this mode, by name.
   - **restart** `stop`: `await manager.stop()`, then a new manager on the same data folder. **restart** `hard_kill`: a crash image, as MSTI's `crashImageOf`: copy the data folder and every `.part` file while the source stub holds the body, abandon the old manager without `stop`, start a new manager on the copy (DLSF-SF-9).
2. **Source stub** (`downloads/test-support/source-stub.ts`, new). One loopback HTTP(S) server answering as `huggingface.co`, `cdn-lfs.dlsf.test`, `raw.dlsf.test`, `other.dlsf.test`, `models.dlsf.test`, with every per-file behaviour checks.md lists (ETag kinds, ignore Range, 416 with or without `bytes */n`, version switch after request N, a 206 from another byte, short or other length, cut after N bytes, no length, throttle, hold until released, redirect chains). It records origin, path, `Authorization`, `Range`, `If-Range`, `Accept-Encoding` and bytes sent. In `seamed` mode it is reached two ways:
   - as an injected `get` that routes by host name (most contracts);
   - through the **real** `httpGet` for DLSF-C-011 and the DLSF-C-101 (4) timeout runs, using two test-only options on `HttpGetInit` (production code, section 5.1): `connect(url) → { host, port }` (curl `--resolve`: the socket goes to loopback, `Host` and TLS SNI stay the URL's) and `ca` (the test CA). The test CA and a leaf for `huggingface.co` and `*.dlsf.test` are generated by the harness with `openssl` into a temporary folder per run, never committed (DLSF-SF-8).
   - `models.mgwf.test` and `ModelHost` (`media/workflows/test/test-support/model-host.ts`) stay as they are; ModelHost's `stop` should restore what it replaced once `setDownloadGetForTests` returns it (workflows RP-36, test author's change).
3. **fs-intercept** (`turbollm/src/test-support/fs-intercept.ts`, new, shared). It wraps, on the CommonJS `fs` and `fs/promises` module objects followed by `syncBuiltinESMExports()`, every call the daemon uses on a path: `existsSync`, `statSync`, `lstatSync`, `openSync`, `open`, `writeSync`, `write`, `closeSync`, `close`, `renameSync`, `rename`, `linkSync`, `link`, `copyFileSync`, `copyFile`, `rmSync`, `rm`, `unlinkSync`, `unlink`, `mkdir`, `mkdirSync`. Write streams reach it because `fs.WriteStream` calls `open`, `write` and `close` on its `fs` option, whose default is the `fs` module object. A rule matches a path (exact, or a suffix such as `b.gguf.part`) and can run an action before or after the call, delay it, or fail it with an errno. It records every matched call in order. `disarm()` restores the originals and releases held calls; tests call it in `t.after`. It needs no production change, so it works on the baseline build. Coordinate with test-support's shared helpers (section 9).
4. **Log probe**: in `seamed` mode the manager's `warn` seam; for a booted daemon, test-support's single daemon log capture (TSUP-C-034). Every captured warning is judged by `tools/reference/dlsf_warning_line.py`'s rule, with `hf_DLSFTESTTOKEN0000` and every source address of the run as secrets.
5. **Memory probe** (`*.measure.ts`, like `api/test/images-long-hold.measure.ts`): resident memory every 50 ms of the daemon process under a release build. **Slow volume** and **small volume**: on Linux, a size-limited `tmpfs` (small) and a `dm-delay` or `blkio` throttled loop device (slow); on macOS, an `hdiutil` disk image of fixed size (small) only. These are measure-machine set-ups, not unit-test code (DLSF-SF-10).
6. **Staging probe**: a recursive listing with sizes of the daemon data folder and `os.tmpdir()`, before and after each request.
7. **Archives**: `python3 -B tools/reference/dlsf_fixtures.py --zips <dir> --install-marker <name> --engine-program <program>` and `--large <dir>`; the stand-in engine program is the one `zip-install.test.ts`'s `STUB_PROBE` cases already install. Upload and release contracts run on Linux (DLSF-SF-3).
8. **Link pair** for C-050: the media-generation link pair (`media/test/test-support/forward-pair.ts`, `forward-proxy.ts`), with the proxy counting bytes over the link and the host's request log recording `Range` and `If-Range` per media file read. The "older host" is the link pair's host booted from the baseline build: in-process this is a host whose `/media/:id/file` handler is the baseline one, which the test author can reach by booting a second host with the serve rules of `whole_file` (a test seam on the host's route options is not allowed; DLSF-SF-12 asks how).
9. **Browser** for C-030 and W-001: Playwright against a booted daemon behind Vite, as MSTI's `web/e2e/msti/daemon-launch.ts` does; request initiator from `page.on('request')` plus CDP `Network.requestWillBeSent` (`initiator.type` `script` versus a navigation or download); an init script that wraps `URL.createObjectURL` and counts calls; `page.on('download')` for the saved file. The remote flow (C-030.6) uses a second browser context over the LAN ingress with an API key.

## 4. Test files and order (characterisation first)

**Commit 1: the characterisation suite only** (test files and test-support only). Header records `base: 731a03c0`. Each file runs in both harness modes; the test author records the baseline run.

| File | Criteria named in test names |
|---|---|
| `src/downloads/test/dlsf-char-resume.test.ts` | C-001.1 to .4, C-007.1, C-003.1 to .4, C-004.1 to .5 (C-004.4's request count only in `seamed`) |
| `src/downloads/test/dlsf-char-restore.test.ts` | C-002.1 to .5 (fixture `download-list-before.json`, both directions) |
| `src/downloads/test/dlsf-char-body-end.test.ts` | C-005.1 to .5 (C-005.5 by fs-intercept `ENOSPC` here, small volume in the measure job, DLSF-SF-10) |
| `src/downloads/test/dlsf-char-disk.test.ts` | C-006.1 to .4 (two managers only in `seamed`) |
| `src/downloads/test/dlsf-char-control.test.ts` | C-007.2 to .5, C-008.1 to .3, C-009.1 to .3 |
| `src/downloads/test/dlsf-char-rescan.test.ts` | C-010.1 to .5 (real time on baseline) |
| `src/downloads/test/dlsf-char-http.test.ts` | C-011.1 to .3, identity encoding |
| `src/media/workflows/test/dlsf-char-pacing.test.ts` | C-012.1 to .3 (real time on baseline) |
| `src/engines/test/dlsf-char-zip-upload.test.ts` | C-040.1 to .10 (Linux) |
| `src/engines/test/dlsf-char-release-zip.test.ts` | C-041.1 to .5 (Linux) |
| `src/media/test/dlsf-char-forwarded-unreachable.test.ts` | C-050.9 |
| `src/downloads/test/dlsf-vectors.test.ts` | every `dlsf_*` vector the contracts cite, through the running manager, judged by the reference tools |

Expected red on baseline even so, which the checks already say: none of the above except C-006.4's "exactly one warning" (DLSF-SB-5, DLSF-SF-2) and C-040.5 (DLSF-SF-3).

**Commit 2: failing tests for the new outcomes**

- `src/downloads/test/dlsf-never-replace.test.ts`: C-020.1 to .5 (raced case red on baseline).
- `src/downloads/test/dlsf-failure-warnings.test.ts`: C-021.1 to .6, the C-105 log-write-fails run.
- `src/downloads/test/dlsf-seams.test.ts`: C-103 (two managers, two sources; nested `setDownloadGetForTests`), C-101 (4) timeouts on the manual clock, C-004.4 request count.
- `src/media/workflows/test/dlsf-pacing-clock.test.ts`: C-104 on the media module's manual clock.
- `src/api/test/dlsf-run-log-address.test.ts`: C-030.3 to .5, .7, C-106 (token length, restart).
- `web/e2e/dlsf/dlsf-run-log.spec.ts` (+ `daemon-launch.ts`, `playwright.dlsf.config.ts`): C-030.1, .2, .6, W-001.1, .2.
- `src/engines/test/dlsf-zip-staging.test.ts`: C-042.3.
- `src/media/test/dlsf-forwarded-ranges.test.ts`: C-050.1 to .7, .10, C-108 (`fr-008`, `fr-009` on both mounts).
- Measures: `src/downloads/test/dlsf-download-memory.measure.ts` (C-022), `src/engines/test/dlsf-archive-memory.measure.ts` (C-042.1, .2, .4), `src/media/test/dlsf-forwarded-memory.measure.ts` (C-050.8, .11, phone as forwarding device).

The existing buffer-based zip tests (`zip-reader.test.ts`, `zip-install*.test.ts`, `download.extract.test.ts`) call `readZipEntries(buf)`, `inflateEntry(buf, …)`, `extractZipAll(buf, …)` and `installZipEngine(…, buf, …)`; they are moved to the file-based signatures of section 5.6 by the test author in commit 2 (they are read-only to the implementer). The existing download tests keep compiling because the constructor keeps its four positional parameters (section 5.1).

**Then production, in this order; each step keeps every characterisation test green before the next:**

1. **Seams** (C-103, C-104): constructor seams with today's defaults, `setDownloadGetForTests` returning what it replaced, `httpGet` timers and test-only `connect`/`ca`, the media pacing clock. Pure plumbing.
2. **Download manager split** (DLSF-RP-1): pure move into the files of section 5.2, public API and manifest format unchanged.
3. **Failure warnings** (C-021, C-105) and the one free-space warning (C-006.4).
4. **Row options and bounded restart** (C-101: options recorded on the row before the first persist and pump; restart at most once per attempt).
5. **Exclusive final name** (C-020).
6. **Run log address** (C-030, C-106, W-001).
7. **Archive reader from a file, staged upload, streamed release extraction** (C-040 to C-042, C-107), after the pure move of `multipart.ts` (DLSF-RP-2).
8. **Forwarded ranges** (C-050, C-108), only after media-store-integrity's serve step is merged into this branch (section 9).

## 5. Changes by requirement

### 5.1 Seams (C-103, C-104, C-101 (4))

`downloads/download-seams.ts` (new, about 50 lines):

```ts
export interface DownloadClock { now(): number; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void }
export type FreeSpace = (dir: string) => number | null      // null: unreadable; never logs
export type Warn = (line: string) => void
export interface DownloadSeams { get: DownloadGet; freeSpace: FreeSpace; clock: DownloadClock; warn: Warn }
export function systemSeams(): DownloadSeams                // httpGet with the system clock, statfs, Date/setTimeout, console.warn
```

- `DownloadManager` constructor: today's four positional parameters plus `seams: Partial<DownloadSeams> = {}` as the fifth, merged over `systemSeams()`. The existing tests and `boot.ts` (`:286-291`) compile unchanged; `boot.ts` needs no edit.
- While tests still use it, `setDownloadGetForTests(get): DownloadGet` returns the function it replaced (C-103's nested rule). The default `get` of a manager made without one reads the module seam at call time, so today's tests still reach their doubles. The `let` stays counted in the ratchet; removing it is DLSF-RP-3 once the tests have moved onto the constructor.
- `freeBytesAt(dir)` stays exported (model-downloads' offer uses it) but no longer logs; the warning moves to the disk guard (section 5.3).
- Every time read in the manager goes through `seams.clock`: row IDs (`dl-<now base36>-<seq>`), `createdAt`, `finishedAt`, provenance `at`, `lastDataAt`, the speed window, the held rescan timer.
- `HttpGetInit` gains `timers?: { setTimeout; clearTimeout }` (the manager passes its clock), and the test-only `connect?(url: URL): { host: string; port: number }` and `ca?: string`. Production never sets `connect` or `ca`; `stack-decision.md` records them.
- `ModelDownloadsDeps` gains `clock: MediaClock`; `WorkflowsModuleDeps` gains `clock` and `media-module.ts` passes `options.clock`. `send()` reads `clock.now()`, `flushLater` uses `clock.setTimeout`, and the `setInterval` ticker becomes a self-rearming `clock.setTimeout` of `TICK_MS`; `stop()` clears both through the clock.

### 5.2 Download manager split (DLSF-RP-1, workflows RP-32, RP-47)

A pure move under the characterisation suite. `downloads/downloads.ts` becomes the public module: it re-exports `DownloadManager`, `DownloadError`, every exported type and constant, `SINGLE_FILE_MODEL_RE`, `freeBytesAt` and `setDownloadGetForTests`, so the importers (`boot.ts`, `api/downloads-hf-routes.ts`, `link/`, `media/workflows/model-downloads.ts`, tests) compile unchanged. Every new file stays under 300 lines and every function under 50.

| File | Contents | Est. lines |
|---|---|---|
| `download-manager.ts` | the class: public methods, queue pump, concurrency, row index, terminal trimming, settle | ~280 |
| `enqueue-targets.ts` | input to targets: raw address, HF resolve address, repo file, explicit subdir and folder, expansion, held rows, `takeOverPart` | ~250 |
| `hf-addresses.ts` | `hfBaseUrl`, `isHfOrigin`, `isHfCommitUrl`, `sameHfFile`, `parseHfResolveUrl`, `hfResolveUrl`, `normalizeHfBlobUrl`, `safePathname` | ~120 |
| `file-transfer.ts` | one attempt of one row: prefix hash, request, 416 settle, reply judgement, streaming, size, checksum, GGUF check; returns an outcome the manager applies | ~250 |
| `resume-reply.ts` | pure: `strongValidator`, `validatorChanged`, `fileVersionOf`, `sameFileVersion`, `versionChanged`, `rangeContinues`, `contentRangeFull`, `unsatisfiedRangeLength`, and `judgeResumeReply(row, startAt, reply)` returning `continue`, `from_zero`, `source_changed`, `not_continuing` (the `dlsf_resume_reply` vector) | ~160 |
| `final-name.ts` | `takeFinalName(part, dest)` (section 5.5) | ~50 |
| `disk-guard.ts` | the disk rule over `FreeSpace`, `volumeOf`, unwritten bytes per volume, the one warning | ~110 |
| `download-list.ts` | manifest read and write, format unchanged, through `writeFileAtomicSync` (`util/atomic-write.ts`) instead of the local copy | ~110 |
| `provenance.ts` | provenance list read, replace by destination, write | ~70 |
| `library-rescan.ts` | the held rescan on the clock, remembering the last row that requested it | ~60 |
| `destinations.ts` | `destKey`, `sameDest`, `foldsCase`, `onAndroidSharedStorage`, `assertInsideModelDir`, `realOfNearest`, `safeRelativeSubdir`, `repoSubdir` | ~130 |
| `download-warnings.ts` | `reportFailure(warn, { downloadId, operation, error })` (section 5.3) | ~35 |
| `download-seams.ts` | section 5.1 | ~50 |

The restart on a changed source becomes a loop inside `file-transfer.ts` with `restartsLeft = 1` per attempt, replacing the recursive `return this.run(rec)` (`:1054`, `:1096`).

### 5.3 Failure warnings (C-021, C-105) and the disk warning (C-006.4)

`reportFailure` writes one line: `[downloads] <download ID> <operation> failed: <first line of the error message>`, or `[downloads] <operation> failed: …` when no single row is concerned (the download list). It never formats request headers, the token or the row's URL; the message is the error's own, cut at the first newline. A throwing `warn` is caught and dropped with a comment, so reporting never changes a row (C-105). Operations and where they are reported:

| Operation | Where | Download ID |
|---|---|---|
| `rescan` | `library-rescan.ts` flush | the last row whose finish requested it (`rs-001` to `rs-008`) |
| `settled observer` | `settle` | the settling row |
| `partial file removal` | `dropPart`'s later removal | the cancelled or removed row |
| `download list write` | `download-list.ts` write | none |
| `provenance write` | `provenance.ts` write | the finished row |

The free space: `FreeSpace` returns null without logging; `assertDisk` writes the only warning, naming the folder (today two lines are written, DLSF-SB-5).

### 5.4 Row options and the bounded restart (C-101)

`commit()` takes each target's options (`group`, `rescan`, `onSourceChange`) and sets them on the row before the first `persist()` and `pump()`; `enqueueGroup` passes them instead of assigning them after (`:482-484`). The short-body rule reads a row option `keepPrefixOnShortBody` derived from `group !== undefined` when rows are made and restored, so the manifest format does not change (C-002.4 both directions). The restart after a changed source runs at most once per attempt (section 5.2).

### 5.5 Exclusive final name (C-020)

`takeFinalName(part, dest)`: `linkSync(part, dest)`, which fails with `EEXIST` when the name exists at that moment, then `unlinkSync(part)`. On `EEXIST` the manager removes the part and ends the row `dest_exists`, failure `other`, no provenance, no rescan (today's message). No presence check decides anything. A file system without hard links (FAT/exFAT shared storage on Android, some network shares) answers `EPERM`, `ENOTSUP` or `ENOSYS`: what happens then is DLSF-SF-5 and is not built until the owner decides. The crash window between the link and the unlink is DLSF-SF-6.

### 5.6 Archives (C-040 to C-042, C-107)

`engines/zip-reader.ts` stays the leaf (import-cycle rule, `engines/import-cycles.test.ts`) and becomes file-based:

```ts
export async function openZip(path: string): Promise<ZipArchive>   // reads the tail (last 64 KiB + 22), Zip64, the whole directory; every cap checked here
export interface ZipArchive { readonly path: string; readonly entries: readonly ZipEntry[] }
export async function unpackMember(archive: ZipArchive, entry: ZipEntry, target: string): Promise<void>  // streamed; count capped at declared size; CRC-32 while streaming
export async function readLinkText(archive: ZipArchive, entry: ZipEntry): Promise<string>               // capped length
export async function extractZipAll(archivePath: string, destDir: string): Promise<void>
```

- The streamed unpack is `createReadStream(path, {start, end})` → `createInflateRaw()` (deflate) → a `Transform` that counts bytes, refuses past the declared size and updates the CRC → `createWriteStream(target)` through `pipeline`. `crc32(chunk, previous)` keeps the table fallback for Node 18 (Android) and becomes incremental; the module `let crcTable` becomes a lazily built `const` holder (removes one `no-module-let` finding).
- `installZipEngine(enginesRoot, zipFileName, archivePath, opts)`: the cap is the staged file's size; selection, link copies, the total cap and the swap after a probe are as today.
- Upload route: the `bodyLimit` and `parseBody` pair is replaced by the streaming `readMultipart` (moved to `src/http/multipart.ts`, DLSF-RP-2) writing the `file` part to `<dataDir>/engines/.uploads/<uuid>.zip`, counting bytes and refusing 413 `zip_too_large` as soon as the part passes `value:dlsf.zip.max_upload_bytes`, plus a request cap of the same plus 1 MiB for the other parts. The staged file is removed in `finally`, also when the client aborts. Because the upload slot is exclusive (`engineWork.zipUploadInFlight`), any file in `.uploads` at the start of an upload is a leftover of a crash and is removed first. The route's guards (`zipUploadGuard`) are unchanged and still run before the body is read.
- `extractArchive` (`engines/download.ts:532-534`) calls `extractZipAll(archive, destDir)` with the path.
- One reader for the gallery's import too is guidance only (C-107); moving `media/gallery/zip/zip-reader.ts` onto this reader is DLSF-RP-4 and not in this diff.

### 5.7 Run log address (C-030, C-106, W-001)

Daemon:

- `api/run-log-answer.ts` (new): `runLogAnswer(c, bench)` is today's `GET /api/v1/bench/log` body (404 `no_bench_log`, the `autotune-<slug>-<date>.json` disposition, the JSON). The read route calls it (DLSF-RP-6, an extract).
- `POST /api/v1/bench/log/address` in `diagnostics-routes.ts`: 404 `no_bench_log` when there is no log; otherwise `gallery.tokens.issue({ kind: 'run_log' }, keyIdOf(c))` and `{ url, expires_at }`. It sits under `/api/v1/bench`, unmapped in `requiredCapability`, so lanAuth refuses exactly the callers it refuses for the read (C-030.7).
- `TransferTarget` gains `{ kind: 'run_log' }`. `TransferTokens.issue` takes the lifetime from the target: `value:dlsf.address.lifetime_s` for `run_log` (a `DLSF_VALUES` constant), single-use.
- Transfer route: `run_log` is spent when its request starts, like an export, and answered by `runLogAnswer` through a new `TransferParts.serveRunLog`. `keyStillValid` for `run_log` is "the key still exists".
- Wiring: `register-gallery.ts` passes `serveRunLog: (c) => runLogAnswer(c, d.bench)`.

Web:

- `saveFromAddress` moves from `web/src/media/gallery/transfer-address.ts` to `web/src/lib/save-from-address.ts`; the gallery imports it from there (DLSF-RP-7).
- `downloadBenchLog()` in `lib/api.ts`: `request<TransferAddress>('/api/v1/bench/log/address', { method: 'POST' })`, then `saveFromAddress(url)`. A refusal rejects with the daemon's `ApiError` as today, so the dialog's toast text is unchanged (`no_bench_log` message, or `string:dlsf.page.bench_log_failed`).
- `ModelDetailDialog.tsx`: the test IDs of section 2 and `testId: 'app.toast'` on the three toasts of `onTuneSave`. Nothing else in the dialog changes.
- After this, `downloadWithAuth` and `downloadChatExport` have no production caller (DLSF-RP-8).

### 5.8 Forwarded ranges (C-050, C-108), on top of media-store-integrity's serve step

Media-store-integrity adds `media/http/stored-file-answer.ts` (`answerStoredFile(c, store, item, rules)`) and moves the transfer route's local branch onto it with `single_range`, `media_id`, the disposition, `no-store` and spend on last byte. This plan builds on that:

- **One header builder** (C-108, `inspect:dlsf-transfer-headers-one-place`): `transferAnswerHeaders(item, { disposition, span })` exported from `stored-file-answer.ts`: content type, disposition, `nosniff`, `no-store`, `accept-ranges: bytes`, `etag: "<media id>"`, and `content-length`/`content-range` for the span. `answerStoredFile` uses it for transfer rules and the forwarded relay uses it too.
- **Host side**: the media file read (`media-routes.ts`, both mounts) answers with rules `single_range` and `media_id`, so it honours one `bytes=` span and `If-Range`, several spans or another unit serving the whole file. This contradicts MSTI-C-004.2 (DLSF-SF-1) and is not built until the owner decides.
- **Link client**: `mediaFile(mediaId, signal, ask: { range?: string; ifRange?: string })` sends the two headers and returns a new `HostFile` answer: `{ kind: 'file', status: 200 | 206, contentLength, contentRange, body }`, `{ kind: 'unsatisfiable', contentRange }` for 416, or today's `refused` and `unreachable`. `open()` stays for thumbnails and events. The 30-minute total deadline is DLSF-SB-9.
- **ForwardedMedia.file(mediaId, signal, ask)** maps it to `HostRead<HostFile>`.
- **Transfer route, forwarded branch**: passes the browser's `Range` and `If-Range`; relays status, `content-length`, `content-range` and the headers from `transferAnswerHeaders` (the ETag is always `"<media id>"`, also behind an older host, DLSF-SF-13); 416 relayed with `bytes */<size>` and no body; the body streamed, never buffered or stored; spend on the last byte only when the relayed answer reaches the end (200, or a 206 whose range ends at `size - 1`), as the local branch does (C-050.10). Host out of reach stays `hostRefusal` (C-050.9).
- The forwarding device's own `GET /api/v1/media/:id/file` (`hostFile`, `host-media.ts`) is not changed.

## 6. Files this target changes (summary)

Daemon:

- New in `downloads/`: `download-manager.ts`, `enqueue-targets.ts`, `hf-addresses.ts`, `file-transfer.ts`, `resume-reply.ts`, `final-name.ts`, `disk-guard.ts`, `download-list.ts`, `provenance.ts`, `library-rescan.ts`, `destinations.ts`, `download-warnings.ts`, `download-seams.ts`.
- Changed: `downloads/downloads.ts` (becomes the re-exporting public module), `downloads/http-get.ts` (timers, test-only `connect` and `ca`).
- Media: `media/workflows/model-downloads.ts`, `media/workflows/workflows-module.ts`, `media/media-module.ts` (passes the clock), `media/gallery/transfer/transfer-tokens.ts`, `media/gallery/transfer/media-transfer-routes.ts`, `media/gallery/register-gallery.ts`, `media/http/stored-file-answer.ts` (MSTI's file), `media/http/media-routes.ts`, `media/backend/forwarding/link-media-client.ts`, `media/backend/forwarding/forwarded-media.ts`, `contract/media-gallery.ts` (the `run_log` target is internal; `TransferAddress` reused).
- Engines and API: `engines/zip-reader.ts`, `engines/zip-install.ts`, `engines/download.ts` (one call), `api/engine-registry-routes.ts`, `api/diagnostics-routes.ts`, new `api/run-log-answer.ts`; `media/http/multipart.ts` moved to `http/multipart.ts` with its four media importers updated (DLSF-RP-2).

Web: `web/src/lib/api.ts`, new `web/src/lib/save-from-address.ts`, `web/src/media/gallery/transfer-address.ts` (import), `web/src/screens/models/ModelDetailDialog.tsx` (test IDs and toast `testId` only).

Docs: `docs/stack-decision.md` entries for the constructor seams and the test-only `connect`/`ca` on `httpGet`, the exclusive final name, the file-based archive reader and the upload staging folder, the run log address on the gallery's token store, and the forwarded range pass-through.

Not changed: `boot.ts` (defaults suffice), `engines/comfy-guard.ts`, `auth.ts` (the address route inherits the read's refusals), the Downloads panel.

## 7. Refactors this plan depends on (proposals for the owner)

Each is written in `REFACTOR-PROPOSALS.md` under "Raised by downloads-safety".

- **DLSF-RP-1** download manager split (section 5.2): required, the spec scope names workflows RP-32 and RP-47.
- **DLSF-RP-2** move `media/http/multipart.ts` to `src/http/multipart.ts`: required for the streamed upload without the engine route reaching into the media module.
- **DLSF-RP-6** extract `runLogAnswer` from `diagnostics-routes.ts`: required for one answer on both routes.
- **DLSF-RP-7** move `saveFromAddress` to `web/src/lib/`: required for the page not to import from the gallery.
- **MSTI serve step** (`stored-file-answer.ts`): required for section 5.8; not this feature's work.

## 8. Quality ratchet on touched files

The profile's per-file checks run on every touched file and the ratchet holds inherited counts. Inherited findings measured on `731a03c0`:

| File | Biome | ast-grep rules |
|---|---|---|
| `downloads/downloads.ts` | 5 (file 1 820 lines; `enqueue` and `run` over lines and complexity) | 2 (`let downloadGet`; `writeFileAtomic`'s own write) |
| `downloads/http-get.ts` | 1 (`httpGet` complexity) | 0 |
| `engines/zip-reader.ts` | 2 (`readZipEntries`) | 2 (`let crcTable`; `writeFile` in `writeMember`) |
| `engines/zip-install.ts` | 1 | 4 |
| `engines/download.ts` | 5 | 8 |
| `api/engine-registry-routes.ts` | 4 | 0 |
| `api/diagnostics-routes.ts` | 6 | 0 |
| `web/src/lib/api.ts` | 2 | 0 |
| `web/src/screens/models/ModelDetailDialog.tsx` | 10 | 0 |

The split brings `downloads.ts` to zero. `zip-reader.ts`'s rewrite removes its four. The route files and `ModelDetailDialog.tsx` get small edits that must not raise their counts; the upload handler is moved out of the registration function into its own function to keep `engine-registry-routes.ts` from gaining one.

## 9. Overlap with features built before or in parallel

- **media-store-integrity** (built first):
  - It moves the local serve branch of `media-routes.ts` `/:id/file` and of `media-transfer-routes.ts` into `media/http/stored-file-answer.ts` (MSTI plan section 5.4). Section 5.8 is planned on top of it and starts only after MSTI is merged into this branch.
  - Conflict: MSTI-C-004.2 pins the parent media file read answering 200 with the whole file whatever range is asked, and MSTI's `rules` give that route `whole_file`. DLSF-C-108 requires the same route (the media host's media file read on its API and façade) to honour `Range`. MSTI's characterisation test for MSTI-C-004.2 would turn red (DLSF-SF-1).
  - Both use process-wide `syncBuiltinESMExports` patches (MSTI's fault injector on `fs/promises`, this plan's fs-intercept on `fs` and `fs/promises`). Two armed at once in one test would wrap each other; they should be one helper, or each `disarm` must restore only what it replaced.
  - MSTI's §5.5 store split does not touch any file here.
- **gpu-guard-split**: touches `engines/comfy-guard.ts`, `engines/manager.ts`, `gateway/model-router.ts` and `boot.ts`. This plan changes none of them (`boot.ts` keeps its four-argument `DownloadManager` call). No overlap.
- **test-support**:
  - TSUP-C-033 makes `util/atomic-write.ts` take bytes; `download-list.ts` and `provenance.ts` call it with text only. No conflict, but land after it to avoid a merge in that file.
  - TSUP-C-034 adds the single daemon log capture this plan's log probe should use for booted daemons.
  - TSUP-C-042 moves the toast host into the app shell; the `app.toast` IDs are per toast, so they survive it, but the Playwright flow should be written after it lands.
  - TSUP-C-030's shared `storage-probe.ts`: this plan's staging probe and fs-intercept belong beside it (`turbollm/src/test-support/`).
  - The workflows `ModelHost` restoring `httpGet` on stop (workflows RP-36) is a test-support helper; its fix is the test author's.

## Suspected bugs

Each entry is existing behaviour on `731a03c0`. None is fixed by this plan; the owner decides each one.

### DLSF-SB-1: An unreadable download list loses every paused download, and the next write erases it
- **Location:** `downloads/downloads.ts:1358-1364` (`restore` returns on any read or parse error); `:1320-1345` (`persist` overwrites the list on the next row change).
- **Today:** if `manifest.json` cannot be read or parsed (a permission change, a disk error, a file truncated by a non-atomic copy or a sync tool), restore brings back no rows, logs nothing, and the first row change writes an empty or new list over the old one.
- **Why wrong:** every paused download disappears silently and the old list is destroyed, although the `.part` files are still on disk; the next enqueue of such a file deletes its `.part` (`takeOverPart`, `:652`) because no errored row vouches for it. Gigabytes are thrown away with no trace.
- **Reproduce:** pause a download, stop the daemon, `chmod 000 <data>/downloads/manifest.json`, start the daemon: the Downloads panel is empty and no log line says why. Restore the permission and start a new download: the old list file now holds only the new row.
- **Severity:** medium.
- **Recommendation:** fix now as a new criterion: log one `[downloads]` warning and keep the unreadable file aside (rename to `manifest.json.unreadable-<time>`) before any write.

### DLSF-SB-2: An unreadable provenance list is silently emptied on the next finished download
- **Location:** `downloads/downloads.ts:1300-1307` (`loadProvenance`), `:1309-1315` (`saveProvenance`).
- **Today:** a provenance file that cannot be parsed loads as empty with no log; the next finished download writes a list holding only itself.
- **Why wrong:** every "Downloaded" mark in Discover that came from provenance is lost permanently and silently.
- **Reproduce:** write `{` into `<data>/downloads/provenance.json`, start the daemon, finish any download, read the file: one entry.
- **Severity:** low.
- **Recommendation:** fix later (same treatment as DLSF-SB-1), or include in DLSF-SB-1's criterion.

### DLSF-SB-3: A crash right after a download takes its final name leaves a row that re-downloads and then fails as "a file appeared"
- **Location:** `downloads/downloads.ts:1249-1255` (`renameSync` then `persist`).
- **Today:** the rename happens before the row is marked done and the list written. A kill in between leaves the list saying the row is unfinished; restore brings it back paused with received 0 (no `.part`); Resume downloads the whole file again and `finish()` then refuses it with `dest_exists` and deletes the new copy.
- **Why wrong:** the user's finished model is fine, but the row reads as failed with a message blaming a file "that appeared", and a full re-download was wasted.
- **Reproduce:** fs-intercept: hard-kill right after the rename of `model.gguf.part` to `model.gguf`; start the daemon; the row is paused at 0; Resume: the whole file is fetched and the row ends `error` with `string:dlsf.error.dest_exists`.
- **Severity:** low (narrow window).
- **Recommendation:** fix later; the same window exists after section 5.5's link (DLSF-SF-6), so decide them together.

### DLSF-SB-4: `stop()` leaves the held rescan timer running
- **Location:** `downloads/downloads.ts:725-729` (`stop` never clears `rescanTimer`), `:1264-1266`.
- **Today:** a rescan held back for 15 s still fires after the manager stopped, calling the library rescan of a daemon that is stopping, or, on an in-process restart, of the old daemon beside the new one's.
- **Why wrong:** work runs after stop resolved; two rescans of the same folders can overlap after a Settings restart.
- **Reproduce:** start a two-shard download, let shard 1 finish (timer armed), call `stop()`, wait 15 s: the recording rescan receives a call.
- **Severity:** low.
- **Recommendation:** fix now inside DLSF-C-102 (stop resolves with nothing pending): clear the timer in `stop`. Needs a criterion line or an owner note that it is covered by C-102.

### DLSF-SB-5: An unreadable free space writes two warnings, not one
- **Location:** `downloads/downloads.ts:1435` (`freeBytesAt` warns) and `:839` (`assertDisk` warns again).
- **Today:** one refused enqueue writes `[downloads] reading the free space at <probe> failed: …` and `[downloads] the free space at <dir> cannot be read; the download is refused`.
- **Why wrong:** DLSF-C-006.4 is a characterisation criterion requiring exactly one warning; it cannot pass on the baseline build.
- **Reproduce:** make `statfsSync` throw for the model folder (fs-intercept), enqueue a raw address: two lines.
- **Severity:** low.
- **Recommendation:** fix now (section 5.3 already does); the checks' "run on the baseline build too" for this step needs an exception (DLSF-SF-2).

### DLSF-SB-6: A media model row whose source keeps changing loops forever
- **Location:** `downloads/downloads.ts:1048-1055`, `:1091-1097` (`return this.run(rec)` with no bound).
- **Today:** each changed reply restarts the row from byte 0 in the same attempt, without limit.
- **Why wrong:** a CDN whose edges alternate between two ETags makes the row request the file endlessly; DLSF-C-101 bounds it to once.
- **Reproduce:** source stub switching version on every request for a media row: the request count grows until the test stops.
- **Severity:** medium.
- **Recommendation:** already covered by DLSF-C-004.4 and C-101 (section 5.4); listed so the owner sees it is a behaviour change, not a pure refactor.

### DLSF-SB-7: Cancel can throw after marking the row cancelled, so the list is not written
- **Location:** `downloads/downloads.ts:659-673` (`cancel` → `dropPart` → immediate `rmSync`, `:802`, not caught).
- **Today:** if the first removal of the `.part` throws (`EPERM`/`EBUSY` on Windows while antivirus holds it, `EACCES`), `cancel` throws after `rec.status = 'cancelled'`; `persist()` and `pump()` are skipped. The route answers 500; the list still holds the row as downloading or paused.
- **Why wrong:** after a restart the cancelled row comes back paused; the queue does not start the next row until something else pumps.
- **Reproduce:** fs-intercept: fail the first `rmSync` of `a.gguf.part` with `EPERM`; cancel: 500; restart: the row is paused.
- **Severity:** low.
- **Recommendation:** fix now with C-021.3's removal reporting: report the failure, keep going, and let the later removal retry.

### DLSF-SB-8: Group options are set after the rows were persisted and started
- **Location:** `downloads/downloads.ts:476-486` (`enqueueGroup` assigns `group`, `rescan`, `onSourceChange` after `commit()` has persisted and pumped).
- **Today:** the first list write holds the media rows without their options; a kill before the second write restores them as chat rows (a rescan on finish, no restart on change, short body drops the prefix).
- **Why wrong:** DLSF-C-002.5 and C-101 (options recorded on the row) can fail across a badly timed crash.
- **Reproduce:** fs-intercept: hard-kill after the first `manifest.json.tmp` rename during `enqueueGroup`; restart: the rows have no `group`.
- **Severity:** low.
- **Recommendation:** fix now inside C-101 (section 5.4).

### DLSF-SB-9: A forwarded file transfer is cut after 30 minutes however fast it is still going
- **Location:** `media/backend/forwarding/link-media-client.ts:23`, `:96` (`AbortSignal.timeout(TRANSFER_DEADLINE_MS)` is a total deadline).
- **Today:** the comment says the deadline "only stops one that has stalled for good", but it aborts every transfer at 30 minutes from its start.
- **Why wrong:** a 1 GiB video over a link at 0.5 MB/s (about 34 minutes) is cut near the end every time; before this feature the browser could not resume it at all.
- **Reproduce:** link proxy throttled to 400 KiB/s, download a 1 GiB forwarded item through its address: the response ends after 30 minutes with the file incomplete.
- **Severity:** medium.
- **Recommendation:** fix now as a new criterion: a stall deadline (no bytes for N seconds) instead of a total one; the value needs an owner decision.

### DLSF-SB-10: A symlink member's text is inflated whole, up to 2 GiB
- **Location:** `engines/zip-reader.ts:306`, `engines/zip-install.ts:171` (`inflateEntry(buf, link)`).
- **Today:** a member marked as a link is inflated into memory with its declared size as the only limit (up to `value:dlsf.zip.max_entry_bytes`).
- **Why wrong:** a crafted archive with a 2 GiB "link" makes the daemon allocate 2 GiB, past `value:dlsf.daemon.max_extra_memory_bytes`, before any check refuses it.
- **Reproduce:** a release zip whose member `lib/x.so` has Unix link mode and 2 GiB of deflated zeros: daemon memory grows by about 2 GiB during extraction.
- **Severity:** medium (an archive from the user or a release asset).
- **Recommendation:** fix now: cap link text (for example 4096 bytes, PATH_MAX); the cap and the answer for a longer one need an owner decision (DLSF-SF-4 option).

### DLSF-SB-11: The page revokes the run log's object URL in the same tick as the click
- **Location:** `web/src/lib/api.ts:1257-1262`.
- **Today:** `a.click()` then `URL.revokeObjectURL(url)` at once.
- **Why wrong:** Firefox and Safari may start the download after the click returns; revoked first, the save fails silently or saves nothing.
- **Reproduce:** Firefox, Save tuned settings with the log chosen: on affected versions no file is saved and no toast is shown.
- **Severity:** low.
- **Recommendation:** intended to disappear: section 5.7 removes this path for the run log; the chat export path is already unused (DLSF-RP-8).

## 10. Spec feedback

Written to `SPEC-FEEDBACK.md` under "downloads-safety · web-typescript (planning)": DLSF-SF-1 to DLSF-SF-13. The ones that stop a step until decided are DLSF-SF-1 (step 8), DLSF-SF-3 and DLSF-SF-4 (step 7), DLSF-SF-5 and DLSF-SF-6 (step 5).
