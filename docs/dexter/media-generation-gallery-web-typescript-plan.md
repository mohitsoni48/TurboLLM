# Seam plan · media-generation/gallery · web-typescript

Bound to approved shared contract revision 21 of media-generation/gallery (`specs/media-generation/gallery/common.md`, `web.md`, `validation/`), target revision 2, phase implementation. 141 bound criteria: every `MGGL-C-*` sub-criterion (C-001 to C-061, including the forwarding-device criteria C-050 to C-053) plus `MGGL-W-001.1` to `MGGL-W-004.2`. Android (`android.md`, `MGGL-A-*`) is another target.

Branch `dexter/media-generation-gallery-web-typescript` at `8a59ee6a`. It holds the verified parent (`1db21b18`), chat (`f7c9c271`) and workflows (`035f24f1`) builds. The gallery uses the parent only through its contract surface (`specs/media-generation/common.md`, Contract surface for consumers). Where the gallery needs more than that surface gives, section 7 lists the extension as a proposal.

The link-pair flows run the forwarding device F as the TypeScript daemon booted with `media.platform: 'android'` (parent checks, Harness), as in the parent plan. So C-050 to C-053 are daemon and web code in this target. The Android shell is not: `MGGL-A-*`, the DaemonWebView download listener and the save probe belong to the Android target.

This is a plan only. No production code or tests were written. What I ran:

- `git merge --ff-only dexter/media-generation-gallery-web-typescript` (to `8a59ee6a`)
- `python3 -B run_dexter.py media-generation/gallery --target web-typescript --full`
- read-only `grep`, `sed` and `cat` over the code and specs

No test, lint or type check was run.

## 1. Assessment of the area

The host code is weak, the parent's media code is healthy, and the gallery code is greenfield. New code goes into new modules. The weak files get wiring only, or a small in-scope extraction under tests first (section 7).

- Weak:
  - `turbollm/src/chat/chat-routes.ts` (1 894 lines):
    - The import route (`:1330-1400`) and its helper `importOpenAiMessages` (`:1450-1478`) hold the file's three remaining lint-suppression comments (`no-explicit-any`).
    - The import reads an unbounded body (SB-13) and is not one unit (SB-14).
    - The export route (`:1284-1306`) builds the file name inline from a UTC date (SB-21).
  - `turbollm/web/src/screens/ChatScreen.tsx` (2 203 lines): the export menu item `:1738`, the import handler `:703-735` and the hidden input `:1793-1799`. The import handler reads the whole file into page memory and parses it in the screen. Existing RP-45/RP-51 cover the file's suppressions and empty catches.
  - `turbollm/web/src/lib/api.ts` `downloadWithAuth` `:1245-1263`: every download becomes a Blob in page memory.
  - `turbollm/web/src/screens/chat/ConversationSidebar.tsx` (1 090 lines) works out the workspace mode from the path on its own (`:394-396`), a second copy of `WorkspaceModeTabs.workspaceModeOf`.
- Healthy:
  - parent and chat media code: `src/media/store/*`, `src/media/http/*`, `src/media/backend/forwarding/*`, `web/src/media/*`, `web/src/media/chat/*`
  - workflows UI helpers: `web/src/media/workflows/ModalShell.tsx`, `use-announcer.ts`

  Exceptions:
  - The registration choice between the local store and forwarding sits inside the HTTP route (`media-routes.ts:87-101`, RP-4).
  - `ForwardedMedia` stamps created time with the device's own clock (SB-16) and drops the caller's request key (SB-15).
  - `MediaRelay.pump` swallows write failures (RP-7).
- Greenfield: `turbollm/src/media/gallery/` and `turbollm/web/src/media/gallery/`.

## 2. Shape of the new code

### Daemon: `turbollm/src/media/gallery/` (new)

| Module | Layer | Owns | Requirements (vectors) |
|---|---|---|---|
| `domain/gallery-values.ts` | pure | The Values table: page size 60, thumbnail side 512, import and export caps, memory cap, entry cap. | all |
| `domain/item-chat.ts` | pure | The item's chat: the origin message's chat while it exists, else the referencing chat with the latest `updated_at`. Also the referencing-chat count for the delete body, and the branch path (the variant activations that show the message). | C-006.4, C-007, C-008.1/.8/.9, C-101, C-107 (`mggl_item_chat`, `mggl_delete_confirm`) |
| `domain/origin-label.ts` | pure | The origin label: `api`, `forwarded` with the device name, or none for a chat item. The device name is the link token's current name by `origin.link`, without the `link:` prefix, falling back to the stored `link_name` (SF-12). | C-001.4 (`mggl_tile_label/tl-003/-004`) |
| `domain/download-name.ts` | pure | `turbollm-{mode}-{yyyyMMdd-HHmmss}-{id8}.{ext}` from the record only, in the page's time zone (SF-5). The extension comes from the sniffed content type (SF-10). | C-020.3, C-104 (`mggl_download_name`) |
| `domain/thumb-size.ts` | pure | The target size: longest side at most 512, aspect kept, with the rounding the vectors fix. | C-004.1/.2 (`mggl_thumb_size`) |
| `domain/export-plan.ts` | pure | The items the shown branch references, done and not deleted; files, bytes and entries; the exact archive size; the decision (`allowed`, `no_media`, `too_large`, `host_unreachable`, `permission_denied`). | C-030, C-034.1, C-036 (`mggl_export_plan`) |
| `domain/export-descriptions.ts` | pure | The per-message `media` descriptions (type, mode, prompt, created time, `deleted`). The with-media form adds `entry`, `bytes` and `sha256`. | C-031.2, C-032.5/.6, C-105 (`mggl_export_descriptions`) |
| `domain/import-check.ts` | pure | Archive-level decisions: too large, too many entries, unpacked total, no chat file. Entry-level decisions: outside name, not media, over 2 GiB, missing, hash mismatch, unreferenced. | C-042, C-106 (`mggl_import_check`) |
| `domain/import-refusal.ts` | pure | The forwarding refusal category mapped to the dialog string, its parameters, the settings link and the three choices; the registered IDs to delete on the host. | C-053, C-110 (`mggl_import_refusal`) |
| `zip/zip-writer.ts` | adapter | Writes stored (uncompressed) entries as a stream: local header, data with CRC-32 computed as it passes, data descriptor, central directory. It adds Zip64 records once offsets pass `0xFFFFFFFF`; the allowed boundary archive of exactly 4 GiB (`ep-005`) needs them. It also computes the exact archive size from names and sizes before any byte is sent. | C-032, C-033, C-036, C-105 |
| `zip/zip-file-reader.ts` | adapter | A central-directory reader over a file descriptor, never a whole-file buffer, with Zip64 support. It reads one entry as a stream, stored or inflated with `zlib.createInflateRaw`, and holds the actual unpacked byte count to the caps (lying-bomb case). Entry names are data; they are never joined onto a path. | C-042, C-106 |
| `thumbnails/thumbnail-cache.ts` | service | Thumbnails at `<data>/gallery/thumbnails/<mediaId>.<ext>`, made on first request from the stored file. The file is opened read-only, decoded under a pixel limit, and the thumbnail is written with no metadata. A decode failure leaves a `<mediaId>.failed` marker, so a file is decoded only once. Only live items are served. A sweep step removes thumbnails of items whose file is gone. | C-004, C-102, inspect:mggl-thumbnail-cache |
| `thumbnails/thumbnail-maker.ts` | port + adapter | `makeThumbnail(file, kind) → { bytes, type } \| unavailable`, run in a worker pool. **Blocked on SF-1**: the daemon has no image or video decoder today. | C-004.1/.2/.4/.5, C-003.4 |
| `gallery-listing.ts` | service | Media list (`MediaStore.list`) under the caller's credential. Each record is enriched with the item's chat (title, chat ID, referencing message, branch path), the referencing-chat count and the origin label. On a forwarding device it reads only the device's own records, never the host. | C-001, C-002, C-003, C-006.4, C-050.1/.3, C-101, C-108 |
| `transfer-addresses.ts` | service | Short-lived addresses, tied to the credential that asked, timed by an injected clock (SF-4): a single-use download address (60 s), and a reusable, item-bound view address for the viewer's `<video>` and `<img>`. | C-006.2, C-020, W-002 |
| `media-transfer-routes.ts` | HTTP | `GET /api/v1/media-transfer/:token`: streams an item with byte ranges (206) and an attachment name, or streams a chat export. | C-020, C-033, C-104, W-002 |
| `chat-export.ts` (gallery side) | service | Builds the export plan from the shown-branch snapshot, then writes the text-only JSON (with descriptions) or the archive: chat file first, then each media file one at a time. Media come from `MediaStore.readPinned`, or from the host file through the link on F. The item files are pinned against the orphan sweep for the export's life (SF-2). Writes the export log line. | C-030-C-036, C-105 |
| `chat-import.ts` (gallery side) | service | Streams the upload to `<data>/gallery/imports/<uuid>.part`, capped at 4 GiB as it streams, and tells the archive from JSON by its signature. Checks the central directory before creating anything. Creates the chat through the extracted importer (R1). Registers each matching entry through `MediaRegistrar` (R2) with request key `import:<importId>:<entry>`, created time and details from the description, and the hash checked as the entry streams. On a forwarding device it checks availability first and uploads entries from the temp file's byte ranges (C-110). It is one unit: on any refusal or interruption the chat goes and registered items are deleted. While it runs, an `unfinished` row in `gallery_imports` holds the registered IDs for boot cleanup. Writes the import log line. | C-040-C-043, C-052, C-053, C-106, C-110 |
| `gallery-routes.ts` | HTTP | Gallery reads plus the export and import routes (section 5), mounted next to the parent's routes. No route goes into `chat-routes.ts`. | C-001-C-053 |
| `gallery-log.ts` | service | One log line per export (chat ID, form, count, bytes, outcome), per import (new chat ID, count, skipped, bytes, outcome, refusal category) and per delete (media ID, origin kind, result). Never prompt text. | C-105-C-107, C-110, inspect:mggl-log-lines |
| `gallery-boot.ts` | wiring | Builds the module and adds the janitor's thumbnail step. Runs the boot cleanup of unfinished imports and import temporaries after the media references observer is attached, so the chat delete reaches the media store. | C-043.2, C-102 |

Dependencies point inward:

- `domain/` imports nothing from Node, Hono, SQLite or `src/media/` internals.
- Only `gallery-listing.ts`, `chat-export.ts` and `chat-import.ts` touch the parent.
- They reach it only through `MediaStore` (list, get, summary, delete, and the two reads proposed in section 7), `MediaRegistrar` and `Forwarding.media`.

### Web: `turbollm/web/src/media/gallery/` (new)

| Module | Owns | Requirements (vectors) |
|---|---|---|
| `mggl-strings.ts` | The `mggl.*` catalogue, through the parent's `MgenStringsProvider`, so one pseudo-locale catalogue covers `mgen.`, `mgch.` and `mggl.`. `{type}` comes from `mggl.type.*`; sizes go through the parent's locale size formatter. | C-061 (`mggl_type_word`) |
| `gallery-list.ts` | Pure: merges pages and notices. Inserts by (created time, ID) only when the item matches the filters, drops on deleted, ignores unknown or repeated notices, keeps every ID once. | C-003.2, C-005 (`mggl_paging`, `mggl_live_update`, `mggl_filter`) |
| `thumbnail-window.ts` | Pure: the tiles within one screen height of the visible area. | C-003.1 (`mggl_thumbnail_window`) |
| `tile-label.ts`, `delete-confirm.ts`, `storage-figure.ts`, `selection.ts` | Pure: the tile's accessible name; the dialog title and body (`one`, `count`, `no_chat`, `many`); the storage figure (`mggl.storage`, `mggl.storage_remote`, `host_unreachable`); selection (Ctrl or Cmd toggles, Shift range, Space in select mode). | C-008, C-009, C-050.6/.7, C-060.1, W-004 (`mggl_tile_label`, `mggl_delete_confirm`, `mggl_storage_figure`) |
| `useGalleryItems.ts` | `useInfiniteQuery` over the gallery list, 60 per page, fetching the next page as the end nears. Invalidated when the stream reopens (live-events already does this) and on every `mgen.snapshot` after the first (SB-19). | C-003, C-005.6 |
| `useGalleryNotices.ts` | On `media.added`: reads the item through the gallery item route and inserts it if it matches. On `media.deleted`: drops the tile, marks an open viewer deleted, and sets the chat's `['mgch-media', id]` record to deleted so open chats show the marker. Re-reads the summary once per burst. On `conversations` invalidations, re-resolves item chats with one batch read. | C-005, C-006.4, C-008.3, C-009.2 |
| `useThumbnail.ts` | Loads the thumbnail as a blob URL, since an `<img>` cannot send the auth header. Requests it only inside the window and lets it go outside. Shows unavailable or `host_unreachable`, and refetches when the link comes back. | C-003, C-004.4, C-050.2/.5 |
| `MediaGalleryScreen.tsx` | `mggl.screen`, in the workspace two-column shell like `RoutinesPanel` (sidebar content: SF-6). The header holds `mggl.storage`, `mggl.result_count`, the filters, `mggl.select`, `mggl.selection_count` and `mggl.delete`; below it the grid, with the viewer as an overlay. Mounted for both `/workspace/media` and `/workspace/media/:mediaId`, so the grid and its scroll stay under the viewer and Back returns to the same tile. Filters live here and reset when the route is left. | C-001, C-002, C-009, W-001 |
| `GalleryGrid.tsx`, `GalleryTile.tsx`, `TileMenu.tsx` | `mggl.grid` and `mggl.tile` (`data-media-id`; roving tabindex, arrows, Enter, Space, Delete). `mggl.tile.thumb`, `.type_mark`, `.duration`, `.origin`, `.chat`, `.unavailable`, `.selected`, `.menu`, `.menu.download`. No `<video>` in the grid. | C-001, C-003.3, C-020, C-060.1/.2, W-004 |
| `GalleryFilters.tsx` | `mggl.filter.type` (`.all`, `.images`, `.videos`), `mggl.filter.chat` (`.all`, `.option`), `mggl.no_match`, `mggl.clear_filters`, `mggl.empty`. Which chats are offered: SF-15. | C-002 |
| `GalleryViewer.tsx` | `mggl.viewer` and every `mggl.viewer.*` ID. Shows details, and the video paused until played, with native controls bound to the play, pause, seek and volume IDs. The media is served by the view address, so range requests reach the daemon. Previous and next follow the filtered order, loading the next page when needed. Has deleted and unreachable states and `mggl.viewer.error`. | C-005.5, C-006, C-007, C-020.4, C-021.1, C-050.3/.4 |
| `GalleryDeleteDialog.tsx` | `mggl.delete.dialog`, `.title`, `.body`, `.confirm` (disabled after the first press), `.cancel`, on the workflows `ModalShell` (focus trap, Escape, focus return). Sends one parent Media delete per item; a "deleted" answer counts as success. Announces through `use-announcer`. | C-008, C-060.3/.4 |
| `transfer/ExportDialog.tsx`, `useChatExport.ts` | `mggl.export.dialog`, `.include_media` (off on every open), `.include_media_detail`, `.no_media`, `.metadata_notice`, `.start`, `.message`, `.without_media`, `.error`. The export address goes to the browser's download manager through a temporary `<a href download>`, with no Blob. | C-021.2, C-030, C-035, C-036.2-.4, C-060.5, W-002.4 |
| `transfer/useChatImport.ts`, `ImportProgress.tsx`, `ImportRefusalDialog.tsx`, `ImportResult.tsx` | The picker accepts `.turbollm-chat.json`, `.json` and `.turbollm-chat.zip`. The file is uploaded with `XMLHttpRequest.send(file)`, so it is never read into the page; `mggl.import.progress` shows the upload as a whole percent that never decreases. On F a refusal opens `mggl.import.dialog` (`.message`, `.without_media`, `.retry`, `.cancel`, `.open_link_settings`), which is announced. `mggl.import.result` shows too large, invalid or the skipped count. | C-041-C-043, C-053, C-060.6, W-003 |
| `lib/mggl-api.ts` | Every network call of the gallery UI (the project rule keeps network code in `lib/`). | all |
| `lib/mggl-stream.ts` | Routes the `media.added` and `media.deleted` events of the one event stream to the cache handlers of `useGalleryNotices`. | C-005 |

## 3. Existing files that change

| File | Change | Why |
|---|---|---|
| `src/media/http/register-media.ts` | Also calls `registerGalleryMediaRoutes(app, module, mount)` on both mounts (thumbnail and address routes on `/api/v1` and on the façade), and `registerGalleryRoutes` and `registerMediaTransferRoutes` on the API only. | C-004, C-020, C-050 |
| `src/media/http/media-routes.ts` | The `register` helper moves to `MediaRegistrar` (R2) and the route calls it. `DELETE /media/:id` calls an injected `onDeleted(item, result)`, which writes the gallery's delete log line (SF-9). | C-107, R2 |
| `src/media/store/media-files.ts` | `stage()` also returns the SHA-256 of what it wrote, computed as the bytes pass, with no extra read. `read(id, range?)` serves a byte range. | C-032.2, C-042.9, C-104 |
| `src/media/store/media-store.ts`, `media-repository.ts`, `media-schema.ts` | Schema step 3 adds `media_items.sha256 TEXT` (SF-2). `RegisterInput` gains `createdAt` (SF-3). New `referencesOf(ids) → { mediaId, messageId, convId, isActive, branchOf, variantGroup }[]`, from `media_refs JOIN messages` (the join the chat filter already runs). New `pin(ids)` / `unpin(token)`, with `sweepOrphans` skipping pinned IDs, and `readPinned(id)`, which reads a pinned item's file whether deleted or not. | C-005.8, C-006.4, C-007, C-008.8, C-032, C-034.2, C-040.3, C-101, C-105 |
| `src/media/http/registration-body.ts`, `media-views.ts` | Accept `details.created_at` (SF-3); add `sha256` to the record view. | C-040.3, C-105 |
| `src/media/backend/forwarding/forwarded-media.ts`, `link-media-client.ts` | `register` passes the caller's request key on to the host: SB-15 if the owner decides, and C-052.4 / C-110 need it either way. The device record keeps the host's `created_at` (SB-16 / SF-3). New `registerFromFile(path, offset, length, details)` uploads a byte range of the import temp, so the device holds one copy (C-110). New `thumbnail(id)`, and `mediaFile(id, range)`, proxy the host. | C-050, C-052, C-110 |
| `src/media/backend/forwarding/forwarded-media.ts` `read` | No change unless the owner decides SB-18. | — |
| `src/auth.ts` | `/api/v1/media-transfer/` is exempt from the key check, with the token as the credential, like `/healthz` in the `exempt` input of `bypassesAuth`. This change needs a security review. Nothing else changes: the gallery's reads are under `/api/v1/media-generation/` and `/api/v1/media/`, which already map to `media:generate`. | W-002, C-006.2 |
| `src/chat/chat-export.ts` | `buildSnapshot(..., describeMedia?)` adds `media` to a message entry when the describer returns any. `files_included` becomes `false \| 'generated_media'`. A chat without media gives byte-identical output apart from the export time (C-031.3). | C-031, C-105 |
| `src/chat/chat-routes.ts` | The export route passes the describer (one argument). The import route and `importOpenAiMessages` move out to `chat/chat-import.ts` and `chat/chat-import-routes.ts` (R1), and the three suppression comments go with the move. | C-031, C-041, R1 |
| `src/chat/media/domain/generation-part.ts`, `reply-parts.ts`, `copy-parts.ts` | Additive part `origin: 'imported'` (owning, `jobId: null`, `lastState: 'done'`, `mediaItems`, `requested: { mode, prompt }`), and `notIncluded: { type, mode, prompt, createdAt }` (SF-8). Fork turns it into a reference, as it does today. | C-040, C-041, C-042, C-053.5 |
| `src/chat/attachment-janitor.ts` | Adds the thumbnail cache's sweep step beside `media.sweepOrphans`. | C-102 |
| `src/boot.ts`, `src/server.ts`, `src/deps.ts` | Build the gallery module after the media module, run the boot cleanup before listen, and register the routes. Test seam: `BootOptions.media.gallery?: { clock?, thumbnailMaker? }`. | wiring |
| `web/src/App.tsx` | Routes `/workspace/media` and `/workspace/media/:mediaId` under `WorkspaceModeGate`, with a lazy `MediaGalleryScreen`. | W-001.1/.2 |
| `web/src/lib/jev-mode.ts` | `WORK_PATHS` gains `/workspace/media`, so a Jev takeover redirects it as it does Chat. | W-001.5 |
| `web/src/components/WorkspaceModeTabs.tsx` | Rows: Chat/Code/Routines, then a full-width Media row (`mggl.nav.entry`), then text classification. During a takeover, only the text classification row. A rail icon for Media. Test IDs `workspace.mode.control`, `workspace.mode.row`, `workspace.mode.chat`, `workspace.mode.text_classification`. The mode comes from the shared `workspaceModeOf` (R3). | W-001.1/.4/.5 |
| `web/src/screens/chat/ConversationSidebar.tsx` | Mode from `workspaceModeOf` (R3); the Import tooltip names `.turbollm-chat.zip`; `chat.import.action` on the Import buttons. | W-003, R3 |
| `web/src/screens/ChatScreen.tsx` | Wiring only:<br>- Export chat opens `ExportDialog` (`chat.export.action`).<br>- The hidden input becomes `chat.import.input` with the new accept list and hands the File to `useChatImport` (R4 removes the inline parse).<br>- `chat.screen` on the root.<br>- Each row of the message list is wrapped in `chat.message` (`data-message-id`).<br>- `?message=<id>&media=<id>` scrolls that message into view and marks the item. | C-007, C-030, W-003 |
| `web/src/screens/chat/MessageBubble.tsx` | `chat.branch.switcher` on the root of `VariantSwitcher`. | C-007.3 |
| `web/src/media/chat/GenerationResult.tsx`, `MessageGenerations.tsx` | Wrapper elements `chat.message.media` (with `data-media-id`), `.marked` and `.deleted` around the existing `mgch.result.*` elements (SF-7). The not-included placeholder (`chat.message.media.not_included`, text `mggl.import.not_included`) for `notIncluded` parts. | C-007.1, C-008.3, C-041.1, C-042 |
| `web/src/lib/live-events.ts` | `applyMessage` hands `media.*` events to `lib/mggl-stream.ts`. Today they fall into `applyInvalidation` and are dropped. | C-005 |
| `web/src/lib/api.ts` | `downloadChatExport` is replaced by the address flow (RP-3 covers the other `downloadWithAuth` callers). | W-002.4 |

## 4. Persisted formats

- `media_items.sha256 TEXT`: the parent's media schema step 3. It is filled while staging for new items and backfilled for older ones (SF-2).
- `gallery_imports (id TEXT PRIMARY KEY, conv_id TEXT, registered TEXT /* JSON media IDs */, started_at INTEGER)` in the chat DB, under its own `gallery_schema` version table, like `media_schema`. A row exists only while an import runs.
- `messages.generation_parts`: additive `origin: 'imported'` and `notIncluded` (SF-8); no migration.
- Files:
  - `<data>/gallery/thumbnails/<mediaId>.<ext>` and `<mediaId>.failed`
  - `<data>/gallery/imports/<uuid>.part`

  Both sit outside `<data>/media/`, so neither the parent's storage probe nor its unnamed-file sweep sees them (compare workflows SF-40).
- Export formats:
  - text-only `.turbollm-chat.json`, with an additive `media` list
  - with-media `.turbollm-chat.zip`: stored entries, `chat.turbollm-chat.json` first, then `media/<n>.<ext>`

## 5. Entry points the tests drive

All on the real daemon and the real web UI: `bootTestDaemon` with the parent's media boot options, and the link-pair for F. No screen or class exists only for tests. The route names are this plan's proposal; the test author binds to them.

### HTTP

| Contract call (checks.md) | Route |
|---|---|
| `media_list` | parent `GET /api/v1/media?type=&chat=&cursor=&limit=` (unchanged) |
| gallery listing (what the grid reads) | **new** `GET /api/v1/media-generation/gallery/items?type=&chat=&cursor=&limit=60` → `{ items: [record + sha256, chat: { id, title, message_id, branch_path[] } \| null, referencing_chats: { count, title? }, origin_label], next_cursor }` |
| one gallery item (notices, viewer deep link) | **new** `GET /api/v1/media-generation/gallery/items/:id`: the local record or the deleted marker; on F, never a round trip to the host |
| item chats re-resolved | **new** `POST /api/v1/media-generation/gallery/chats { ids }` |
| chat filter options | **new** `GET /api/v1/media-generation/gallery/chat-options` (SF-15) |
| `thumbnail` | **new** `GET /api/v1/media/:id/thumbnail` and `/api/link/v1/media/:id/thumbnail` → the image; `404` when unavailable or deleted; `503 host_unreachable` on F |
| `media_read` | parent `GET /api/v1/media/:id` and `/file` |
| `download` | **new** `POST /api/v1/media/:id/address { purpose: 'download' \| 'view', tz }` → `{ url, expires_at }`, or a refusal (`deleted` with `mgen.media.deleted`, `host_unreachable`, `permission_denied`). The page then hands `GET /api/v1/media-transfer/:token` to the browser (Range, 206, `Content-Disposition` from `download-name.ts`). |
| `media_delete` | parent `DELETE /api/v1/media/:id`, which gains the log line |
| `storage_summary` | parent `GET /api/v1/media/summary` |
| `export` (plan) | **new** `GET /api/v1/conversations/:id/export-plan` → `{ files, bytes, entries, archive_bytes, decision, machine? }` |
| `export` | **new** `POST /api/v1/conversations/:id/export-address { include_media, tz }` → `{ url }` or a refusal, then `GET /api/v1/media-transfer/:token`. The existing `GET /api/v1/conversations/:id/export?format=export` stays and gains the descriptions (C-031). |
| `import` | existing `POST /api/v1/conversations/import`. The body is JSON (as today) or the archive bytes (`application/zip` or `application/octet-stream`), told apart by signature; `?media=skip` gives "Import without media". Answers: `201 { id, skipped }`; `413 too_large { max_bytes, max_entries }`; `400 invalid`; `409 forward_unreachable \| forward_not_configured \| forward_forbidden { machine? }`. |
| `counts` | existing conversation list + parent media list |
| `fork`, `delete_chat`, `delete_message`, `send_message` | existing chat routes |
| open in chat branch switch | existing `POST /api/v1/conversations/:id/messages/:msgId/activate`, called once per entry of `branch_path` |
| event channel | `GET /api/v1/events`: `media.added`, `media.deleted`, `mgen.snapshot`, `mgen.availability` (link state on F), `invalidate conversations` |

### Boot and harness seams

- Gallery seeder: the parent's Media register and comfy-stub jobs; no new seam. Bulk seeding uses `POST /api/v1/media` with `created_at` (SF-3), or the injected media clock.
- `BootOptions.media.gallery.clock` sets the address lifetimes.
- `BootOptions.media.gallery.thumbnailMaker` stays the real maker in flows; a fake is used only in unit tests.
- The parent's `graceMs` on the janitor (inspect:mggl-thumbnail-cache).
- The link-pair proxy for C-050 to C-053.

### Web test IDs (`specs/media-generation/gallery/validation/test-ids.json`), by criterion group

| Group | Test IDs | Element |
|---|---|---|
| Mode control, addresses (W-001) | `workspace.mode.control`, `workspace.mode.row`, `workspace.mode.chat`, `workspace.mode.text_classification`, `mggl.nav.entry`, `textclass.screen`, `mggl.screen` | `WorkspaceModeTabs` (existing, IDs added), `JevPlaygroundScreen` root (existing, ID added), `MediaGalleryScreen` |
| Listing, marks, origins (C-001) | `mggl.grid`, `mggl.tile`, `mggl.tile.thumb`, `.type_mark`, `.duration`, `.origin`, `.chat`, `mggl.empty` | `GalleryGrid`, `GalleryTile` |
| Filters (C-002) | `mggl.filter.type`, `.type.all`, `.type.images`, `.type.videos`, `mggl.filter.chat`, `.chat.all`, `.chat.option`, `mggl.result_count`, `mggl.no_match`, `mggl.clear_filters` | `GalleryFilters`, header |
| Paging, thumbnails (C-003, C-004) | `mggl.tile.thumb`, `mggl.tile.unavailable` | `GalleryTile` |
| Live updates (C-005) | `mggl.tile`, `mggl.storage`, `mggl.result_count`, `mggl.viewer.deleted` | grid, header, viewer |
| Viewer (C-006, C-007, C-021.1, C-050.3) | `mggl.viewer`, `.media`, `.play`, `.pause`, `.seek`, `.volume`, `.type`, `.mode`, `.prompt`, `.negative_prompt`, `.size`, `.length`, `.seed`, `.steps`, `.workflow`, `.origin`, `.created`, `.file_size`, `.download`, `.open_in_chat`, `.delete`, `.metadata_notice`, `.deleted`, `.unreachable`, `.previous`, `.next`, `.close`, `.error`; on the chat side `chat.screen`, `chat.message`, `chat.message.media`, `chat.message.media.marked`, `chat.branch.switcher` | `GalleryViewer`; `ChatScreen`, `GenerationResult`, `VariantSwitcher` |
| Delete (C-008, W-004) | `mggl.select`, `mggl.selection_count`, `mggl.delete`, `mggl.tile.selected`, `mggl.delete.dialog`, `.title`, `.body`, `.confirm`, `.cancel`; on the chat side `chat.message.media.deleted` | header, `GalleryDeleteDialog`, `GenerationResult` |
| Storage figure (C-009, C-050.6/.7) | `mggl.storage` | header |
| Permission (C-010) | `mggl.screen` showing the `mgen.error.permission_denied` text, `mggl.export.message` | screen, `ExportDialog` |
| Download (C-020, W-002) | `mggl.viewer.download`, `mggl.tile.menu`, `mggl.tile.menu.download`, `mggl.viewer.error` | viewer, `TileMenu` |
| Export (C-021.2, C-030-C-036, W-002.4) | `chat.export.action`, `mggl.export.dialog`, `.include_media`, `.include_media_detail`, `.no_media`, `.metadata_notice`, `.start`, `.message`, `.without_media`, `.error` | the existing `ChatScreen` menu item, `ExportDialog` |
| Import (C-040-C-043, W-003) | `chat.import.action`, `chat.import.input`, `mggl.import.progress`, `mggl.import.result`, `chat.message.media.not_included` | the existing `ConversationSidebar` buttons and `ChatScreen` input, `ImportProgress`, `ImportResult`, `GenerationResult` |
| Forwarding device (C-050-C-053) | `mggl.tile.unavailable`, `mggl.viewer.unreachable`, `mggl.import.dialog`, `.message`, `.without_media`, `.retry`, `.cancel`, `.open_link_settings`, `mgen.settings.section` | tile, viewer, `ImportRefusalDialog`, the parent's `MediaGenerationSection` |
| A11y and strings (C-060, C-061) | all of the above, plus the live region of `use-announcer` | — |

The `mggl.android.*` IDs belong to the Android target.

## 6. Method-to-entry-point mapping

| Method | Criteria | Entry points driven | Layer under test |
|---|---|---|---|
| flow:mggl-list-order-and-origins, flow:mggl-tile-marks | C-001.1-.4 | `/workspace/media`, gallery listing, seeder, link-pair | `gallery-listing.ts`, `origin-label.ts`, `GalleryTile` |
| flow:mggl-filters, flow:mggl-shared-filter | C-002.1-.5 | filter IDs, gallery listing `type` and `chat` | the parent's list filters, `GalleryFilters`, `gallery-list.ts` |
| flow:mggl-paging-prefetch, -scroll-stable, -grid-no-full-files, measure:mggl-first-tiles | C-003.1-.4 | grid scroll, net-capture, held list answers | `useGalleryItems`, `thumbnail-window.ts`, `useThumbnail`, the parent's cursor paging, thumbnail maker (**SF-1**) |
| inspect:mggl-thumbnail-image, flow:mggl-thumbnail-video-frame, flow:mggl-thumbnail-unavailable, inspect:mggl-thumbnail-cache | C-004.1-.5, C-102 | thumbnail route, storage probe, janitor | `thumbnail-cache.ts`, `thumbnail-maker.ts` (**SF-1**) |
| flow:mggl-live-updates, -live-shared-references, -viewer-deleted-elsewhere, -reconnect-catch-up, -import-live-other-browser | C-005.1-.8 | event channel, chat deletes, submit, import | `useGalleryNotices`, `gallery-list.ts`, `lib/mggl-stream.ts`, the parent's reference rule |
| flow:mggl-viewer-details, -viewer-video-controls, -viewer-next-in-filter, -shared-item-chat | C-006.1-.4, C-007.4 | viewer IDs, view address with Range, chat delete | `GalleryViewer`, `item-chat.ts`, `transfer-addresses.ts` (**SF-4**) |
| flow:mggl-open-in-chat | C-007.1-.3 | open in chat, activate per `branch_path`, chat `?message=&media=` | `item-chat.ts`, the `ChatScreen` scroll and mark |
| flow:mggl-delete-one, -delete-shared-and-api, -delete-many, -delete-races, flow:mggl-web-multi-select | C-008.1-.9, W-004 | dialog IDs, parent delete, event log | `delete-confirm.ts`, `selection.ts`, `GalleryDeleteDialog`, `referencesOf` |
| flow:mggl-storage-figure, flow:mggl-locale-sizes | C-008.5, C-009.1-.4, C-061.2 | the parent summary under each credential | `storage-figure.ts`, the parent's size formatter |
| contract:mggl-permission-denied | C-010.1-.2 | remote and link credentials without `media:generate` | the existing `denied` access check, the export plan's `permission_denied` |
| contract:mggl-download-bytes, flow:mggl-download-deleted, measure:mggl-download-memory, flow:mggl-web-remote-download, measure:mggl-web-download-page-memory | C-020.1-.5, W-002.1-.3 | address, transfer route, Range | `download-name.ts`, `media-transfer-routes.ts`, `media-files.read(range)` (**SF-4**, **SF-5**) |
| flow:mggl-metadata-notice | C-021.1-.2 | viewer, export dialog | `GalleryViewer`, `ExportDialog` |
| flow:mggl-export-dialog, contract:mggl-export-hidden-branch, -export-fork, -export-text-only, -export-with-media, measure:mggl-export-streaming, flow:mggl-export-snapshot-at-start, -export-host-unreachable, -export-limits, -export-import-at-limit, flow:mggl-web-export-download | C-030-C-036, W-002.4 | export plan, export address, transfer route, `--inspect` | `export-plan.ts`, `export-descriptions.ts`, `zip-writer.ts`, `chat-export.ts` (**SF-2**, **SF-5**, **SF-11**) |
| contract:mggl-import-round-trip, -import-text-only, -import-bounds, flow:mggl-import-all-or-nothing, flow:mggl-web-import-picker, measure:mggl-web-import-upload | C-040-C-043, W-003 | import route, picker, XHR progress, kill and start | `zip-file-reader.ts`, `import-check.ts`, `chat-import.ts`, the R1 importer (**SF-3**, **SF-8**) |
| flow:mggl-phone-gallery-offline, -phone-delete-offline | C-050.1-.7, C-051.1-.2 | F's gallery, proxy cut and restore | `gallery-listing.ts` (local records), thumbnail proxy, `mgen.availability`, the parent's queued delete |
| flow:mggl-phone-import-forwarded, -phone-import-refusals | C-052.1-.5, C-053.1-.7 | F's import, proxy drop and cut, H's listing and request log | the forwarding path of `chat-import.ts`, `registerFromFile`, `import-refusal.ts`, `ImportRefusalDialog` (**SB-15**, **SF-13**) |
| a11y:mggl-tiles-keyboard, -dialog-focus, -announcements, flow:mggl-strings-from-keys, flow:mggl-type-word | C-060.1-.6, C-061.1/.3 | keyboard, a11y tree, live region, marker locale | roving focus, `ModalShell`, `use-announcer`, `mggl-strings.ts` |
| flow:mggl-web-addresses, flow:mggl-web-mode-control | W-001.1-.5 | addresses, mode control, takeover | routes, `WorkspaceModeTabs`, `jev-mode.ts` (**SF-6**) |
| inspect:mggl-log-lines | C-105-C-107, C-110 | daemon logs with the canary | `gallery-log.ts` (**SF-9**) |

## 7. Refactors this plan depends on (proposals, each under tests first)

In-scope extractions. Each one is small and keeps every existing guarantee; the owner approves them with this plan.

- **R1. Conversation import out of `chat-routes.ts`** (RP-1).
  - New `chat/chat-import.ts`: `importSnapshot(db, payload, media?)` and `importOpenAi(db, messages, ...)`, typed with no `any`, each creating the chat in one `db.transaction` (SB-14 if the owner decides).
  - New `chat/chat-import-routes.ts` registers `POST /api/v1/conversations/import` before `registerChatRoutes`.
  - Safety net: `chat-import.test.ts`, `chat-routes.import-files.test.ts`, and a new characterisation test of the pre-feature fixture.
  - Why it is needed: the archive path and the placeholders must not grow a 1 894-line file that still carries three suppression comments.
- **R2. `MediaRegistrar`** (RP-4).
  - The choice between `store.register` and `forwarding.media.register` moves from `media-routes.ts:87-101` into `media/media-registrar.ts`, so the route and the import share it.
  - Safety net: the parent's register tests (`MGEN-C-055.*`).
- **R3. One `workspaceModeOf(pathname)`** (RP-5).
  - New `web/src/lib/workspace-mode.ts`, used by `WorkspaceModeTabs` and `ConversationSidebar`, with `media` added.
  - Safety net: `WorkspaceModeTabs.test.tsx`, `ConversationSidebar.test.tsx`.
- **R4. Chat transfer out of `ChatScreen`** (RP-9).
  - `handleExportChat` and `handleImportFile` become `useChatExport` and `useChatImport`. They are gallery-owned, since they now carry the dialog, the upload and the refusal choices.
  - `ChatScreen` keeps one call each, plus the model-mismatch banner state.
  - Safety net: the import and export cases of `ChatScreen*.test.tsx`.

Parent-surface extensions. Each touches the verified parent's code and needs the owner's OK.

- **P1.** `MediaStore.referencesOf(ids)`: the reverse of the reference index the chat filter already joins. RP-54 asks for the same read for the chat port.
- **P2.** `media_items.sha256`, computed while staging (SF-2).
- **P3.** `RegisterInput.createdAt`, sent as `details.created_at` (SF-3).
- **P4.** `pin`, `unpin` and `readPinned` for exports (SF-2).
- **P5.** `ForwardedMedia` takes the caller's request key and the host's created time (SB-15, SB-16), and uploads a file range.
- **P6.** The delete log hook on the parent's `DELETE /media/:id` (SF-9).

The parent's tests must stay green; P2 and P3 add a column and a field without changing existing ones.

Not part of this diff: RP-2, RP-3 (the other `downloadWithAuth` callers), RP-6, RP-7, RP-8, RP-10, RP-11, RP-12.

## 8. Behaviour this plan does not decide (blocked until the owner answers)

Written in `SPEC-FEEDBACK.md`, section "media-generation/gallery · web-typescript (planning)":

| Question | What it blocks |
|---|---|
| **SF-1**: decoding images and videos for thumbnails (the daemon has no decoder) | C-004.1/.2/.4/.5, C-003.4, the thumbnail half of C-001.2, C-003.1 and C-050.5 |
| **SF-2**: the content hash in a chat file that leads the archive, against a streamed first byte and "a file gone when reached" | C-032.2, C-033.2, C-034.2, the export side of C-042.9, C-105 |
| **SF-3**: imported items' created time, and Media register taking one | C-040.3, C-005.7 |
| **SF-4**: the download address lifetime and the viewer's playback address | C-006.2, C-020, W-002.3 |
| **SF-5**: whose local time names downloads and exports | C-020.3, W-002.4, `value:mggl.export.name` |
| **SF-6**: what the sidebar shows in Media mode | the Media screen shell |
| **SF-7**: test ID wrappers where gallery and chat IDs name the same element | test binding only |
| **SF-8**: imported parts in the chat's `generation_parts` | C-040, C-041, C-053.5 |
| **SF-9**: logging every Media delete in the parent route | the C-107 log line |
| **SF-10**: the JPEG extension, and animated images | the C-020.3 edge, C-004 for GIF and WebP |
| **SF-11**: an export or download cut off mid-stream | the C-033 to C-035 edges |
| **SF-12**: the device name shown for forwarded items | C-001.4, C-052.3 |
| **SF-13**: re-upload for "Import without media" and "Try again" on F | C-053.5/.6 |
| **SF-14**: open in chat while that chat is generating | the C-007.3 edge |
| **SF-15**: which chats the chat filter offers | C-002.2 |

These can be built before any answer:

- C-002 (except the option list), C-005 (except C-005.7's order)
- C-006.1/.3/.4, C-007.1/.2/.4
- C-008, C-009, C-010, C-021, C-030, C-031, C-035, C-036.2-.4
- C-041, C-042 (except the registration details of .9), C-043
- C-050 (except .5), C-051
- C-060 (except dialog surfaces still blocked), C-061
- W-001.1-.5 (shell per SF-6), W-004

### Parent and chat follow-ups that touch the gallery

- **SF-12 (parent): no `mgen.` keys for the mode names.** Touches the gallery. The gallery owns `string:mggl.mode.*` with the same English. Recommendation: make the parent's provisional `mgen.mode.*` keys aliases of `mggl.mode.*`, or adopt one family in the next parent revision, so the viewer and Settings cannot drift.
- **SF-15 (parent): recent jobs list media IDs only.** Touches the gallery. Each recent job's media item could link to `/workspace/media/<id>`, the gallery viewer, which would make the IDs useful. Optional and outside this target's criteria; listed for the owner's next parent revision.
- **SF-16 (routines skipped during a hold):** does not touch the gallery.
- **SF-18 (start fields before the network answer):** does not touch the gallery.
- **Chat SF-24: a credential that reads a chat but lacks `media:generate`.** Touches the gallery. The gallery follows whatever it decides: export with media is refused (C-010.2), and imported parts render through the same chat result component.

## 9. Overlap with built work (reuse, do not duplicate)

| Need | Built in | Reused as |
|---|---|---|
| Listing, cursor paging, type and chat filters | parent `MediaStore.list`, `media-repository.ts` | called by `gallery-listing.ts`; no second query |
| Read, delete, summary, register, notices | parent routes, `MediaStore`, `MediaEventHub` | as they are; register goes through `MediaRegistrar` (R2) |
| Access check and refusal shape | parent `denied`, `apiCredential`, `refuse` | every gallery route |
| Forwarded reads, summary, queued delete, link state | parent `ForwardedMedia`, `hostSummary`, `mgen.availability`, the status `link` | F's thumbnails, files, summary and deletes; tiles read the link state from the status query |
| Content sniffing and the 2 GiB cap | parent `sniffContentType`, `MGEN_LIMITS.mediaMaxBytes`, `MediaFiles.stage` | import entries |
| Strings provider, size formatter, `mgen.*` texts | parent `mgen-strings.ts` | `mggl-strings.ts` plugs into the same provider |
| Permission check in the web UI | chat `useMediaAccess` | gallery screen and export dialog |
| Media record cache and deleted marker in chats | chat `useMediaRecord` (`['mgch-media', id]`), `GenerationResult` | gallery notices update that cache; imported items render through `GenerationResult` |
| Generation parts, fork copy | chat `generation_parts`, `copy-parts.ts` | imported and not-included parts (SF-8) |
| Focus-trapped modal, polite announcer | workflows `ModalShell.tsx`, `use-announcer.ts` | the delete, export and import dialogs. They can move to `web/src/media/shared/` if the owner prefers (two imports change). |
| Text-only snapshot, file-reference stripping, shown branch | `chat-export.ts` `buildSnapshot`, `withoutFileRefs`, `getMessages` | both export forms |
| Branch switch | the existing activate route | open in chat, once per `branch_path` entry |
| Orphan sweep | `AttachmentJanitor` with `media.sweepOrphans` | a thumbnail step beside it; exports pin their files |
| Takeover redirect | `WorkspaceModeGate`, `workspaceRedirect` | one more work path |

## 10. Screen structure changes

Yes. The plan changes existing screens:

- **Workspace mode control:** a new full-width Media row between the Chat row and the text classification row, and a rail icon.
- **New screen:** the Media gallery at `/workspace/media`, with the viewer as an overlay at `/workspace/media/:id`, in the workspace two-column shell. What the sidebar shows is SF-6.
- **Chat header menu:** Export chat opens a dialog instead of downloading at once.
- **Import:** a progress line, a result line and, on F, a refusal dialog. The picker accepts `.turbollm-chat.zip`.
- **Chat messages:** the not-included placeholder, the marked state when a chat is opened from the gallery, and wrapper elements for test IDs. Existing results look the same.

## Suspected bugs

Swept:

- Daemon chat code:
  - `chat/chat-routes.ts`: export, import, `importOpenAiMessages`, activate, fork, `readCappedJson`
  - `chat/chat-export.ts`
  - `chat/db.ts`: `getMessages`, `forkConversation`, variants
  - `chat/attachment-janitor.ts`: the media step
- Daemon media HTTP: `media/http/media-routes.ts`, `host-media.ts`, `registration-body.ts`, `route-access.ts`, `credential.ts`, `register-media.ts`
- Daemon media store:
  - `media/store/media-store.ts`, `media-repository.ts`, `media-schema.ts`
  - `media/store/media-files.ts`: commit and discard
  - `media/media-references.ts`, `media/domain/storage-summary.ts`
- Daemon forwarding: `media/backend/forwarding/forwarded-media.ts`, `forward-link.ts` (`withRetries`)
- Daemon events, auth and links:
  - `media/events/media-relay.ts`, `events/events-routes.ts` (the media part)
  - `auth.ts`: `requiredCapability`, `bypassesAuth`
  - `api/link-admin-routes.ts`: token names
- Web:
  - workspace: `App.tsx` (workspace routes, `WorkspaceModeGate`), `lib/jev-mode.ts`, `components/WorkspaceModeTabs.tsx`
  - chat screens: `screens/chat/ConversationSidebar.tsx` (mode, import), `screens/ChatScreen.tsx` (export, import)
  - network and events: `lib/api.ts` (`downloadWithAuth`), `lib/live-events.ts`, `lib/mgen-stream.ts`, `media/mgen-events.ts`
  - chat media: `media/chat/GenerationResult.tsx`, `useMediaItem.ts`, `lib/mgch-api.ts` (`readMediaFile`)

This plan fixes none of them; the owner decides each one. Numbering continues SB-1 to SB-12.

### SB-13: Chat import reads a request body of any size into memory

- **Location:** `turbollm/src/chat/chat-routes.ts:1330-1336` (`raw = await c.req.json()`). No `bodyLimit` or `readCappedJson` applies here, whereas `POST /messages` is capped by `readCappedJson` (`:347`).
- **What the code does today:** it buffers and parses the whole body. Any credential with `models:use` can send it, including remote-access tokens and open-LAN callers.
- **Why it looks wrong:** one request can make the daemon hold gigabytes and stall the event loop on `JSON.parse`. The send route was capped for exactly this reason (its comment at `:338-339`).
- **How to reproduce:** with a remote token holding `models:use`, run `curl -X POST -H 'content-type: application/json' --data-binary @3gb.json http://<host>/api/v1/conversations/import`. The daemon's memory grows by the body size before any answer.
- **Severity:** Medium (availability). The gallery's archive path is capped at 4 GiB as it streams to disk. The JSON path stays as it is unless the owner decides otherwise, for example a 64 MiB cap.

### SB-14: A chat file with a non-object message entry leaves a partial chat and answers 500

- **Location:** `turbollm/src/chat/chat-routes.ts:1363-1366`. `createConversation` runs before the loop, outside any transaction; the loop then runs `for (const m of messages) { const role = m.role as string`.
- **What the code does today:** a `null` or number entry in `messages` throws a `TypeError` mid-loop. The conversation and the messages before the bad entry stay, and the client gets a 500.
- **Why it looks wrong:** the comment at `:1374-1375` says an entry that is not an object is skipped rather than crashing the import, but that guard covers only `tool_calls`. The import is not one unit, so a bad file leaves a half chat the user did not ask for.
- **How to reproduce:** import `{"format":"export","chat_id":"x","title":"T","messages":[{"role":"user","content":"hi"},null]}`. The answer is 500, and the chat list shows "T" with one message.
- **Severity:** Low.

### SB-15: A registration on a forwarding device ignores the caller's request key

- **Location:**
  - `turbollm/src/media/backend/forwarding/forwarded-media.ts:94` (`request_key: randomUUID()`)
  - `turbollm/src/media/http/media-routes.ts:91`: the forwarding branch never calls `repo.byRequestKey`, unlike `MediaStore.register` (`:91-95`)
- **What the code does today:** two `POST /api/v1/media` on F with the same `request_key` upload twice, each with a fresh random key. The host stores two items and F records two.
- **Why it looks wrong:** MGEN-C-055.5 makes a retried registration with the same key answer the item already made. The local path honours that; the forwarded path keeps it only inside one `withRetries` call. MGGL-C-110 and C-052.4 need a key the caller controls (import ID plus entry) to reach the host.
- **How to reproduce:** in a link-pair, send the same multipart registration to F twice with `details.request_key: "k1"`. `GET /api/v1/media` on H as owner lists two new forwarded items.
- **Severity:** Low to Medium: duplicate media after a client retry.

### SB-16: A forwarding device records its own clock as a forwarded item's created time

- **Location:** `turbollm/src/media/backend/forwarding/forwarded-media.ts:51` and `:99` (`createdAt: this.deps.clock.now()`), and `localItem` (`:165-186`), which ignores the host record's `created_at`.
- **What the code does today:** the device's record holds the time the device adopted the item. A job that finished while F was offline is adopted at the next resync, possibly hours later, and gets that later time.
- **Why it looks wrong:**
  - The record's created time is the media host's (MGEN-C-108).
  - On F, the gallery orders by this time and the viewer shows it (MGGL-C-006.1, C-050.3), so such an item jumps to the top with a wrong date.
  - F and H disagree about the same item.
- **How to reproduce:** in a link-pair:
  1. Start a job from F.
  2. Cut the proxy before the job ends, and let H finish it.
  3. Restore the proxy after 10 minutes.

  On F, `GET /api/v1/media/<id>` (or the device's listing) shows a `created_at` about 10 minutes later than H's record.
- **Severity:** Low to Medium.

### SB-17: Registering under a chat message that does not exist answers 500 and leaves the file on disk

- **Location:** `turbollm/src/media/store/media-store.ts:96-109`.
  - `files.commit`, a rename into place, runs before the transaction.
  - `addRef` then fails the `media_refs.message_id` foreign key (`PRAGMA foreign_keys = ON`, `db-migrations.ts:736`).
  - The `catch` calls `files.discard(staged)` on a path that no longer exists.
  - Nothing checks the origin's message; `media-routes.ts:91-92` passes the origin through.
- **What the code does today:** the request answers 500, and the file stays under `<data>/media/<id>` with no record until the orphan sweep's unnamed-file step removes it. `storeOutputs` (`:76-80`) has the same commit-then-insert order.
- **Why it looks wrong:** MGEN-C-055 says anything that cannot be registered is refused and nothing is stored. A bad message ID is caller input: it should be refused with `invalid_input`, not a server error, and no file should remain.
- **How to reproduce:** `POST /api/v1/media` (multipart) with `details.origin = {"kind":"chat","conversation":"c","message":"no-such-id"}` and a PNG. The answer is 500, and a new file appears in `<data>/media/`.
- **Severity:** Low. The gallery import registers only under messages it has just created.

### SB-18: A forwarded item whose host refuses the read is reported as not found

- **Location:** `turbollm/src/media/backend/forwarding/forwarded-media.ts:61-63` (`answer.status < 300 ? ok : not_found`); the file read at `:66-71` does the same.
- **What the code does today:** a host answer of 403 (the link token lost `media:generate`), 500 or 503 becomes `not_found`. `GET /api/v1/media/:id` on F then answers 404.
- **Why it looks wrong:** the item exists on the host and on F; a refusal or a host fault is not "not found". The parent already maps a 403 to `forward_forbidden` elsewhere (`refusedCategory`). The gallery viewer on F would show an item as gone when the link has only lost permission.
- **How to reproduce:** in a link-pair with an item forwarded from F, edit F's link grant on H to drop `media:generate`. On F, `GET /api/v1/media/<id>` answers 404 `not_found`.
- **Severity:** Low.

### SB-19: A subscriber that falls behind loses media notices, and the snapshot that replaces them carries no media state

- **Location:**
  - `turbollm/src/media/events/media-relay.ts:48`: past `MAX_PENDING_EVENTS`, the queue is replaced by one snapshot
  - `media-relay.ts:97-102`: the snapshot holds the status only
  - web `lib/mgen-stream.ts:14-16` and `media/mgen-events.ts:15`: a snapshot replaces the status and nothing else
- **What the code does today:** after more than 1 000 pending events, the `media.added` and `media.deleted` notices are dropped. This happens, for example, on a bulk delete of a large chat or with a slow remote browser. The page gets a fresh status and nothing else.
- **Why it looks wrong:** MGEN-C-057 promises each subscriber every notice once. The page cannot tell that it missed notices, so any list built from them stays wrong until the next reload. No consumer of these notices existed before the gallery, so the bug has been latent.
- **How to reproduce:**
  1. Make a chat with 1 200 referenced items.
  2. Open a page with an events stream and throttle its socket.
  3. Delete the chat.

  The stream shows `mgen.snapshot` and none of the 1 200 `media.deleted` notices.
- **Severity:** Low. Whatever the owner decides, the gallery plan re-reads its loaded range on every snapshot after the first.

### SB-20: A chat reads every generated video into page memory as soon as it is shown

- **Location:**
  - `turbollm/web/src/media/chat/GenerationResult.tsx:16-27`: `useMediaFileUrl(item.id, !deleted)`, for videos too
  - `useMediaItem.ts:13-33`
  - `lib/mgch-api.ts:133-137`: `res.blob()` of `/api/v1/media/:id/file`
- **What the code does today:** opening a chat downloads each video in full into a Blob before the user presses play. `preload="metadata"` has no effect, because the element's source is that Blob. A 2 GiB video takes 2 GiB of page memory, and seeking never reaches the daemon.
- **Why it looks wrong:** it wastes bandwidth and memory on remote and phone browsers, and a few large videos in one chat can crash the tab. MGGL-W-002.2 holds the gallery's download to under 50 MiB of page memory for the same reason.
- **How to reproduce:** register a 1 GiB video under a chat message (the parent's `--large` fixtures). Open the chat in a browser with the memory probe: page memory grows by about 1 GiB without play being pressed.
- **Severity:** Medium: performance, and a crash on low-memory devices. The gallery's view address (SF-4) is the natural fix if the owner wants it for chat too.

### SB-21: The chat export file name uses the UTC date, not the user's date

- **Location:** `turbollm/src/chat/chat-routes.ts:1293` and `:1299` (`new Date().toISOString()`, then `exportedAt.slice(0, 10)`).
- **What the code does today:** an export made at 00:30 local time in UTC+01:00 is named with the previous day's date. Behind UTC, an evening export carries the next day's date.
- **Why it looks wrong:** users read the date in a saved file name as the day they made it. `value:mggl.export.name` and flow:mggl-web-export-download expect the local date.
- **How to reproduce:** set the machine to UTC+01:00 and export a chat at 00:30. The name ends in the previous day's date.
- **Severity:** Low. SF-5 asks the owner which time zone both export forms use.
