# Seam plan · media-generation/workflows · web-typescript

## Revision 18 (contract revision 18): native sizes and the mode card content

This part plans the change from the built feature to contract revision 18. Sections 1 to 12 below are the revision 13 plan the feature was built from. They still describe the code, except where this part changes it. Only the new and changed criteria need new tests:

- MGWF-C-066.1 to .9: each default states its native size. The shipped SD 1.5 image defaults get 512-based presets and a 512 × 512 graph.
- MGWF-C-074.1 to .10: the mode cards and the section header.
- MGWF-C-112.
- MGWF-C-060.2 is retired. Its test is removed, not ported.

Branch `fix/media-workflows-web-typescript` at `a94cbec1`. The worktree branch was created from `origin/main`, and a fast-forward to the target branch failed. The worktree had no commits of its own and a clean tree, so it was switched with `git reset --keep fix/media-workflows-web-typescript`, as the brief says.

**What I ran:**
- `git reset --keep`, then `git log -1` (shows `a94cbec1`).
- `python3 -B run_dexter.py media-generation/workflows --target web-typescript --full` (phase implementation, contract 18).
- Read-only `cat`, `sed` and `grep` over the code and specs.
- `python3` one-liners that print the manifests, fixtures and vectors.

No test, lint, type check or reference script was run. No failing tests for revision 18 exist on the branch yet (`grep -rn native turbollm/src/media/workflows turbollm/web/src/media/workflows` finds none). So the names below are this plan's proposal for the test author to bind to.

### R18.1 Assessment

- **Daemon workflow domain** (`src/media/workflows/domain/`): **healthy**. Pure modules matched to vectors. One misleading name: `isImageMode` means "takes an input image" (MGWF-R18-RP-1).
- **Catalog and defaults store** (`workflow-catalog.ts`, `defaults-in-effect.ts`): **weak** in two places:
  - the read path writes to disk (MGWF-R18-RP-2);
  - the kept copy is compared by version only (SB-13).
- **Workflows web UI** (`web/src/media/workflows/ModeRow.tsx`, `WorkflowItem.tsx`, `WorkflowsSection.tsx`): **weak** for this revision:
  - The card rules (what shows where) are spread over JSX conditions in three components.
  - Readiness is rendered in four places.
  - Sizes and gaps are literal class strings copied from siblings (MGWF-VAL-RP-1).
  - Write access is decided before the read arrives (SB-15).
  - This plan puts the card rules in one pure function and the layout in shared Settings building blocks.
- **Settings screen** (`web/src/screens/SettingsScreen.tsx`, 1 953 lines): **weak** (RP-1). Only test IDs and one shared gap constant change here.

### R18.2 Daemon: native size and presets (MGWF-C-066, MGWF-C-102, MGWF-C-108)

| File | Change |
|---|---|
| `src/media/workflows/manifest/default-workflows.json` | See "Shipped manifest content" below. |
| `src/media/workflows/domain/manifest.ts` | See "Manifest reader" below. |
| `src/media/workflows/domain/manifest-check.ts` (**new**, pure) | See "Manifest check" below. |
| `src/media/workflows/domain/presets.ts` | `PresetsRequest` gains `native: Size \| null`. For `kind: 'default'` in a mode that does not make video, `nativePresets(native, multiple)` returns square = native (default), portrait `native × round_half_up(1.5 × native, multiple)`, and landscape the other way round. A video default keeps `standardPresets` with landscape as default (vectors `mgwf_presets/ps-001`, `ps-002`, `ps-011` to `ps-015`). An image default with no native size is a manifest fault (`readManifest` throws before this is reached). |
| `src/media/workflows/domain/workflow-record.ts` | `WorkflowRecord.native: Size \| null` (null for imported). `settleFields` takes `entered.presets` (stated ones win) and `entered.native` and passes them to `workflowPresets`. `sideDefault` still sets the width and height defaults from the default preset, so a sizeless job resolves to 512 × 512 (MGWF-C-066.6), and width 768 alone gives 768 × 768 from the 1:1 default preset (MGWF-C-066.8, `domain/size.ts` `wantedSize`, unchanged). |
| `src/media/workflows/domain/capability.ts` | `native: record.native ? { ...record.native } : null`. |
| `src/contract/media-workflows.ts` | `WorkflowCapability.native: { width: number; height: number } \| null`. Additive. The chat target reads presets only. |
| `src/media/workflows/defaults-in-effect.ts` | A kept copy written by an older build has no `native`. It must read as `native: null`, not `undefined` (`load`, `:44`, casts today: MGWF-R18-RP-3). |
| `src/media/workflows/shipped-manifest.ts` | Comment only (the placeholder note now names the native sizes). |

Nothing changes in `domain/size.ts`, `domain/resolve.ts` or `workflow-resolver.ts`. MGWF-C-066.6 to .8 follow from the manifest data and the presets.

**Shipped manifest content:**
- **`default.text_to_image`:**
  - node 5 `EmptyLatentImage` becomes 512 × 512;
  - add `"native": {"width": 512, "height": 512}`;
  - add `"presets"`: square 512 × 512 (default), portrait 512 × 768, landscape 768 × 512;
  - `version` becomes 2.
- **`default.image_to_image`:**
  - add node `12` `ImageScale` (`upscale_method: lanczos`, `width: 512`, `height: 512`, `crop: disabled`, `image: ['10', 0]`);
  - `11` `VAEEncode.pixels` becomes `['12', 0]`;
  - `mapping.width = [['12', 'width']]` and `mapping.height = [['12', 'height']]`. This is the shape of `fixtures/manifest-v1.json` node 14;
  - native 512 × 512 and the same presets;
  - `version` becomes 2.
- **Both video entries:** `native` only (value: MGWF-R18-SF-1). No graph, mapping, preset or version change.

**Why the version bump:** MGWF-C-002 says a changed default is a new version. Without the bump, a data folder's kept copy of version 1 (the 1 024 graph) is never replaced (SB-13). It would come back as the fallback the first time a later version waits for models. Version 2 reads `ready` wherever version 1 did (same checkpoint), so it takes effect at once.

**Manifest reader** (`domain/manifest.ts`):
- `RawEntry` gains `native?: {width, height}` and `presets?: {name, width, height, default}[]`.
- `readManifest` refuses an entry without `native`, like its other packaging checks. It passes `native` and stated `presets` into `settleFields`.
- Missing presets are derived from `native` (SF-34 still holds for ranges).

**Manifest check** (`domain/manifest-check.ts`, new, pure):
- `nativeSizeProblems(manifestJson): { mode, problem }[]`, with problems `no_native_size`, `presets_not_native` and `graph_size_not_default_preset`.
- It works on the raw JSON, so a missing `native` can be reported rather than thrown.
- It mirrors `tools/reference/mgwf_manifest_entry.py`: "image mode" there means a mode that makes an image (`text_to_image`, `image_to_image`), which is **not** `isImageMode` in `domain/values.ts`. Use `!makesVideo(mode)`.
- The graph size is the literal at the first width and height targets.

### R18.3 Web: the mode card and the section header (MGWF-C-074, MGWF-C-112)

| File | Change |
|---|---|
| `web/src/media/workflows/card-view.ts` (**new**, pure) | `cardView(mode: ModeCapabilities, mayWrite): CardView`, the TypeScript twin of `tools/reference/mgwf_card_view.py`. It returns `header { readiness, recheck }`, `body: ({part:'waiting_version', version} \| {part:'missing_nodes', nodes} \| {part:'missing_models', files})[]`, and `items[{ workflow, badges, readiness \| null }]`. The rule is MGWF-C-112: one readiness, the active workflow's in effect. The body holds the waiting parts, then the active workflow's missing parts unless it is the waiting default. An item shows readiness only when it is not active and not `ready`. Checked against `vectors/mgwf_card_view.json` cv-001 to cv-010 in vitest. |
| `web/src/media/workflows/version-label.ts` (**new**) | `versionLabel(version, text) = text.t('mgwf.row.version', { version })`, the only place a version is rendered (MGWF-C-112). Used by `WorkflowItem` only. `mgwf.row.waiting_version` takes `{new}`. |
| `web/src/media/workflows/ModeRow.tsx` | See "ModeRow structure" below. |
| `web/src/media/workflows/WorkflowItem.tsx` | `mgwf.workflow.name`; `mgwf.workflow.version` holding the whole label; `mgwf.workflow.default_badge` and `mgwf.workflow.active_badge` as `Badge`s; `mgwf.workflow.readiness` only when `cardView` gives one. Edit, Replace and Delete stay imported-only (MGWF-C-003.1). The imported manual list stays per MGWF-R18-SF-3. |
| `web/src/media/workflows/WorkflowsSection.tsx` | See "Section structure" below. |
| `web/src/components/settings/settings-section.tsx` (**new**) | `SettingsCard` (`rounded-lg border border-border bg-panel p-4`, forwards element type and props), `SettingsHeading` (`text-[13px] font-semibold uppercase tracking-wide text-faint`, no margin), `SettingsSectionHeader` (heading plus optional end action, `flex flex-wrap items-center justify-between gap-x-3 gap-y-2`), and `SETTINGS_STACK_GAP` (`gap-6`). This is the shared-block part of MGWF-VAL-RP-1. Migrating the other sections stays that proposal. It sits beside the parent's new `components/settings/SettingRow.tsx` (fix/media-parent-web-typescript) with no shared file. |
| `web/src/media/workflows/mgwf-strings.ts` | Add `mgwf.row.active_badge` (`Active`), `mgwf.row.version` (`version {version}`) and `mgwf.row.waiting_version` (`version {new} is waiting for its models to be downloaded`). Remove `mgwf.row.active` and `mgwf.row.previous_version`. The `WorkflowsSection.strings.test.tsx` catalogue check reads the spec table. |
| `web/src/screens/SettingsScreen.tsx` | `data-testid="settings.content"` on the content pane (`:474`), whose class uses `SETTINGS_STACK_GAP` instead of the literal `gap-6`. `data-testid="settings.advanced.restart"` on the Advanced section's Restart daemon button (`:1652`). Nothing else. |
| `web/src/media/MediaGenerationSection.tsx` (**parent-owned**) | Only `data-testid="mgen.settings.heading"` on its `h2` (`:34`). `mgen.settings.section` is already on its root (`:33`). The parent changes this file in parallel on `fix/media-parent-web-typescript` (the backend rows and `SettingRow`). The coordinator merges the one-attribute change. The heading's class is left as it is: the comparison needs the parent's own heading. |

**ModeRow structure:**
- **Root:** `SettingsCard` as a `fieldset` (`mgwf.row.<mode>`), named by the title and the badge (`aria-labelledby="<titleId> <badgeId>"`), so the accessible name includes the readiness (MGWF-C-074.1).
- **Header** `mgwf.row.header`, in this order:
  - `h3` `mgwf.row.title`;
  - `Badge` `mgwf.row.readiness` (`readinessText` of `cardView.header.readiness`). The long `nodes_missing` text wraps inside the badge (`max-w-full`, `[overflow-wrap:anywhere]`), so nothing is wider than its box at 390 px (MGWF-C-074.10);
  - `mgwf.row.recheck` (outline, small) when writable, directly after the badge (MGWF-C-074.5).
- **Body:** `cardView.body` rendered in order:
  - `mgwf.row.waiting_version`;
  - `mgwf.row.missing_nodes` (the node types only);
  - `mgwf.row.missing_models` (`mgwf.manual.file` per file, never the readiness text);
  - then the download, manual and removal parts, as MGWF-R18-SF-3 and SF-4 decide.
- **List:** `mgwf.workflow.list` (`ul`) of items.
- **Removed:** `mgwf.row.active`, `mgwf.row.default_badge`, `mgwf.row.previous_version`, `DefaultState`, `MissingFiles`, and the button row between header and list.

**Section structure** (`WorkflowsSection.tsx`):
- **Root** `mgwf.section`: no `mt-6`, `flex flex-col` with `SETTINGS_STACK_GAP`. It stays the drop target.
- **Header** `mgwf.section.header`: `SettingsSectionHeader` with `SettingsHeading` (`mgwf.section.heading`), and `mgwf.import.action` as `Button variant="outline" size="sm"` at its end. That is the same variant and size as `settings.advanced.restart`. The heading has no margin, so the centres line up within 1 px (MGWF-C-074.8).
- **Mode cards:** direct children of the same gap, no inner `gap-3` wrapper. The live region stays `sr-only` (absolute, outside the flex gap).

**What the layout checks measure:**
- The 24 px between `mgen.settings.section` and `mgwf.section.header` comes from the content pane's gap alone, because the section has no top margin.
- The 24 px between mode cards is the same gap token (MGWF-C-074.9).

### R18.4 Entry points the tests drive

| Method | Criteria | Entry point (real) | Seam |
|---|---|---|---|
| contract:mgwf-manifest-native-size | C-066.1, .4, .5 | The bundled `manifest/default-workflows.json` (raw JSON import) through `nativeSizeProblems`; `fixtures/manifest-*.json` the same; the negative controls by the vector's changes. | none (pure). Vector `mgwf_manifest_entry` me-001 to me-009. |
| vectors-mgwf-presets | C-066.2-.4 rule | `workflowPresets` with `native` (ps-001, ps-002, ps-011 to ps-015) | none |
| contract:mgwf-shipped-native-presets | C-066.2, .3, .9 | `GET /api/v1/media-generation/workflows/capabilities` as owner on a daemon booted with `workflowManifest` **unset** (`MediaBootOptions`); first `mgwf.capabilities` (`change: 'snapshot'`) on `/api/v1/events`; link-pair F read through `/api/link/v1/...` | comfy-stub listing from `fixtures/object-info.json` |
| contract:mgwf-shipped-default-size | C-066.6-.8 | Parent `POST /api/v1/media-generation/jobs` (owner, then remote-access credential with `media:generate`); comfy-stub's recorded graph (node 5 `width`/`height`); the job record's resolved size | **Harness note:** the bundled manifest's `models` list is empty (SF-38), so "every model file that manifest names" must be read as the graph's loader file: comfy-install needs `checkpoints/v1-5-pruned-emaonly.safetensors`, or readiness reads `models_missing` and the job is refused (MGWF-C-012). Every text to image node type is in `object-info.json`. The video defaults' `RepeatLatentBatch` and `SaveAnimatedWEBP` are not, which does not matter here. |
| flow:mgwf-card-content | C-074.1-.7 | Web: the real `App` > Settings > Media generation in vitest over `installWorkflowDaemon` (`web/src/test/mgwf-fake-daemon.ts`), capabilities shaped as runs A, B, C and cv-001 to cv-010; `mgwf.row.recheck` click → `POST .../recheck`, then a published read. Daemon: runs B and C's readiness, active and waiting values through `capabilities` on `manifest-v1.json` → `manifest-v2-new-model.json` (existing daemon flows). Linked-device read (cv-006): the fake's `host` set, so no write control shows. | jsdom gives visible text, accessible names and element order, enough for C-074.1-.7. |
| golden:mgwf-section-layout | C-074.8-.10 | Playwright (`web/e2e/mgwf-section-layout.spec.ts`, the `mgnb-card-blur.spec.ts` pattern): the real app on the Vite dev server with every daemon request answered by `page.route`; `localStorage['tllm.theme']` = `light`/`dark`; viewport 1440/820/390 × 900 at DPR 1; `?section=media_generation` and Settings > General for the reference gap. Layout probe = `getBoundingClientRect` and `getComputedStyle` in `page.evaluate`. | **Section state hook:** `page.route` answers `GET .../workflows/capabilities` with `fixtures/cards-*.json` converted to the contract shape, `whoami` with `config:write` (owner session), and settings and status as the mgnb spec does. No production test hook is added. If the test author wants the daemon-side hook the harness names, the alternative is a test-build-only `MediaBootOptions.workflowCardsState` read by `workflow-catalog.ts` `modeRead`. (MGWF-R18-SF-6) |

**Test IDs** (`validation/test-ids.json`):
- **New, owned here:**
  - `mgwf.section.header`, `mgwf.section.heading`;
  - `mgwf.row.header`, `mgwf.row.title`, `mgwf.row.waiting_version`, `mgwf.row.missing_models`, `mgwf.row.missing_nodes`;
  - `mgwf.workflow.list`, `mgwf.workflow.default_badge`, `mgwf.workflow.active_badge`.
- **Retired:** `mgwf.row.active`, `mgwf.row.default_badge`, `mgwf.row.previous_version`.
- **On elements this feature does not own** (comparison references only):
  - `mgen.settings.heading` (`MediaGenerationSection.tsx:34`, parent file);
  - `mgen.settings.section` (exists);
  - `settings.content` (`SettingsScreen.tsx:474`);
  - `settings.advanced.restart` (`SettingsScreen.tsx:1652`).
- `mgwf.row.readiness` and `mgwf.row.recheck` keep their IDs and move into the header.

**Existing tests that change meaning** (test author's commit):
- `WorkflowsSection.rows.test.tsx` and `WorkflowsSection.import.test.tsx`: they select `mgwf.row.active`, the row-level Default badge and `mgwf.row.previous_version`.
- `src/media/workflows/test/mgwf-capabilities-read.test.ts` and `vectors-mgwf-presets.test.ts`: the inputs gain `native`, and the retired MGWF-C-060.2 case is removed.
- `mgwf-manifest.test.ts`: the shipped versions become 2 for the two image entries.
- No parent test pins the text to image size or the shipped version (`grep 1024 src/media/test` finds none).

### R18.5 Order of work

1. Contract field, `presets.ts` with `native`, `manifest-check.ts`, the reader, then the manifest JSON (daemon tests first).
2. `card-view.ts` against cv-001 to cv-010, the version label and the strings.
3. `settings-section.tsx`, then `ModeRow`, `WorkflowItem` and `WorkflowsSection` on it, then the four reference test IDs.

Items blocked until the owner answers: the video `native` values (SF-1), and the placement of the imported manual list and the model controls (SF-3, SF-4). Everything else can be built.

### R18.6 Refactors this revision depends on (proposals)

- **R18-A. Shared Settings section blocks** (`web/src/components/settings/settings-section.tsx`). Required by MGWF-C-112, so it is part of this diff. Only the Workflows section and the content pane's gap constant use them now. The other sections' migration stays MGWF-VAL-RP-1.
  - **Safety net:** the existing `SettingsScreen*.test.tsx` suites plus the new golden.
- **R18-B. The card rules leave JSX for a pure `cardView`.** This is inside the files this target rewrites.
  - **Safety net:** the cv vectors, and the existing `WorkflowsSection.*.test.tsx` cases that are not retired.
- **Not done here:** MGWF-R18-RP-1 to RP-3 (below and in `REFACTOR-PROPOSALS.md`). The rename in RP-1 may be done in scope while `values.ts` is open, under the existing mapping, proposal and size vectors.

### R18.7 Open questions (`SPEC-FEEDBACK.md`, MGWF-R18-SF-1 to SF-6)

| Entry | Question | Blocks |
|---|---|---|
| SF-1 | The native size the two shipped video entries state. Their graphs render SD 1.5 frames (native 512 × 512) at 832 × 480. | Those two `native` values |
| SF-2 | An image to image default with no size. MGWF-C-066 says the default preset, but MGWF-C-062 and MGWF-C-004's assumption say the input image scaled into 256 to 2 048. Mapping the scale node makes the second live. | Nothing new is built for it; owner to confirm |
| SF-3 | An imported workflow's manual list (MGWF-C-030.1 selects it inside the item) against the card body's `mgwf.row.missing_models`: files are listed twice for an active imported or manual-route workflow, and the golden's item content has no manual list. | Item and body rendering of manual lists |
| SF-4 | Where Download models, Remove downloaded models, the download lines, the done note and the removal result sit. MGWF-C-074.5 allows only body parts between the header and the list. | Placement of those controls |
| SF-5 | MGWF-C-074.3's "no other number equals a version" against the badge `1 model files missing` on a version 1 default (run B, text to video). | The check's wording, not code |
| SF-6 | Binding of the section state hook to `page.route` | Test binding |

## Revision 13 plan (the built feature)

Bound to approved shared contract revision 13 of media-generation/workflows (`specs/media-generation/workflows/common.md`, `web.md`, `validation/`), target revision 2, phase implementation. 145 criteria: every `MGWF-C-*` sub-criterion plus `MGWF-W-001.1` to `MGWF-W-001.3`. Android (`android.md`, `MGWF-A-*`) is another target; where the TypeScript daemon runs as the forwarding device F in link-pair flows it is covered here.

Branch `dexter/media-generation-workflows-web-typescript` at `f04b0b80`: the verified parent code (`dexter/media-generation-web-typescript`, candidate `1db21b18`), the chat seam plan (`916cef63`) and the workflows spec fixes. The parent's daemon media module (`turbollm/src/media/`) and web media UI (`turbollm/web/src/media/`) are reached through the parent's contract surface (`specs/media-generation/common.md`, Contract surface for consumers) plus the seams the parent plan reserved for this feature (parent plan section 9).

This is a plan only. No production code or tests were written. What I ran: `git merge --ff-only dexter/media-generation-workflows-web-typescript` (fast-forward to `f04b0b80`), `python3 -B run_dexter.py media-generation/workflows --target web-typescript --full`, read-only `grep`/`sed`/`cat` over the code and specs, and small `python3` one-liners that print the vector and fixture files. No test, lint, type check or reference script was run. No failing tests for this feature exist yet on the branch (`grep -rli mgwf turbollm` finds none), so the test IDs, routes and seams below are this plan's proposal for the test author to bind to.

## 1. Assessment of the area

- **Parent media module** (`src/media/`, `web/src/media/`): **healthy**. Pure domain modules, injected clock and backends, one event hub. The workflow seam it left is deliberately thin: `queue/workflows.ts` holds one built-in definition per mode (name, version, field list, numeric defaults), `comfyui-graph.ts` builds the graph in code with a fixed checkpoint name, and `MediaBootOptions.workflows` lets a test build replace a mode's definition.
- **Download manager** (`src/downloads/downloads.ts`, 1 665 lines): **weak**. One class owns HF expansion, queueing, the disk guard, resume, checksum, provenance, the library rescan and persistence; a module-level mutable test seam (`downloadGet`, `:122-128`); swallowed errors (`assertDisk` `:765-770`, `settle` `:225-233`, `flushRescan` `:1168-1176`). This feature changes it only through the small, tested changes of refactor R1 (section 10) and records the rest (RP-32).
- **Settings screen** (`web/src/screens/SettingsScreen.tsx`, 1 945 lines): **weak** (RP-1). This plan adds one component mount to the existing Media generation category and nothing else.
- **Auth** (`src/auth.ts` `requiredCapability`): **weak** (one long if-chain, RP-8); this plan adds one rule above the media rule.
- **New workflow code** (`src/media/workflows/`, `web/src/media/workflows/`): **greenfield** inside the healthy parent module.

## 2. Shape of the new code

### Daemon: `turbollm/src/media/workflows/` (new)

Pure modules each match one vector file of `validation/vectors/` and its reference script in `tools/reference/`. The test author checks each against its vector file; the flows check the same outcome in the running daemon.

| Module | Layer | Owns | Requirements (vectors) |
|---|---|---|---|
| `domain/values.ts` | pure | The `value:mgwf.*` table (import limits, name length, size multiple, side ranges, presets, video length 1 to 5 default 3, fps 16, disk margin 1.1). | all |
| `domain/workflow-record.ts` | pure | `WorkflowRecord`: `id`, `kind` (`default`/`imported`), `mode`, `name`, `version` (integer), `graph` (API format, data only), `mapping` (field → list of `[nodeId, inputName]`), per-field `{min,max,default}`, `multiple`, `presets`, `frames { fps, rule { multiple, offset } }` (video modes), `models` (defaults only). The eight field names. | C-101 |
| `domain/manifest.ts` | pure | Reads and checks the shipped manifest (MGWF-C-102 shape): target ComfyUI version, one entry per mode, each model file's name, folder kind, bytes, SHA-256, address, licence. Missing ranges, defaults and presets are derived (SF-34). | C-001, C-002, C-004, C-102 |
| `domain/import-file.ts` | pure | Size before parse, depth-limited parse (a byte pre-scan counts nesting outside strings before `JSON.parse`), editor format (`nodes` and `links` lists), API-format shape, node count, link targets. Returns the graph or one refusal key with params. | C-041, C-042, C-104 (`mgwf_import_file`) |
| `domain/import-name.ts` | pure | Prefill from the file name without extension; 1 to 80 characters; unique per mode ignoring case, the default's name included; the per-mode limit of 20. | C-040 (`mgwf_import_name`) |
| `domain/proposal.ts` | pure | The mapping proposal walked from the sampler nodes (positive and negative encoders, seed or noise seed, steps, latent or video size node, image loaders in image modes). | C-043, C-105 (`mgwf_proposal`) |
| `domain/mapping-check.ts` | pure | Save rules: prompt required, input image required in image modes and refused in text modes, type of each target (from the listing when present, else the file's literal), targets missing after a replace. Every problem listed. | C-044, C-047.2, C-105 (`mgwf_mapping_check`) |
| `domain/ranges.ts` | pure | Per-field ranges intersected with the parent bounds and the mode's side range; defaults from the file's first target; video length default from frames ÷ fps clamped into the range. | C-046 (`mgwf_ranges`) |
| `domain/presets.ts` | pure | Standard presets scaled by one factor to fit, rounded half up to the multiple, then clamped to the nearest multiple inside the range; default from the file size when it fits a preset, else square. | C-061, C-105 (`mgwf_presets`) |
| `domain/readiness.ts` | pure | `ready`/`models_missing`/`nodes_missing`/`invalid`/`not_checked` from a node listing, with the precedence `nodes_missing` > `invalid` > `models_missing`, missing files with folder kind, missing node types, the `invalid` reason key. | C-010, C-103 (`mgwf_readiness`) |
| `domain/version-in-effect.ts` | pure | The default version in effect per mode from the shipped version's readiness, the kept copy's readiness and the last decision. | C-002, C-005, C-101 (`mgwf_version_in_effect`) |
| `domain/size.ts`, `domain/frames.ts` | pure | Size resolution (range check, half-up rounding, clamping after rounding, one-sided aspect from the default size, input-image fit with scale up and down) and length to frames (nearest allowed count, lower on a tie, moved into the range). | C-062, C-063, C-106 (`mgwf_size`, `mgwf_frames`) |
| `domain/resolve.ts` | pure | The whole resolution of one submission against a workflow: pick (named or active, version in effect for a default), readiness refusal, each field checked and fitted, ignored fields, drawn seed (injected random), the graph copy with every mapped target written. Input-image targets are listed for the backend to fill after upload. | C-005.1, C-012, C-045, C-051, C-062-065, C-106 (`mgwf_resolve`) |
| `domain/destination.ts` | pure | Local or remote ComfyUI (loopback, this computer's host name, any own interface address), the install folder (gate path's `custom_nodes` parent, or the install location of SF-29), `<install>/models/<folder kind>/<name>` or the manual route with its reason. | C-028, C-107 (`mgwf_destination`) |
| `domain/download-plan.ts` | pure | What an accept starts: files present in the listing skipped, files already queued or downloading not added again, a repeated key adding nothing, the disk rule on the sum. | C-021, C-022, C-107 (`mgwf_download_plan`) |
| `domain/start-guard.ts` | pure | The disk rule when a file starts, resumes or is retried: free ≥ (remaining bytes of every unfinished download on the volume, this one included) × 1.1. Used by the download manager for every row, chat models included. | C-022.4, C-107 (`mgwf_start_guard`) |
| `domain/set-progress.ts` | pure | A set's percent from its files' received and total bytes, never decreasing (a file restarting from zero after a source change does not pull it down). | C-023 (`mgwf_set_progress`) |
| `domain/removal.ts` | pure | What a removal lists (recorded files of the mode's default versions whose path exists and whose size and modification time match), the shared marks, the busy refusal, when it is offered, and the freed sum of files actually deleted. | C-031, C-111 (`mgwf_removal`) |
| `domain/workflow-access.ts` | pure | Workflow actions per credential kind: writes need `config:write` and are refused to Turbo Link tokens whatever their grant; the capabilities read needs `media:generate`; an ungranted key is allowed. | C-070, C-109 (`mgwf_access`) |
| `shipped-manifest.ts` + `manifest/default-workflows.json` | data | The shipped manifest, bundled into the daemon build as a JSON import; a test build reads `MediaBootOptions.workflowManifest` (a file path) instead. | C-001, C-002, C-102 |
| `workflow-store.ts` | data | Imported records, one file per workflow under `<data>/media/workflows/imported/<id>.json`, written with `util/atomic-write.ts` `writeFileAtomicSync`; the read-modify-write of an edit is synchronous, so two concurrent edits get versions n+1 and n+2 or one is refused. | C-040, C-047, C-048, C-101 |
| `defaults-in-effect.ts` | data | Per mode, the kept copy of the default version last in effect and the last decision, in `<data>/media/workflows/defaults/<mode>.json` (atomic). Replaced when the new version takes effect. | C-005, C-101 |
| `active-choices.ts` | data | The active workflow ID per mode in config `mediaGeneration.activeWorkflows` (not in the settings schema and not in Turbo Link's writable config, so only the choose route changes it). An ID that no longer exists reads as the default. | C-048, C-050, C-101 |
| `node-listing.ts` | adapter | Fetches ComfyUI's `/object_info` once per backend `ready` transition and on each recheck trigger, shares it with every readiness computation, and drops it when the backend leaves `ready`. | C-011, C-103 |
| `availability-watch.ts` | service | Reads the selected backend's availability on an injected clock interval (SF-33) so a ComfyUI started or stopped outside TurboLLM is noticed and published (`mgen.availability`) with no client polling; the ready transition triggers the listing fetch. Also fixes SB-8 for the parent if the owner wants it. | C-011.1, C-103, MGEN-C-004.2 |
| `workflow-catalog.ts` | service | The one authority: list, capabilities read per viewer, readiness of every workflow and kept copy, active choices, version in effect, import staging (in memory, by import ID), save, edit, replace, delete, choose; publishes every change on the media event hub. | C-001-005, C-010-012, C-040-051, C-060, C-061 |
| `workflow-resolver.ts` | service | The port the parent's intake calls (`resolve(mode, requested, inputImageFacts)`), over `domain/resolve.ts` and the catalog. On a forwarding device it is the pass-through resolver: the media host resolves. | C-012, C-045, C-051, C-062-065, C-106 |
| `acceptance-lock.ts` | service | One async lock held by job acceptance (resolve through queue submit) and by model removal (busy check through delete), so no job is accepted against a file being deleted. | C-031.7, C-111 |
| `model-downloads.ts` | service | Offer (the confirmation's content and a fresh key), accept (keyed, idempotent), set pause, resume, cancel and retry, set progress, the `string:mgwf.download.done` change, the readiness recheck after the last verified file. Talks to the download manager through the `ModelFileDownloads` port only. | C-020-030, C-107 |
| `downloaded-files.ts` | data | The record of files TurboLLM downloaded (path, bytes, modification time, SHA-256, default workflows and versions using it), `<data>/media/workflows/downloaded-models.json` (atomic). A row the manager finishes is added once; a skipped file is never added. | C-031, C-111 |
| `model-removal.ts` | service | Removal offer and accept over `domain/removal.ts`, under the acceptance lock; deletes only recorded paths inside `<install>/models/`; then a recheck. | C-031, C-111 |
| `workflow-log.ts` | service | One log line per import, save, delete, active change, download state change and removal: workflow ID, mode, version, readiness or download state, failure reason, file names and bytes freed for a removal. Never graph contents. | C-071.1, C-109 |
| `forwarded-capabilities.ts` | adapter | On a forwarding device: the capabilities read from the media host's façade, and the host's `mgwf.*` events republished on this device's hub (beside the parent's forwarded job events in `backend/forwarding/host-connection.ts`). With the link down the read answers `forward_unreachable`. | C-060.3, C-108 |
| `http/workflow-routes.ts` | HTTP | The routes of section 6. Mounted on `/api/v1` and, for the capabilities read only, on `/api/link/v1`. | all route-level criteria |
| `strings.ts` | data | The `mgwf.` keys the daemon fills (refusal rules, import errors, mapping errors, readiness reasons), English as in the spec's Strings table. | C-073 |

Dependencies point inward: `domain/` imports nothing from Node, Hono, the file system or the parent's queue. Services depend on ports (`Clock`, `NodeListingSource`, `ModelFileDownloads`, `FileSystemProbe`, `Random`, `MediaEventSink`), never on ComfyUI or download-manager types directly.

### Web: `turbollm/web/src/media/workflows/` (new)

| Module | Owns | Requirements |
|---|---|---|
| `mgwf-strings.ts` | The English `mgwf.*` catalogue, merged into the parent's `MgenStringsProvider` catalogue (one pseudo-locale catalogue covers `mgen.`, `mgch.` and `mgwf.`, as the chat plan does for `mgch.`). Byte sizes, rates, percents and pixel sizes through the parent's locale formatters (`formatBytes`, `formatCount`, `browserLocale`). | C-073, C-110 |
| `WorkflowsSection.tsx` | `mgwf.section`: the four mode rows, `mgwf.import.action` with the hidden `mgwf.import.file_input`, the drop target (one file only, `mgwf.import.drop_message` otherwise), the polite live region for download start, finish and failure and for a removal's result. | C-001, C-011, C-040, C-072, W-001 |
| `ModeRow.tsx` | `mgwf.row.<mode>` and every row-level ID: active line, Default badge, readiness (part of the row's accessible name), previous-version line, Check again, Download models, Remove downloaded models, manual list, set progress, the per-file download lines, download done. | C-001-005, C-010, C-011, C-020-031 |
| `WorkflowItem.tsx` | `mgwf.workflow.item` (with `data-workflow-id` and `data-workflow-kind`): name, version, readiness, Use for {mode}, and for imported items only Edit, Replace file, Delete. | C-003.1, C-040, C-047, C-048, C-050 |
| `MappingDialog.tsx` (+ `mapping-form.ts` pure) | `mgwf.mapping.dialog` for import, edit and replace: mode and name (`mgwf.import.mode`, `mgwf.import.name`), the eight `mgwf.mapping.field.*` blocks with targets (`data-node`, `data-input`), picker, add and remove, unmapped text, node labels shown as text, ranges (`mgwf.range.*`, fps and frame rule for length in video modes), errors from the daemon, readiness, Save. A modal that holds focus and returns it. | C-040-049, C-071.2, C-072 |
| `DownloadConfirmDialog.tsx`, `RemoveConfirmDialog.tsx`, `DeleteConfirmDialog.tsx` | `mgwf.confirm.*`, `mgwf.remove.*`, `mgwf.delete.*`: modal, focus returns to the control that opened it; accept disabled after the first activation. | C-020, C-021.3, C-031, C-048, C-072.2, C-072.4 |
| `DownloadFileLine.tsx` | `mgwf.download.file` with progress, speed, status, Pause, Resume, Cancel download, Try again. | C-023-027 |
| `mgwf-capabilities.ts` (pure) | Applies `mgwf.capabilities` and `mgwf.download` events to the cached read; the section's row view model. | C-011, C-023, C-060.4 |
| `lib/mgwf-api.ts` | Every network call of this UI (project rule: network in `lib/`). | W-001.3 |
| `lib/mgwf-queries.ts` | `useWorkflowCapabilities()` (query key `['mgwf-capabilities']`), kept live by the events. **The chat panel uses this hook** (section 5). | C-060 |
| `lib/mgwf-stream.ts` | `isMgwfEvent`, `applyMgwfEvent` for the one `/api/v1/events` stream. | C-011.1, C-023.1, C-060.4 |

## 3. Existing files that change

| File | Change | Why |
|---|---|---|
| `src/media/queue/workflows.ts` | Shrinks to the **legacy test override**: `GivenWorkflow` from `MediaBootOptions.workflows` stays a test-build seam. A given workflow becomes the active workflow of its mode with the parent's field-list resolution and the parent's built graph (`comfyui-graph.ts`), and reads `not_checked`. The built-in `defaultWorkflow(mode)` and the `'default'` ID special case in `ignoredFields` go (replaced by the manifest). | keeps MGEN-C-013.4's verified test green (section 9) |
| `src/media/queue/submission-intake.ts` | `IntakeRules.workflowFor` becomes `IntakeRules.workflows: WorkflowResolver`. After the parent's own checks, resolution runs when the mode is valid and its failures join the same `invalid_input` list (MGWF-C-106). `JobRequest.workflow` becomes `ResolvedWorkflow { id, kind, name, version, graph | null, inputImageTargets, legacy? }`; `resolved` and `ignored` come from the resolver. `drawSeed` takes the workflow's seed range. | C-012, C-045, C-051, C-062-065, C-106 |
| `src/media/domain/submission.ts` | `FieldFailure` gains optional `code` (`mgwf.rule.workflow_unknown`, `.workflow_not_ready`, `.out_of_workflow_range`) and `params` (`min`, `max`, `workflow`, `readiness`, `mode`). Parent rules unchanged. | C-012, C-051, C-062, C-063, C-064 |
| `src/media/http/refusal.ts` | `fields[i]` carries `code` and `params` when present, and its `reason` is filled from the `mgwf.rule.*` string inside `mgen.error.field_invalid`. | same |
| `src/media/http/job-routes.ts` (`POST jobs` `:18-30`) and **new** `src/media/queue/job-intake.ts` | The route calls `media.intake.accept(body, image, origin, credential)`, which holds the acceptance lock from resolution until the queue has the job. The chat target should call the same instead of `takeSubmission` + `jobs.submit` (section 5). | C-031.7, C-111 |
| `src/media/backend/contract.ts` | `MediaBackend.nodeListing?(signal)`: optional; absent means readiness `not_checked` (test backend, SF-26). | C-103 |
| `src/media/backend/comfyui/comfyui-client.ts` | `objectInfo(signal)` (`GET /object_info`, with a deadline). | C-103 |
| `src/media/backend/comfyui/comfyui-backend.ts` (`accept` `:99-112`) | Uses the job's fixed graph when present: uploads the input image, writes its ComfyUI name into each input-image target of a copy, queues it. The legacy graph (`promptGraph`) only for a legacy override. SB-11 is not fixed here unless the owner decides. | C-065.2, C-106 |
| `src/media/backend/comfyui/comfyui-graph.ts` | Kept for the legacy override only; its fixed checkpoint name no longer reaches real users. | section 9 |
| `src/media/queue/generation-queue.ts` (`submit` `:68-108`) | Record `workflow: { id, name, version: String(version) }` (the parent record keeps a string version; the capabilities read uses an integer). `unendedGraphs()` for the removal busy check. | C-047.3, C-048.2, C-111 |
| `src/media/media-module.ts`, `src/media/media-boot.ts` | Build the workflow catalog, resolver, node listing, availability watch, model downloads, removal and lock; `MediaBootOptions` gains `workflowManifest?: string` (test builds only) and keeps `workflows?` (legacy override). Needs the download manager (`deps.downloads`) passed in. | C-001, C-002, harness manifest seam |
| `src/media/events/media-event-hub.ts` | `MediaEventName` adds `mgwf.capabilities` and `mgwf.download`. | C-011, C-023, C-060.4, C-108 |
| `src/media/events/media-relay.ts` (`pending` `:23`, `message` `:96-104`) | The first entries become `mgen.snapshot` then `mgwf.capabilities { change: 'snapshot' }`, and a resync sends both again. | C-060.4, C-060.5, C-108 |
| `src/media/backend/forwarding/host-connection.ts`, `link-media-client.ts` | Forward the host's `mgwf.*` events and add `capabilities()`. | C-060.3 |
| `src/media/http/register-media.ts` | Register `workflow-routes.ts` on both mounts (writes on `/api/v1` only). | C-060.3, C-070 |
| `src/media/shares-gpu.ts` (`thisMachineAddresses` `:14-18`), `src/media/domain/shares-gpu-default.ts` (`isAddressOnThisMachine` `:10-15`) | One locality helper for both features: loopback, this computer's host name (`os.hostname()`, case-insensitive), any interface address. Changes the parent's `shares_gpu` default for an address written as the host name (SF-32). | C-028, C-107 |
| `src/auth.ts` (`requiredCapability` `:787-833`) | Above the media rule: `GET /api/v1/media-generation/workflows/capabilities` → `media:generate`; every other `/api/v1/media-generation/workflows*` route → `config:write`. The lanAuth branch (`:1131-1143`) already answers the generic 403 naming the capability. | C-070.1, C-070.2, C-070.5, C-109 |
| `src/config/config.ts` (`MediaGenerationConfig` `:429-435`, normalize `:1444`) | `activeWorkflows: Partial<Record<Mode, string>>`; normalize drops non-strings. Not added to `settings-schema.ts` nor to `link/config-scope.ts` `WRITABLE_LEAVES`. | C-050, C-070.4, C-101 |
| `src/downloads/downloads.ts` | Refactor R1 (section 10): enqueue a file group into another allowed root, per-row options persisted, failure codes, the disk rule of `domain/start-guard.ts`, a row observer. | C-020-027, C-107 |
| `src/boot.ts`, `src/deps.ts`, `src/test-support/test-daemon.ts` | Pass `deps.downloads` and the new boot options to `bootMedia`. | wiring |
| `src/contract/media-workflows.ts` (**new**, types only) | The capabilities read and event shapes (section 5), imported by the web UI as `@contract/media-workflows` and by the chat target. | C-060, C-108 |
| `web/src/screens/SettingsScreen.tsx` (`:852-854`) | In the `media_generation` category, `<WorkflowsSection/>` after `<MediaGenerationSection/>`. Nothing else. | C-001, W-001 |
| `web/src/lib/live-events.ts` (`:135`) | Also hands `mgwf.*` events to `applyMgwfEvent`. | C-011.1, C-023.1, C-060.4 |
| `web/src/media/mgen-strings.ts` | The provider's default catalogue also holds the `mgwf.` English strings, so a provided catalogue covers them (no second provider). | C-073 |
| `web/src/screens/models/DownloadsPanel.tsx` (`:49`) | `data-testid="downloads.panel"` on the panel root and `downloads.item` on each row. No behaviour change (SF-31 may add one). | C-023.2 |

## 4. Persisted formats

- `<data>/media/workflows/imported/<id>.json`: one imported workflow record (graph kept as data). Atomic write.
- `<data>/media/workflows/defaults/<mode>.json`: `{ keptCopy: WorkflowRecord | null, lastDecision: { version, source: 'shipped' | 'kept' } | null }`. Atomic write.
- `<data>/media/workflows/downloaded-models.json`: list of `{ path, bytes, mtimeMs, sha256, usedBy: [{ workflowId, version, mode }] }`. Atomic write.
- Config `mediaGeneration.activeWorkflows`.
- Download manager `downloads/manifest.json` entries gain optional `root` (`comfyui_models`), `rescan: false`, `onSourceChange: 'restart'`, `failure`, `group` (`mgwf:<mode>:<key>`). Old entries read as today.
- No new SQLite table. Jobs keep their record shape; `workflow` gains `id`.
- Shipped: `src/media/workflows/manifest/default-workflows.json`; the decision record at `docs/decisions/media-generation-workflows-defaults.md` (force-added, `/docs/` is ignored), with the owner's sign-off line before release (MGWF-C-004.5).

## 5. The capabilities read, for media-generation/chat (MGWF-C-060)

The chat target is built in parallel and its generation panel reads this. It should code against the types in `turbollm/src/contract/media-workflows.ts` (`@contract/media-workflows` in the web build) and the hook `useWorkflowCapabilities()` from `web/src/lib/mgwf-queries.ts`. The first implementation step of this target lands that contract file, the read route and the event, so the chat branch can merge it early (this resolves the chat plan's SF-20 option 1).

**Route:** `GET /api/v1/media-generation/workflows/capabilities` (capability `media:generate`), the same on the Turbo Link façade `GET /api/link/v1/media-generation/workflows/capabilities`. On a forwarding device the local route answers the media host's read (MGWF-C-060.3) or `503 forward_unreachable`.

**Event:** `mgwf.capabilities` on `/api/v1/events` (and the façade's events), data `{ change, capabilities }`, sent first right after `mgen.snapshot` with `change: 'snapshot'`, then whole again on each change with `change` one of `readiness`, `active`, `version_in_effect`, `workflows`, `models`. Download byte progress is `mgwf.download` (at most once a second per file); chat can ignore it.

```ts
export type WorkflowMode = 'text_to_image' | 'text_to_video' | 'image_to_image' | 'image_to_video'
export type WorkflowField = 'prompt' | 'negative_prompt' | 'input_image' | 'width' | 'height' | 'length' | 'seed' | 'steps'
export type ReadinessState = 'ready' | 'models_missing' | 'nodes_missing' | 'invalid' | 'not_checked'

export type WorkflowCapabilities = {
  /** The media host's machine name when read through a forwarding device; null on the host itself. */
  host: string | null
  modes: Record<WorkflowMode, ModeCapabilities>
}

export type ModeCapabilities = {
  /** The workflow a submission naming no workflow uses. */
  active: string
  /** Default first, then imported by name. */
  workflows: WorkflowCapability[]
  /** Settings > Workflows only (chat ignores): download route, set progress, removal offer, manual list. */
  models: ModeModels
}

export type WorkflowCapability = {
  id: string // `default.<mode>` for a default, stable across versions
  kind: 'default' | 'imported'
  name: string
  version: number // for a default: the version in effect
  readiness: Readiness
  /** Every one of the eight fields, always present. */
  fields: Record<WorkflowField, FieldCapability>
  /** When width and height are supported: three presets, exactly one default. */
  presets: SizePreset[] | null
  /** Video modes: frames per second and the frame rule. */
  frames: { fps: number; rule: { multiple: number; offset: number } } | null
  /** Defaults only: a newer shipped version waiting for its models (MGWF-C-005). */
  waiting: { version: number; readiness: Readiness } | null
}

export type FieldCapability =
  | { supported: false }
  | { supported: true; min?: number; max?: number; default?: number | null; multiple?: number }
// width, height: min, max, default (the default preset's side), multiple
// length: min, max, default in seconds; seed: min, max, default null (drawn); steps: min, max, default
// prompt, negative_prompt, input_image: supported only

export type SizePreset = { name: 'square' | 'portrait' | 'landscape'; width: number; height: number; default: boolean }

export type Readiness = {
  state: ReadinessState
  missingModels: { name: string; folderKind: string }[]
  missingNodes: string[]
  /** For `invalid`: the `mgwf.` string key of the reason (for example `mgwf.import.error.no_output`). */
  reason: string | null
}
```

How chat uses it: the panel's mode picks `modes[mode]`; the workflow select lists `workflows` (`active` selected); the size choices are `presets` (plus custom within `fields.width`/`fields.height`); length shows `fields.length` min, max and default; a field with `supported: false` is the parent's `string:mgch.panel.field_unused`; local checks use the ranges, and the daemon's resolver is the authority. A job names a workflow with the parent's submit field `workflow_id` (the ID above). The chat's forced send and tools should submit through `media.intake.accept(...)` (section 3), which resolves against the workflow and holds the acceptance lock, rather than `takeSubmission` + `jobs.submit`.

## 6. Entry points the tests drive

All on the real daemon (`bootTestDaemon` / `bootMediaDaemon` with media boot options) and the real web UI. No screen or class exists only for tests.

### HTTP (`/api/v1/media-generation/workflows`, credential middleware as in section 3)

| Contract call (checks.md) | Route | Capability |
|---|---|---|
| `capabilities` | `GET /capabilities` | `media:generate` |
| `recheck` | `POST /recheck` | `config:write` (SF-35) |
| `import_file` | `POST /imports` multipart (`file` part, its file name) → `{ importId, name, nodes, proposals: Record<mode, mapping>, ranges, readiness }`, or `400` with `{ error: { code: 'mgwf.import.error.*', params } }` | `config:write` |
| `save_import` | `POST /imports/:importId/save` `{ mode, name, mapping, ranges, frames? }` → the record, or `400` listing every mapping or range problem | `config:write` |
| `edit` | `PATCH /workflows/:id` `{ name?, mapping?, ranges?, frames?, replacementId? }` → record with the next version; `403` for a default | `config:write` |
| `replace_file` | `POST /workflows/:id/replacement` multipart → `{ replacementId, nodes, mapping (kept targets), problems (missing targets) }`; saved by `edit` with `replacementId` | `config:write` |
| `delete` | `DELETE /workflows/:id` | `config:write` |
| (edit dialog) | `GET /workflows/:id/editable` → nodes, mapping, ranges | `config:write` (SF-35) |
| `choose_active` | `PUT /active/:mode` `{ workflowId }` | `config:write` |
| `download_offer` | `GET /models/:mode/offer` → `{ key, files[{ name, folderKind, bytes, source, licence }], total, free, destination }`, refused for an imported workflow or the manual route | `config:write` |
| `download_accept` | `POST /models/:mode/downloads` `{ key }` (any client key; a repeat adds nothing) | `config:write` |
| `download_pause` / `_resume` / `_cancel` / `_retry` | `POST /models/:mode/downloads/{pause,resume,cancel,retry}` (the mode's set) | `config:write` |
| `remove_offer` / `remove_accept` | `GET /models/:mode/removal`, `POST /models/:mode/removal` (`409 mgwf.remove.busy` while a job uses a file) | `config:write` |
| `submit`, `status`, `queue_snapshot` | parent routes; `workflow_id` names a workflow | `media:generate` |
| `chat_model_download`, `_cancel`, `_resume` | existing `/api/v1/downloads` routes | `downloads:*` |

Turbo Link façade: `GET /api/link/v1/media-generation/workflows/capabilities` only. No write route is mounted there, so every write from a linked device is refused whatever its grant (MGWF-C-070.4).

### Event channel

`GET /api/v1/events` (and the façade's): `mgen.snapshot`, then `mgwf.capabilities { change: 'snapshot', capabilities }`, then `mgwf.capabilities` on each change and `mgwf.download { mode, set: { state, received, total, percent }, files: [{ downloadId, name, folderKind, state, received, total, bytesPerSec, failure }] }`. The existing `mgen.availability` carries the backend ready transition.

### Boot and harness seams

- `MediaBootOptions.workflowManifest`: a manifest file path (the checks' "manifest seam"); an update is `rebootOnDataDir` with another `fixtures/manifest-*.json`.
- `MediaBootOptions.workflows`: the parent's legacy override, unchanged.
- `MediaBootOptions.clock`: also drives the availability watch and the progress cadence.
- comfy-stub needs `GET /object_info` from `fixtures/object-info.json` with removable node types and loader options filled from comfy-install's `models/<folder kind>/` at each request, recording each request. **It must be opt-in** (a stub option), so the parent's comfy-stub tests keep a stub with no listing (section 9).
- model-host stub at `models.mgwf.test`: the download manager's requests go through `setDownloadGetForTests` (`downloads.ts:126`) or net-capture's name routing; the workflow code adds no network seam of its own.
- small volume: a real size-limited volume for comfy-install's `models/`; the disk rule reads `statfs`.
- the ComfyUI install: through `comfyui.gatePath` (`<install>/custom_nodes/turbollm_gate`, see RP-10) and SF-29's install location.

### Web test IDs (`specs/media-generation/workflows/validation/test-ids.json`)

| Test ID | Element | Where |
|---|---|---|
| `mgwf.section` | section root, drop target | `WorkflowsSection` in Settings > Media generation (`?section=media_generation`) |
| `mgwf.row.text_to_image` … `mgwf.row.image_to_video` | mode row root | `ModeRow` |
| `mgwf.row.active`, `.default_badge`, `.readiness`, `.previous_version`, `.set_progress`, `.models_download`, `.models_remove`, `.manual_list`, `.manual_file`, `.recheck`, `.download_done` | row parts (`within:` the row) | `ModeRow` |
| `mgwf.workflow.item`, `.name`, `.version`, `.readiness`, `.choose_active`, `.edit`, `.reimport`, `.delete` | per workflow inside its row; a default item renders no edit, reimport or delete element at all | `WorkflowItem` |
| `mgwf.delete.dialog`, `.accept` | delete confirmation | `DeleteConfirmDialog` |
| `mgwf.import.action`, `.file_input`, `.mode`, `.name`, `.save`, `.error`, `.drop_message` | import button, hidden file input, dialog fields, errors, drop notice | `WorkflowsSection`, `MappingDialog` |
| `mgwf.mapping.dialog`, `.readiness`, `.field.<field>` ×8, `.target` (`data-node`, `data-input`, text `node <id> <input>`), `.target.remove`, `.target.picker`, `.add_target`, `.unmapped`, `.error`, `.node_label` | mapping step | `MappingDialog` |
| `mgwf.range.min`, `.max`, `.default`, `.fps`, `.frame_rule`, `.error` | inside each field block | `MappingDialog` |
| `mgwf.confirm.dialog`, `.file`, `.total`, `.destination`, `.source`, `.licence`, `.accept`, `.decline`, `.error` | download confirmation | `DownloadConfirmDialog` |
| `mgwf.download.file`, `.progress`, `.speed`, `.status`, `.pause`, `.resume`, `.cancel`, `.retry` | per file inside the row | `DownloadFileLine` |
| `mgwf.remove.dialog`, `.file`, `.shared`, `.total`, `.kept_note`, `.accept`, `.decline`, `.busy`, `.result` | removal confirmation and result | `RemoveConfirmDialog`, `ModeRow` |
| `mgwf.managed_on_host` | Android target's read-only notice; rendered by `WorkflowsSection` when the daemon is a forwarding device | `WorkflowsSection` |
| `downloads.panel`, `downloads.item` | existing Downloads panel and rows | `DownloadsPanel.tsx` (Models > Discover) |

## 7. Method-to-entry-point mapping

| Method | Criteria | Entry points driven | Layer under test |
|---|---|---|---|
| flow:mgwf-fresh-install-rows | C-001.1, .2 | Settings UI rows, `capabilities`, manifest seam | manifest, catalog, `ModeRow` |
| flow:mgwf-update-same-models | C-002.1 | reboot with v2 manifest, submit, comfy-stub graph | version in effect, resolve |
| flow:mgwf-update-keeps-choices | C-002.2 | import, choose, reboot, capabilities, submit | store, active choices |
| flow:mgwf-update-new-model | C-002.3, C-005.2 | reboot, Settings row | readiness, kept copy, `ModeRow` |
| flow:mgwf-default-row-controls | C-003.1 | Settings items, a11y tree | `WorkflowItem` |
| contract:mgwf-defaults-read-only | C-003.2 | `delete`, `edit`, `replace_file` on `default.<mode>`, reboot | catalog refusals |
| measure:mgwf-defaults-ready-on-target-comfyui, measure:mgwf-default-vram | C-004.1, .4 | release build on the reference machine | **not runnable here** (real ComfyUI, GPU) |
| contract:mgwf-manifest-built-in-nodes, -licences, -matches-decision-record | C-004.2, .3, .5 | a unit test over the shipped manifest, the captured listing and the decision record | manifest checks (**blocked on the owner's model sign-off**, section 11) |
| flow:mgwf-fallback-previous-version, -skipped-version, -survives-restart | C-005.1, .3, .4, .5 | submit, `download_accept`, events, reboot, crash image | version in effect, defaults store, resolve |
| contract:mgwf-readiness-states | C-010.1-.3, .5, .6 | import, `recheck`, comfy-stub node removal, capabilities | readiness, node listing |
| flow:mgwf-readiness-comfy-stopped | C-010.4, C-011.1 | Settings rows, comfy start, events | availability watch, node listing |
| flow:mgwf-recheck-after-manual-copy | C-011.2 | `mgwf.row.recheck` | node listing |
| contract:mgwf-submit-not-ready | C-012.1, .2 | submit, queue snapshot | resolver |
| flow:mgwf-download-confirmation, -no-download-without-confirmation | C-020.1-.4 | Settings confirm dialog, net-capture, model-host stub | `model-downloads`, R1 |
| flow:mgwf-download-only-missing, -confirm-twice | C-021.1-.3 | `download_accept` ×n, Downloads panel | download plan, keyed accept, manager dedupe |
| flow:mgwf-disk-guard | C-022.1-.4 | accepts at set free space, chat model downloads, Try again | start guard in the manager (R1) |
| flow:mgwf-download-progress, -progress-remote | C-023.1-.3 | rows sampled in two browsers, Downloads panel, events | `mgwf.download`, set progress |
| flow:mgwf-pause-resume-cancel, -network-drop, -restart, -source-changed, -checksum, -disk-full | C-024 to C-027 | set actions, model-host stub controls, reboot, volume fill | manager (R1: failure codes, source-change restart) |
| flow:mgwf-manual-placement | C-028.1-.3 | rows for three addresses, forced `download_accept` | destination, locality |
| flow:mgwf-download-makes-ready | C-029.1 | accept, events, comfy-stub listing log, rescan event absent | recheck after verify, `rescan: false` |
| flow:mgwf-imported-no-download, contract:mgwf-imported-addresses-not-requested | C-030.1, .2 | rows, `download_offer`, net-capture | manual route, no fetch of file addresses |
| flow:mgwf-remove-models, -keeps-user-files, -busy, -not-offered | C-031.1-.9 | removal dialog, `remove_offer`/`remove_accept`, concurrent submit | removal, downloaded-files record, acceptance lock |
| flow:mgwf-import-text-to-image, contract:mgwf-import-limits-and-names | C-040.1-.5 | Settings import, `save_import`, `edit` | import name, store |
| contract:mgwf-import-file-refusals, measure:mgwf-import-hostile-files | C-041.1, C-042.1-.6 | `import_file` with fixture and `--large` files | import file (the measure needs a release build) |
| flow:mgwf-mapping-proposal, -two-targets, -save-rules | C-043, C-044 | mapping dialog, submit, comfy-stub graph | proposal, mapping check, resolve |
| contract:mgwf-unsupported-field-ignored | C-045.1 | submit naming the workflow | resolve |
| flow:mgwf-ranges-and-defaults, contract:mgwf-preset-fitting | C-046, C-061.2, .3 | mapping dialog ranges, capabilities | ranges, presets |
| contract:mgwf-edit-versions, flow:mgwf-reimport-missing-target, contract:mgwf-job-fixed-at-acceptance, flow:mgwf-delete-active | C-047, C-048 | `edit`, replace in the UI, delete dialog, held comfy-stub | store versions, fixed graph on the job |
| flow:mgwf-import-readiness | C-049.1, .2 | import with ComfyUI up and down | node listing during import |
| contract:mgwf-active-choice, flow:mgwf-choose-not-ready, contract:mgwf-named-workflow | C-050, C-051 | `choose_active`, reboot, submit with `workflow_id` | active choices, resolver |
| contract:mgwf-capabilities-read | C-060.1, .2, C-061.1, C-045.2 | `capabilities` | catalog read |
| flow:mgwf-capabilities-forwarded, -push | C-060.3-.5 | link-pair reads, events on H and F | forwarded capabilities, relay |
| contract:mgwf-size-resolution, -length-resolution, -seed-steps, -values-reach-graph | C-062-065 | submit, comfy-stub graph and upload | size, frames, resolve, ComfyUI backend |
| contract:mgwf-capability-routes, flow:mgwf-link-read-only | C-070.1-.5 | every write as R1/R2/T1/T2 | auth mapping, façade route set |
| inspect:mgwf-file-privacy, flow:mgwf-markup-as-text | C-071.1, .2 | log and telemetry probe; node label in the dialog | workflow log, React text rendering |
| a11y:mgwf-keyboard-and-labels, -confirmation-focus, -download-announcements | C-072.1-.4 | keyboard, a11y tree, live region log | section, dialogs, announcer |
| inspect:mgwf-strings-from-keys, flow:mgwf-locale-numbers | C-073.1, .2 | pseudo-locale catalogue, de-DE | `mgwf-strings.ts`, parent formatters |
| flow:mgwf-web-drop-file, -web-remote-import | W-001.1-.3 | drop on `mgwf.section`, remote browser | `WorkflowsSection`, `lib/mgwf-api.ts` |

## 8. Order of work

1. Contract types, `GET /capabilities`, `mgwf.capabilities` with the manifest defaults only (unblocks chat).
2. Pure domain modules against their vector files.
3. Manifest, store, active choices, version in effect, node listing, availability watch, resolver in the intake (section 9 kept green at every step).
4. Import, mapping, edit, replace, delete routes and the Settings section.
5. Download manager refactor R1 under its own tests, then model downloads, record and removal.
6. Access, privacy log lines, accessibility, strings, drop.

## 9. Keeping the parent's verified tests green

The parent's tests (`src/media/test/*.test.ts`, 58 files) run on comfy-stub and on the test backend. With this feature:

- **No listing on the parent's comfy-stub.** The listing is opt-in in the stub (section 6), and a ComfyUI that answers but gives no usable listing reads `not_checked` (SF-26), so parent jobs are accepted and run as today. Without this, every parent comfy-stub job would read `models_missing` against the real shipped manifest and be refused.
- **Test backend.** It has no `nodeListing`, so its workflows read `not_checked` (SF-26).
- **Graphs.** Jobs with no override run the shipped manifest's graph; the parent's assertions on comfy-stub prompts check counts, seeds and ignored text, which still hold. `MGEN-C-013.4` keeps its override through `MediaBootOptions.workflows` (legacy path, parent graph).
- **`workflow_id: 'default'`.** `jobs-submission.test.ts:150` (MGEN-C-010.2) submits it; MGWF-C-051 refuses an unknown ID, and the default IDs are `default.<mode>`. That test then fails. It needs a decision (SF-28) before code.
- **Values that move.** The default video length becomes 3 s (parent built-in 4 s); parent tests that send `length_s: 4` stay inside 1 to 5. Text to video default size stays 832 × 480; text to image stays 1 024 × 1 024. Seeds stay inside the parent range.
- **Downloads tests.** The disk rule change (R1) is stricter for chat model downloads too (paused and errored rows with a partial file count; the margin applies to the sum). Existing `downloads*.test.ts` cases that encode the old rule change meaning by spec (MGWF-C-022, `sg-003` to `sg-005`); those test edits belong to the test author's commit.

## 10. Refactors this plan depends on (proposals, each under tests first)

- **R1. Download manager: a second root, per-row options, failure codes, the spec's disk rule, a row observer** (`downloads.ts`). `enqueueGroup({ root, files[{ url, dest, bytes, sha256 }], group, rescan: false, onSourceChange: 'restart' })` checks the whole group once against `domain/start-guard.ts`, creates no row on refusal, and skips a dest a live row holds. `assertInsideModelDir` (`:1628`) becomes `assertInsideRoot(root, destDir)`. Rows carry `failure: 'network' | 'checksum' | 'insufficient_disk' | 'source_changed' | 'other'` set where `error` is set today (`ENOSPC`/`EDQUOT` → `insufficient_disk`, `:1331`; `checksum_failed` → `checksum`; a transport error after bytes → `network`). A row with `onSourceChange: 'restart'` restarts from zero on a changed version (`:968-982` refuses with `file_changed` today; HF rows keep that). `finish` (`:1147`) skips `requestRescan` for `rescan: false`. `assertDisk` (`:763-779`) and `unwrittenOnVolume` (`:782-794`) apply the start-guard rule to every row: queued, downloading, paused, and errored with a `.part`, margin on the sum, checked at enqueue, run start (`:1041`) and resume (`:688`). An `onRowChange(rec)` observer for state changes. Safety net: `downloads*.test.ts` unchanged except the disk-rule cases (section 9). Size: one file plus its tests; every model download depends on it. SB-9 and SB-10 sit inside this change and are fixed only if the owner decides so.
- **R2. Workflow resolution in the intake, behind a port** (`submission-intake.ts`, `job-routes.ts`, new `job-intake.ts`). Safety net: `vectors-submission.test.ts`, `jobs-submission.test.ts`, `jobs-lifecycle.test.ts`.
- **R3. Optional `nodeListing` on the backend contract and `objectInfo` on the ComfyUI client.** Safety net: the parent's backend tests.
- **R4. A second first event in the relay.** Safety net: `progress-events.test.ts`, `mgen-events.test.tsx`.
- **R5. One rule above the media rule in `requiredCapability`.** Safety net: `access-*.test.ts`, `auth*.test.ts`.
- **R6. One locality helper with the host name** (SF-32). Safety net: `vectors-shares-gpu-default.test.ts`.

Larger refactors stay out of this diff: RP-1 (SettingsScreen), RP-10 (`gatePath` comment), RP-8 (`requiredCapability` table), RP-32 (download manager split), RP-33 (untyped ComfyUI client errors), RP-34 (the legacy workflow override and graph). None blocks this feature.

## 11. Behaviour this plan does not decide (blocked until the owner answers)

Written in `SPEC-FEEDBACK.md`. No production code is written for these until answered; the rest can be built.

- **SF-26**: readiness when the backend answers but its node listing cannot be read, and for a backend with no listing (test backend). Blocks the parent-compatibility rule of section 9 and part of MGWF-C-010/C-012.
- **SF-27**: the shipped default models. MGWF-C-004 leaves the choice to implementation within rules, with the owner's sign-off. Each candidate must be checked for an open, redistributable licence, built-in nodes and 12 GiB; this pass checked none. Candidates to evaluate, unverified: text to image FLUX.1 [schnell] (Apache-2.0) at fp8; text to video and image to video Wan 2.1 T2V 1.3B or Wan 2.2 TI2V 5B (Apache-2.0); image to image an instruction-edit model whose licence passes the rule (no candidate found yet that meets both the licence rule and 12 GiB). Blocks MGWF-C-004.* and the real shipped manifest; everything else runs on the test manifests.
- **SF-28**: the parent test that submits `workflow_id: 'default'`.
- **SF-29**: which setting is "the install location in Settings > ComfyUI".
- **SF-30**: a model download when the free space cannot be read.
- **SF-31**: the Downloads panel's and the Turbo Link downloads façade's controls on media model rows bypass `config:write`.
- **SF-32**: the host-name locality rule and the parent's `shares_gpu` default.
- **SF-33**: how fast the daemon notices a ComfyUI started outside TurboLLM.
- **SF-34**: manifest entries without ranges, defaults or presets.
- **SF-35**: what a browser without `config:write` sees in the Workflows section, and which capability `recheck` and the edit read take.
- **SF-36**: the refusal message for a too-deeply nested file.

## 12. Screen structure changes

Small, and inside existing screens:

- **Settings > Media generation** (existing category, `SettingsScreen.tsx:852-854`): a second section, Workflows, below the existing Media generation backend section; it opens modal dialogs (mapping, download confirmation, removal confirmation, delete confirmation). No new category, no new screen, no navigation change.
- **Models > Discover > Downloads panel**: test IDs only; media model rows appear there as ordinary rows (they already would).
- No change to the shell, chat or other Settings categories.

## Suspected bugs

Swept: `src/downloads/downloads.ts` (enqueue, cancel, pause, resume, disk guard, run, finish, rescan, error text), `src/media/queue/workflows.ts`, `submission-intake.ts`, `generation-queue.ts` (submit), `job-runner.ts`, `src/media/backend/comfyui/comfyui-backend.ts`, `comfyui-client.ts`, `comfyui-graph.ts`, `src/media/backend/contract.ts`, `src/media/media-jobs.ts` (availability, submit), `src/media/media-status.ts`, `src/media/media-module.ts`, `src/media/media-boot.ts`, `src/media/events/media-relay.ts`, `media-event-hub.ts`, `src/media/http/job-routes.ts`, `refusal.ts`, `route-access.ts`, `register-media.ts`, `src/media/domain/access.ts`, `shares-gpu-default.ts`, `values.ts`, `submission.ts`, `src/media/shares-gpu.ts`, `src/auth.ts` (`requiredCapability`, lanAuth remote branch), `src/api/lifecycle-routes.ts` (gate install), `src/config/config.ts` (ComfyUI and media blocks), `src/link/config-scope.ts` (writable leaves), web `lib/live-events.ts`, `lib/mgen-queries.ts`, `lib/mgen-stream.ts`, `media/mgen-events.ts`, `media/mgen-strings.ts`, `media/MediaGenerationSection.tsx`, `screens/SettingsScreen.tsx` (categories, media category), `screens/models/DownloadsPanel.tsx` (head). None is fixed in this plan; the owner decides each one. Numbering continues the chat plan's SB-4 to SB-7.

### Revision 18 sweep

**Swept for revision 18:**
- Daemon: `src/media/workflows/manifest/default-workflows.json`, `shipped-manifest.ts`, `domain/manifest.ts`, `domain/presets.ts`, `domain/values.ts`, `domain/workflow-record.ts`, `domain/ranges.ts`, `domain/capability.ts`, `domain/size.ts`, `domain/sides.ts`, `domain/readiness.ts`, `domain/version-in-effect.ts`, `defaults-in-effect.ts`, `workflow-catalog.ts` (`defaultNow`, `modeRead`, `publish`).
- Web: `web/src/media/workflows/ModeRow.tsx`, `WorkflowItem.tsx`, `WorkflowsSection.tsx`, `readiness-text.ts`, `use-workflow-access.ts`, `web/src/lib/mgwf-queries.ts`, `web/src/lib/config-access.ts`, `web/src/media/MediaGenerationSection.tsx` (head), `web/src/screens/SettingsScreen.tsx` (content pane, media category, Advanced section).

SB-8 to SB-12 below are from revision 13 and are unchanged. New: SB-13 to SB-15. None is fixed in this plan.

### SB-13: The kept copy of a default is never replaced while its version number stays the same

- **Location:** `turbollm/src/media/workflows/defaults-in-effect.ts:34` (`write` returns early when `lastDecision` and `keptCopy.version` are equal); `workflow-catalog.ts:109` (a kept copy with the shipped version is ignored) and `:121` (the write after each decision).
- **What the code does today:**
  - A kept copy is replaced only when its version number changes.
  - If a build ships a default whose content changed under the same version, the data folder keeps the old record (old graph, presets and mapping) as the kept copy.
  - While versions are equal it is ignored, so nothing looks wrong.
  - The first time a later version waits for its models, `defaultNow` falls back to that stale copy, not to the version the user last ran.
- **Why it looks wrong:** MGWF-C-101 says the kept copy is "the default version last in effect (graph, mapping, ranges, presets, frame settings and model file list)". MGWF-C-005 says jobs run the previous version, meaning the one the user had. This revision changes the text to image graph from 1 024 to 512. Without a version bump (R18.2 bumps it), every existing data folder would keep the 1 024 graph as its fallback.
- **How to reproduce:**
  1. Boot with a manifest whose text to image entry is version 1 with `EmptyLatentImage` 1 024, comfy-stub ready. `defaults/text_to_image.json` is written.
  2. Reboot on the same data folder with a version 1 entry holding 512, ready. The file still holds 1 024.
  3. Reboot with a version 2 entry that needs an absent LoRA, and submit a text to image job. comfy-stub receives width 1 024, not 512.
- **Severity:** Low to Medium. It becomes live whenever a default changes without a version bump, and it is silent.

### SB-14: The Workflows section shows nothing, and no message, when the capabilities read fails

- **Location:** `turbollm/web/src/media/workflows/WorkflowsSection.tsx:78` (rows render only when `capabilities.data` exists; `capabilities.error` is never read); `web/src/lib/mgwf-queries.ts:13-20` (`retry: false`).
- **What the code does today:**
  - When `GET /api/v1/media-generation/workflows/capabilities` fails, the section shows its heading (and Import workflow for a writer) and no mode cards, with no text saying why.
  - Failure cases include a forwarding device whose link is down (`503 forward_unreachable`), a daemon error, or a credential without `media:generate`.
  - It retries only on the 15 s poll while the event stream is down.
- **Why it looks wrong:** a failure is swallowed. MGWF-C-060.3 says that with the link cut the read reports the host as unreachable, but the screen shows an empty section that looks like "no workflows". The user has no way to tell a fault from an empty state.
- **How to reproduce:** in the web suite, `installWorkflowDaemon` answering the capabilities route with `503 {"error":{"code":"forward_unreachable"}}`. Open Settings > Media generation. `mgwf.section` has no `mgwf.row.*` and no visible error text. On a device: the Android app forwarding to a host whose link is cut.
- **Severity:** Low to Medium (misleading empty screen, no recovery hint).

### SB-15: Import workflow is offered on a forwarding device until its capabilities read arrives, and for good when that read fails

- **Location:** `turbollm/web/src/media/workflows/use-workflow-access.ts:10` (`access === 'write' && !host`, where `host` is `capabilities.data?.host`, `undefined` while pending or failed); `WorkflowsSection.tsx:24`, `:63` (the Import control and the drop handler follow `mayWrite`).
- **What the code does today:**
  - The write decision treats "no read yet" as "not a forwarding device".
  - On the phone (owner credential on its own daemon), Import workflow shows and the section accepts a dropped file until the read arrives.
  - If the read fails (SB-14, link cut), Import workflow stays and opens the file picker. Where the import then goes (the phone's own daemon) was not traced.
- **Why it looks wrong:** MGWF-A-001.2 and MGWF-C-070 say a linked device's screen has no import control and dropping does nothing. The rule is decided on missing data.
- **How to reproduce:** web suite with the fake daemon's `whoami` granting `config:write` and the capabilities read held pending (or answered 503). `mgwf.import.action` is present. Answer the read with `host: "studio-desk"`: it disappears.
- **Severity:** Low to Medium (a write control shown where the spec forbids it; the follow-on write path is unverified).

### SB-8: A ComfyUI started or stopped outside TurboLLM is noticed only when some client happens to read availability

- **Location:** `turbollm/src/media/media-jobs.ts:31-43` (availability is read, and `mgen.availability` published, only inside `availability()`); nothing in `src/media` reads it on a timer (`grep setInterval src/media` finds none); `web/src/lib/mgen-queries.ts:12-20` with `web/src/lib/live-events.ts:22`, `:35-37` (while the event stream is open the status query polls every 30 s).
- **What the code does today:** the daemon learns a new availability only when a client reads status or availability, or a job submits or starts the backend. With one browser open it learns within up to 30 s; with only an event-stream subscriber that never reads (a script, the chat card), it never learns.
- **Why it looks wrong:** MGEN-C-004 says state changes "are also sent on the event stream" and MGEN-C-110 says availability is "refreshed on change"; MGEN-C-004.2 ("without the client polling") passes today only because its test starts ComfyUI through the daemon's own launcher, which publishes `starting` and then reads availability.
- **How to reproduce:** boot with a ComfyUI address of a stopped comfy-stub; subscribe to `/api/v1/events` with a client that never calls a read route; start comfy-stub by hand. No `mgen.availability` event arrives (wait 60 s). Open Settings in a browser: the change arrives at the first 30-second status poll.
- **Severity:** Low for the parent; it blocks MGWF-C-011.1 (rows change from `not_checked` when ComfyUI starts). The `availability-watch.ts` service of this plan fixes it if the owner agrees (SF-33).

### SB-9: The download disk guard lets a download start when the free space cannot be read

- **Location:** `turbollm/src/downloads/downloads.ts:763-770` (`statfsSync` in a `try`; the `catch` returns, "can't measure → don't block").
- **What the code does today:** when `statfsSync` throws (a path on a volume that refuses it, a network share, a permission error on the folder), the check is skipped and the download starts with no free-space check at all.
- **Why it looks wrong:** the guard exists so a download never fills the disk holding the config and the SQLite database (its own comment, `:758-762`). A failed reading is an unknown, not "enough". The failure is also invisible: nothing is logged.
- **How to reproduce:** in a unit test, make `statfsSync` throw for the destination (for example a model folder whose parent denies `stat`, or a stubbed `statfsSync`), then enqueue a file larger than the volume's free space: the row is created and starts. On a real machine: a model folder on an SMB share whose server does not answer `statfs`.
- **Severity:** Low to Medium (rare, but the result is a full disk). For model downloads of this feature the rule must be decided (SF-30).

### SB-10: The disk guard ignores paused and errored downloads and applies the 1.1 margin only to the file being checked

- **Location:** `turbollm/src/downloads/downloads.ts:772` (`need = size * 1.1`, compared with `free - unwritten`), `:786-787` (`unwrittenOnVolume` skips every row that is not `queued` or `downloading`).
- **What the code does today:** the check is `free - (remaining bytes of other queued and downloading rows) ≥ size × 1.1`. A paused row (every row after a restart is paused, `restore()`), and an errored row keeping its `.part`, count for nothing, although their Resume will write their remaining bytes; and the margin covers only the new file's bytes, not the others'.
- **Why it looks wrong:** the space a paused or errored download still needs is given away. Example: 45 GB free, a paused download with 40 GB still to write; a new 30 GB download passes (45 ≥ 33, the paused row counts for nothing) and fills its 30 GB. The paused download's Resume is then refused for disk space (15 GB free), so the user's partial file can no longer be finished without freeing space they were never warned about. And with several files the 10 % margin covers only the new file's bytes, so the disk can end with less headroom than the rule promises (the guard's comment, `:758-762`, says the margin protects the config and SQLite writes beside the models). MGWF-C-022 and MGWF-C-107 state the rule this code should follow for model downloads (every unfinished download, margin on the sum).
- **How to reproduce:** in a unit test with a stubbed `statfsSync` reporting 45 GB free, put a paused row with 40 GB remaining on the volume, then enqueue a 30 GB file: it is accepted. Vector cases `mgwf_download_plan/dp-010`, `dp-011`, `dp-012` and `mgwf_start_guard/sg-001`, `sg-002` describe the expected refusals.
- **Severity:** Low to Medium (a stranded partial download; less headroom than promised). Inside refactor R1; this feature needs the new rule for its own criteria.

### SB-11: A prompt ComfyUI refuses ends the job as "cannot be reached" and leaves the uploaded input image in ComfyUI

- **Location:** `turbollm/src/media/backend/comfyui/comfyui-backend.ts:99-104` (`accept`: the input is uploaded at `:101`, then `queuePrompt` at `:103`; nothing removes the upload if `queuePrompt` throws), `comfyui-client.ts:92` (any non-2xx answer throws a plain `Error`), `turbollm/src/media/queue/job-runner.ts:42-44` (any rejection of `accept` fails the job with category `backend_unreachable`).
- **What the code does today:** when ComfyUI answers `/prompt` with 400 (its validation: a model name not in the loader's list, an unknown node type, a bad value), the job ends `failed` with `backend_unreachable` and the reason "ComfyUI cannot be reached at the configured address", and for an image mode the uploaded input stays in ComfyUI's input folder.
- **Why it looks wrong:** ComfyUI was reached and answered; the category the user sees sends them to check the address. MGEN-C-014 has `backend_failed` for an error ComfyUI reports, and MGEN-C-082 removes the inputs TurboLLM uploaded once the prompt has ended. With this feature the case becomes routine: a workflow accepted while it read `not_checked` (MGWF-C-012.2) whose model is missing is refused by ComfyUI at `/prompt`.
- **How to reproduce:** comfy-stub answering `POST /prompt` with `400 {"error": {"type": "prompt_outputs_failed_validation"}, "node_errors": {...}}`; submit an image to image job. The job ends failed with category `backend_unreachable`; comfy-stub recorded an upload and no `POST /turbollm/input/delete`.
- **Severity:** Medium (wrong failure reason shown; input files accumulate in the user's ComfyUI).

### SB-12: A finished download silently replaces a file of the same name that appeared at the destination meanwhile

- **Location:** `turbollm/src/downloads/downloads.ts:1147-1149` (`finish`: `renameSync(part, rec.dest)`).
- **What the code does today:** the verified `.part` is renamed over `dest` whether or not a file now exists there. A file the user copied into the folder while the download ran is replaced without a word.
- **Why it looks wrong:** the user's file is lost. For this feature it is also recorded as a file TurboLLM downloaded (MGWF-C-111), so a later removal deletes it; MGWF-C-031 promises files the user placed are never deleted.
- **How to reproduce:** start a throttled download of `x.safetensors` into a folder; while it runs, copy a different `x.safetensors` into that folder; let the download finish. The copied file is gone, replaced by the downloaded one.
- **Severity:** Low (needs a same-name copy during the download), but the loss is irreversible.
