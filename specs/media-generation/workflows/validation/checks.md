# Checks · media generation workflows

How every criterion of `common.md`, `web.md` and `android.md` of media-generation/workflows is observed. Each method names the criteria it proves, its preconditions, its steps and what is observed. Steps use the harness vocabulary below and the parent's (`specs/media-generation/validation/checks.md`, Harness), select UI by test ID only (`test-ids.json`) and take text from the spec's Strings table (`${string:<key>}`), so the test author can bind them to any stack. Rules with many cases are vectors in `vectors/`, checked by the `tools/reference/mgwf_*.py` references; a flow or contract that cites a vector case must observe the same outcome in the running app.

Pass rules for every method: a criterion passes only when every listed observation holds in one run; a timeout, a missing event or a harness error is a failure, never a skip. Limits come from the Values table (`value:<key>`), never from the method.

## Harness

Everything in the parent's harness (comfy-stub, comfy-install, contract client, event log, net-capture, storage probe, browser driver, link-pair, restarts) is used as defined there, plus:

- **fixtures**: `fixtures/` is written by `python3 -B tools/reference/mgwf_fixtures.py` (`--check` fails on drift). `fixtures/graphs/*.json` are ComfyUI API-format graphs; `fixtures/object-info.json` is a node definition listing in ComfyUI's format for the node types those graphs use; `fixtures/manifest-*.json` are test manifests in the shape of MGWF-C-102, each entry stating its model's native size and its presets (the image modes at 512 × 512, `value:mgwf.native.sd15`, with their graphs holding it; the image to image default maps width and height to its scale node 14); `fixtures/cards-*.json` are Workflows section states (per mode the active workflow and each workflow's kind, name, version, readiness and waiting version) that the layout goldens render and the app's test hook loads by name. Import boundary files (`at-limit.json`, `over-limit.json`, `nodes-at-limit.json`, `nodes-over-limit.json`, `deep-nesting.json`, `long-string.json`) and the model files are written at test time by `--large <dir>` and `--models <dir>` and never committed.
- **comfy-stub listing**: comfy-stub serves its node definition listing from `fixtures/object-info.json`, with node types the test removes left out, and fills each loader input's options from the files present in comfy-install's `models/<folder kind>/` at the moment of each listing request (MGWF-C-029's assumption). It records every listing request with its time, and every submitted graph.
- **shipped manifest run**: the test build with the manifest seam left unset, so the daemon reads the manifest bundled into the build, and comfy-stub listing every model file that manifest names as present.
- **section state hook**: a test hook that makes the daemon's capabilities read (and so the Workflows section) report a `fixtures/cards-*.json` state by name, as the readiness, versions and waiting versions it lists; used only by golden:mgwf-section-layout, never to reach a state a flow drives for real.
- **layout probe**: reads, from the running page, each test ID's border box in CSS pixels, its computed font size, weight, colour, letter case and letter spacing, a button's computed height, font, colours and border, an element's content width against its box width, the order of elements inside a container, the document's scroll width, and the visible text and accessible name of an element.
- **manifest seam**: the test build reads its shipped default manifest from a path the harness sets before start, so an app update is a daemon restart with another `fixtures/manifest-*.json`. The app version number moves with the manifest file.
- **model-host stub**: an HTTP server the daemon reaches as `models.mgwf.test` (net-capture routes the name to it). It serves the `--models` files at the manifest addresses with byte ranges and a strong ETag per file version, and can, per file: throttle to a set rate, cut the connection after a set byte count, switch to the `.v2` content with a new ETag, or serve the `.bad` content under the right name. It records every request (path, range, `If-Range`, time).
- **small volume**: a size-limited file system mounted as comfy-install's `models/` folder (a disk image or RAM disk), with a test-set free space, which the test can fill or free mid-download by writing or deleting a filler file. The daemon's chat model folder can be put on the same volume.
- **workflow calls** of the contract client: `capabilities` (the read of MGWF-C-060), `subscribe` (daemon event channel), `import_file` (bytes and file name), `save_import` (mode, name, mapping, ranges), `edit`, `replace_file`, `delete`, `choose_active`, `recheck`, `download_offer` (what the confirmation would list), `download_accept` (with the confirmation key), `download_pause`, `download_resume`, `download_cancel`, `download_retry`, `remove_offer`, `remove_accept`, and the parent's `submit`, `status` and `queue_snapshot`. Each runs as a chosen credential: owner key, remote-access credential with a grant, or Turbo Link token.
- **log and telemetry probe**: reads every daemon log file written during the run and captures every telemetry payload the daemon sends (the parent's inspect methods use the same probe).

## Feasibility in the shipped app

Checked at revision 6 against the code the criteria touch, and again at revision 11 for the changed rules (disk guard, ComfyUI address locality), so every check can fail for the reason it names:

- `turbollm/src/downloads/downloads.ts`: the existing download manager writes a `.part` beside the destination, resumes with Range guarded by `If-Range` on the server's strong validator, verifies SHA-256 before the final name, restores persisted rows as paused after a restart, runs `downloadConcurrency` files at once, and guards disk space (`assertDisk`, `unwrittenOnVolume`) as free minus the unwritten bytes of the other queued and downloading rows ≥ size × 1.1, on accept, at run start and on resume. Two things the criteria need are not there today and are new work, observable by these checks: destinations are confined to the chat model folders (`assertInsideModelDir`), so a ComfyUI `models/<folder kind>/` destination needs a new allowed root (flow:mgwf-download-confirmation observes the path); and a finished file requests the chat model folder rescan (flow:mgwf-download-makes-ready observes that none happens). The guard differs from MGWF-C-022 and MGWF-C-107 in two ways that are new work, each observable: it skips paused and errored rows (flow:mgwf-disk-guard's paused-row case and `mgwf_download_plan/dp-010`, `dp-011` fail on it), and it applies the 1.1 margin to the row's own bytes only, not to the sum of every unfinished download (the boundaries `dp-012` and `mgwf_start_guard/sg-001`, `sg-002` fail on it). Nothing in `turbollm/src` judges whether an address is one of this computer's own today (only loopback binds, `auth.ts`), so the LAN address rule of MGWF-C-028 and MGWF-C-107 is new work; flow:mgwf-manual-placement case C fails while a LAN address is treated as another machine.
- `turbollm/src/config/config.ts`: Settings > ComfyUI holds `enabled`, `gatePath` (the gate node's custom nodes folder), `url`, `reverseGate` and `cachePersist`; the install is the parent of `gatePath`, or the install location the parent feature adds (MGEN-C-003). Flows set the install through the gate path and, for MGWF-C-028.2, leave both unset.
- `turbollm/web/src/screens/SettingsScreen.tsx` and `turbollm/web/src/screens/settings/`: there is no Media generation > Workflows section yet; it is new UI, selected by test ID only. The existing Downloads panel is at the top of Models > Discover (`turbollm/web/src/screens/ModelsScreen.tsx`), selected as `downloads.panel`.
- `turbollm/src/link/capabilities.ts`, `turbollm/src/link/link-routes.ts`: grants are capability lists (`config:write`, `downloads:write`, `models:use` and the rest, plus the parent's `media:generate`); the Turbo Link route set is explicit, so a write route absent from it is refused to a linked device whatever its grant (MGWF-C-070.4 can fail if a workflow write is added to it).
- `android/composeApp/src/androidMain/kotlin/com/turbollm/app/DaemonWebView.kt`, `MainActivity.kt`: the Android app shows the phone daemon's web UI in a web view, so the phone's Settings > Media generation > Workflows is the same UI served by the phone daemon, driven by the browser driver's Android app view. The activity declares its configuration changes, so no rotation case is needed.
- `turbollm/src/comfyui/`: only the gate node template and version live here; the ComfyUI client, listing fetch and workflow store are new.
- Revision 16 (MGWF-C-066, MGWF-C-074, MGWF-C-112), checked against `turbollm/src/media/workflows/manifest/default-workflows.json`, `shipped-manifest.ts`, `domain/manifest.ts`, `domain/presets.ts`, and `turbollm/web/src/media/workflows/ModeRow.tsx`, `WorkflowItem.tsx`, `WorkflowsSection.tsx`, `turbollm/web/src/media/MediaGenerationSection.tsx` and `turbollm/web/src/screens/SettingsScreen.tsx`. The bundled manifest renders with the SD 1.5 checkpoint (`v1-5-pruned-emaonly.safetensors`) and its text to image graph holds 1024 × 1024 at node 5; no entry states a native size or presets, the manifest reader ignores both, and every default gets `value:mgwf.preset.image` or `value:mgwf.preset.video` from the Values table; the image to image default maps no width or height. So contract:mgwf-manifest-native-size, contract:mgwf-shipped-native-presets and contract:mgwf-shipped-default-size each fail on today's build for the reason they name (no native size, 1024 presets, 1024 graph and resolution, no image to image presets) and pass only once the manifest states 512 × 512 and the image defaults follow it; mapping the image to image default's size (as `fixtures/manifest-v1.json` does through a scale node) is the new work MGWF-C-066.3 implies, within MGWF-C-004's assumption that its output follows the input image when no size is asked. In the UI, each mode card repeats the readiness (beside the title in `mgwf.row.readiness`, again on every item's `mgwf.workflow.readiness` including the active one, and again above the missing files when models are missing), the version twice (in the `mgwf.row.active` line and as a bare number on the item), and Check again in a button row between the header and the list; the Workflows heading is 15 px sentence case while every other Settings section heading (`mgen.settings.section`'s, Appearance, Chat, ComfyUI) is the 13 px uppercase faint heading; the section adds its own top margin inside the content pane's section gap, so its gap differs from the gap between other sections, and `mgwf.import.action` is a primary button beside the heading rather than a secondary one at the header's end. flow:mgwf-card-content and golden:mgwf-section-layout fail on each of these. Every other Settings section is a bordered card in the content pane (`settings.content`) with the same gap, so the comparison references exist on every build. No orientation, window or platform setting stops any 074 layout from being shown at 1440, 820 or 390 px in either theme; the Android app view shows the same web UI (read-only, MGWF-A-001).
- No workflows decision record exists yet; MGWF-C-004 makes it at implementation. contract:mgwf-manifest-matches-decision-record reads it at the path the implementation commits and fails while it is missing.

## Methods

### flow:mgwf-fresh-install-rows
**Criteria:** MGWF-C-001.1, MGWF-C-001.2
**Preconditions:** fresh daemon data folder; manifest seam set to `fixtures/manifest-v1.json`; comfy-stub running with every manifest model present in comfy-install.
**Steps:**
```yaml
- ui: {open: "Settings > Media generation > Workflows"}
- forEach: {mode: [text_to_image, text_to_video, image_to_image, image_to_video]}
  do:
    - assertVisible: {id: mgwf.workflow.active_badge, within: "mgwf.row.$mode", text: "${string:mgwf.row.active_badge}"}
    - assertVisible: {id: mgwf.workflow.default_badge, within: "mgwf.row.$mode", text: "${string:mgwf.row.default_badge}"}
    - assertVisible: {id: mgwf.workflow.version, within: "mgwf.row.$mode", text: "${string:mgwf.row.version}"}
    - assertVisible: {id: mgwf.row.readiness, within: "mgwf.row.$mode", text: "${string:mgwf.readiness.ready}"}
```
**Observed:** exactly four cards, one per mode, titled with the `string:mgwf.mode.text_to_image`, `string:mgwf.mode.text_to_video`, `string:mgwf.mode.image_to_image` and `string:mgwf.mode.image_to_video` texts; in each card the item carrying `string:mgwf.row.active_badge` is that mode's manifest entry and also carries `string:mgwf.row.default_badge`, and the card's header badge shows its readiness (MGWF-C-001.1); each item's `mgwf.workflow.version` reads `string:mgwf.row.version` with the manifest entry's version, 1 (MGWF-C-001.2). Repeated with `manifest-v2-same-models.json` on a fresh data folder: the text to image row shows version 2, so the row reads the manifest rather than a constant. The capabilities read agrees with the rows.

### flow:mgwf-update-same-models
**Criteria:** MGWF-C-002.1
**Preconditions:** daemon run with `manifest-v1.json`, comfy-stub ready with every model present; one text to image job done on version 1.
**Steps:**
```yaml
- daemon: {restart: true, manifest: fixtures/manifest-v2-same-models.json}
- ui: {open: "Settings > Media generation > Workflows"}
- assertVisible: {id: mgwf.workflow.active_badge, within: mgwf.row.text_to_image}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox"}, save: job}
- waitForEvent: {job: $job, end: true}
```
**Observed:** the text to image card's active item reads `string:mgwf.row.version` with version 2 and the header badge reads ready; the job record names the default workflow with version 2, and comfy-stub received a graph whose sampler steps are 30 (the version 2 graph), not 25 (vector `mgwf_version_in_effect/ve-002`). The job done before the update still records version 1. The other three rows still show version 1.

### flow:mgwf-update-keeps-choices
**Criteria:** MGWF-C-002.2
**Preconditions:** daemon run with `manifest-v1.json`; `graphs/t2i-two-samplers.json` imported for text to image as "Two samplers" with its proposed mapping, steps range 10 to 40, and chosen active; an imported text to video workflow present but not active.
**Steps:**
```yaml
- api: {call: capabilities, as: owner, save: before}
- daemon: {restart: true, manifest: fixtures/manifest-v2-new-model.json}
- api: {call: capabilities, as: owner, save: after}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox"}, save: job}
```
**Observed:** in `after` the text to image active workflow is still "Two samplers", with the same ID, version, mapping, ranges and presets as in `before`; the imported text to video workflow is still listed and the text to video active choice is unchanged; the job records "Two samplers" and comfy-stub received its graph with the prompt in node 6 and one seed in nodes 10 and 11. Control: the text to image default's own entry in `after` shows version 2 waiting for its models, so the update did take place while the user's choice stayed.

### flow:mgwf-update-new-model
**Criteria:** MGWF-C-002.3, MGWF-C-005.2
**Preconditions:** daemon run with `manifest-v1.json`, comfy-stub ready with every version 1 model present and `mgwf_detail_lora.safetensors` absent; ComfyUI address local, install known.
**Steps:**
```yaml
- daemon: {restart: true, manifest: fixtures/manifest-v2-new-model.json}
- ui: {open: "Settings > Media generation > Workflows"}
- assertVisible: {id: mgwf.row.readiness, within: mgwf.row.text_to_image}
- assertVisible: {id: mgwf.row.waiting_version, within: mgwf.row.text_to_image, text: "${string:mgwf.row.waiting_version}"}
- assertVisible: {id: mgwf.workflow.version, within: mgwf.row.text_to_image, text: "${string:mgwf.row.version}"}
- assertVisible: {id: mgwf.row.models_download, within: mgwf.row.text_to_image}
```
**Observed:** the text to image default's version 2 reads `models_missing` listing `mgwf_detail_lora.safetensors` in the `loras` folder kind and no other file (MGWF-C-002.3, vector `mgwf_readiness/rd-009`); the default's item shows version 1 as `string:mgwf.row.version` (the version in use), the card names version 2 once in `string:mgwf.row.waiting_version`, and `string:mgwf.models.download` is offered (MGWF-C-005.2, vector `mgwf_card_view/cv-005`). The other three cards show no waiting line. Negative: on a fresh data folder started directly on `manifest-v2-new-model.json` no waiting line is shown, the item shows version 2 and the header badge reads `models_missing` (vector `mgwf_version_in_effect/ve-001`).

### flow:mgwf-default-row-controls
**Criteria:** MGWF-C-003.1
**Preconditions:** `manifest-v1.json`; one imported text to image workflow, so the edit, replace and delete controls exist somewhere on the screen.
**Steps:**
```yaml
- ui: {open: "Settings > Media generation > Workflows"}
- forEach: {mode: [text_to_image, text_to_video, image_to_image, image_to_video]}
  do:
    - assertNotVisible: {id: mgwf.workflow.edit, within: mgwf.workflow.item, item: "default workflow of $mode"}
    - assertNotVisible: {id: mgwf.workflow.reimport, within: mgwf.workflow.item, item: "default workflow of $mode"}
    - assertNotVisible: {id: mgwf.workflow.delete, within: mgwf.workflow.item, item: "default workflow of $mode"}
```
**Observed:** no default workflow item offers `string:mgwf.edit`, `string:mgwf.reimport` or `string:mgwf.delete`, and the accessibility tree of each default item contains none of those controls (hidden or disabled ones count as offered and fail); the imported workflow's item does offer all three, proving the controls exist and the selector works.

### contract:mgwf-defaults-read-only
**Criteria:** MGWF-C-003.2
**Preconditions:** `manifest-v1.json`; owner key.
**Steps:**
```yaml
- api: {call: capabilities, as: owner, save: before}
- api: {call: delete, as: owner, workflow: default.text_to_image}
- api: {call: edit, as: owner, workflow: default.text_to_image, body: {name: "Renamed", mapping: {steps: []}}}
- api: {call: replace_file, as: owner, workflow: default.text_to_video, file: fixtures/graphs/t2v-basic.json}
- api: {call: capabilities, as: owner, save: after}
```
**Observed:** each request is refused (no success status), and `after` equals `before` for every default: same name, version, mapping, ranges and readiness; the next text to image job runs the manifest graph. A daemon restart afterwards shows the same defaults, so nothing was persisted.

### measure:mgwf-defaults-ready-on-target-comfyui
**Criteria:** MGWF-C-004.1
**Device:** desktop reference machine with a clean install of the ComfyUI version the shipped manifest names, no custom nodes except TurboLLM's gate node. **Build:** release, with its shipped manifest.
**Procedure:** place every model file of the shipped manifest in its folder kind; start ComfyUI and TurboLLM; read capabilities; then remove one file of each default in turn and activate `string:mgwf.action.recheck`.
**Reports:** pass when each of the four defaults reads `ready` with all files present, and each reads `models_missing` naming exactly the removed file after its removal, proving readiness is computed from this ComfyUI's real listing and can fail.

### contract:mgwf-manifest-built-in-nodes
**Criteria:** MGWF-C-004.2
**Preconditions:** the shipped manifest; the node definition listing captured from a clean install of the ComfyUI version it names (no custom nodes, gate node excluded from the comparison), committed with the release check.
**Steps:**
```yaml
- check: {manifest: shipped, compare: node types of every default graph, against: captured built-in listing}
- check: {manifest: shipped, compare: every mapping target, against: its own graph}
```
**Observed:** every node type of the four defaults is in the captured listing, and every mapping target names a node and input of its graph. Negative control: the same check run on `fixtures/manifest-v1.json` with `graphs/t2i-custom-node.json` substituted for the text to image graph reports `MgwfUltraSharpen`, so the check can fail.

### contract:mgwf-manifest-licences
**Criteria:** MGWF-C-004.3
**Preconditions:** the shipped manifest and the workflows decision record.
**Steps:**
```yaml
- check: {manifest: shipped, compare: licence of every model file, against: decision record list of open redistributable licences}
```
**Observed:** every model file entry names a licence and each is on the decision record's list. Negative control: a copy of the manifest with one licence changed to a name not on the list fails the check naming that file.

### measure:mgwf-default-vram
**Criteria:** MGWF-C-004.4
**Device:** a GPU with `value:mgwf.default.vram_gib` GiB of memory, or a larger GPU with ComfyUI's memory capped to that amount, running the target ComfyUI version. **Build:** release.
**Procedure:** for each default, submit one job at its default size (and, for video modes, its default length from `value:mgwf.default.video_length_s`) with all its models present; record ComfyUI's peak GPU memory and the job's end.
**Reports:** pass when all four jobs end done with media, no out-of-memory error appears in ComfyUI's log, and the peak stays within `value:mgwf.default.vram_gib` GiB.

### contract:mgwf-manifest-matches-decision-record
**Criteria:** MGWF-C-004.5
**Preconditions:** the shipped manifest and the workflows decision record at the path the implementation commits.
**Steps:**
```yaml
- check: {compare: [model file names, licences, target ComfyUI version], between: [shipped manifest, decision record]}
- check: {decision record: has owner sign-off naming the owner and a date}
```
**Observed:** the model file set, each file's licence and the target ComfyUI version are equal in both, and the record carries the owner's sign-off. Negative controls: a missing record fails; a record without sign-off fails; a manifest with one extra file fails.

### flow:mgwf-fallback-previous-version
**Criteria:** MGWF-C-005.1, MGWF-C-005.3
**Preconditions:** run on `manifest-v1.json` with every version 1 model present and text to image version 1 in effect; then restart on `manifest-v2-new-model.json` with `mgwf_detail_lora.safetensors` absent; model-host stub serving it; a subscriber on the event channel.
**Steps:**
```yaml
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox"}, save: before_download}
- waitForEvent: {job: $before_download, end: true}
- api: {call: download_accept, as: owner, mode: text_to_image, key: k1}
- waitForEvent: {download: mgwf_detail_lora.safetensors, state: verified}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox"}, save: after_download}
- waitForEvent: {job: $after_download, end: true}
```
**Observed:** `before_download` is accepted, comfy-stub received the version 1 graph (no LoraLoader node) and the record names version 1 (MGWF-C-005.1, vector `mgwf_version_in_effect/ve-003`, `mgwf_resolve/rs-014`); after the file is verified the subscriber receives a change of the default version in effect to 2 without any read, `after_download` records version 2 and its graph contains the LoraLoader node; comfy-install recorded no launch and the daemon's process ID is unchanged, so neither was restarted (MGWF-C-005.3, vector `ve-004`). Interruption: a job submitted while the download runs records version 1.

### flow:mgwf-fallback-skipped-version
**Criteria:** MGWF-C-005.4
**Preconditions:** run on `manifest-v1.json` with text to image version 1 in effect and ready; `manifest-v2-same-models.json` never installed; LoRA absent.
**Steps:**
```yaml
- daemon: {restart: true, manifest: fixtures/manifest-v3-new-model.json}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox"}, save: job}
- waitForEvent: {job: $job, end: true}
```
**Observed:** the job records version 1 and comfy-stub received the version 1 graph with steps 25, not version 2's steps 30; the row shows previous 1 and new 3 (vector `mgwf_version_in_effect/ve-007`). Negative: the same on a data folder whose version in effect was 2 (run on `manifest-v2-same-models.json` first) records version 2.

### flow:mgwf-fallback-survives-restart
**Criteria:** MGWF-C-005.5
**Preconditions:** as flow:mgwf-fallback-previous-version after the update, before any download: version 1 in effect, version 2 waiting.
**Steps:**
```yaml
- daemon: {restart: true}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox"}, save: after_restart}
- waitForEvent: {job: $after_restart, end: true}
- daemon: {kill: hard}
- daemon: {start: true}
- api: {call: capabilities, as: owner}
```
**Observed:** after the clean restart the job records version 1 and runs its graph; after the hard kill the capabilities read still reports version 1 in effect and version 2 waiting for models; the kept copy is in the daemon's private storage (storage probe) and no partially written copy file is left beside it. With ComfyUI stopped across the restart the job is accepted and, once ComfyUI starts, runs version 1 (vector `ve-008`).

### contract:mgwf-readiness-states
**Criteria:** MGWF-C-010.1, MGWF-C-010.2, MGWF-C-010.3, MGWF-C-010.5, MGWF-C-010.6
**Preconditions:** comfy-stub ready serving `fixtures/object-info.json`; `manifest-v1.json`; workflows imported with ComfyUI ready: `t2i-custom-node.json`, `t2i-no-output.json` (both load `mgwf_base_xl.safetensors`); comfy-install models folder set per case.
**Steps:**
```yaml
- api: {call: capabilities, as: owner, save: before}
- fs: {remove: models/checkpoints/mgwf_base_xl.safetensors}
- api: {call: recheck, as: owner}
- api: {call: capabilities, as: owner, save: read}
- comfy: {remove_node_types: [KSampler]}
- api: {call: recheck, as: owner}
- api: {call: capabilities, as: owner, save: no_sampler}
```
**Observed:** the text to image default reads `models_missing` listing `mgwf_base_xl.safetensors` with folder kind `checkpoints`, shown as `string:mgwf.readiness.models_missing` with count 1 (MGWF-C-010.1, vector `mgwf_readiness/rd-002`); the custom node workflow reads `nodes_missing` naming `MgwfUltraSharpen` with `string:mgwf.readiness.nodes_missing`, and, because its checkpoint is also gone, lists `mgwf_base_xl.safetensors` too (MGWF-C-010.2, MGWF-C-010.5, vectors `rd-003`, `rd-006`); the no-output workflow reads `invalid` with `string:mgwf.import.error.no_output` in `before`, with every file present (MGWF-C-010.3, vector `rd-004`), and still reads `invalid` with that reason in `read`, after its checkpoint is gone, never `models_missing` (MGWF-C-010.6, `rd-014`). In `no_sampler`, with a node type it uses also gone, it reads `nodes_missing` naming `KSampler`, which comes before `invalid` (`rd-015`). Each workflow has exactly one readiness value. Positive control: with the file and node type back, the default reads ready (`rd-001`).

### flow:mgwf-readiness-comfy-stopped
**Criteria:** MGWF-C-010.4, MGWF-C-011.1
**Preconditions:** comfy-stub stopped and comfy-install not set as install (so nothing starts it); two imported workflows and the four defaults; the Workflows section open with a page-lifetime marker set.
**Steps:**
```yaml
- ui: {open: "Settings > Media generation > Workflows"}
- forEach: {mode: [text_to_image, text_to_video, image_to_image, image_to_video]}
  do:
    - assertVisible: {id: mgwf.row.readiness, within: "mgwf.row.$mode", text: "${string:mgwf.readiness.not_checked}"}
- comfy: {start: true}
- waitForEvent: {availability: ready}
- assertVisible: {id: mgwf.row.readiness, within: mgwf.row.text_to_image, text: "${string:mgwf.readiness.ready}"}
```
**Observed:** with ComfyUI stopped every workflow, defaults and imported, reads `not_checked` in the rows and the capabilities read (MGWF-C-010.4, vector `rd-005`); after ComfyUI starts the rows change to their computed readiness without a reload (the page-lifetime marker is still present), comfy-stub recorded exactly one listing request for that ready transition, shared by all six workflows (MGWF-C-011.1).

### flow:mgwf-recheck-after-manual-copy
**Criteria:** MGWF-C-011.2
**Preconditions:** text to image default reads `models_missing` for `mgwf_base_xl.safetensors`; comfy-stub ready; section open.
**Steps:**
```yaml
- fs: {copy: "<models dir>/mgwf_base_xl.safetensors", to: "models/checkpoints/"}
- assertVisible: {id: mgwf.row.readiness, within: mgwf.row.text_to_image, text: "${string:mgwf.readiness.models_missing}"}
- tapOn: {id: mgwf.row.recheck, within: mgwf.row.text_to_image}
- assertVisible: {id: mgwf.row.readiness, within: mgwf.row.text_to_image, text: "${string:mgwf.readiness.ready}"}
```
**Observed:** before `string:mgwf.action.recheck` the row still reads `models_missing` (nothing polled the folder); after it comfy-stub recorded one more listing request and the row reads ready (vector `rd-001`). Keyboard activation (Enter on the focused control) does the same.

### contract:mgwf-submit-not-ready
**Criteria:** MGWF-C-012.1, MGWF-C-012.2
**Preconditions:** text to image default active and reading `models_missing` (its checkpoint removed); one job queued from earlier so the queue has content.
**Steps:**
```yaml
- api: {call: queue_snapshot, as: owner, save: before}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox"}}
- api: {call: queue_snapshot, as: owner, save: after}
- comfy: {stop: true}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox"}, save: queued}
```
**Observed:** the first submission is refused with category `invalid_input` and a `string:mgen.error.field_invalid` entry naming `string:mgwf.field.workflow` with `string:mgwf.rule.workflow_not_ready` and readiness `models_missing`; `after` equals `before` (MGWF-C-012.1, vectors `mgwf_resolve/rs-010`, `rs-011`, `rs-012` for the three not-runnable states, each submitted once here too). With ComfyUI stopped the workflow reads `not_checked` and the submission is accepted and appears in the queue (MGWF-C-012.2, vector `rs-013`).

### flow:mgwf-download-confirmation
**Criteria:** MGWF-C-020.1, MGWF-C-020.2, MGWF-C-020.3
**Preconditions:** `manifest-v1.json`; ComfyUI address `http://127.0.0.1:<port>`, gate node installed into comfy-install's `custom_nodes`, so the install is known; the text to video default reads `models_missing` with all three files absent; small volume with 1 GiB free; model-host stub serving; net-capture on.
**Steps:**
```yaml
- ui: {open: "Settings > Media generation > Workflows"}
- tapOn: {id: mgwf.row.models_download, within: mgwf.row.text_to_video}
- assertVisible: {id: mgwf.confirm.dialog, text: "${string:mgwf.confirm.title}"}
- assertVisible: {id: mgwf.confirm.total, text: "${string:mgwf.confirm.total}"}
- assertVisible: {id: mgwf.confirm.destination, text: "${string:mgwf.confirm.destination}"}
- wait: {seconds: 5}
- tapOn: {id: mgwf.confirm.decline}
- tapOn: {id: mgwf.row.models_download, within: mgwf.row.text_to_video}
- key: {press: Escape}
- tapOn: {id: mgwf.row.models_download, within: mgwf.row.text_to_video}
- tapOn: {id: mgwf.confirm.accept}
```
**Observed:** net-capture shows no request to `models.mgwf.test` (and model-host stub recorded none) from start until the accept; the first request follows the accept (MGWF-C-020.1). The dialog lists three `mgwf.confirm.file` lines, each with the file's name, its manifest size and its folder kind per `string:mgwf.confirm.file`, the total of the three sizes and the volume's free space per `string:mgwf.confirm.total`, the destination `<comfy-install>/models` per `string:mgwf.confirm.destination`, the source host `models.mgwf.test` per `string:mgwf.confirm.source` and each licence per `string:mgwf.confirm.licence` (MGWF-C-020.2). After Cancel and after Escape no request was recorded, the storage probe finds no file or partial file under `models/`, and the Downloads panel has no new row (MGWF-C-020.3). After the accept the three files land at `<comfy-install>/models/<folder kind>/<name>` (vector `mgwf_destination/de-001`).

### flow:mgwf-no-download-without-confirmation
**Criteria:** MGWF-C-020.4
**Preconditions:** fresh data folder; `manifest-v1.json`; every model absent; ComfyUI local with known install; model-host stub and net-capture on from before the install step.
**Steps:**
```yaml
- app: {install: fresh}
- daemon: {start: true}
- ui: {open: "Settings > Media generation > Workflows"}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox"}}
- daemon: {restart: true}
- api: {call: submit, as: owner, body: {mode: text_to_video, prompt: "fox", length_s: 3}}
```
**Observed:** model-host stub recorded no request and net-capture shows no connection to `models.mgwf.test` across install, both starts, opening the section and both submissions (each refused as `models_missing`); the Downloads panel stays empty of model files.

### flow:mgwf-download-only-missing
**Criteria:** MGWF-C-021.1, MGWF-C-021.2
**Preconditions:** `manifest-v1.json`; local install known; `mgwf_umt5_text.safetensors` and `mgwf_video_vae.safetensors` already in comfy-install before the run; every other model absent; model-host stub serving.
**Steps:**
```yaml
- api: {call: download_accept, as: owner, mode: text_to_video, key: t2v}
- waitForEvent: {download: set, mode: text_to_video, state: done}
- fs: {remove: [models/text_encoders/mgwf_umt5_text.safetensors, models/vae/mgwf_video_vae.safetensors, models/diffusion_models/mgwf_t2v_1b.safetensors]}
- api: {call: recheck, as: owner}
- api: {call: download_accept, as: owner, mode: text_to_video, key: t2v-2}
- api: {call: download_accept, as: owner, mode: image_to_video, key: i2v}
- waitForEvent: {download: set, mode: image_to_video, state: done}
```
**Observed:** the first accept fetches only `mgwf_t2v_1b.safetensors`: model-host stub recorded requests for that path only, and the present files' modification times are unchanged (MGWF-C-021.1, vector `mgwf_download_plan/dp-001`). In the second part, with text to video still downloading when image to video is accepted, `mgwf_umt5_text.safetensors` and `mgwf_video_vae.safetensors` are each requested from byte 0 once and each appears once in the Downloads panel; image to video adds only its own two files, and both modes read ready at the end (MGWF-C-021.2, vectors `dp-002`, `dp-009`).

### flow:mgwf-confirm-twice
**Criteria:** MGWF-C-021.3
**Preconditions:** text to image default reads `models_missing`; local install known; model-host stub throttled so the download lasts 10 s.
**Steps:**
```yaml
- api: {call: download_offer, as: owner, mode: text_to_image, save: offer}
- concurrently: {do: [{call: download_accept, key: $offer.key}, {call: download_accept, key: $offer.key}]}
- ui: {open: "Settings > Media generation > Workflows"}
- tapOn: {id: mgwf.row.models_download, within: mgwf.row.text_to_image}
- doubleTap: {id: mgwf.confirm.accept}
```
**Observed:** after the two concurrent accepts there is one download row for `mgwf_base_xl.safetensors`, one `.part` file and one ranged request series at model-host stub (vector `mgwf_download_plan/dp-003`); the double activation in the UI adds no second row either, and the dialog closes once. The file finishes with the manifest checksum.

### flow:mgwf-disk-guard
**Criteria:** MGWF-C-022.1, MGWF-C-022.2, MGWF-C-022.3, MGWF-C-022.4
**Preconditions:** text to image default reads `models_missing` (one 3 MiB file); local install on the small volume; model-host stub serving; the daemon's chat model folder on the same volume; download concurrency 1.
**Steps:**
```yaml
- disk: {free_bytes: 3460300}
- api: {call: download_accept, as: owner, mode: text_to_image, key: a}
- disk: {free_bytes: 3460301}
- api: {call: download_accept, as: owner, mode: text_to_image, key: b}
- api: {call: download_cancel, as: owner, mode: text_to_image}
- disk: {free_bytes: 4194304}
- api: {call: chat_model_download, as: owner, bytes: 2097152, throttle: slow, state: downloading}
- api: {call: download_accept, as: owner, mode: text_to_image, key: c}
- api: {call: chat_model_cancel, as: owner}
- api: {call: chat_model_download, as: owner, bytes: 2097152, state: paused}
- api: {call: download_accept, as: owner, mode: text_to_image, key: d}
- disk: {free_bytes: 5767168}
- api: {call: download_accept, as: owner, mode: text_to_image, key: e}
- api: {call: download_cancel, as: owner, mode: text_to_image}
- api: {call: chat_model_cancel, as: owner}
```
Second part (MGWF-C-022.4): text to video default with all three files absent (4, 2 and 1 MiB; concurrency 1, so they start one after another), model-host stub throttled, a 1 MiB chat model download paused on the same volume.
```yaml
- disk: {free_bytes: 16777216}
- api: {call: download_accept, as: owner, mode: text_to_video, key: v}
- waitForEvent: {download: mgwf_t2v_1b.safetensors, received_at_least: 3145728}
- disk: {free_bytes: 4194304}
- waitForEvent: {download: mgwf_t2v_1b.safetensors, state: verified}
- wait: {seconds: 3}
- disk: {free_bytes: 16777216}
- tapOn: {id: mgwf.download.retry, within: mgwf.row.text_to_video}
- api: {call: chat_model_resume, as: owner}
```
**Observed:** with free space one byte short of 3 MiB × `value:mgwf.download.disk_margin` the accept starts nothing, model-host stub records no request, and `string:mgwf.download.insufficient_disk` shows the space needed and the volume's free space (MGWF-C-022.1, vector `mgwf_download_plan/dp-004`); one byte more starts the download (boundary, `dp-005`). With a chat model download running on the same volume, a set that fits alone (3.3 MiB needed of 4 MiB) is refused the same way and nothing starts (MGWF-C-022.2, `dp-006`); with 6 MiB free it starts (`dp-007`). With the chat model download paused instead, holding 2 MiB still to write, the same set at 4 MiB free is refused and nothing starts (MGWF-C-022.3, `dp-010`); at exactly (3 + 2 MiB) × `value:mgwf.download.disk_margin` free it starts (boundary, `dp-012`). Second part: free space is set to 4 MiB while at most 1 MiB of the first file is still to write, so when it is verified between 3 and 4 MiB are free; the remaining bytes of every unfinished download on the volume are then 2 + 1 MiB of the set plus 1 MiB paused, and 4 MiB × `value:mgwf.download.disk_margin` = 4613734.4 is above that; the second file `mgwf_umt5_text.safetensors` does not start, although its own 2 MiB × the margin would fit, model-host stub records no request for it within 3 seconds, and the row shows `string:mgwf.download.insufficient_disk` with the space needed and free (MGWF-C-022.4, the rule of `mgwf_start_guard/sg-001`, `sg-002`). With room restored, trying again starts it, and resuming the paused chat model download is judged against every unfinished download the same way (`sg-003` to `sg-005`). What state the refused file is left in is not judged.

### flow:mgwf-download-progress
**Criteria:** MGWF-C-023.1, MGWF-C-023.2
**Preconditions:** text to video default's three files absent; local install known; model-host stub throttled to 256 KiB per second per file; section open with a page-lifetime marker set; a subscriber on the event channel.
**Steps:**
```yaml
- ui: {open: "Settings > Media generation > Workflows"}
- tapOn: {id: mgwf.row.models_download, within: mgwf.row.text_to_video}
- tapOn: {id: mgwf.confirm.accept}
- sample: {every: 500ms, until: set done, read: [{id: mgwf.row.set_progress, within: mgwf.row.text_to_video}, {id: mgwf.download.progress, within: mgwf.row.text_to_video}, {id: mgwf.download.speed, within: mgwf.row.text_to_video}]}
- ui: {open: "Models > Discover"}
- assertVisible: {id: downloads.item, within: downloads.panel, text: "mgwf_t2v_1b.safetensors"}
```
**Observed:** during the download each file shows bytes received, total bytes and percent per `string:mgwf.download.progress` and a rate per `string:mgwf.download.speed`; the row's set percent changes at least three times without a reload (marker still present) and never decreases across the samples (MGWF-C-023.1, vector `mgwf_set_progress/sp-001`); the subscriber received at most one progress event per file per second. Each file is in the Downloads panel with the same received and total bytes as the row within one sample (MGWF-C-023.2).

### flow:mgwf-download-progress-remote
**Criteria:** MGWF-C-023.3
**Preconditions:** as flow:mgwf-download-progress; a second browser connected over LAN access with an owner-equivalent remote credential.
**Steps:**
```yaml
- ui: {open: "Settings > Media generation > Workflows", browser: local}
- ui: {open: "Settings > Media generation > Workflows", browser: remote}
- tapOn: {id: mgwf.row.models_download, within: mgwf.row.text_to_video, browser: local}
- tapOn: {id: mgwf.confirm.accept, browser: local}
- sample: {every: 1s, browsers: [local, remote], read: [{id: mgwf.download.progress, within: mgwf.row.text_to_video}]}
```
**Observed:** at each sample the remote browser shows the same files with received bytes no more than one event interval apart from the local browser's, and both reach done; the remote page was not reloaded.

### flow:mgwf-pause-resume-cancel
**Criteria:** MGWF-C-024.1, MGWF-C-024.2
**Preconditions:** image to video default's four files absent; model-host stub throttled; download concurrency 1, so files run one after another.
**Steps:**
```yaml
- api: {call: download_accept, as: owner, mode: image_to_video, key: i2v}
- waitForEvent: {download: mgwf_i2v_14b.safetensors, received_at_least: 1048576}
- tapOn: {id: mgwf.download.pause, within: mgwf.row.image_to_video}
- wait: {seconds: 3}
- tapOn: {id: mgwf.download.resume, within: mgwf.row.image_to_video}
- waitForEvent: {download: mgwf_i2v_14b.safetensors, state: verified}
- waitForEvent: {download: mgwf_umt5_text.safetensors, received_at_least: 524288}
- tapOn: {id: mgwf.download.cancel, within: mgwf.row.image_to_video}
```
**Observed:** while paused, model-host stub receives no bytes request and the `.part` size stays constant; on resume the next request carries a Range starting at the `.part` size (not 0) with `If-Range`, and the file finishes with the manifest checksum (MGWF-C-024.1). After cancel, the `.part` files of the unfinished files are gone, `mgwf_i2v_14b.safetensors` is still in `models/diffusion_models/`, no request follows, and the mode reads `models_missing` listing the three unfinished files (MGWF-C-024.2).

### flow:mgwf-download-network-drop
**Criteria:** MGWF-C-025.1
**Preconditions:** text to image default's file absent; model-host stub set to cut the connection after 1 MiB of `mgwf_base_xl.safetensors`, once.
**Steps:**
```yaml
- api: {call: download_accept, as: owner, mode: text_to_image, key: k}
- waitForEvent: {download: mgwf_base_xl.safetensors, state: failed}
- assertVisible: {id: mgwf.download.status, within: mgwf.row.text_to_image, text: "${string:mgwf.download.network}"}
- tapOn: {id: mgwf.download.retry, within: mgwf.row.text_to_image}
- waitForEvent: {download: mgwf_base_xl.safetensors, state: verified}
```
**Observed:** the file ends failed with `string:mgwf.download.failed` carrying `string:mgwf.download.network`, and `string:mgwf.download.retry` is offered; Try again sends a Range from the bytes received (1 MiB, not 0) and the file is verified with the manifest checksum.

### flow:mgwf-download-restart
**Criteria:** MGWF-C-025.2
**Preconditions:** text to video default's files absent; model-host stub throttled.
**Steps:**
```yaml
- api: {call: download_accept, as: owner, mode: text_to_video, key: k}
- waitForEvent: {download: mgwf_t2v_1b.safetensors, received_at_least: 1048576}
- daemon: {kill: hard}
- daemon: {start: true}
- assertVisible: {id: mgwf.download.status, within: mgwf.row.text_to_video, text: "${string:mgwf.download.paused}"}
- tapOn: {id: mgwf.download.resume, within: mgwf.row.text_to_video}
- waitForEvent: {download: set, mode: text_to_video, state: done}
```
**Observed:** after the restart every unfinished file shows paused and model-host stub receives no request until Resume; Resume sends a Range from the `.part` size for the interrupted file; all files finish with their checksums. Repeated with a clean stop instead of a hard kill, with the same result.

### flow:mgwf-download-source-changed
**Criteria:** MGWF-C-025.3
**Preconditions:** text to image default's file absent; model-host stub throttled; the manifest under test lists the `.v2` content's checksum for `mgwf_base_xl.safetensors` (a copy of `manifest-v1.json` with that one value changed).
**Steps:**
```yaml
- api: {call: download_accept, as: owner, mode: text_to_image, key: k}
- waitForEvent: {download: mgwf_base_xl.safetensors, received_at_least: 1048576}
- api: {call: download_pause, as: owner, mode: text_to_image}
- modelHost: {file: mgwf_base_xl.safetensors, switch_to: v2}
- api: {call: download_resume, as: owner, mode: text_to_image}
- waitForEvent: {download: mgwf_base_xl.safetensors, state: verified}
```
**Observed:** the resume request carries `If-Range` with the old ETag, the stub answers with the whole new file, and the daemon writes it from byte 0 (the `.part` restarts; no old bytes are kept); the final file equals the `.v2` content and its checksum; the row's set percent does not go down while the file restarts (vector `mgwf_set_progress/sp-002`).

### flow:mgwf-download-checksum
**Criteria:** MGWF-C-026.1, MGWF-C-026.2
**Preconditions:** text to image default's file absent; model-host stub serves the `.bad` content for `mgwf_base_xl.safetensors`, throttled; comfy-stub ready.
**Steps:**
```yaml
- api: {call: download_accept, as: owner, mode: text_to_image, key: k}
- sample: {every: 500ms, until: download ended, read: [comfy listing CheckpointLoaderSimple.ckpt_name, "models/checkpoints/"]}
- waitForEvent: {download: mgwf_base_xl.safetensors, state: failed}
```
**Observed:** the file ends failed with `string:mgwf.download.checksum` naming it; afterwards neither `models/checkpoints/mgwf_base_xl.safetensors` nor its partial file exists and the default still reads `models_missing` (MGWF-C-026.1). At every sample during the download the folder holds no file with the final name and comfy-stub's listing does not contain it (MGWF-C-026.2). Positive control: with the good content the name appears only after verification.

### flow:mgwf-download-disk-full
**Criteria:** MGWF-C-027.1, MGWF-C-027.2
**Preconditions:** text to video default's files absent; small volume with exactly enough free space for the disk guard; model-host stub throttled.
**Steps:**
```yaml
- api: {call: download_accept, as: owner, mode: text_to_video, key: k}
- waitForEvent: {download: mgwf_t2v_1b.safetensors, received_at_least: 1048576}
- disk: {fill: remaining}
- waitForEvent: {download: mgwf_t2v_1b.safetensors, state: failed}
- disk: {free: filler}
- tapOn: {id: mgwf.download.retry, within: mgwf.row.text_to_video}
- waitForEvent: {download: set, mode: text_to_video, state: done}
```
**Observed:** the write failing for space ends the file failed with `string:mgwf.download.insufficient_disk`; its `.part` is still present with the bytes written so far (MGWF-C-027.1); Try again after freeing the filler sends a Range from the `.part` size and the file finishes with its checksum (MGWF-C-027.2).

### flow:mgwf-manual-placement
**Criteria:** MGWF-C-028.1, MGWF-C-028.2, MGWF-C-028.3
**Preconditions:** `manifest-v1.json`; every model absent; model-host stub and net-capture on. Case A: ComfyUI address `http://192.168.77.10:8188` routed to comfy-stub (another machine, no address of the test computer), gate path set. Case B: address `http://127.0.0.1:<port>`, no gate path and no install location. Case C: comfy-stub listening on the test computer's own LAN address (the first non-loopback address of its network interfaces, read by the harness at start), the ComfyUI address set to `http://<that address>:<port>`, gate path set.
**Steps:**
```yaml
- forEach: {case: [A, B]}
  do:
    - ui: {open: "Settings > Media generation > Workflows"}
    - assertNotVisible: {id: mgwf.row.models_download, within: mgwf.row.text_to_video}
    - assertVisible: {id: mgwf.row.manual_list, within: mgwf.row.text_to_video, text: "${string:mgwf.manual.title}"}
    - api: {call: download_accept, as: owner, mode: text_to_video, key: forced}
- forEach: {case: [C]}
  do:
    - ui: {open: "Settings > Media generation > Workflows"}
    - assertVisible: {id: mgwf.row.models_download, within: mgwf.row.text_to_video}
    - assertNotVisible: {id: mgwf.row.manual_list, within: mgwf.row.text_to_video}
    - tapOn: {id: mgwf.row.models_download, within: mgwf.row.text_to_video}
    - assertVisible: {id: mgwf.confirm.dialog, text: "${string:mgwf.confirm.title}"}
```
**Observed:** in both cases no `string:mgwf.models.download` control is offered; the row shows `string:mgwf.manual.title` with `string:mgwf.manual.reason_remote` and one `mgwf.row.manual_file` per missing file reading `string:mgwf.manual.file` with its folder kind and its manifest source address; a forced accept through the API is refused and model-host stub records no request (MGWF-C-028.1 case A, MGWF-C-028.2 case B, vectors `mgwf_destination/de-004`, `de-005`). In case C the row offers `string:mgwf.models.download` and shows no manual list, and the confirmation names destinations under the gate path's parent `models/` folder (MGWF-C-028.3, `de-006`); the same address with no install location falls back to the manual list (`de-010`), and the host-name, IPv6 and other-loopback forms of this computer count as local while another LAN host does not (`de-007` to `de-009`, `de-011`, `de-012`).

### flow:mgwf-download-makes-ready
**Criteria:** MGWF-C-029.1
**Preconditions:** text to image default's file absent; comfy-stub ready; a subscriber on the event channel; chat model folder rescan observable (the existing scan event).
**Steps:**
```yaml
- api: {call: download_accept, as: owner, mode: text_to_image, key: k}
- waitForEvent: {download: mgwf_base_xl.safetensors, state: verified}
- waitForEvent: {readiness: default.text_to_image, value: ready}
```
**Observed:** after the last file is verified the subscriber receives the default's readiness change to ready, comfy-stub recorded a listing request after the verification, `string:mgwf.download.done` is shown on the row, comfy-install recorded no launch and comfy-stub was not restarted; no chat model folder rescan event occurred.

### flow:mgwf-imported-no-download
**Criteria:** MGWF-C-030.1
**Preconditions:** local install known; `graphs/t2i-lora.json` imported for text to image while `mgwf_detail_lora.safetensors` is absent; model-host stub and net-capture on.
**Steps:**
```yaml
- ui: {open: "Settings > Media generation > Workflows"}
- assertNotVisible: {id: mgwf.row.models_download, within: mgwf.workflow.item, item: imported t2i-lora}
- assertVisible: {id: mgwf.row.manual_list, within: mgwf.workflow.item, item: imported t2i-lora}
- api: {call: download_offer, as: owner, workflow: imported t2i-lora}
```
**Observed:** the imported workflow reads `models_missing`, offers no download control and lists `mgwf_detail_lora.safetensors` with folder kind `loras` under `string:mgwf.manual.title` with `string:mgwf.manual.reason_imported`; the API offer is refused; model-host stub records no request and net-capture shows no connection to any host for it.

### contract:mgwf-imported-addresses-not-requested
**Criteria:** MGWF-C-030.2
**Preconditions:** comfy-stub ready; net-capture on; DNS for `elsewhere.mgwf.test` and `tracker.mgwf.test` routed to a recording sink.
**Steps:**
```yaml
- api: {call: import_file, as: owner, file: fixtures/graphs/t2i-addresses-and-marker.json}
- api: {call: save_import, as: owner, mode: text_to_image, mapping: proposed}
- api: {call: recheck, as: owner}
- api: {call: submit, as: owner, body: {mode: text_to_image, workflow: $imported, prompt: "fox"}}
```
**Observed:** net-capture shows no connection and the sink records no request to `elsewhere.mgwf.test` or `tracker.mgwf.test` during import, check, save, recheck or the job; the only outbound connections are to comfy-stub.

### flow:mgwf-remove-models
**Criteria:** MGWF-C-031.1, MGWF-C-031.2, MGWF-C-031.3, MGWF-C-031.6, MGWF-C-031.9
**Preconditions:** local install known; text to video and image to video defaults downloaded by TurboLLM (their shared files once); comfy-install also holds `models/checkpoints/user_own.safetensors` placed by the test; comfy-stub ready; section open.
**Steps:**
```yaml
- tapOn: {id: mgwf.row.models_remove, within: mgwf.row.text_to_video}
- assertVisible: {id: mgwf.remove.dialog, text: "${string:mgwf.remove.title}"}
- assertVisible: {id: mgwf.remove.kept_note, text: "${string:mgwf.remove.kept_note}"}
- tapOn: {id: mgwf.remove.decline}
- tapOn: {id: mgwf.row.models_remove, within: mgwf.row.text_to_video}
- key: {press: Escape}
- tapOn: {id: mgwf.row.models_remove, within: mgwf.row.text_to_video}
- tapOn: {id: mgwf.remove.accept}
- assertVisible: {id: mgwf.remove.result, text: "${string:mgwf.remove.done}"}
```
**Observed:** the dialog lists exactly the three text to video files, each with name, size and folder kind per `string:mgwf.confirm.file`, and the total per `string:mgwf.remove.total` equal to their sum; `user_own.safetensors` and the image to video only files are not listed (MGWF-C-031.1, vector `mgwf_removal/rm-001`). `mgwf_umt5_text.safetensors` and `mgwf_video_vae.safetensors` carry `string:mgwf.remove.shared` naming image to video (MGWF-C-031.6). After Cancel and after Escape every file is still present with its modification time (MGWF-C-031.2). After Remove the three files are gone, `string:mgwf.remove.done` shows the freed size equal to the sum of the deleted files' sizes, text to video and image to video both read `models_missing` (MGWF-C-031.3, MGWF-C-031.6, `rm-002`); deleting one listed file by hand between opening the dialog and Remove makes the shown freed size exclude it (MGWF-C-031.9, `rm-011`). `user_own.safetensors` is untouched.

### flow:mgwf-remove-keeps-user-files
**Criteria:** MGWF-C-031.4, MGWF-C-031.5
**Preconditions:** local install known; before any download the test placed `mgwf_umt5_text.safetensors` in `models/text_encoders/`; then the text to video set was downloaded (so that file was skipped); afterwards the test overwrote `models/vae/mgwf_video_vae.safetensors` with different content of the same name.
**Steps:**
```yaml
- api: {call: remove_offer, as: owner, mode: text_to_video, save: offer}
- api: {call: remove_accept, as: owner, mode: text_to_video}
```
**Observed:** the offer lists only `mgwf_t2v_1b.safetensors`: the user-placed text encoder (MGWF-C-031.4, `rm-003`) and the overwritten VAE (MGWF-C-031.5, `rm-004`) are absent; after removal both are still present with their content and modification times, and only `mgwf_t2v_1b.safetensors` is gone. A second offer afterwards is not offered at all, as nothing recorded remains for the mode.

### flow:mgwf-remove-busy
**Criteria:** MGWF-C-031.7
**Preconditions:** text to video set downloaded by TurboLLM; comfy-stub holds renders until released; one text to video job running and one queued.
**Steps:**
```yaml
- api: {call: remove_accept, as: owner, mode: text_to_video}
- concurrently: {do: [{call: remove_accept, mode: text_to_video, after: jobs end}, {call: submit, body: {mode: text_to_video, prompt: "late"}}]}
```
**Observed:** while the jobs are queued or running the removal is refused with `string:mgwf.remove.busy` and every file is present (vector `rm-006`). In the concurrent part, either the job is accepted and the removal is refused busy, or the removal runs and the job is refused as `models_missing`: never a job accepted whose graph names a deleted file (MGWF-C-111). A job using only another mode's files does not block (`rm-007`).

### flow:mgwf-remove-not-offered
**Criteria:** MGWF-C-031.8
**Preconditions:** Case A: local install; text to image's model placed by the user, nothing downloaded by TurboLLM for it. Case B: text to video set downloaded by TurboLLM, then the ComfyUI address changed to another machine.
**Steps:**
```yaml
- ui: {open: "Settings > Media generation > Workflows"}
- assertNotVisible: {id: mgwf.row.models_remove, within: mgwf.row.text_to_image}
- assertNotVisible: {id: mgwf.row.models_remove, within: mgwf.row.text_to_video}
- api: {call: remove_accept, as: owner, mode: text_to_image}
```
**Observed:** no `string:mgwf.models.remove` control on the text to image row in case A or on the text to video row in case B (vectors `rm-008`, `rm-009`); the forced API removal deletes nothing. While a text to video download runs, the control is absent too (`rm-010`).

### flow:mgwf-import-text-to-image
**Criteria:** MGWF-C-040.1, MGWF-C-040.2
**Preconditions:** comfy-stub ready with every model of `graphs/t2i-basic.json` present; a copy of that graph named `fox portrait.json`.
**Steps:**
```yaml
- ui: {open: "Settings > Media generation > Workflows"}
- tapOn: {id: mgwf.import.action}
- chooseFile: {id: mgwf.import.file_input, file: "fox portrait.json"}
- assertVisible: {id: mgwf.import.name, value: "fox portrait"}
- select: {id: mgwf.import.mode, option: "${string:mgwf.mode.text_to_image}"}
- assertVisible: {id: mgwf.mapping.dialog, text: "${string:mgwf.mapping.title}"}
- tapOn: {id: mgwf.import.save}
- assertVisible: {id: mgwf.workflow.item, within: mgwf.row.text_to_image, text: "fox portrait"}
```
**Observed:** the name field is prefilled with `fox portrait` (MGWF-C-040.2, vector `mgwf_import_name/in-001`); after Save the workflow is listed under text to image with version 1 and readiness ready, it offers `string:mgwf.row.choose_active`, and the capabilities read lists it among text to image's selectable workflows (MGWF-C-040.1). It is not listed under any other mode.

### contract:mgwf-import-limits-and-names
**Criteria:** MGWF-C-040.3, MGWF-C-040.4, MGWF-C-040.5
**Preconditions:** text to image holds 19 imported workflows, one named "My flow" and one named "Other flow"; text to video holds none.
**Steps:**
```yaml
- api: {call: save_import, as: owner, mode: text_to_image, name: "My flow", file: fixtures/graphs/t2i-basic.json}
- api: {call: save_import, as: owner, mode: text_to_image, name: "MY FLOW", file: fixtures/graphs/t2i-basic.json}
- api: {call: save_import, as: owner, mode: text_to_image, name: "turbollm text to image", file: fixtures/graphs/t2i-basic.json}
- api: {call: edit, as: owner, workflow: $other_flow, body: {name: "my Flow"}}
- api: {call: edit, as: owner, workflow: $other_flow, body: {name: "My flow"}}
- api: {call: edit, as: owner, workflow: $other_flow, body: {name: "My flow 2"}}
- api: {call: save_import, as: owner, mode: text_to_image, name: "<81 characters>", file: fixtures/graphs/t2i-basic.json}
- api: {call: save_import, as: owner, mode: text_to_image, name: "<80 characters>", file: fixtures/graphs/t2i-basic.json}
- api: {call: save_import, as: owner, mode: text_to_image, name: "Twenty-first", file: fixtures/graphs/t2i-basic.json}
- api: {call: save_import, as: owner, mode: text_to_video, name: "My flow", file: fixtures/graphs/t2v-basic.json}
```
**Observed:** a name already used in the mode, the default's name, an 81-character name and an empty name are refused with `string:mgwf.import.error.name` and store nothing (MGWF-C-040.4, vectors `mgwf_import_name/in-005`, `in-006`, `in-008`, `in-010`); the 80-character name is kept as the 20th (boundary, `in-009`); the 21st import is refused with `string:mgwf.import.error.limit` naming text to image and `value:mgwf.import.max_per_mode`, and the storage probe shows no new record (MGWF-C-040.3, `in-003`); "My flow" in text to video is kept (`in-007`). On import, "MY FLOW" and "turbollm text to image", which differ from a workflow of the mode only in letter case, are refused with `string:mgwf.import.error.name` and store nothing; renaming "Other flow" to "my Flow" or "My flow" is refused the same way and leaves its name and version unchanged, and the same is shown in the edit dialog as `mgwf.import.error`; renaming it to "My flow 2" is kept (MGWF-C-040.5, MGWF-C-040.4, vectors `in-012` to `in-017`).

### contract:mgwf-import-file-refusals
**Criteria:** MGWF-C-041.1, MGWF-C-042.1, MGWF-C-042.2, MGWF-C-042.3, MGWF-C-042.4, MGWF-C-042.5
**Preconditions:** comfy-stub ready; `--large` files written; storage probe snapshot before each import.
**Steps:**
```yaml
- forEach: {file: [fixtures/editor-format.json, fixtures/truncated.json, "<large>/over-limit.json", "<large>/nodes-over-limit.json", fixtures/graphs/t2i-broken-link.json, fixtures/graphs/not-a-graph.json, "<large>/at-limit.json", "<large>/nodes-at-limit.json"]}
  do:
    - api: {call: import_file, as: owner, file: $file}
```
**Observed:** the editor-format file is refused with `string:mgwf.import.error.ui_format` (MGWF-C-041.1, vector `mgwf_import_file/if-002`); the truncated file with `string:mgwf.import.error.not_json` (MGWF-C-042.1, `if-003`); the over-limit file with `string:mgwf.import.error.too_large` naming the limit, and the daemon's peak memory during that request stays below the file's size, showing it was not read whole (MGWF-C-042.2, `if-005`, `if-007`); `value:mgwf.import.max_nodes` plus one nodes with `string:mgwf.import.error.too_many_nodes` (MGWF-C-042.3, `if-008`); the broken link with `string:mgwf.import.error.broken_link` naming node 3 and node 99 (MGWF-C-042.4, `if-010`); entries without a node type with `string:mgwf.import.error.not_a_graph` (MGWF-C-042.5, `if-011`). After each refusal the storage probe shows nothing stored. The at-limit and nodes-at-limit files are accepted into the mapping step (boundaries, `if-006`, `if-009`). The same refusals are shown in the browser as `mgwf.import.error` with the message text.

### measure:mgwf-import-hostile-files
**Criteria:** MGWF-C-042.6
**Device:** desktop reference machine. **Build:** release.
**Procedure:** with a second client polling the daemon's status route every 100 ms, import `deep-nesting.json` and `long-string.json` (each exactly `value:mgwf.import.max_bytes`) five times each, then import `graphs/t2i-basic.json`.
**Reports:** pass when every import answers (refused or accepted into the mapping step) within 5 s, no status poll waits longer than 1 s, the daemon process is the same before and after (no crash or restart), and the final valid import succeeds. The deep-nesting file must not be accepted as a graph.

### flow:mgwf-mapping-proposal
**Criteria:** MGWF-C-043.1, MGWF-C-043.2, MGWF-C-043.3
**Preconditions:** comfy-stub ready.
**Steps:**
```yaml
- forEach: {case: [{file: graphs/t2i-basic.json, mode: text_to_image}, {file: graphs/i2i-edit.json, mode: image_to_image}, {file: graphs/i2i-edit.json, mode: text_to_image}, {file: graphs/i2v-wan.json, mode: image_to_video}]}
  do:
    - tapOn: {id: mgwf.import.action}
    - chooseFile: {id: mgwf.import.file_input, file: $case.file}
    - select: {id: mgwf.import.mode, option: $case.mode}
    - readAll: {id: mgwf.mapping.target, within: mgwf.mapping.dialog}
```
**Observed:** each of the eight `mgwf.mapping.field.*` blocks is shown. For the common text to image graph, prompt is node 6 text, negative prompt node 7 text, width and height node 5, seed and steps node 3 (MGWF-C-043.1, vector `mgwf_proposal/pr-001`); for the image to image graph, input image is node 12 image (MGWF-C-043.2, `pr-002`); fields with no candidate (length in image graphs, width and height in the image to image graph, input image in a text mode) show `string:mgwf.mapping.unmapped` (MGWF-C-043.3, `pr-002`, `pr-003`, `pr-004`); the image to video graph maps prompt and negative prompt through its video conditioning node without mixing them (`pr-006`), and the text to video graph proposes length (`pr-007`). The proposal equals the vector's for every case.

### flow:mgwf-mapping-two-targets
**Criteria:** MGWF-C-043.4
**Preconditions:** comfy-stub ready; `graphs/t2i-basic.json` in the mapping step for text to image.
**Steps:**
```yaml
- tapOn: {id: mgwf.mapping.add_target, within: mgwf.mapping.field.seed}
- select: {id: mgwf.mapping.target.picker, within: mgwf.mapping.field.seed, option: "node 5 batch_size"}
- tapOn: {id: mgwf.mapping.target.remove, within: mgwf.mapping.field.seed, target: "node 5 batch_size"}
- tapOn: {id: mgwf.mapping.add_target, within: mgwf.mapping.field.prompt}
- select: {id: mgwf.mapping.target.picker, within: mgwf.mapping.field.prompt, option: "node 7 text"}
- tapOn: {id: mgwf.mapping.target.remove, within: mgwf.mapping.field.negative_prompt, target: "node 7 text"}
- tapOn: {id: mgwf.import.save}
- api: {call: submit, as: owner, body: {mode: text_to_image, workflow: $imported, prompt: "twice"}}
```
**Observed:** the seed field shows two targets after the add and one after the remove; prompt is saved with targets node 6 text and node 7 text; comfy-stub received a graph whose node 6 and node 7 text inputs are both `twice`. The two-sampler variant (`graphs/t2i-two-samplers.json`, proposed with seed on nodes 10 and 11, vector `mgwf_proposal/pr-005`) saved and run with seed 42 sends 42 to both nodes (vectors `mgwf_mapping_check/mc-013`, `mgwf_resolve/rs-009`).

### flow:mgwf-mapping-save-rules
**Criteria:** MGWF-C-044.1, MGWF-C-044.2, MGWF-C-044.3, MGWF-C-044.4, MGWF-C-044.5
**Preconditions:** comfy-stub ready (types from its listing); a second run with ComfyUI stopped (types from the file's literals).
**Steps:**
```yaml
- forEach: {case: [prompt_unmapped, i2v_image_unmapped, t2i_image_mapped, seed_to_text, prompt_unmapped_and_seed_to_text]}
  do:
    - mapping: {set: $case}
    - tapOn: {id: mgwf.import.save}
    - readAll: {id: mgwf.mapping.error, within: mgwf.mapping.dialog}
```
**Observed:** saving with prompt unmapped shows `string:mgwf.mapping.error.required` for prompt (MGWF-C-044.1, vector `mgwf_mapping_check/mc-003`); an image to video workflow with input image unmapped shows the required message for input image (MGWF-C-044.2, `mc-005`); a text to image workflow with input image mapped shows `string:mgwf.mapping.error.image_in_text_mode` (MGWF-C-044.3, `mc-006`); seed mapped to node 6 text shows `string:mgwf.mapping.error.type` naming node 6 and input text, with and without ComfyUI running (MGWF-C-044.4, `mc-007`, `mc-008`); a save with both problems lists both (MGWF-C-044.5, `mc-009`). In every refused case the storage probe shows nothing stored and the dialog stays open; fixing the problems lets the save through (`mc-001`).

### contract:mgwf-unsupported-field-ignored
**Criteria:** MGWF-C-045.1
**Preconditions:** `graphs/t2i-basic.json` imported as "No steps" with the steps mapping removed; comfy-stub ready.
**Steps:**
```yaml
- api: {call: submit, as: owner, body: {mode: text_to_image, workflow: $nosteps, prompt: "fox", steps: 30}, save: job}
- waitForEvent: {job: $job, end: true}
- api: {call: status, as: owner, job: $job}
```
**Observed:** the job is accepted; its record lists steps among its ignored fields; comfy-stub received node 3 steps 25, the file's value, not 30 (vector `mgwf_resolve/rs-003`). A requested negative prompt on a workflow that does not map it is ignored the same way (`rs-020`).

### flow:mgwf-ranges-and-defaults
**Criteria:** MGWF-C-046.1, MGWF-C-046.2, MGWF-C-046.3, MGWF-C-046.4
**Preconditions:** comfy-stub ready; `graphs/t2i-basic.json` (steps 25) in the mapping step for text to image; then `graphs/i2v-wan.json` for image to video; then a copy of `graphs/t2v-basic.json` with 48 at its length target in the mapping step for text to video.
**Steps:**
```yaml
- type: {id: mgwf.range.max, within: mgwf.mapping.field.steps, text: "151"}
- tapOn: {id: mgwf.import.save}
- assertVisible: {id: mgwf.range.error, within: mgwf.mapping.field.steps, text: "${string:mgwf.range.error.wider}"}
- type: {id: mgwf.range.max, within: mgwf.mapping.field.steps, text: "150"}
- assertVisible: {id: mgwf.range.default, within: mgwf.mapping.field.steps, value: "25"}
- tapOn: {id: mgwf.import.save}
- api: {call: capabilities, as: owner}
```
**Observed:** a steps maximum of 151 is refused with `string:mgwf.range.error.wider` naming steps between 1 and 150 from `value:mgen.steps.range`, and nothing is saved (MGWF-C-046.1, vector `mgwf_ranges/rg-001`); 150 is accepted (`rg-002`); the steps default shown and saved is 25, the file's value (MGWF-C-046.2, `rg-003`); width beyond `value:mgwf.image.side_range` and a video side beyond `value:mgwf.video.side_range` are refused the same way (`rg-007`, `rg-009`). The image to video workflow saved with no frame settings reports frames per second `value:mgwf.default.fps` and a frame rule of any whole count in the capabilities read (MGWF-C-046.3, `rg-014`), and a 2 second job on it writes 32 frames (`mgwf_frames/fr-007`). The text to video copy with 48 frames at its length target and 16 frames per second shows and saves a length default of 3 seconds, not 48, in `mgwf.range.default` within `mgwf.mapping.field.length` and in the capabilities read, and a job with no length on it writes 49 frames under its rule (MGWF-C-046.4, `rg-016`); a frame count that is not whole seconds, or whose length falls outside the length range, gives the default of `rg-017` to `rg-020`.

### contract:mgwf-edit-versions
**Criteria:** MGWF-C-047.1
**Preconditions:** an imported text to image workflow at version 1.
**Steps:**
```yaml
- api: {call: edit, as: owner, workflow: $imported, body: {mapping: {seed: []}}}
- api: {call: capabilities, as: owner, save: read1}
- api: {call: edit, as: owner, workflow: $imported, body: {name: "Renamed"}}
- api: {call: edit, as: owner, workflow: $imported, body: {mapping: {prompt: []}}}
- api: {call: capabilities, as: owner, save: read2}
```
**Observed:** after the mapping change the version is 2; after the rename it is 3; the refused edit (prompt unmapped) leaves it at 3 with the earlier mapping; a job run after each saved change records the version then current. Concurrent case: two edits sent at once end at version 5 or one is refused; never two different contents under one version.

### flow:mgwf-reimport-missing-target
**Criteria:** MGWF-C-047.2
**Preconditions:** `graphs/t2i-basic.json` imported for text to image with the proposed mapping (negative prompt on node 7 text); comfy-stub ready.
**Steps:**
```yaml
- tapOn: {id: mgwf.workflow.reimport, within: mgwf.workflow.item, item: imported}
- chooseFile: {id: mgwf.import.file_input, file: fixtures/graphs/t2i-replaced.json}
- assertVisible: {id: mgwf.mapping.error, within: mgwf.mapping.field.negative_prompt, text: "${string:mgwf.mapping.error.missing_target}"}
- tapOn: {id: mgwf.import.save}
- tapOn: {id: mgwf.mapping.target.remove, within: mgwf.mapping.field.negative_prompt, target: "node 7 text"}
- tapOn: {id: mgwf.import.save}
```
**Observed:** after the replace, prompt, width, height, seed and steps keep their targets and negative prompt's node 7 target is flagged with `string:mgwf.mapping.error.missing_target` (vector `mgwf_mapping_check/mc-014`); the first Save is refused and the stored workflow is still version 1 with the old graph; after removing the stale target the save succeeds as version 2 with the new graph (`mc-015`).

### contract:mgwf-job-fixed-at-acceptance
**Criteria:** MGWF-C-047.3, MGWF-C-048.2
**Preconditions:** comfy-stub holds renders until released; an imported text to image workflow "Held" at version 1 is active; a running job keeps the queue busy.
**Steps:**
```yaml
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "before edit"}, save: a}
- api: {call: submit, as: owner, body: {mode: text_to_image, workflow: $held, prompt: "before delete"}, save: b}
- api: {call: edit, as: owner, workflow: $held, body: {mapping: {steps: []}}}
- api: {call: delete, as: owner, workflow: $held}
- stub: {release: all}
- waitForEvent: {job: [a, b], end: true}
```
**Observed:** job a records "Held" version 1 and comfy-stub received the version 1 graph with node 3 steps written from the version 1 mapping (MGWF-C-047.3); job b, which named "Held" before it was deleted, still runs with it, records its name and version, and ends done (MGWF-C-048.2). A job submitted after the delete naming "Held" is refused with `string:mgwf.rule.workflow_unknown`.

### flow:mgwf-delete-active
**Criteria:** MGWF-C-048.1
**Preconditions:** an imported text to image workflow active; a subscriber on the event channel.
**Steps:**
```yaml
- tapOn: {id: mgwf.workflow.delete, within: mgwf.workflow.item, item: imported}
- assertVisible: {id: mgwf.delete.dialog, text: "${string:mgwf.delete.confirm}"}
- tapOn: {id: mgwf.delete.accept}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox"}, save: job}
```
**Observed:** the workflow leaves the list; the text to image row's active workflow is the default; the subscriber received the active change; the job records the default workflow (vector `mgwf_resolve/rs-018`). After a daemon restart the default is still active. Negative: dismissing the delete confirmation keeps the workflow and the active choice.

### flow:mgwf-import-readiness
**Criteria:** MGWF-C-049.1, MGWF-C-049.2
**Preconditions:** Case A: comfy-stub ready. Case B: comfy-stub stopped and not startable.
**Steps:**
```yaml
- tapOn: {id: mgwf.import.action}
- chooseFile: {id: mgwf.import.file_input, file: fixtures/graphs/t2i-custom-node.json}
- assertVisible: {id: mgwf.mapping.readiness, within: mgwf.mapping.dialog}
- tapOn: {id: mgwf.import.save}
```
**Observed:** in case A the mapping step shows `string:mgwf.readiness.nodes_missing` naming `MgwfUltraSharpen` before Save, and comfy-stub recorded a listing request during the import (MGWF-C-049.1, vector `mgwf_readiness/rd-003`); in case B the mapping step shows `string:mgwf.readiness.not_checked`, Save succeeds, and the saved workflow reads `not_checked` (MGWF-C-049.2). Starting ComfyUI afterwards turns case B's workflow into `nodes_missing` without a reload.

### contract:mgwf-active-choice
**Criteria:** MGWF-C-050.1, MGWF-C-050.2
**Preconditions:** `graphs/t2v-basic.json` imported for text to video as "My video"; comfy-stub ready with its models.
**Steps:**
```yaml
- api: {call: choose_active, as: owner, mode: text_to_video, workflow: $myvideo}
- api: {call: submit, as: owner, body: {mode: text_to_video, prompt: "fox", length_s: 3}, save: j1}
- daemon: {restart: true}
- api: {call: capabilities, as: owner}
- api: {call: submit, as: owner, body: {mode: text_to_video, prompt: "fox", length_s: 3}, save: j2}
```
**Observed:** j1 records "My video" and its version (MGWF-C-050.1); after the restart the capabilities read still shows "My video" active for text to video and j2 records it (MGWF-C-050.2). The other modes' active choices are unchanged. A hard kill right after the choose shows the same after start, so the choice is persisted when the call answers.

### flow:mgwf-choose-not-ready
**Criteria:** MGWF-C-050.3
**Preconditions:** `graphs/t2i-lora.json` imported for text to image with `mgwf_detail_lora.safetensors` absent, reading `models_missing`.
**Steps:**
```yaml
- tapOn: {id: mgwf.workflow.choose_active, within: mgwf.workflow.item, item: imported t2i-lora}
- assertVisible: {id: mgwf.workflow.active_badge, within: mgwf.workflow.item, item: imported t2i-lora}
- assertVisible: {id: mgwf.row.readiness, within: mgwf.row.text_to_image, text: "${string:mgwf.readiness.models_missing}"}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox"}}
```
**Observed:** the choice is accepted and the imported item carries `string:mgwf.row.active_badge`; its `models_missing` now shows in the card's header badge, not on its item (MGWF-C-074); a submission is then refused as in MGWF-C-012 (vector `mgwf_resolve/rs-010`).

### contract:mgwf-named-workflow
**Criteria:** MGWF-C-051.1, MGWF-C-051.2
**Preconditions:** text to image default active; an imported text to image workflow "Narrow" not active; image to video default present.
**Steps:**
```yaml
- api: {call: submit, as: owner, body: {mode: text_to_image, workflow: $narrow, prompt: "fox"}, save: j}
- api: {call: capabilities, as: owner}
- api: {call: submit, as: owner, body: {mode: text_to_image, workflow: default.image_to_video, prompt: "fox"}}
- api: {call: submit, as: owner, body: {mode: text_to_image, workflow: no-such-id, prompt: "fox"}}
```
**Observed:** j runs "Narrow" (record and submitted graph) and the active text to image workflow is still the default (MGWF-C-051.1, vector `mgwf_resolve/rs-015`); naming the image to video workflow, and naming an unknown ID, are each refused with `invalid_input` naming `string:mgwf.field.workflow` with `string:mgwf.rule.workflow_unknown`, and nothing is queued (MGWF-C-051.2, `rs-016`, `rs-017`).

### contract:mgwf-capabilities-read
**Criteria:** MGWF-C-060.1, MGWF-C-061.1, MGWF-C-045.2
**Preconditions:** `manifest-v1.json`; comfy-stub ready; "No steps" (steps unmapped) imported for text to image.
**Steps:**
```yaml
- api: {call: capabilities, as: owner, save: read}
```
**Observed:** the read has four modes, each with an active workflow ID and a list of selectable workflows carrying ID, name, version, default or imported, and readiness (MGWF-C-060.1). The test manifest's default text to image workflow reports its native size 512 × 512, width and height supported with range `value:mgwf.image.side_range` and multiple `value:mgwf.size.multiple`, and the presets of `value:mgwf.preset.image_sd15` with square as default, as the manifest entry lists them (vector `mgwf_presets/ps-001`; the shipped manifest is read by contract:mgwf-shipped-native-presets); the default text to video workflow lists the three presets of `value:mgwf.preset.video` with landscape as default and its frames per second (MGWF-C-061.1, `ps-002`); "No steps" reports steps unsupported, and every other field with its range and default (MGWF-C-045.2). Each of the eight fields appears for every workflow with a supported flag.

### flow:mgwf-capabilities-forwarded
**Criteria:** MGWF-C-060.3
**Preconditions:** link-pair: H with "My video" active for text to video, F (the phone daemon) forwarding to H; F has its own different local configuration (no ComfyUI).
**Steps:**
```yaml
- api: {call: capabilities, as: owner, on: H, save: host}
- api: {call: capabilities, as: owner, on: F, save: device}
```
**Observed:** `device` equals `host` in every mode's active workflow, selectable workflows, readiness, fields, ranges and presets; F reports nothing of its own. With the link cut, F's read reports the host as unreachable rather than local values.

### flow:mgwf-capabilities-push
**Criteria:** MGWF-C-060.4, MGWF-C-060.5
**Preconditions:** a subscriber on H's event channel and one on F's (link-pair); H on `manifest-v2-new-model.json` with version 1 in effect for text to image and the LoRA absent.
**Steps:**
```yaml
- events: {subscribe: s_host, as: owner}
- api: {call: choose_active, as: owner, mode: text_to_video, workflow: $myvideo}
- api: {call: download_accept, as: owner, mode: text_to_image, key: k}
- waitForEvent: {subscriber: s_host, change: version_in_effect}
```
**Observed:** s_host first receives a capabilities snapshot reporting text to image version 1 in effect and version 2 waiting for models (MGWF-C-060.5); after the choose, both subscribers receive the new active workflow without either issuing a read (MGWF-C-060.4); after the download, both receive the change of the version in effect to 2 with nothing waiting (MGWF-C-060.5). No read call was issued by either subscriber after subscribing.

### contract:mgwf-preset-fitting
**Criteria:** MGWF-C-061.2, MGWF-C-061.3
**Preconditions:** `graphs/t2i-basic.json` imported for text to image with width and height maximum 768, file size edited to 768 × 528; a second copy imported with width and height maximum 760 and multiple 16.
**Steps:**
```yaml
- api: {call: capabilities, as: owner, save: read}
- ui: {open: "Settings > Media generation > Workflows"}
```
**Observed:** the workflow lists square 768 × 768, portrait 528 × 768 and landscape 768 × 528 with landscape as default; each side fits 768 and each preset's aspect is within one multiple of the standard preset's (vector `mgwf_presets/ps-003`). The second workflow lists square 752 × 752, portrait 528 × 752 and landscape 752 × 528, and no preset side in the read or the panel is above 760 (MGWF-C-061.3, `ps-009`). The fitting of `ps-004` to `ps-008` and `ps-010` holds for the same workflow saved with those ranges and multiples.

### contract:mgwf-size-resolution
**Criteria:** MGWF-C-062.1, MGWF-C-062.2, MGWF-C-062.3, MGWF-C-062.4, MGWF-C-062.5, MGWF-C-062.6, MGWF-C-062.7, MGWF-C-062.8
**Preconditions:** `manifest-v1.json`; an imported image to image workflow "Edit" (`graphs/i2i-scaled.json`, its proposal plus width and height mapped by hand to node 14, the scale node) with width and height 256 to 2048 and multiple 16; an imported text to image workflow "Small" (`graphs/t2i-basic.json`) with width and height maximum 760 and multiple 16; comfy-stub ready; 3000 × 2000 and 200 × 100 PNG inputs written by the test.
**Steps:**
```yaml
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox", width: 4000, height: 1024}}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox", width: 1000, height: 1000}, save: rounded}
- api: {call: submit, as: owner, body: {mode: image_to_image, workflow: $edit, prompt: "fox", input_image: "3000x2000.png"}, save: fitted}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox"}, save: preset}
- api: {call: submit, as: owner, body: {mode: text_to_image, workflow: $small, prompt: "fox", width: 760, height: 512}, save: clamped}
- api: {call: submit, as: owner, body: {mode: image_to_image, workflow: $edit, prompt: "fox", input_image: "200x100.png"}, save: scaled_up}
- api: {call: submit, as: owner, body: {mode: text_to_video, prompt: "fox", width: 640}, save: width_only}
- api: {call: submit, as: owner, body: {mode: text_to_video, prompt: "fox", height: 640}, save: height_only}
```
**Observed:** width 4000 is refused with `invalid_input` naming width with `string:mgwf.rule.out_of_workflow_range` (MGWF-C-062.1, vector `mgwf_size/sz-001`); width 1000 is recorded as 1008 and comfy-stub received 1008 in node 5 width (MGWF-C-062.2, `sz-006`); the image to image job resolves to 2048 × 1360, recorded and written (MGWF-C-062.3, `sz-009`); the text to image job without size resolves to the manifest entry's default preset, 512 × 512, recorded and written to node 5 (MGWF-C-062.4, `sz-012`). Boundaries 2048 and 2049 behave as `sz-002` and `sz-003`. On "Small", width 760 is recorded and written as 752, not 768 (MGWF-C-062.5, `sz-016`). The 200 × 100 input is accepted, not refused for its size, and resolves to 512 × 256 in the record and in node 14; comfy-stub's upload of the input image received the 200 × 100 file unchanged (MGWF-C-062.6, `sz-017`). On the default text to video workflow width 640 alone resolves to 640 × 368 and height 640 alone to 1104 × 640, recorded and written to node 40 (MGWF-C-062.7, MGWF-C-062.8, `sz-018`, `sz-019`). A single side outside the range is refused naming that side (`sz-021`); a computed side beyond the range, a too narrow input and a minimum that is no multiple are clamped as `sz-020`, `sz-022` to `sz-024`; an image mode given one side follows the input's aspect (`sz-025`).

### contract:mgwf-length-resolution
**Criteria:** MGWF-C-063.1, MGWF-C-063.2, MGWF-C-063.3, MGWF-C-063.4
**Preconditions:** `manifest-v1.json` (video defaults at 16 frames per second, frame rule multiple of 4 plus 1, lengths from `value:mgwf.default.video_length_s`, 1 to 5 seconds); comfy-stub ready.
**Steps:**
```yaml
- api: {call: submit, as: owner, body: {mode: text_to_video, prompt: "fox", length_s: 6}}
- api: {call: submit, as: owner, body: {mode: text_to_video, prompt: "fox", length_s: 3}, save: three}
- api: {call: submit, as: owner, body: {mode: text_to_video, prompt: "fox"}, save: none}
- api: {call: submit, as: owner, body: {mode: text_to_video, prompt: "fox", length_s: 5}, save: five}
- api: {call: submit, as: owner, body: {mode: text_to_video, prompt: "fox", length_s: 1}, save: one}
```
**Observed:** 6 seconds is refused with `invalid_input` naming `string:mgwf.field.length` with `string:mgwf.rule.out_of_workflow_range` (MGWF-C-063.1, vector `mgwf_frames/fr-001`); 3 seconds writes 49 into node 40 length and records the length as 49 frames over 16 (MGWF-C-063.2, `fr-004`); no length writes the default length's 49 frames (MGWF-C-063.3, `fr-005`). 5 seconds writes 77 into node 40, not 81, whose 5.0625 seconds would leave the range, and records 77 frames over 16 (MGWF-C-063.4, `fr-002`); 1 second writes 17 (`fr-003`, `fr-011`). A count rounded below the minimum moves up as `fr-010`.

### contract:mgwf-seed-steps
**Criteria:** MGWF-C-064.1, MGWF-C-064.2
**Preconditions:** "Narrow" (steps 10 to 40, seed 0 to 1000) and "Two samplers" (seed on nodes 10 and 11) imported for text to image; comfy-stub ready.
**Steps:**
```yaml
- api: {call: submit, as: owner, body: {mode: text_to_image, workflow: $narrow, prompt: "fox", steps: 60}}
- api: {call: submit, as: owner, body: {mode: text_to_image, workflow: $two, prompt: "fox"}, save: drawn}
```
**Observed:** steps 60 (inside `value:mgen.steps.range`) is refused naming steps with `string:mgwf.rule.out_of_workflow_range` (MGWF-C-064.1, vector `mgwf_resolve/rs-004`; boundary 40 accepted, `rs-005`; seed and both-out cases `rs-006`, `rs-007`); the job with an empty seed records one seed within the workflow's seed range and comfy-stub received that same value in node 10 and node 11 noise seed (MGWF-C-064.2, `rs-008`). Twenty such jobs record at least two different seeds, so the value is drawn, not fixed.

### contract:mgwf-values-reach-graph
**Criteria:** MGWF-C-065.1, MGWF-C-065.2, MGWF-C-065.3
**Preconditions:** `manifest-v1.json`; comfy-stub ready and recording submitted graphs and uploads.
**Steps:**
```yaml
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "a \"quoted\" {braced} fox\nsecond line\ttab"}, save: text}
- api: {call: submit, as: owner, body: {mode: image_to_video, prompt: "turn", input_image: "fixtures/input-4x4.png", length_s: 3}, save: image}
```
**Observed:** node 6 text of the first graph equals the prompt byte for byte, and node 7 text is empty (MGWF-C-065.1, vector `mgwf_resolve/rs-002`, `rs-001`); node 52 image of the second graph equals the name comfy-stub returned for the upload (MGWF-C-065.2, `rs-019`); every input of both graphs that has no mapping (cfg, sampler, scheduler, denoise, loader names, save prefix, codec and the rest) equals the manifest graph's value (MGWF-C-065.3, `rs-021`).

### contract:mgwf-manifest-native-size
**Criteria:** MGWF-C-066.1, MGWF-C-066.4, MGWF-C-066.5
**Preconditions:** the shipped manifest (the file bundled into the build) and the node definition listing of contract:mgwf-manifest-built-in-nodes; the committed `fixtures/manifest-*.json`.
**Steps:**
```yaml
- check: {manifest: shipped, compare: every entry, against: "states native width and height"}
- check: {manifest: shipped, compare: presets of every image-mode entry (text to image, image to image), against: "rule of MGWF-C-066 applied to its native size and multiple"}
- check: {manifest: shipped, compare: size the graph holds at the first width and height targets of every image-mode entry, against: its default preset}
- check: {manifest: fixtures/manifest-v1.json, same three rules}
```
**Observed:** every entry of the shipped manifest, video entries included, states a native width and height, and the text to image and image to image entries state 512 × 512, `value:mgwf.native.sd15` (MGWF-C-066.1, vector `mgwf_manifest_entry/me-001`); each image-mode entry lists square at its native size marked default, portrait with the native side short and 1.5 times it rounded half up to the multiple long, and landscape the other way round, so the SD 1.5 entries list exactly `value:mgwf.preset.image_sd15` (MGWF-C-066.4, `mgwf_presets/ps-001`, `ps-011`, the rule `ps-012` to `ps-014`); the text to image entry's graph holds 512 at its width target and 512 at its height target, its default preset (MGWF-C-066.5), and the image to image entry's graph holds its default preset at its scale node. The test manifests pass the same rules (`me-001`, `me-002`), so flows run on conforming manifests. Negative controls, each run on a copy of the shipped manifest changed one way, are reported for that entry only: a video or image entry without a native size (`me-003`, `me-004`), the SD 1.5 entry offering `value:mgwf.preset.image` (`me-005`), its graph holding 1024 × 1024, the fault the owner reported (`me-006`), portrait marked default (`me-007`) and a stated native size its presets ignore (`me-009`); a consistent 768 entry passes (`me-008`), so the test follows the stated size rather than a constant.

### contract:mgwf-shipped-native-presets
**Criteria:** MGWF-C-066.2, MGWF-C-066.3, MGWF-C-066.9
**Preconditions:** shipped manifest run; comfy-stub ready; owner key; a subscriber on the event channel and, in a second pass, a forwarding device (link-pair) reading the host.
**Steps:**
```yaml
- api: {call: capabilities, as: owner, save: read}
- events: {subscribe: s, as: owner}
- api: {call: capabilities, as: owner, on: F, save: forwarded}
```
**Observed:** in `read`, the text to image default lists exactly three presets, square 512 × 512 marked default, portrait 512 × 768 and landscape 768 × 512, and no 1024 × 1024 preset or any preset side above 768 (MGWF-C-066.2, vector `mgwf_presets/ps-001`); the image to image default lists the same three with square 512 × 512 as default (MGWF-C-066.3, `ps-011`); the text to image default reports native size 512 × 512 and width and height supported with range `value:mgwf.image.side_range` and multiple `value:mgwf.size.multiple` (MGWF-C-066.9). The snapshot first received by `s` and the forwarding device's read report the same presets and native size, so every client reads them from the host (MGWF-C-108). The video defaults state their native size and still list `value:mgwf.preset.video` with landscape as default (`ps-002`, `ps-015`). Negative: on today's bundled manifest the read lists 1024 × 1024 as default and no native size, and fails.

### contract:mgwf-shipped-default-size
**Criteria:** MGWF-C-066.6, MGWF-C-066.7, MGWF-C-066.8
**Preconditions:** shipped manifest run; comfy-stub ready and recording every submitted graph; the text to image default active; owner key, and a remote-access credential with `media:generate` for the API pass.
**Steps:**
```yaml
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox"}, save: none}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox", width: 1024, height: 1024}, save: large}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox", width: 768}, save: width_only}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox", height: 768}, save: height_only}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox", width: 2048, height: 2048}, save: top}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox", width: 1000}, save: rounded}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox", width: 512, height: 768}, save: portrait}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox", width: 2064, height: 512}}
- forEach: {job: [$none, $large, $width_only, $height_only, $top, $rounded, $portrait]}
  do:
    - waitForEvent: {job: $job, end: true}
```
**Observed:** `none` is accepted, comfy-stub received 512 at the graph's width target and 512 at its height target, and the job records 512 × 512 (MGWF-C-066.6, vector `mgwf_size/sz-012`); `large` is accepted, not refused or reduced to the native size, writes 1024 × 1024 and records it (MGWF-C-066.7, `sz-027`); `width_only` resolves to 768 × 768 in the record and the graph (MGWF-C-066.8, `sz-028`), and `height_only` to 768 × 768 (`sz-029`). Boundaries: 2048 × 2048 is honoured (`sz-030`), width 1000 alone resolves to 1008 × 1008 (`sz-031`), the portrait preset sent as a size stays 512 × 768 (`sz-032`), and width 2064 is refused with `invalid_input` naming width with `string:mgwf.rule.out_of_workflow_range` and nothing is queued (`sz-003`'s rule). The same three cases sent with the remote-access credential record the same sizes; every source (a client's custom size, the chat model's tool call, the API) reaches resolution through the same job submission (MGWF-C-106), so the contract client's submission stands for each. Concurrent: the seven accepted jobs submitted back to back while the first renders each keep their own size in their record and graph.

### contract:mgwf-capability-routes
**Criteria:** MGWF-C-070.1, MGWF-C-070.2, MGWF-C-070.5
**Preconditions:** remote access on; credentials: R1 remote with `media:generate` only, R2 remote with `config:write` only, owner key; text to video set downloaded by TurboLLM; text to image file absent.
**Steps:**
```yaml
- api: {call: import_file, as: R1, file: fixtures/graphs/t2i-basic.json}
- api: {call: save_import, as: R1, mode: text_to_image, name: "Sneaky"}
- api: {call: download_accept, as: R1, mode: text_to_image, key: k}
- api: {call: remove_accept, as: R1, mode: text_to_video}
- api: {call: capabilities, as: R2}
- api: {call: capabilities, as: R1}
```
**Observed:** R1's import, download start and removal are refused naming `config:write`; the storage probe shows no new workflow, model-host stub records no request, and every text to video file is present (MGWF-C-070.1, MGWF-C-070.5, vector `mgwf_access` cases for import, download_start and remove_models); R2's capabilities read is refused with `permission_denied` naming `media:generate` (MGWF-C-070.2); R1's read succeeds. The owner key may do all of it (`mgwf_access` owner cases). Each remaining write (edit, replace, delete, choose, pause, resume, cancel) is sent once as R1 and refused.

### flow:mgwf-link-read-only
**Criteria:** MGWF-C-070.3, MGWF-C-070.4
**Preconditions:** link-pair; link token T1 with `media:generate` and `models:use`; link token T2 whose grant includes `media:generate` and `config:write`; H has the text to video set downloaded.
**Steps:**
```yaml
- api: {call: capabilities, as: T1, on: H}
- api: {call: choose_active, as: T1, on: H, mode: text_to_image, workflow: $imported}
- forEach: {call: [choose_active, import_file, remove_accept], as: T2, on: H}
- api: {call: capabilities, as: owner, on: H}
```
**Observed:** T1 reads the capabilities and is refused the active change (MGWF-C-070.3); T2 is refused the active change, the import and the model removal (MGWF-C-070.4, vector `mgwf_access` link cases); H's active choices, workflow list and model files are unchanged afterwards.

### inspect:mgwf-file-privacy
**Criteria:** MGWF-C-071.1
**Procedure:** import `graphs/t2i-addresses-and-marker.json` (holds `MGWF-MARKER-4c1e` in node titles), save, edit, run one job with it and one model download, with telemetry enabled; then search every daemon log file, every telemetry payload, and every file the daemon wrote outside its private workflow storage and ComfyUI's input folder.
**Observed:** the marker string appears in none of them, while the private storage does hold it (positive control); the log has one line per import, save, job and download state change carrying workflow ID, mode, version and readiness or state, and no graph content; telemetry received no payload from this feature.

### flow:mgwf-markup-as-text
**Criteria:** MGWF-C-071.2
**Preconditions:** comfy-stub ready; browser driver with a page-lifetime marker.
**Steps:**
```yaml
- tapOn: {id: mgwf.import.action}
- chooseFile: {id: mgwf.import.file_input, file: fixtures/graphs/t2i-markup-title.json}
- assertVisible: {id: mgwf.mapping.node_label, within: mgwf.mapping.field.prompt, text: "<img src=x onerror=\"window.__mgwfInjected=1\"><b>Prompt</b>"}
- evaluate: {expression: "window.__mgwfInjected", expect: undefined}
```
**Observed:** the node label shows the title's characters literally, including the angle brackets; no image or bold element exists inside the mapping dialog's accessibility tree for it; the injected global is unset.

### a11y:mgwf-keyboard-and-labels
**Criteria:** MGWF-C-072.1
**Preconditions:** Workflows section with one imported workflow and a `models_missing` default; mapping step open for `graphs/t2i-basic.json` in a second pass.
**Steps:**
```yaml
- keyboard: {tabThrough: mgwf.section, record: [focus order, accessible name, role]}
- keyboard: {tabThrough: mgwf.mapping.dialog, record: [focus order, accessible name, role]}
- keyboard: {activate: each control with Enter or Space}
```
**Observed:** every control of the section (choose active, edit, replace, delete, download, remove, recheck, import) and of the mapping step (mode, name, every target, add, remove, range inputs, save) is reached by Tab, has a non-empty accessible name from its visible label, and acts on Enter or Space as on a click; each row's accessible name includes its readiness text. An automated accessibility scan of both screens reports no unlabeled control.

### a11y:mgwf-confirmation-focus
**Criteria:** MGWF-C-072.2, MGWF-C-072.4
**Preconditions:** text to video default `models_missing`; text to image set downloaded by TurboLLM; screen reader live region log on.
**Steps:**
```yaml
- keyboard: {focus: {id: mgwf.row.models_download, within: mgwf.row.text_to_video}, press: Enter}
- assertFocus: {within: mgwf.confirm.dialog}
- keyboard: {press: Escape}
- assertFocus: {id: mgwf.row.models_download, within: mgwf.row.text_to_video}
- keyboard: {focus: {id: mgwf.row.models_remove, within: mgwf.row.text_to_image}, press: Enter}
- keyboard: {press: Escape}
- assertFocus: {id: mgwf.row.models_remove, within: mgwf.row.text_to_image}
- keyboard: {focus: {id: mgwf.row.models_remove, within: mgwf.row.text_to_image}, press: Enter}
- keyboard: {focus: {id: mgwf.remove.accept}, press: Enter}
```
**Observed:** focus moves into the download confirmation, Tab stays inside it, and closing it returns focus to `string:mgwf.models.download` (MGWF-C-072.2); the removal confirmation behaves the same and returns focus to `string:mgwf.models.remove`, and the finished removal produces exactly one polite announcement containing the freed size from `string:mgwf.remove.done` (MGWF-C-072.4).

### a11y:mgwf-download-announcements
**Criteria:** MGWF-C-072.3
**Preconditions:** text to video default's files absent; model-host stub throttled so the set takes 20 s and reports progress at least 20 times; live region log on; then a second run where one file fails its checksum.
**Steps:**
```yaml
- tapOn: {id: mgwf.row.models_download, within: mgwf.row.text_to_video}
- tapOn: {id: mgwf.confirm.accept}
- waitForEvent: {download: set, mode: text_to_video, state: done}
```
**Observed:** the live region log holds exactly one polite announcement at start and one at finish (`string:mgwf.download.done`) and none for progress updates; in the failing run exactly one polite announcement of the failure with its reason.

### flow:mgwf-card-content
**Criteria:** MGWF-C-074.1, MGWF-C-074.2, MGWF-C-074.3, MGWF-C-074.4, MGWF-C-074.5, MGWF-C-074.6, MGWF-C-074.7
**Preconditions:** run A: `manifest-v1.json`, every model present, comfy-stub ready, fresh data folder. Run B: the same daemon with "My portraits" (`graphs/t2i-basic.json`) imported and chosen active for text to image and "Detail LoRA test" (`graphs/t2i-lora.json`) imported for text to image with `mgwf_detail_lora.safetensors` absent; `mgwf_t2v_1b.safetensors` removed from comfy-install. Run C: run on `manifest-v1.json` with every version 1 model present, then restart on `manifest-v2-new-model.json` with the LoRA absent. Each run reads the section through the layout probe's visible text and accessibility tree; owner session unless stated.
**Steps:**
```yaml
- ui: {open: "Settings > Media generation > Workflows"}
- forEach: {mode: [text_to_image, text_to_video, image_to_image, image_to_video]}
  do:
    - assertVisible: {id: mgwf.row.readiness, within: "mgwf.row.$mode/mgwf.row.header"}
    - assertVisible: {id: mgwf.row.recheck, within: "mgwf.row.$mode/mgwf.row.header"}
    - assertVisible: {id: mgwf.workflow.version, within: "mgwf.row.$mode", text: "${string:mgwf.row.version}"}
    - read: {id: "mgwf.row.$mode", record: [visible text, accessible name, element order]}
- tapOn: {id: mgwf.row.recheck, within: mgwf.row.text_to_video}
- fs: {copy: "<models dir>/mgwf_t2v_1b.safetensors", to: "models/diffusion_models/"}
- tapOn: {id: mgwf.row.recheck, within: mgwf.row.text_to_video}
- read: {id: mgwf.row.text_to_video, record: [visible text]}
```
**Observed:** run A, every default ready: each card's visible text contains `string:mgwf.readiness.ready` exactly once, as the header's `mgwf.row.readiness`, and the card's accessible name includes it (MGWF-C-074.1, vector `mgwf_card_view/cv-001`). In every run, each `mgwf.workflow.item` holds its version exactly once, as `string:mgwf.row.version` in `mgwf.workflow.version`, and no other number in the card's visible text equals a workflow's version unless it is inside a `string:mgwf.row.version` or `string:mgwf.row.waiting_version` text (MGWF-C-074.3, `cv-001`, `cv-003`). Run B, text to video: the header badge reads `string:mgwf.readiness.models_missing` with count 1, that text appears nowhere else in the card, and `mgwf.row.missing_models` lists `mgwf_t2v_1b.safetensors` with its folder kind (MGWF-C-074.2, `cv-002`); after the file is copied and Check again is activated, the same badge reads `string:mgwf.readiness.ready` once and the missing list is gone, with no stale copy of the old state left anywhere in the card. Run B, text to image: "My portraits" appears once in the card, on the item carrying `string:mgwf.row.active_badge`, and no other line names the active workflow or its version (MGWF-C-074.4, `cv-003`); "Detail LoRA test", not active, shows `string:mgwf.readiness.models_missing` on its `mgwf.workflow.readiness`, while the ready default, not active, has no `mgwf.workflow.readiness` (MGWF-C-074.6, `cv-004`). In every card `mgwf.row.recheck` is inside `mgwf.row.header`, directly after `mgwf.row.readiness` in the header's element order, and nothing of the card sits between the header and `mgwf.workflow.list` except the body parts (MGWF-C-074.5); in the read of a linked device (link-pair, Turbo Link token) no card has `mgwf.row.recheck` (`cv-006`). Run C, text to image: the header badge reads ready (version 1 in effect), the default's item shows `string:mgwf.row.version` with 1 once, `mgwf.row.waiting_version` reads `string:mgwf.row.waiting_version` with 2 once, the number 2 appears nowhere else in the card, and the LoRA file is listed in `mgwf.row.missing_models` (MGWF-C-074.7, `cv-005`); when the import is chosen active instead, the waiting line is still shown once (`cv-010`). Edge states hold as `cv-007` to `cv-009`: a `nodes_missing` or `invalid` state only in the badge, and, with ComfyUI stopped, `not_checked` once in the badge and on non-active items only. Concurrent: while the text to video set downloads (run B with the model-host stub throttled), the header badge still reads `models_missing` once and the body shows the download set, never a second state text.

### golden:mgwf-section-layout
**Criteria:** MGWF-C-074.8, MGWF-C-074.9, MGWF-C-074.10
**Fixture:** `fixtures/cards-all-ready.json` and `fixtures/cards-mixed.json` loaded by the section state hook (the mixed state has the longest badge, `string:mgwf.readiness.nodes_missing` with two long node names, and the longest title, `string:mgwf.mode.image_to_image`); English strings; owner session (so every write control shows); window 1440 × 900, 820 × 900 and 390 × 900 CSS pixels at one device pixel per CSS pixel, light and dark theme, animations off; Settings > Media generation open, scrolled so each measured element is laid out (scrolling does not move one element against another).
**Generator:** `python3 -B tools/reference/mgwf_golden.py` writes `goldens/<state>-<width>-<theme>.layout.json` (12 captures) and `goldens/SOURCE.json`; `--check` fails on drift. The spec fixes no pixel sizes for the section, only that it matches the other Settings sections, so each golden is a layout golden: the expected content of every card (from `tools/reference/mgwf_card_view.py`) and the geometry relations the capture must hold, each within 1 px, against sibling elements measured in the same capture (the generator's docstring defines each relation).
**Observed:** for every capture, read with the layout probe: the content of each card equals the golden's (title, one badge, Check again, body texts, items with their version label and badges) and each `text_occurrences` count holds. At 1440 and 820, in both themes, `mgwf.section.heading` has the same computed font size, weight, colour, letter case and letter spacing as `mgen.settings.heading`, the parent section's heading (MGWF-C-074.8); `mgwf.import.action` has the same computed height, font, text colour, background and border as `settings.advanced.restart`, the Settings secondary button, its right edge is at the right content edge of `mgwf.section.header`, and its vertical centre is within 1 px of the heading's (MGWF-C-074.8). At 1440, 820 and 390: the space from `mgen.settings.section`'s bottom to `mgwf.section.header`'s top, and from each mode card's bottom to the next one's top, equals within 1 px the space between two consecutive section cards of `settings.content` in Settings > General measured at the same width and theme (MGWF-C-074.9). At 390, in both themes and both states: `mgwf.section.heading`, `mgwf.import.action` and every card's `mgwf.row.title`, `mgwf.row.readiness` and `mgwf.row.recheck` lie wholly inside the viewport and their card, none overlaps another, none has content wider than its box, and the document is no wider than the viewport; badge, Check again and Import workflow may wrap to the next line (MGWF-C-074.10). Each failing relation is reported with the capture name and both measured values. Negative controls: the same probe run on the section's current build (15 px heading, own top margin, primary Import button, readiness repeated) fails `same_text_style`, `gap_equals`, `same_button_style` and the content check, so each relation can fail.

### inspect:mgwf-strings-from-keys
**Criteria:** MGWF-C-073.1
**Procedure:** run the Workflows section, mapping step and both confirmations with a pseudo-locale that wraps every `mgwf.` string value in markers (for example `⟦…⟧`), over states covering every row state, readiness, download state, error and confirmation; collect every visible text node.
**Observed:** every visible text is either wrapped in markers, or is data (workflow and file names, node IDs and input names, numbers, sizes, paths, host names) inserted into a wrapped string's placeholder; no unwrapped literal text remains.

### flow:mgwf-locale-numbers
**Criteria:** MGWF-C-073.2
**Preconditions:** browser locale `de-DE`; text to video set downloading with a file of 1.5 MiB received of 4 MiB.
**Steps:**
```yaml
- locale: {set: de-DE}
- ui: {open: "Settings > Media generation > Workflows"}
- read: {id: mgwf.download.progress, within: mgwf.row.text_to_video}
- tapOn: {id: mgwf.row.models_download, within: mgwf.row.image_to_video}
- read: {id: mgwf.confirm.total}
```
**Observed:** the fractional sizes in the progress and confirmation use a comma as decimal separator (for example `1,5`); the percent and rate follow the locale's format; the same screens in `en-US` use a point, proving the format follows the locale.

### flow:mgwf-web-drop-file
**Criteria:** MGWF-W-001.1, MGWF-W-001.2
**Preconditions:** desktop browser; comfy-stub ready; section open; storage probe snapshot.
**Steps:**
```yaml
- drop: {on: {id: mgwf.section}, files: [fixtures/graphs/t2i-basic.json]}
- assertVisible: {id: mgwf.mapping.dialog}
- key: {press: Escape}
- drop: {on: {id: mgwf.section}, files: [fixtures/graphs/t2i-basic.json, fixtures/graphs/t2v-basic.json]}
- assertVisible: {id: mgwf.import.drop_message}
- drop: {on: {id: mgwf.section}, folder: fixtures/graphs}
```
**Observed:** dropping one API-format file opens the mapping step for it, with the proposal of `mgwf_proposal/pr-001` (MGWF-W-001.1); dropping two files, and dropping a folder, open no mapping step, store nothing, send no import request to the daemon, and show that one file is expected (MGWF-W-001.2).

### flow:mgwf-web-remote-import
**Criteria:** MGWF-W-001.3
**Preconditions:** a remote browser over LAN access with an owner-equivalent credential connected to daemon D1; a second daemon D2 on the network; net-capture on the browser and both daemons.
**Steps:**
```yaml
- ui: {open: "Settings > Media generation > Workflows", browser: remote}
- tapOn: {id: mgwf.import.action}
- chooseFile: {id: mgwf.import.file_input, file: fixtures/graphs/t2i-addresses-and-marker.json}
- tapOn: {id: mgwf.import.save}
```
**Observed:** the browser's requests carrying the file go only to D1; no other host (D2, `elsewhere.mgwf.test`, `tracker.mgwf.test`, any telemetry endpoint) receives the file or its marker; D1's storage holds the workflow and its capabilities read lists it; D2 has no new workflow.

### flow:mgwf-android-read-only
**Criteria:** MGWF-A-001.1, MGWF-A-001.2
**Preconditions:** link-pair with F as the Android app; H's machine name "studio-desk"; H has an imported text to video workflow active, the text to image default `models_missing`, the others ready.
**Steps:**
```yaml
- ui: {open: "Settings > Media generation > Workflows", device: android}
- assertVisible: {id: mgwf.managed_on_host, text: "${string:mgwf.managed_on_host}"}
- forEach: {mode: [text_to_image, text_to_video, image_to_image, image_to_video]}
  do:
    - assertVisible: {id: mgwf.workflow.active_badge, within: "mgwf.row.$mode"}
    - assertVisible: {id: mgwf.row.readiness, within: "mgwf.row.$mode"}
- assertNotVisible: {id: mgwf.import.action}
```
**Observed:** the screen names "studio-desk" in `string:mgwf.managed_on_host` and lists H's four modes with H's active workflow, version and readiness, matching H's capabilities read (MGWF-A-001.1); the accessibility tree of the screen has no import, edit, replace, delete, choose, download or remove control (`mgwf.import.action`, `mgwf.workflow.edit`, `mgwf.workflow.reimport`, `mgwf.workflow.delete`, `mgwf.workflow.choose_active`, `mgwf.row.models_download`, `mgwf.row.models_remove` all absent), and dropping a file on the section does nothing (MGWF-A-001.2).

### flow:mgwf-android-host-change
**Criteria:** MGWF-A-001.3
**Preconditions:** as flow:mgwf-android-read-only, screen open on the phone; link proxy able to cut and restore.
**Steps:**
```yaml
- api: {call: choose_active, as: owner, on: H, mode: text_to_image, workflow: $imported}
- assertVisible: {id: mgwf.workflow.active_badge, within: mgwf.workflow.item, item: "$imported", device: android, timeout: 5s}
- link: {cut: true}
- api: {call: choose_active, as: owner, on: H, mode: text_to_image, workflow: default.text_to_image}
- link: {restore: true}
- assertVisible: {id: mgwf.workflow.active_badge, within: mgwf.workflow.item, item: default.text_to_image, device: android, timeout: 10s}
```
**Observed:** the phone shows the new active workflow without the screen being reopened or the view reloaded (page-lifetime marker present); a change made while the link is down shows once the link is up again.

### flow:mgwf-android-forwarded-jobs
**Criteria:** MGWF-A-002.1, MGWF-A-002.2
**Preconditions:** link-pair with F as the Android app; H's text to image default has maximum width 2048; H's active text to video workflow is "My video"; F has no workflows of its own.
**Steps:**
```yaml
- api: {call: submit, as: owner, on: F, body: {mode: text_to_image, prompt: "fox", width: 4000, height: 1024}}
- api: {call: submit, as: owner, on: F, body: {mode: text_to_video, prompt: "fox", length_s: 3}, save: job}
- waitForEvent: {on: F, job: $job, end: true}
```
**Observed:** the first submission is refused on F with `invalid_input` naming width with `string:mgwf.rule.out_of_workflow_range` and H's minimum, maximum and workflow name, and nothing is queued on H (MGWF-A-002.1, vector `mgwf_size/sz-001`); the second job's record on F and on H names "My video" and its version on H (MGWF-A-002.2).
