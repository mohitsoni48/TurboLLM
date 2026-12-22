# Media generation workflows · common

Which ComfyUI workflow renders each of the four modes, and how it gets ready to run. TurboLLM ships one default workflow per mode (text to image, text to video, image to image or edit, image to video), versioned with the app. It can download the model files a default needs, but only after the user confirms a list that shows every file, its size, the free disk space and where it comes from; a download shows progress, survives a dropped connection or a restart by resuming, checks every file before use, and fails with a clear reason when the disk is full; the files TurboLLM downloaded can be removed again, never files the user placed. When an app update ships a default that needs new models, the previous version keeps working until they are downloaded. A user can also import a ComfyUI workflow of their own for a mode and map its inputs (prompt, negative prompt, input image, width, height, length, seed, steps). TurboLLM checks every imported file before keeping it and checks every workflow against the running ComfyUI. The user picks the active workflow for each mode. Each workflow states which fields it supports, their ranges and its size presets, so every client shows only what the workflow can use. Jobs, the queue, the backend contract, failure categories and the media store belong to the parent, media-generation (`specs/media-generation/common.md`), and are cited here, never restated.

Scope: the shipped default workflow per mode and its manifest; workflow readiness against the running ComfyUI; confirmed model downloads for the defaults (confirmation, destination, progress, pause, resume, cancel, restart, integrity, disk space); removing model files TurboLLM downloaded; the selection rules for the default models and their sign-off; keeping the previous default version usable after an update; importing ComfyUI workflow files per mode, validating them and mapping their inputs; editing, re-importing and deleting imported workflows; the active workflow per mode and an explicit workflow on a submission; per-workflow supported fields, ranges, defaults and size presets; resolving requested parameters against a workflow at job submission; the workflow capabilities read every client and linked device uses; the Settings > Media generation > Workflows section; access, privacy, accessibility and localisation of all of the above.

Not in scope: the job record, queue, swap, event stream, failure categories and media store (media-generation, cited by ID); the composer panel that shows the fields and presets, and how chat shows setup (media-generation/chat, which reads MGWF-C-060); the OpenAI-compatible endpoints' mapping of their own size and parameter names (media-generation/api); installing ComfyUI itself or ComfyUI custom nodes; downloading models for imported workflows in this version (owner decision, MGWF-C-030); removing or changing any model file TurboLLM did not download itself (MGWF-C-031); changing the media host's workflows or active choices from a linked device such as the phone (owner decision, MGWF-C-070, MGWF-A-001); the choice of the exact default models and ComfyUI version, which is made at implementation within MGWF-C-004 and recorded in the decision record; importing a workflow from an image file's embedded metadata, from a URL, or in ComfyUI's editor (non-API) format (MGWF-C-041); fields beyond the eight listed (for example strength, denoise, sampler or LoRA choice), which stay as the workflow file sets them; sharing workflows between TurboLLM installs; more than one active workflow per mode; iOS.

Owns: the workflow record and its versions; the shipped default manifest; workflow readiness; the input mapping and its type rules; per-workflow ranges, defaults and size presets; the workflow capabilities read; resolution of requested parameters against a workflow; the media model download set; the record of model files TurboLLM downloaded and their removal; the last default version in effect per mode; the Settings > Media generation > Workflows section; the `mgwf.` strings and `value:mgwf.` values below. It cites and does not restate: the backend contract (MGEN-C-101), job submit and its validation (MGEN-C-010, MGEN-C-011, MGEN-C-103), the job record's resolved parameters, workflow name and version and ignored fields (MGEN-C-013, MGEN-C-102), failure categories and `string:mgen.error.field_invalid` (MGEN-C-014), availability (MGEN-C-004, MGEN-C-110), the ComfyUI install location assumption (MGEN-C-003), the input upload to ComfyUI (MGEN-C-106), the forwarding backend (MGEN-C-005, MGEN-C-107), the `media:generate` capability and the config write capability (MGEN-C-070, MGEN-C-111), the existing model download manager (resume, checksum, disk guard, persisted download list, download concurrency setting), the existing Downloads list, the existing Settings > ComfyUI section (address, gate node install path), and the daemon event channel.

Approved by: (pending owner review)

Platforms in scope: web (desktop browser and remote or LAN browser, `web.md`) and Android (`android.md`).

## Terms

- **Workflow**: a ComfyUI graph in ComfyUI's API format plus everything TurboLLM needs to run it for one mode: mapping, ranges, defaults, size presets and, for video modes, its frame rule.
- **Default workflow**: a workflow shipped inside the app, one per mode, read-only.
- **Imported workflow**: a workflow the user brought in from a file.
- **Mapping target**: one input of one node of the graph (node ID plus input name) that a field's value is written into. A field may have several targets (for example one seed into two samplers).
- **Supported field**: a field with at least one mapping target. A field with none is unsupported and is ignored on submission.
- **Readiness**: whether a workflow can run on the current ComfyUI: `ready`, `models_missing`, `nodes_missing`, `invalid` or `not_checked`.
- **Model set**: the missing model files of one default workflow that one confirmation downloads together.
- **Folder kind**: the ComfyUI model folder a file belongs in (for example checkpoints, diffusion models, text encoders, VAE, CLIP vision, LoRAs), as ComfyUI names it.

## Values

Feature-local values, cited as `value:<key>`. Each marked `Assumption:` was not set by the owner.

| Key | Value | Note |
|---|---|---|
| `value:mgwf.import.max_bytes` | 5242880 | Assumption: 5 MiB per imported workflow file |
| `value:mgwf.import.max_nodes` | 1000 | Assumption: nodes per imported graph |
| `value:mgwf.import.max_per_mode` | 20 | Assumption: imported workflows kept per mode |
| `value:mgwf.name.max_chars` | 80 | Assumption: workflow name length |
| `value:mgwf.size.multiple` | 16 | Assumption: width and height are rounded to a multiple of this unless a workflow states another |
| `value:mgwf.image.side_range` | 256 to 2048 | Assumption: widest range of width and height for image modes, in pixels |
| `value:mgwf.video.side_range` | 256 to 1280 | Assumption: widest range of width and height for video modes, in pixels |
| `value:mgwf.preset.image` | square 1024 × 1024, portrait 832 × 1216, landscape 1216 × 832 | Assumption: default workflow presets for image modes, square is the default |
| `value:mgwf.preset.video` | square 640 × 640, portrait 480 × 832, landscape 832 × 480 | Assumption: default workflow presets for video modes, landscape is the default |
| `value:mgwf.default.video_length_s` | 1 to 5, default 3 | Assumption: length range of the default video workflows, inside `value:mgen.video.length_s` |
| `value:mgwf.default.fps` | 16 | Assumption: frames per second of the default video workflows, and the starting value for an imported one |
| `value:mgwf.default.vram_gib` | 12 | Owner decision: GPU memory in GiB that each default workflow must render within (MGWF-C-004) |
| `value:mgwf.download.disk_margin` | 1.1 | The existing download disk guard: free space must be at least the bytes still to write times this |

## Strings

Cited as `string:<key>`. English text is given here until the project has a shared localisation area; it is then moved there, not duplicated. Field names in errors use the `mgwf.field.` strings.

| Key | English |
|---|---|
| `string:mgwf.settings.title` | Workflows |
| `string:mgwf.mode.text_to_image` | Text to image |
| `string:mgwf.mode.text_to_video` | Text to video |
| `string:mgwf.mode.image_to_image` | Image to image / edit |
| `string:mgwf.mode.image_to_video` | Image to video |
| `string:mgwf.row.active` | Active: {name}, version {version} |
| `string:mgwf.row.default_badge` | Default |
| `string:mgwf.row.choose_active` | Use for {mode} |
| `string:mgwf.row.previous_version` | Using version {previous} until the models for version {new} are downloaded |
| `string:mgwf.field.prompt` | Prompt |
| `string:mgwf.field.negative_prompt` | Negative prompt |
| `string:mgwf.field.input_image` | Input image |
| `string:mgwf.field.width` | Width |
| `string:mgwf.field.height` | Height |
| `string:mgwf.field.length` | Length |
| `string:mgwf.field.seed` | Seed |
| `string:mgwf.field.steps` | Steps |
| `string:mgwf.field.workflow` | Workflow |
| `string:mgwf.readiness.ready` | Ready |
| `string:mgwf.readiness.models_missing` | {count} model files missing |
| `string:mgwf.readiness.nodes_missing` | ComfyUI is missing nodes: {nodes} |
| `string:mgwf.readiness.invalid` | Cannot run: {reason} |
| `string:mgwf.readiness.not_checked` | Not checked: ComfyUI is not running |
| `string:mgwf.action.recheck` | Check again |
| `string:mgwf.models.download` | Download models |
| `string:mgwf.confirm.title` | Download models for {mode}? |
| `string:mgwf.confirm.file` | {name} · {size} · {folder} |
| `string:mgwf.confirm.total` | {size} to download, {free} free on this disk |
| `string:mgwf.confirm.destination` | Saved to {path} |
| `string:mgwf.confirm.source` | From {host} |
| `string:mgwf.confirm.licence` | Licence: {licence} |
| `string:mgwf.confirm.accept` | Download |
| `string:mgwf.confirm.decline` | Cancel |
| `string:mgwf.download.progress` | {received} of {total} ({percent}) |
| `string:mgwf.download.speed` | {rate} per second |
| `string:mgwf.download.paused` | Paused |
| `string:mgwf.download.pause` | Pause |
| `string:mgwf.download.resume` | Resume |
| `string:mgwf.download.cancel` | Cancel download |
| `string:mgwf.download.retry` | Try again |
| `string:mgwf.download.failed` | Download failed: {reason} |
| `string:mgwf.download.insufficient_disk` | Not enough free disk space: {need} needed, {free} free. |
| `string:mgwf.download.checksum` | {name} did not match its expected checksum and was deleted. |
| `string:mgwf.download.network` | The connection was lost. Try again to continue where it stopped. |
| `string:mgwf.download.done` | Models for {mode} downloaded |
| `string:mgwf.models.remove` | Remove downloaded models |
| `string:mgwf.remove.title` | Remove downloaded models for {mode}? |
| `string:mgwf.remove.shared` | Also used by {modes}, which will need it downloaded again |
| `string:mgwf.remove.total` | {size} will be freed |
| `string:mgwf.remove.kept_note` | Model files you put into ComfyUI yourself are not removed. |
| `string:mgwf.remove.accept` | Remove |
| `string:mgwf.remove.decline` | Cancel |
| `string:mgwf.remove.busy` | Wait until the jobs using these models have finished. |
| `string:mgwf.remove.done` | {size} freed |
| `string:mgwf.manual.title` | Put these files into ComfyUI yourself |
| `string:mgwf.manual.reason_remote` | TurboLLM can download models only into a ComfyUI installed on this computer. |
| `string:mgwf.manual.reason_imported` | TurboLLM downloads models only for its own default workflows. |
| `string:mgwf.manual.file` | {name} into the {folder} folder |
| `string:mgwf.import.action` | Import workflow |
| `string:mgwf.import.mode` | Mode |
| `string:mgwf.import.name` | Name |
| `string:mgwf.import.save` | Save workflow |
| `string:mgwf.import.error.not_json` | This file is not valid JSON. |
| `string:mgwf.import.error.ui_format` | This is a ComfyUI editor file. In ComfyUI, use Export (API) and import that file. |
| `string:mgwf.import.error.not_a_graph` | This file does not contain a ComfyUI workflow. |
| `string:mgwf.import.error.too_large` | The file is larger than {max}. |
| `string:mgwf.import.error.too_many_nodes` | The workflow has more than {max} nodes. |
| `string:mgwf.import.error.broken_link` | Node {node} refers to node {target}, which does not exist. |
| `string:mgwf.import.error.limit` | {mode} already has {max} imported workflows. Delete one first. |
| `string:mgwf.import.error.no_output` | The workflow has no node that saves an image or video. |
| `string:mgwf.import.error.name` | Enter a name of 1 to {max} characters that no other {mode} workflow uses. |
| `string:mgwf.mapping.title` | Map inputs |
| `string:mgwf.mapping.unmapped` | Not supported by this workflow |
| `string:mgwf.mapping.add_target` | Add node input |
| `string:mgwf.mapping.error.required` | {field} must be mapped for {mode}. |
| `string:mgwf.mapping.error.type` | {field} cannot go into {node} {input}: it takes {type}. |
| `string:mgwf.mapping.error.image_in_text_mode` | A text mode cannot take an input image. |
| `string:mgwf.mapping.error.missing_target` | {node} {input} is no longer in the workflow. |
| `string:mgwf.range.min` | Minimum |
| `string:mgwf.range.max` | Maximum |
| `string:mgwf.range.default` | Default |
| `string:mgwf.range.fps` | Frames per second |
| `string:mgwf.range.frame_rule` | Frame count is a multiple of {n} plus {offset} |
| `string:mgwf.range.error.wider` | {field} must stay between {min} and {max}. |
| `string:mgwf.preset.square` | Square |
| `string:mgwf.preset.portrait` | Portrait |
| `string:mgwf.preset.landscape` | Landscape |
| `string:mgwf.preset.custom` | Custom size |
| `string:mgwf.edit` | Edit |
| `string:mgwf.reimport` | Replace file |
| `string:mgwf.delete` | Delete |
| `string:mgwf.delete.confirm` | Delete {name}? {mode} will use the default workflow. |
| `string:mgwf.rule.workflow_unknown` | no {mode} workflow with this ID |
| `string:mgwf.rule.workflow_not_ready` | the workflow is not ready ({readiness}) |
| `string:mgwf.rule.out_of_workflow_range` | must be between {min} and {max} for {workflow} |
| `string:mgwf.managed_on_host` | Workflows are managed on {machine}. |

## Product requirements

### Shipped default workflows

- **MGWF-C-001** The app ships one default workflow for each of the four modes, active until the user chooses another. Given a fresh install, When the user opens Settings > Media generation > `string:mgwf.settings.title`, Then it shows one row per mode (`string:mgwf.mode.text_to_image`, `string:mgwf.mode.text_to_video`, `string:mgwf.mode.image_to_image`, `string:mgwf.mode.image_to_video`), each with `string:mgwf.row.active` naming that mode's default workflow and the version shipped with this app, marked `string:mgwf.row.default_badge`, and its readiness.
  - **MGWF-C-001.1** `MGWF-C-102` On a fresh install the Workflows section shows four rows, one per mode, each with its default workflow active and marked Default.
  - **MGWF-C-001.2** `MGWF-C-102` Each row shows the version recorded for that default in the app's shipped manifest.
- **MGWF-C-002** Default workflows are versioned with the app, and an update changes nothing the user chose. Given an app update ships a changed default workflow, When TurboLLM starts on the new version, Then that default's row shows the new version, a job run with it records the new version (MGEN-C-013), and every imported workflow and every active choice is unchanged.
  - **MGWF-C-002.1** `MGWF-C-101` After an update whose manifest raises the text to image default's version and needs no new model file, the row and a new job's record show the new version.
  - **MGWF-C-002.2** `MGWF-C-101` An imported workflow that was active for a mode before an update is still active, with the same mapping, after it.
  - **MGWF-C-002.3** `MGWF-C-103` After an update whose default needs a new model file, that default's new version reads `models_missing` listing the new file.
- **MGWF-C-003** Default workflows are read-only. Given a default workflow, When the user views it, Then no edit, replace or delete control is offered for it, and a request to change or delete it is refused with nothing changed.
  - **MGWF-C-003.1** `MGWF-C-101` A default workflow's row offers no `string:mgwf.edit`, `string:mgwf.reimport` or `string:mgwf.delete` control.
  - **MGWF-C-003.2** `MGWF-C-101` A request to delete or change a default workflow is refused and the default is unchanged.
- **MGWF-C-004** Owner decision: the default models are chosen at implementation against fixed rules and signed off by the owner. Given the default workflow chosen for each mode, When its manifest entry is built, Then every model file it uses is under an open licence that allows TurboLLM's users to download and use it and allows redistribution, every node it uses is built into the target ComfyUI version, it renders its default size (and default length for video modes) on a GPU with `value:mgwf.default.vram_gib` GiB of memory, and the chosen models, their licences and the target ComfyUI version are recorded in the workflows decision record and signed off by the owner before release. Assumption: the image to image default is an instruction edit workflow whose prompt describes the change and whose output follows the input image's size. Given a ComfyUI of the target version with no custom nodes other than TurboLLM's gate node, When every model file of a default is present, Then that default reads `ready`.
  - **MGWF-C-004.1** `MGWF-C-103` With a ComfyUI of the target version that has no custom nodes and all of a default's model files present, each of the four defaults reads ready.
  - **MGWF-C-004.2** `MGWF-C-102` Every node type used by the shipped defaults is one the target ComfyUI version lists as built in.
  - **MGWF-C-004.3** `MGWF-C-102` Every model file in the shipped manifest names a licence from the decision record's list of open, redistributable licences.
  - **MGWF-C-004.4** `MGWF-C-102` Each default renders its default size, and for video modes its default length, on a GPU with `value:mgwf.default.vram_gib` GiB of memory without running out of memory.
  - **MGWF-C-004.5** `MGWF-C-102` The model files, licences and target ComfyUI version in the shipped manifest equal those in the workflows decision record, and that record carries the owner's sign-off.
- **MGWF-C-005** Owner decision: after an update, the previous default stays usable until the new one's models are downloaded. Given an update ships a new version of a default that needs model files that are not present, and the version in effect before the update reads `ready`, When the user looks at the mode or a job for that mode uses the default, Then the new version reads `models_missing` listing the new files with `string:mgwf.models.download` offered (MGWF-C-020), the row also shows `string:mgwf.row.previous_version`, and jobs run and record the previous version; once the new version reads `ready` (its downloaded files verified, MGWF-C-026), the next job runs and records the new version without a restart. A fresh install, or a previous version that is not ready either, has no fallback: the new version is used and MGWF-C-012 applies.
  - **MGWF-C-005.1** `MGWF-C-101` After such an update, a job for that mode naming no workflow is accepted, runs the previous version's graph and records the previous version.
  - **MGWF-C-005.2** `MGWF-C-101` After such an update, the mode's row shows the previous version in use and the new version waiting for its models.
  - **MGWF-C-005.3** `MGWF-C-103` When the new version reads ready after its last file is verified, the next job for that mode records the new version, with no restart of TurboLLM or ComfyUI.
  - **MGWF-C-005.4** `MGWF-C-101` After an update that skips an app version, the fallback is the version that was in effect before the update, not the skipped one.
  - **MGWF-C-005.5** `MGWF-C-101` After such an update, a previous version kept as fallback survives a daemon restart and is still used until the new version reads ready.

### Readiness

- **MGWF-C-010** Every workflow shows whether it can run now, and why not. Given a workflow, When its readiness is computed, Then it is exactly one of `ready` (`string:mgwf.readiness.ready`), `models_missing` (`string:mgwf.readiness.models_missing`, listing each missing file and its folder kind), `nodes_missing` (`string:mgwf.readiness.nodes_missing`, listing the node types ComfyUI lacks), `invalid` (`string:mgwf.readiness.invalid` with the reason, for example `string:mgwf.import.error.no_output`) or `not_checked` (`string:mgwf.readiness.not_checked`) when the backend is not `ready` (MGEN-C-004). When more than one applies, `invalid` is reported rather than `models_missing`, and `nodes_missing` rather than either. Assumption: `nodes_missing` comes first because a graph cannot be judged in full without the definitions of the nodes it uses.
  - **MGWF-C-010.1** `MGWF-C-103` A default with one model file absent from ComfyUI reads `models_missing` and lists that file with its folder kind.
  - **MGWF-C-010.2** `MGWF-C-103` An imported workflow using a node type ComfyUI does not have reads `nodes_missing` naming that type.
  - **MGWF-C-010.3** `MGWF-C-103` An imported workflow with no output node reads `invalid` with `string:mgwf.import.error.no_output`.
  - **MGWF-C-010.4** `MGWF-C-103` With ComfyUI stopped, every workflow reads `not_checked`.
  - **MGWF-C-010.5** `MGWF-C-103` A workflow lacking both a node type and a model file reads `nodes_missing` and also lists the missing model file.
  - **MGWF-C-010.6** `MGWF-C-103` An imported workflow with no output node that also uses a model file absent from ComfyUI reads `invalid` with `string:mgwf.import.error.no_output`, not `models_missing`.
- **MGWF-C-011** Readiness is checked again whenever it may have changed, without a page reload. Given the Workflows section is open, When the backend becomes `ready`, a model set finishes downloading, a workflow is imported, edited or replaced, or the user activates `string:mgwf.action.recheck`, Then readiness is recomputed and the shown state updates.
  - **MGWF-C-011.1** `MGWF-C-108` Starting ComfyUI while the section is open changes rows from `not_checked` to their computed readiness without a reload.
  - **MGWF-C-011.2** `MGWF-C-103` After the user copies a missing model file into ComfyUI's folder and activates `string:mgwf.action.recheck`, the workflow reads ready.
- **MGWF-C-012** A submission naming a workflow that cannot run is refused before queueing. Given a job submission (MGEN-C-010) whose resolved workflow reads `models_missing`, `nodes_missing` or `invalid`, When it is submitted, Then it is refused with category `invalid_input` (MGEN-C-014) naming `string:mgwf.field.workflow` with `string:mgwf.rule.workflow_not_ready`, and nothing is queued. A default whose new version reads `models_missing` while its previous version is usable is not refused; the previous version runs (MGWF-C-005). A workflow reading `not_checked` is accepted, so the parent can start ComfyUI (MGEN-C-003), and a fault found at render time ends the job as the backend reports it.
  - **MGWF-C-012.1** `MGWF-C-106` A submission for a mode whose active workflow reads `models_missing` is refused with `invalid_input` naming the workflow, and the queue is unchanged.
  - **MGWF-C-012.2** `MGWF-C-106` A submission while ComfyUI is stopped and its workflow reads `not_checked` is accepted and queued.

### Model downloads for the defaults

- **MGWF-C-020** Nothing is downloaded until the user confirms the full list. Given a default workflow reads `models_missing` and TurboLLM knows a ComfyUI install on this machine, When the user activates `string:mgwf.models.download`, Then a confirmation `string:mgwf.confirm.title` lists every missing file with `string:mgwf.confirm.file`, the total with `string:mgwf.confirm.total`, the destination with `string:mgwf.confirm.destination`, each source host with `string:mgwf.confirm.source` and each licence with `string:mgwf.confirm.licence`; only `string:mgwf.confirm.accept` starts the downloads, and `string:mgwf.confirm.decline` or dismissing starts nothing.
  - **MGWF-C-020.1** `MGWF-C-107` No request reaches a model host before the user accepts the confirmation.
  - **MGWF-C-020.2** `MGWF-C-107` The confirmation lists each missing file's name, size and folder kind, the total size, the free space at the destination, the destination path, the source host and the licence.
  - **MGWF-C-020.3** `MGWF-C-107` Declining or dismissing the confirmation starts no download and leaves no partial file.
  - **MGWF-C-020.4** `MGWF-C-107` Model files are never downloaded at install, at start or when a job is submitted.
- **MGWF-C-021** Only missing files are fetched, each once. Given a default whose files are partly present, or two defaults that share a file, When downloads are confirmed, Then files ComfyUI already lists in their folder kind are skipped, and a file needed by several defaults, or confirmed twice, is downloaded once.
  - **MGWF-C-021.1** `MGWF-C-107` Confirming a default with two of three files present downloads only the third.
  - **MGWF-C-021.2** `MGWF-C-107` Confirming the text to video and image to video defaults one after the other downloads a file they share once.
  - **MGWF-C-021.3** `MGWF-C-107` Accepting the same confirmation twice in quick succession creates one download per file.
- **MGWF-C-022** Disk space is checked before anything starts. Given the destination disk has less free space than the bytes still to write (this set plus the remaining bytes of every other unfinished download on that disk, whether queued, downloading, paused or failed with its partial file kept) times `value:mgwf.download.disk_margin`, When the user accepts, or a file of the set starts, resumes or is tried again, Then nothing starts or continues and `string:mgwf.download.insufficient_disk` shows the space needed and free.
  - **MGWF-C-022.1** `MGWF-C-107` With free space below the set's total times `value:mgwf.download.disk_margin`, accepting starts no download and shows the space needed and free.
  - **MGWF-C-022.2** `MGWF-C-107` A set that fits alone but not beside an unfinished chat model download on the same disk is refused.
  - **MGWF-C-022.3** `MGWF-C-107` A set that fits alone but not beside the remaining bytes of a paused download on the same disk is refused.
  - **MGWF-C-022.4** `MGWF-C-107` When the second file of an accepted set is about to start and free space has fallen below the remaining bytes of every unfinished download on the disk times `value:mgwf.download.disk_margin`, it does not start and shows the disk message, although it alone would fit.
- **MGWF-C-023** Download progress is visible while it runs. Given a model set is downloading, When the user looks at the mode's row or the existing Downloads list, from any browser, Then each file shows `string:mgwf.download.progress` and `string:mgwf.download.speed`, and the row shows the set's total progress, a percent that never goes down.
  - **MGWF-C-023.1** `MGWF-C-108` During a download the mode's row shows bytes received, total bytes, percent and speed, updating without a reload.
  - **MGWF-C-023.2** `MGWF-C-107` The same file appears in the existing Downloads list with the same progress.
  - **MGWF-C-023.3** `MGWF-C-108` A remote browser shows the same progress as the local one.
- **MGWF-C-024** A download can be paused, resumed and cancelled. Given a model set is downloading, When the user activates `string:mgwf.download.pause`, `string:mgwf.download.resume` or `string:mgwf.download.cancel`, Then pause stops transfer and keeps what was received, resume continues from it, and cancel stops the set's unfinished files, deletes their partial files, keeps finished files, and leaves the workflow `models_missing`.
  - **MGWF-C-024.1** `MGWF-C-107` Pausing then resuming a file continues from the bytes already received, not from zero.
  - **MGWF-C-024.2** `MGWF-C-107` Cancelling a set removes the partial files of its unfinished files and keeps its finished files.
- **MGWF-C-025** A broken connection or a restart costs no finished bytes. Given a model download is running, When the connection drops, Then the file shows `string:mgwf.download.failed` with `string:mgwf.download.network` and `string:mgwf.download.retry`, which continues from the bytes received; When TurboLLM restarts, Then unfinished files come back `string:mgwf.download.paused` and resume from their bytes. If the source file has changed meanwhile, the file starts again from zero rather than mixing versions.
  - **MGWF-C-025.1** `MGWF-C-107` Cutting the connection mid-file ends it failed with the network reason, and Try again continues from the bytes received.
  - **MGWF-C-025.2** `MGWF-C-107` After a daemon restart mid-download, the file shows paused, and Resume continues from its bytes.
  - **MGWF-C-025.3** `MGWF-C-107` When the source reports a different version of the file on resume, the file restarts from zero and finishes with the new version's checksum.
- **MGWF-C-026** A file is used only after its checksum matches. Given a model file finishes downloading, When its checksum differs from the manifest's, Then it is deleted, it ends failed with `string:mgwf.download.checksum`, and nothing appears under its name in ComfyUI's folder; until a file is verified it never has its final name there.
  - **MGWF-C-026.1** `MGWF-C-107` A served file with a wrong checksum ends failed with the checksum reason and is absent from ComfyUI's folder.
  - **MGWF-C-026.2** `MGWF-C-107` While a file downloads, ComfyUI's model listing does not contain its final name.
- **MGWF-C-027** A disk that fills up mid-download fails clearly and can resume. Given a download is running, When the disk runs out of space, Then the file ends failed with `string:mgwf.download.insufficient_disk`, its partial file is kept, and `string:mgwf.download.retry` after space is freed continues from it.
  - **MGWF-C-027.1** `MGWF-C-107` A write failing for lack of space ends the file failed with the disk reason and keeps its partial bytes.
  - **MGWF-C-027.2** `MGWF-C-107` Try again after space is freed continues from the kept bytes.
- **MGWF-C-028** When TurboLLM cannot place files, it says which files to place by hand. A ComfyUI address that is one of this computer's own addresses, including its LAN address, is on this computer. Given the ComfyUI address is on another machine, or no ComfyUI install location is known (MGEN-C-003), When a default reads `models_missing`, Then `string:mgwf.models.download` is not offered; instead `string:mgwf.manual.title` with `string:mgwf.manual.reason_remote` lists each file with `string:mgwf.manual.file` and its source address.
  - **MGWF-C-028.1** `MGWF-C-107` With a ComfyUI address on another machine, a `models_missing` default shows the manual list with folder kinds and source addresses and no download control.
  - **MGWF-C-028.2** `MGWF-C-107` With a local address but no known install location, the same manual list is shown.
  - **MGWF-C-028.3** `MGWF-C-107` With a ComfyUI address that is this computer's own LAN address and a known install location, a `models_missing` default offers `string:mgwf.models.download` and no manual list.
- **MGWF-C-029** A finished download makes the mode ready without restarting ComfyUI. Assumption: ComfyUI lists files added to its model folders on its next listing. Given every file of a default's set finished and verified, When readiness is rechecked (MGWF-C-011), Then the default reads `ready` and `string:mgwf.download.done` is shown.
  - **MGWF-C-029.1** `MGWF-C-103` When the last file of a set is verified, the default reads ready without ComfyUI being restarted.
- **MGWF-C-030** Owner decision: downloads come only from the shipped manifest, so imported workflows get no downloads in this version. Given an imported workflow reads `models_missing`, When the user views it, Then no download is offered; `string:mgwf.manual.title` with `string:mgwf.manual.reason_imported` lists each missing file and its folder kind, and no address found inside an imported file is ever requested by TurboLLM.
  - **MGWF-C-030.1** `MGWF-C-107` An imported workflow with a missing model offers no download control and lists the file and folder kind.
  - **MGWF-C-030.2** `MGWF-C-104` Importing and checking a workflow file that contains web addresses causes no request to those addresses.

- **MGWF-C-031** Owner decision: the user can remove the model files TurboLLM downloaded, and only those. Given a mode whose default (any version) uses model files that TurboLLM downloaded into ComfyUI's folders (MGWF-C-020), When the user activates `string:mgwf.models.remove` on that mode's row, Then a confirmation `string:mgwf.remove.title` lists each such file with `string:mgwf.confirm.file`, marks each file another mode's default also uses with `string:mgwf.remove.shared`, shows the space to be freed with `string:mgwf.remove.total` and states `string:mgwf.remove.kept_note`; only `string:mgwf.remove.accept` deletes the files, then `string:mgwf.remove.done` shows the space actually freed and readiness is rechecked (MGWF-C-011). A file TurboLLM did not download, including one that was already present when a download was confirmed (MGWF-C-021) and one the user has replaced since, is never listed or deleted. The action is not offered while a download of that mode's set is running or when TurboLLM downloaded nothing for the mode, and it is refused with `string:mgwf.remove.busy` while a queued or running job uses any of the files. Assumption: removal is per mode, and a file shared with another mode's default is removed with it after the warning.
  - **MGWF-C-031.1** `MGWF-C-111` The confirmation lists exactly the files TurboLLM downloaded for that mode's default, with name, size and folder kind, and the total to be freed.
  - **MGWF-C-031.2** `MGWF-C-111` Declining or dismissing the confirmation deletes nothing.
  - **MGWF-C-031.3** `MGWF-C-111` After accepting, the listed files are gone from ComfyUI's folders, the freed size is shown, and the mode's default reads `models_missing`.
  - **MGWF-C-031.4** `MGWF-C-111` A model file the user placed in ComfyUI's folder before confirming a download, which the download therefore skipped, is not listed and is still present after removal.
  - **MGWF-C-031.5** `MGWF-C-111` A downloaded file that the user overwrote with a different file of the same name is not listed or deleted.
  - **MGWF-C-031.6** `MGWF-C-111` A file also used by another mode's default is marked with the modes that use it, and after removal that mode reads `models_missing`.
  - **MGWF-C-031.7** `MGWF-C-111` Removal while a queued job uses one of the files is refused with the busy message and deletes nothing.
  - **MGWF-C-031.8** `MGWF-C-111` A mode for which TurboLLM downloaded nothing, or with a ComfyUI on another machine, offers no remove control.
  - **MGWF-C-031.9** `MGWF-C-111` The freed size shown equals the sum of the sizes of the files actually deleted.

### Importing a workflow

- **MGWF-C-040** A user can import a ComfyUI workflow for a mode. Given Settings > Media generation > `string:mgwf.settings.title`, When the user activates `string:mgwf.import.action`, chooses a workflow file in ComfyUI's API format, picks `string:mgwf.import.mode` and a `string:mgwf.import.name` (prefilled from the file name), confirms the mapping (MGWF-C-043) and activates `string:mgwf.import.save`, Then the workflow is listed under that mode with version 1 and its readiness, and becomes selectable as the mode's active workflow. A mode holds at most `value:mgwf.import.max_per_mode` imported workflows (`string:mgwf.import.error.limit`); names are 1 to `value:mgwf.name.max_chars` characters and unique within a mode ignoring letter case, on import and on rename (`string:mgwf.import.error.name`).
  - **MGWF-C-040.1** `MGWF-C-101` Importing a valid API-format file for text to image lists it under text to image with version 1 and its readiness.
  - **MGWF-C-040.2** `MGWF-C-101` The name field is prefilled with the file name without its extension.
  - **MGWF-C-040.3** `MGWF-C-101` An import into a mode that already holds `value:mgwf.import.max_per_mode` imported workflows is refused with the limit message and stores nothing.
  - **MGWF-C-040.4** `MGWF-C-101` A name already used by another workflow of the same mode, or longer than `value:mgwf.name.max_chars`, is refused with the name message.
  - **MGWF-C-040.5** `MGWF-C-101` A name that differs from another workflow of the same mode only in letter case, on import or on rename, is refused with the name message.
- **MGWF-C-041** A file in ComfyUI's editor format is refused with a way forward. Assumption: only the API format is accepted. Given a file saved from ComfyUI's editor (nodes and links lists rather than an API prompt), When it is imported, Then it is refused with `string:mgwf.import.error.ui_format` and nothing is stored.
  - **MGWF-C-041.1** `MGWF-C-104` An editor-format file is refused with the export-in-API-format message and nothing is stored.
- **MGWF-C-042** A broken or oversized file is refused with a reason and nothing is stored. Given a file that is not JSON (`string:mgwf.import.error.not_json`), holds no node graph (`string:mgwf.import.error.not_a_graph`), is larger than `value:mgwf.import.max_bytes` (`string:mgwf.import.error.too_large`), has more than `value:mgwf.import.max_nodes` nodes (`string:mgwf.import.error.too_many_nodes`), or has a node whose input refers to a node that does not exist (`string:mgwf.import.error.broken_link`), When it is imported, Then it is refused with that message and nothing is stored, and the app stays responsive.
  - **MGWF-C-042.1** `MGWF-C-104` A truncated JSON file is refused with the not-JSON message.
  - **MGWF-C-042.2** `MGWF-C-104` A file over `value:mgwf.import.max_bytes` is refused with the too-large message without being parsed in full.
  - **MGWF-C-042.3** `MGWF-C-104` A graph with `value:mgwf.import.max_nodes` plus one nodes is refused with the too-many-nodes message.
  - **MGWF-C-042.4** `MGWF-C-104` A node input that refers to a missing node is refused naming both nodes.
  - **MGWF-C-042.5** `MGWF-C-104` A JSON object whose entries lack a node type is refused with the not-a-graph message.
  - **MGWF-C-042.6** `MGWF-C-104` A deeply nested or very long-string file within the size cap is refused or imported without the daemon stalling or crashing.
- **MGWF-C-043** TurboLLM proposes a mapping and the user confirms it. Assumption: the proposal follows the rules of MGWF-C-105. Given a valid graph, When the mapping step `string:mgwf.mapping.title` opens, Then each of the eight fields shows its proposed targets or `string:mgwf.mapping.unmapped`, and the user can change, add (`string:mgwf.mapping.add_target`) or remove targets before saving.
  - **MGWF-C-043.1** `MGWF-C-105` For a common text to image graph (two text encoders feeding a sampler's positive and negative inputs, an empty latent, a sampler and a save node) the proposal maps prompt, negative prompt, width, height, seed and steps to the right node inputs.
  - **MGWF-C-043.2** `MGWF-C-105` For an image to image graph with one image loader, the proposal maps input image to that loader.
  - **MGWF-C-043.3** `MGWF-C-105` A field with no likely target is proposed as unmapped.
  - **MGWF-C-043.4** `MGWF-C-105` The user can map one field to two node inputs, and both receive the value on submission.
- **MGWF-C-044** A mapping is saved only when it fits the mode and the node inputs. Given a mapping, When the user saves it, Then it is refused with every problem listed when prompt is unmapped, input image is unmapped in an image mode (`string:mgwf.mapping.error.required`), input image is mapped in a text mode (`string:mgwf.mapping.error.image_in_text_mode`), or a target cannot take the field's type (`string:mgwf.mapping.error.type`: text for prompt and negative prompt, an image loader's image for input image, a whole number for width, height, length, seed and steps).
  - **MGWF-C-044.1** `MGWF-C-105` Saving with prompt unmapped is refused with the required message.
  - **MGWF-C-044.2** `MGWF-C-105` Saving an image to video workflow with input image unmapped is refused with the required message.
  - **MGWF-C-044.3** `MGWF-C-105` Saving a text to image workflow with input image mapped is refused with the text-mode message.
  - **MGWF-C-044.4** `MGWF-C-105` Mapping seed to a text input is refused with the type message naming the node and input.
  - **MGWF-C-044.5** `MGWF-C-105` A save with two problems lists both.
- **MGWF-C-045** Unmapped fields are unsupported and ignored. Given a workflow with steps unmapped, When a job requests steps, Then the job is accepted, the value written by the workflow file is used, and steps is listed in the job's ignored fields (MGEN-C-013); the capabilities read (MGWF-C-060) reports steps unsupported so clients can hide it.
  - **MGWF-C-045.1** `MGWF-C-106` A job requesting steps on a workflow without a steps mapping is accepted and records steps as ignored.
  - **MGWF-C-045.2** `MGWF-C-108` The capabilities read lists steps as unsupported for that workflow.
- **MGWF-C-046** Each imported workflow has its own ranges and defaults, never wider than the parent's. Given the mapping step, When the user sets `string:mgwf.range.min`, `string:mgwf.range.max` and `string:mgwf.range.default` for a supported width, height, length, seed or steps, and for a video mode `string:mgwf.range.fps` and `string:mgwf.range.frame_rule`, Then values outside the parent's bounds (`value:mgen.steps.range`, `value:mgen.seed.range`, `value:mgen.video.length_s`) or the side range of the mode (`value:mgwf.image.side_range`, `value:mgwf.video.side_range`) are refused with `string:mgwf.range.error.wider`; unset ranges take those bounds, and each default starts as the value the file holds at the field's first target, except length in a video mode: the file holds a frame count there, so the length default starts as that frame count divided by the workflow's frames per second, in seconds, clamped into the length range.
  - **MGWF-C-046.1** `MGWF-C-105` Setting a steps maximum above the parent's maximum is refused with the wider message.
  - **MGWF-C-046.2** `MGWF-C-105` The steps default of a newly imported workflow equals the steps value written in the file.
  - **MGWF-C-046.3** `MGWF-C-105` A video workflow imported with no frame settings uses `value:mgwf.default.fps` and a frame rule of any whole count.
  - **MGWF-C-046.4** `MGWF-C-105` A video workflow imported with 48 at its length target and 16 frames per second has a length default of 3 seconds, not 48.
- **MGWF-C-047** An imported workflow can be edited and its file replaced, and every saved change gets a new version. Given an imported workflow, When the user changes its name, mapping or ranges via `string:mgwf.edit`, or replaces its file via `string:mgwf.reimport`, Then the change is saved as the next version number; a replaced file keeps every mapping target that still exists in the new graph and marks each that does not with `string:mgwf.mapping.error.missing_target` until fixed; jobs record the version that ran.
  - **MGWF-C-047.1** `MGWF-C-101` Saving a changed mapping raises the workflow's version by one.
  - **MGWF-C-047.2** `MGWF-C-105` Replacing the file with one that lacks a mapped node keeps the other targets and flags the missing one, and saving is refused until it is fixed.
  - **MGWF-C-047.3** `MGWF-C-106` A job submitted before an edit and run after it records the earlier version and runs the earlier graph.
- **MGWF-C-048** An imported workflow can be deleted, and its mode falls back to the default. Given an imported workflow, When the user activates `string:mgwf.delete` and confirms `string:mgwf.delete.confirm`, Then it leaves the list, and if it was active the mode's active workflow becomes the default; jobs already submitted with it still run as submitted.
  - **MGWF-C-048.1** `MGWF-C-101` Deleting the active imported workflow of a mode makes that mode's default active.
  - **MGWF-C-048.2** `MGWF-C-106` A queued job that named a workflow deleted after submission still runs with it.
- **MGWF-C-049** An imported workflow is checked against ComfyUI as soon as it can be. Given ComfyUI is `ready`, When a workflow is imported or replaced, Then before the user saves, the mapping step shows its readiness (MGWF-C-010), including missing nodes, missing models and a missing output node; with ComfyUI not ready the workflow can still be saved and reads `not_checked`.
  - **MGWF-C-049.1** `MGWF-C-103` Importing a workflow with a custom node ComfyUI lacks shows `nodes_missing` naming it in the mapping step.
  - **MGWF-C-049.2** `MGWF-C-103` Importing while ComfyUI is stopped saves the workflow with readiness `not_checked`.

### Active workflow per mode

- **MGWF-C-050** The user picks the active workflow of each mode, and the choice persists. Given a mode with a default and imported workflows, When the user activates `string:mgwf.row.choose_active` on one of them, Then it becomes the mode's active workflow, is used by the next submission for that mode that names no workflow, and stays active across restarts and app updates. A workflow that is not ready may be chosen; its readiness stays shown and MGWF-C-012 applies.
  - **MGWF-C-050.1** `MGWF-C-101` After choosing an imported workflow for text to video, a text to video job that names no workflow records that workflow's name and version.
  - **MGWF-C-050.2** `MGWF-C-101` The choice is still active after a daemon restart.
  - **MGWF-C-050.3** `MGWF-C-103` A workflow reading `models_missing` can be chosen and its row keeps showing that readiness.
- **MGWF-C-051** A submission may name another workflow of the same mode. Given a job submission that names a workflow ID (MGEN-C-010), When it is resolved, Then that workflow is used instead of the active one; an unknown ID, or one of another mode, is refused with `invalid_input` naming `string:mgwf.field.workflow` with `string:mgwf.rule.workflow_unknown`.
  - **MGWF-C-051.1** `MGWF-C-106` A text to image job naming a non-active text to image workflow runs that workflow, and the active choice is unchanged.
  - **MGWF-C-051.2** `MGWF-C-106` A text to image job naming an image to video workflow is refused naming the workflow field.

### Fields, ranges and size presets

- **MGWF-C-060** Every client learns what each workflow supports from one read. Given any client, a linked device forwarding to this media host, or a consumer sub-feature, When it reads the workflow capabilities, Then for each mode it gets the active workflow and every selectable workflow with ID, name, version, default or imported, readiness, and for each of the eight fields whether it is supported, its range, default and, for width and height, the multiple and size presets; for video modes also the frames per second; for a default, the version in effect and any newer version waiting for its models (MGWF-C-005).
  - **MGWF-C-060.1** `MGWF-C-108` The capabilities read returns four modes, each with an active workflow ID and a list of selectable workflows with their readiness.
  - **MGWF-C-060.2** `MGWF-C-108` For the default text to image workflow the read reports width and height supported with `value:mgwf.image.side_range`, multiple `value:mgwf.size.multiple` and the presets of `value:mgwf.preset.image`.
  - **MGWF-C-060.3** `MGWF-C-108` A device forwarding to this media host gets the host's capabilities, not its own.
  - **MGWF-C-060.4** `MGWF-C-108` After the active workflow changes, a subscribed client receives the new capabilities without polling.
  - **MGWF-C-060.5** `MGWF-C-108` While a default's previous version is in effect (MGWF-C-005), the read reports that version as in effect and the newer version as waiting for models, and reports the change when the newer version takes effect.
- **MGWF-C-061** Each workflow offers named size presets. Given a workflow that supports width and height, When its capabilities are read, Then it lists `string:mgwf.preset.square`, `string:mgwf.preset.portrait` and `string:mgwf.preset.landscape` with sizes and one marked default, and `string:mgwf.preset.custom` is allowed within its range. Defaults use `value:mgwf.preset.image` or `value:mgwf.preset.video`; an imported workflow gets those presets scaled down, keeping their aspect and rounded to its multiple, until each fits its range, and a side that rounding takes outside the range is clamped to the nearest multiple inside it, with the size in its file as the default when it fits a preset, else square.
  - **MGWF-C-061.1** `MGWF-C-108` The default text to video workflow lists the three video presets with landscape as default.
  - **MGWF-C-061.2** `MGWF-C-105` An imported image workflow with a width and height maximum of 768 lists presets that each fit 768 and keep the preset aspect within one multiple.
  - **MGWF-C-061.3** `MGWF-C-105` An imported image workflow with a width and height maximum of 760 and multiple 16 lists the square preset as 752 × 752, and no preset side above 760.
- **MGWF-C-062** Requested sizes are checked and fitted at submission. Given a job with width and height, When it is resolved against its workflow, Then a side outside the workflow's range is refused with `invalid_input` naming that field with `string:mgwf.rule.out_of_workflow_range`; a side inside the range is rounded to the nearest multiple; a missing size takes the default size, which is the default preset, except in an image mode whose workflow maps size, where it is the input image's size scaled to fit the range with its aspect kept: scaled down when a side is above the maximum and scaled up when a side is below the minimum, so an input image smaller than the minimum is never refused for its size; when only one side is given, the other side takes the aspect ratio of the default size; every side, after rounding, is clamped to the nearest multiple inside the range, so a resolved side never leaves the range; the resolved size is recorded (MGEN-C-013). Assumption: scaling up changes only the resolved size written to the width and height targets, and the input image is uploaded as given (MGEN-C-106); when an input image is so narrow that keeping its aspect would push its longer side above the maximum, the longer side is clamped and the aspect is not kept.
  - **MGWF-C-062.1** `MGWF-C-106` A width of 4000 on a workflow with maximum 2048 is refused naming width.
  - **MGWF-C-062.2** `MGWF-C-106` A width of 1000 with multiple 16 is recorded as 1008 and written to the width target.
  - **MGWF-C-062.3** `MGWF-C-106` An image to image job with no size and a 3000 × 2000 input on a workflow with maximum 2048 resolves to 2048 × 1360.
  - **MGWF-C-062.4** `MGWF-C-106` A text to image job with no size resolves to the default preset's size.
  - **MGWF-C-062.5** `MGWF-C-106` A width of 760 on a workflow with maximum 760 and multiple 16 is recorded as 752, not 768.
  - **MGWF-C-062.6** `MGWF-C-106` An image to image job with no size and a 200 × 100 input on a workflow with minimum 256 is accepted and resolves to 512 × 256.
  - **MGWF-C-062.7** `MGWF-C-106` A text to video job on the default workflow (landscape 832 × 480 default) giving width 640 and no height resolves to 640 × 368.
  - **MGWF-C-062.8** `MGWF-C-106` A text to video job on the default workflow giving height 640 and no width resolves to 1104 × 640.
- **MGWF-C-063** Video length is checked against the workflow and turned into frames. Given a video job, When its length is resolved, Then a length outside the workflow's range is refused naming `string:mgwf.field.length` with `string:mgwf.rule.out_of_workflow_range`; otherwise it becomes a frame count of length times frames per second, rounded to the nearest count the frame rule allows and then, if that count's length falls outside the range, moved to the nearest allowed count whose length is inside it, written to the length targets, and the resolved length is recorded as that frame count over the frames per second; a missing length takes the default.
  - **MGWF-C-063.1** `MGWF-C-106` A 6 second request to a default video workflow is refused naming length.
  - **MGWF-C-063.2** `MGWF-C-106` A 3 second request at 16 frames per second with a frame rule of a multiple of 4 plus 1 writes 49 frames.
  - **MGWF-C-063.3** `MGWF-C-106` A video job with no length writes the default length's frame count.
  - **MGWF-C-063.4** `MGWF-C-106` A 5 second request to a workflow with a 1 to 5 second range, 16 frames per second and a frame rule of a multiple of 4 plus 1 writes 77 frames, not 81.
- **MGWF-C-064** Seed and steps follow the workflow's range and defaults. Given a job, When seed and steps are resolved, Then a value outside the workflow's range is refused naming the field with `string:mgwf.rule.out_of_workflow_range`; a missing steps takes the workflow default; an empty seed becomes a random value within the workflow's range, the same value written to every seed target and recorded (MGEN-C-013).
  - **MGWF-C-064.1** `MGWF-C-106` A steps value inside the parent's range but above the workflow's maximum is refused naming steps.
  - **MGWF-C-064.2** `MGWF-C-106` A job with an empty seed on a workflow with two seed targets writes the same value to both and records it.
- **MGWF-C-065** Prompt, negative prompt and input image reach the graph unchanged. Given a resolved job, When the workflow is handed to the backend (MGEN-C-101), Then each prompt target holds the prompt exactly, each negative prompt target holds the negative prompt exactly (empty when none was given and the field is supported), and each input image target holds the name ComfyUI gave the uploaded image (MGEN-C-106); every other input keeps the file's value.
  - **MGWF-C-065.1** `MGWF-C-106` A prompt with quotes, braces and line breaks reaches its target input unchanged.
  - **MGWF-C-065.2** `MGWF-C-106` An image to video job's loader target holds the uploaded image's ComfyUI name.
  - **MGWF-C-065.3** `MGWF-C-106` Inputs with no mapping are sent with the values from the workflow file.

### Access, privacy, accessibility and localisation

- **MGWF-C-070** Changing workflows or model files needs the config write capability on the media host itself; linked devices can only read; reading capabilities needs `media:generate`. Given a remote-access credential with a capability grant, When it imports, edits, replaces, deletes or chooses a workflow, or starts, pauses, resumes or cancels a model download, or removes downloaded models, without config write, Then it is refused with nothing changed; a remote-access credential with no grant is allowed. Owner decision: given a Turbo Link credential (a linked device such as the phone), When it attempts any of those changes, including choosing the media host's active workflow, Then it is refused with nothing changed, whatever its grant. Reading the capabilities without `media:generate` is refused with `permission_denied` (MGEN-C-070).
  - **MGWF-C-070.1** `MGWF-C-109` A remote credential without config write is refused an import and a download start, and nothing is stored or started.
  - **MGWF-C-070.2** `MGWF-C-109` A credential without `media:generate` is refused the capabilities read.
  - **MGWF-C-070.3** `MGWF-C-109` A Turbo Link token with `media:generate` but not config write can read capabilities and cannot change the active workflow.
  - **MGWF-C-070.4** `MGWF-C-109` A Turbo Link token whose grant includes config write is refused a change of the active workflow, an import and a model removal, and nothing changes on the media host.
  - **MGWF-C-070.5** `MGWF-C-109` A remote credential without config write is refused a model removal and no file is deleted.
- **MGWF-C-071** Imported workflow files stay on the user's machines. Assumption. Given an imported workflow file (which may hold keys or paths), When it is stored or used, Then it is kept only in TurboLLM's private storage, sent only to the selected ComfyUI as part of a job, never written to the daemon log or sent to telemetry, and shown in the interface as plain text.
  - **MGWF-C-071.1** `MGWF-C-109` After importing a file containing a marker string and running a job with it, the marker appears in no log file and no telemetry payload.
  - **MGWF-C-071.2** `MGWF-C-104` A node name containing markup is shown as literal text in the mapping step.
- **MGWF-C-072** The Workflows section, mapping step and confirmation work with a screen reader and keyboard. Given these screens and the download and removal confirmations, When used with a screen reader or keyboard only, Then every control is labelled, focusable and operable, readiness is part of each row's accessible name, focus moves into a confirmation and back to the control that opened it, a download's start, finish and failure are each announced once, politely, never every progress update, and a removal's result is announced once.
  - **MGWF-C-072.1** `MGWF-C-110` Every control of the Workflows section and mapping step can be reached and operated by keyboard and has a label.
  - **MGWF-C-072.2** `MGWF-C-110` Closing the confirmation returns focus to `string:mgwf.models.download`.
  - **MGWF-C-072.3** `MGWF-C-110` A full download produces one announcement at start and one at finish, and none for progress.
  - **MGWF-C-072.4** `MGWF-C-110` Closing the removal confirmation returns focus to `string:mgwf.models.remove`, and a finished removal is announced once with the space freed.
- **MGWF-C-073** Text is localised and sizes and numbers follow the locale. Given any locale, When this feature's screens are shown, Then their text comes from `mgwf.` string keys, and byte sizes, rates, percents and pixel sizes are formatted by the locale's rules.
  - **MGWF-C-073.1** `MGWF-C-110` Every visible text of the Workflows section, mapping step and confirmation comes from a `mgwf.` string key.
  - **MGWF-C-073.2** `MGWF-C-110` In a locale with a comma decimal separator, a fractional download size uses a comma.

## Engineering requirements

- **MGWF-C-101** Engineering. Serves: MGWF-C-002, MGWF-C-003, MGWF-C-005, MGWF-C-040, MGWF-C-047, MGWF-C-048, MGWF-C-050. A workflow record holds ID, kind (default or imported), mode, name, version, graph (API format, kept as data), mapping (field to a list of node ID and input name pairs), per-field range and default, size multiple and presets, frames per second and frame rule for video modes, and, for defaults, the model file list. Default records are read from the shipped manifest on every start and cannot be written; their IDs are stable across versions. Imported records live in the media host daemon's private storage, written whole to a temporary file and moved into place, and a saved change increments the version. The active workflow per mode is a settings value holding a workflow ID; an ID that no longer exists reads as that mode's default. For each mode the daemon keeps, in private storage written the same way, a copy of the default version last in effect (graph, mapping, ranges, presets, frame settings and model file list). After an update, the default in effect is the new version when it reads `ready`, when the kept copy does not read `ready`, or when there is no kept copy; otherwise it is the kept copy. While the backend is not `ready` the last decision is reused. The kept copy is replaced when the new version takes effect.
- **MGWF-C-102** Engineering. Serves: MGWF-C-001, MGWF-C-004. The shipped manifest is part of the app package, names the target ComfyUI version, and has one entry per mode: ID, version, name, graph, mapping, ranges, defaults, presets, frame settings, and each model file's name, folder kind, byte size, SHA-256, download address and licence. A test checks that every node type in the manifest is built into the ComfyUI version the manifest names, that every mapping target exists in its graph, that every licence is on the decision record's list of open, redistributable licences, and that the model files, licences and target ComfyUI version equal those the workflows decision record lists under the owner's sign-off. A release check renders each default at its default size and length on a GPU with `value:mgwf.default.vram_gib` GiB of memory.
- **MGWF-C-103** Engineering. Serves: MGWF-C-002, MGWF-C-004, MGWF-C-005, MGWF-C-010, MGWF-C-011, MGWF-C-029, MGWF-C-049, MGWF-C-050. Readiness is computed from ComfyUI's node definition listing: every node type in the graph must be listed (else `nodes_missing`); every model file name the graph or manifest names for a loader input must be among that input's listed options (else `models_missing`, with the folder kind from the manifest or the loader); at least one node listed as an output node must be present (else `invalid`). When several fail, the reported state is `nodes_missing`, else `invalid`, else `models_missing`. The listing is fetched once per backend `ready` transition and again on each recheck trigger of MGWF-C-011, and shared by every workflow; while the backend is not `ready` every workflow reads `not_checked`. For a default whose new version reads `models_missing`, the kept previous version's readiness is computed from the same listing (MGWF-C-101). Readiness changes, and a change of the default version in effect, are sent on the daemon event channel.
- **MGWF-C-104** Engineering. Serves: MGWF-C-030, MGWF-C-041, MGWF-C-042, MGWF-C-071. An imported file is untrusted data: its size is checked against `value:mgwf.import.max_bytes` before it is read whole; it is parsed as JSON with a nesting limit, never evaluated; an object whose top level has `nodes` and `links` lists is the editor format; the API format is an object of node ID to an object with a node type string and an inputs object; links are two-element lists of an existing node ID and an output index. Text from the file is shown only as text. No address inside the file is ever requested by TurboLLM.
- **MGWF-C-105** Engineering. Serves: MGWF-C-043, MGWF-C-044, MGWF-C-046, MGWF-C-047, MGWF-C-061. The mapping proposal walks the graph from the sampler nodes: the text encoder reaching a sampler's positive input is prompt and the one reaching its negative input is negative prompt; a sampler's seed (or noise seed) and steps inputs are seed and steps; a latent or video size node's width, height and length (or frame count) inputs are width, height and length; each image loader's image input is input image when the mode is an image mode. Where a rule finds several candidates every one is proposed; where it finds none the field is unmapped. Type rules come from the node definition listing when available, else from the literal value in the file (string for text fields, integer for number fields). Ranges are intersected with the parent's bounds and the mode's side range; preset fitting scales each standard preset by one factor so both sides fit the range, then rounds each side to the multiple, then clamps each side into the range (MGWF-C-106).
- **MGWF-C-106** Engineering. Serves: MGWF-C-005, MGWF-C-012, MGWF-C-045, MGWF-C-047, MGWF-C-048, MGWF-C-051, MGWF-C-062, MGWF-C-063, MGWF-C-064, MGWF-C-065. Resolution runs inside the parent's submission validation (MGEN-C-103), after its own field checks, and adds its problems to the same `invalid_input` refusal with `string:mgen.error.field_invalid`. It picks the named or active workflow (for a default, the version in effect, MGWF-C-101), checks readiness, validates and fits each supported field, lists unsupported requested fields as ignored, picks a random seed when empty, and writes the values into a copy of the graph by mapping target. The resulting graph, workflow name and version are fixed on the job at acceptance, so later edits, deletes or active changes do not affect it. Rounding to a multiple is half up; frame rounding picks the nearest allowed count, the lower on a tie. Clamping follows rounding: a side above the maximum becomes the largest multiple not above it and a side below the minimum the smallest multiple not below it; a frame count whose length is outside the range becomes the nearest allowed count whose length is inside it. A one-sided size computes the other side from the default size's aspect ratio before rounding and clamping; an input image's size is scaled by one factor so both sides fit the range where they can, before rounding and clamping.
- **MGWF-C-107** Engineering. Serves: MGWF-C-020, MGWF-C-021, MGWF-C-022, MGWF-C-023, MGWF-C-024, MGWF-C-025, MGWF-C-026, MGWF-C-027, MGWF-C-028, MGWF-C-030. Model downloads use the existing download manager and its rules: partial file beside the destination, ranged resume guarded by the source's strong validator, SHA-256 check before the partial file takes its final name, the disk guard of free space against unwritten bytes on the volume times `value:mgwf.download.disk_margin`, where the unwritten bytes are the sum of the remaining bytes of every unfinished download on that volume (queued, downloading, paused, or failed with its partial file kept), not only the file being started, and the guard runs on accept and whenever a file starts, resumes or is retried, the persisted download list restored as paused after a restart, and the download concurrency setting. The destination is `<ComfyUI install>/models/<folder kind>/<file name>`, where the install is the parent folder of the gate node's custom nodes folder or the location in Settings > ComfyUI; a file whose destination is already queued or downloading is not added again; finished files do not trigger the chat model folder rescan. A confirmation carries a key, so a repeated accept adds nothing. Only addresses in the shipped manifest are requested; with a non-local ComfyUI address or no known install no download route is offered. An address is local when it is a loopback address, this computer's host name, or any address currently assigned to one of this computer's network interfaces (its own LAN address included); the same rule decides whether removal is offered (MGWF-C-031).
- **MGWF-C-108** Engineering. Serves: MGWF-C-005, MGWF-C-011, MGWF-C-023, MGWF-C-045, MGWF-C-060, MGWF-C-061. The media host serves the workflow capabilities read over its API, to remote browsers and over Turbo Link to forwarding devices (which show the host's read, MGEN-C-107). A subscriber to the daemon event channel receives a capabilities snapshot first, then changes to readiness, active workflow, default version in effect and workflow list, and model download progress at most once a second per file.
- **MGWF-C-109** Engineering. Serves: MGWF-C-031, MGWF-C-070, MGWF-C-071. Every workflow, model download and model removal write route is checked for the existing config write capability, and the capabilities read for `media:generate`, by the existing credential middleware; the Turbo Link route exposes the capabilities read and job submission only, so every write from a linked device is refused. Each import, save, delete, active change, download state change and model removal writes one log line with workflow ID, mode, version, readiness or download state and failure reason, and for a removal the file names and bytes freed, never graph contents. Telemetry receives nothing from this feature.
- **MGWF-C-110** Engineering. Serves: MGWF-C-072, MGWF-C-073. Screens take text from `mgwf.` keys and format numbers and byte sizes by the locale's rules; every control is a labelled, focusable element; the confirmation is a modal dialog that holds focus and returns it on close; download start, finish and failure, and a removal's result, go to a polite live region once each.
- **MGWF-C-111** Engineering. Serves: MGWF-C-031. When a downloaded file is verified and takes its final name (MGWF-C-107), the daemon adds it to a persisted record of files it downloaded: path, byte size, modification time and SHA-256, plus the default workflows and versions that use it. A file that was already present and skipped is never recorded. The removal confirmation lists the recorded files of the mode's default versions whose path exists and whose size and modification time still match the record; a recorded file that is missing or no longer matches is dropped from the record and left untouched. The check that no queued or running job's graph names a listed file and the deletion are serialised with job acceptance, so no job is accepted against a file being deleted; removal then deletes each listed file, removes it from the record, sums the bytes of the files it actually deleted, and triggers a readiness recheck. Only paths inside `<ComfyUI install>/models/` are ever deleted.

## Design concerns

- `boundaries-and-data-ownership`: applies. This feature owns workflow records, the shipped manifest, readiness, mapping and resolution; the parent owns jobs, queue and media and is reached only through job submit, which refuses a workflow that cannot run before anything reaches the parent's queue (MGWF-C-012, MGWF-C-106); the media host is the single authority for workflows and the active choice per mode, which it alone persists (MGWF-C-050), and forwarding devices only read its capabilities and cannot change them (MGWF-C-060, MGWF-C-070, MGWF-C-108); model files belong to ComfyUI's folders: TurboLLM adds only manifest files and removes only files its own record shows it downloaded, never files the user placed (MGWF-C-031, MGWF-C-107, MGWF-C-111). Requirements: MGWF-C-012, MGWF-C-031, MGWF-C-050, MGWF-C-060, MGWF-C-070.
- `concurrency-and-idempotency`: applies. A job fixes its graph and version at acceptance, so edits, deletes, active changes and a default taking its new version never alter queued jobs (MGWF-C-047, MGWF-C-048, MGWF-C-106); a repeated confirmation or a file shared by two defaults downloads once (MGWF-C-021, MGWF-C-107); a re-import keeps valid targets and flags stale ones (MGWF-C-047); removal is serialised with job acceptance and refused while a job uses the files (MGWF-C-031, MGWF-C-111). Requirements: MGWF-C-021, MGWF-C-031, MGWF-C-047, MGWF-C-048.
- `lifecycle-recovery-and-persistence`: applies. Imported workflows, active choices and the kept previous default persist across restarts and updates, written atomically (MGWF-C-002, MGWF-C-005, MGWF-C-050, MGWF-C-101); after an update a default whose new models are missing keeps working on its previous version (MGWF-C-005); downloads come back paused and resume after a restart, a network drop or a full disk (MGWF-C-025, MGWF-C-027); a deleted active workflow falls back to the default (MGWF-C-048); the downloaded-file record persists so removal still knows what TurboLLM placed (MGWF-C-111). Requirements: MGWF-C-002, MGWF-C-005, MGWF-C-025, MGWF-C-027, MGWF-C-048, MGWF-C-050.
- `network-sync-and-ordering`: applies. Ranged resume guarded by the source's validator and a checksum before use (MGWF-C-025, MGWF-C-026); readiness, capability, version-in-effect and progress changes reach every client and forwarding device over the event channel after a snapshot (MGWF-C-011, MGWF-C-060, MGWF-C-108). Requirements: MGWF-C-011, MGWF-C-025, MGWF-C-026, MGWF-C-060.
- `performance-and-scalability`: applies. Imports are bounded by `value:mgwf.import.max_bytes`, `value:mgwf.import.max_nodes` and `value:mgwf.import.max_per_mode` and parsed without stalling (MGWF-C-040, MGWF-C-042); ComfyUI's node listing is fetched once per trigger and shared (MGWF-C-103); progress events are rate-limited (MGWF-C-108); the removal check compares size and modification time rather than rehashing multi-gigabyte files (MGWF-C-111). Requirements: MGWF-C-040, MGWF-C-042.
- `resource-use`: applies. Multi-gigabyte model files are fetched only after confirmation, only when missing, once each, after a disk check that counts other unfinished downloads, using the existing concurrency limit (MGWF-C-020, MGWF-C-021, MGWF-C-022, MGWF-C-107); cancel removes partial files (MGWF-C-024); the user can free the space of files TurboLLM downloaded, with the amount shown before and after (MGWF-C-031); defaults must render within `value:mgwf.default.vram_gib` GiB (MGWF-C-004); TurboLLM never deletes model files automatically, including a previous default version's files after a new version takes effect, so freeing space is always the user's action. Requirements: MGWF-C-004, MGWF-C-020, MGWF-C-021, MGWF-C-022, MGWF-C-024, MGWF-C-031.
- `privacy-and-security`: applies. Imported files are untrusted data, bounded, never evaluated and shown as text, and their addresses are never requested (MGWF-C-042, MGWF-C-071, MGWF-C-104); downloads come only from the shipped manifest and are checksum-verified (MGWF-C-026, MGWF-C-030); write routes, including model removal, need config write on the media host and are closed to linked devices, and the capabilities read needs `media:generate` (MGWF-C-070, MGWF-C-109); removal deletes only recorded paths inside ComfyUI's models folder (MGWF-C-111); graph contents stay out of logs and telemetry (MGWF-C-071). An imported workflow runs whatever its ComfyUI nodes do; TurboLLM checks its shape, not the safety of the user's ComfyUI custom nodes. Requirements: MGWF-C-026, MGWF-C-030, MGWF-C-031, MGWF-C-042, MGWF-C-070, MGWF-C-071.
- `accessibility-and-localization`: applies to the Workflows section, mapping step and the download and removal confirmations (MGWF-C-072, MGWF-C-073); the composer's fields and presets are made accessible in media-generation/chat. Requirements: MGWF-C-072, MGWF-C-073.
- `observability-and-release`: applies. Defaults are versioned with the app and jobs record the workflow version that ran, including a previous version used as fallback (MGWF-C-002, MGWF-C-005); the default models and target ComfyUI version are recorded in the decision record, signed off by the owner and checked against the manifest, with built-in nodes, open licences and the GPU memory budget tested before release (MGWF-C-004, MGWF-C-102); readiness says exactly what is missing (MGWF-C-010); each workflow, download and removal change writes one log line without graph contents (MGWF-C-109). No feature flag: the section is inert until a backend is configured. Requirements: MGWF-C-002, MGWF-C-004, MGWF-C-005, MGWF-C-010.
