# Stack decision

Recorded for an existing product: the stack below is what TurboLLM already ships. This file was started during
media-generation · web-typescript (implementation rev 8) and so far records only the capabilities that feature's
changes needed; earlier choices are not yet written down here.

## Stack
TurboLLM daemon and web UI. UI toolkit: React 19 (Vite). Language: TypeScript (strict). Runtime: Node.js (daemon), the
browser (web UI). Build tools: tsc, Vite, tsx.
Source: turbollm/src, turbollm/web/src

## Versions
| Part | Version (as pinned in the build files) |
|---|---|
| Node.js | >=22.13.0 (turbollm/package.json engines) |
| TypeScript | ^5.7.0 |
| hono | ^4.13.13 |
| React | ^19.0.0 |
| Vite | ^7.0.0 |
| @tanstack/react-query | ^5.101.0 |
| Vitest (web) | ^5.0.3 |
| Biome | ^2.5.15 |
| axe-core (web tests only) | 4.14.1 |
| onnxruntime-web (daemon, NSFW classifier) | 1.31.1 |
| NSFW classifier model | Marqo nsfw-image-detection-384, ONNX export pinned by SHA-256 (turbollm/nsfw-classifier.json) |

## Approval
Approved by: pending product owner

## Capabilities

### Width, height and duration of a stored video (MGEN-C-050.3, MGEN-C-108)
How: the daemon reads the container headers itself through the media store's positional reader: MP4 (ISO base media
file format: `moov` > `mvhd` for the duration, the first `vide` track's `tkhd` for the size) in
`src/media/store/mp4-facts.ts`, WebM/Matroska (Segment > Info Duration and TimecodeScale, Tracks > TrackEntry > Video
PixelWidth/PixelHeight) in `src/media/store/webm-facts.ts`. These are the two video types the output sniffer accepts
(`src/media/domain/content-type.ts`). No ffprobe or other program is needed at runtime, and no dependency was added; the
file is never loaded whole and the media data is skipped.
Evidence: `src/media/test/progress-outputs.test.ts` MGEN-C-050.3 (16x8, 2.000 s H.264 MP4 through comfy-stub); a manual
check during this pass on ffmpeg-made 24x10, 3 s files: VP9 WebM and an MP4 whose `moov` sits after `mdat`, each read
as 24x10, 3 s.

### A workflow given by a test build (MGEN-C-013.4)
How: `MediaBootOptions.workflows` (`src/media/media-boot.ts`) puts a workflow in place of its mode's built-in default
through `workflowCatalogue` (`src/media/queue/workflows.ts`); the submission intake asks the catalogue for the job's
workflow. A field the workflow does not read is listed in `ignored_fields` and not resolved, so it is never sent to the
backend.
Evidence: `src/media/test/jobs-lifecycle.test.ts` MGEN-C-013.4 (comfy-stub run).

### Chat-model requests held while the GPU is held for media generation (MGEN-C-031)
How: `src/chat/held-chat-model.ts` waits on the ComfyUI guard's `whenFree` and then on the engine manager's
`whenModalitiesKnown` (so a voice turn released at the reload reads the reloaded model's audio answer), then the request
decides on the model that came back. Chat sends, /continue, chat compact, the voice and agent-run title and memory
calls, Code session turns and compact, and the External Chat API generate use it.
Evidence: `src/media/test/gpu-model-hold-requests.test.ts`, `src/media/test/gpu-model-hold.test.ts`.

### Whether the browser runs on the daemon's computer (MGEN-C-003.8)
How: the existing `GET /api/v1/settings/network` `isHost` (`useNetworkInfo`), which the daemon answers from the same
local-request test that refuses a remote change of the ComfyUI start fields.
Evidence: `web/src/screens/SettingsScreen.media-generation.test.tsx` MGEN-C-003.8, MGEN-C-084.6.

### The chat's generation panel reads the workflows capabilities read (MGCH-C-013 to MGCH-C-015, MGCH-C-107; SF-20)
How: `web/src/media/chat/usePanelForm.ts` reads `useWorkflowCapabilities()` (`web/src/lib/mgwf-queries.ts`, MGWF-C-060,
types from `@contract/media-workflows`), the same query the Workflows section and the `mgwf.capabilities` event keep
current. `web/src/media/chat/panel-workflows.ts` `panelWorkflowView` turns one mode's entry into what the panel shows
(workflow list and selection, the selected workflow's `presets`, `fields.length` and `fields.steps` ranges and default,
the advanced fields it maps); before the read answers it shows no presets or workflows, marks no field unused and
checks against the parent's ranges (SF-48). Panel state is React state plus a context (`panel-context.ts`) for "Use
as input", not a zustand store: a module store would survive across renders of the app in tests and across chats.
Evidence: `web/src/media/chat/panel-fields.test.tsx`, `panel-validation.test.tsx` (MGCH-C-013.1 and MGCH-C-013.2 read a
fixture in another shape, SF-41).

### A generate call's or forced send's size preset name becomes the workflow's preset size (MGCH-C-101; SF-23)
How: `src/chat/media/domain/generation-fields.ts` reads `size` as `<width>x<height>` or a preset name of the workflow
the job runs; `ChatMediaPort.sizePresets` reads that workflow's presets from the media module's `CapabilitiesSource`
(the catalog on a media host, the host's read on a forwarding device), only when the size names a preset. Jobs are
accepted through the parent's `JobIntake.accept` (`ChatMediaPort.accept`), which resolves the workflow and submits
under the acceptance lock (MGWF-C-106), as the job route does.
Evidence: `src/chat/media/test/tool-offer.test.ts` (the preset case reads presets at `fields.size.presets`, SF-41),
`tool-modes.test.ts`, `forced-*.test.ts`, `api-card-retry.test.ts`.

### Forced sends and their follow-up outside ChatSession (MGCH-C-010, MGCH-C-016; SF-21)
How: `web/src/media/chat/useForcedSend.ts` posts through `lib/mgch-api.ts` `sendForcedMessage` (the chat SSE reader
`chatSseEvents` reused), resolves on acceptance or refusal, and follows the turn in the background, re-reading the chat
on `meta`, `part_added`, `part_done` and `done`. The composer and the chat are never marked live by a forced send.
Evidence: `web/src/media/chat/composer-*.test.tsx`, `panel-send.test.tsx`.

### Job cards read the parent's event stream through the query cache (MGCH-C-030 to MGCH-C-038)
How: `web/src/lib/mgch-stream.ts` `applyMgchEvent` (called from `applyMgenEvent`) writes job snapshots, previews,
the model wait state and job failures into TanStack Query keys (`mgchKeys`); cards read them, poll `GET
/api/v1/media-generation/jobs/:id` every 2 s only while the event stream is down, and merge reads that are behind an
event out (`media/chat/job-entry.ts`).
Evidence: `web/src/media/chat/card-*.test.tsx`, `wait-message.test.tsx`.

The entries below are planned for media-generation/workflows (`docs/dexter/media-generation-workflows-web-typescript-plan.md`)
and are not built yet; their Evidence names the tests that will show them.

### Untrusted workflow files parsed without stalling the daemon (MGWF-C-042, MGWF-C-104)
How: the multipart file part is read through the parent's streaming reader (`src/media/http/multipart.ts`) and cut at
`value:mgwf.import.max_bytes` + 1 bytes, so an oversized file is never held whole; a byte pre-scan counts JSON nesting
outside strings and refuses past a limit before `JSON.parse` (no reviver, never evaluated). No dependency added.
Evidence (planned): contract:mgwf-import-file-refusals, measure:mgwf-import-hostile-files.

### ComfyUI's node listing (MGWF-C-103)
How: `GET /object_info` through the parent's `ComfyClient` (global `fetch` with a deadline), fetched once per backend
ready transition and per recheck, shared by every workflow.
Evidence (planned): contract:mgwf-readiness-states, flow:mgwf-readiness-comfy-stopped.

### Model files into ComfyUI's folders (MGWF-C-020 to MGWF-C-027, MGWF-C-107)
How: the existing download manager (`src/downloads/downloads.ts`: `.part`, Range with If-Range, SHA-256 before the final
name, restore as paused, concurrency setting) with a second allowed root, per-row options and the disk rule of
MGWF-C-107; free space from `node:fs` `statfsSync`.
Evidence (planned): the flow:mgwf-download-* methods.

### Atomic private storage for workflow records (MGWF-C-101, MGWF-C-111)
How: one JSON file per record under `<data>/media/workflows/`, written with the existing
`src/util/atomic-write.ts` `writeFileAtomicSync`.
Evidence (planned): flow:mgwf-fallback-survives-restart, contract:mgwf-active-choice.

### A workflow file chosen or dropped in the browser (MGWF-W-001)
How: a hidden `<input type="file">` and the HTML drag-and-drop `DataTransfer` on the section (one file, no folder entry
via `webkitGetAsEntry`), sent as `multipart/form-data` with `fetch` to the connected daemon only.
Evidence (planned): flow:mgwf-web-drop-file, flow:mgwf-web-remote-import.

## media-generation/gallery (daemon half, `docs/dexter/media-generation-gallery-web-typescript-plan.md`)

### Image thumbnails decoded in pure JavaScript (MGGL-C-004, MGGL-C-102, SF-1)
How: PNG through `pngjs` 7.0.0 (MIT) and JPEG through `jpeg-js` 0.4.4 (BSD-3-Clause), both pure JavaScript with no
native build, so the daemon stays installable everywhere it is today (desktop, Android under Termux, Docker). Decoding
and the JPEG encode run in a `worker_threads` worker (`src/media/gallery/thumbnails/thumbnail-worker.ts`, its own tsup
entry), at most two at once, each ended after 30 s. A source larger than 64 Mi pixels is refused from its header before
any decode, and `jpeg-js` gets the same cap as `maxResolutionInMP` and a memory cap. Thumbnails are written once to
`<data>/gallery/thumbnails/<id>.jpg` (a temporary name, then a rename) and removed by the orphan sweep with their item.
Alternatives: `sharp` (libvips) was rejected for its native binary per platform; the browser cannot make them because
a phone's page would have to fetch every full file.
Evidence: `src/media/gallery/test/thumbnails.test.ts`, `thumbnails-no-ffmpeg.test.ts`.

### Video thumbnails from the host's ffmpeg (MGGL-C-004.2, SF-1, SF-16)
How: `ffmpeg` found by a PATH lookup at the first video thumbnail and remembered for the daemon's run, no setting. One
frame is read as raw RGB scaled to the thumbnail size (`-frames:v 1 -vf scale=w:h -f rawvideo -pix_fmt rgb24 pipe:1`,
30 s limit, arguments passed as an array with no shell) and encoded by the same worker. Without ffmpeg a video shows the
type placeholder. No dependency added; no ffmpeg is shipped.
Evidence: `thumbnails.test.ts`, `thumbnails-no-ffmpeg.test.ts`.

### Zip export and import written in the daemon (MGGL-C-032, MGGL-C-033, MGGL-C-042, MGGL-C-106)
How: `src/media/gallery/zip/` writes a stored (uncompressed) archive as a stream: local headers with data descriptors,
Zip64 records when a size or offset passes 4 GiB - 1, and the exact archive size computed before the first byte so the
download carries `Content-Length`. Memory stays at one read buffer per entry and nothing is written to disk. The reader
takes the central directory (Zip64 aware) of an import spilled to `<data>/gallery/imports/`, refuses on declared
totals before unpacking, and unpacks one entry at a time through `node:zlib` `createInflateRaw`, counting the real bytes
against every cap. Alternatives: `archiver` and `yazl` were rejected because neither gives the exact size up front;
`yauzl` would have been a second dependency for about 150 lines of reading.
Evidence: `export.test.ts`, `import-archive.test.ts`, `vectors-import-check.test.ts`.

### Security note: transfer addresses need no credential (MGGL-C-010.2, MGGL-C-020, MGGL-C-021, MGGL-C-033)
The browser's download manager and its `<img>` and `<video>` elements cannot send the daemon's API key, so
`GET /api/v1/media-transfer/:token` is exempt from the key check in `lanAuth` (`src/auth.ts` `isExempt`). The token
carries the authority instead, and is held to the following:
- It is 32 random bytes from `node:crypto` (base64url), held only in memory, so a daemon restart voids every address.
- It is issued only to a caller that passed the full check of the route that asked (`media:generate`, and a link token
  sees only its own items), and it is bound to that caller's API key.
- A download or export address works once and expires after 60 s. A view address can be reused, for a video's range
  requests, and expires after 10 minutes.
- Each use checks again that the bound key still exists and, for media, still holds `media:generate`, so revoking a
  key or a link token voids its addresses at once.
- An unknown, used, expired or revoked token answers 404 with an empty body, the same for every case, so the answer
  tells a guesser nothing.
- A token names one item or one chat export and nothing else, and the route serves no listing or other data.
At most 10 000 tokens are held, oldest first out. The risk that remains is an address seen in a log or the browser
history during its lifetime; the short expiry and single use for downloads bound it.
Evidence: `transfer.test.ts`, `forwarding.test.ts` (MGGL-C-010.1, MGGL-C-050.6).

The entries below are built for media-generation/gallery's web half (`docs/dexter/media-generation-gallery-web-typescript-plan.md`).

### The gallery's grid, thumbnail window and live updates (MGGL-C-001, MGGL-C-003, MGGL-C-005; web half)
How: `web/src/media/gallery/` reads the listing with TanStack Query's `useInfiniteQuery` (`use-gallery-queries.ts`).
Every loaded tile stays in the document: no virtualisation library, as `value:mggl.page_size` pages arrive only as the
end nears. The thumbnail window (`thumbnail-window.ts`) is worked out from the grid's scroll position and the first
tiles' layout. It uses one scroll listener rather than an IntersectionObserver per tile, so thousands of tiles cost one
listener. The same window starts the next page read. Thumbnails are fetched with the auth header and shown as blob
URLs. The viewer and a chat video play from a view address (SF-4, SB-20). `media.added`, `media.deleted` and repeat
`mgen.snapshot` events of the one event stream change the cache in place (`lib/mggl-stream.ts`, `lib/mggl-notice-log.ts`).
Evidence: `web/src/media/gallery/gallery-paging.test.tsx`, `gallery-live.test.tsx`, `gallery-viewer.test.tsx`,
`media/chat/chat-video-address.test.tsx`.

### Chat export and import transport in the browser (MGGL-W-002, MGGL-W-003)
How: an export or download asks the daemon for a short-lived address and hands it to the browser's download manager
through a temporary `<a download>` (`media/gallery/transfer-address.ts`), so no Blob holds the file. An import sends the
picked `File` itself with `XMLHttpRequest`, for upload progress events that `fetch` lacks
(`lib/mggl-api.ts uploadChatImport`). Only a JSON chat file is read in the page, through `FileReader`, and only for
the model it names.
Evidence: `web/src/media/gallery/transfer/chat-export.test.tsx`, `chat-import.test.tsx`,
`chat-import-characterisation.test.tsx`.

### Plural forms, the themed chat filter and measured layouts (revision 26: MGGL-C-062 to C-067, MGGL-W-001, W-005)
How: counted strings are looked up by `Intl.PluralRules` category in the catalogue's `one: … / other: …` forms
(`media/gallery/count-text.ts`), with the number formatted by `Intl.NumberFormat`. There is no i18n library. The chat
filter is the project's Radix dropdown menu with a radio group (`components/ui/dropdown-menu.tsx`
`DropdownMenuRadioGroup` and `DropdownMenuRadioItem`, `media/gallery/ChatFilterSelect.tsx`), not a native `<select>`,
so it takes the theme. The workspace mode row and the list toolbar measure themselves with a `ResizeObserver` and
decide through pure layout functions (`components/mode-row-layout.ts`, `screens/chat/list-toolbar-layout.ts`). The
tile grid and the viewer's media area are laid on whole pixels from the measured width (`GalleryGrid.tsx`
`tileColumns`, `viewer-frame.ts` `wholePixelFrame`).
Evidence: `count-text.test.ts`, `gallery-chat-filter.test.tsx`, `mode-row-layout.test.ts`,
`list-toolbar-layout.test.ts`, `web/e2e/mggl/test/*.e2e.ts`.


## media-generation/nsfw-blur (`docs/dexter/media-generation-nsfw-blur-web-typescript-plan.md`)

### The on-device classifier (MGNB-C-009, MGNB-C-105, MGNB-C-109, SF-1)
How: an ONNX image classifier run by `onnxruntime-web` (WASM, CPU only, one thread) in a child process
(`src/media/nsfw/classifier/nsfw-classifier-child.ts`, its own tsup entry) started with the lowest OS priority and
spoken to as JSON lines; it is loaded at the first item to judge and unloaded after `value:mgnb.idle_unload_s` idle. The
model is installed beside the daemon as `nsfw/classifier.json` (version, model file name, SHA-256, input size, class
labels, normalisation) and the model file; the daemon checks the SHA-256 before loading and treats a missing or wrong
file, or a failed load, as "unavailable" (new results then stay blurred as not checked). The tests drive the same port
(`ClassifierRuntime`) with a fake classifier.
Runtime: `onnxruntime-web` 1.31.1 (MIT) is a daemon dependency (`turbollm/package.json`, the same version the web UI
pins); in Node it loads `dist/ort.node.min.mjs` and its WASM file from its own package folder. The child imports it
only when the model is loaded, so a broken install makes the load fail (classifier unavailable) rather than the process.
Model: Marqo `nsfw-image-detection-384` (`vit_tiny_patch16_384`, 5.7M parameters, two classes `nsfw` and `safe`;
https://huggingface.co/Marqo/nsfw-image-detection-384, about a million downloads a month), licence Apache-2.0
(redistribution allowed with the licence text, which ships beside the model as `LICENSE-APACHE-2.0.txt`). The ONNX
file is the opset 17 float32 export published at https://huggingface.co/KanariKanaru/nsfw-image-detection-384-onnx,
pinned at revision `8edc47eedf74b30fd379673bc202fe3b754b1538`: file `model.onnx`, 22,450,633 bytes, SHA-256
`e9350e576608afe4b57a089ffeb0ebafa1389cdcea4882dd61df28c45f1c24d2`. Marqo publishes no ONNX file itself; the export's
`model.safetensors` has the same SHA-256 as Marqo's (`6bf2e0f64a1d20169736c2836e3a787b12379fdc08ba87f7d94a7a3d58eeefce`),
so the weights are Marqo's. Input 384 × 384 RGB, NCHW, `(x / 255 - 0.5) / 0.5`; output logits, softmax, score = the
`nsfw` probability. Installed as version `marqo-nsfw-image-detection-384-onnx-8edc47ee`.
Fetch: `turbollm/nsfw-classifier.json` is both the pin (URL, size, SHA-256, licence, source, the licence notice file)
and the install manifest. `npm run build` runs `scripts/fetch-nsfw-classifier.mjs` after tsup: it keeps verified copies
in `turbollm/.nsfw-classifier/` (git-ignored), downloads a missing or changed file, refuses a file whose SHA-256 does
not match (the build fails), then copies the model and the licence into `dist/nsfw/` and writes
`dist/nsfw/classifier.json` last. Offline, the error names the file and path to put it at by hand. The release
workflows do not cache `.nsfw-classifier/` yet, so each release build downloads 22 MB once.
Smoke (scratch install, Apple silicon, 2026-12-23; plain landscape PNGs, no NSFW image): through the daemon with the
shipped runtime and the fetched install, each judged `safe`; the first item took 781 ms (child start and model load
included), later ones 250 to 300 ms. The classifier process peaks at about 300 MB resident (the same with the CPU arena
and memory patterns off, so left at the defaults); it is let go after `value:mgnb.classifier.idle_unload_s` idle.
Open: the frame reader scales a picture into the square over white (aspect kept), while the model was trained on a
direct resize to 384 × 384; the tuning record (MGNB-C-109, waived at verify) is where that would show. The Android
build (`tsup.android.config.ts`) has no classifier entry or install, so judging there reports the classifier
unavailable.
Alternatives: `onnxruntime-node` was rejected for its native binary per platform (Android under Termux, Docker); a
browser-side classifier was rejected because a forwarding device's page would judge the host's items.
Evidence: `src/media/nsfw/test/classifier-install.test.ts`, `classifier-state.test.ts`, `judging.test.ts`.

### Frames to judge (MGNB-C-007, MGNB-C-008, SF-2, SF-4)
How: PNG and JPEG are decoded with the gallery's `pngjs` and `jpeg-js` (small ones inline, larger ones in a
`worker_threads` worker, `nsfw-frame-worker.ts` and `nsfw-picture-decode.ts`, both tsup entries), scaled to the input
size over white. Videos and other image types read `value:mgnb.sample_frames` evenly spaced frames as raw RGB from the
host's `ffmpeg` (PATH lookup, argument array, 30 s limit). No ffmpeg, an undecodable file or a source over 64 Mi pixels
gives "unchecked". No dependency added.
Evidence: `src/media/nsfw/test/frames.test.ts`, `vectors-frame-verdict.test.ts`.

### The blur in the page (MGNB-C-003, MGNB-C-004, MGNB-C-005)
How: a CSS `filter: blur()` of `value:mgnb.blur.strength` times the shorter displayed side over the media, with the
overlay and Show on top; while blurred the wrapper is one named group and the media's own alternative text is dropped.
The blurred layer carries `will-change: transform` so Chrome draws the blur on its own compositing layer: painted with
the page, the same filter came out measurably sharper in the chat card than in isolation (it failed the portrait golden
by 0.6 % of pixels above ΔE 5; composited, it matches the golden). No dependency added.
Evidence: `e2e/mgnb-card-blur.spec.ts`, `web/src/media/nsfw/*.test.tsx`.

## media-generation/api (daemon, `docs/dexter/media-generation-api-web-typescript-plan.md`)

### The OpenAI-compatible media API on the existing gateway and media module, with no new library (MGAP-C-001 to MGAP-C-112)
How: the gateway's single `/v1` dispatcher (`src/gateway/gateway.ts` `gatewayV1Handler`) hands `/v1/images/...` and
`/v1/videos[/...]` to `src/media/api/http/media-api-handler.ts` before any engine is chosen. Jobs, media and events are
the parent's (`JobIntake.accept`, `GenerationQueue`, `MediaStore`, `MediaEventHub`). Bodies are read with Hono and the
parent's streaming multipart reader (`media/http/multipart.ts`). Ranges use the gallery's `byteRange`. The video records
are a table in the chat database (`api_videos`, `media/store/media-schema.ts`, schema step 5: when both branches met, nsfw-blur had taken step 4). Held text requests
(`src/gateway/held-requests.ts`) wait on `ComfyGuard`'s own predicate and use Hono's `streamSSE` with the existing
`holdOpen` and `pingWhilePending`. No dependency was added.
Evidence: `src/media/api/test/*.test.ts` (vector, gateway, held, images, videos and jobs suites).

## gpu-guard-split (`docs/dexter/gpu-guard-split-web-typescript-plan.md`)

### Guard collaborators, timers and the restore wait with no new library (GPGS-C-101, GPGS-C-102, GPGS-C-103)
How: plain TypeScript. Every collaborator of the ComfyUI guard is a port given at construction
(`src/engines/comfy-guard-ports.ts`); the gateway, built after the guard, is reached through `bindableGateway()`, whose
ports resolve the router when called. Leases and the restore deadline run on a `GuardClock` port (`systemGuardClock`
wraps `Date.now`, `setTimeout`, `clearTimeout`; every handle is `unref`'d). The prompt-cache restore waits on the
engine manager's existing `onStateChange` subscription instead of a 500 ms poll.
Evidence: `src/engines/comfy-guard.construction.test.ts`, `comfy-guard.restore-wait.test.ts` (manual clock),
`comfy-guard.lease-exit.test.ts`, `src/boot.comfy-guard.test.ts` (booted daemon).

## downloads-safety (`docs/dexter/downloads-safety-web-typescript-plan.md`)

### Constructor seams for the download manager, and a test-only route on the real HTTP client (DLSF-C-103, DLSF-C-104, DLSF-C-101)
How: `DownloadManager` takes a fifth, optional constructor argument of seams (`src/downloads/download-seams.ts`): the
HTTP source, the free space reader, the clock and the warning sink. Production passes none and gets `httpGet`,
`statfs`, the system clock (unref'd timers) and `console.warn`. `httpGet` runs its connect and stall timers on the
timers it is given (the manager's clock), and takes two options used only by tests, `connect` (route a host name to a
local port, with the `Host` header and TLS server name kept) and `ca` (trust a test certificate); production never
passes either. The module setter `setDownloadGetForTests` stays for the older tests (DLSF-RP-3). Media model download
pacing reads time and schedules on the media module's clock. No dependency added.
Evidence: `src/downloads/test/dlsf-seams.test.ts`, `src/media/workflows/test/dlsf-pacing-clock.test.ts`.

### The final name is taken by a hard link, never by a replacing rename (DLSF-C-020)
How: `src/downloads/final-name.ts` links the finished `.part` to its final name (`link` fails when the name exists),
then unlinks the `.part`. Where the file system has no hard links (`EPERM`, `ENOTSUP`, `EOPNOTSUPP`, `ENOSYS`: FAT32,
exFAT, some shares) an empty placeholder is created with `open(..., 'wx')` and the `.part` renamed over it, so the name
is still claimed exclusively. A name that already holds the same file (same device and inode: a crash between the link
and the unlink) counts as taken. The download list and provenance are written through `writeFileDurablySync`
(`src/util/atomic-write.ts`): a fixed temporary name, fsync, rename and a folder fsync.
Evidence: `src/downloads/test/dlsf-exclusive-finish.test.ts`, `dlsf-unreadable-list.test.ts`.

### Engine archives read from a file, and the upload staged to disk (DLSF-C-040 to DLSF-C-043, DLSF-C-107)
How: `src/engines/zip-reader.ts` (still a leaf) reads an archive from its path or a Buffer: the end record within the
last 64 KiB plus its fixed size, the central directory entry by entry with positioned reads, every cap checked before any
member is unpacked. A member streams `createReadStream` → `createInflateRaw` → a counting, CRC-32 transform capped at
the declared size → `createWriteStream` through `pipeline`; `zlib.crc32` is used incrementally where Node has it, the
table loop elsewhere (Android's Node 18). Link text is read only up to 4096 bytes (`value:dlsf.zip.max_link_bytes`);
a longer link is dropped as dangling. The engine zip upload no longer uses `hono/body-limit` (which buffers a chunked
body whole) nor `parseBody`: the streaming multipart reader, moved to `src/http/multipart.ts` (DLSF-RP-2), writes the
`file` part to `<dataDir>/engines/.uploads/<uuid>.zip` with the size cap enforced while it streams
(`src/api/engine-zip-staging.ts`); the staged file is removed when the request ends, and leftovers when the next
upload starts. The sync Buffer extractor `extractZipFiles` stays for the older unit tests only. No dependency added.
Evidence: `src/engines/test/dlsf-*.test.ts` (Linux), `src/engines/zip-reader.test.ts`, `zip-install.test.ts`.

### The auto-tune run log saved through a transfer address (DLSF-C-030, DLSF-C-106, DLSF-W-001)
How: `POST /api/v1/bench/log/address` issues a `run_log` token from the gallery's `TransferTokens` (in memory, 32
random bytes, 60 s, single use, spent when its request starts, bound to the asking key), served by the gallery's
credential-free transfer route with the run log read's own answer (`src/api/run-log-answer.ts`). It sits under
`/api/v1/bench`, so lanAuth refuses exactly the callers it refuses for the read. The page hands the address to the
browser's download manager (`web/src/lib/save-from-address.ts`), so it neither fetches the log nor makes an object
URL. The security note on transfer addresses above applies unchanged.
Evidence: `src/api/test/dlsf-run-log-address.test.ts`, `web/e2e/dlsf/dlsf-run-log.spec.ts`.

### Byte ranges passed through a forwarded transfer, and a stall timer in place of a total deadline (DLSF-C-050, DLSF-C-051, DLSF-C-108, DLSF-C-109)
How: one header builder for every answer of a stored file (`storedFileHeaders` in media-store-integrity's
`src/media/http/stored-file-answer.ts`, which this feature's `ranged-answer.ts` was folded into when the branches met):
content type, disposition for a transfer address, `nosniff`, `no-store`, `accept-ranges: bytes`, ETag `"<media id>"`,
and the span's length and `content-range`, chosen by the route's `ServeRules`. The media host's media file read (API
and façade) answers with rules `single_range` and `media_id`, so it honours one `bytes=` span and `If-Range`. A forwarding device's transfer route passes the browser's `Range` and `If-Range` to the host and relays
200, 206 or 416 with its own headers, the body streamed and never stored, the address spent only when an answer reaches
the file's last byte. The link client's media file read has no total deadline: a stall timer on the media module's
clock (`src/media/backend/forwarding/stall-watch.ts`, 300 s) restarts on the answer and on every chunk and aborts the
host read when it fires. No dependency added.
Evidence: `src/media/test/dlsf-forwarded-ranges.test.ts`, `dlsf-host-media-file-ranges.test.ts`,
`dlsf-forwarded-stall.test.ts`.

## media-store-integrity (daemon, `docs/dexter/media-store-integrity-web-typescript-plan.md`)

### Record, then file, then visible: a not-visible state on the media record (MSTI-C-101, MSTI-C-102, MSTI-C-108)
How: schema step 6 adds `media_items.visible` (default 1, so every existing record stays visible). A store
(`media/store/media-placement.ts`) writes its records with `visible = 0` in one SQLite transaction, renames each staged
file into place, then in one more transaction sets `visible = 1` together with the references and, for a job, the
job's `done` record (`JobBook.saveDone`), checking the job's abort signal first; only after that commit are the items
announced and the live job moved to `done`. Every reader (`LIVE`, `get`, the request-key lookup, the last-reference
step, the NSFW judge's pending query) reads visible records only; the orphan sweep's "known IDs" keep any record's file.
A failure rolls back by deleting the not-visible rows in one transaction and unlinking the moved and staged files before
the error is reported. At boot `MediaModule.recover` removes every not-visible record and its file before the
temporary folder is cleared and before the queue takes work. No dependency was added.
Evidence: `src/media/test/integrity/msti-store-faults.test.ts`, `msti-store-restart.test.ts`, `msti-job-done.test.ts`,
`msti-import-holds.test.ts`.

### One serve step for stored files (MSTI-C-104)
How: `media/http/stored-file-answer.ts` `answerStoredFile(c, store, item, rules)` answers the parent's file read, the
gallery transfer address and the API's video content with Hono's `c.body` over `Readable.toWeb(createReadStream)` and
the existing `byteRange` parser. Its interface (status, headers, range handling, the streamed body, and the
`onLastByte` hook) is the seam a forwarded-range change reuses. No dependency was added.
Evidence: `src/media/test/characterisation/msti-char-serve.test.ts`, `src/media/test/integrity/msti-api-content.test.ts`,
`msti-serve-memory.measure.ts`.

## error-surfacing (`docs/dexter/error-surfacing-web-typescript-plan.md`)

### Warn lines for failures the daemon carries on from (ERRS-C-101, ERRS-W-001)
How: one boundary, `src/observability/warn-line.ts`: `type WarnLine = (line: string) => void`, its production value
`stderrWarn` (`console.warn`, which Node writes to standard error, looked up on each call so the daemon log capture sees
it), `errorText` and `errorCode` (an error's message or system code, never its other fields) and `oncePer` (a line that
writes at most once, for a subscriber or a connection that keeps failing). The sites take a `WarnLine` at construction
(the bus, the invalidation relay, the media relay, the attachment janitor, the config load, the forwarding device's
delete task and host connection); `boot.ts` passes `stderrWarn` to the janitor beside its stdout `log`. In the browser
the chat import's one failure line is `console.warn` (warning level in the developer console). No library added.
Evidence: `src/test/errs/warn-line-sites.test.ts`, `src/test/errs/daemon-stderr.test.ts`, the errs suites each site's
line is judged in (`assertDaemonWarnLines`), `web/src/media/gallery/transfer/errs-chat-import.test.tsx`.

### One task for the forwarding device's queued deletes (ERRS-C-006, ERRS-C-016, ERRS-C-103)
How: `src/media/backend/forwarding/delete-flush.ts` holds one promise for the task under way; a request while it runs
marks it to read the queue once more, the queue is read in insertion order (`ORDER BY rowid`) before each send, and
the daemon's stop awaits the task (`MediaModule.settled()` in `boot.ts`'s close) before the database closes. Plain
promises, no queue library.
Evidence: `src/media/test/errs-forward-delete.test.ts`, `errs-forward-delete.characterisation.test.ts`.

## route-modules, Code and External Chat API slice (`docs/dexter/route-modules-web-typescript-plan.md`)

### Route modules on Hono's own registration, no new library (RTMD-C-014.2, RTMD-C-014.3, RTMD-C-105)
How: each Code route group is a module under `src/code/routes/` exporting one `register…Routes(app, ctx)`; the
per-app state (`CodeRouteContext`: deps, store, run manager, the compacting set, the worktree removal seam, the shell
label cache) is built once in `code/code-routes.ts`. The External Chat API keeps its registrations in
`ext/routes.chats.ts` and `ext/routes.runs.ts` (each reads its own query parameters and headers) over named handlers
in `ext/chat-handlers.ts`, `ext/message-handlers.ts` and `ext/generate-steps.ts`; both run streams are written by
`ext/run-stream.ts`. Plain functions and Hono, nothing added.
Evidence: `src/rtmd/test/structure.test.ts` (RTMD-C-014.2 to .6), `src/rtmd/test/code-corpus.test.ts`,
`src/rtmd/test/ext-corpus.test.ts`, `src/rtmd/test/ext-streams.test.ts`, the existing `src/code` and `src/ext` suites.

### The malformed-body answer read from the body text (RTMD-C-011, RTMD-C-106)
How: `readCodeBody` (`code/routes/code-route-support.ts`) and `readExtBody` (`ext/ext-request.ts`) read
`c.req.text()`: no bytes is an empty body (`{}` as before), text that `JSON.parse` refuses (whitespace only included)
is the group's 400 `invalid_input` with `The request body is not valid JSON.`; only a `SyntaxError` is taken as
malformed, any other error propagates. `api/http.ts`'s `body()` is untouched for routes outside scope (RTMD-C-011.7).
Evidence: `src/rtmd/test/malformed-body.test.ts` (RTMD-C-011.3, .4, .13), the malformed cases of the Code and ext
corpus.

### External Chat API streams held on their key through the config store's update listener (RTMD-C-012)
How: `extAuth` records the hash of the key it resolved (`extKeyHash` on the context). `writeRunStream` wraps the
stream in `holdOpen` (lanAuth's admission, as every SSE stream) and, through the `ExtKeyWatch` port `mount.ts` builds
(`ConfigStore.onUpdate` plus `keyHashStillAccepted(hash, d, { ext: true })`), aborts it once its key is no longer
accepted; abort closes only the subscription, so the run goes on. No library, no change to `auth.ts`.
Evidence: `src/rtmd/test/ext-revoked-stream.test.ts` (E1 from a LAN peer and from the host, E2 kept open).

## media-generation revision 48 and gpu-guard-split revision 10 slice (the model reload after a render, the backend rows)

### The pending reload is one plain state record (MGEN-C-116)
How: `src/engines/pending-reload.ts` is a class that does no I/O. Its `apply(op)` returns the effects: start, log,
report and clear. `ModelReload` (`comfy-guard-reload.ts`) feeds it the holder count, the unload, each attempt's
outcome, the user's load and load again, and then carries out the effects. `ReloadStarter`
(`comfy-guard-reload-attempt.ts`) runs the start. No library added.
Evidence: `src/media/test/vectors-pending-reload.test.ts` and the guard reload outcome suite.

### Reload failures go on the existing event channel, gated per credential (MGEN-C-036.7, SF-7)
How: `src/services/event-channel.ts` joins the media feed with a reload feed. The reload feed writes the guard's
listener calls as `engine.reload_failed` and `engine.reload_cleared`, and opens only for the owner or a credential
that holds `models:load`. lanAuth admits `models:load` to `/api/v1/events`. `POST /api/v1/engine/reload-again` is
registered beside the channel (`src/api/reload-routes.ts`), so `registerApi`'s route table stays the same.
Evidence: the parent reload flows (SF-7, pr-008, pr-013, SF-5).

### Web: the notice reads TanStack Query, with no new store
How: `lib/reload-stream.ts` keeps the last reload event in the query cache under `['reload-event']`. `ReloadNotice`
shows the newer of that event and the status read's `engine.reloadFailure`. A dismiss is saved in `localStorage`.
`components/SettingRow.tsx` holds the General row layout's classes and the `data-part` markers.
Evidence: the web reload notice and backend rows suites, and the row layout end-to-end test.
## media-generation/chat revision 20 (`docs/dexter/media-generation-chat-web-typescript-plan.md`)

### Markdown image sources checked with the platform URL parser (MGCH-C-095, MGCH-C-112)

- **Decision:** a chat reply's markdown image loads only when `URL.canParse(src)` holds and the parsed URL's protocol is `http:` or `https:` with a host (`turbollm/web/src/screens/chat/markdown-image-source.ts`). Any other source renders its alt text through react-markdown's `img` component override, which is set only for chat replies (`ReplyMarkdown`).
- **Why:** the WHATWG parser is what the browser itself uses for `src`, so a relative, protocol-relative, `data:`, `blob:` or `file:` source cannot slip through a hand-written pattern. No library is added.

### The result frame bound in CSS (MGCH-C-093)

- **Decision:** the frame's width is `min(100% + 2 × card inset, width at the height bound)` with `aspect-ratio`, and a negative side margin clamped to the card inset (`GenerationResult.tsx`, `frameStyle`). The column bound needs no measuring in script and holds on resize.

## chat-engine-fixes revision 15 (`docs/dexter/chat-engine-fixes-web-typescript-plan.md`, section 0)

### Reply length on short-default engines from the engine table and the existing estimate (CHEF-C-114)

How: a `shortDefaultReplyLength` flag on the catalog entries of the engine kinds whose servers stop at a fixed default length (`engines/catalog.ts`, read by `isShortDefaultEngineKind`; set on `mlx` and `mlx-vlm` only, the owner's decision), and the daemon's existing rough estimate (`ext/context-limit.ts` `estimateRequestTokens`, 3.5 characters a token) of each request's messages and tools, applied by `chat/reply-length.ts` just before each request of a chat conversation turn is sent. No tokenizer or library is added.
Evidence: the installed mlx-lm 0.31.3 (`--max-tokens` default 512) and mlx-vlm 0.7.2 (`DEFAULT_MAX_TOKENS` 2048) sources; the kinds and their evidence are listed in the plan's section 0.7; `chef-reply-length*.test.ts` against the engine-kind stub.

### The empty-reply notice through the existing string provider (CHEF-C-115)

How: the daemon stores `stats.noAnswer` (JSON stats, no migration) and the page shows one `chef.reply.empty` entry of `web/src/screens/chat/chef-strings.ts`, read through the parent's `MgenStringsProvider` fallback as the `mgwf.*` strings are (`NoAnswerNotice.tsx`); no i18n library is added. The fallback chain's growth is CHEF-R15-IMPL-RP-1.
Evidence: `web/src/media/workflows/mgwf-strings.ts` and `web/src/media/mgen-strings.ts`; `chef-reply-notice.test.tsx` CHEF-C-098.10 replaces the entry through the provider.
