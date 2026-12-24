# Checks · media generation · gallery

How every criterion of `common.md`, `web.md` and `android.md` is observed. Each method names the criteria it proves, its preconditions, its steps and what is observed. Steps use the harness vocabulary below, select UI by test ID only (`test-ids.json`) and take text from the spec's Strings tables (`${string:<key>}`), so the test author can bind them to any stack.

Pass rules for every method: a criterion passes only when every listed observation holds in one run; a timeout, a missing event or a harness error is a failure, never a skip. Values come from the Values tables (`value:<key>`), never from the method. Sizes in preconditions are padded byte counts; a figure the UI shows is compared with the platform's own locale formatting of the same byte count, so the unit convention of the shared size formatter cannot change a verdict.

## Harness

Reused by name from the parent's validation (`specs/media-generation/validation/checks.md`), unchanged: **comfy-stub**, **test-backend**, **link-pair** (the two-daemon phone harness: host H with the ComfyUI backend on comfy-stub, forwarding device F, paired over Turbo Link through a network proxy the test can cut, restore and make drop one answer), **contract client**, **event log**, **net-capture**, **storage probe**, **browser driver** (including the page-lifetime marker, accessibility tree snapshots, the live region log and the string-key marker locale), **notification probe**, and the parent's fixtures generator `python3 -B tools/reference/mgen_fixtures.py` (`output-with-metadata.png`, `output-second.png`, `input-4x4.png`, and with `--large` the size-limit files `media-at-limit.mp4` and `media-over-limit.mp4`). Restarts use the daemon's real stop, and a hard kill for crash cases.

Added for this feature:

- **gallery seeder**: stores media items in a chosen order through comfy-stub jobs (for items that must carry ComfyUI metadata) or the parent's Media register (for bulk and sized items), each under a chosen chat message, API request or link token, so created-time order equals seeding order. Bulk seeds cycle `fixtures/image-2048x1024.png`, `output-with-metadata.png` and `video-red-first.mp4`. It records each item's media ID, byte size and SHA-256.
- **gallery fixtures**: `python3 -B tools/reference/mggl_fixtures.py` writes the committed fixtures listed in `fixtures/manifest.json`; `--large <temporary dir>` writes the test-time large files (padded videos of 1 GiB and 1.5 GiB, the over-cap archive, the two decompression-bomb archives, the per-entry limit archives, and a 2 GiB with-media export), never committed; `--inspect <file>` prints an export's form, its chat file and each entry's name, size and SHA-256, so flows compare exports by value. `video-red-first.mp4` (first frame solid red, then blue) is made at test time by the command in the manifest.
- **thumbnail probe**: reads a thumbnail response as served to the grid: content type, pixel dimensions, the colour at its centre, and any metadata chunks or boxes it carries.
- **memory probe**: samples the media host daemon's resident memory and the free space of the volume holding its private storage every 100 ms, and the browser page's memory (JS heap and renderer process) when a page is named.
- **save probe (Android)**: lists the device's shared Downloads collection (names, sizes, SHA-256, pending flag) through the platform's media store query, and the device's app-private storage.
- **seed chats**: chat A (created first) and chat B, each with user and assistant messages; generated items sit on assistant messages. Chat titles: A "Fox studies", B "Trip ideas".
- **fork and branch seeding**: a fork is made through the existing fork action (`POST /api/v1/conversations/:id/fork` with the message to fork at), which copies the shown messages up to that message into a new chat, so the fork's copies reference the same media items as the source's messages (the parent's last-reference rule, MGEN-C-053); no new item is made. The fork's title is the one the app gives it, read back through the contract client and used by value. A hidden branch is made with the existing regenerate action on an assistant message, which leaves the first version as a hidden variant. A chat's updated time is moved forward by sending one user message in it; the seeder records each chat's updated time so "most recently updated" is never a tie (at least 1 s apart).

- **layout matrix** (revision 24): the layout methods run in a real browser engine through the browser driver (never a DOM emulation), at window sizes 1440 × 900, 820 × 1180 and 390 × 844 CSS pixels, one device pixel per CSS pixel, each in the light and the dark theme set through the app's own theme setting, system font scale 1.0, animations off. At 1440 and 820 the sidebar is expanded beside the content; at 390 it is the drawer, opened with `chat.sidebar.drawer.open`. "Narrowest" and "widest" sidebar mean `chat.sidebar.resize` dragged to its left and right stops; the method records the resulting sidebar width, so a build's own bounds are used, never a number from this file. A method lists the cells it runs in; a criterion passes only when every listed cell passes.
- **layout reads**: `readLayout` returns an element's border box in CSS pixels; `readStyle` returns computed colours (as sRGB), border widths and radius, height, `appearance`, and text overflow; `readTextFit` returns whether an element's text, or a field's placeholder, is drawn whole (its laid-out text width fits the content box with no ellipsis or clipping); `capture` returns the device pixels of an element's box. Colour equality is exact after the engine's own sRGB conversion.
- **contained-picture goldens**: `python3 -B tools/reference/mggl_golden.py` writes the edge-band items and their expected pictures (golden:mggl-contained-picture); the gallery seeder registers them through Media register, and the 1280 × 720 video is made from its band picture by the command in `goldens/SOURCE.json`.
- **plural probe locale**: a browser driver locale with pl-PL's plural rules in which every `mggl.` count string renders as its key followed by the plural category the app chose (for example `[mggl.result_count:few 2]`), so the category the app picks can be read without Polish text.

Methods that do not name a fork or a hidden branch keep every item referenced by one message on the shown branch, so their outcomes do not depend on the last-reference rule. Methods that do name one check the gallery spec as written (rev 19); the parent's last-reference rule is being revised in media-generation, and if its revision changes which items stay, these methods follow the gallery spec, not the parent draft.

## Feasibility in the shipped app

Checked at revision 19 against the code the criteria touch, and again at revision 24 for the criteria it added (below):

- `turbollm/src/chat/chat-export.ts` and `turbollm/src/chat/chat-routes.ts` (`GET /api/v1/conversations/:id/export`, `POST /api/v1/conversations/import`): the existing export is the text-only snapshot with `files_included: false`, built from the active-branch messages only (`ConversationStore.getMessages`, `is_active = 1`); its file name rule is the one `value:mggl.export.name` cites. Import today parses the request body as JSON only, so the archive path, the content-signature detection and the streamed upload are new; contract:mggl-import-text-only keeps the existing JSON paths as the control.
- `turbollm/src/chat/db.ts`: chats have branches (variant groups, `is_active`) with an existing branch switch, which MGGL-C-007.3 relies on, and regenerate deactivates the first version (`is_active = 0`) without deleting it, so a hidden-branch item exists for MGGL-C-030.4 and MGGL-C-032.6; forks (`forkConversation`) copy the shown messages up to a chosen message into a new chat with fresh message IDs and the same content and attachments, so a fork's messages can reference its source's items (MGGL-C-002.5, MGGL-C-005.8, MGGL-C-006.4, MGGL-C-007.4, MGGL-C-008.8, MGGL-C-032.7); `conversations.updated_at` is set on every change, which "most recently updated" reads.
- `turbollm/src/chat/chat-routes.ts`: `DELETE /api/v1/conversations/:id/messages/:msgId` deletes one message, which MGGL-C-005.3 needs from another client; `POST /api/v1/conversations/:id/fork` makes the forks above.
- `turbollm/web/src/components/WorkspaceModeTabs.tsx`: the mode control is a bordered column of rows: Chat, Code and Routines in one row (the 224 px sidebar is too narrow for a fourth segment), text classification as a full-width second row when the user has a text classification model, and only that row while a Jev model has taken the workspace over; the collapsed sidebar shows the same tabs as rail icons. At revision 19 MGGL-W-001.4 added Media as a full-width row between the two; it is retired at revision 24 (see below). MGGL-W-001.5 drops Media during a takeover (flow:mggl-web-mode-control).
- `turbollm/web/src/App.tsx` and `turbollm/web/src/lib/jev-mode.ts`: `WorkspaceModeGate` redirects every workspace work path to the text classification screen with the takeover notice while a Jev model is loaded (`workspaceRedirect`), so `/workspace/media` redirecting "as Chat's do" is the existing gate applied to one more path; the check compares it with a chat address under the same takeover.
- `turbollm/web/src/App.tsx`: workspace routes are `/workspace/chat`, `/workspace/code`, `/workspace/routines`; `/workspace/media` and `/workspace/media/<media ID>` are new and collide with none.
- `turbollm/web/src/screens/ChatScreen.tsx` and `turbollm/web/src/screens/chat/ConversationSidebar.tsx`: the Export chat menu item downloads immediately with no dialog today, and the Import control's title names `.turbollm-chat.json` and OpenAI JSON; the dialog and the `.turbollm-chat.zip` accept are new.
- `android/composeApp/src/androidMain/AndroidManifest.xml`: minimum Android 7 (API 24); `READ_EXTERNAL_STORAGE` and `WRITE_EXTERNAL_STORAGE` are limited to API 29, so MGGL-A-003 (Android 7 to 9) can prompt and Android 10 and later need no permission; the activity declares orientation, size, UI mode and locale changes, so no rotation or dark-mode case is needed; the engine foreground service exists for the background cases.
- `android/composeApp/src/androidMain/kotlin/com/turbollm/app/DaemonWebView.kt`: no download listener exists (a download does nothing today, as `android.md` says); the file chooser for the import exists; system back calls the app view's history back when it can go back, so MGGL-A-006.2 passes only if selection mode is a history step of the page.

Checked again at revision 24 for the new criteria:

- `turbollm/web/src/components/WorkspaceModeTabs.tsx`: today a bordered column of rows, Chat | Code (| Routines) in the first, Media a full-width row of its own, text classification a full-width row below; segments are `flex-auto`, so their widths follow their labels, not equal shares. MGGL-W-001.6 to .9 move Media into the first row with equal widths, which this control can express (one row, equal `flex` shares). The collapsed rail keeps no Media icon, which `web.md` puts out of scope, so the old rail observation is dropped. Code is offered only when the platform allows it (`lib/platform.ts`, never on Android), which MGGL-A-008 relies on.
- `turbollm/web/src/screens/chat/ConversationSidebar.tsx` and `screens/chat/SidebarResizeHandle.tsx`: the toolbar holds collapse, a `flex-1` search field with placeholder "Search…", new chat, and in Chat only new folder and import; Media renders the same sidebar through `components/WorkspaceTwoColumnShell.tsx`, whose mode falls back to `chat` for Media, so the two toolbars already hold the same controls; the field has no minimum width, so at 200 px its placeholder can be cut (MGGL-W-005.1), and a check comparing Chat with Media can fail if a build gives Media its own toolbar (MGGL-W-005.2, .3). The sidebar is drag-resizable from 200 px to `min(480, window − 480)` (so 480 at 1440 and 340 at 820) and is a 300 px drawer below 768 px (`w-[84vw] max-w-[300px]`); these are the narrowest and widest layouts the methods drive, read from the build, not from this file. No overflow menu exists yet; `string:mggl.sidebar.more` is new.
- `turbollm/web/src/media/gallery/GalleryFilters.tsx`: the chat filter is a native select beside the type control (a bordered fieldset); the themed select of MGGL-C-064 is new and can share the fieldset's tokens. The app already has a themed menu (`components/ui/dropdown-menu.tsx`, used by the tile menu), which MGGL-C-064.3 compares the open list with.
- `turbollm/web/src/media/gallery/GalleryHeader.tsx`: the result count is always rendered, and the selection count uses `string:mggl.result_count` ("3 items"), which MGGL-C-063.4 replaces with `string:mggl.selected_count`; the storage figure comes from the parent summary, as MGGL-C-063 keeps.
- `turbollm/web/src/media/gallery/GalleryTile.tsx`, `TileMenu.tsx`: the tile markup the caption strip of MGGL-C-065 changes; the existing `mggl.tile.thumb` and `mggl.tile.menu` IDs stay.
- `turbollm/web/src/media/gallery/ViewerDetails.tsx`: type, mode, origin, created and file size rows carry no label today, and size is labelled from the chat panel's key; each row already has a `mggl.viewer.<field>` test ID, so MGGL-C-066 is observable per row. `ViewerMedia.tsx`: the media area of MGGL-C-067. Records carry `width` and `height` (null when unknown), which MGGL-C-111 sizes the viewer from.
- `android/composeApp/src/androidMain/kotlin/com/turbollm/app/DaemonWebView.kt`: the app view shows the same web UI with no text zoom of its own, so one CSS pixel is one dp at font scale 1.0 and the drawer of MGGL-A-008 is the web drawer above.

## Methods

### flow:mggl-list-order-and-origins
**Criteria:** MGGL-C-001.1, MGGL-C-001.3, MGGL-C-001.4
**Preconditions:** desktop browser on host H; empty media store; seed chats A and B; a remote-access credential R with `media:generate`; a link-pair whose device F is named "Pixel 8".
**Steps:**
```yaml
- ui: {open: "/workspace/media"}
- assertVisible: {id: mggl.empty, text: "${string:mggl.empty}"}
- assertNotVisible: {id: mggl.tile}
- seed: {chat: A, items: [a1 image, a2 video]}
- seed: {chat: B, items: [b1 image, b2 video]}
- seed: {api: R, items: [p1 image]}
- seed: {forwarded_from: F, items: [f1 image]}
- ui: {reload: true}
- readList: {id: mggl.tile, within: mggl.grid, field: media_id, save: order}
- assertVisible: {id: mggl.tile.origin, within: "tile p1", text: "${string:mggl.origin.api}"}
- assertVisible: {id: mggl.tile.origin, within: "tile f1", text: "${string:mggl.origin.forwarded}", device: "Pixel 8"}
```
**Observed:** with no items the gallery shows only `${string:mggl.empty}` and no tile (MGGL-C-001.3, vector `mggl_filter/fl-002`); `order` is f1, p1, b2, b1, a2, a1, newest first, so chat B's items come before chat A's (MGGL-C-001.1, `fl-001`); p1 shows `${string:mggl.origin.api}` and f1 shows `${string:mggl.origin.forwarded}` with "Pixel 8", and no chat item shows an origin label (MGGL-C-001.4, `mggl_tile_label/tl-003`, `tl-004`). Negative: a tile is never shown twice. Boundary: two items stored in the same second keep media ID order (`fl-008`).

### flow:mggl-tile-marks
**Criteria:** MGGL-C-001.2
**Preconditions:** desktop browser; one image item and one video item of 4 seconds (`video-red-first.mp4` re-encoded by the manifest command with `d=4`), both in chat A.
**Steps:**
```yaml
- ui: {open: "/workspace/media"}
- assertVisible: {id: mggl.tile.type_mark, within: "video tile", mark: video}
- assertVisible: {id: mggl.tile.duration, within: "video tile", text: "${string:mggl.tile.duration}", seconds: 4}
- assertVisible: {id: mggl.tile.type_mark, within: "image tile", mark: image}
- assertNotVisible: {id: mggl.tile.duration, within: "image tile"}
```
**Observed:** the video tile shows a video mark and its 4 second duration, "4 seconds" (vector `mggl_count_text/pc-012`); the image tile shows an image mark and no duration (vector `mggl_tile_label/tl-001`, `tl-002`); both tiles show a thumbnail from the thumbnail route, not the media file (net-capture).

### flow:mggl-filters
**Criteria:** MGGL-C-002.1, MGGL-C-002.2, MGGL-C-002.3, MGGL-C-002.4
**Preconditions:** desktop browser; seeded a1 image and a2 video in chat A, b1 image and b2 video in chat B, p1 image from the API.
**Steps:**
```yaml
- ui: {open: "/workspace/media"}
- tapOn: {id: mggl.filter.type.videos, within: mggl.filter.type}
- readList: {id: mggl.tile, field: media_id, save: videos}
- tapOn: {id: mggl.filter.type.all}
- tapOn: {id: mggl.filter.chat}
- tapOn: {id: mggl.filter.chat.option, text: "Fox studies"}
- readList: {id: mggl.tile, field: media_id, save: chat_a}
- tapOn: {id: mggl.filter.type.images}
- tapOn: {id: mggl.filter.chat.option, text: "Trip ideas"}
- readList: {id: mggl.tile, field: media_id, save: b_images}
- readText: {id: mggl.result_count, save: count}
- tapOn: {id: mggl.filter.type.videos}
- tapOn: {id: mggl.filter.chat.option, text: "Fox studies"}
- api: {call: media_delete, item: a2}
- assertVisible: {id: mggl.no_match, text: "${string:mggl.no_match}"}
- tapOn: {id: mggl.clear_filters, text: "${string:mggl.clear_filters}"}
- readList: {id: mggl.tile, field: media_id, save: cleared}
- ui: {open: "/workspace/chat"}
- ui: {open: "/workspace/media"}
- assertSelected: {id: mggl.filter.type.all}
- assertSelected: {id: mggl.filter.chat.all}
```
**Observed:** `videos` is b2, a2 only (MGGL-C-002.1, vector `mggl_filter/fl-003`); `chat_a` is a2, a1 only (MGGL-C-002.2, `fl-004`); `b_images` is b1 only and `count` reads `${string:mggl.result_count}` with 1 in its `one` form, "1 item", equal to the tiles shown (MGGL-C-002.3, `fl-005`); videos of chat A after a2's delete shows `${string:mggl.no_match}` and `${string:mggl.clear_filters}`, and clearing lists every remaining item, b2, b1, a1, p1 (MGGL-C-002.4, `fl-006`, `fl-007`). Leaving and returning resets both filters, as the spec's assumption says. Negative: an API item never appears under a chat filter.

### flow:mggl-shared-filter
**Criteria:** MGGL-C-002.5
**Preconditions:** desktop browser; chat S "Owl notes" with s1 (image) on assistant message m2 and s2 (video) on m4; fork F of S made at m4, so F's copies of m2 and m4 reference s1 and s2; then f1 (image) generated in F on m6; chat B with b1; net-capture on the browser.
**Steps:**
```yaml
- ui: {open: "/workspace/media"}
- readList: {id: mggl.tile, within: mggl.grid, field: media_id, save: unfiltered}
- tapOn: {id: mggl.filter.chat}
- tapOn: {id: mggl.filter.chat.option, text: "Owl notes"}
- readList: {id: mggl.tile, field: media_id, save: source}
- readText: {id: mggl.result_count, save: source_count}
- tapOn: {id: mggl.filter.chat.option, text: "$F.title"}
- readList: {id: mggl.tile, field: media_id, save: fork}
- readText: {id: mggl.result_count, save: fork_count}
- tapOn: {id: mggl.filter.type.videos}
- readList: {id: mggl.tile, field: media_id, save: fork_videos}
```
**Observed:** `source` is s2, s1 and `source_count` reads `${string:mggl.result_count}` with 2 (vector `mggl_filter/fl-009`); `fork` is f1, s2, s1 with 3 (`fl-010`); `unfiltered` is b1, f1, s2, s1, each media ID once, so the shared items are listed under both chats but once unfiltered (`fl-011`); `fork_videos` is s2 only (`fl-012`). Negative: f1 is never listed under S. Net-capture: the filtered lists come from Media list or read answers for IDs the chat's messages reference (MGGL-C-101), not from a second copy of the items.

### flow:mggl-paging-prefetch
**Criteria:** MGGL-C-003.1
**Preconditions:** desktop browser at 1280 by 800; 2000 seeded items (gallery seeder, bulk); net-capture on the browser.
**Steps:**
```yaml
- ui: {open: "/workspace/media"}
- wait: {until: "the first screen of tiles shows thumbnails", timeout: "value:mggl.first_tiles_ms plus 10 s"}
- wait: {seconds: 2}
- captureRequests: {save: opening}
- readLayout: {id: mggl.tile, within: mggl.grid, save: tile_rects}
- scroll: {id: mggl.grid, by: "half a screen"}
- wait: {seconds: 2}
- captureRequests: {save: after_scroll}
```
**Observed:** `opening` holds exactly one Media list request, for `value:mggl.page_size` records (vector `mggl_paging/pg-001`); every thumbnail requested belongs to a tile whose rectangle lies within `value:mggl.prefetch_screens` screen heights of the visible area, by vector `mggl_thumbnail_window` (`tw-001` to `tw-003`) applied to `tile_rects`; tiles beyond that window have no thumbnail request. `after_scroll` adds thumbnail requests only for tiles that entered the widened window. Negative: no request for a full media file, and no second Media list request before the end of the list nears. Boundary: with exactly 60 items one page is fetched; with 61, the second page is fetched only as the end nears (`pg-005`, `pg-006`).

### flow:mggl-scroll-stable
**Criteria:** MGGL-C-003.2
**Preconditions:** as flow:mggl-paging-prefetch; the harness holds every Media list answer after the third until released, so changes land between pages.
**Steps:**
```yaml
- ui: {open: "/workspace/media"}
- scroll: {id: mggl.grid, to: end, pauseAfterPage: 3}
- seed: {chat: A, items: [late image]}
- api: {call: media_delete, item: "the 10th oldest item, not yet shown"}
- api: {call: media_delete, item: "the 2nd newest item, already shown"}
- release: list_answers
- scroll: {id: mggl.grid, to: end}
- readList: {id: mggl.tile, within: mggl.grid, field: media_id, save: shown}
```
**Observed:** `shown` holds every item that existed throughout exactly once, holds the late item once at the top (added by its notice, not by a page), and holds neither deleted item; no media ID appears twice and none is skipped (vector `mggl_paging/pg-002`, `pg-003`, `pg-004`). Concurrent: repeated with five items stored and five deleted while scrolling at full speed gives the same result.

### flow:mggl-grid-no-full-files
**Criteria:** MGGL-C-003.3
**Preconditions:** desktop browser; 200 seeded items, 40 of them videos; net-capture on the browser and the daemon.
**Steps:**
```yaml
- ui: {open: "/workspace/media"}
- scroll: {id: mggl.grid, to: end, step: "one screen every 500 ms"}
- scroll: {id: mggl.grid, to: start}
- hover: {id: mggl.tile, within: "the first video tile", seconds: 3}
- inspectMedia: {within: mggl.grid, save: media_elements}
```
**Observed:** no request reaches Media read or a download address during the run, only Media list and thumbnail requests; `media_elements` reports no playing video element and no element whose current time advanced; hovering a video tile starts no playback. Control: opening one tile in the viewer makes exactly one Media read request, so the capture can see one.

### measure:mggl-first-tiles
**Criteria:** MGGL-C-003.4
**Device:** desktop host meeting the project's desktop reference machine; daemon release build; browser on the same machine, cache cleared before each run.
**Procedure:** seed 2000 items (gallery seeder, bulk, thumbnails not yet made for half of them and already made for the other half); then 10 runs of: open `/workspace/media` in a fresh tab and record the time from navigation start until every tile in the first screen shows its thumbnail (browser driver image-decoded events within `mggl.grid`).
**Reports:** p50 and p95 over the 10 runs, each also with thumbnails not yet made. Pass: p95 at most `value:mggl.first_tiles_ms` in both sets.

### inspect:mggl-thumbnail-image
**Criteria:** MGGL-C-004.1, MGGL-C-004.3, MGGL-C-004.5
**Preconditions:** one image item stored from `fixtures/image-2048x1024.png` (with prompt and workflow text chunks), its SHA-256 recorded at store time; storage probe.
**Steps:**
```yaml
- ui: {open: "/workspace/media"}
- thumbnail: {item: $item, save: thumb}
- api: {call: media_read, item: $item, save: original}
- storageProbe: {hash: "the item's stored file", save: after}
```
**Observed:** `thumb` is 512 by 256 pixels, longest side at most `value:mggl.thumb.max_side`, aspect 2 to 1 (MGGL-C-004.1, vector `mggl_thumb_size/ts-001`; boundary and rounding cases `ts-002` to `ts-007`); `after` and `original` equal the SHA-256 recorded at store time, and the stored file's modification time is unchanged (MGGL-C-004.3); `thumb` carries no text chunk, no metadata box and none of the fixture's prompt or workflow text (MGGL-C-004.5). Negative: the thumbnail's bytes differ from the original's.

### flow:mggl-thumbnail-video-frame
**Criteria:** MGGL-C-004.2
**Preconditions:** one video item stored from `video-red-first.mp4` (1280 by 720, first frame red, later frames blue).
**Steps:**
```yaml
- ui: {open: "/workspace/media"}
- thumbnail: {item: $video, save: thumb}
```
**Observed:** `thumb` is 512 by 288 (vector `mggl_thumb_size/ts-008`) and its centre pixel is red within the manifest's tolerance; a thumbnail showing blue (a later frame) fails.

### flow:mggl-thumbnail-unavailable
**Criteria:** MGGL-C-004.4
**Preconditions:** one item registered from `fixtures/image-undecodable.png` (a PNG by its signature, so the store accepts it, with corrupt pixel data); net-capture on the daemon.
**Steps:**
```yaml
- ui: {open: "/workspace/media"}
- assertVisible: {id: mggl.tile.unavailable, within: "the undecodable tile", text: "${string:mggl.thumb_unavailable}"}
- tapOn: {id: mggl.tile, within: "the undecodable tile"}
- assertVisible: {id: mggl.viewer}
- ui: {reload: true}
- ui: {reload: true}
```
**Observed:** the tile shows `${string:mggl.thumb_unavailable}` and opens in the viewer with its details; across the two reloads the daemon attempts to decode the file once only (the failure is recorded, MGGL-C-102), and both reloads answer unavailable.

### flow:mggl-live-updates
**Criteria:** MGGL-C-005.1, MGGL-C-005.2, MGGL-C-005.3, MGGL-C-005.4
**Preconditions:** two browser tabs T1 and T2 on H; T1 on `/workspace/media` with a page-lifetime marker; chat A with items a1, a2 on two messages; chat B with b1, b2; comfy-stub ready; every item referenced by its own message only.
**Steps:**
```yaml
- readText: {id: mggl.storage, on: T1, save: s0}
- api: {call: submit, origin: {kind: chat, chat: B}, stub: {outputs: [output-with-metadata.png]}}
- waitForEvent: {job: last, end: true}
- readList: {id: mggl.tile, on: T1, field: media_id, save: after_job}
- ui: {on: T2, action: "delete chat A"}
- readList: {id: mggl.tile, on: T1, field: media_id, save: after_chat}
- readText: {id: mggl.storage, on: T1, save: s1}
- ui: {on: T2, action: "delete the message holding b1"}
- readList: {id: mggl.tile, on: T1, field: media_id, save: after_message}
- tapOn: {id: mggl.filter.type.videos, on: T1}
- readText: {id: mggl.result_count, on: T1, save: c0}
- readText: {id: mggl.storage, on: T1, save: s2}
- api: {call: submit, origin: {kind: chat, chat: B}, stub: {outputs: [output-second.png]}}
- waitForEvent: {job: last, end: true}
- readText: {id: mggl.result_count, on: T1, save: c1}
- readText: {id: mggl.storage, on: T1, save: s3}
```
**Observed:** the job's item is the first tile in `after_job` (MGGL-C-005.1, vector `mggl_live_update/lu-001`); `after_chat` lacks a1 and a2, which no message of another chat references, and `s1` is lower than `s0` by their byte sizes (MGGL-C-005.2, `lu-002`, `mggl_reference_delete/rd-005`); `after_message` lacks b1 only (MGGL-C-005.3, `lu-003`); flow:mggl-live-shared-references adds the cases where another chat still references an item; with the videos filter the new image adds no tile, `c1` equals `c0`, and `s3` exceeds `s2` by the image's byte size (MGGL-C-005.4, `lu-004`; control `lu-005`). T1's page-lifetime marker is present throughout (no reload). Concurrent: notices repeated or delivered out of order by the harness change the grid once (`lu-007` to `lu-010`); the summary is read at most once per burst (net-capture counts summary reads after the chat delete's burst of two notices: one).

### flow:mggl-live-shared-references
**Criteria:** MGGL-C-005.2, MGGL-C-005.3, MGGL-C-005.8
**Preconditions:** browser tab T1 on `/workspace/media` with a page-lifetime marker; tab T2 and a second browser C2 on H; chat S "Owl notes" with s1 on m2, s2 on m4 and s3 on m6, and fork F of S made at m4 (references s1, s2); chat Q "Heron log" with q1 on m2 and q2 on m4, and fork QF of Q made at m4 (references q1, q2); chat B with b1 on m2 and b2 on m4, unshared; each item's byte size recorded; event log; net-capture on T1.
**Steps:**
```yaml
- readList: {id: mggl.tile, on: T1, field: media_id, save: start}
- readText: {id: mggl.storage, on: T1, save: fig0}
- api: {call: delete_message, from: C2, chat: B, message: m2}
- readList: {id: mggl.tile, on: T1, field: media_id, save: after_unshared_message}
- api: {call: delete_message, from: C2, chat: S, message: m2}
- readList: {id: mggl.tile, on: T1, field: media_id, save: after_shared_message}
- readText: {id: mggl.storage, on: T1, save: fig1}
- ui: {on: T2, action: "delete chat S"}
- readList: {id: mggl.tile, on: T1, field: media_id, save: after_mixed_chat}
- readText: {id: mggl.storage, on: T1, save: fig2}
- ui: {on: T2, action: "delete chat Q"}
- wait: {seconds: 3}
- readList: {id: mggl.tile, on: T1, field: media_id, save: after_shared_chat}
- readText: {id: mggl.storage, on: T1, save: fig3}
```
**Observed:**
- Deleting B's message m2 on another client removes b1, which no other message references (MGGL-C-005.3, vector `mggl_reference_delete/rd-003`); deleting S's m2, whose s1 F's copy still references, removes nothing and `fig1` equals `fig0` minus b1's size (MGGL-C-005.3 negative, `rd-004`).
- Deleting chat S removes s3 only, which no message of another chat references; s1 and s2 stay, each listed once; `fig2` is lower than `fig1` by s3's byte size exactly (MGGL-C-005.2, `rd-001`).
- Deleting chat Q, whose items QF shares, leaves q1 and q2 listed once each and `fig3` equals `fig2` (MGGL-C-005.8, `rd-002`); the event log holds no `media.deleted` for q1 or q2.
- T1's marker is present throughout (no reload), and no step shows an error. Concurrent: deleting F and S at the same instant from T2 and C2 removes s1 and s2 exactly once each (one `media.deleted` per item), and T1 ends without them.

### flow:mggl-viewer-deleted-elsewhere
**Criteria:** MGGL-C-005.5
**Preconditions:** browser tab T1 with the viewer open on item b1; a second client (another browser) on H.
**Steps:**
```yaml
- tapOn: {id: mggl.tile, within: "tile b1", on: T1}
- assertVisible: {id: mggl.viewer.download, on: T1}
- api: {call: media_delete, item: b1, from: "second client"}
- wait: {until: "T1 shows the deleted state"}
```
**Observed:** T1's viewer shows `${string:mgen.media.deleted}` within `mggl.viewer.deleted`, offers no `mggl.viewer.download`, and its page-lifetime marker is present (vector `mggl_live_update/lu-006`).

### flow:mggl-reconnect-catch-up
**Criteria:** MGGL-C-005.6
**Preconditions:** browser tab T1 on the gallery; the harness can block the page's event connection while leaving its other requests working.
**Steps:**
```yaml
- block: {T1: event_connection}
- seed: {chat: A, items: [new1 image]}
- api: {call: media_delete, item: b2}
- unblock: {T1: event_connection}
- wait: {until: "T1 shows new1 and not b2", timeout: "30 s"}
- readList: {id: mggl.tile, on: T1, field: media_id, save: caught_up}
- ui: {open: "/workspace/media", newTab: T3}
- readList: {id: mggl.tile, on: T3, field: media_id, save: fresh}
```
**Observed:** `caught_up` equals `fresh`, holds new1 and not b2, the storage figure equals T3's, and T1's page-lifetime marker is present. Negative: while blocked, T1 shows neither change.

### flow:mggl-import-live-other-browser
**Criteria:** MGGL-C-005.7
**Preconditions:** browser 1 on the gallery with a page-lifetime marker; browser 2 on the chat screen; `fixtures/export-three.turbollm-chat.zip`.
**Steps:**
```yaml
- tapOn: {id: chat.import.action, on: browser2}
- chooseFile: {id: chat.import.input, on: browser2, file: "fixtures/export-three.turbollm-chat.zip"}
- wait: {until: "browser 2 shows the imported chat"}
- readList: {id: mggl.tile, on: browser1, field: media_id, save: listed}
```
**Observed:** `listed` holds the three imported items at the top in created-time order, without a reload of browser 1.

### flow:mggl-viewer-details
**Criteria:** MGGL-C-006.1
**Preconditions:** one item made by a comfy-stub text to image job in chat B with prompt "a red fox in snow", negative prompt "blurry", seed 42, 20 steps, the default workflow; its job record read through the contract client.
**Steps:**
```yaml
- ui: {open: "/workspace/media"}
- tapOn: {id: mggl.tile, nth: 0}
- forEach: {field: [type, mode, prompt, negative_prompt, size, seed, steps, workflow, chat, created, file_size]}
  do:
    - readText: {id: "mggl.viewer.$field", within: mggl.viewer.details, part: value}
```
**Observed:** mode reads `${string:mggl.mode.text_to_image}`; prompt, negative prompt, seed, steps, workflow name and version equal the record's; created time is the record's in the browser's locale and time zone; file size is the record's byte size in the locale's size format; the chat row reads "Trip ideas" (rows as vector `mggl_viewer_rows/vr-001` with the negative prompt added; their labels are checked by flow:mggl-viewer-labelled-rows); the viewer also holds `mggl.viewer.download`, `mggl.viewer.open_in_chat`, `mggl.viewer.delete` and `mggl.viewer.metadata_notice`. Negative: a second item with a different seed shows its own seed, never the first's.

### flow:mggl-viewer-video-controls
**Criteria:** MGGL-C-006.2
**Preconditions:** one 4 second video item; net-capture on the browser.
**Steps:**
```yaml
- tapOn: {id: mggl.tile, within: "the video tile"}
- wait: {seconds: 2}
- inspectMedia: {id: mggl.viewer.media, save: idle}
- tapOn: {id: mggl.viewer.play}
- wait: {seconds: 1}
- tapOn: {id: mggl.viewer.pause}
- setValue: {id: mggl.viewer.seek, to: "3 s"}
- setValue: {id: mggl.viewer.volume, to: 0.5}
- inspectMedia: {id: mggl.viewer.media, save: driven}
```
**Observed:** `idle` is paused at time 0; after play the time advanced, after pause it stays; the seek lands at 3 s, served with a byte-range answer (status 206) where the browser asked for a range; volume reads 0.5.

### flow:mggl-viewer-next-in-filter
**Criteria:** MGGL-C-006.3
**Preconditions:** seeded in order: v1 video, i1 image, v2 video, i2 image, v3 video.
**Steps:**
```yaml
- tapOn: {id: mggl.filter.type.videos}
- tapOn: {id: mggl.tile, nth: 0}
- tapOn: {id: mggl.viewer.next}
- tapOn: {id: mggl.viewer.next}
- tapOn: {id: mggl.viewer.previous}
```
**Observed:** the viewer shows v3, then v2, then v1, then v2 again; no image is shown. Boundary: on v1 (the last), next is unavailable or does nothing; on v3 (the first), previous is unavailable or does nothing.

### flow:mggl-open-in-chat
**Criteria:** MGGL-C-007.1, MGGL-C-007.2, MGGL-C-007.3
**Preconditions:** chat B with 30 messages, item b1 on message 5; item p1 made through the API; chat A whose assistant message m3 was regenerated, item a1 on the first version (now hidden) and a2 on the shown version.
**Steps:**
```yaml
- tapOn: {id: mggl.tile, within: "tile b1"}
- tapOn: {id: mggl.viewer.open_in_chat}
- assertVisible: {id: chat.message.media.marked, within: "message 5 of chat B", inViewport: true}
- ui: {open: "/workspace/media"}
- tapOn: {id: mggl.tile, within: "tile p1"}
- assertNotVisible: {id: mggl.viewer.open_in_chat}
- ui: {open: "/workspace/media"}
- tapOn: {id: mggl.tile, within: "tile a1"}
- tapOn: {id: mggl.viewer.open_in_chat}
- readText: {id: chat.branch.switcher, within: "message m3", save: branch}
```
**Observed:** chat B opens with message 5 in the viewport and its media marked (MGGL-C-007.1); p1's viewer has no open in chat, and neither does its tile menu (MGGL-C-007.2); for a1 chat A shows the first version of m3, the branch switcher reads that version, and a1 is marked (MGGL-C-007.3). Negative: a2's open in chat leaves the shown version unchanged.

### flow:mggl-shared-item-chat
**Criteria:** MGGL-C-006.4, MGGL-C-007.4
**Preconditions:** desktop browser; chat S "Owl notes" with item s1 on assistant message m2; forks F1 and F2 of S made at m2 (in that order), titles recorded; then one user message sent in F1 and, at least 1 s later, one in F2, so F2 is the more recently updated fork; tab T1 on the gallery with a page-lifetime marker, tab T2 for chat actions.
**Steps:**
```yaml
- readText: {id: mggl.tile.chat, within: "tile s1", on: T1, save: tile_before}
- tapOn: {id: mggl.tile, within: "tile s1", on: T1}
- readText: {id: mggl.viewer.origin, on: T1, save: viewer_before}
- tapOn: {id: mggl.viewer.close, on: T1}
- ui: {on: T2, action: "delete chat S"}
- wait: {until: "T1's tile s1 no longer names Owl notes", timeout: "10 s"}
- readText: {id: mggl.tile.chat, within: "tile s1", on: T1, save: tile_after}
- tapOn: {id: mggl.tile, within: "tile s1", on: T1}
- readText: {id: mggl.viewer.origin, on: T1, save: viewer_after}
- tapOn: {id: mggl.viewer.open_in_chat, on: T1}
- assertVisible: {id: chat.message.media.marked, within: "F2's copy of m2", inViewport: true}
- api: {call: send_message, chat: F1, text: "one more"}
- ui: {open: "/workspace/media"}
- readText: {id: mggl.tile.chat, within: "tile s1", save: tile_after_f1_update}
```
**Observed:** `tile_before` and `viewer_before` read "Owl notes" although both forks are newer (MGGL-C-006.4, vector `mggl_item_chat/ich-001`); after S is deleted, `tile_after` and `viewer_after` read F2's title, re-resolved without a reload (T1's marker present) (MGGL-C-006.4, `ich-002`); open in chat opens F2 with its copy of m2 in the viewport and s1 marked (MGGL-C-007.4, `ich-002`); after F1 is updated last, a fresh gallery names F1 (`ich-003`), so the rule follows updated time and not fork order. Negative: s1 never names a chat that does not reference it.

### flow:mggl-delete-one
**Criteria:** MGGL-C-008.1, MGGL-C-008.2, MGGL-C-008.3
**Preconditions:** item b1, an image on a message of chat B ("Trip ideas"), referenced by that message only; a second tab on chat B.
**Steps:**
```yaml
- tapOn: {id: mggl.tile, within: "tile b1"}
- tapOn: {id: mggl.viewer.delete}
- readText: {id: mggl.delete.title, within: mggl.delete.dialog, save: title}
- readText: {id: mggl.delete.body, within: mggl.delete.dialog, save: body}
- tapOn: {id: mggl.delete.cancel}
- api: {call: media_read, item: b1, save: after_cancel}
- tapOn: {id: mggl.viewer.delete}
- tapOn: {id: mggl.delete.confirm}
- api: {call: media_read, item: b1, save: after_confirm}
```
**Observed:** `title` is `${string:mggl.delete.title_one}` with the `${string:mggl.type.image}` word and `body` is `${string:mggl.delete.body_one}` naming "Trip ideas" (MGGL-C-008.1, vector `mggl_delete_confirm/dc-001`); after cancel b1 is still listed, `after_cancel` is not deleted, and the chat tab still shows it (MGGL-C-008.2); after confirm b1 leaves the gallery, `after_confirm` answers deleted, and the chat tab shows `${string:mgen.media.deleted}` within `chat.message.media.deleted` where b1 was (MGGL-C-008.3). Keyboard: Escape on the dialog acts as cancel.

### flow:mggl-delete-shared-and-api
**Criteria:** MGGL-C-008.8, MGGL-C-008.9
**Preconditions:** desktop browser; chat S "Owl notes" with image s1 on m2 and fork F of S made at m2; tabs T_S on chat S and T_F on chat F, both scrolled to m2; image p1 made through the API with remote credential R; for the media-host case, link-pair with item f1 forwarded from F_dev and seen on H; event log.
**Steps:**
```yaml
- ui: {open: "/workspace/media"}
- tapOn: {id: mggl.tile, within: "tile s1"}
- tapOn: {id: mggl.viewer.delete}
- readText: {id: mggl.delete.title, within: mggl.delete.dialog, save: shared_title}
- readText: {id: mggl.delete.body, within: mggl.delete.dialog, save: shared_body}
- tapOn: {id: mggl.delete.confirm}
- assertVisible: {id: chat.message.media.deleted, on: T_S, text: "${string:mgen.media.deleted}"}
- assertVisible: {id: chat.message.media.deleted, on: T_F, text: "${string:mgen.media.deleted}"}
- tapOn: {id: mggl.tile, within: "tile p1"}
- tapOn: {id: mggl.viewer.delete}
- readText: {id: mggl.delete.title, within: mggl.delete.dialog, save: api_title}
- readText: {id: mggl.delete.body, within: mggl.delete.dialog, save: api_body}
- tapOn: {id: mggl.delete.cancel}
- ui: {on: H, open: "/workspace/media"}
- tapOn: {id: mggl.tile, within: "tile f1"}
- tapOn: {id: mggl.viewer.delete}
- readText: {id: mggl.delete.body, within: mggl.delete.dialog, save: forwarded_body}
- tapOn: {id: mggl.delete.cancel}
```
**Observed:** `shared_title` is `${string:mggl.delete.title_one}` and `shared_body` is `${string:mggl.delete.body_count}` with 2 in its `other` form (`mggl_count_text/pc-019`), never naming one chat (MGGL-C-008.8, vector `mggl_delete_confirm/dc-005`); confirming sends one Media delete, one `media.deleted` notice follows, and both T_S and T_F show `${string:mgen.media.deleted}` where s1 was (MGGL-C-008.8); `api_title` is `${string:mggl.delete.title_one}` with the image word and `api_body` is `${string:mggl.delete.body_no_chat}` (MGGL-C-008.9, `dc-006`); `forwarded_body` on H is also `${string:mggl.delete.body_no_chat}` (MGGL-C-107). Boundary: an item shared by a source and two forks shows the count body with 3 (`dc-008`).

### flow:mggl-delete-many
**Criteria:** MGGL-C-008.4
**Preconditions:** five items across chats A and B.
**Steps:**
```yaml
- tapOn: {id: mggl.select, text: "${string:mggl.action.select}"}
- tapOn: {id: mggl.tile, nth: [0, 2, 4]}
- readText: {id: mggl.selection_count, save: selected}
- tapOn: {id: mggl.delete}
- readText: {id: mggl.delete.title, within: mggl.delete.dialog, save: title}
- tapOn: {id: mggl.delete.confirm}
- readList: {id: mggl.tile, field: media_id, save: left}
```
**Observed:** before the dialog, `selected` reads `${string:mggl.selected_count}` with 3 ("3 selected", vector `mggl_count_text/pc-015`), never `${string:mggl.result_count}`; one dialog opens, its title is `${string:mggl.delete.title_many}` with 3 ("Delete 3 items?", `mggl_count_text/pc-018`) and its body `${string:mggl.delete.body_many}` (vector `mggl_delete_confirm/dc-002`; boundary two items `dc-003`); `left` holds the two unselected items; the daemon received three Media delete requests and no other. Negative: with nothing selected the delete control is unavailable (`dc-004`).

### flow:mggl-delete-races
**Criteria:** MGGL-C-008.6, MGGL-C-008.7
**Preconditions:** items b1 and b2; tabs T1 and T2 on the gallery; the browser's error toasts and console errors recorded.
**Steps:**
```yaml
- tapOn: {id: mggl.tile, within: "tile b1", on: T1}
- tapOn: {id: mggl.viewer.delete, on: T1}
- doubleTap: {id: mggl.delete.confirm, on: T1, intervalMs: 50}
- tapOn: {id: mggl.tile, within: "tile b2", on: T1}
- tapOn: {id: mggl.viewer.delete, on: T1}
- api: {call: media_delete, item: b2, from: T2}
- tapOn: {id: mggl.delete.confirm, on: T1}
```
**Observed:** b1 is deleted once (one `media.deleted` notice in the event log), and T1 shows no error (MGGL-C-008.6); b2's confirm after T2's delete removes b2 from T1's grid and shows no error; every Media delete answer is deleted, none an error status (MGGL-C-008.7). Concurrent: the same with both confirms sent at the same instant from T1 and T2.

### flow:mggl-storage-figure
**Criteria:** MGGL-C-008.5, MGGL-C-009.1, MGGL-C-009.2, MGGL-C-009.3, MGGL-C-009.4
**Preconditions:** empty media store; registered under chat A: three images padded to 1, 2 and 3 MB and one video padded to 10 MB, in the unit the shared size formatter uses; a remote browser with credential R holding `media:generate`; a Turbo Link token L1 with `media:generate` that registers one 0.5 MB image after the first reading; orphan grace period at its default; storage probe.
**Steps:**
```yaml
- ui: {open: "/workspace/media"}
- readText: {id: mggl.storage, save: owner_figure}
- api: {call: storage_summary, as: owner, save: owner_summary}
- tapOn: {id: mggl.filter.type.videos}
- readText: {id: mggl.storage, save: filtered}
- tapOn: {id: mggl.filter.type.all}
- api: {call: media_delete, item: "the 2 MB image"}
- readText: {id: mggl.storage, save: after_delete}
- storageProbe: {exists: "the 2 MB image's file", save: file_still_there}
- api: {call: media_register, as: L1, file: "0.5 MB image"}
- ui: {open: "/workspace/media", as: R}
- readText: {id: mggl.storage, save: remote_figure}
- api: {call: storage_summary, as: R, save: remote_summary}
- api: {call: storage_summary, as: L1, save: link_summary}
```
**Observed:** `owner_figure` reads `${string:mggl.storage}` with 16 MB used by 4 items, its `other` form (MGGL-C-009.4, vector `mggl_storage_figure/sf-001`, `mggl_count_text/pc-002`); its size and count equal `owner_summary` formatted by the locale, and `remote_figure` equals `remote_summary`, read under R, counting L1's image as the parent's visibility rule says, while `link_summary` counts L1's image only, so a figure read under the wrong credential fails (MGGL-C-009.1); `filtered` equals `owner_figure` (MGGL-C-009.3, `sf-002`); `after_delete` is lower by the 2 MB image's byte size (MGGL-C-008.5) while `file_still_there` is true, before the orphan sweep (MGGL-C-009.2). Net-capture shows the figure comes from storage summary reads, never from summing a listing. Boundary: an empty store reads 0 items (`sf-005`).

### contract:mggl-permission-denied
**Criteria:** MGGL-C-010.1, MGGL-C-010.2
**Preconditions:** items in chat A; a remote browser on LAN access with credential N lacking `media:generate`; a remote credential G with it as the control; a link token without `media:generate`.
**Steps:**
```yaml
- ui: {open: "/workspace/media", as: N}
- api: {call: media_list, as: N, save: list}
- api: {call: download, as: N, item: a1, save: download}
- api: {call: media_delete, as: N, item: a1, save: delete}
- ui: {on: "chat A", as: N, action: "Export chat", includeMedia: true}
- ui: {on: "chat A", as: N, action: "Export chat", includeMedia: false}
- api: {call: media_read, as: owner, item: a1, save: after}
```
**Observed:** N's gallery shows `${string:mgen.error.permission_denied}` and no tile (MGGL-C-010.1); list, download, delete and the with-media export each answer permission denied, nothing is saved, and `after` is unchanged; with the option on the dialog shows the refusal and saves no file, while the option off saves the text-only export (MGGL-C-010.2). The same holds for the link token; G sees the items (control).

### contract:mggl-download-bytes
**Criteria:** MGGL-C-020.1, MGGL-C-020.2, MGGL-C-020.3
**Preconditions:** one image made by a comfy-stub job of the default text to image workflow, whose output is `output-with-metadata.png`; one 4 second video; browser time zone set to UTC+01:00.
**Steps:**
```yaml
- forEach: {item: [image, video]}
  do:
    - tapOn: {id: mggl.tile, within: "tile $item"}
    - tapOn: {id: mggl.viewer.download}
    - waitForDownload: {save: "saved_$item"}
- tapOn: {id: mggl.tile.menu, within: "tile image"}
- tapOn: {id: mggl.tile.menu.download}
- waitForDownload: {save: saved_menu}
```
**Observed:** each saved file's SHA-256 equals Media read's bytes and the stored file's (MGGL-C-020.1); the image's bytes equal `output-with-metadata.png` from the parent's fixtures, and its `prompt` and `workflow` text chunks are present and unchanged (MGGL-C-020.2); each name follows `value:mggl.download.name` with the record's mode, local created time (UTC+01:00), first eight characters of the media ID and `.png` or `.mp4` by content type, never prompt text or the stub's output file name (MGGL-C-020.3, vector `mggl_download_name/dn-001` to `dn-005`); the tile menu's download gives the same file. The download answer carries the content type and accepts byte ranges (a range request returns the asked bytes).

### flow:mggl-download-deleted
**Criteria:** MGGL-C-020.4
**Preconditions:** viewer open on image b1; a second client.
**Steps:**
```yaml
- api: {call: media_delete, item: b1, from: "second client"}
- blockEvents: {page: true}
- tapOn: {id: mggl.viewer.download}
```
**Observed:** with the page's notices blocked so the viewer still offers download, activating it shows `${string:mgen.media.deleted}` in `mggl.viewer.error` and the browser's download manager records no file; the daemon answered deleted.

### measure:mggl-download-memory
**Criteria:** MGGL-C-020.5
**Device:** desktop host; daemon release build; memory probe on the daemon.
**Procedure:** register `video-1gib.mp4` (gallery fixtures `--large`) under chat A; download it from the viewer while sampling; repeat 3 times; also once with the download resumed from its middle by a range request.
**Reports:** the saved file's SHA-256 against the source's, and the daemon's peak resident memory minus its level before each download. Pass: hashes equal every time and the peak growth stays at most `value:mggl.export.max_memory_bytes` in every run.

### flow:mggl-metadata-notice
**Criteria:** MGGL-C-021.1, MGGL-C-021.2
**Preconditions:** chat B with one generated item; chat C without generated media.
**Steps:**
```yaml
- tapOn: {id: mggl.tile, nth: 0}
- assertVisible: {id: mggl.viewer.metadata_notice, text: "${string:mggl.metadata_notice}"}
- ui: {on: "chat B", tapOn: chat.export.action}
- assertVisible: {id: mggl.export.metadata_notice, within: mggl.export.dialog, text: "${string:mggl.metadata_notice}"}
- ui: {on: "chat C", tapOn: chat.export.action}
- assertNotVisible: {id: mggl.export.metadata_notice}
```
**Observed:** the notice shows in the viewer (MGGL-C-021.1) and in chat B's export dialog (MGGL-C-021.2); chat C's dialog, where the media option is unavailable, does not show it.

### flow:mggl-export-dialog
**Criteria:** MGGL-C-030.1, MGGL-C-030.2, MGGL-C-030.3
**Preconditions:** chat B with two generated images padded to 3 MB each on its shown branch; chat C with no generated media.
**Steps:**
```yaml
- ui: {on: "chat B", tapOn: chat.export.action}
- assertVisible: {id: mggl.export.dialog, text: "${string:mggl.export.title}"}
- assertChecked: {id: mggl.export.include_media, checked: false}
- readText: {id: mggl.export.include_media_detail, save: detail}
- tapOn: {id: mggl.export.include_media}
- tapOn: {id: mggl.export.start}
- waitForDownload: {}
- ui: {on: "chat B", tapOn: chat.export.action}
- assertChecked: {id: mggl.export.include_media, checked: false}
- ui: {on: "chat C", tapOn: chat.export.action}
- assertDisabled: {id: mggl.export.include_media}
- assertVisible: {id: mggl.export.no_media, text: "${string:mggl.export.no_media}"}
```
**Observed:** the dialog opens with the option off, also right after an export made with it on (MGGL-C-030.1); `detail` is `${string:mggl.export.include_media_detail}` with 2 files and about 6 MB, its `other` form (MGGL-C-030.2, vector `mggl_export_plan/ep-001`, `mggl_count_text/pc-008`); chat C's option cannot be turned on and shows `${string:mggl.export.no_media}` (MGGL-C-030.3, `ep-002`). Negative: activating chat C's option by keyboard leaves it off.

### contract:mggl-export-hidden-branch
**Criteria:** MGGL-C-030.4, MGGL-C-032.6
**Preconditions:** chat G "Garden plan" whose assistant message m2 was regenerated: the first, now hidden, version holds image g_hidden padded to 2 MB with prompt "hidden heron"; the shown version holds image g_shown padded to 3 MB with prompt "shown swan"; both items' SHA-256 recorded.
**Steps:**
```yaml
- ui: {on: "chat G", tapOn: chat.export.action}
- readText: {id: mggl.export.include_media_detail, save: detail}
- tapOn: {id: mggl.export.include_media}
- tapOn: {id: mggl.export.start}
- waitForDownload: {save: archive}
- run: {command: "python3 -B tools/reference/mggl_fixtures.py --inspect $archive", save: with_media}
- ui: {on: "chat G", action: "Export chat", includeMedia: false, save: plain}
- run: {command: "python3 -B tools/reference/mggl_fixtures.py --inspect $plain", save: text_only}
- ui: {open: "/workspace/media", filter: {chat: "Garden plan"}}
- readList: {id: mggl.tile, field: media_id, save: gallery_g}
```
**Observed:** `detail` reads `${string:mggl.export.include_media_detail}` with 1 file and g_shown's size, about 3 MB (MGGL-C-030.4, vector `mggl_export_plan/ep-009`); `with_media` holds exactly one media entry, whose SHA-256 is g_shown's, and its chat file holds no entry, description, prompt "hidden heron" or hash of g_hidden (MGGL-C-032.6, `mggl_export_descriptions/ed-004`); `text_only` holds no description of g_hidden either (`ed-006`); `gallery_g` still lists both items, since hidden-branch items stay in the gallery and a chat filter reads every branch (MGGL-C-101). Boundary: a chat whose only item is on a hidden branch shows `${string:mggl.export.no_media}` (`ep-010`).

### contract:mggl-export-fork
**Criteria:** MGGL-C-032.7
**Preconditions:** chat S "Owl notes" with s1 (image) on m2 and s2 (video) on m4; fork F of S made at m4; then f1 (image) generated in F on m6; every item's SHA-256 recorded.
**Steps:**
```yaml
- ui: {on: "chat F", tapOn: chat.export.action}
- readText: {id: mggl.export.include_media_detail, save: detail}
- ui: {on: "chat F", action: "Export chat", includeMedia: true, save: fork_archive}
- run: {command: "python3 -B tools/reference/mggl_fixtures.py --inspect $fork_archive", save: fork_export}
- ui: {on: "chat S", action: "Export chat", includeMedia: true, save: source_archive}
- run: {command: "python3 -B tools/reference/mggl_fixtures.py --inspect $source_archive", save: source_export}
```
**Observed:** `fork_export` holds three media entries whose SHA-256 values are s1's, s2's and f1's, each described in its message with `bytes` and `sha256` matching its entry, and `detail` shows 3 files (MGGL-C-032.7, vectors `mggl_export_descriptions/ed-005`, `mggl_export_plan/ep-011`); `source_export` holds s1 and s2 only, never f1 (negative). Importing `fork_archive` restores three items (contract:mggl-import-round-trip applies unchanged).

### contract:mggl-export-text-only
**Criteria:** MGGL-C-031.1, MGGL-C-031.2, MGGL-C-031.3
**Preconditions:** chat B with two generated items (an image and a video) and one deleted item on its messages; chat C without generated media, also exported by the build before this feature (the recorded baseline file).
**Steps:**
```yaml
- ui: {on: "chat B", action: "Export chat", includeMedia: false, save: plain}
- run: {command: "python3 -B tools/reference/mggl_fixtures.py --inspect $plain", save: inspected}
- ui: {on: "chat C", action: "Export chat", includeMedia: false, save: baseline_now}
```
**Observed:** `plain` is named `*.turbollm-chat.json`, is JSON (form `text`), has `files_included` false, and contains no base64 or binary run longer than 64 bytes and none of the items' bytes by hash (MGGL-C-031.1); each item's message entry holds a `media` description with type, mode, prompt and created time, the deleted one marked `deleted`, and no size or hash (MGGL-C-031.2, vector `mggl_export_descriptions/ed-001`); `baseline_now` equals the baseline file in every field except `exported_at` and `turbollm_version` (MGGL-C-031.3, `ed-003`).

### contract:mggl-export-with-media
**Criteria:** MGGL-C-032.1, MGGL-C-032.2, MGGL-C-032.3, MGGL-C-032.4, MGGL-C-032.5
**Preconditions:** chat B, all on its shown branch: an uploaded image `input-4x4.png` used as the input of an image to image job whose output is item i2i; two text to image items from comfy-stub (`output-with-metadata.png`, `output-second.png`); a voice message; a code tool run that wrote a file; one more generated item then deleted.
**Steps:**
```yaml
- ui: {on: "chat B", action: "Export chat", includeMedia: true, save: archive}
- run: {command: "python3 -B tools/reference/mggl_fixtures.py --inspect $archive", save: inspected}
```
**Observed:** the file is named by `value:mggl.export.name`; its entries are the chat file and exactly three media files, i2i and the two text to image outputs (MGGL-C-032.1); each entry's SHA-256 equals its stored file's, the text to image entries keep their `prompt` and `workflow` chunks, and each description's `bytes` and `sha256` match its entry (MGGL-C-032.2); no entry's hash equals `input-4x4.png`'s (MGGL-C-032.3); no entry is the voice clip or the code tool file, the voice message carries its transcript only, and the tool call has no `files` or `outputs` references, as in a text-only export (MGGL-C-032.4); the deleted item has no entry and appears as a description marked `deleted` (MGGL-C-032.5, vector `mggl_export_descriptions/ed-002`). `files_included` is `generated_media`; entry names are unique and lie under `media/`; the archive is uncompressed and the chat file is its first entry.

### measure:mggl-export-streaming
**Criteria:** MGGL-C-033.1, MGGL-C-033.2
**Device:** desktop host; daemon release build; memory probe on the daemon; the volume's free space read before and after.
**Procedure:** register `video-1536mib-a.mp4` and `video-1536mib-b.mp4` (3 GiB) under chat B; start a with-media export by the contract client reading slowly (1 MiB every 10 ms) and record the time of the first byte received and the time the daemon opens the second media file (file access trace); repeat 3 times.
**Reports:** peak resident memory growth, free space change of the daemon's volume during each export, first-byte time against the second file's open time. Pass: growth at most `value:mggl.export.max_memory_bytes` and free space unchanged within 1 MiB (no temporary copy) in every run (MGGL-C-033.1); the first byte arrives before the last media file is opened (MGGL-C-033.2). The received archive passes `--inspect` with both entries byte-identical.

### flow:mggl-export-snapshot-at-start
**Criteria:** MGGL-C-034.1, MGGL-C-034.2
**Preconditions:** chat B with one done item d1 and one comfy-stub job held mid-render; a second chat D with items `video-1536mib-a.mp4` (x1) and one image (x2), its export read slowly as in measure:mggl-export-streaming.
**Steps:**
```yaml
- ui: {on: "chat B", action: "Export chat", includeMedia: true, save: running}
- api: {call: export, chat: D, includeMedia: true, readSlowly: true, save: raced}
- wait: {until: "the daemon has started writing x1's entry"}
- api: {call: media_delete, item: x1}
- api: {call: media_delete, item: x2}
- wait: {until: "the export has ended"}
- run: {command: "python3 -B tools/reference/mggl_fixtures.py --inspect $raced", save: inspected}
```
**Observed:** `running` holds d1 only (MGGL-C-034.1, vector `mggl_export_plan/ep-003`); `raced` opens with `--inspect`; x1 is either an entry byte-identical to its stored file or only a description marked deleted, and the same for x2; no entry is shorter than its description's `bytes` (MGGL-C-034.2). Repeated with the delete landing before x1's entry starts.

### flow:mggl-export-host-unreachable
**Criteria:** MGGL-C-035.1, MGGL-C-035.2
**Preconditions:** link-pair; on F a chat with two forwarded items on H, H's machine name "studio-pc"; save probe on the phone or the browser's download record.
**Steps:**
```yaml
- proxy: cut
- ui: {on: F, chat: "the chat", action: "Export chat"}
- tapOn: {id: mggl.export.include_media}
- tapOn: {id: mggl.export.start}
- readText: {id: mggl.export.message, within: mggl.export.dialog, save: message}
- tapOn: {id: mggl.export.without_media, text: "${string:mggl.export.without_media}"}
```
**Observed:** `message` is `${string:mggl.export.host_unreachable}` naming "studio-pc", and no file is saved by the start (MGGL-C-035.1); `${string:mggl.export.without_media}` saves a text-only export of the chat with both items as media descriptions (MGGL-C-035.2). Control: with the link up the with-media export holds both items.

### flow:mggl-export-limits
**Criteria:** MGGL-C-036.2, MGGL-C-036.3, MGGL-C-036.4
**Preconditions:** chat L with `video-1536mib-a.mp4`, `-b.mp4` and `-c.mp4` (4.5 GiB); chat N with 1000 tiny generated images (gallery seeder, bulk) and chat M with 999.
**Steps:**
```yaml
- ui: {on: "chat L", action: "Export chat", includeMedia: true}
- readText: {id: mggl.export.message, save: too_large_bytes}
- tapOn: {id: mggl.export.without_media}
- waitForDownload: {save: text_only}
- ui: {on: "chat N", action: "Export chat", includeMedia: true}
- readText: {id: mggl.export.message, save: too_large_entries}
- ui: {on: "chat M", action: "Export chat", includeMedia: true, save: m_archive}
```
**Observed:** for L, `${string:mggl.export.too_large}` with the limits of `value:mggl.import.max_bytes` and `value:mggl.import.max_entries` in the locale's format, its `other` form (`mggl_count_text/pc-020`), and no with-media file is saved (MGGL-C-036.2, vector `mggl_export_plan/ep-006`); `${string:mggl.export.without_media}` then saves a text-only export (MGGL-C-036.4); N shows the same message (MGGL-C-036.3, `ep-008`); M (1000 entries) exports and its archive passes `--inspect` (boundary, `ep-007`; size boundary `ep-005`). The refusal comes before any archive byte is sent (net-capture).

### flow:mggl-export-import-at-limit
**Criteria:** MGGL-C-036.1
**Preconditions:** `media-at-limit.mp4` from the parent's fixtures (`mgen_fixtures.py --large`) registered as a generated video under chat V.
**Steps:**
```yaml
- ui: {on: "chat V", action: "Export chat", includeMedia: true, save: archive}
- ui: {action: "Import", file: $archive}
- api: {call: media_read, item: "the imported video", save: restored}
```
**Observed:** the export starts and completes; the import is accepted with no `${string:mggl.import.skipped}`; `restored`'s SHA-256 equals `media-at-limit.mp4`'s.

### contract:mggl-import-round-trip
**Criteria:** MGGL-C-040.1, MGGL-C-040.2, MGGL-C-040.3, MGGL-C-040.4, MGGL-C-040.5
**Preconditions:** chat B with three generated items (two images, one video) recorded with their IDs, hashes, modes, prompts and created times; each referenced by its message only.
**Steps:**
```yaml
- ui: {on: "chat B", action: "Export chat", includeMedia: true, save: archive}
- ui: {action: "Import", file: $archive, save: first}
- ui: {action: "Import", file: $archive, save: second}
- api: {call: media_list, save: listing}
- api: {call: media_read, items: "first's items", save: restored}
- ui: {open: "/workspace/media", filter: {chat: first}}
- api: {call: fork, chat: second, at: "the message holding second's first item", save: second_fork}
- api: {call: delete_chat, chat: first}
- api: {call: media_list, save: after_delete}
- api: {call: delete_chat, chat: second}
- api: {call: media_list, save: after_second_delete}
```
**Observed:** `first`'s messages show their media and `restored` hashes equal the originals (MGGL-C-040.1); every imported media ID differs from every original, and the originals' records and bytes are unchanged (MGGL-C-040.2); the gallery filtered to `first` lists three items with the original modes, prompts and created times, each origin a message of `first` (MGGL-C-040.3); after deleting `first` its three items, which no message of another chat references, leave the gallery and `after_delete` lacks them, while `second`'s and the originals remain (MGGL-C-040.4, vector `mggl_reference_delete/rd-005`); after deleting `second`, the item `second_fork` shares stays listed and its other two leave (MGGL-C-040.4, `rd-006`); `first` and `second` are two chats with six distinct imported items (MGGL-C-040.5). Each item was registered through Media register (one `media.added` per item in the event log).

### contract:mggl-import-text-only
**Criteria:** MGGL-C-041.1, MGGL-C-041.2
**Preconditions:** `fixtures/text-two-descriptions.turbollm-chat.json`, `fixtures/pre-feature.turbollm-chat.json`, an OpenAI-format JSON file of two messages; the pre-feature file also imported by the build before this feature (recorded baseline).
**Steps:**
```yaml
- ui: {action: "Import", file: "fixtures/text-two-descriptions.turbollm-chat.json", save: described}
- ui: {action: "Import", file: "fixtures/pre-feature.turbollm-chat.json", save: old}
- ui: {action: "Import", file: "openai-two-messages.json", save: openai}
```
**Observed:** `described` shows two `chat.message.media.not_included` placeholders reading `${string:mggl.import.not_included}` with "fixture prompt 1" and "fixture prompt 2" and the type of each, and creates no media item (MGGL-C-041.1); `old` has the same roles and contents as the baseline import, in order (MGGL-C-041.2); `openai` imports as before. Negative: the description's prompt is shown as text, never interpreted as markup.

### contract:mggl-import-bounds
**Criteria:** MGGL-C-042.1, MGGL-C-042.2, MGGL-C-042.3, MGGL-C-042.4, MGGL-C-042.5, MGGL-C-042.6, MGGL-C-042.7, MGGL-C-042.8, MGGL-C-042.9
**Preconditions:** gallery fixtures (committed and `--large`); storage probe on the daemon's private storage and a watch on the file system outside it (the parent of the storage root, the temporary folder, and the absolute path `/abs.png`); memory probe; chat and media counts recorded before each import.
**Steps:**
```yaml
- forEach: {file: [import-over-cap, import-bomb-declared, import-bomb-lying, import-too-many-entries, import-outside-names, import-text-entry, import-unreferenced, import-no-chat, import-entry-over-limit, import-entry-at-limit, import-hash-mismatch]}
  do:
    - ui: {action: "Import", file: "$file.turbollm-chat.zip"}
    - readText: {id: mggl.import.result, save: "result_$file"}
    - api: {call: counts, save: "counts_$file"}
```
**Observed:**
- import-over-cap: refused with `${string:mggl.import.too_large}` naming `value:mggl.import.max_bytes` and `value:mggl.import.max_entries` in its `other` form (`mggl_count_text/pc-021`), refused while streaming (the daemon stops reading before the end), and no chat is created (MGGL-C-042.1, vector `mggl_import_check/ic-002`; boundary `ic-003`).
- both bombs: refused with `${string:mggl.import.too_large}`, no chat and no media item created, and the daemon wrote at most `value:mggl.import.max_bytes` of unpacked data and grew in memory by at most `value:mggl.export.max_memory_bytes` (MGGL-C-042.2, `ic-004`, `ic-005`).
- import-too-many-entries: refused with `${string:mggl.import.too_large}` and nothing created (MGGL-C-042.3, `ic-006`; boundary `ic-007`).
- import-outside-names: the chat imports with media/1.png; the two outside entries are left out with `chat.message.media.not_included` placeholders, `${string:mggl.import.skipped}` shows 2 in its `other` form (`mggl_count_text/pc-010`), and the watch sees no file created outside the private storage (MGGL-C-042.4, `ic-008`).
- import-text-entry: media/2.png and media/3.mp4 import, media/1.png is left out, `${string:mggl.import.skipped}` shows 1 (MGGL-C-042.5, `ic-009`).
- import-unreferenced: one media item is created, none for media/extra.png, which is never unpacked (MGGL-C-042.6, `ic-010`).
- import-no-chat: refused with `${string:mggl.import.invalid}`, nothing created (MGGL-C-042.7, `ic-011`); the same file renamed `.json` is still told apart by content (`ic-012`).
- import-entry-over-limit: the over-limit video is left out and counted in `${string:mggl.import.skipped}` (1), the small image imports; import-entry-at-limit imports its video byte-identical (MGGL-C-042.8, `ic-013`, `ic-015`).
- import-hash-mismatch: the chat imports; media/1.png and media/3.mp4 become media items byte-identical to their entries; media/2.png creates no media item (the event log holds two `media.added` for this import, not three, and no `media.deleted`), its message shows `chat.message.media.not_included` reading `${string:mggl.import.not_included}` with "fixture prompt 2", and `${string:mggl.import.skipped}` shows 1 (MGGL-C-042.9, `ic-016`). Control: export-three, which differs only in media/2.png's bytes, imports all three.
After every refused file the chat and media counts equal those before it, and no import temporary remains.

### flow:mggl-import-all-or-nothing
**Criteria:** MGGL-C-043.1, MGGL-C-043.2
**Preconditions:** gallery fixtures `--large`; `export-three` re-packed by the harness with a fourth, last entry that is the lying bomb's first entry (so the refusal comes on the last entry, after three items were registered); a with-media export of three 500 MB videos for the restart case; storage probe; event log.
**Steps:**
```yaml
- ui: {action: "Import", file: "export-three-with-bomb-last.turbollm-chat.zip"}
- api: {call: counts, save: after_refusal}
- ui: {action: "Import", file: "three-500mb.turbollm-chat.zip"}
- wait: {until: "the second item is registered"}
- daemon: kill
- daemon: start
- api: {call: counts, save: after_restart}
- storageProbe: {list: "temporaries and media files", save: leftovers}
```
**Observed:** after the refusal no chat and no media item from it exist, even though three `media.added` notices were seen, each followed by a `media.deleted` (MGGL-C-043.1); after the kill and start, `after_restart` equals the counts before the import, and `leftovers` holds no import temporary, partial file or media file of that import (MGGL-C-043.2). Repeated with a stop instead of a kill.

### flow:mggl-phone-gallery-offline
**Criteria:** MGGL-C-050.1, MGGL-C-050.2, MGGL-C-050.3, MGGL-C-050.4, MGGL-C-050.5, MGGL-C-050.6, MGGL-C-050.7
**Preconditions:** link-pair with F on the Android app; H named "studio-pc" has two items of its own chats; F has chat P with an image p1 and a video p2 forwarded to H; save probe on F.
**Steps:**
```yaml
- ui: {on: F, open: "/workspace/media", marker: true}
- readList: {id: mggl.tile, field: media_id, save: listed}
- readText: {id: mggl.storage, save: online_figure}
- api: {call: storage_summary, on: H, as: "F's link token", save: host_summary}
- saveProbe: {appStorage: true, save: phone_files}
- proxy: cut
- assertVisible: {id: mggl.tile.unavailable, within: "tile p1", text: "${string:mgen.media.host_unreachable}"}
- readText: {id: mggl.storage, save: offline_figure}
- tapOn: {id: mggl.filter.type.videos}
- tapOn: {id: mggl.tile, within: "tile p2"}
- readText: {id: mggl.viewer.prompt}
- assertVisible: {id: mggl.viewer.unreachable}
- tapOn: {id: mggl.viewer.download}
- readText: {id: mggl.viewer.error, save: download_error}
- proxy: restore
- wait: {until: "tiles show thumbnails", timeout: "30 s"}
```
**Observed:** `listed` is p2, p1 only, never H's own items (MGGL-C-050.1); offline, each tile shows `${string:mgen.media.host_unreachable}` naming "studio-pc" (MGGL-C-050.2); the videos filter lists p2 only and the viewer shows p2's prompt, mode and created time without the file (MGGL-C-050.3); download shows `${string:mgen.media.host_unreachable}` and the save probe finds no new file (MGGL-C-050.4); after restore the thumbnails show and the marker is present (MGGL-C-050.5); `online_figure` is `${string:mggl.storage_remote}` naming "studio-pc" with `host_summary`'s size and count, two items in its `other` form (`mggl_count_text/pc-014`), and `phone_files` holds no media file or thumbnail of p1 or p2 by hash (MGGL-C-050.6, vector `mggl_storage_figure/sf-003`); `offline_figure` is `${string:mgen.media.host_unreachable}` naming "studio-pc" with no size (MGGL-C-050.7, `sf-004`).

### flow:mggl-phone-delete-offline
**Criteria:** MGGL-C-051.1, MGGL-C-051.2
**Preconditions:** link-pair; F's chat P with p1 forwarded to H; F's chat open in a second view.
**Steps:**
```yaml
- proxy: cut
- ui: {on: F, open: "/workspace/media"}
- tapOn: {id: mggl.tile, within: "tile p1"}
- tapOn: {id: mggl.viewer.delete}
- tapOn: {id: mggl.delete.confirm}
- readList: {id: mggl.tile, field: media_id, save: offline_list}
- proxy: restore
- wait: {until: "H's listing as F's link token omits p1", timeout: "60 s"}
```
**Observed:** p1 leaves F's gallery at once and F's chat shows `${string:mgen.media.deleted}` in its place (MGGL-C-051.1); while cut H still lists p1; after the link returns p1 is deleted on H (MGGL-C-051.2). Interruption: with F's daemon restarted while cut, the delete still reaches H once the link returns.

### flow:mggl-phone-import-forwarded
**Criteria:** MGGL-C-052.1, MGGL-C-052.2, MGGL-C-052.3, MGGL-C-052.4, MGGL-C-052.5
**Preconditions:** link-pair with F on the Android app named "Pixel 8"; F's link token carries `media:generate`; `fixtures/export-three.turbollm-chat.zip` on the device; save probe; H's request log.
**Steps:**
```yaml
- ui: {on: F, action: "Import", file: "export-three.turbollm-chat.zip"}
- api: {call: media_read, on: F, items: "the new chat's items", save: read_back}
- api: {call: media_list, on: H, as: owner, save: host_items}
- saveProbe: {appStorage: true, save: phone_files}
- ui: {on: H, open: "/workspace/media"}
- ui: {on: F, open: "/workspace/media"}
- proxy: {dropNextAnswer: media_register}
- ui: {on: F, action: "Import", file: "export-three.turbollm-chat.zip", save: retried}
- api: {call: fork, on: F, chat: "the retried import's chat", at: "the message holding its first item", save: phone_fork}
- api: {call: delete_chat, on: F, chat: "the first imported chat"}
- wait: {until: "H's listing omits the first import's items"}
- api: {call: delete_chat, on: F, chat: "the retried import's chat"}
- wait: {until: "H's listing omits the retried import's second and third items", timeout: "60 s"}
- api: {call: media_list, on: H, as: owner, save: host_after_fork_delete}
```
**Observed:** the chat is created on F with three items whose reads equal the export's entries by SHA-256 (MGGL-C-052.1); H holds the three with origin `forwarded` naming F's link, and `phone_files` holds no media file and no import temporary (MGGL-C-052.2); H's gallery lists them with `${string:mggl.origin.forwarded}` and "Pixel 8", F's gallery under the imported chat (MGGL-C-052.3); in the retried import H's request log shows one upload twice with one request key and H holds three new items, not four (MGGL-C-052.4); deleting the first imported chat on F, whose items no other chat on F references, deletes its three items on H (MGGL-C-052.5, vector `mggl_reference_delete/rd-005`); deleting the retried import's chat deletes its second and third items on H while `host_after_fork_delete` still holds its first item, which `phone_fork` references (MGGL-C-052.5, `rd-006`).

### flow:mggl-phone-import-refusals
**Criteria:** MGGL-C-053.1, MGGL-C-053.2, MGGL-C-053.3, MGGL-C-053.4, MGGL-C-053.5, MGGL-C-053.6, MGGL-C-053.7
**Preconditions:** link-pair with F on the Android app; H named "studio-pc"; a with-media export of five 20 MB videos and `export-three`; chat and media counts on both sides recorded before each case.
**Steps:**
```yaml
- run: offline
  do: [{proxy: cut}, {ui: {on: F, action: "Import", file: export-three}}, {readText: {id: mggl.import.message, within: mggl.import.dialog, save: offline}}, {tapOn: {id: mggl.import.cancel}}]
- run: not_linked
  do: [{config: {on: F, set: {media_link: none}}}, {ui: {on: F, action: "Import", file: export-three}}, {readText: {id: mggl.import.message, save: not_linked}}, {tapOn: {id: mggl.import.open_link_settings}}, {assertVisible: {id: mgen.settings.section}}]
- run: forbidden
  do: [{config: {on: F, set: {media_link: "token without media:generate"}}}, {ui: {on: F, action: "Import", file: export-three}}, {readText: {id: mggl.import.message, save: forbidden}}, {tapOn: {id: mggl.import.cancel}}]
- run: cut_midway
  do: [{ui: {on: F, action: "Import", file: five-videos}}, {wait: {until: "H has registered two of the five"}}, {proxy: cut}, {readText: {id: mggl.import.message, save: midway}}, {tapOn: {id: mggl.import.cancel}}, {proxy: restore}, {wait: {until: "H's queued deletes are applied", timeout: "60 s"}}]
- run: without_media
  do: [{proxy: cut}, {ui: {on: F, action: "Import", file: export-three}}, {tapOn: {id: mggl.import.without_media}}]
- run: retry
  do: [{proxy: cut}, {ui: {on: F, action: "Import", file: export-three}}, {proxy: restore}, {tapOn: {id: mggl.import.retry}}]
```
**Observed:**
- offline: `${string:mggl.import.media_unreachable}` naming "studio-pc", with the three choices; no chat and no media item on F or H (MGGL-C-053.1, vector `mggl_import_refusal/ir-002`).
- not_linked: `${string:mggl.import.media_not_linked}` with `${string:mgen.setup.open_link_settings}`, which opens Settings > Media generation (MGGL-C-053.2, `ir-003`).
- forbidden: `${string:mggl.import.media_forbidden}` naming "studio-pc"; counts unchanged on both sides (MGGL-C-053.3, `ir-004`).
- cut_midway: `${string:mggl.import.media_unreachable}`; no chat on F; after the link returns H holds none of the five (MGGL-C-053.4, `ir-005`).
- without_media: a chat with three `chat.message.media.not_included` placeholders and no media item on either side (MGGL-C-053.5).
- retry: the chat is created with its three items stored on H (MGGL-C-053.6).
- cancel (offline and forbidden runs): no chat and no media item (MGGL-C-053.7).
In every run the import temporary on F is gone at the end, and F's log line names the refusal category without prompt text.

### a11y:mggl-tiles-keyboard
**Criteria:** MGGL-C-060.1, MGGL-C-060.2
**Preconditions:** desktop browser, keyboard only; a video of 4 seconds and two images; screen reader accessibility tree snapshots.
**Steps:**
```yaml
- keyboard: {tabUntilFocused: mggl.tile}
- a11yTree: {snapshot: mggl.grid, save: tree}
- keyboard: {press: ArrowRight}
- keyboard: {press: ArrowRight}
- keyboard: {press: ArrowLeft}
- keyboard: {press: Enter}
- assertVisible: {id: mggl.viewer}
```
**Observed:** every tile is focusable and its accessible name is `${string:mggl.tile.label}` with type, `${string:mggl.mode.*}` mode, prompt and date, plus `${string:mggl.tile.duration}` for the video (MGGL-C-060.1, vector `mggl_tile_label`); arrow keys move focus one tile at a time with one tab stop for the grid, and Enter opens the focused tile in the viewer (MGGL-C-060.2). An automated accessibility scan of the gallery and viewer reports no violations at the project's configured level.

### a11y:mggl-dialog-focus
**Criteria:** MGGL-C-060.3, MGGL-C-060.5, MGGL-C-060.6
**Preconditions:** keyboard only; an item in chat B; for the import dialog, link-pair with the link cut and the app view of F driven by keyboard.
**Steps:**
```yaml
- keyboard: {focus: mggl.viewer.delete, press: Enter}
- keyboard: {press: Tab, times: 6}
- assertFocusWithin: {id: mggl.delete.dialog}
- keyboard: {press: Escape}
- assertFocused: {id: mggl.viewer.delete}
- keyboard: {focus: chat.export.action, press: Enter}
- a11yTree: {snapshot: mggl.export.dialog, save: export_tree}
- keyboard: {focus: mggl.export.include_media, press: Space}
- ui: {on: F, action: "Import", file: export-three, byKeyboard: true}
- liveRegion: {save: import_announcements}
- keyboard: {press: Tab, times: 6}
- assertFocusWithin: {id: mggl.import.dialog}
```
**Observed:** the delete confirmation keeps focus inside through repeated Tab and returns it to the delete control on close (MGGL-C-060.3); every export dialog control, including `${string:mggl.export.include_media}`, has an accessible name and is operated by keyboard, Space toggling the option (MGGL-C-060.5); the import refusal dialog is announced with its message when it opens, keeps focus inside, and each of its three choices is reached by Tab and activated by Enter (MGGL-C-060.6).

### a11y:mggl-announcements
**Criteria:** MGGL-C-060.4
**Preconditions:** live region log on; five items, two of them videos.
**Steps:**
```yaml
- tapOn: {id: mggl.filter.type.videos}
- wait: {seconds: 2}
- tapOn: {id: mggl.tile, nth: 0}
- tapOn: {id: mggl.viewer.delete}
- tapOn: {id: mggl.delete.confirm}
- wait: {seconds: 2}
- tapOn: {id: mggl.filter.type.videos}
```
**Observed:** the filter change produces exactly one polite announcement of `${string:mggl.result_count}` with 2; the deletion exactly one polite `${string:mggl.deleted_announce}` with 1, its `one` form "1 deleted" (vector `mggl_count_text/pc-017`); re-selecting the already-selected filter produces none (only on change).

### flow:mggl-strings-from-keys
**Criteria:** MGGL-C-061.1
**Preconditions:** the browser driver's string-key marker locale (every `mggl.` and `mgen.` string rendered inside markers), as in the parent's localisation flow; the gallery with items, the viewer, the delete confirmation, the export dialog of a chat with media and the import refusal dialog of link-pair.
**Steps:**
```yaml
- forEach: {surface: [mggl.screen, mggl.viewer, mggl.delete.dialog, mggl.export.dialog, mggl.import.dialog]}
  do:
    - collectText: {within: $surface, save: "text_$surface"}
```
**Observed:** every collected text is inside markers apart from values filled into placeholders (counts, sizes, dates, durations, prompts, chat titles, machine and device names); any unmarked word fails and is listed with its test ID. A control run with one string hard-coded by the harness is reported as a failure.

### flow:mggl-type-word
**Criteria:** MGGL-C-061.3
**Preconditions:** the browser driver's string-key marker locale as in flow:mggl-strings-from-keys, then en-US as the control; chat V with one video v1 (4 s) and one image i1; a text-only export of chat V made with the option off, imported as chat V2 so each item becomes a `${string:mggl.import.not_included}` placeholder.
**Steps:**
```yaml
- forEach: {locale: [markers, en-US]}
  do:
    - browser: {locale: $locale}
    - ui: {open: "/workspace/media"}
    - a11yTree: {snapshot: "tile v1", save: "video_label_$locale"}
    - a11yTree: {snapshot: "tile i1", save: "image_label_$locale"}
    - tapOn: {id: mggl.tile, within: "tile v1"}
    - tapOn: {id: mggl.viewer.delete}
    - readText: {id: mggl.delete.title, save: "video_title_$locale"}
    - tapOn: {id: mggl.delete.cancel}
    - tapOn: {id: mggl.tile, within: "tile i1"}
    - tapOn: {id: mggl.viewer.delete}
    - readText: {id: mggl.delete.title, save: "image_title_$locale"}
    - tapOn: {id: mggl.delete.cancel}
    - ui: {on: "chat V2"}
    - readList: {id: chat.message.media.not_included, field: text, save: "placeholders_$locale"}
```
**Observed:** in the marker locale the `{type}` position of the video tile's accessible name, the video's delete title and the video's placeholder each holds the marker of `mggl.type.video`, and of `mggl.type.image` for the image's three (vector `mggl_type_word/ty-001` to `ty-006`, `mggl_tile_label`, `mggl_delete_confirm/dc-007`); no `{type}` position holds an unmarked word. In en-US they read "video" and "image", the English text of those keys (control, so a hard-coded word in another locale is caught only by the marker run). Negative: the image's three never show the video word.

### flow:mggl-locale-sizes
**Criteria:** MGGL-C-061.2
**Preconditions:** browser locale de-DE; media store with three items totalling 1,500,000 bytes, so the size has a fractional part.
**Steps:**
```yaml
- browser: {locale: de-DE}
- readText: {id: mggl.storage, save: de}
- browser: {locale: en-US}
- readText: {id: mggl.storage, save: en}
```
**Observed:** `de` shows the size with a comma decimal separator and no period, and the count in de-DE number format; `en` uses a period (control, so the check can fail).

### flow:mggl-count-forms
**Criteria:** MGGL-C-062.1, MGGL-C-062.2, MGGL-C-062.3, MGGL-C-062.4, MGGL-C-062.5, MGGL-C-062.6
**Preconditions:** desktop browser, locale en-US; live region log on; empty media store; chat A "Fox studies" and chat B "Trip ideas"; `video-1s.mp4`, a 1280 × 720 video one second long made by the manifest's thumbnail-video command with `d=1`; the committed fixture `import-text-entry.turbollm-chat.zip` (one of its three media entries is left out, MGGL-C-042.5); a link-pair whose media host H is named "studio-pc".
**Steps:**
```yaml
- seed: {chat: A, items: [a1 image]}
- ui: {open: "/workspace/media"}
- readText: {id: mggl.storage, save: storage_one}
- seed: {chat: B, items: [b1 video "video-1s.mp4"]}
- readText: {id: mggl.storage, save: storage_two}
- readText: {id: mggl.tile.duration, within: "tile b1", save: duration_one}
- a11yTree: {snapshot: "tile b1", save: label_one}
- tapOn: {id: mggl.filter.type.images}
- readText: {id: mggl.result_count, save: result_one}
- liveRegion: {save: announced_one}
- ui: {on: "chat A", tapOn: chat.export.action}
- readText: {id: mggl.export.include_media_detail, save: detail_one}
- keyboard: {press: Escape}
- ui: {action: "Import", file: "import-text-entry.turbollm-chat.zip"}
- readText: {id: mggl.import.result, save: skipped_one}
- seed: {forwarded_from: F, items: [f1 image]}
- ui: {on: F, open: "/workspace/media"}
- readText: {id: mggl.storage, on: F, save: remote_one}
```
**Observed:** each text equals the reference's English form for its number (vector `mggl_count_text`): `storage_one` is the `one` form of `${string:mggl.storage}` ending "used by 1 item" and `storage_two` its `other` form "used by 2 items" (MGGL-C-062.1, `pc-001`, `pc-002`); `result_one` reads "1 item" and `announced_one` holds exactly one polite announcement with the same text (MGGL-C-062.2, `pc-003`); `detail_one` reads "1 file, about …" with a1's locale-formatted size (MGGL-C-062.3, `pc-007`); `skipped_one` reads "1 media file could not be imported and was left out." (MGGL-C-062.4, `pc-009`); `duration_one` reads "1 second", and `label_one` holds the same words (MGGL-C-062.5, `pc-011`); `remote_one` reads "… stored on studio-pc (1 item)" (MGGL-C-062.6, `pc-013`). Negative: no collected text or announcement contains "1 items", "1 files", "1 seconds" or "1 media files"; with two of each the `other` forms are shown (`pc-002`, `pc-005`, `pc-008`, `pc-010`, `pc-012`, `pc-014`). Boundary: a filter with no match reads "0 items" in English (`pc-004`), and 1,000 keeps the locale's grouping (`pc-006`).

### inspect:mggl-plural-lookup
**Criteria:** none of its own; checks MGGL-C-109's plural rule for MGGL-C-062 alongside flow:mggl-count-forms.
**Procedure:** in the built web UI, list every place a `mggl.` string with a `{count}` or `{seconds}` placeholder is turned into text, for the screen and for the live region. Run the gallery once in the plural probe locale (Harness), whose plural rules are pl-PL's (`one`, `few`, `many`, `other`), with 1, 2, 5 and 22 items, reading the storage figure and the result count of a filter matching all of them.
**Observed:** every such string goes through one lookup that picks the form by the locale's plural category of the number, and the same lookup serves visible text and announcements; in the probe run the texts show categories one, few, many and few for 1, 2, 5 and 22 (Polish rules), proving the category comes from the locale, not from "is it 1"; no code builds a count word by appending a suffix. A suffix built in code, or a category taken from `count === 1`, fails.

### flow:mggl-header-count-once
**Criteria:** MGGL-C-063.1, MGGL-C-063.2, MGGL-C-063.3, MGGL-C-063.4
**Preconditions:** layout matrix, cell 1440 light (the rule does not depend on width; the 390 dark cell repeats the first two steps as a control); live region log on; one image a1 in chat A.
**Steps:**
```yaml
- ui: {open: "/workspace/media"}
- collectText: {within: mggl.screen, save: one_unfiltered}
- assertNotVisible: {id: mggl.result_count}
- seed: {chat: A, items: [a2 image, a3 video]}
- tapOn: {id: mggl.filter.type.images}
- readText: {id: mggl.result_count, save: filtered}
- readText: {id: mggl.storage, save: storage_filtered}
- tapOn: {id: mggl.filter.type.all}
- liveRegion: {save: cleared_announcements}
- assertNotVisible: {id: mggl.result_count}
- tapOn: {id: mggl.select}
- tapOn: {id: mggl.tile, nth: [0, 1, 2]}
- readText: {id: mggl.selection_count, save: selected}
- collectText: {within: mggl.screen, save: selecting}
```
**Observed:** `one_unfiltered` holds exactly one text that gives a number of items, the `${string:mggl.storage}` figure with 1, and no `${string:mggl.result_count}` (MGGL-C-063.1, vector `mggl_header_counts/hc-001`); filtered to images, `filtered` reads `${string:mggl.result_count}` with 2 beside the filters (its box on the filter row, `mggl.filter.type`'s row) while `storage_filtered` still counts 3 (MGGL-C-063.2, `hc-002`); after clearing, no result count is on screen and `cleared_announcements` holds exactly one polite announcement of `${string:mggl.result_count}` with 3 (MGGL-C-063.3, `hc-003`); `selected` reads `${string:mggl.selected_count}` with 3 ("3 selected", `mggl_count_text/pc-015`) and `selecting` holds no other item count than the storage figure, so no "3 items" appears for the selection (MGGL-C-063.4, `hc-004`). Negative: a chat filter alone shows the result count (`hc-005`); a filter and a selection show one of each (`hc-006`). Boundary: a filter matching nothing shows its count of 0 with `${string:mggl.no_match}` (`hc-007`).

### flow:mggl-chat-filter-look
**Criteria:** MGGL-C-064.1, MGGL-C-064.2, MGGL-C-064.3, MGGL-C-064.5
**Preconditions:** layout matrix, all six cells; chats A "Fox studies", B "Trip ideas" and L whose title is 120 characters ("Long " followed by 115 letters), each with one item; a tile menu opened once in each theme as the reference themed list.
**Steps:**
```yaml
- forEach: {cell: [1440-light, 1440-dark, 820-light, 820-dark, 390-light, 390-dark]}
  do:
    - browser: {cell: $cell}
    - ui: {open: "/workspace/media"}
    - readStyle: {id: mggl.filter.chat, save: "chat_style_$cell"}
    - readStyle: {id: mggl.filter.type, save: "type_style_$cell"}
    - readLayout: {id: mggl.filter.chat, save: "chat_box_$cell"}
    - readLayout: {id: mggl.filter.type, save: "type_box_$cell"}
    - tapOn: {id: mggl.tile.menu, nth: 0}
    - readStyle: {id: mggl.tile.menu.list, save: "menu_style_$cell"}
    - keyboard: {press: Escape}
    - tapOn: {id: mggl.filter.chat}
    - tapOn: {id: mggl.filter.chat.option, text: "Trip ideas"}
    - tapOn: {id: mggl.filter.chat}
    - readStyle: {id: mggl.filter.chat.list, save: "list_style_$cell"}
    - a11yTree: {snapshot: mggl.filter.chat.list, save: "list_tree_$cell"}
    - readTextFit: {id: mggl.filter.chat.option, text: "$L.title", save: "long_in_list_$cell"}
    - tapOn: {id: mggl.filter.chat.option, text: "$L.title"}
    - readTextFit: {id: mggl.filter.chat, save: "long_closed_$cell"}
    - capture: {id: mggl.filter.chat, save: "closed_$cell"}
```
**Observed:** in every cell the chat filter's border colour, background colour, text colour and corner radius equal the type control's, and its computed appearance is not the platform's native select (MGGL-C-064.1); its height equals the type control's and their vertical centres differ by at most 1 px (MGGL-C-064.2); the open list's background and text colour equal those of the tile menu's list in the same theme, and the chosen chat "Trip ideas" is marked as selected in `list_tree` (MGGL-C-064.3); with chat L chosen, `long_closed` shows the title cut with an ellipsis inside the control's box, and `long_in_list` shows the whole title (MGGL-C-064.5). Negative: the dark cells' filter colours differ from the light cells' (a filter that ignores the theme fails), and a native select drawn by the platform fails MGGL-C-064.1 even where its colours happen to match. The capture is kept as evidence; no pixel golden is compared, since the theme's colours are the app's, not this spec's.

### a11y:mggl-chat-filter-keyboard
**Criteria:** MGGL-C-064.4
**Preconditions:** desktop browser at 1440 light, keyboard only; accessibility tree snapshots; items a1 in "Fox studies", b1 and b2 in "Trip ideas".
**Steps:**
```yaml
- keyboard: {tabUntilFocused: mggl.filter.chat}
- a11yTree: {snapshot: mggl.filter.chat, save: closed}
- keyboard: {press: Enter}
- assertVisible: {id: mggl.filter.chat.list}
- keyboard: {press: ArrowDown, times: 2}
- keyboard: {press: Enter}
- assertNotVisible: {id: mggl.filter.chat.list}
- assertFocused: {id: mggl.filter.chat}
- a11yTree: {snapshot: mggl.filter.chat, save: chosen}
- readList: {id: mggl.tile, field: media_id, save: listed}
```
**Observed:** `closed` names the control `${string:mggl.filter.chat}` with the value `${string:mggl.filter.chat_all}`; Enter opens the list, arrow keys move through the chats in the order of MGGL-C-002 and Enter chooses one, after which the list closes and focus stays on the control (MGGL-C-064.4); `chosen` reads the chosen chat's title as the value, and `listed` holds only that chat's items, as MGGL-C-002.2 says. Negative: Escape in the open list closes it without changing the filter. An automated accessibility scan of the open list reports no violations at the project's configured level.

### golden:mggl-contained-picture
**Fixture:** `goldens/band-1024x1024.png`, `band-2048x1024.png`, `band-768x1344.png`, and the video made from `band-1280x720.png` by the command in `goldens/SOURCE.json`, each registered by the gallery seeder as an item of chat A; light and dark theme; layout matrix.
**Generator:** `python3 -B tools/reference/mggl_golden.py` writes the band items, `<item>.expected.png` (the same drawing at longest side 128), `<item>.bounds.json` (item size, band colours, edge mask) and `SOURCE.json`; `--check` fails on drift.
**Observed:** in a capture of a tile's `mggl.tile.picture` or of the viewer's `mggl.viewer.media`, the drawn picture is the bounding box of pixels within ΔE00 10 of the four band colours; that box, resized to the expected picture's size, passes the golden's non-text colour check (mean ΔE00 ≤ 1.5 and at most 0.5 % of pixels above ΔE00 5) outside the 2 px edge mask; each of the four band colours is present along its own edge. A cropped picture loses at least one band and fails; a stretched one fails the aspect check of vector `mggl_fit_judge`. The area outside the box is the theme's and is not compared.

### flow:mggl-tile-shape
**Criteria:** MGGL-C-065.1, MGGL-C-065.2, MGGL-C-065.3
**Preconditions:** layout matrix, all six cells; the four band items of golden:mggl-contained-picture in chat A (newest first: the video, 768 × 1344, 2048 × 1024, 1024 × 1024); thumbnails made.
**Steps:**
```yaml
- forEach: {cell: [1440-light, 1440-dark, 820-light, 820-dark, 390-light, 390-dark]}
  do:
    - browser: {cell: $cell}
    - ui: {open: "/workspace/media"}
    - readLayout: {id: mggl.tile.picture, within: mggl.grid, all: true, save: "areas_$cell"}
    - readLayout: {id: mggl.tile.caption, within: mggl.grid, all: true, save: "captions_$cell"}
    - readLayout: {id: mggl.tile.menu, within: mggl.grid, all: true, save: "menus_$cell"}
    - readLayout: {id: mggl.tile.type_mark, within: mggl.grid, all: true, save: "marks_$cell"}
    - capture: {id: mggl.tile.picture, within: mggl.grid, all: true, save: "pictures_$cell"}
```
**Observed:** in every cell all four picture areas have the same width and height within 1 px (one fixed shape); in each capture the drawn picture found as golden:mggl-contained-picture says passes that golden and is judged by vector `mggl_fit_judge` with `surface: tile`: whole, inside its area, and undistorted within 1 px; its box equals vector `mggl_contain_fit` for the measured area within 1 px, so the picture is scaled to fit and centred (MGGL-C-065.1 for the 1024 × 1024 square, `cf-001`, `fj-006`; MGGL-C-065.2 for the 2 to 1 image, the portrait image and the 16 to 9 video, `cf-002` to `cf-004`). Each tile's `mggl.tile.menu` box and its type mark lie inside its `mggl.tile.caption`, which lies wholly below the picture area, so neither overlaps the drawn picture (MGGL-C-065.3, MGGL-C-111). Negative: the shipped cover-fit tile fails (`fj-007`), as does a stretched one (`fj-008`). Boundary: an area of another shape centres the picture with side bars (`cf-005`), and a thumbnail smaller than the area is scaled to fit (`cf-006`); while thumbnails are still loading the tile boxes do not move (the same areas are read before and after the thumbnails decode).

### flow:mggl-tile-menu-contrast
**Criteria:** MGGL-C-065.4
**Preconditions:** layout matrix, cells 1440-light and 1440-dark, then 390-light and 390-dark; `goldens/plain-white-1024.png` and `plain-black-1024.png` registered as items w and k of chat A.
**Steps:**
```yaml
- forEach: {cell: [1440-light, 1440-dark, 390-light, 390-dark]}
  do:
    - browser: {cell: $cell}
    - ui: {open: "/workspace/media"}
    - capture: {id: mggl.tile.menu, within: "tile w", save: "menu_w_$cell"}
    - capture: {id: mggl.tile.menu, within: "tile k", save: "menu_k_$cell"}
```
**Observed:** in each capture the icon's colour is the stroke pixels' median colour and the colour behind it is the median of the button's box outside the icon's strokes; vector `mggl_contrast` gives a ratio of at least 3 to 1 for both items in all four cells (MGGL-C-065.4, `ct-001`, `ct-002`, `ct-004`). Negative: an icon drawn over the picture fails over one of the two items (`ct-005`), and a pale icon fails (`ct-003`). Boundary: `ct-006` (2.96, fails) and `ct-007` (3.03, passes).

### a11y:mggl-tile-menu
**Criteria:** MGGL-C-065.5
**Preconditions:** desktop browser at 1440 light, keyboard only; one item in chat A; net-capture.
**Steps:**
```yaml
- keyboard: {tabUntilFocused: mggl.tile}
- keyboard: {press: Tab}
- assertFocused: {id: mggl.tile.menu}
- a11yTree: {snapshot: mggl.tile.menu, save: button}
- keyboard: {press: Enter}
- a11yTree: {snapshot: mggl.tile.menu.list, save: menu}
- keyboard: {press: Escape}
- assertFocused: {id: mggl.tile.menu}
```
**Observed:** from a focused tile, Tab reaches its menu button, whose accessible name is non-empty and names the action; Enter opens a menu whose items are `${string:mggl.action.download}`, `${string:mggl.action.open_in_chat}` and `${string:mggl.action.delete}` in that set, each operable by keyboard (Enter on Download starts the same download as the viewer's, by net-capture); Escape closes it and returns focus to the button (MGGL-C-065.5). Negative: the button is never reachable only by pointer hover.

### flow:mggl-viewer-labelled-rows
**Criteria:** MGGL-C-066.1, MGGL-C-066.2, MGGL-C-066.3, MGGL-C-066.4, MGGL-C-066.6
**Preconditions:** desktop browser at 1440 light, locale en-US; through comfy-stub jobs: i1, a text to image item in chat B "Trip ideas" (1024 × 1024, seed 42, 20 steps, the default workflow); v1, a text to video item in chat B with negative prompt "blurry" and a 4 second length; through Media register: p1 made through the API with credential R; n1 in chat B registered with no job, so its record has no seed or steps.
**Steps:**
```yaml
- forEach: {item: [i1, v1, p1, n1]}
  do:
    - ui: {open: "/workspace/media/<ID of $item>"}
    - readList: {id: mggl.viewer.row, within: mggl.viewer.details, fields: [label, value], save: "rows_$item"}
    - readLayout: {id: mggl.viewer.label, within: mggl.viewer.details, all: true, save: "labels_$item"}
    - api: {call: media_read, item: $item, save: "record_$item"}
```
**Observed:** each `rows_<item>` equals vector `mggl_viewer_rows` for that record, labels compared as the English text of their keys and values after the locale's formatting, every label drawn (non-zero box, inside the viewer, not clipped) beside its value: i1 has exactly the ten rows `${string:mggl.viewer.type}`, `.mode`, `.prompt`, `.size`, `.seed`, `.steps`, `.workflow`, `.chat` ("Trip ideas"), `.created` and `.file_size` (MGGL-C-066.1, `vr-001`); its size row is labelled "Size" with value "1024 × 1024" in the locale's number format, and no row of any item reads "Aspect ratio or size" (MGGL-C-066.2, `vr-002`); v1 adds `${string:mggl.viewer.length}` and `${string:mggl.viewer.negative_prompt}` rows (MGGL-C-066.3, `vr-003`); p1 shows `${string:mggl.origin.api}` on a row labelled `${string:mggl.viewer.origin}` and has no `${string:mggl.viewer.chat}` row (MGGL-C-066.4, `vr-004`); n1 has no seed or steps row and no row whose label or value is empty (MGGL-C-066.6, `vr-006`). Negative: a forwarded item seen on the media host shows `${string:mggl.origin.forwarded}` with the device on the Source row (`vr-005`); a record with no width and height has no Size row (`vr-007`).

### a11y:mggl-viewer-rows
**Criteria:** MGGL-C-066.5
**Preconditions:** the viewer of i1 and of p1 as in flow:mggl-viewer-labelled-rows; screen reader accessibility tree snapshots.
**Steps:**
```yaml
- ui: {open: "/workspace/media/<ID of i1>"}
- a11yTree: {snapshot: mggl.viewer.details, save: tree_i1}
- ui: {open: "/workspace/media/<ID of p1>"}
- a11yTree: {snapshot: mggl.viewer.details, save: tree_p1}
```
**Observed:** each details row is exposed as a label and value pair (a description list term and its definition, or an element named by its label), read in order as the label's text then its value, for every row of vector `vr-001` and `vr-004` (MGGL-C-066.5); no row is read as a value alone. An automated accessibility scan of the viewer reports no violations at the project's configured level.

### flow:mggl-viewer-fit
**Criteria:** MGGL-C-067.1, MGGL-C-067.2, MGGL-C-067.3
**Preconditions:** layout matrix: 1440 × 900 light and dark for MGGL-C-067.1 and .2, every cell for .3; the band items of golden:mggl-contained-picture (1024 × 1024, 1280 × 720 video, 768 × 1344, 2048 × 1024) in chat A.
**Steps:**
```yaml
- forEach: {cell: [1440-light, 1440-dark, 820-light, 820-dark, 390-light, 390-dark]}
  do:
    - browser: {cell: $cell}
    - forEach: {item: [band-1024x1024, band-1280x720, band-768x1344, band-2048x1024]}
      do:
        - ui: {open: "/workspace/media/<ID of $item>"}
        - wait: {until: "the media is decoded, or the video's first frame is shown paused"}
        - readLayout: {id: mggl.viewer.media, save: "area_$cell_$item"}
        - capture: {id: mggl.viewer.media, save: "drawn_$cell_$item"}
```
**Observed:** for each capture the drawn item is found as golden:mggl-contained-picture says and passes it; vector `mggl_fit_judge` with `surface: viewer` judges area and drawn box. At 1440 × 900 in both themes the 1024 × 1024 image's media area leaves no bar wider than `value:mggl.viewer.max_bar_px` on any side (MGGL-C-067.1, `fj-001`), and so do the 1280 × 720 video and the 768 × 1344 image (MGGL-C-067.2, `fj-005`). In every cell every item is whole and undistorted (MGGL-C-067.3, `fj-009`). Negative: the shipped full-width black area fails (`fj-002`). Boundary: bars of exactly 8 px pass and 9 px fail (`fj-003`, `fj-004`). The value is read from the spec's Values table, never from this method.

### flow:mggl-web-addresses
**Criteria:** MGGL-W-001.1, MGGL-W-001.2, MGGL-W-001.3
**Preconditions:** desktop browser; 300 items; item d deleted earlier.
**Steps:**
```yaml
- ui: {open: "/workspace/media", newTab: true}
- assertVisible: {id: mggl.screen}
- assertSelected: {id: mggl.nav.entry, text: "${string:mggl.title}"}
- ui: {open: "/workspace/media/<ID of the 3rd item>", newTab: true}
- assertVisible: {id: mggl.viewer}
- ui: {open: "/workspace/media/<ID of d>"}
- assertVisible: {id: mggl.viewer.deleted, text: "${string:mgen.media.deleted}"}
- ui: {open: "/workspace/media"}
- scroll: {id: mggl.grid, to: "the 150th tile"}
- tapOn: {id: mggl.tile, nth: 150}
- browser: back
- assertInViewport: {id: mggl.tile, nth: 150}
```
**Observed:** a new tab on the gallery address shows the gallery with `${string:mggl.title}` marked in the workspace mode switcher (MGGL-W-001.1); the viewer address shows that item, and a deleted item's address shows `${string:mgen.media.deleted}` (MGGL-W-001.2); back from the viewer returns to the grid with the opened tile in view (MGGL-W-001.3). Negative: an unknown media ID shows the deleted or not-found state, never another item.

### flow:mggl-web-mode-row
**Criteria:** MGGL-W-001.6, MGGL-W-001.7, MGGL-W-001.8, MGGL-W-001.9
**Preconditions:** layout matrix; Code enabled, Routines off; five layouts, each in light and dark: (a) 1440 with the sidebar at its narrowest, (b) 1440 at its widest, (c) 820 at its narrowest, (d) 820 at its widest, (e) 390 with the drawer open; two daemon states, each set before its runs: (1) no text classification model, (2) a text classification model in the library, not loaded.
**Steps:**
```yaml
- forEach: {state: [no_classifier, classifier_in_library]}
  do:
    - forEach: {layout: [a, b, c, d, e], theme: [light, dark]}
      do:
        - browser: {cell: "$layout-$theme"}
        - ui: {open: "/workspace/chat"}
        - readLayout: {id: workspace.mode.control, save: "control_$state_$layout_$theme"}
        - readLayout: {id: workspace.mode.row, within: workspace.mode.control, all: true, save: "rows_$state_$layout_$theme"}
        - readLayout: {id: workspace.mode.chat, save: "chat_$state_$layout_$theme"}
        - readLayout: {id: workspace.mode.code, save: "code_$state_$layout_$theme"}
        - readLayout: {id: mggl.nav.entry, save: "media_$state_$layout_$theme"}
        - readTextFit: {id: workspace.mode.chat, save: "chat_fit_$state_$layout_$theme"}
        - readTextFit: {id: workspace.mode.code, save: "code_fit_$state_$layout_$theme"}
        - readTextFit: {id: mggl.nav.entry, save: "media_fit_$state_$layout_$theme"}
        - a11yTree: {snapshot: workspace.mode.control, save: "tree_$state_$layout_$theme"}
        - readLayout: {id: workspace.mode.text_classification, save: "text_class_$state_$layout_$theme"}
```
**Observed:** in every layout and theme, the Chat, Code and Media segments lie in the same row of the control (their top and bottom edges within 1 px of each other, inside one `workspace.mode.row`), in that order from left to right (MGGL-W-001.6, vector `mggl_mode_row/mr-001` to `mr-004`); their widths are equal within 1 px and together span the row (MGGL-W-001.7); each shows its icon and its whole label, the label's text drawn without ellipsis or clipping and equal to its accessible name, Media's reading `${string:mggl.title}` (MGGL-W-001.8). In state 1 the control has that one row only; in state 2 `workspace.mode.text_classification` is a second row whose top is at the first row's bottom and whose width equals the control's inner width within 1 px (MGGL-W-001.9, `mr-005`). Negative: the shipped layout, with Media as a full-width row of its own, fails MGGL-W-001.6 in every layout. Boundary: with Routines turned on at the narrowest layout the row may show icons only, and then every segment does, each with its label as accessible name and tooltip (`mr-007`, `mr-008`, `mr-010`); this run is reported but proves no criterion of its own.

### flow:mggl-web-mode-control
**Criteria:** MGGL-W-001.5
**Preconditions:** desktop browser at 1440 light, sidebar expanded at its default width; Code enabled; a Jev model loaded so it has taken the workspace over (the existing status reports it); a chat C with an ID recorded; one media item.
**Steps:**
```yaml
- ui: {open: "/workspace/chat"}
- readLayout: {id: workspace.mode.row, within: workspace.mode.control, all: true, save: rows}
- assertNotVisible: {id: mggl.nav.entry}
- ui: {open: "/workspace/chat/<ID of C>", newTab: true}
- readUrl: {save: chat_landing}
- ui: {open: "/workspace/media", newTab: true}
- readUrl: {save: media_landing}
- assertVisible: {id: textclass.screen}
- ui: {open: "/workspace/media/<ID of the item>", newTab: true}
- readUrl: {save: viewer_landing}
```
**Observed:** `rows` holds only the text classification row and no Media entry (vector `mggl_mode_row/mr-006`); `media_landing` and `viewer_landing` equal `chat_landing`, the text classification address, and each shows the takeover notice as the chat address does (MGGL-W-001.5). Control: after the Jev model is unloaded, Media is back in the one row of flow:mggl-web-mode-row and `/workspace/media` opens the gallery.

### flow:mggl-web-list-toolbar
**Criteria:** MGGL-W-005.1, MGGL-W-005.2, MGGL-W-005.3, MGGL-W-005.4
**Preconditions:** layout matrix; layouts (a) to (e) of flow:mggl-web-mode-row, each in light and dark; one chat in the list; the import picker observed through the browser driver's file chooser hook.
**Steps:**
```yaml
- forEach: {layout: [a, b, c, d, e], theme: [light, dark]}
  do:
    - browser: {cell: "$layout-$theme"}
    - forEach: {mode: ["/workspace/chat", "/workspace/media"]}
      do:
        - ui: {open: $mode}
        - readLayout: {id: chat.sidebar.toolbar, save: "toolbar_$layout_$theme_$mode"}
        - readLayout: {id: chat.sidebar.search, save: "search_$layout_$theme_$mode"}
        - readTextFit: {id: chat.sidebar.search, placeholder: true, save: "placeholder_$layout_$theme_$mode"}
        - readLayout: {id: chat.sidebar.collapse, save: "collapse_$layout_$theme_$mode"}
        - readLayout: {id: chat.sidebar.new, save: "new_$layout_$theme_$mode"}
        - readLayout: {id: chat.sidebar.new_folder, save: "folder_$layout_$theme_$mode"}
        - readLayout: {id: chat.import.action, save: "import_$layout_$theme_$mode"}
        - readLayout: {id: mggl.sidebar.more, save: "more_$layout_$theme_$mode"}
- browser: {cell: "a-light"}
- ui: {open: "/workspace/media"}
- tapOn: {id: mggl.sidebar.more}
- readList: {id: mggl.sidebar.more.menu, field: text, save: more_items}
- tapOn: {id: chat.import.action, within: mggl.sidebar.more.menu}
- assertFileChooser: {accept: ".turbollm-chat.json,.turbollm-chat.zip"}
```
**Observed:** in every layout, theme and mode the search field's placeholder is drawn whole (MGGL-W-005.1); at the same layout the field's left edge and width in Chat equal those in Media within 1 px (MGGL-W-005.2); every toolbar control present in Chat is present in Media with the same box within 1 px, and the controls run in the order collapse, search, new chat, then new folder and import or `${string:mggl.sidebar.more}` (MGGL-W-005.3); the toolbar's split between buttons and `${string:mggl.sidebar.more}` equals vector `mggl_list_toolbar` for the measured toolbar width, button width, gap and the field's measured minimum width (`lt-001` to `lt-004`). At the narrowest layout (a) new folder and import are not beside the field, `more_items` holds them, and choosing import there opens the existing import picker (MGGL-W-005.4, `lt-001`, `lt-002`). Negative: the shipped toolbar at 200 px, a field 32 px wide, cuts its placeholder and fails MGGL-W-005.1. Boundary: one pixel less than every button needs moves both into the menu, and exactly enough keeps them all beside the field (`lt-005`, `lt-006`); a wider minimum moves new chat too (`lt-007`). Every action stays reachable: activating each moved action from the menu does what its button does (new folder shows the folder name field).

### a11y:mggl-sidebar-more
**Criteria:** MGGL-W-005.5
**Preconditions:** desktop browser at 1440 light with the sidebar at its narrowest, keyboard only; accessibility tree snapshots.
**Steps:**
```yaml
- ui: {open: "/workspace/media"}
- keyboard: {tabUntilFocused: mggl.sidebar.more}
- a11yTree: {snapshot: mggl.sidebar.more, save: button}
- keyboard: {press: Enter}
- assertFocusWithin: {id: mggl.sidebar.more.menu}
- keyboard: {press: Tab, times: 4}
- assertFocusWithin: {id: mggl.sidebar.more.menu}
- keyboard: {press: Escape}
- assertFocused: {id: mggl.sidebar.more}
- keyboard: {press: Space}
- keyboard: {press: ArrowDown}
- keyboard: {press: Enter}
```
**Observed:** the button's accessible name is `${string:mggl.sidebar.more}` and it states that it opens a menu; Enter and Space open it; focus stays inside the menu until it is closed, by Escape or by choosing an item, and then returns to the button (MGGL-W-005.5); arrow keys move between its items and Enter activates one. An automated accessibility scan of the open menu reports no violations at the project's configured level.

### flow:mggl-web-remote-download
**Criteria:** MGGL-W-002.1, MGGL-W-002.3
**Preconditions:** a remote browser on another device over LAN access with a credential holding `media:generate`; one image item; net-capture on the remote browser.
**Steps:**
```yaml
- tapOn: {id: mggl.tile, nth: 0}
- tapOn: {id: mggl.viewer.download}
- waitForDownload: {on: remote, save: saved}
- captureRequests: {save: requests}
- http: {get: "the download address from requests", save: reuse}
- http: {get: "a fresh download address after its lifetime", save: expired}
```
**Observed:** the file is saved on the remote device with the stored file's SHA-256 (MGGL-W-002.1); reusing the address answers not found with no body bytes, and an expired address does the same (MGGL-W-002.3).

### measure:mggl-web-download-page-memory
**Criteria:** MGGL-W-002.2
**Device:** desktop browser on the project's desktop reference machine; memory probe on the page.
**Procedure:** register `video-1gib.mp4` under chat A; download it from the viewer 3 times, sampling the page's memory every 100 ms.
**Reports:** peak page memory growth per run. Pass: under 50 MiB in every run, and the saved file's SHA-256 equals the source's.

### flow:mggl-web-export-download
**Criteria:** MGGL-W-002.4
**Preconditions:** chat B titled "Trip ideas" with two generated items; browser download record.
**Steps:**
```yaml
- ui: {on: "chat B", action: "Export chat", includeMedia: true}
- waitForDownload: {save: saved}
```
**Observed:** the browser's download manager saved one file named by `value:mggl.export.name` ("Trip-ideas-<local date>.turbollm-chat.zip"), and it passes `--inspect` with both items.

### flow:mggl-web-import-picker
**Criteria:** MGGL-W-003.1
**Preconditions:** desktop browser; `fixtures/export-three.turbollm-chat.zip`.
**Steps:**
```yaml
- tapOn: {id: chat.import.action}
- readAttribute: {id: chat.import.input, attribute: accept, save: accept}
- chooseFile: {id: chat.import.input, file: "fixtures/export-three.turbollm-chat.zip"}
- wait: {until: "the imported chat opens"}
```
**Observed:** `accept` admits `.turbollm-chat.json`, `.json` and `.turbollm-chat.zip`; the import completes with three items.

### measure:mggl-web-import-upload
**Criteria:** MGGL-W-003.2
**Device:** desktop browser on the reference machine; memory probe on the page.
**Procedure:** import `import-2gib.turbollm-chat.zip` (gallery fixtures `--large`) 3 times, sampling page memory and reading `mggl.import.progress` every 500 ms.
**Reports:** peak page memory growth and the sequence of percents shown. Pass: growth under 50 MiB, the percent rises through at least five distinct values ending at 100, never decreasing, and the import completes with the video byte-identical.

### flow:mggl-web-multi-select
**Criteria:** MGGL-W-004.1, MGGL-W-004.2
**Preconditions:** desktop browser; eight items; the keyboard modifier is Ctrl, and Cmd on macOS.
**Steps:**
```yaml
- click: {id: mggl.tile, nth: [0, 2, 4], modifier: ctrl}
- keyboard: {press: Delete}
- readText: {id: mggl.delete.title, within: mggl.delete.dialog, save: ctrl_title}
- tapOn: {id: mggl.delete.cancel}
- click: {id: mggl.tile, nth: 0}
- click: {id: mggl.tile, nth: 4, modifier: shift}
- readText: {id: mggl.selection_count, save: range}
- tapOn: {id: mggl.select}
- keyboard: {focus: mggl.tile, nth: 6, press: Space}
```
**Observed:** Ctrl-click on three tiles then Delete opens one confirmation with `${string:mggl.delete.title_many}` showing 3 (MGGL-W-004.1); Shift-click from the first to the fifth tile selects five (MGGL-W-004.2, `mggl.tile.selected` on exactly those five, and `range` reads `${string:mggl.selected_count}` with 5); Space after `${string:mggl.action.select}` adds the focused tile.

### flow:mggl-android-save-download
**Criteria:** MGGL-A-001.1, MGGL-A-001.2, MGGL-A-001.3
**Preconditions:** Android 14 device or emulator with the app; link-pair with H reachable; F's chat with p1, a forwarded copy of `output-with-metadata.png`; save probe; system permission dialogs recorded.
**Steps:**
```yaml
- ui: {on: F, open: "/workspace/media"}
- tapOn: {id: mggl.tile, within: "tile p1"}
- tapOn: {id: mggl.viewer.download}
- assertVisible: {id: mggl.android.saved, text: "${string:mggl.android.saved}"}
- saveProbe: {downloads: true, save: downloads}
- tapOn: {id: mggl.android.open, text: "${string:mggl.android.open}"}
```
**Observed:** Downloads holds one file named by `value:mggl.download.name`, not pending, with the SHA-256 of H's file and its text chunks (MGGL-A-001.1); `${string:mggl.android.saved}` shows and `${string:mggl.android.open}` opens the system's app chooser or default viewer for that file (MGGL-A-001.2); no permission dialog was shown (MGGL-A-001.3).

### flow:mggl-android-save-export
**Criteria:** MGGL-A-002.1, MGGL-A-002.2
**Preconditions:** Android 14; link-pair; F's chat with two forwarded items; save probe.
**Steps:**
```yaml
- ui: {on: F, chat: "the chat", action: "Export chat", includeMedia: false}
- assertVisible: {id: mggl.android.saved}
- ui: {on: F, chat: "the chat", action: "Export chat", includeMedia: true}
- assertVisible: {id: mggl.android.saved}
- saveProbe: {downloads: true, save: downloads}
- run: {command: "python3 -B tools/reference/mggl_fixtures.py --inspect <pulled archive>", save: inspected}
```
**Observed:** Downloads holds a `.turbollm-chat.json` text-only export (MGGL-A-002.1) and a file named by `value:mggl.export.name` whose two media entries match H's files by SHA-256 (MGGL-A-002.2).

### flow:mggl-android-legacy-permission
**Criteria:** MGGL-A-003.1, MGGL-A-003.2
**Preconditions:** Android 9 emulator with the app, storage permission not granted; link-pair; F's chat with p1; save probe.
**Steps:**
```yaml
- tapOn: {id: mggl.tile, within: "tile p1"}
- tapOn: {id: mggl.viewer.download}
- systemDialog: {permission: storage, answer: deny}
- readText: {id: mggl.android.message, save: refused}
- saveProbe: {downloads: true, save: after_deny}
- tapOn: {id: mggl.viewer.download}
- systemDialog: {permission: storage, answer: allow}
- saveProbe: {downloads: true, save: after_allow}
- tapOn: {id: mggl.viewer.download}
```
**Observed:** denying shows `${string:mggl.android.permission_needed}` and Downloads holds no new file (MGGL-A-003.1); allowing saves the file byte-identical (MGGL-A-003.2); the third download shows no prompt (asked once).

### flow:mggl-android-interrupted-save
**Criteria:** MGGL-A-004.1, MGGL-A-004.2
**Preconditions:** Android 14; link-pair; F's chat with a forwarded 500 MB video (padded); the proxy throttled to 20 MB/s; save probe.
**Steps:**
```yaml
- run: cut
  do: [{tapOn: {id: mggl.viewer.download}}, {wait: {until: "100 MB received"}}, {proxy: cut}, {readText: {id: mggl.android.message, save: failed}}, {saveProbe: {downloads: true, includePending: true, save: after_cut}}, {proxy: restore}]
- run: background
  do: [{tapOn: {id: mggl.viewer.download}}, {wait: {until: "50 MB received"}}, {device: {press: home}}, {wait: {until: "the save has ended", timeout: "120 s"}}, {device: {open: app}}, {saveProbe: {downloads: true, save: after_background}}]
```
**Observed:** after the cut no file, pending or complete, of the video is in Downloads and `${string:mggl.android.save_failed}` shows (MGGL-A-004.1); in the background run the video is complete in Downloads with the source's SHA-256 when the app returns, and the engine foreground service stayed posted throughout (notification probe) (MGGL-A-004.2). Interruption: force-stopping the app mid-save leaves no visible partial file.

### flow:mggl-android-touch-select
**Criteria:** MGGL-A-006.1, MGGL-A-006.2
**Preconditions:** Android 14; link-pair; F with five forwarded items.
**Steps:**
```yaml
- longPress: {id: mggl.tile, nth: 0}
- tapOn: {id: mggl.tile, nth: [1, 2]}
- tapOn: {id: mggl.delete}
- readText: {id: mggl.delete.title, save: title}
- tapOn: {id: mggl.delete.cancel}
- device: {press: back}
- assertVisible: {id: mggl.screen}
- assertNotVisible: {id: mggl.tile.selected}
```
**Observed:** three tiles are selected and delete asks once with `${string:mggl.delete.title_many}` showing 3 (MGGL-A-006.1); system back clears the selection and the gallery stays open; a second back from the viewer returns to the gallery, and a third leaves it (MGGL-A-006.2).

### flow:mggl-android-import-background
**Criteria:** MGGL-A-007.1, MGGL-A-007.2
**Preconditions:** Android 14; link-pair; a with-media export of 500 MB (five padded videos) on the device; proxy throttled to 10 MB/s; notification probe.
**Steps:**
```yaml
- run: background
  do: [{ui: {on: F, action: "Import", file: "five-videos-500mb"}}, {wait: {until: "the first upload has started"}}, {device: {press: home}}, {wait: {until: "H holds five new items", timeout: "180 s"}}, {device: {open: app}}]
- run: force_stop
  do: [{ui: {on: F, action: "Import", file: "five-videos-500mb"}}, {wait: {until: "H has registered two of the five"}}, {device: {forceStop: app}}, {device: {open: app}}, {wait: {until: "the link is up and H's queued deletes are applied", timeout: "120 s"}}]
```
**Observed:** in the background run the chat exists on F with all five items stored on H, byte-identical, when the app returns, and the outcome is shown (MGGL-A-007.1); after the force stop F holds no imported chat and, once the link is up, H holds none of that import's items (MGGL-A-007.2).

### flow:mggl-android-sidebar-drawer
**Criteria:** MGGL-A-008.1, MGGL-A-008.2
**Preconditions:** Android 14 phone or emulator 390 dp wide (portrait), system font scale 1.0, light and then dark system theme with the app following it; the app view on F of link-pair; the app view's layout read through the WebView's remote inspection by the browser driver, so one CSS pixel equals one dp.
**Steps:**
```yaml
- forEach: {theme: [light, dark]}
  do:
    - device: {theme: $theme, orientation: portrait}
    - forEach: {mode: ["/workspace/chat", "/workspace/media"]}
      do:
        - ui: {on: F, open: $mode}
        - tapOn: {id: chat.sidebar.drawer.open}
        - readLayout: {id: workspace.mode.chat, save: "chat_$theme_$mode"}
        - readLayout: {id: mggl.nav.entry, save: "media_$theme_$mode"}
        - assertNotVisible: {id: workspace.mode.code}
        - readTextFit: {id: workspace.mode.chat, save: "chat_fit_$theme_$mode"}
        - readTextFit: {id: mggl.nav.entry, save: "media_fit_$theme_$mode"}
        - readLayout: {id: chat.sidebar.search, save: "search_$theme_$mode"}
        - readTextFit: {id: chat.sidebar.search, placeholder: true, save: "placeholder_$theme_$mode"}
- device: {orientation: landscape}
- ui: {on: F, open: "/workspace/media"}
- tapOn: {id: chat.sidebar.drawer.open}
- readLayout: {id: mggl.nav.entry, save: media_landscape}
```
**Observed:** in each theme and mode the drawer shows Chat and Media in one row, no Code segment, their widths equal within 1 dp, each with its whole label (MGGL-A-008.1, vector `mggl_mode_row/mr-009`); the search field's placeholder is drawn whole and its left edge and width in Chat equal those in Media within 1 dp (MGGL-A-008.2, `mggl_list_toolbar/lt-008`). Landscape repeats the row with whole labels, as MGGL-A-008 says for either orientation.

### inspect:mggl-log-lines
**Criteria:** none of its own; checks the log lines of MGGL-C-105, MGGL-C-106, MGGL-C-107 and MGGL-C-110 during the runs above.
**Preconditions:** every prompt in the runs of contract:mggl-export-with-media, contract:mggl-import-round-trip, contract:mggl-import-bounds, flow:mggl-delete-one and flow:mggl-phone-import-refusals contains the canary `GALLERY-CANARY-7c2f`.
**Steps:**
```yaml
- logs: {daemon: [H, F], save: lines}
```
**Observed:** each export wrote one line with chat ID, form, item count, byte total and outcome; each import one line with new chat ID, item count, skipped count, byte total and outcome, plus the refusal category on F when refused; each confirmed delete one line with media ID, origin kind and result; no line contains the canary.

### inspect:mggl-thumbnail-cache
**Criteria:** none of its own; checks MGGL-C-102's storage and lifetime of thumbnails.
**Preconditions:** item t made and its thumbnail served; storage probe; orphan grace period shortened through the parent's test setting.
**Steps:**
```yaml
- storageProbe: {list: "thumbnail cache", save: before}
- api: {call: media_delete, item: t}
- http: {get: "t's thumbnail", save: after_delete}
- run: orphan_sweep
- storageProbe: {list: "thumbnail cache", save: after_sweep}
```
**Observed:** `before` holds one file named by t's media ID inside the daemon's private storage; after the delete the thumbnail answers deleted with no image bytes; after the sweep the file is gone with the item's media file.
