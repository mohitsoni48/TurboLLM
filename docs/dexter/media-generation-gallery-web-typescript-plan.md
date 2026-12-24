# Seam plan · media-generation/gallery · web-typescript · contract revision 26

Bound to the approved shared contract revision 26 of media-generation/gallery (`specs/media-generation/gallery/common.md`, `web.md`, `validation/`), target phase implementation. Branch `fix/media-gallery-web-typescript` at `a94cbec1` (the spec revision commit). Android (`android.md`, `MGGL-A-*`, including the new MGGL-A-008) is another target.

This plan covers only what revision 26 added or changed:

- MGGL-C-062.1 to .6 (plural count forms), MGGL-C-063.1 to .4 (count shown once, selection count), MGGL-C-064.1 to .5 (styled chat filter), MGGL-C-065.1 to .5 (tile picture area and caption strip), MGGL-C-066.1 to .6 (labelled viewer rows), MGGL-C-067.1 to .3 (viewer media area fit);
- engineering MGGL-C-109 (its new plural, viewer-row and labelled-control sentences) and MGGL-C-111;
- MGGL-W-001.6 to .9 (one row of equal segments; W-001.4 is retired) and MGGL-W-005.1 to .5 (list toolbar);
- the inspection inspect:mggl-plural-lookup and the golden golden:mggl-contained-picture.

Every other criterion keeps the structure the revision 21 plan described and the code now has. That plan is in git history: `git show fc000b03:docs/dexter/media-generation-gallery-web-typescript-plan.md`.

This is a plan only. No production code or tests were written. What I ran:

- `git merge --ff-only fix/media-gallery-web-typescript` (refused: the worktree started on upstream `origin/main`), then `git reset --keep fix/media-gallery-web-typescript`, HEAD `a94cbec1`, as the brief allows for a worktree with no commits of its own;
- `python3 -B /Users/manish/Documents/dexter/run_dexter.py media-generation/gallery --target web-typescript --full`;
- read-only `git show`, `grep`, `sed` and `cat` over the specs, the reference tools and the code.

No test, lint, type check or browser run was done. `node_modules` is not installed in this worktree.

## 1. Assessment of the area

Revision 26 is web-only. No daemon file changes: no count text, viewer label or layout is built in `turbollm/src/media/gallery/`. The fields the viewer rows need (`width`, `height`, `resolved.seed`, `resolved.steps`, `chat`, `origin_label`) are already in the gallery item answer (`src/contract/media-gallery.ts`).

- **Gallery web code (`turbollm/web/src/media/gallery/`): healthy.** Small components and pure text helpers (`gallery-text.ts`), one string hook (`mggl-strings.ts`). Weak spots this revision touches:
  - count strings are filled with a pre-formatted number (`gallery-text.ts:39, 71, 82, 100`, `GalleryHeader.tsx:39, 44`, `MediaGalleryScreen.tsx:35, 43`, `transfer/ExportDialog.tsx:25, 97`, `transfer/useChatImport.ts:72, 97`), so no lookup can know the number's plural category;
  - the string lookup finds a missing key by comparing the answer with the key, through three chained hooks (`mggl-strings.ts:76-85`, `chat/mgch-strings.ts`, `mgen-strings.ts:115-118`); new entry MGGL-R26-RP-1;
  - suspected bugs SB-1 to SB-5 below.
- **Workspace sidebar code: weak.**
  - `screens/chat/ConversationSidebar.tsx` (1 089 lines, existing RP-26) holds the toolbar inline at `:582-621`, with English literals and mode branches.
  - `components/WorkspaceTwoColumnShell.tsx` copies ChatScreen's sidebar column (existing RP-25, "Each Workspace mode screen builds its own two-column shell").
  - `screens/chat/SidebarResizeHandle.tsx` swallows storage errors and cannot be used by keyboard (new entry MGGL-R26-RP-2).
  - `components/WorkspaceModeTabs.tsx` is small and readable. Its role problem is existing RP-28.
  - New code goes into new files: the toolbar component, the layout functions and the fit hooks. The weak files get wiring and test IDs only.

## 2. Files that change

### New modules (web, pure unless noted)

| Module | Owns | Criteria (vectors) |
|---|---|---|
| `media/gallery/count-text.ts` | `pluralCategory(count, locale)` via `Intl.PluralRules(locale).select`. `pluralForm(template, category)` picks one form from a catalogue value written as the spec writes it: `one: … / other: …`, any of `zero`, `one`, `two`, `few`, `many`, `other`, separated by ` / `. A missing category falls back to `other`. A value with no category prefix serves every category, which keeps the string-key marker catalogue working. `countText(t, key, count, values, locale)`: looks the key up raw, picks the form, then fills `{count}` (or `{seconds}`) with the locale-formatted number and the other values. One function serves visible text and the live region. Never `count === 1`, never a suffix. | C-062, C-109, inspect:mggl-plural-lookup (`mggl_count_text`) |
| `media/gallery/header-counts.ts` | `headerCounts({ total, filters, matching, selected })` gives the storage figure always, `result_count` only while the type is not `all` or a chat is set, and `selected_count` while anything is selected. It mirrors `tools/reference/mggl_header_counts.py`. | C-063, C-111 (`mggl_header_counts`) |
| `media/gallery/viewer-rows.ts` | `viewerRows(item)` gives `{ field, labelKey, value }[]` in the spec's order: type, mode, prompt, negative prompt, size, length (video), seed, steps, workflow, then chat **or** origin, then created and file size. A row without a value is left out. Size is `{ width, height }` or no row. It mirrors `mggl_viewer_rows.py`. `ViewerDetails` formats each value for the locale. | C-066, C-109 (`mggl_viewer_rows`) |
| `media/gallery/viewer-frame.ts` | `viewerFrame(size, maxHeightPx)` gives the media area's width cap (`width × min(1, maxHeight / height)`) and its `aspect-ratio`. The size is the record's `width`/`height`, or the decoded size (`naturalWidth`/`videoWidth`) while the record has none. The column bound stays in CSS (`min(100%, …)`). | C-067, C-111 (judged by `mggl_fit_judge`) |
| `components/mode-row-layout.ts` | `modeRowLayout({ innerWidth, segments, textClassification, labelNeeds })`: equal shares for the work modes plus Media; `labelShown` false for every segment once any label does not fit; text classification is a full-width row below, or alone during a takeover. It mirrors `mggl_mode_row.py`. | W-001.5-.9, C-111 (`mggl_mode_row`) |
| `screens/chat/list-toolbar-layout.ts` | `listToolbarLayout({ innerWidth, gap, buttonWidth, searchMinWidth, buttons })`: the buttons that fit beside a field of the minimum width, and the rest, last first, behind More (the More button takes a slot). It mirrors `mggl_list_toolbar.py`. Code and Routines pass `[collapse, new]`, which never overflows at 200 px, so their toolbar looks as it does today. | W-005.1-.4, C-111 (`mggl_list_toolbar`) |
| `screens/chat/SidebarListToolbar.tsx` (component) | The toolbar taken out of `ConversationSidebar` (R26-R1): collapse, search, new chat, new folder and import, or the `mggl.sidebar.more` menu. Its own `ResizeObserver` measures the toolbar's inner width and the field's minimum width (the placeholder's drawn width plus the field's padding and border, measured once from a hidden copy of the field), then lays out by `listToolbarLayout`. | W-005 |
| `media/gallery/ChatFilterSelect.tsx` (component) | The styled chat filter (section 2.3). | C-064 |

### Existing files

| File | Change | Criteria |
|---|---|---|
| `media/gallery/mggl-strings.ts` | Every count key takes the spec's `one: … / other: …` text: `result_count`, `storage`, `storage_remote`, `tile.duration`, `delete.body_count`, `delete.title_many`, `selected_count` (new), `deleted_announce`, `export.include_media_detail`, `export.too_large`, `import.skipped`, `import.too_large`. New keys: `mggl.viewer.type`, `.mode`, `.prompt`, `.negative_prompt`, `.size`, `.length`, `.seed`, `.steps`, `.workflow`, `.chat`, `.origin`, `.created`, `.file_size`, and `mggl.sidebar.more`. Adds `useMgglCountText()`, which returns `countText` bound to the catalogue in force and `browserLocale()`. | C-061.1, C-062, C-066, W-005 |
| `media/gallery/gallery-text.ts` | `durationText`, `deleteConfirm`, `oneItemBody` and `storageFigure` take numbers and go through `countText`. | C-062.1, .5, .6 |
| `media/gallery/GalleryHeader.tsx` | Renders what `headerCounts` returns. `mggl.result_count` is not in the DOM while unfiltered. `mggl.selection_count` reads `mggl.selected_count`. The type control and the chat filter sit in one non-wrapping pair (`min-w-0`) so they stay on one line at 390 px (C-064.2); the result count follows them on the filter row. | C-063, C-064.2 |
| `media/gallery/GalleryFilters.tsx` | The native `<select>` is replaced by `ChatFilterSelect`. The fieldset and the new trigger share one class constant for height, border, radius, background and text colour (C-111 "sharing the type control's … tokens"), with `appearance-none` set on both. | C-064 |
| `media/gallery/MediaGalleryScreen.tsx` | Announcer texts go through `countText`. The live-region fix for SB-1 lives in `use-gallery-announcer.ts` only if the owner decides to fix it now. | C-062.2, C-063.3 |
| `media/gallery/GalleryTile.tsx` | The tile becomes a picture area (`mggl.tile.picture`, one fixed aspect ratio, see MGGL-R26-SF-4, `bg-panel`) holding `BlurredMedia` and an `<img object-contain h-full w-full>`, plus a caption strip below it (`mggl.tile.caption`, `bg-panel`, `text-muted`) holding the type mark, duration, origin or chat, and the menu button. The gradient overlay at `:100` and `object-cover` at `:85` go. The tile's height no longer depends on the thumbnail, so boxes do not move while thumbnails decode. | C-065.1-.4 |
| `media/gallery/TileMenu.tsx` | The trigger loses `tabIndex={-1}` and `aria-hidden`. It follows the grid's roving tab stop (`tabIndex = isTabStop ? 0 : -1`, so the grid still has one stop per tile), carries an accessible name (string: MGGL-R26-SF-2) and sits in the caption with `text-muted` on `bg-panel`. `mggl.tile.menu.list` goes on `DropdownMenuContent`. The two items without test IDs get `mggl.tile.menu.open_in_chat` and `mggl.tile.menu.delete` (helpers only; not in test-ids.json). Escape returning focus to the trigger is Radix behaviour. | C-065.3-.5 |
| `media/gallery/ViewerDetails.tsx` | A `<dl data-testid="mggl.viewer.details">` with one `<div data-testid="mggl.viewer.row">` per row, also carrying the field's own ID (`mggl.viewer.type`, `.chat`, `.origin`, …). Inside it, `<dt data-testid="mggl.viewer.label">` holds the label and `<dd>` the value, both visible. The chat title moves from the `origin` row to `mggl.viewer.chat`, and `mggl.viewer.origin` keeps only the API or forwarded label. `mgch.panel.*` labels are no longer used. | C-066.1-.6 |
| `media/gallery/ViewerMedia.tsx` | `mggl.viewer.media` moves from the `<img>`/`<video>` to a frame element styled by `viewerFrame`: `width: min(100%, <cap>px)`, `aspect-ratio: w / h`, centred, no `bg-black`, no `w-full`. The media fills the frame. The video's custom controls stay below the frame, outside the media area. The existing test reads the video inside `mggl.viewer.media` (`gallery-viewer.test.tsx:84-86`), so a wrapper keeps it passing. | C-067 |
| `media/gallery/transfer/ExportDialog.tsx`, `transfer/useChatImport.ts` | `include_media_detail`, `too_large` and `skipped` go through `countText`. | C-062.3, .4 |
| `components/WorkspaceModeTabs.tsx` | `useModeRows` puts Media into the work row: `[chat, code?, routines?, media]`, then text classification as its own row; a takeover leaves the text classification row alone, as today. Segments become `flex-1 basis-0 min-w-0` with tighter padding (`px-0.5`, `gap-1`): at the 200 px sidebar each segment is about 58 px (validation's noted risk), and the icon (13 px), the gap and "Media" at 12 px need about 54 px. A `ResizeObserver` on the row measures each label's needed width once and applies `modeRowLayout`. When a label would not fit (Routines on at the narrowest width), every segment shows its icon only, with the label as `aria-label` and `title`. Test IDs (section 4). The collapsed rail is unchanged. | W-001.6-.9 |
| `screens/chat/ConversationSidebar.tsx` | Renders `SidebarListToolbar` in place of the inline toolbar (`:582-621`), passing mode, callbacks and `onImport`. No other change. | W-005 |
| `components/WorkspaceTwoColumnShell.tsx` | Passes `onImport` to the sidebar, so Media's toolbar has the same controls as Chat's (today it has no Import: the shell never passes `onImport`, and `ConversationSidebar.tsx:615` hides the button without it). Hosts the hidden import input and `useChatImport` with `ChatImportFeedback`. **Blocked on MGGL-R26-SF-1** (what Media does after the pick). `chat.sidebar.drawer.open` on the open-drawer button (`:56`). | W-005.3, .4 |
| `screens/chat/SidebarResizeHandle.tsx` | `data-testid="chat.sidebar.resize"` only. | W-001.6, W-005 (layout matrix) |
| `screens/ChatScreen.tsx` | `data-testid="chat.sidebar.drawer.open"` on the "Open conversations" button (`:1577-1585`), and the shared import input component (R26-R2). Nothing else. | layout matrix, W-005.4 |
| `components/ui/dropdown-menu.tsx` | Adds the `DropdownMenuRadioGroup` and `DropdownMenuRadioItem` exports (Radix primitives with the same item styling). Additive. | C-064.3 |

### 2.3 The chat filter

The app's own styled selects are built on the Radix dropdown menu (`components/ReasoningEffortSelect.tsx`, `components/ModelLoadMenu.tsx`). The check compares the open list with the tile menu's list (`DropdownMenuContent`), so using the same primitive makes C-064.3 hold by construction.

- **Trigger** (`mggl.filter.chat`): a `<button>` with the shared filter-control classes and `appearance-none`. It holds the value text (`truncate`, so a long title ends in an ellipsis, C-064.5) and a chevron. It is named by `aria-labelledby` pointing at a visually hidden "Chat" label (`mggl.filter.chat`) and the value span, so it is announced as "Chat, <value>" (C-064.4).
- **List** (`mggl.filter.chat.list`): `DropdownMenuContent` with a `DropdownMenuRadioGroup`. Items are `mggl.filter.chat.all` and `mggl.filter.chat.option`, with whole titles (`whitespace-normal break-words`, width capped). The chosen item has `aria-checked="true"` and a check mark.
- **Keyboard**: Radix opens the list on Enter, Space or ArrowDown, moves with the arrows, chooses with Enter, closes with Escape and returns focus to the trigger.
- **Pointer**: the existing `pickChat` helper (`gallery-filters.test.tsx:33-46`) already supports a menu in a portal.

### 2.4 Toolbar layout numbers

The vector's example (button 28, gap 8, minimum field 68) keeps New chat beside the field at 200 px (inner 176, `lt-001`). Today's field is `pl-7` with the default right padding and border. "Search…" at 12 px is about 42 px wide, so its minimum is about 84 px. That would move New chat into More too (`lt-007`), which W-005.4 still allows, since it only asks that New folder and Import are in the menu. To keep New chat beside the field, the field's left padding tightens to `pl-6` and the right padding to `pr-1.5`, or the gap to 6 px. This is a visual choice inside the check's tolerance, not a spec question. The field's measured minimum is what the flow compares with the vector, so either choice passes if it is measured honestly.

## 3. Entry points the tests drive

All tests run on real screens: the real `App` (Vitest, over the existing gallery daemon in `web/src/test/mggl-app.tsx`), or the real web UI in a real browser against a real daemon. No screen or component exists only for tests.

| Check | Criteria | Seam |
|---|---|---|
| vector tests (Vitest) | C-062, C-063, C-066, W-001.6-.9, W-005.1-.4 | `count-text.ts` against `mggl_count_text` (the English catalogue, `en-US`); `header-counts.ts` against `mggl_header_counts`; `viewer-rows.ts` against `mggl_viewer_rows`; `mode-row-layout.ts` against `mggl_mode_row`; `list-toolbar-layout.ts` against `mggl_list_toolbar`. |
| flow:mggl-count-forms | C-062.1-.6 | Vitest, `openGalleryApp('/workspace/media')`: the storage figure, a filter's result count and the live region (`role="status"` in `MediaGalleryScreen`), the tile duration and label, the Export dialog from the chat screen (`chat.export.action` → `mggl.export.include_media_detail`), the import (`chat.import.input` with `import-text-entry.turbollm-chat.zip` → `mggl.import.result`), and the forwarding scene of `gallery-forwarding.test.tsx` for `storage_remote`. |
| inspect:mggl-plural-lookup | C-109 | Vitest: `MgenStringsProvider` with a probe catalogue whose count values are `one: [key:one {count}] / few: … / many: … / other: …`, and `navigator.language` stubbed to `pl-PL`; 1, 2, 5 and 22 items. A source scan finds every `mggl.` count key and asserts that each goes through `countText`. |
| flow:mggl-header-count-once | C-063.1-.4 | Vitest real app: `mggl.screen` text, `mggl.result_count` absent or present, `mggl.filter.type.*`, `mggl.select`, `mggl.tile` clicks, `mggl.selection_count`, the live region. The 390-dark control cell runs in the browser stack. |
| a11y:mggl-chat-filter-keyboard | C-064.4 | Vitest with `userEvent.keyboard`, and a Playwright run for the accessible-name snapshot and an axe scan (`axe-core` is a dev dependency). |
| flow:mggl-chat-filter-look, flow:mggl-tile-shape, flow:mggl-tile-menu-contrast, flow:mggl-viewer-fit, golden:mggl-contained-picture | C-064.1-.3, .5; C-065.1-.4; C-067 | **Real browser** (jsdom lays nothing out): a new Playwright stack under `web/e2e/mggl/`, built like `web/e2e/msti/test/`. A daemon entry runs `bootMediaDaemon` with the gallery module and the real thumbnail maker. The gallery seeder registers the band items through Media register and makes chats through the conversation routes. Vite is proxied to it. The layout matrix (1440×900, 820×1180, 390×844; light and dark through the app's own theme setting, `PATCH /api/v1/settings { theme }`; reduced motion; device scale 1) runs as Playwright projects. `getComputedStyle`, `boundingBox` and element screenshots provide `readStyle`, `readLayout` and `capture`. `mggl_contain_fit`, `mggl_fit_judge` and `mggl_contrast` are test-side judges, not production code. |
| a11y:mggl-tile-menu | C-065.5 | Vitest real app: Tab from the focused `mggl.tile` to `mggl.tile.menu`, Enter, `mggl.tile.menu.list`, Escape, focus back; Download through the existing saved-link capture (`GalleryApp.savedLinks`). |
| flow:mggl-viewer-labelled-rows, a11y:mggl-viewer-rows | C-066.1-.6 | Vitest real app at `/workspace/media/<id>`: `mggl.viewer.details`, `mggl.viewer.row`, `mggl.viewer.label`; the accessibility tree from `dt`/`dd` roles (`term`, `definition`). The "label drawn" observation (non-zero box) and the axe scan run in the browser stack. |
| flow:mggl-web-mode-row | W-001.6-.9 | Browser stack, layouts (a) to (e): `chat.sidebar.resize` dragged to its stops, `chat.sidebar.drawer.open` at 390; `workspace.mode.control`, `.row`, `.chat`, `.code`, `mggl.nav.entry`, `workspace.mode.text_classification`. State (2) needs a text classification model in the library: the daemon entry adds a library entry the way `workspace-media-mode.test.tsx` `LIBRARY_LAYA` does, through the models scan seam of the test daemon. |
| flow:mggl-web-mode-control | W-001.5 (unchanged criterion, new observation of rows) | Existing Vitest test `workspace-media-mode.test.tsx:128`, plus `workspace.mode.row` reading. |
| flow:mggl-web-list-toolbar, a11y:mggl-sidebar-more | W-005.1-.5 | Browser stack: `chat.sidebar.toolbar`, `.search` (placeholder fit: `scrollWidth` of a measuring copy against the field's content box), `.collapse`, `.new`, `.new_folder`, `chat.import.action`, `mggl.sidebar.more`, `mggl.sidebar.more.menu`; Playwright `filechooser` event for the picker. Radix menu content keeps Tab inside the menu and returns focus on Escape. |

## 4. Test IDs

New in revision 26 (`validation/test-ids.json`):

| ID | Element | File |
|---|---|---|
| `mggl.tile.picture` | the tile's fixed-shape picture area | `GalleryTile.tsx` |
| `mggl.tile.caption` | the strip below it | `GalleryTile.tsx` |
| `mggl.tile.menu.list` | the tile menu's content | `TileMenu.tsx` |
| `mggl.filter.chat.list` | the chat filter's open list | `ChatFilterSelect.tsx` |
| `mggl.viewer.details` | the `<dl>` | `ViewerDetails.tsx` |
| `mggl.viewer.row` | each row (`div` in the `dl`) | `ViewerDetails.tsx` |
| `mggl.viewer.label` | each row's `dt` | `ViewerDetails.tsx` |
| `mggl.viewer.chat` | the chat row (was part of `mggl.viewer.origin`) | `ViewerDetails.tsx` |
| `mggl.sidebar.more`, `mggl.sidebar.more.menu` | the More actions button and its menu | `SidebarListToolbar.tsx` |
| `workspace.mode.code` | the Code segment | `WorkspaceModeTabs.tsx` |
| `chat.sidebar.toolbar`, `.collapse`, `.search`, `.new`, `.new_folder` | the list toolbar and its controls | `SidebarListToolbar.tsx` |
| `chat.sidebar.resize` | the resize handle | `SidebarResizeHandle.tsx` |
| `chat.sidebar.drawer.open` | the open-drawer button, in Chat and in Media | `ChatScreen.tsx`, `WorkspaceTwoColumnShell.tsx` |

IDs listed since revision 19 but not on any element today, added now because the new flows read them: `mggl.nav.entry` (the Media segment), `workspace.mode.row` (each row), `workspace.mode.chat`, `workspace.mode.text_classification`. `chat.import.action` also goes on the Import item inside `mggl.sidebar.more.menu`, as the check selects it there.

`mggl.viewer.media` stays the viewer's media area, now on the frame element. `mggl.tile.thumb` stays on the `<img>`.

## 5. Refactors this plan depends on (proposals)

- **R26-R1. Extract the list toolbar** from `ConversationSidebar.tsx:582-621` into `SidebarListToolbar.tsx`, with the same props the inline code reads: mode, `onToggle`, `onNew`, `onImport`, the new-folder starter, the search ref and its value. This is a small in-scope extraction. Safety net: the existing ConversationSidebar suites and `components/workspace-mode-characterisation.test.tsx`, unchanged and passing before and after. The extraction also keeps the new code out of a file with 16 recorded findings (RP-26).
- **R26-R2. One import input.** A `ChatImportInput` component (the hidden `<input type="file" accept=".turbollm-chat.json,.json,.turbollm-chat.zip">` with `chat.import.input`) used by `ChatScreen.tsx:1770-1777` and by the shell, so the accept list is not copied. Safety net: `transfer/chat-import*.test.tsx`, `errs-chat-import*.test.tsx`. **Depends on MGGL-R26-SF-1** for the shell half.
- **R26-R3. Count strings take numbers.** Every caller listed in section 1 passes the number, not a formatted string. This is a mechanical change inside gallery code. Safety net: the gallery strings, filters, delete, storage and transfer suites (their English expectations change only where the one form now applies).

No refactor of `ChatScreen` or `WorkspaceTwoColumnShell` beyond the lines above. Moving ChatScreen onto the shell is existing RP-25 (two-column shell) and is not needed here: both read the same `tllm-sidebar-w` width and render the same `ConversationSidebar`, so the toolbar boxes match at the same width (W-005.2, .3).

## 6. Existing tests that revision 26 contradicts (for the test author)

These are read-only for me. Each asserts behaviour the new criteria replace:

- `components/WorkspaceModeTabs.test.tsx:75-83` asserts `flex-auto` and not `flex-1` (W-001.7 needs equal shares).
- `media/gallery/workspace-media-mode.test.tsx:99-126`: the three MGGL-W-001.4 tests (Media as a full-width row), retired at revision 26.
- `media/gallery/gallery-open-in-chat.test.tsx:144, 153` reads the chat title from `mggl.viewer.origin` (now `mggl.viewer.chat`, C-066.4).
- `media/gallery/gallery-live.test.tsx:87-95`, `gallery-filters.test.tsx:81, 141-144` and `gallery-a11y.test.tsx:159-175` read `mggl.result_count`. They need checking for unfiltered reads, which C-063.1 removes.
- `test/mggl-spec.ts` `galleryText`, `gallery-strings.test.tsx`: the spec's count strings now hold `one: … / other: …`, so the helper must pick a form.
- `gallery-filters.test.tsx` `isSelected` (`:48`): must also accept `aria-checked` for a menu radio item.

## 7. Open questions written to SPEC-FEEDBACK.md

- **MGGL-R26-SF-1**: what Media does after the user picks a file from its Import. Blocks the shell's import wiring (W-005.3 parity, and W-005.4 after the picker opens).
- **MGGL-R26-SF-2**: the string that names the tile menu button (C-065.5).
- **MGGL-R26-SF-3**: the visible text of the items in the More actions menu (W-005.4).
- **MGGL-R26-SF-4**: the picture area's shape (C-065).
- **MGGL-R26-SF-5**: checks.md's feasibility note says the Media and Chat toolbars already hold the same controls. Media has no Import today (informational).

## 8. Shared files and the parallel chat branch

`fix/media-chat-web-typescript` (plan at `dcf5617b`) changes `MessageBubble.tsx`, `media/chat/*`, `mgch-strings.ts` and daemon chat files. This plan touches none of them.

Shared files this plan does change:

- `components/WorkspaceModeTabs.tsx`: its row layout is owned by this feature (`web.md`, Owns); it is also used by `screens/jev/JevPlaygroundScreen.tsx`.
- `screens/chat/ConversationSidebar.tsx`, `screens/chat/SidebarResizeHandle.tsx`, `screens/ChatScreen.tsx`: chat-list code, wiring and test IDs only.
- `components/ui/dropdown-menu.tsx`: additive exports.
- `SPEC-FEEDBACK.md` and `REFACTOR-PROPOSALS.md`: both branches append at the end, so the merge needs both blocks kept.

The chat branch adds `media/chat/result-frame.ts`, and this plan adds `media/gallery/viewer-frame.ts` with the same fit rule. MGGL-R26-RP-3 proposes one shared function once both are merged; neither branch can import the other's now.

## Suspected bugs

Sweep of the code this revision touches: the header and announcer, filters, tile, tile menu, thumbnail hook, grid keys, viewer details and media, mode control, sidebar toolbar, two-column shell, resize handle. Each entry is behaviour I believe is wrong today. None is fixed by this plan; the owner decides each.

### SB-1: A filter change or delete that produces the same announcement text as the last one is not announced

- **Location:** `turbollm/web/src/media/gallery/use-gallery-announcer.ts:19-27`; live region at `MediaGalleryScreen.tsx:71-73`.
- **What it does:** it sets the live region's text with `setMessage(countText)`. When the new text equals the current one, React keeps the same state, the region's DOM does not change, and assistive technology announces nothing. `say()` for deletes has the same flaw.
- **Why it looks wrong:** MGGL-C-060.4 asks for one polite announcement of the result count per filter change, and MGGL-C-063.3 for one when filters are cleared. Two filters with equal counts, or a clear that leaves the count unchanged, give none. Two single deletes in a row announce "1 deleted" once.
- **Reproduce:** chat A holds every item (3). Pick chat A: "3 items" is announced. Activate Clear filters: the count is still 3, and nothing is announced. Or with 2 images and 2 videos, pick Images, then Videos.
- **Severity:** medium (screen reader users miss the result of an action; touches MGGL-C-063.3 directly).

### SB-2: A thumbnail that comes back into view first renders its revoked blob URL

- **Location:** `turbollm/web/src/media/gallery/useThumbnail.ts:16-39`.
- **What it does:** when a tile leaves the prefetch window, or the host becomes unreachable, the effect's cleanup revokes the blob URL but keeps `loaded = { kind: 'shown', url }`. When the tile returns, the first render returns that state (`inWindow` is true again), so `<img src>` points at a revoked URL until the new read resolves.
- **Why it looks wrong:** the browser fails to load a revoked blob (a broken-image icon and a console network error) for every tile scrolled back into view, or for every tile after the host link comes back.
- **Reproduce:** with more than two screens of items, scroll down past the prefetch window, then back up. Watch the tiles at the top in the network panel or the console: `blob:` requests fail before the new thumbnails appear.
- **Severity:** low (a short flash and console noise; no wrong data). The new picture area of MGGL-C-065 makes the broken-image icon more visible.

### SB-3: The chat filter shows "All chats" while still narrowing to a chat that was deleted

- **Location:** `turbollm/web/src/media/gallery/GalleryFilters.tsx:36-51` (controlled `select` value `filters.chat`), with `lib/mggl-stream.ts:164` refetching the chat options after a chat is deleted, and `MediaGalleryScreen.tsx:28` keeping the filter.
- **What it does:** when the chosen chat is deleted, its option disappears from the refetched options, but the filter state keeps its ID. A controlled select whose value matches no option shows its first option, "All chats", while the list stays filtered to the gone chat.
- **Why it looks wrong:** the control says "All chats" while the screen shows `mggl.no_match` and a count of 0. The user sees a filter that is not the one in force.
- **Reproduce:** in Media, pick "Trip ideas" in the chat filter. Delete "Trip ideas" from the chat list beside the gallery (or from another tab). The filter reads "All chats", and the grid says "Nothing matches these filters."
- **Severity:** low to medium (misleading; Clear filters recovers). The styled select of MGGL-C-064 has to decide what it shows in this case, so this is the moment to decide.

### SB-4: The chat filter hides a failed read of its options

- **Location:** `turbollm/web/src/media/gallery/GalleryFilters.tsx:18` (`useChatOptions().data ?? []`), `use-gallery-queries.ts:59-61`.
- **What it does:** if `GET /api/v1/media-generation/gallery/chat-options` fails, the filter offers only "All chats". Nothing is shown or logged.
- **Why it looks wrong:** a swallowed failure. The user cannot filter by chat and is not told why.
- **Reproduce:** make the chat-options route answer 500 (for example, stop the daemon after the gallery has listed items and open the filter after a refetch). The list holds only "All chats", with no error.
- **Severity:** low.

### SB-5: The viewer's seek and volume sliders do not follow the video

- **Location:** `turbollm/web/src/media/gallery/ViewerMedia.tsx:47-91`.
- **What it does:** the video starts `muted`, but the volume slider starts at full (`defaultValue={1}`). The seek slider is uncontrolled (`defaultValue={0}`) and never follows `timeupdate`. Its maximum is `item.duration_s ?? 0`, so an item recorded without a duration gets a slider that cannot move. Native `controls` are also shown, so the two sets of controls disagree.
- **Why it looks wrong:** while the video plays, the seek slider stays where the user last left it, and the volume slider shows full volume for a muted video.
- **Reproduce:** open a video in the viewer, press `mggl.viewer.play`, and watch `mggl.viewer.seek`: it stays at 0 while the native timeline moves. `mggl.viewer.volume` reads 1 while the video is muted.
- **Severity:** low (MGGL-C-006.2's operations work; only the shown state is wrong).

### SB-6: ArrowDown moves sideways when all tiles fit in one row

- **Location:** `turbollm/web/src/media/gallery/GalleryGrid.tsx:39-44` (`rowLength`).
- **What it does:** when every tile is level with the first (one row), `rowLength` answers 1, so ArrowDown and ArrowUp move to the next or previous tile, like ArrowRight and ArrowLeft.
- **Why it looks wrong:** in a grid, Down on the only row should stay put (or move nowhere), not move right. The `level === tiles.length ? 1` branch seems to exist for jsdom, where every top is 0.
- **Reproduce:** with 3 items at 1440 px (6 per row), focus the first tile and press ArrowDown: focus moves to the second tile.
- **Severity:** low.

### SB-7: The sidebar keeps a width wider than the window allows after the window shrinks

- **Location:** `turbollm/web/src/components/WorkspaceTwoColumnShell.tsx:21`, `turbollm/web/src/screens/ChatScreen.tsx:185`; the bound is in `SidebarResizeHandle.tsx:15-17`.
- **What it does:** the width is clamped to `sidebarMaxW()` once, at mount. A later window resize does not clamp it again.
- **Why it looks wrong:** the handle's own rule is "always leave the main content at least 480px". After a widen at 1440 (480 px) and a resize to 820, the sidebar stays 480 and the content gets 340. The layout matrix's widest at 820 is 340, which only a fresh mount reaches.
- **Reproduce:** at 1440 × 900, drag the sidebar to its right stop. Resize the window to 820 wide without reloading: the sidebar is still 480 px.
- **Severity:** low.

### SB-8: An interrupted sidebar drag leaves the page in resizing state

- **Location:** `turbollm/web/src/screens/chat/SidebarResizeHandle.tsx:39-66`.
- **What it does:** it listens for `pointermove` and `pointerup` only. A `pointercancel` (a touch drag the browser takes over, a lost capture) never removes the listeners or the `tllm-resizing` class on `<html>`.
- **Why it looks wrong:** while `tllm-resizing` stays on, the sidebar's collapse and expand transition stays disabled (`index.css`, per the handle's comment). The stale `pointermove` listener keeps resizing the sidebar on later pointer moves until the next `pointerup`.
- **Reproduce:** on a touch screen, or with DevTools touch emulation, start dragging `chat.sidebar.resize` and let the browser cancel the pointer (scroll gesture). Then move the pointer: the sidebar still follows.
- **Severity:** low.

### SB-9: The sidebar drawer does not take focus, trap it or close on Escape

- **Location:** `turbollm/web/src/components/WorkspaceTwoColumnShell.tsx:28-58`; the same block in `screens/ChatScreen.tsx:1529-1566`.
- **What it does:** opening the drawer below 768 px shows a backdrop and slides the sidebar in, but focus stays on the open button behind the backdrop. Tab moves through the content behind it, and Escape does nothing. Only a backdrop click or the toolbar's collapse button closes it.
- **Why it looks wrong:** a modal drawer over a dimmed page that keyboard and screen reader users cannot enter or leave as a dialog. MGGL-W-001.6 and MGGL-W-005.1 now place the mode control and toolbar in this drawer at 390 px.
- **Reproduce:** at 390 × 844, open `/workspace/media`, press the open-drawer button with the keyboard, then press Tab: focus goes to the gallery header behind the backdrop. Press Escape: the drawer stays open.
- **Severity:** low to medium (keyboard and assistive technology use at narrow widths).
