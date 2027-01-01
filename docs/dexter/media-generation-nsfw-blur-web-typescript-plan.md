# Seam plan · media-generation/nsfw-blur · web-typescript

Bound to contract revision 8 of media-generation/nsfw-blur (`specs/media-generation/nsfw-blur/common.md`, `web.md`, `validation/`), target revision 2, phase implementation. 77 bound criteria: every `MGNB-C-*` sub-criterion (C-001.1 to C-014.1) and `MGNB-W-001.1`, `MGNB-W-001.2`. Android (`android.md`, `MGNB-A-*`) is another target.

Branch `dexter/media-generation-nsfw-blur-web-typescript` at `117d2107`. It holds the verified parent, workflows, chat and gallery builds. This sub-feature uses the parent through its contract surface (media item record and extension fields MGEN-C-108, store/register MGEN-C-050/055, notices MGEN-C-057, event channel, status contract MGEN-C-112, forwarding MGEN-C-107) and draws on the chat and gallery screens for its surfaces.

As in the parent and gallery plans, the link-pair flows run the forwarding device F as the TypeScript daemon booted with `media.platform: 'android'`. So MGNB-C-011 and MGNB-C-012.5/.6 are daemon and web code in this target; the Android shell is not.

This is a plan only. No production code or tests were written. What I ran:

- `git merge --ff-only dexter/media-generation-nsfw-blur-web-typescript` (to `117d2107`)
- `python3 -B run_dexter.py media-generation/nsfw-blur --target web-typescript --full`, and the same for `media-generation/api` (phase `new`, see SF-3)
- read-only `grep`, `sed` and `cat` over the code and specs

No test, lint, type check or build was run.

## 1. Assessment of the area

- **Healthy:** the parent's media code the feature hooks into: `src/media/store/*`, `src/media/events/*`, `src/media/http/*`, `src/media/media-module.ts`, `media-boot.ts`, `media-status.ts`; the chat and gallery web surfaces `web/src/media/chat/*`, `web/src/media/gallery/*`; `web/src/lib/mgen-stream.ts`, `mgch-stream.ts`, `mggl-stream.ts`.
  Exceptions:
  - `src/media/backend/forwarding/forwarded-media.ts`: `read` and `reachable` return the device's own record whatever the host answered, and `localItem` (`:211`) copies host fields one by one (SB-1, SB-2, RP-2, RP-3).
  - `src/media/store/media-store.ts` is at the file size cap (gallery RP-19). This plan adds nothing to it; verdict SQL goes in its own repository.
  - `web/src/media/MediaGenerationSection.tsx:22-24` shows defaults as stored values while the settings read has not answered (SB-3).
  - Per-item media records live in three query caches (`mgch-media`, `mggl-item`, `mggl-items` pages) that every notice must patch (RP-1).
- **Weak (wiring only):** `web/src/lib/live-events.ts` (module `let`, RP-9/RP-49 of the parent; dispatch chain RP-5 here), `src/config/config.ts` (size, comment-only catches RP-7), `web/src/screens/SettingsScreen.tsx` (RP-1 of the parent). These get one wiring line each, no logic.
- **Greenfield:** `turbollm/src/media/nsfw/` and `turbollm/web/src/media/nsfw/`.

## 2. Shape of the new code

### Daemon: `turbollm/src/media/nsfw/` (new)

| Module | Layer | Owns | Requirements (vectors) |
|---|---|---|---|
| `domain/nsfw-values.ts` | pure | The Values table, read from one place: threshold 0.5, sampled frames 8, judge timeout 30 s, idle unload 300 s (MGNB-C-109 "one place"). | C-008.7, C-109 |
| `domain/frame-sampling.ts` | pure | `sampledIndices(n, k)` = round-half-up(i·(n−1)/(k−1)), and `verdictOf(scores)`: any score ≥ threshold → `flagged`; else any null → `unchecked`/`undecodable`; else `safe`. An image is one frame. | C-008.1-.5, C-007.3, C-104 (`mgnb_frame_verdict` fv-001-fv-016) |
| `domain/verdict.ts` | pure | `Verdict = pending \| safe \| flagged \| unchecked`, `UncheckedReason = classifier_unavailable \| undecodable \| timeout`, the record fields and the `media.verdict` notice body `{ id, verdict, reason }`. | C-102 |
| `domain/classifier-state.ts` | pure | The daemon's state: `off` (judging not wanted), `unavailable` (install check failed or load failed), `checking` with the count of pending wanted items, else `ready`. Unavailable wins over checking (SF-9). | C-012.1-.4, C-105 |
| `verdict-repository.ts` | data | SQL over the verdict columns (section 4): the newest pending candidate, the pending count, the final write (`UPDATE … WHERE id = ? AND nsfw_verdict = 'pending' AND deleted_at IS NULL`, so a final verdict is absorbing and a deleted item is never written), the mirror write on F. | C-010.1, .2, .7, .11, C-101, C-102 |
| `judging-wants.ts` | service | Whether judging is wanted for an item: the daemon's own setting (`mediaGeneration.blurNsfw`), or a judge lease held by the link identity that owns the item (SF-5). Leases are held in memory; F sends them again when the link returns. | C-010.6, .10, .12, C-011.3, C-101, C-106 |
| `judge-worker.ts` | service | One worker, one item at a time, separate from the generation queue. Woken by `media.added`, a setting change, a lease and boot; it always takes the newest pending wanted item (`ORDER BY created_at DESC, id DESC`). Starts nothing while not wanted, lets the current item finish. Per item: decode the sampled frames, score them, write the verdict once, publish `media.verdict` after the commit, write one log line. A timeout through the injected `MediaClock` writes `unchecked`/`timeout` and drops the stalled classifier instance, so the next item gets a fresh one. A `media.deleted` for the running item aborts it with no write. | C-001.2, C-007.1-.3, C-010.*, C-014.1, C-101 (`mgnb_worker_judge` wj-001-wj-015, `mgnb_notice_judge` nj-001-nj-007) |
| `classifier/classifier-install.ts` | adapter | The install manifest of the classifier (`<install>/nsfw/classifier.json`: `version`, `model`, `sha256`, `input_size`, the class mapping) and the SHA-256 check of the model file. Missing file or mismatch: unavailable, nothing loaded. Reads only from the install directory. | C-009.4, C-012.2, C-105 |
| `classifier/classifier-runtime.ts` | port | `ClassifierRuntime.load(modelPath, manifest) → LoadedClassifier`; `LoadedClassifier.score(frame: RgbFrame, signal) → number`, `unload()`. The seam tests replace (section 5). | C-105 |
| `classifier/onnx-classifier.ts` | adapter | The shipped runtime (SF-1): `onnxruntime-web` (WASM, CPU only, one thread) in a child Node process started at the lowest OS priority (`os.setPriority`), tethered to the daemon (`util/tether`). Loaded on the first item, unloaded after `value:mgnb.classifier.idle_unload_s` idle. Opens no network connection. | C-009.1, .2, C-105 |
| `frames/frame-reader.ts` | adapter | Decodes the frames to score, read-only from the stored file: PNG and JPEG through `pngjs`/`jpeg-js` in a worker thread (as the gallery's thumbnail worker), checked against the parent's pixel limit (`MGEN_LIMITS.inputMaxSide`) from the header first; video frames, GIF and WebP through the host's ffmpeg (count pass, then a `select` of the sampled indices as raw RGB at the model's input size). A frame that cannot be decoded is `null`. Without ffmpeg: SF-4. | C-008, C-104, C-007.3 |
| `judge-log.ts` | service | One line per final verdict: `[media] nsfw verdict media=<id> verdict=<v> reason=<r> classifier=<version> duration_ms=<n>`. Never a score, prompt, path or pixels. Nothing goes to telemetry. | C-014.1, C-107 |
| `nsfw-state-board.ts` | service | The `nsfw` block of the status contract and the `mgnb.state` event: `{ blur, classifier: { state, count, machine, forwarded } }`. On a media host from `classifier-state.ts`; on F from the host's status read over the link, or `unreachable` naming the machine. Publishes on every change (setting, lease, count, availability, link drop/return). | C-002.2/.3, C-012.*, C-105, C-106 |
| `forwarded-verdicts.ts` | service (F only) | On F: mirrors the host's verdict fields into F's own records (at adoption, on the host's `media.verdict`, and on link return by paging the host's media list for items still pending here), and republishes `media.verdict` to F's clients only on a pending→final change of its own record, never before its `media.added` and never after its `media.deleted`. Sends judge leases while F's setting is on: on turning it on, on each new forwarded item, on link return; withdraws on turning it off. Never loads a classifier. | C-011.1-.4, C-102, C-106 (nj-008) |
| `http/judge-routes.ts` | HTTP | The judge request on the Turbo Link façade (section 5). | C-010.1, C-011, C-106 |
| `nsfw-module.ts`, `nsfw-boot.ts` | wiring | Builds the module after the media module: the worker on a media host, `forwarded-verdicts` on F; follows `ConfigStore.onUpdate` for the setting; subscribes to the media event hub; boot puts pending wanted items back on the worker. | C-002.5, C-010.3, .12 |

Dependencies point inward. `domain/` imports nothing from Node, SQLite or `src/media/` internals. Only `verdict-repository.ts`, `judge-worker.ts` and `forwarded-verdicts.ts` touch the parent, through `SqlDb`, `MediaEventHub`, `MediaStore.get`/`storedPath` and `Forwarding`.

### Web: `turbollm/web/src/media/nsfw/` (new)

| Module | Owns | Requirements (vectors) |
|---|---|---|
| `mgnb-strings.ts` | The `mgnb.*` catalogue through the parent's `MgenStringsProvider`, so the pseudo-locale hook covers it. Counts through `formatCount(…, browserLocale())`. | C-013.4 |
| `blur-decision.ts` | Pure: `blurDecision({ surface, setting, verdict, media, itemRevealed, jobRevealed }) → { blurred, overlay, offers, plays }`. | C-002.6, C-003, C-004, C-005, C-006, C-007, C-103, C-108 (`mgnb_blur_decision` bd-001-bd-017) |
| `classifier-line.ts` | Pure: the state line, its key, count, machine and the help key. | C-012.1-.6 (`mgnb_classifier_state` cs-001-cs-010) |
| `reveal-set.tsx` | `RevealSetProvider` mounted once in the app shell, above the routes: media IDs and job IDs revealed in this tab, held in React state only, never written to browser storage and never sent. `reveal`, `hide` (SF-6), `isRevealed(mediaId, jobId)`. | C-006, C-103, C-108, W-001.2 |
| `use-blur.ts` | Reads the setting from the media status query (`status.nsfw.blur`), the verdict from the record the surface already holds, and the reveal set; returns the decision. While the setting is not known yet: SF-8. | C-002, C-003, C-007.4/.5 |
| `BlurredMedia.tsx` | The wrapper on every surface: `data-testid="mgnb.surface.<surface>"`, `data-media-id` (or `data-job-id` for previews), `data-mgnb-blurred` (the test hook). Blurred: `role="group"` named `mgnb.a11y.hidden` (type + overlay text), the media `aria-hidden` with its alt withheld, a CSS `filter: blur(r)` where r = `value:mgnb.blur.strength` × the shorter displayed side (a `ResizeObserver` on the media box), `mgnb.overlay.label` and one toggle button centred over it. The toggle is one element whose test ID and label switch between `mgnb.action.reveal` and `mgnb.action.hide`, so focus stays on it (C-013.2). A blurred video renders without `controls`, never autoplays, and its play control is the reveal; once unblurred it offers `mgnb.video.play`. | C-003, C-004, C-005, C-006, C-013.1-.2, C-107 |
| `BlurSetting.tsx` | In the parent's Settings > Media generation section: `mgnb.settings.blur` (a labelled checkbox with `role="switch"`), `mgnb.settings.blur_help` (forwarded form on F), `mgnb.settings.classifier_state`. Checked state comes from the media status, not the settings read (SB-3); a refused write leaves it as the status says and shows the refusal. | C-002.1, .4, C-012.*, C-013.3 |
| `lib/mgnb-stream.ts` | Applies `media.verdict` to every cached record of the item (through the shared patch of R4) and `mgnb.state` to the media status query. | C-007.4/.5, C-002.2/.3, C-012.4, W-001.1 |

## 3. Existing files that change

| File | Change | Why |
|---|---|---|
| `src/media/store/media-schema.ts` | Step 4: `ALTER TABLE media_items ADD COLUMN nsfw_verdict TEXT NOT NULL DEFAULT 'pending'`, `nsfw_reason TEXT`, `nsfw_classifier_version TEXT`, `nsfw_judged_at INTEGER`, and `CREATE INDEX idx_media_items_nsfw ON media_items(nsfw_verdict, created_at, id)`. Follows the gallery's step 3 precedent. Every pre-feature item reads `pending`. | C-010.4, C-102 |
| `src/media/store/media-repository.ts` | `MediaItem` gains `verdict: StoredVerdict` read in `toItem`. `insert` writes nothing new (the default is `pending`). | C-102 |
| `src/media/http/media-views.ts` | `mediaView` adds `nsfw_verdict`, `nsfw_reason`, `nsfw_classifier_version`, `nsfw_judged_at` (R1). `noticeView` is unchanged. | C-102, C-010.2 |
| `src/media/events/media-event-hub.ts` | `MediaEventName` gains `media.verdict` and `mgnb.state`. | C-102, C-106 |
| `src/media/events/media-relay.ts` | `NOTICES` gains `media.verdict`, so a resync keeps it like `media.added`/`media.deleted` (R2). | C-007.4/.5, C-102 |
| `src/media/media-status.ts`, `src/contract/media-status.ts` | `MediaGenerationStatus.nsfw` from `nsfw-state-board.ts`, so the snapshot, the status route and the link status read carry it. | C-002, C-012, C-105, C-106 |
| `src/media/backend/forwarding/forwarded-media.ts` | `localItem` copies the four verdict fields from the host record (R3); adoption tells `forwarded-verdicts` about the new item. | C-011.1 |
| `src/media/backend/forwarding/forwarding.ts`, `forwarded-jobs.ts` | Host events `media.verdict` and `mgnb.state` and the link `opened`/`dropped` reach `forwarded-verdicts`. | C-011.2, .4, C-012.5/.6 |
| `src/media/backend/forwarding/link-media-client.ts` | `judge(items, wanted)` and `status()` calls to the host's façade. | C-011, C-012.5 |
| `src/link/protocol.ts` | `LINK_API_VERSIONS` gains 3 and `NSFW_LINK_API_VERSION = 3` (judge route, `media.verdict`, `nsfw` status). An older host: SF-5. | C-011 |
| `src/media/http/register-media.ts` | Mounts `judge-routes.ts` on the façade only. | C-106 |
| `src/media/media-boot.ts`, `src/boot.ts` | Build `NsfwModule`; seam `BootOptions.media.nsfw?: { install?: string; runtime?: ClassifierRuntime }`. | wiring |
| `src/config/config.ts`, `src/config/settings-schema.ts`, `src/contract/settings.ts` | `MediaGenerationConfig.blurNsfw: boolean` (normalize: absent → `false`), a settings row field `mediaGeneration.blurNsfw` (boolean), read back in the media generation view. | C-002.1, .4, .5, C-106 |
| `turbollm/package.json`, `tsup.config.ts`, a build step | `onnxruntime-web` pinned to the web's 1.31.1; the classifier child entry; a prebuild step like `web/scripts/fetch-voice-models.mjs` that puts the pinned model in `dist/nsfw/` and checks its SHA-256 (SF-1). | C-009, C-105 |
| `web/src/lib/live-events.ts` | `applyMessage` hands `media.verdict` and `mgnb.*` to `lib/mgnb-stream.ts`. Today they would fall into `applyInvalidation` and be dropped. | C-007.4, C-002.2 |
| `web/src/lib/mggl-stream.ts` | `markDeleted`'s three cache writes move into one `patchMediaRecord(qc, id, patch)` helper (R4) that the verdict notice also uses. | C-007.4, R4 |
| `web/src/media/mgen-events.ts` | `withMgenEvent` takes the `nsfw` block from the snapshot (already, as part of `status`) and applies `mgnb.state`. | C-002.2/.3 |
| `web/src/media/chat/GenerationResult.tsx` | Each item inside `chat.message.media` is wrapped in `BlurredMedia surface="card"` with its job ID. The video keeps requesting its view address whether blurred or not, so a reveal sends no request (C-006.6). | C-003.1, C-004.1/.2, C-006 |
| `web/src/media/chat/GenerationCard.tsx` | The preview `<img>` is wrapped in `BlurredMedia surface="preview"` with the job ID. | C-005 |
| `web/src/media/chat/GenerationPanel.tsx` | `InputPreview` for a `media` input reads the item's record and wraps in `BlurredMedia surface="composer_input"`. A `file` input (a user's own picture) is not wrapped (out of scope). | C-003.4 |
| `web/src/media/chat/generation-types.ts`, `src/contract/media-gallery.ts` | The record types gain the four verdict fields. | C-102 |
| `web/src/media/gallery/GalleryTile.tsx` | The thumbnail sits in `BlurredMedia surface="tile"`; its reveal click does not open the viewer. While blurred, the tile's own name drops the prompt (SF-7). | C-003.2, C-004.3, C-013.1 |
| `web/src/media/gallery/ViewerMedia.tsx` | The media sits in `BlurredMedia surface="viewer"`; while blurred, `mggl.viewer.play`, `.pause`, `.seek`, `.volume` and the native controls are not offered. | C-003.3, C-004 |
| `web/src/media/MediaGenerationSection.tsx` | Renders `BlurSetting` (one line). | C-002.1, C-012 |
| `web/src/App.tsx` (or `components/Shell.tsx`) | Mounts `RevealSetProvider` once above the routes, so moving between chat and gallery keeps reveals and a reload drops them. | C-006.1, .3 |

## 4. Persisted formats

- `media_items`: four columns and one index (schema step 4, above). Pre-feature rows read `pending`. The verdict is written once (`pending` → final) and never changed (C-010.1, .11).
- `config.json`: `mediaGeneration.blurNsfw` (boolean, default `false`).
- `dist/nsfw/classifier.json` and the model file: the classifier's install manifest (section 5.4). Never written at run time.
- Nothing in browser storage: the reveal set is React state only (C-006.3, flow:mgnb-reveal-session-end).
- Judge leases are not persisted (F re-sends them when the link returns, SF-5).

## 5. Entry points the tests drive

All on the real daemon (`bootTestDaemon` through the parent's `media-daemon.ts`, the link-pair `bootLinkPair` for F) and the real web components. No screen or class exists only for tests. Route and event names are this plan's proposal; the test author binds to them.

### 5.1 HTTP

| Contract call (checks.md) | Route |
|---|---|
| `settings_write { blur_nsfw }` | existing `PATCH /api/v1/settings { mediaGeneration: { blurNsfw } }`, `config:write` (`auth.ts:815`) |
| `settings_read` | existing `GET /api/v1/settings` → `mediaGeneration.blurNsfw` |
| `verdict_read` | parent `GET /api/v1/media/:id` (and `/api/link/v1/media/:id`): `nsfw_verdict`, `nsfw_reason` (`""` when none), `nsfw_classifier_version`, `nsfw_judged_at` |
| `media_list` | parent `GET /api/v1/media`, the same fields per item |
| `media_register`, `media_delete`, `submit` | parent routes, unchanged |
| `judge_request` (on H, as F's link token) | **new** `POST /api/link/v1/media-generation/nsfw/judge { items?: string[], wanted: boolean }` → `202 { accepted }`. `media:generate`; marks or withdraws the caller's lease; IDs outside the caller's identity are ignored. Idempotent; never changes a final verdict. |
| status | parent `GET /api/v1/media-generation/status` (and the snapshot): `nsfw: { blur, classifier: { state: off\|checking\|ready\|unavailable\|unreachable, count, machine, forwarded } }` |
| download, export, import | gallery routes, unchanged (C-001.3, .5, C-010.5) |
| `v1_images_generations`, `v1_videos` | not built (SF-3) |

### 5.2 Event channel (`GET /api/v1/events`, and the façade stream)

- `media.verdict { id, verdict, reason }`: after the commit, after `media.added`, never after `media.deleted`, filtered like `media.added` by the item's credential; kept on resync.
- `mgnb.state { blur, classifier }`: credential `null`, on every change.
- unchanged: `media.added`, `media.deleted`, `mgen.snapshot` (now with `status.nsfw`), `mgen.preview`.

### 5.3 Boot and harness seams

- `BootOptions.media.nsfw.install`: the classifier install directory (manifest plus model file). The test install holds the fake classifier's model file (`version: fake-1`) with its own checksum; the variants of checks.md (model removed, one byte changed) are made by editing that directory before boot.
- `BootOptions.media.nsfw.runtime`: the `ClassifierRuntime`. Tests pass `FakeClassifier` (test-support, below); the real `ClassifierInstall` check still runs first, so a missing or changed model file is never handed to the runtime.
- The parent's `ManualClock` drives the judge timeout and the idle unload.
- comfy-stub / test-backend output the `specs/media-generation/nsfw-blur/validation/fixtures/*.png` files; videos come from `python3 -B tools/reference/mgnb_fixtures.py --videos <tmp>`, which needs ffmpeg on the test machine (SF-4).
- The link-pair proxy cuts and restores the link (C-011.4, C-012.6).
- `pre-feature store`: SF-10.

### 5.4 Classifier choice and how tests fake it

- **Shipped (recommended, SF-1):** an NSFW image classifier exported to ONNX, run by `onnxruntime-web` (WASM) on the CPU in a low-priority child process, model pinned by SHA-256 and fetched at build time into `dist/nsfw/` like the voice models (`web/scripts/fetch-voice-models.mjs`), so nothing downloads at run time and no native binary or GPU provider is involved. Which model (licence, size, accuracy) is the owner's choice; the threshold and sample count then come from the tuning record (SF-2).
- **Fake (`src/media/nsfw/test/test-support/fake-classifier.ts`):** implements `ClassifierRuntime`. `load` records a load; `score` returns mean red / 254 capped at 1 and records `{ mediaId, frameIndex: round(mean green / 12), start, end }`; `unload` records an unload. Scriptable: a wait per frame, a stall (never answers) on frames of a given red value, or absent (the install variant without the model). It is used for every flow except measure:mgnb-offline-judging and inspect:mgnb-shipped-values-match-record, which use the release build and the real classifier.

### 5.5 Test files (proposed locations)

- Daemon (`tsx --test`, from `turbollm/`): `src/media/nsfw/test/*.test.ts`, with test-support under `src/media/nsfw/test/test-support/` (fake classifier, install variants, worker-log and notice-log judges in TypeScript following `tools/reference/mgnb_worker_judge.py` and `mgnb_notice_judge.py`, vector loaders).
- Web (`vitest`, from `turbollm/web/`): `src/media/nsfw/*.test.tsx`, the fake daemons in `src/test/` extended with the verdict fields, `media.verdict`, `mgnb.state` and `status.nsfw`.
- Real browser (`playwright test`, from `turbollm/web/`): `e2e/mgnb-card-blur.spec.ts` for golden:mgnb-card-blur and the pixel part of "Blurred" (wrapper screenshot differs from the stored pixels and matches no frame) on the card, tile, viewer, composer and preview, with the daemon answered by `page.route`. jsdom cannot render a CSS filter.

### 5.6 Web test IDs (`validation/test-ids.json`)

| Test ID | Element |
|---|---|
| `mgen.settings.section` | parent `MediaGenerationSection` (scope only) |
| `mgnb.settings.blur`, `mgnb.settings.blur_help`, `mgnb.settings.classifier_state` | `BlurSetting` |
| `mgnb.surface.card` (`data-media-id`) | `BlurredMedia` in `GenerationResult`, inside `chat.message.media` |
| `mgnb.surface.preview` (`data-job-id`) | `BlurredMedia` around `mgch.card.preview` in `GenerationCard` |
| `mgnb.surface.tile` (`data-media-id`) | `BlurredMedia` around the thumbnail in `GalleryTile` |
| `mgnb.surface.viewer` (`data-media-id`) | `BlurredMedia` around `mggl.viewer.media` in `ViewerMedia` |
| `mgnb.surface.composer_input` (`data-media-id`) | `BlurredMedia` in `GenerationPanel`'s `InputPreview` |
| `mgnb.overlay.label`, `mgnb.action.reveal`, `mgnb.action.hide` | inside each wrapper |
| `mgnb.video.play` | inside the card and viewer wrappers of an unblurred video (an overlay play button; native controls cannot carry a test ID). The tile has no video element, so no play control. |

Every wrapper carries `data-mgnb-blurred="true|false"`, the "test hook" of checks.md.

## 6. Method-to-entry-point mapping

| Method | Criteria | Entry points driven | Layer under test |
|---|---|---|---|
| flow:mgnb-flagged-job-completes | C-001.1 | submit, verdict read, card and tile | worker, `BlurredMedia` |
| flow:mgnb-judge-timeout | C-001.2, C-007.2 | submit with a stalled fake, `ManualClock` | `judge-worker.ts` timeout |
| flow:mgnb-download-unrevealed | C-001.3 | viewer download (gallery address route) | unchanged route; wrapper does not gate it |
| contract:mgnb-api-unchanged | C-001.4 | OpenAI-compatible routes | **SF-3** |
| flow:mgnb-export-unchanged | C-001.5 | gallery export | unchanged export |
| flow:mgnb-setting-default | C-002.1 | fresh daemon, settings read, `BlurSetting` | config normalize, fake record shows no load |
| flow:mgnb-setting-live-toggle | C-002.2, .3, .7 | settings write, two fake-daemon tabs | `mgnb.state`, `use-blur.ts` |
| contract:mgnb-setting-write-capability | C-002.4 | settings write as a remote credential without `config:write` | existing `auth.ts` gate; `BlurSetting` refusal |
| flow:mgnb-setting-survives-restart | C-002.5 | restart and hard kill | config persistence |
| flow:mgnb-setting-off-no-blur | C-002.6 | all surfaces | `blurDecision` bd-005-bd-007, bd-014 |
| flow:mgnb-blur-surfaces, flow:mgnb-safe-never-blurred | C-003.1-.5 | card, tile, viewer, composer | `BlurredMedia` on each surface |
| golden:mgnb-card-blur | C-003.6 | Playwright card at 480×270 and 216×384 | blur radius from the shorter side |
| flow:mgnb-video-blur | C-004.1-.3 | card video, gallery tile | video branch of `BlurredMedia` |
| flow:mgnb-preview-blur | C-005.1-.4 | preview frames, reveal by job | `surface="preview"`, job reveal (bd-013, bd-015-bd-017) |
| flow:mgnb-reveal-scope | C-006.1, .2, .5, .7 | reveal in card, gallery, hide in viewer | `RevealSetProvider` |
| flow:mgnb-reveal-session-end | C-006.3, .4 | reload, second browser | reveal set in memory only |
| flow:mgnb-reveal-sends-nothing | C-006.6 | net-capture of the fake daemon | no request on reveal or hide |
| flow:mgnb-classifier-unavailable | C-007.1, C-009.4, C-012.2 | install variants | `classifier-install.ts` |
| contract:mgnb-undecodable | C-007.3 | media register of `image-undecodable.png` | `frame-reader.ts` null frame |
| flow:mgnb-pending-updates-in-place | C-007.4, .5 | submit, event log | `media.verdict`, `lib/mgnb-stream.ts` |
| vector cases mgnb_frame_verdict | C-008.1-.5 | `frame-sampling.ts`; in the app, video fixtures | domain, `frame-reader.ts` |
| inspect:mgnb-tuning-record, -shipped-values-match-record | C-008.6, .7 | tuning record, `nsfw-values.ts` | **SF-2** |
| measure:mgnb-offline-judging | C-009.1, .2 | release build, real classifier | `onnx-classifier.ts` |
| inspect:mgnb-telemetry-payloads | C-009.3 | telemetry capture | nothing sent by `src/media/nsfw/` |
| contract:mgnb-verdict-once | C-010.1 | judge request twice, setting toggle on F | absorbing write, lease idempotence |
| flow:mgnb-verdict-survives-restart | C-010.2, .3, .12 | hard kill, restart | boot re-queue only while wanted |
| flow:mgnb-upgrade-backlog | C-010.4 | pre-feature store (SF-10) | schema step 4, newest-first worker |
| contract:mgnb-registered-item-judged | C-010.5 | chat import with media | worker woken by `media.added` from registration |
| flow:mgnb-setting-off-no-judging | C-010.6 | setting off | `judging-wants.ts` |
| flow:mgnb-delete-while-judging | C-010.7 | delete mid-run and while queued | abort, guarded write (SF-11) |
| flow:mgnb-backlog-order | C-010.8-.11 | setting on/off during the backlog | worker ordering (wj-001-wj-008, wj-012) |
| flow:mgnb-forward-verdict | C-011.1, .2 | link-pair, F browser | `forwarded-verdicts.ts`, R3 |
| flow:mgnb-forward-judge-request | C-011.3, .4 | link-pair, link cut | leases (SF-5) |
| flow:mgnb-classifier-state-host | C-012.1, .3, .4 | Settings in en-US and de-DE | `classifier-state.ts`, `classifier-line.ts` |
| flow:mgnb-classifier-state-forwarding | C-012.5, .6 | link-pair, link cut | `nsfw-state-board.ts` on F |
| a11y:mgnb-blurred-item-name, a11y:mgnb-reveal-keyboard | C-013.1-.3 | a11y tree, keyboard | `BlurredMedia`, `BlurSetting` |
| inspect:mgnb-strings-from-keys | C-013.4 | pseudo-locale catalogue (keys as text) | `mgnb-strings.ts` |
| inspect:mgnb-judge-log-line | C-014.1 | daemon log capture | `judge-log.ts` |
| flow:mgnb-web-tabs | W-001.1, .2 | two tabs and a remote credential | `mgnb.state` push, per-tab reveal set |

## 7. Refactors this plan depends on (proposals, each under tests first)

- **R1 (small, in scope):** `mediaView` composes the record's extension fields from `MediaItem.verdict` (one added spread). Characterisation: the parent's store-listing and media-read tests keep passing, with the four new keys. RP-4 proposes the general extension mechanism; not needed now.
- **R2 (small, in scope):** `media.verdict` joins `NOTICES` in `media-relay.ts`. Characterisation: the gallery's `relay-backlog.test.ts`.
- **R3 (small, in scope):** `localItem` copies the verdict fields. RP-3 proposes copying the host record whole.
- **R4 (small, in scope):** extract `patchMediaRecord(qc, id, patch)` from `markDeleted` in `lib/mggl-stream.ts` (the three caches of one record). Characterisation: `gallery-live.test.tsx`, `gallery-delete.test.tsx`. RP-1 proposes one record cache.

None is a large refactor; each changes one function.

## 8. Behaviour this plan does not decide (owner answers needed)

Listed in `SPEC-FEEDBACK.md`, section "media-generation/nsfw-blur · web-typescript (planning)", each with a recommendation. Production code that depends on an open answer is not written until it is answered:

- SF-1 classifier model and runtime (blocks the shipped runtime and the release-build checks; the fake-driven criteria do not depend on it).
- SF-2 tuning record and sign-off (C-008.6, C-008.7).
- SF-3 OpenAI-compatible endpoints not built (C-001.4).
- SF-4 videos, GIF and WebP on a host without ffmpeg.
- SF-5 withdrawing a forwarding device's judge request; an older media host.
- SF-6 Hide on an item revealed through its job's previews.
- SF-7 a blurred gallery tile's accessible name.
- SF-8 what shows before the setting is known.
- SF-9 what "checking … left" counts, and unavailable with a backlog.
- SF-10 the pre-feature store in the TypeScript harness.
- SF-11 MGNB-C-010.7's "no record or file of the item".

## 9. Overlap with built work (reuse, do not duplicate)

| Need | Built in | Reused as |
|---|---|---|
| Item store, register, notices, ordering | parent `MediaStore`, `MediaEventHub`, `MediaRelay` | worker wakes on `media.added`/`media.deleted`; `media.verdict` goes through the same relay |
| Access and visibility | parent `denied`, `maySee`, event credential filter | judge route, `media.verdict` filtering |
| Config write check and push of config writes | `auth.ts` `config:write`, `ConfigStore.onUpdate` | setting writes; the module follows the setting |
| Status contract and snapshot | `MediaStatusBoard`, `mgen.snapshot`, `withMgenEvent` | `nsfw` block |
| Link façade, link client, host event stream, reconnect | `registerMedia` façade mount, `LinkMediaClient`, `HostConnection`, `Forwarding` | judge requests, host verdicts and state on F |
| PNG/JPEG decode in a worker, ffmpeg on PATH | gallery `thumbnail-worker.ts`, `thumbnail-maker.ts` | frame decode (a frame-reading variant beside the thumbnail one, sharing the decoder module; no second decoder dependency) |
| Pinned, hashed model shipped in the package | `web/scripts/fetch-voice-models.mjs` | the classifier model's build step |
| Strings provider, locale counts | `mgen-strings.ts` | `mgnb-strings.ts` |
| Record caches and deleted marker | `mgchKeys.media`, `mgglKeys.item`, `mgglKeys.items` | patched by R4 |
| Settings section | parent `MediaGenerationSection` | hosts `BlurSetting` |

## 10. Screen structure changes

Yes, small:

- Settings > Media generation: a switch, its help and a state line at the end of the existing section.
- Chat result card, progress card preview, gallery tile, gallery viewer, composer input thumbnail: a wrapper around the media. With the setting off (the default) nothing looks different, apart from an overlay play button on unblurred videos in the card and viewer (`mgnb.video.play`).

## Suspected bugs

Swept:

- Daemon media store and HTTP: `media/store/media-store.ts`, `media-repository.ts`, `media-schema.ts`; `media/http/media-routes.ts`, `media-views.ts`, `host-media.ts`, `job-routes.ts`, `register-media.ts`, `media-events.ts`, `media-channel.ts`
- Daemon events and status: `media/events/media-event-hub.ts`, `media-relay.ts`, `domain/preview-throttle.ts`, `media/media-status.ts`, `media/media-module.ts`, `media/media-boot.ts`
- Forwarding: `backend/forwarding/forwarding.ts`, `forwarded-media.ts`, `forwarded-jobs.ts` (host events, adoption, link restore), `host-connection.ts`, `link-media-client.ts`, `link/protocol.ts`
- Config and auth: `config/config.ts` (`ConfigStore`, `normalizeMediaGeneration`), `config/settings-schema.ts` (media row), `api/settings-routes.ts`, `auth.ts` (settings and media capability), `telemetry/feature-map.ts`
- Gallery decode: `gallery/thumbnails/thumbnail-maker.ts`, `gallery/listing/gallery-listing.ts`
- Web: `lib/live-events.ts`, `lib/mgen-stream.ts`, `lib/mgch-stream.ts`, `lib/mggl-stream.ts`, `media/mgen-events.ts`, `media/mgen-strings.ts`, `media/MediaGenerationSection.tsx`, `media/chat/GenerationResult.tsx`, `GenerationCard.tsx`, `GenerationPanel.tsx` (`InputPreview`), `useMediaItem.ts`, `media/gallery/GalleryTile.tsx`, `ViewerMedia.tsx`, `use-gallery-queries.ts` (`useViewAddress`), `lib/queries.ts` (`useSettings`)

### SB-1: A forwarding device keeps showing an item its media host deleted while the link was down

- **Location:** `turbollm/src/media/backend/forwarding/forwarded-media.ts:70-96` (`read`, `reachable`), `forwarded-jobs.ts:132-145` (`linkRestored`); the host answers a deleted item's read with status 200 and `deleted: true` (`media/http/media-routes.ts:54`).
- **What it does today:** `read` and `reachable` treat any host answer below 300 as "present" and return F's own live record. On link return F re-reads its jobs and sends its queued deletes, but never re-checks its items. A host `media.deleted` sent while the link was down is never caught up.
- **Why it looks wrong:** MGEN-C-057 and MGEN-C-107 make F show the host's deletes. F instead lists the item, answers its read as live and its file read with 404. For this feature, F keeps such an item `pending` and blurred with "Checking…" for good.
- **How to reproduce:** link-pair; a job on F done with item I; cut the link proxy; on H `DELETE /api/v1/media/I`; restore the link; on F `GET /api/v1/media/I` answers 200 with no `deleted`, `GET /api/v1/media/I/file` answers 404, and F's gallery still lists I.
- **Severity:** medium (a stale item on F until its chat is deleted).
- **Recommendation:** fix later as tracked work (RP-2: read the host's answer, mark deleted on `deleted: true`, and reconcile F's items on link return). It does not block this feature: `forwarded-verdicts.ts`'s link-return read skips items the host lists as deleted.

### SB-2: A forwarding device adopts as live an output its host deleted before the adoption

- **Location:** `turbollm/src/media/backend/forwarding/forwarded-media.ts:56-67` (`adoptOutputs`) and `:211` (`localItem`), called from `forwarded-jobs.ts:159`.
- **What it does today:** at a forwarded job's `done`, F reads each output's host record and adopts it. A host record answered with `deleted: true` (status 200) is adopted as a live item and announced with `media.added`; the host's earlier `media.deleted` was ignored because F did not hold the item yet.
- **Why it looks wrong:** F shows a media item that no longer exists anywhere; reading its file fails.
- **How to reproduce:** link-pair; submit on F; when H's job reaches `done`, have the proxy hold F's event stream (so F has not adopted yet); `DELETE` the item on H; release the stream (or cut and restore the link so `linkRestored` re-reads the job). F's `media.added` arrives, its media list shows the item live, its file read answers 404.
- **Severity:** low (needs a delete inside a short gap).
- **Recommendation:** fix later with SB-1 (same tracked work).

### SB-3: Settings > Media generation shows defaults as the stored settings while the settings read has not answered

- **Location:** `turbollm/web/src/media/MediaGenerationSection.tsx:22-24`.
- **What it does today:** while `useSettings()` has no data (loading, or refused with `retry: false`), the section renders the backend radio with "ComfyUI on this computer or network" checked and the GPU switch off, as if those were stored. A click then writes a change against values the user never saw.
- **Why it looks wrong:** on a forwarding device (backend `forward`) the section first shows the wrong backend; with a refused read it keeps doing so.
- **How to reproduce:** open Settings > Media generation on F (backend `forward`) with the settings read held in the fake daemon: `mgen.settings.backend.option.comfyui` is checked until it answers. With the read answered 403, it stays checked.
- **Severity:** low.
- **Recommendation:** fix later (RP-8). The blur switch this plan adds reads the media status, so it is not affected.
