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

