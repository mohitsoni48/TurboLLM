# Checks · media generation (parent)

How every criterion of `common.md`, `web.md` and `android.md` is observed. Each method names the criteria it proves, its preconditions, its steps and what is observed. Steps use the harness vocabulary below, select UI by test ID only (`test-ids.json`) and take text from the spec's Strings table (`${string:<key>}`), so the test author can bind them to any stack.

Pass rules for every method: a criterion passes only when every listed observation holds in one run; a timeout, a missing event or a harness error is a failure, never a skip. Timing values come from the Values table (`value:<key>`), never from the method.

## Harness

- **comfy-stub**: a ComfyUI protocol stub on a free local port. It implements the prompt, upload, view, interrupt, queue delete and history endpoints and the event socket (progress, executing, executed, preview frames, execution error). Each test scripts its renders: steps per pass, number of sampling passes, delay per step, preview frames, output files (from `fixtures/`, or one of the size-limit files below, streamed from disk), or an execution error with a given message. It can hold a render before any step until the test releases it (`stub: {release: <job>, toStep: n}`). It records every request it receives, with arrival time. It can be stopped, restarted, and made silent (accepts no connection).
- **size-limit files**: `media-at-limit.mp4` (exactly `value:mgen.media.max_bytes`) and `media-over-limit.mp4` (one byte more), written at test time by `python3 -B tools/reference/mgen_fixtures.py --large <temporary dir>` as an MP4 header padded with zero bytes (sparse where the file system allows). They are never committed; `fixtures/manifest.json` lists their sizes and header.
- **comfy-install**: a fixture ComfyUI install folder whose launcher starts comfy-stub after a set delay, or never answers. It records each launch. Set in Settings > ComfyUI as the install location.
- **test-backend**: an in-process backend implementing only the backend contract (availability, modes, accept, ordered events, interrupt, remove, shares GPU). Scripted like comfy-stub, with no ComfyUI present on the machine.
- **chat-model**: the project's smallest chat model fixture, loaded with recorded load options (context size and the rest, set to a non-default context size so a reload with default options is visible). The harness reads the engine's load and unload events with timestamps, and can delay a model load by a set time (a slow-loading wrapper around the fixture) so the queue phase `reloading` lasts long enough to observe.
- **link-pair**: two daemons, host H (desktop, ComfyUI backend on comfy-stub) and forwarding device F (forwarding backend), paired over Turbo Link through a network proxy the test can cut and restore. F is always the phone daemon, the only one that offers the forwarding backend (MGEN-W-001, MGEN-A-001): the Android app on a device or emulator in Android flows, and the same daemon build run on the test host with its Android configuration elsewhere.
- **contract client**: calls the contract surface of `common.md` (submit, availability read, queue snapshot including the queue phase, job status read, job event stream, cancel, model wait state, media read, list, delete, register, storage summary, and the `media.added` and `media.deleted` notices on the daemon event channel) as a chosen credential: owner key, remote-access credential with a grant, or link token.
- **chat turn**: a chat request through the daemon's own chat route, the one the web UI sends (`call: chat_turn`), and a model request made through the engine's model router by the contract client (`call: model_request`). Neither is a `/v1` route: how `/v1` routes carry a held request on the wire belongs to media-generation/api and is validated there.
- **event log**: every event a subscriber receives, with receive time, kept per subscriber.
- **net-capture**: records every outbound connection the daemon process opens (destination, time, bytes), and every request a browser makes.
- **storage probe**: lists the daemon's private media storage and temporary files, and ComfyUI's input folder of comfy-stub.
- **browser driver**: opens the web UI in a desktop browser (local, or remote over LAN access with a chosen credential) or the Android app view, selects elements by test ID only (`within:` scopes a selector to a container), sets the browser or device locale, drives the keyboard, takes accessibility tree snapshots, and records the live region log (every announcement with its politeness). A page-lifetime marker set by the test before an action proves the page was not reloaded when it is still present after.
- **chat fixture**: builds chats through the daemon's own chat routes as media-generation/chat specifies them: a forced `/image` reply makes an owning generation part whose job's origin is that reply; Fork from here, message edit and Regenerate make copies (media references naming the same job ID and media item IDs) and branches; the shown branch can be switched; messages and chats are deleted through the existing delete routes, and the existing retention sweep can be run on demand (`run: retention_sweep`). Every flow that needs a referencing message makes it this way, so the reference index is fed by real chat writes, never by a direct store call.
- **gate-node driver**: calls the existing ComfyUI gate acquire and release routes exactly as the gate node does when the user renders in ComfyUI directly (`gate_acquire`, `gate_release`), with the Settings > ComfyUI gate toggle on, so a gate-only hold is the shipped gate's own hold.
- **notification probe**: reads the Android engine foreground service notification (title and text) from the system notification service, with the time of every post.
- Restarts use the daemon's real stop, and a hard kill for crash cases.

## Feasibility in the shipped app

Checked at revision 32 against the code the criteria touch, so every check can fail for the reason it names:

- `turbollm/web/src/components/Shell.tsx`: the app shell has no shared header row today; the region above every screen holds the engine banners, with the navigation rail and mobile navigation beside and below. The status chip is new UI in that shared region, so flows select it by test ID only and assert it on every screen of the shell's navigation.
- `turbollm/web/src/screens/SettingsScreen.tsx`: the Settings > ComfyUI section exists (enabled, address, reverse gate); the status block is added to it, selected as `mgen.status.block` within `settings.comfyui.section`.
- `turbollm/src/engines/comfy-guard.ts`: the gate's acquire returns without unloading while the Settings > ComfyUI gate toggle is off, and an acquire that lands during a reload stops that reload and keeps the model suspended until the next release. flow:mgen-swap-once-per-queue keeps the toggle off, so a queue that reuses acquire unchanged fails it; flow:mgen-queue-phase's interruption case relies only on the phase rule and MGEN-C-030.4. The lease backstop override used by measure:mgen-long-render-lease exists.
- `turbollm/src/engines/comfy-guard.ts` (`isBlocked`, `acquire`) and `turbollm/src/services/engine-lifecycle.ts`: the gate holds the GPU only while the Settings > ComfyUI gate toggle is on, and today a model load during that hold is refused with `409 comfyui_busy` ("model loading is paused until its queue finishes"). The gate-only hold flows (flow:mgen-gate-only-hold, flow:mgen-status-gate-only) turn the toggle on and drive the shipped acquire and release, so the existing busy refusal fails MGEN-C-031.6 and MGEN-C-031.7 and a status shape without the gate node as hold reason fails MGEN-C-080.8 and MGEN-C-080.9.
- `turbollm/src/chat/db.ts` (`forkConversation`, message `isActive`, `variantGroup`, `branchOf`) and `turbollm/src/chat/attachment-janitor.ts`: Fork from here copies a chat's active messages into a new chat in one transaction, regenerated replies are sibling versions of which one is active, and edits record the version they branch from, so forks, hidden branches and versions exist to reference media from (MGEN-C-053, MGEN-C-056.5); the orphan sweep removes unreferenced files after a grace period (`DEFAULT_GRACE_MS`, injectable `graceMs`), which the lifecycle flows shorten.
- `turbollm/src/engines/comfy-guard.ts` (`acquire`, `release`, `holdGpu`), checked at revision 36: the shipped gate has one holder, a `held` flag that `/status` shows as `comfyui.held`, and `release()` reloads the suspended model at once. It has no queue holder, so the drain-while-the-gate-holds runs of flow:mgen-queue-phase, flow:mgen-gate-only-hold and flow:mgen-status-gate-only fail on it until the counted hold exists, and a status shape without the queue phase and hold reason fails MGEN-C-030.8 and MGEN-C-080.10.
- `turbollm/src/engines/auto-load.ts`, `turbollm/src/config/config.ts`: "Load the last model at startup" is `autoLoadOnStart`, off by default; flow:mgen-restart-reloads-swapped-model sets it both ways.
- `turbollm/src/link/capabilities.ts`, `turbollm/src/link/types.ts`: a grant stores its capability list and a kind (absent means link), never a preset name; the previous full preset is all eight capabilities. A customised grant that ticks all eight cannot be told apart from the full preset and gains `media:generate` by MGEN-C-111, so flow:mgen-link-token-migration uses a customised grant that differs from it.
- `android/composeApp/src/androidMain/kotlin/com/turbollm/app/EngineService.kt` and its `AndroidManifest.xml`: the engine foreground service notification exists, is rebuilt from the daemon status poll and posted only when its content changes; its existing title and text are what MGEN-A-002.5 returns to. The activity declares its configuration changes, so no rotation case is needed.
- `turbollm/src/events/`: the daemon event channel the notices and phase changes ride on exists.

## Methods

### flow:mgen-test-backend-four-modes
**Criteria:** MGEN-C-001.1
**Preconditions:** test-backend selected; no ComfyUI address set and no ComfyUI process on the machine; no chat model loaded.
**Steps:**
```yaml
- forEach: {mode: [text_to_image, text_to_video, image_to_image, image_to_video]}
  do:
    - api: {call: submit, as: owner, body: {mode: $mode, prompt: "a red fox", input_image: "fixtures/input-4x4.png when an image mode", length_s: "4 when a video mode"}}
    - waitForEvent: {job: $job, end: true}
```
**Observed:** each of the four jobs passes from `queued` to `done` with at least one media item; net-capture shows no connection to any ComfyUI address. Negative: with test-backend reporting only three modes, a submission of the fourth is refused and Settings lists three modes.

### flow:mgen-settings-backend-web
**Criteria:** MGEN-C-001.2, MGEN-W-001.1
**Preconditions:** desktop daemon; comfy-stub running; ComfyUI backend selected and ready.
**Steps:**
```yaml
- ui: {open: "Settings > Media generation"}
- assertVisible: {id: mgen.settings.backend, text: "${string:mgen.settings.backend}"}
- assertVisible: {id: mgen.settings.backend.option.comfyui, text: "${string:mgen.settings.backend_comfyui}", selected: true}
- assertNotVisible: {id: mgen.settings.backend.option.forward}
- assertVisible: {id: mgen.settings.modes}
```
**Observed:** the backend list has exactly one option, the ComfyUI one, marked selected (MGEN-W-001.1); `mgen.settings.modes` lists text to image, text to video, image to image and image to video, the modes the backend reports (MGEN-C-001.2). Repeated from a remote browser with the same result.

### contract:mgen-job-record-backend-parity
**Criteria:** MGEN-C-001.3
**Preconditions:** the same scripted render (one image, seed 42, 20 steps) run once on test-backend and once on comfy-stub; then one failing render on each.
**Steps:**
```yaml
- api: {call: submit, backend: test-backend, body: {mode: text_to_image, prompt: "fox", seed: 42, steps: 20}}
- api: {call: submit, backend: comfy-stub, body: {mode: text_to_image, prompt: "fox", seed: 42, steps: 20}}
- api: {call: status, job: both}
```
**Observed:** the two done job records have the same field set, the same types and the same values for every field except IDs, timestamps and media item IDs; the two failed records differ only in the backend-specific failure detail.

### flow:mgen-not-configured
**Criteria:** MGEN-C-002.1, MGEN-C-002.2, MGEN-C-002.3
**Preconditions:** ComfyUI backend selected; Settings > ComfyUI has no address; one job already done earlier in the run (so the queue snapshot has history to compare against).
**Steps:**
```yaml
- api: {call: queue_snapshot, as: owner, save: before}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox"}}
- api: {call: queue_snapshot, as: owner, save: after}
- ui: {open: "Settings > Media generation"}
- assertVisible: {id: mgen.settings.setup.message, text: "${string:mgen.setup.not_configured}"}
- tapOn: {id: mgen.settings.setup.open_settings}
- assertVisible: {id: settings.comfyui.section}
```
**Observed:** the submission is refused with category `not_configured` and reason `${string:mgen.error.not_configured}` (MGEN-C-002.1, vector `mgen_availability/av-001`); `after` equals `before` and no job record with a new ID can be read or listed (MGEN-C-002.2); the setup message and the `${string:mgen.setup.open_settings}` control are shown, and activating it opens Settings scrolled to the ComfyUI section with focus in it (MGEN-C-002.3). Keyboard activation (Enter) does the same.

### flow:mgen-autostart-local
**Criteria:** MGEN-C-003.1, MGEN-C-004.2
**Preconditions:** address `http://127.0.0.1:<port>`; comfy-install set as install location, launcher starts comfy-stub after 3 s; comfy-stub not running; a subscriber on the event stream before anything starts.
**Steps:**
```yaml
- events: {subscribe: s1, as: owner}
- api: {call: availability, expect: {state: stopped_startable}}
- api: {call: submit, body: {mode: text_to_image, prompt: "fox"}}
- waitForEvent: {job: $job, end: true}
```
**Observed:** comfy-install recorded one launch; the job's stages are `${string:mgen.stage.starting_backend}` before any render step, then rendering, then done (MGEN-C-003.1); s1 received an availability change `stopped_startable` → `starting` → `ready` without the client issuing any read after subscribing (MGEN-C-004.2).

### flow:mgen-autostart-timeout
**Criteria:** MGEN-C-003.2, MGEN-C-003.4
**Preconditions:** as flow:mgen-autostart-local, but the launcher never answers; manual clock for the start wait where the build allows it, otherwise real time.
**Steps:**
```yaml
- api: {call: submit, body: {mode: text_to_image, prompt: "one"}}
- api: {call: submit, body: {mode: text_to_image, prompt: "two"}}
- api: {call: submit, body: {mode: text_to_image, prompt: "three"}}
- clock: {advance: "value:mgen.backend.start_timeout_s minus 1 s"}
- assertJob: {job: one, stage: starting_backend, ended: false}
- clock: {advance: "2 s"}
- waitForEvent: {job: [one, two, three], end: true}
```
**Observed:** one second before the timeout the first job is still starting (boundary); after it, the first job ends failed with `backend_start_failed` and `${string:mgen.error.backend_start_failed}` (MGEN-C-003.2); comfy-install recorded exactly one launch and all three jobs end failed with `backend_start_failed` (MGEN-C-003.4).

### flow:mgen-remote-unreachable
**Criteria:** MGEN-C-003.3
**Preconditions:** address of another machine (a non-local address routed by the harness to a silent port); comfy-install also set, so a wrong start would be visible.
**Steps:**
```yaml
- api: {call: submit, body: {mode: text_to_image, prompt: "fox"}}
- waitForEvent: {job: $job, end: true}
```
**Observed:** the job ends failed with `backend_unreachable` and `${string:mgen.error.backend_unreachable}`; comfy-install recorded no launch and no new process was started by the daemon; the job never showed stage starting_backend.

### contract:mgen-availability-states
**Criteria:** MGEN-C-004.1
**Preconditions:** four configurations set in turn: no address; local address with comfy-install and comfy-stub stopped; local address with comfy-stub running; silent non-local address.
**Steps:**
```yaml
- forEach: {configuration: [none, stopped_local, running_local, silent_remote]}
  do:
    - api: {call: availability, as: owner}
```
**Observed:** the reads are `not_configured`, `stopped_startable`, `ready` (with the four modes), `unreachable`, matching vectors `mgen_availability/av-001` to `av-004`; the same values appear in the subscriber snapshot.

### flow:mgen-forward-queue-order
**Criteria:** MGEN-C-005.1, MGEN-C-022.2
**Preconditions:** link-pair; H has one job queued behind a running job, both from H's own chat (comfy-stub renders slowly).
**Steps:**
```yaml
- api: {call: submit, on: F, body: {mode: text_to_image, prompt: "forwarded"}}
- waitForEvent: {on: H, job: all, end: true}
- api: {call: fill, on: H, until: "value:mgen.queue.max_jobs"}
- api: {call: submit, on: F, body: {mode: text_to_image, prompt: "too many"}}
```
**Observed:** on H the forwarded job starts after both H jobs, and F's answer reported 2 ahead (MGEN-C-005.1); with H's queue full, F's submission is refused with `queue_full` and `${string:mgen.error.queue_full}` on F, and H's queue length is unchanged (MGEN-C-022.2).

### flow:mgen-forward-events-mirror
**Criteria:** MGEN-C-005.2
**Preconditions:** link-pair; subscriber h1 on H and f1 on F, both following the forwarded job; comfy-stub script with 20 steps, 2 sampling passes and preview frames.
**Steps:**
```yaml
- api: {call: submit, on: F, body: {mode: text_to_image, prompt: "fox"}}
- waitForEvent: {on: F, job: $job, end: true}
```
**Observed:** the sequence of stage, step, total, percent and jobs-ahead values in f1 equals the sequence in h1 for that job (same values, same order); every preview frame f1 received is byte-identical to a frame h1 received, and f1's preview log passes vector judge `mgen_preview_judge`.

### flow:mgen-forward-swap-sides
**Criteria:** MGEN-C-005.3, MGEN-C-005.4
**Preconditions:** link-pair; chat-model loaded on H with options O_H and on F with options O_F; H shares its GPU.
**Steps:**
```yaml
- api: {call: submit, on: F, body: {mode: text_to_image, prompt: "fox"}}
- waitForEvent: {on: F, job: $job, end: true}
- wait: {until: "H reports its model loaded"}
```
**Observed:** F's engine log has no unload or load event during the job and F's model stays loaded with O_F (MGEN-C-005.3); H's engine log has one unload before the render and one load of the same model with O_H after it (MGEN-C-005.4).

### inspect:mgen-forward-media-references
**Criteria:** MGEN-C-005.5
**Procedure:** after a forwarded job ends done, storage probe lists F's and H's media storage, and the media item record is read on H as owner.
**Observed:** H stores the file and its record with origin `forwarded` naming the link; F's private storage holds no copy of the bytes (no file of that size or hash), only a reference that resolves through H; reading the item on F returns bytes identical to H's.

### flow:mgen-forward-setup-failures
**Criteria:** MGEN-C-006.1, MGEN-C-006.2, MGEN-C-006.3
**Preconditions:** F has the forwarding backend selected; three runs: no link chosen; link to H chosen with the proxy cut; link chosen whose token grant lacks `media:generate`.
**Steps:**
```yaml
- api: {call: queue_snapshot, on: H, save: before}
- api: {call: submit, on: F, body: {mode: text_to_image, prompt: "fox"}}
- api: {call: availability, on: F}
- api: {call: queue_snapshot, on: H, save: after}
```
**Observed:** with no link, the refusal and availability are `forward_not_configured` with `${string:mgen.setup.forward_not_configured}` and the `${string:mgen.setup.open_link_settings}` action (MGEN-C-006.1); offline, `forward_unreachable` whose reason names H's machine name (MGEN-C-006.2); without the capability, `forward_forbidden` with `${string:mgen.error.forward_forbidden}`, and H's `after` equals `before` (MGEN-C-006.3). In every run F's own queue holds no job.

### flow:mgen-forward-link-drop
**Criteria:** MGEN-C-007.1, MGEN-C-007.2
**Preconditions:** link-pair; comfy-stub renders 60 steps at 200 ms each.
**Steps:**
```yaml
- api: {call: submit, on: F, body: {mode: text_to_image, prompt: "fox"}}
- waitForEvent: {on: F, job: $job, step: 10}
- proxy: cut
- assertJob: {on: F, job: $job, stage: "${string:mgen.stage.reconnecting}"}
- assertJob: {on: H, job: $job, state: rendering, stepAdvances: true}
- waitForEvent: {on: H, job: $job, end: true}
- proxy: restore
- waitForEvent: {on: F, job: $job, end: true}
```
**Observed:** while cut, F shows `${string:mgen.stage.reconnecting}` naming H's machine and H's step count keeps rising (MGEN-C-007.1); after restore F shows done with the same media item IDs H recorded, in its first snapshot after reconnecting, without a page reload (MGEN-C-007.2). Repeated with the cut lasting longer than Turbo Link's longest backoff interval: same outcome.

### flow:mgen-forward-retry-idempotent
**Criteria:** MGEN-C-007.3
**Preconditions:** link-pair; the proxy is set to drop H's answer to the next submission after H has received it.
**Steps:**
```yaml
- proxy: {dropNextAnswer: submit}
- api: {call: submit, on: F, body: {mode: text_to_image, prompt: "fox"}}
- wait: {until: "F has retried the submission"}
```
**Observed:** H's request log shows the submission at least twice with the same request key; H's queue grew by exactly one job; F's job maps to that one host job.

### flow:mgen-forward-media-host-offline
**Criteria:** MGEN-C-008.1
**Preconditions:** link-pair; one forwarded job done on H.
**Steps:**
```yaml
- proxy: cut
- api: {call: media_read, on: F, item: $item}
- proxy: restore
- api: {call: media_read, on: F, item: $item}
```
**Observed:** the first read answers `host_unreachable` with `${string:mgen.media.host_unreachable}` naming H's machine; the second returns bytes identical to H's file.

### contract:mgen-submit-answer
**Criteria:** MGEN-C-010.1, MGEN-C-010.2
**Preconditions:** comfy-stub ready and set to hold every render at step 0 until released; one job already running.
**Steps:**
```yaml
- api: {call: submit, body: {mode: text_to_video, prompt: "waves", negative_prompt: "blur", width: 832, height: 480, length_s: 4, seed: 7, steps: 25, workflow_id: "default", origin: {kind: chat, message: "m1"}}}
- api: {call: status, job: $job}
```
**Observed:** the answer arrives while comfy-stub has received no prompt for this job, and carries a job ID, state `queued` and jobs ahead 1 (MGEN-C-010.1); the record's mode, requested parameters and origin equal the submitted values field by field (MGEN-C-010.2).

### contract:mgen-submit-validation
**Criteria:** MGEN-C-011.1, MGEN-C-011.4, MGEN-C-011.5, MGEN-C-011.6
**Preconditions:** comfy-stub ready; two jobs queued.
**Steps:**
```yaml
- forEach: {case: "every case of vectors/mgen_submission.json"}
  do:
    - api: {call: queue_snapshot, save: before}
    - api: {call: submit, body: $case.input}
    - api: {call: queue_snapshot, save: after}
```
**Observed:** each answer equals the case's expectation: accepted, or refused `invalid_input` listing exactly the expected fields, each with `${string:mgen.error.field_invalid}` naming the field (empty prompt MGEN-C-011.1; input image by mode MGEN-C-011.4; length, steps, seed bounds and two bad fields MGEN-C-011.5); after every refusal `after` equals `before` (MGEN-C-011.6).

### contract:mgen-untrusted-input-image
**Criteria:** MGEN-C-011.2, MGEN-C-011.3
**Preconditions:** comfy-stub ready. Inputs generated at run time: a PNG of exactly `value:mgen.input.max_bytes` bytes, one byte more, a PNG 8192x1 and 1x8193, and fixtures `input-gif-named.png` and `output-text-named.png` uploaded with a declared PNG type.
**Steps:**
```yaml
- forEach: {input: [gif_named_png, text_named_png, png_at_max_bytes, png_one_byte_over, png_8192_wide, png_8193_high]}
  do:
    - api: {call: submit, body: {mode: image_to_image, prompt: "night", input_image: $input, declared_type: image/png}}
```
**Observed:** the GIF and the text file are refused naming the input image whatever their declared type (MGEN-C-011.2, vectors `mgen_content_type/ct-004`, `ct-005`); the file at the byte cap and the 8192 side are accepted; one byte over and the 8193 side are refused naming the input image (MGEN-C-011.3); comfy-stub received no upload for any refused input.

### contract:mgen-request-key
**Criteria:** MGEN-C-012.1, MGEN-C-012.2
**Preconditions:** comfy-stub ready and holding renders; an owner key and a remote credential with `media:generate`.
**Steps:**
```yaml
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox", request_key: "k-1"}}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "fox", request_key: "k-1"}}
- api: {call: submit, as: remote, body: {mode: text_to_image, prompt: "fox", request_key: "k-1"}}
- concurrently: {times: 5, do: {call: submit, as: owner, body: {mode: text_to_image, prompt: "race", request_key: "k-2"}}}
```
**Observed:** the first two answers carry the same job ID and the queue grew by one (MGEN-C-012.1); the remote credential's answer carries a new job ID (MGEN-C-012.2); the five concurrent submissions with `k-2` all answer one job ID and add one job. Model: vector cases `mgen_queue/q-007` to `q-010`.

### flow:mgen-job-lifecycle
**Criteria:** MGEN-C-013.1, MGEN-C-013.2, MGEN-C-013.3, MGEN-C-013.4
**Preconditions:** idle queue; chat-model loaded; shares GPU on; comfy-stub with a workflow that ignores the negative prompt field.
**Steps:**
```yaml
- events: {subscribe: s1}
- api: {call: submit, body: {mode: text_to_image, prompt: "fox", negative_prompt: "blur", seed: null}}
- waitForEvent: {job: $job, end: true}
- api: {call: submit, body: {mode: text_to_image, prompt: "fox", seed: 42}}
- waitForEvent: {job: $job2, end: true}
```
**Observed:** s1's state events for the first job are exactly queued, starting, freeing_gpu, rendering, saving, done in that order (MGEN-C-013.1); its record's resolved seed is an integer within `value:mgen.seed.range` and equals the seed comfy-stub received (MGEN-C-013.2); the second job's resolved seed is 42 and comfy-stub received 42 (MGEN-C-013.3); each done record names the workflow and version comfy-stub ran and lists `negative_prompt` among ignored fields (MGEN-C-013.4).

### contract:mgen-ended-job-absorbs
**Criteria:** MGEN-C-013.5, MGEN-C-044.1, MGEN-C-044.2
**Preconditions:** comfy-stub scripted to keep sending progress and an output file for 2 s after it receives an interrupt.
**Steps:**
```yaml
- api: {call: submit, save: a}
- waitForEvent: {job: a, stage: rendering}
- concurrently: {do: [{call: cancel, job: a}, {call: cancel, job: a}]}
- wait: {seconds: 3}
- api: {call: submit, save: b}
- waitForEvent: {job: b, end: true}
- api: {call: cancel, job: b}
```
**Observed:** job a ends cancelled and stays cancelled after the late progress and output; it has no media item and storage probe finds no file for it (MGEN-C-013.5); comfy-stub recorded exactly one interrupt for a, and both cancel answers state cancelled (MGEN-C-044.2); cancelling done job b answers done, and b's media items still read (MGEN-C-044.1). Rule model: vector cases `mgen_job_state/js-004` to `js-006`.

### flow:mgen-backend-failure
**Criteria:** MGEN-C-014.1, MGEN-C-014.2
**Preconditions:** comfy-stub scripted to report an execution error with message E1 (58 characters) on the first job and E2 (4000 characters) on the second.
**Steps:**
```yaml
- api: {call: submit, save: first}
- api: {call: submit, save: second}
- waitForEvent: {job: [first, second], end: true}
```
**Observed:** both end failed with `backend_failed`; first's reason is `${string:mgen.error.backend_failed}` with E1 whole as detail (MGEN-C-014.1); second's stored detail is the first `value:mgen.failure.detail_max_chars` characters of E2 (MGEN-C-014.2). Mapping of every category: vector file `mgen_failure_reason`.

### flow:mgen-queue-fifo-mixed-origins
**Criteria:** MGEN-C-020.1, MGEN-C-020.2
**Preconditions:** link-pair (this side is H); comfy-stub renders take 2 s; two chats A and B; an API credential.
**Steps:**
```yaml
- api: {call: submit, origin: {kind: chat, chat: A}}
- api: {call: submit, origin: {kind: chat, chat: B}}
- api: {call: submit, origin: {kind: api}}
- api: {call: submit, on: F}
- concurrently: {times: 10, do: {call: submit, origin: {kind: api}}}
- waitForEvent: {job: all, end: true}
```
**Observed:** start times order the first four jobs A, B, API, linked (MGEN-C-020.1, model `mgen_queue/q-001`); across the whole run, sampling state every 50 ms and checking every state event, no two jobs are rendering at once, and comfy-stub never had two prompts executing (MGEN-C-020.2).

### flow:mgen-queue-position
**Criteria:** MGEN-C-021.1, MGEN-C-021.2, MGEN-C-021.3
**Preconditions:** comfy-stub holds each render until released by the test.
**Steps:**
```yaml
- api: {call: submit, save: j1}
- api: {call: submit, save: j2}
- api: {call: submit, save: j3}
- api: {call: submit, save: j4}
- api: {call: queue_snapshot}
- stub: {release: j1}
- api: {call: cancel, job: j2}
```
**Observed:** j3's answer reports 2 ahead (counting j1 and j2) and after j1 ends an event reports 1 ahead (MGEN-C-021.1, model `mgen_queue/q-002`); cancelling queued j2 sends events lowering j3 and j4 by one each (MGEN-C-021.2, model `q-003`); the snapshot names j1's current stage and 3 queued jobs (MGEN-C-021.3).

### contract:mgen-queue-limit
**Criteria:** MGEN-C-022.1
**Preconditions:** comfy-stub holds renders; `value:mgen.queue.max_jobs` minus one jobs queued or running.
**Steps:**
```yaml
- api: {call: submit, save: last}
- api: {call: queue_snapshot, save: full}
- api: {call: submit, save: over}
- api: {call: queue_snapshot, save: after}
```
**Observed:** `last` is accepted (boundary); `over` is refused with `queue_full` and `${string:mgen.error.queue_full}`; `after` equals `full`. Model: `mgen_queue/q-005`, `q-006`.

### flow:mgen-swap-once-per-queue
**Criteria:** MGEN-C-030.1, MGEN-C-030.2, MGEN-C-030.3, MGEN-C-030.4, MGEN-C-030.5
**Preconditions:** chat-model loaded with options O; ComfyUI address local, `${string:mgen.settings.shares_gpu}` on, and the Settings > ComfyUI gate toggle left at its default (off), so a swap that depends on that toggle fails; renders take 2 s.
**Steps:**
```yaml
- api: {call: submit, save: j1}
- api: {call: submit, save: j2}
- api: {call: submit, save: j3}
- waitForEvent: {job: j2, stage: rendering}
- api: {call: submit, save: j4}
- waitForEvent: {job: [j1, j2, j3, j4], end: true}
- wait: {until: "engine reports a model loaded"}
- repeat: {times: 20, every: "1.5 s", do: {call: submit}}
```
**Observed:** the engine's unload completed before comfy-stub received j1's prompt (MGEN-C-030.1); for j1 to j3 the engine log has exactly one unload and one load (MGEN-C-030.2); j4, accepted during the run, started before that load (MGEN-C-030.3); the model loaded afterwards is the unloaded one with options equal to O (MGEN-C-030.4); during the 20-job stream, which never lets the queue empty, there is no load between the unload and the queue's drain (MGEN-C-030.5). Model: `mgen_gpu_hold/gh-001`, `gh-002`.

### flow:mgen-chat-held-during-swap
**Criteria:** MGEN-C-031.1, MGEN-C-031.2
**Preconditions:** as flow:mgen-swap-once-per-queue; three jobs queued and the model unloaded.
**Steps:**
```yaml
- api: {call: chat_turn, save: held, timeout: none}
- api: {call: model_wait_state, save: w1}
- waitForEvent: {job: first, end: true}
- api: {call: model_wait_state, save: w2}
- waitForEvent: {job: all, end: true}
- await: held
```
**Observed:** while held the chat turn receives no error and stays open (no refusal, no retry advice); w1 reads waiting with `${string:mgen.chat.waiting_for_media}` and count 2, w2 with count 1, and a model-wait event was sent at each change (MGEN-C-031.2, vector `mgen_model_wait/mw-001`); after the reload the request completes with a normal reply (MGEN-C-031.1). Run once more with the request made through a remote browser credential, and once as a `model_request`: same outcome. No `/v1` route is called here.

### flow:mgen-user-load-during-queue
**Criteria:** MGEN-C-031.3
**Preconditions:** chat-model M loaded; a second model fixture X; two jobs queued and the model unloaded.
**Steps:**
```yaml
- api: {call: load_model, model: X, save: load}
- waitForEvent: {job: all, end: true}
- await: load
```
**Observed:** the load of X waits (no failed-load state) and after the queue drains X is loaded with the requested options; the engine log has no load of M after the unload. Model: `mgen_gpu_hold/gh-008`, `gh-009`.

### flow:mgen-no-swap-cases
**Criteria:** MGEN-C-032.1, MGEN-C-032.2
**Preconditions:** two runs: no chat model loaded; chat-model loaded with `${string:mgen.settings.shares_gpu}` off.
**Steps:**
```yaml
- api: {call: submit}
- api: {call: submit}
- waitForEvent: {job: all, end: true}
```
**Observed:** with no model loaded the engine log shows no load and no unload and no job shows stage freeing_gpu (MGEN-C-032.1); with the setting off the model reads loaded at every sample during the renders, and the chip shows the job with no GPU held line in the panel (MGEN-C-032.2, `mgen_status_view/sv-005`). Model: `mgen_gpu_hold/gh-003`, `gh-004`.

### contract:mgen-shares-gpu-default
**Criteria:** MGEN-C-032.3
**Preconditions:** fresh configuration directory for each case.
**Steps:**
```yaml
- forEach: {address: ["http://127.0.0.1:8188", "http://192.168.1.40:8188"]}
  do:
    - config: {fresh: true, set: {comfyui_address: $address}}
    - api: {call: settings_read, key: shares_gpu}
```
**Observed:** reads on for 127.0.0.1 and off for the other machine's address. The full rule (localhost, IPv6 loopback, this machine's own LAN address, forwarding): vector file `mgen_shares_gpu_default`.

### flow:mgen-reload-failure
**Criteria:** MGEN-C-033.1, MGEN-C-033.2
**Preconditions:** chat-model loaded; the model file made unreadable by the harness after the unload; two jobs queued; one chat turn (`chat_turn`) held.
**Steps:**
```yaml
- waitForEvent: {job: all, end: true}
- await: held
- api: {call: queue_snapshot, save: after}
- api: {call: media_read, items: "every item of both jobs"}
```
**Observed:** the existing failed-load state is shown (the same state and wording a failed manual load shows), and the held chat turn ends with `${string:mgen.error.reload_failed}` naming the model (MGEN-C-033.1); `after` reads queue phase idle (vector `mgen_queue_phase/qp-005`); every media item of both jobs reads with its bytes (MGEN-C-033.2). The `/v1` wire shape of the same failure is media-generation/api's.

### flow:mgen-gate-node-shared-hold
**Criteria:** MGEN-C-034.1, MGEN-C-034.2
**Preconditions:** chat-model loaded; the gate node's acquire and release are driven by the harness as ComfyUI would call them.
**Steps:**
```yaml
- run: A
  do: [gate_acquire, {call: submit}, {waitForEvent: {job: last, end: true}}, gate_release]
- run: B
  do: [{call: submit}, {waitForEvent: {job: last, stage: rendering}}, gate_acquire, {waitForEvent: {job: last, end: true}}, gate_release]
```
**Observed:** in A one unload (from the gate acquire), none when the job starts, and the load comes only after both the job ended and the gate released (MGEN-C-034.1); in B one unload (from the queue), none at the gate acquire, and no load at the queue's drain while the gate holds, one load after the gate release (MGEN-C-034.2). Model: `mgen_gpu_hold/gh-005` to `gh-007`.

### measure:mgen-long-render-lease
**Criteria:** MGEN-C-034.3
**Device:** desktop reference machine. **Build:** release build with the gate's lease backstop shortened to 1 minute through its existing override.
**Procedure:** chat-model loaded; submit a text to video job whose comfy-stub render lasts 3 minutes and sends a progress event every 5 s; record engine load events and the job's end.
**Reports:** pass when no engine load occurs before the job ends and the job ends done. A control run with comfy-stub silent for 2 minutes mid-render shows the backstop does fire, proving the shortened lease is in force.

### flow:mgen-progress-events
**Criteria:** MGEN-C-040.1, MGEN-C-040.2, MGEN-C-040.3
**Preconditions:** comfy-stub script: two sampling passes of 20 steps each, whose own step count restarts at 1 for the second pass; then one run that fails.
**Steps:**
```yaml
- events: {subscribe: s1}
- api: {call: submit, save: ok}
- api: {call: submit, save: bad, stub: {failAfterStep: 5}}
- waitForEvent: {job: [ok, bad], end: true}
```
**Observed:** rendering events carry step, total and percent (MGEN-C-040.1); the percent sequence never decreases across the second pass and does not exceed 100 (MGEN-C-040.2, rule `mgen_percent`); each job sends exactly one end event: ok's carries its media item IDs, bad's carries `backend_failed` and its reason, and no event for either job follows its end event (MGEN-C-040.3).

### flow:mgen-snapshot-on-subscribe
**Criteria:** MGEN-C-041.1, MGEN-C-041.2, MGEN-C-041.3
**Preconditions:** comfy-stub renders 40 steps at 250 ms with a preview every 2 steps; one subscriber from the start.
**Steps:**
```yaml
- api: {call: submit, save: job}
- waitForEvent: {job: job, step: 10}
- concurrently: {do: [{call: status, job: job, save: read}, {events: {subscribe: late}}]}
- events: {subscribe: second}
```
**Observed:** the status read returns stage rendering, the current step and percent and a reference to the latest preview that reads as an image (MGEN-C-041.1); the first message `late` receives is a snapshot equal to `read` (MGEN-C-041.2); from then on, at each event, `late`, `second` and the first subscriber report the same stage and step (MGEN-C-041.3).

### flow:mgen-preview-delivery
**Criteria:** MGEN-C-042.1, MGEN-C-042.2, MGEN-C-042.3
**Preconditions:** comfy-stub sends 10 preview frames per second for 30 s; subscriber p1 reads normally; subscriber p2 stops reading its stream for 10 s from second 5, then resumes.
**Steps:**
```yaml
- events: {subscribe: [p1, p2]}
- api: {call: submit}
- waitForEvent: {job: last, end: true}
```
**Observed:** p1 received a frame after comfy-stub sent its first (MGEN-C-042.1); p1's and p2's logs, with comfy-stub's send log as `arrived`, pass vector judge `mgen_preview_judge`: no more than `value:mgen.preview.max_per_s` per second (MGEN-C-042.2), and after p2's stall its first frame is the newest at that moment, with no missed frames delivered (MGEN-C-042.3). The judge's own cases `pv-001` to `pv-008` fix pass and fail.

### inspect:mgen-preview-not-stored
**Criteria:** MGEN-C-042.4
**Procedure:** during a render with previews, record the preview reference from a status read; after the job ends, storage probe lists every file the daemon wrote during the job, and the preview reference is read again.
**Observed:** no file written during the job holds preview bytes (compared by hash with every frame comfy-stub sent); the preview reference answers not found once the job has ended.

### flow:mgen-cancel
**Criteria:** MGEN-C-043.1, MGEN-C-043.2, MGEN-C-043.3, MGEN-C-043.4
**Preconditions:** chat-model loaded; shares GPU on; comfy-stub renders 30 steps at 200 ms and writes `fixtures/output-with-metadata.png`.
**Steps:**
```yaml
- api: {call: submit, save: r}
- api: {call: submit, save: q}
- api: {call: submit, save: n}
- api: {call: cancel, job: q}
- waitForEvent: {job: r, step: 10}
- api: {call: cancel, job: r}
- waitForEvent: {job: n, stage: rendering}
- api: {call: cancel, job: n}
- wait: {until: "engine reports a model loaded"}
```
**Observed:** q leaves the queue and ends cancelled, and comfy-stub never received its prompt (MGEN-C-043.1); r's cancel reaches comfy-stub as an interrupt for r's prompt and n then starts (MGEN-C-043.2); r and n have no media item and storage probe finds no output file for them (MGEN-C-043.3); cancelling n, the last job, is followed by a load of the unloaded model (MGEN-C-043.4, model `mgen_gpu_hold/gh-010`). Interruption variant: cancel r while it is saving; it still ends cancelled with no file.

### flow:mgen-forward-cancel
**Criteria:** MGEN-C-043.5
**Preconditions:** link-pair; a forwarded job rendering on H.
**Steps:**
```yaml
- api: {call: cancel, on: F, job: $job}
- waitForEvent: {on: H, job: $host_job, end: true}
```
**Observed:** H's job ends cancelled, comfy-stub recorded one interrupt for it, and F shows cancelled. With the link cut at the moment of cancel, the cancel is delivered after reconnect and the same outcome follows (unless the job finished meanwhile, in which case F shows done).

### inspect:mgen-media-bytes-and-record
**Criteria:** MGEN-C-050.1, MGEN-C-050.2, MGEN-C-050.3, MGEN-C-050.4
**Procedure:** comfy-stub writes `fixtures/output-with-metadata.png` for job one and both `output-with-metadata.png` and `output-second.png` for job two, and delays each view download by 2 s; the harness polls the job status every 50 ms and, at the first done observation, reads every media item.
**Observed:** the stored bytes of job one hash equal to the fixture in `fixtures/manifest.json`, including the `prompt` and `workflow` text chunks (MGEN-C-050.1); job two has two media items (MGEN-C-050.2); each record holds job ID, origin, mode, resolved parameters, workflow name and version, media type, byte size, width 8, height 8, created time, and for a video job its duration (MGEN-C-050.3); every item reads successfully at the first done observation (MGEN-C-050.4).

### flow:mgen-output-rejection
**Criteria:** MGEN-C-051.1, MGEN-C-051.2
**Preconditions:** size-limit files generated; comfy-stub runs: job one outputs `fixtures/output-text-named.png` labelled image/png; job two streams `media-over-limit.mp4` (`value:mgen.media.max_bytes` plus one byte), slowly; job three streams `media-at-limit.mp4`.
**Steps:**
```yaml
- api: {call: submit, save: one}
- api: {call: submit, save: two}
- api: {call: submit, save: three}
- waitForEvent: {job: [one, two, three], end: true}
```
**Observed:** one ends failed with `output_unsupported` and `${string:mgen.error.output_unsupported}`, with no item (MGEN-C-051.1, rule `mgen_content_type/ct-007`); two ends failed with `output_too_large` and `${string:mgen.error.output_too_large}`, the daemon stopped reading at the cap (comfy-stub's send log shows the connection closed before the last byte), and storage probe finds no file or temporary file of it (MGEN-C-051.2, vector `mgen_media_limit/ml-002`); three ends done (boundary, see contract:mgen-media-size-limit).

### flow:mgen-media-survives-restart
**Criteria:** MGEN-C-052.1
**Preconditions:** three done jobs (two images, one video); records and file hashes captured.
**Steps:**
```yaml
- daemon: restart
- api: {call: media_read, items: all}
- daemon: kill
- daemon: start
- api: {call: media_read, items: all}
```
**Observed:** after a clean restart and after a hard kill, each item reads with the same bytes (hash) and a record equal to the captured one.

### flow:mgen-origin-lifecycle
**Criteria:** MGEN-C-053.1, MGEN-C-053.2, MGEN-C-053.3, MGEN-C-053.4, MGEN-C-053.6
**Preconditions:** chat fixture; the orphan grace period shortened through its existing test setting; storage probe on. Chats: C1 with reply r1 (items a1, a2) and reply r2 (item b); F1, a Fork from here of C1 at r1, so F1's copy of r1 references a1 and a2; C2 older than the retention period with one item c, and C5 (kept, recent) forked from C2 so it references c; C6 older than the retention period with one item f that no other chat references; C3 with reply m1 (item d) and an edit of m1's turn whose copied part m1' also references d, and reply m2 (item e). Every item ID, record and file hash captured before the first delete.
**Steps:**
```yaml
- api: {call: delete_chat, chat: C1}
- api: {call: media_list, pages: all, save: after_c1}
- api: {call: media_list, filter: {chat: F1}, pages: all, save: fork_list}
- api: {call: media_read, items: [a1, a2], save: kept_reads}
- api: {call: media_read, item: b, save: b_read}
- clock: {advance: "orphan grace period plus one sweep"}
- run: retention_sweep
- api: {call: delete_message, chat: C3, message: m2}
- api: {call: delete_message, chat: C3, message: m1}
- clock: {advance: "orphan grace period plus one sweep"}
- api: {call: delete_chat, chat: F1}
- api: {call: media_list, pages: all, save: after_f1}
- clock: {advance: "orphan grace period plus one sweep"}
```
**Observed:** `after_c1`, the first listing after C1's delete, omits b and still holds a1 and a2, judged by `mgen_listing_judge` with b marked deleted (MGEN-C-053.1, vector `mgen_listing_judge/ls-008`, rule `mgen_reference_index/ri-002`); before the grace period b's file still exists (boundary), after it b's file is gone while a1's and a2's files remain with unchanged hashes (MGEN-C-053.2); the retention sweep removes C2, and c stays listed and readable because C5 references it, while a control chat C6 swept with its only reference loses its item from listings at once and its file after the grace period (MGEN-C-053.3, `ri-011`); deleting m2 removes e, and deleting m1 keeps d, which the edited copy m1' still references, listed and readable (MGEN-C-053.4, `ri-004`, `ri-016`). `kept_reads` return a1 and a2 with the same media item IDs, bytes and records, origin still C1's r1, `fork_list` holds both (`ls-013` is the failing case), and `b_read` answers deleted; after F1 is deleted, `after_f1` omits a1 and a2 and their files are gone after the grace period (MGEN-C-053.6, `ri-002`, `ri-003`). An item made by an API request and present throughout stays listed after every delete (`ri-013`). Concurrent: C1 and F1 deleted at the same moment in a second run leave a1 and a2 deleted exactly once each, never kept.

### flow:mgen-origin-running-job
**Criteria:** MGEN-C-053.7, MGEN-C-053.8
**Preconditions:** chat fixture; comfy-stub holds every render at step 5 until released; storage probe on; subscriber s1 on the event channel. Chat C1 with a forced `/image` reply whose job j1 is rendering, and F1, a Fork from here of C1 at that reply made while j1 renders, whose copied part names j1; chat C2 with a forced `/image` reply whose job j2 is rendering behind j1 in the queue; chat C3 with a forced reply whose job j3 is queued.
**Steps:**
```yaml
- api: {call: delete_chat, chat: C1}
- api: {call: status, job: j1, save: j1_after_delete}
- stub: {release: j1}
- waitForEvent: {job: j1, end: true}
- api: {call: media_list, filter: {chat: F1}, pages: all, save: fork_list}
- waitForEvent: {job: j2, stage: rendering}
- api: {call: delete_chat, chat: C2}
- waitForEvent: {job: j2, end: true}
- api: {call: delete_chat, chat: C3}
- waitForEvent: {job: j3, end: true}
```
**Observed:** `j1_after_delete` reads rendering, comfy-stub received no interrupt for j1, and j1 ends done with its media stored, its origin unchanged, readable and present in `fork_list` and in the unfiltered listing (MGEN-C-053.7, vector `mgen_reference_index/ri-005`); deleting C2, the only chat referencing j2, sends comfy-stub one interrupt for j2's prompt, j2 ends cancelled, s1 receives no `media.added` for it, and storage probe finds no media item, output or temporary file of it (MGEN-C-053.8, `ri-006`); queued j3 leaves the queue and ends cancelled, and comfy-stub never receives its prompt (MGEN-C-053.8, as MGEN-C-043.1). A second run with chat C4, its rendering job j4 and F4, a fork of C4 made while j4 renders: deleting C4 leaves j4 rendering, and deleting F4 afterwards sends one interrupt and j4 ends cancelled with no item (`ri-007`). Interruption: C2 deleted while j2 is saving still leaves j2 cancelled with no item and no file.

### flow:mgen-forward-delete-offline
**Criteria:** MGEN-C-053.5, MGEN-C-053.9
**Preconditions:** link-pair; chat fixture on F; a chat D1 on F with two forwarded items p and q on H, and DF, a Fork from here of D1 on F that copies only the reply holding p; H's orphan grace period shortened; H's request log on.
**Steps:**
```yaml
- api: {call: delete_chat, on: F, chat: D1}
- wait: {seconds: 5}
- api: {call: media_read, on: F, item: p, save: p_on_device}
- proxy: cut
- api: {call: delete_chat, on: F, chat: DF}
- daemon: {restart: F}
- api: {call: media_list, on: H, as: "F's link token", save: while_cut}
- proxy: restore
- wait: {until: "H's listing as F's link token omits p and q"}
```
**Observed:** deleting D1 sends H exactly one delete, for q, and none for p, which DF still references: H's request log holds no delete naming p, H still lists p as F's link token, and `p_on_device` returns bytes identical to H's file (MGEN-C-053.9, vector `mgen_reference_index/ri-014`); with the link cut, deleting DF (now the only chat referencing p) leaves p listed on H in `while_cut`; after the link returns, even across F's restart, H receives the queued delete for p, p leaves H's listings and its file goes after H's grace period (MGEN-C-053.5, `ri-015`). A second chat on F with an item no fork references, deleted with the link up, removes that item on H at once (control, so the check can fail both ways).

### flow:mgen-media-delete
**Criteria:** MGEN-C-054.1, MGEN-C-054.2, MGEN-C-054.3
**Preconditions:** one image item from a chat message; grace period shortened.
**Steps:**
```yaml
- api: {call: media_delete, item: $item, save: d1}
- api: {call: media_list}
- api: {call: media_read, item: $item}
- clock: {advance: "orphan grace period plus one sweep"}
- api: {call: media_delete, item: $item, save: d2}
```
**Observed:** listings omit the item and its read answers deleted with `${string:mgen.media.deleted}`, its prompt and its mode (MGEN-C-054.1); after the grace period its file is gone (MGEN-C-054.2); d2 answers deleted like d1 and changes nothing else: no listing, file or other item changes (MGEN-C-054.3). Two concurrent deletes of one item both answer deleted.

### contract:mgen-media-register
**Criteria:** MGEN-C-055.1, MGEN-C-055.2
**Preconditions:** a chat message as origin; ComfyUI backend selected (registration is local); size-limit files generated; files: `fixtures/input-4x4.png`, `fixtures/output-text-named.png` declared image/png, and `media-over-limit.mp4` (`value:mgen.media.max_bytes` plus one byte, the 2 GiB limit of `value:mgen.register.max_bytes`).
**Steps:**
```yaml
- api: {call: media_register, origin: {kind: chat, message: m1}, file: input-4x4.png}
- api: {call: media_register, origin: {kind: chat, message: m1}, file: output-text-named.png}
- api: {call: media_register, origin: {kind: chat, message: m1}, file: media-over-limit.mp4}
```
**Observed:** the PNG gets a new media ID, reads byte-identical and follows m1's deletion (MGEN-C-055.1); the text file and the file one byte over 2 GiB are refused, and storage probe (including temporary files) and listings show nothing new (MGEN-C-055.2, rules `mgen_content_type/ct-011` and `mgen_media_limit/ml-004`).

### contract:mgen-media-read-and-list
**Criteria:** MGEN-C-056.1, MGEN-C-056.2, MGEN-C-056.3, MGEN-C-056.4, MGEN-C-056.5
**Preconditions:** chat fixture; 2000 media items registered across three chats K1, K2 and K3, 1500 images and 500 videos, with created times including ties; F2, a Fork from here of K1 that copies 10 of K1's items, plus 5 items made in F2 itself; in K2, a forced `/image` reply regenerated once, so its first version's item v1 is referenced only from a version that is not shown and the shown version holds item v2; the referencing chats of every item recorded as the `chats` field the listing judge reads.
**Steps:**
```yaml
- api: {call: media_read, item: any_image}
- api: {call: media_read, item: any_video}
- api: {call: media_list, pages: all, save: unfiltered}
- api: {call: media_list, filter: {type: video}, pages: all}
- api: {call: media_list, filter: {chat: K2}, pages: all, save: by_k2}
- api: {call: media_list, filter: {chat: F2}, pages: all, save: by_fork}
- api: {call: media_list, filter: {chat: K1}, pages: all, save: by_k1}
- concurrently: {do: [{call: media_list, pages: all}, {call: media_register, count: 20}]}
```
**Observed:** reads return the stored bytes with an image or video content type, never a type taken from a name (MGEN-C-056.1); every full listing passes judge `mgen_listing_judge` newest first, complete, no duplicate (MGEN-C-056.2); the type filter returns only videos (MGEN-C-056.2). `by_fork` holds exactly F2's 5 own items and the 10 items made in K1 and copied in by the fork, and no other item (MGEN-C-056.3, vectors `mgen_listing_judge/ls-007`, `ls-011`, `mgen_reference_index/ri-010`); each of the 10 shared items appears exactly once in `unfiltered`, which holds every stored item once (the 2000 registered, F2's 5 and K2's v1 and v2), and appears in both `by_k1` and `by_fork` (MGEN-C-056.4, `ls-012`, `ri-008`); `by_k2` holds v1 as well as v2, although only v2's version is shown (MGEN-C-056.5, `ls-014`, `ri-009`). The origin filter (`{origin: K1's message}`) still returns only items made in K1, not the fork's copies (`ls-015`). Paging while 20 items are added never repeats or skips an item that existed before the first page.

### flow:mgen-restart-mid-queue
**Criteria:** MGEN-C-060.1, MGEN-C-060.2, MGEN-C-060.4
**Preconditions:** chat-model loaded; one job rendering with comfy-stub mid-write of an output; two jobs queued.
**Steps:**
```yaml
- daemon: kill
- daemon: start
- api: {call: submit, save: early, at: "as soon as the daemon accepts connections"}
- api: {call: status, jobs: [rendering_job, queued_1, queued_2]}
```
**Observed:** the rendering job reads interrupted with `${string:mgen.state.interrupted}` (MGEN-C-060.1); both queued jobs read interrupted and comfy-stub receives no prompt for them (MGEN-C-060.2); storage probe finds no media item, output or temporary file for any of them (MGEN-C-060.4); `early` is answered only after the three read interrupted (it never runs alongside cleanup). Repeated with a clean stop: same outcome.

### flow:mgen-forwarding-device-restart
**Criteria:** MGEN-C-061.1
**Preconditions:** link-pair; a forwarded job rendering on H.
**Steps:**
```yaml
- daemon: {kill: F}
- daemon: {start: F}
- api: {call: status, on: F, job: $job}
- waitForEvent: {on: F, job: $job, end: true}
```
**Observed:** after F's restart the job reads rendering (never interrupted), then done with the media item IDs H recorded.

### contract:mgen-capability-routes
**Criteria:** MGEN-C-070.1, MGEN-C-070.2, MGEN-C-070.3, MGEN-C-070.4
**Preconditions:** credentials: owner key; remote-access credential with grant `models:use`; remote-access credential with `media:generate`; link token with `media:generate`; link token without it; one done media item.
**Steps:**
```yaml
- forEach: {case: "every case of vectors/mgen_access.json"}
  do:
    - api: {call: $case.action, as: $case.credential}
```
**Observed:** each answer equals the case: the remote credential without `media:generate` is refused a submission with `permission_denied` and `${string:mgen.error.permission_denied}` naming `media:generate`, and no job is created (MGEN-C-070.1); it is refused a media read and a media list (MGEN-C-070.2); a credential without config write is refused a change of the selected backend and the setting is unchanged (MGEN-C-070.3); the link token with `media:generate` submits and the one without is refused (MGEN-C-070.4). Event stream subscriptions, status reads, media registration and the storage summary are checked the same way (`ac-005`, `ac-015`, `ac-021`, `ac-022`).

### inspect:mgen-link-presets
**Criteria:** MGEN-C-070.5
**Procedure:** mint one link token with each preset (full, inference, server) through Settings, and read each token's grant through the existing link administration contract.
**Observed:** the full preset's grant contains `media:generate`; the inference and server grants do not.

### contract:mgen-link-visibility
**Criteria:** MGEN-C-071.1, MGEN-C-071.2
**Preconditions:** H has a job running from its own chat with one done item from an earlier job; link token L1 with `media:generate`.
**Steps:**
```yaml
- api: {call: media_read, as: L1, item: host_item}
- api: {call: media_list, as: L1}
- api: {call: cancel, as: L1, job: host_job}
- api: {call: status, as: owner, job: host_job}
```
**Observed:** the read answers not found (MGEN-C-071.1) and L1's listing omits the item; the cancel answers not found and the host job continues to done (MGEN-C-071.2). Rule: `mgen_access/ac-011` to `ac-014`.

### flow:mgen-remote-browser-parity
**Criteria:** MGEN-C-072.1, MGEN-C-072.2, MGEN-W-003.1
**Preconditions:** a browser connected over LAN access with a credential granting `media:generate`, and a local browser; net-capture on the remote browser; comfy-stub renders with previews.
**Steps:**
```yaml
- ui: {on: [local, remote], follow: $job}
- api: {call: submit}
- waitForEvent: {job: $job, end: true}
- api: {call: media_read, on: [local, remote], item: $item}
```
**Observed:** the remote browser receives stage, step and preview events for the running job, the same sequence as the local one (MGEN-C-072.1); both reads return identical bytes (MGEN-C-072.2); the remote browser made no request to the ComfyUI address and its preview and media reads succeeded through the daemon (MGEN-W-003.1). The local browser makes no request to the ComfyUI address either.

### measure:mgen-network-destinations
**Criteria:** MGEN-C-081.1
**Device:** desktop reference machine. **Build:** release.
**Procedure:** net-capture records the daemon's outbound connections during a 60 s idle baseline and during a 60 s run of four jobs (one per mode) followed from a remote browser; telemetry left at its default.
**Reports:** pass when every connection opened during the job run and absent from the baseline goes to the comfy-stub address or to the requesting client; any other destination is a failure, listed with its bytes.

### inspect:mgen-telemetry-payloads
**Criteria:** MGEN-C-081.2
**Procedure:** telemetry on, pointed at a capturing endpoint; run four jobs with the prompt `TELEMETRY-CANARY-7f3a` and seed 913577; capture every telemetry payload sent during and for 5 minutes after the jobs.
**Observed:** no payload contains the canary text, the seed, any job parameter value, any media bytes (by hash) or a job ID.

### inspect:mgen-log-privacy
**Criteria:** MGEN-C-081.3
**Procedure:** "Log prompts and responses" off; run two jobs with the prompt `LOG-CANARY-19c2`, one failing; read the daemon log. Then turn the setting on and repeat as a control.
**Observed:** with the setting off, the log holds one line per job state change with job ID, origin kind, mode, state, duration and failure category, and no occurrence of the canary; with it on, the canary appears (the check can fail).

### flow:mgen-comfy-input-cleanup
**Criteria:** MGEN-C-082.1
**Preconditions:** comfy-stub keeps a real input folder and supports deleting uploads.
**Steps:**
```yaml
- api: {call: submit, body: {mode: image_to_image, prompt: "night", input_image: fixtures/input-4x4.png}}
- waitForEvent: {job: $job, end: true}
- api: {call: submit, body: {mode: image_to_image, prompt: "night", input_image: fixtures/input-4x4.png}, cancel: "while rendering"}
```
**Observed:** after each job ends (done, and cancelled) the file TurboLLM uploaded is no longer in comfy-stub's input folder, and files placed there by others are untouched.

### a11y:mgen-settings-keyboard-labels
**Criteria:** MGEN-C-084.1
**Preconditions:** desktop browser and the Android app view; Settings > Media generation open with the ComfyUI backend, and on the phone with the forwarding backend and two links.
**Steps:**
```yaml
- keyboard: {tabThrough: mgen.settings.section}
- a11yTree: {snapshot: mgen.settings.section}
```
**Observed:** every interactive element of the section (backend choice, `mgen.settings.shares_gpu`, `mgen.settings.setup.open_settings`, `mgen.settings.setup.open_link_settings`, `mgen.settings.link.option`) is reached by Tab in visual order, operated with Enter or Space, and has a non-empty accessible name; an automated accessibility scan of the section reports no violations at the project's configured level.

### a11y:mgen-availability-announcement
**Criteria:** MGEN-C-084.2
**Preconditions:** flow:mgen-autostart-local set-up; Settings > Media generation open; screen reader event capture (live region log) on.
**Steps:**
```yaml
- api: {call: submit}
- waitForEvent: {availability: ready}
- wait: {seconds: 5}
```
**Observed:** the live region log shows exactly one polite announcement for the change from starting to ready, and none while availability stays the same.

### flow:mgen-web-tab-catch-up
**Criteria:** MGEN-W-002.1
**Preconditions:** desktop browser following a running job; the browser's connection to the daemon cut by the harness.
**Steps:**
```yaml
- browser: {offline: true}
- waitForEvent: {on: daemon, job: $job, end: true}
- browser: {offline: false}
- browser: {hide: true}
- browser: {hide: false}
```
**Observed:** after the connection returns, the page (never reloaded: a page-lifetime marker set before the cut is still present) shows the job done with its media item IDs from the snapshot. Hidden-tab variant: the tab hidden during the render and shown after the end shows done the same way.

### flow:mgen-android-settings-forward-only
**Criteria:** MGEN-A-001.1, MGEN-A-001.2, MGEN-A-001.3
**Preconditions:** Android app on a phone; the phone daemon has two Turbo Links, one online and one offline; no link chosen for media generation.
**Steps:**
```yaml
- ui: {open: "Settings > Media generation"}
- assertVisible: {id: mgen.settings.backend.option.forward, text: "${string:mgen.settings.backend_forward}", selected: true}
- assertNotVisible: {id: mgen.settings.backend.option.comfyui}
- assertNotVisible: {id: mgen.settings.comfyui_address}
- assertVisible: {id: mgen.settings.link.option, count: 2}
- assertVisible: {id: mgen.settings.link.state}
- api: {call: availability, on: phone}
- tapOn: {id: mgen.settings.setup.open_link_settings}
```
**Observed:** only the forwarding backend is listed and no ComfyUI address field exists (MGEN-A-001.1); both links are listed with their link states, online and offline (MGEN-A-001.2); availability reads `forward_not_configured`, and activating `${string:mgen.setup.open_link_settings}` opens Settings > Media generation (MGEN-A-001.3). The phone daemon never launches a ComfyUI process (process list).

### flow:mgen-android-background-follow
**Criteria:** MGEN-A-002.1
**Preconditions:** Android app with a link to H; comfy-stub on H renders for 60 s.
**Steps:**
```yaml
- api: {call: submit, on: phone}
- device: {home: true}
- waitForEvent: {on: H, job: $job, end: true}
- device: {open: app}
```
**Observed:** on return, without a page reload, the app shows the job done with its media items; the phone daemon's process stayed alive throughout (same process ID).

### flow:mgen-android-doze-and-network
**Criteria:** MGEN-A-003.1, MGEN-A-003.2
**Preconditions:** Android app with a link to H over Wi-Fi; mobile data available; comfy-stub renders 60 steps at 1 s.
**Steps:**
```yaml
- api: {call: submit, on: phone}
- waitForEvent: {on: phone, job: $job, step: 5}
- device: {wifi: off}
- assertJob: {on: phone, job: $job, stage: "${string:mgen.stage.reconnecting}"}
- wait: {until: "link reconnected over mobile data"}
- run: doze
  do: [{device: {screen: off}}, {device: {forceDeviceIdle: true}}, {waitForEvent: {on: H, job: $job, end: true}}, {device: {wake: true}}]
```
**Observed:** after the switch the app shows reconnecting, then the job's current stage and step from H once the link is back (MGEN-A-003.1); in the Doze run the job finished on H while the phone was idle, and after waking the app shows it done with its media (MGEN-A-003.2).

### flow:mgen-queue-phase
**Criteria:** MGEN-C-021.4, MGEN-C-030.6, MGEN-C-030.7, MGEN-C-030.8
**Preconditions:** chat-model M loaded with options O; ComfyUI address local and `${string:mgen.settings.shares_gpu}` on; every load of M delayed by 5 s; comfy-stub holds every render until released; gate-node driver with the Settings > ComfyUI gate toggle on, the gate node not holding until run gate_holds_at_drain acquires; subscriber s1 on the event channel before the first submission; the harness samples the queue snapshot, with its GPU hold reason, every 100 ms and reads the engine's load and unload events.
**Steps:**
```yaml
- events: {subscribe: s1}
- api: {call: queue_snapshot, save: before}
- api: {call: submit, save: j1}
- waitForEvent: {job: j1, stage: freeing_gpu}
- api: {call: submit, save: j2}
- api: {call: submit, save: j3}
- stub: {release: [j1, j2, j3]}
- waitForEvent: {job: j3, end: true}
- api: {call: queue_snapshot, save: at_end}
- api: {call: status, jobs: [j1, j2, j3], save: ended}
- wait: {until: "engine reports M loaded"}
- api: {call: queue_snapshot, save: after}
- run: gate_holds_at_drain
  do:
    - api: {call: submit, save: j5}
    - waitForEvent: {job: j5, stage: rendering}
    - gate_acquire
    - stub: {release: j5}
    - waitForEvent: {job: j5, end: true}
    - api: {call: queue_snapshot, save: drained_gate}
    - wait: {seconds: 30}
    - gate_release
    - api: {call: queue_snapshot, save: released}
    - wait: {until: "engine reports M loaded"}
    - api: {call: queue_snapshot, save: reloaded}
```
**Observed:** `before` reads phase idle; from j1's acceptance every sample reads running until j3's end event, then reloading until the engine reports M loaded, then idle; s1 received exactly the phase changes running, reloading, idle, in that order, once each (MGEN-C-021.4, vector `mgen_queue_phase/qp-002`). j1's `freeing_gpu` event reached s1 after the engine's unload of M began and before it completed, and j1's rendering event after it completed (MGEN-C-030.6, first half). j3's end event, state done with its media item IDs, reached s1 before the engine reported M loaded, `ended` reads done for all three at that moment, and s1 receives no later event for any of them (MGEN-C-030.6, vector `qp-001`). `at_end` reads phase reloading with `${string:mgen.stage.reloading}` naming M and lists no job in a non-end state; the model wait state reads the same (MGEN-C-030.7). Interruption: a job j4 submitted while the phase is reloading makes the next sample read running at once (`qp-006`); j4 ends done, and after it the phase goes reloading, then idle, with M loaded with options O. Negative: with no model loaded the phase goes running, then idle, and never reads reloading (`qp-004`). In gate_holds_at_drain, j5's end event reaches s1 as done, `drained_gate` reads phase idle with GPU hold reason gate node and no job, every sample from j5's end until the gate release reads idle and never reloading, and the engine starts no load of any model in those 30 s; after the release `released` reads reloading with `${string:mgen.stage.reloading}` naming M, `reloaded` reads idle once the engine reports M loaded with options O, and s1 received, from j5's acceptance on, exactly the phase changes running, idle, reloading, idle (MGEN-C-030.8, vectors `mgen_queue_phase/qp-009`, `mgen_gpu_hold/gh-007`). Interruption: a job j6 submitted during the hold after the drain makes the phase running, and when j6 ends with the gate node still holding the phase goes idle again and the reload still waits for the release (`qp-010`); with the release coming while j6 still renders, the phase stays running and goes reloading at j6's end (`qp-012`). Control: the gate released before the last job ends gives the ordinary running, reloading, idle (`qp-011`), so the check can fail; with no model loaded the gate holding at the drain leaves the phase idle through the release (`qp-013`).

### flow:mgen-held-through-reload
**Criteria:** MGEN-C-031.4
**Preconditions:** as flow:mgen-queue-phase, with the load of M delayed by 10 s and the gate node not holding, so no holder remains once the job ends; one job rendering and the model unloaded; one `chat_turn` held, and a subscriber following the model wait state.
**Steps:**
```yaml
- api: {call: chat_turn, save: held, timeout: none}
- api: {call: model_wait_state, save: while_running}
- stub: {release: all}
- waitForEvent: {job: all, end: true}
- api: {call: model_wait_state, save: while_reloading}
- wait: {until: "engine reports M loaded"}
- await: held
```
**Observed:** `while_running` reads waiting with `${string:mgen.chat.waiting_for_media}` and the queued count; `while_reloading` reads reloading with `${string:mgen.stage.reloading}` naming M and no queued count (vector `mgen_model_wait/mw-002`), and one model-wait event announced the switch; the held turn stays open with no error for the whole reload and its reply starts only after the engine reports M loaded (first reply token later than the load event). The same reading after the gate node's release, when the queue drained while it held, is observed in flow:mgen-gate-only-hold run after_drain (`mw-007`).

### flow:mgen-gate-only-hold
**Criteria:** MGEN-C-031.4, MGEN-C-031.6, MGEN-C-031.7, MGEN-C-031.8
**Preconditions:** gate-node driver with the Settings > ComfyUI gate toggle on; chat-model M loaded with options O; a second model fixture X; the generation queue empty, so the queue phase stays idle throughout, except in run after_drain, where `${string:mgen.settings.shares_gpu}` is on, comfy-stub holds the render until released and every load of M is delayed by 5 s; subscriber s1 on the event channel; clients with no client-side timeout.
**Steps:**
```yaml
- run: same_model
  do:
    - gate_acquire
    - wait: {until: "engine reports M unloaded"}
    - api: {call: queue_snapshot, save: phase_during}
    - api: {call: chat_turn, model: M, save: held_m, timeout: none}
    - api: {call: model_wait_state, save: wait_during}
    - wait: {seconds: 30}
    - gate_release
    - wait: {until: "engine reports M loaded"}
    - await: held_m
- run: other_model
  do:
    - gate_acquire
    - wait: {until: "engine reports M unloaded"}
    - api: {call: model_request, model: X, save: held_x, timeout: none}
    - api: {call: model_wait_state, save: wait_other}
    - wait: {seconds: 30}
    - gate_release
    - await: held_x
- run: user_load
  do:
    - gate_acquire
    - api: {call: load_model, model: X, save: load}
    - wait: {seconds: 10}
    - gate_release
    - await: load
- run: after_drain
  do:
    - api: {call: submit, save: j1}
    - waitForEvent: {job: j1, stage: rendering}
    - gate_acquire
    - api: {call: chat_turn, model: M, save: held_drain, timeout: none}
    - stub: {release: j1}
    - waitForEvent: {job: j1, end: true}
    - api: {call: model_wait_state, save: wait_after_drain}
    - wait: {seconds: 30}
    - api: {call: model_wait_state, save: wait_still}
    - gate_release
    - api: {call: model_wait_state, save: wait_released}
    - wait: {until: "engine reports M loaded"}
    - await: held_drain
```
**Observed:** in same_model, `phase_during` reads idle and the status read's GPU hold reason is the gate node; `held_m` gets no error and no `comfyui_busy` or other busy refusal during the 30 s, stays open, and is answered with a normal reply whose first token comes after the engine's load of M with options O, which follows the gate release (MGEN-C-031.6, vectors `mgen_gpu_hold/gh-012`, `mgen_model_wait/mw-004`). In other_model, `held_x` is neither refused nor failed during the 30 s, the engine starts no load of X before the gate release, and `held_x` is answered after it, with X loaded (MGEN-C-031.7, `mw-004`). In user_load, the load of X waits without the existing busy refusal and takes the place of the reload: after the release X is loaded with its requested options and the engine log has no load of M after the unload (MGEN-C-031 rule, `gh-013`). `wait_during` and `wait_other` read held with `${string:mgen.status.comfyui_rendering}`, no queued count and no model name, and s1 received one model-wait event with that state when each request was held (MGEN-C-031.8, `mw-003`). Boundary: a request made 100 ms before the gate release is still held, then answered, never refused. Control: the same chat turn made after the release and reload is answered at once with no model-wait event, so the check can fail. Negative: during the hold the queue snapshot lists no job, so the wait is the gate's, not the queue's (`mw-005` fixes the case where both hold while a job runs). In after_drain, `wait_after_drain` and `wait_still` read held with `${string:mgen.status.comfyui_rendering}`, no queued count and no model name, never reloading, the queue snapshot reads phase idle with GPU hold reason gate node, and `held_drain` stays open with no error or busy refusal (MGEN-C-031.8, `mw-006`); s1 received one model-wait event switching from `${string:mgen.chat.waiting_for_media}` to ComfyUI rendering at j1's end and one switching to reloading at the gate release; `wait_released` reads `${string:mgen.stage.reloading}` naming M while the engine loads M, and `held_drain` is answered only after the engine reports M loaded with options O (MGEN-C-031.4, `mw-007`, `mgen_queue_phase/qp-009`). Control: the same run without the gate acquire reads reloading at j1's end (`mw-002`), so the check can fail.

### measure:mgen-hold-without-time-limit
**Criteria:** MGEN-C-031.5
**Device:** desktop reference machine. **Build:** release, with no timeout setting changed from its default.
**Procedure:** chat-model loaded and shares GPU on; comfy-stub runs one job for 65 minutes, sending a progress event every 5 s (so the gate's lease backstop is renewed and never fires); after the unload, start one `chat_turn` and one `model_request`, both from clients with no client-side timeout; sample both requests and the model wait state every minute; after the job ends, wait for the reload.
**Reports:** pass when, at every sample up to and including minute 64, both requests are open with no error, no refusal and no connection closed by the daemon, and the model wait state reads waiting; and both are answered with a normal reply after the reload. Any timeout error, refusal or daemon-side close at any time is a fail, reported with the minute it happened.

### contract:mgen-media-size-limit
**Criteria:** MGEN-C-055.3
**Preconditions:** ComfyUI backend selected; size-limit files generated; a chat message m1 as origin; comfy-stub scripted to stream `media-at-limit.mp4` as the output of one job; a PNG generated at test time of `value:mgen.input.max_bytes` plus one byte (a valid PNG padded with an ancillary chunk).
**Steps:**
```yaml
- api: {call: media_register, origin: {kind: chat, message: m1}, file: media-at-limit.mp4, save: registered}
- api: {call: submit, body: {mode: text_to_video, prompt: "waves", length_s: 4}, save: generated}
- waitForEvent: {job: generated, end: true}
- api: {call: media_read, items: [registered, "generated's item"]}
- api: {call: media_register, origin: {kind: chat, message: m1}, file: png_over_input_limit}
```
**Observed:** the registration of exactly `value:mgen.media.max_bytes` is accepted and the job streaming exactly that size ends done; both items read with byte size equal to `value:mgen.media.max_bytes` and bytes identical to the generated file (hash computed at test time) (MGEN-C-055.3, vectors `mgen_media_limit/ml-001`, `ml-003`); the PNG over the 25 MiB input image limit registers too, because registered and generated media share only the 2 GiB limit (`ml-005`, `ml-006`). The one-byte-over cases fail in flow:mgen-output-rejection and contract:mgen-media-register (`ml-002`, `ml-004`).

### flow:mgen-forward-register
**Criteria:** MGEN-C-055.4, MGEN-C-055.5, MGEN-C-055.6, MGEN-C-055.7
**Preconditions:** link-pair; chat fixture on F; F's link token carries `media:generate`; a chat D1 on F with messages m1 and m2, and no other chat on F referencing them; storage probe on F and H; H's orphan grace period shortened through its existing test setting.
**Steps:**
```yaml
- api: {call: media_register, on: F, origin: {kind: chat, message: m1}, file: input-4x4.png, save: r1}
- api: {call: media_read, on: F, item: r1}
- proxy: {dropNextAnswer: media_register}
- api: {call: media_register, on: F, origin: {kind: chat, message: m2}, file: output-second.png, save: r2}
- wait: {until: "F has retried the registration"}
- proxy: cut
- api: {call: media_register, on: F, origin: {kind: chat, message: m2}, file: input-4x4.png, save: r3}
- proxy: restore
- api: {call: delete_chat, on: F, chat: D1}
- wait: {until: "H's listing as F's link token omits r1 and r2"}
```
**Observed:** H stores r1's file and record with origin `forwarded` naming the link; F's storage holds no file with r1's size or hash, only a reference; F's read returns bytes identical to `fixtures/input-4x4.png` (hash in `fixtures/manifest.json`) (MGEN-C-055.4). H's request log shows the r2 upload at least twice with one request key, and H's listing as F's link token grew by exactly one item for it (MGEN-C-055.5). r3 is refused with `forward_unreachable` and `${string:mgen.error.forward_unreachable}` naming H's machine, and storage probe and listings on both F and H show nothing new, including temporary files (MGEN-C-055.6); the same holds with no link chosen (`forward_not_configured`) and with a token lacking `media:generate` (`forward_forbidden`). After deleting D1, the only chat referencing r1 and r2, H's request log shows one delete for each, r1 and r2 leave H's listings and their files are gone after H's grace period; repeated with the link cut during the delete and restored after, the same outcome follows once the link returns (MGEN-C-055.7, vector `mgen_reference_index/ri-015`). Negative: in a third run where a fork of D1 on F references r1, deleting D1 sends a delete for r2 only and r1 stays on H (`ri-014`).

### flow:mgen-media-notices
**Criteria:** MGEN-C-057.1, MGEN-C-057.2, MGEN-C-057.3, MGEN-C-057.4, MGEN-C-057.6, MGEN-C-057.8
**Preconditions:** chat fixture; owner subscriber s1 on the daemon event channel; the harness's notice handler reads or lists media the moment a notice arrives; chats C1 (message m1), C2 (messages a, b, c with one item each, and an edit of b's turn whose copy b' references b's item), C3 (three items no other chat references), C4 (one item, older than the retention period), C7 (two items x and y) and F7, a Fork from here of C7 that copies only the reply holding x; every prompt is `NOTICE-CANARY-5e1d` with seed 913577.
**Steps:**
```yaml
- events: {subscribe: s1, onNotice: {media.added: media_read, media.deleted: media_list}}
- api: {call: submit, origin: {kind: chat, message: m1}, stub: {outputs: [output-with-metadata.png, output-second.png]}}
- waitForEvent: {job: last, end: true}
- api: {call: media_register, origin: {kind: chat, message: m1}, file: input-4x4.png, save: reg}
- api: {call: media_delete, item: reg}
- api: {call: delete_message, chat: C2, message: a}
- api: {call: delete_message, chat: C2, message: b}
- api: {call: delete_chat, chat: C3}
- run: retention_sweep
- api: {call: delete_chat, chat: C7}
- wait: {seconds: 5}
```
**Observed:** the job sends one `media.added` per item, two in all, each naming the item ID and its origin reference, and each read made on arrival succeeds (MGEN-C-057.1); the registration sends exactly one `media.added` naming `reg` (MGEN-C-057.2); the delete sends exactly one `media.deleted` naming `reg`, and the listing made on its arrival omits it (MGEN-C-057.3); deleting message a sends one `media.deleted` for a's item only, deleting message b sends none because b' still references b's item, deleting C3 sends one for each of its three items, and the retention sweep sends one for C4's item; no item is named twice (MGEN-C-057.4, vector `mgen_reference_index/ri-001`, `ri-004`, `ri-011`, `ri-012`); deleting C7 sends one `media.deleted` for y and none for x, which F7 still references, within the 5 s wait and the listing made on y's notice still holds x (MGEN-C-057.8, `ri-002`). Every raw notice payload holds only the notice type, item ID and origin reference: none contains the canary, the seed, any parameter value, or any bytes of the media (by hash) (MGEN-C-057.6).

### contract:mgen-notice-visibility
**Criteria:** MGEN-C-057.5
**Preconditions:** host H; owner subscriber so; link token L1 with `media:generate` subscribed to H's event channel as sl; one job from H's own chat; one job submitted and one item registered by L1.
**Steps:**
```yaml
- events: {subscribe: [so, sl]}
- api: {call: submit, as: owner, origin: {kind: chat}}
- api: {call: submit, as: L1}
- api: {call: media_register, as: L1, file: input-4x4.png}
- waitForEvent: {job: all, end: true}
- api: {call: media_delete, as: owner, item: "the host chat's item"}
- api: {call: media_delete, as: L1, item: "L1's registered item"}
```
**Observed:** sl receives `media.added` for L1's job item and L1's registered item and `media.deleted` for L1's deleted item, and nothing naming the host chat's items; so receives every notice. Rule: `mgen_access/ac-016` to `ac-019`; a remote credential without `media:generate` is refused the subscription (`ac-005`).

### flow:mgen-forward-notices
**Criteria:** MGEN-C-057.7
**Preconditions:** link-pair; owner subscriber f1 on F's event channel; a chat on F; H runs one job of its own chat during the flow.
**Steps:**
```yaml
- events: {subscribe: f1, on: F, onNotice: {media.added: media_read}}
- api: {call: submit, on: F, origin: {kind: chat, message: m1}}
- waitForEvent: {on: F, job: last, end: true}
- api: {call: media_delete, on: F, item: "m1's item"}
- api: {call: submit, on: F, origin: {kind: chat, message: m2}}
- waitForEvent: {on: F, job: last, end: true}
- api: {call: delete_chat, on: F}
```
**Observed:** f1 receives one `media.added` naming F's reference for each forwarded item when its job ends done, and F's read on arrival succeeds; deleting m1's item on F sends one `media.deleted` to f1, and deleting the chat sends one for m2's item; f1 receives no notice for H's own job.

### contract:mgen-storage-summary
**Criteria:** MGEN-C-058.1, MGEN-C-058.2, MGEN-C-058.3
**Preconditions:** chat fixture; empty media store; registered under one chat: three PNGs padded to 1, 2 and 3 MB and one MP4 padded to 10 MB (sizes in bytes as in vector `ss-001`; the check compares byte sums, so the display unit does not change it); link token L1 with `media:generate` that registers a 0.5 MB image and a 7 MB video; orphan grace period at its default.
**Steps:**
```yaml
- api: {call: storage_summary, as: owner, save: full}
- api: {call: media_delete, as: owner, item: "the 2 MB image"}
- api: {call: storage_summary, as: owner, save: after_delete}
- api: {call: fork_chat, as: owner, chat: "the chat holding the four items"}
- api: {call: storage_summary, as: owner, save: after_fork}
- api: {call: media_register, as: L1, count: 2}
- api: {call: storage_summary, as: L1, save: link}
```
**Observed:** `full` reads 4 items and 16 MB in total, 3 images and 6 MB, 1 video and 10 MB (MGEN-C-058.1, `mgen_storage_summary/ss-001`); `after_delete` no longer counts the deleted image while storage probe still finds its file (MGEN-C-058.2, `ss-002`); `after_fork` equals `after_delete`: the fork's references count each item once (MGEN-C-058); `link` counts only L1's two items while the owner's summary counts all six (MGEN-C-058.3, `ss-003`, `ss-005`). Every summary equals the count and byte sum of a full listing made by the same caller at the same moment. Access: `mgen_access/ac-020`, `ac-022`.

### flow:mgen-forward-storage-summary
**Criteria:** MGEN-C-058.4
**Preconditions:** link-pair; F has two forwarded items on H; H has items of its own.
**Steps:**
```yaml
- api: {call: storage_summary, on: F, save: phone}
- api: {call: storage_summary, on: H, as: "F's link token", save: host}
- proxy: cut
- api: {call: storage_summary, on: F, save: offline}
- proxy: restore
- api: {call: storage_summary, on: F, save: back}
```
**Observed:** `phone` equals `host` field by field and excludes H's own items; `offline` reads `host_unreachable` with `${string:mgen.media.host_unreachable}` naming H's machine; `back` equals `host` again.

### flow:mgen-restart-reloads-swapped-model
**Criteria:** MGEN-C-060.3, MGEN-C-060.5, MGEN-C-060.6
**Preconditions:** chat-model M with non-default options O; a second model X; comfy-stub renders 60 s; the engine's load events read from the first moment of each start.
**Steps:**
```yaml
- run: swap_setting_off
  do: [{config: {set: {load_last_model_at_startup: false}}}, {call: submit}, {waitForEvent: {job: last, stage: rendering}}, {daemon: kill}, {daemon: start}, {wait: {until: "engine reports a model loaded"}}, {wait: {seconds: 30}}]
- run: swap_setting_on_other_model
  do: [{config: {set: {load_last_model_at_startup: true}}}, {call: submit}, {waitForEvent: {job: last, stage: rendering}}, {daemon: stop}, {config: {set: {last_model: X}}}, {daemon: start}, {wait: {seconds: 60}}]
- run: clean_setting_off
  do: [{config: {set: {load_last_model_at_startup: false}}}, {daemon: stop}, {daemon: start}, {wait: {seconds: 60}}]
```
**Observed:** in swap_setting_off, after the start M is loaded with options equal to O, it is the only load event, and a second clean restart then loads nothing, showing the swap record was cleared (MGEN-C-060.3, vector `mgen_restart_load/rl-001`); in swap_setting_on_other_model, and again with the setting naming M itself, the start produces exactly one load event, of M with O, and no load of X (MGEN-C-060.5, `rl-002`, `rl-003`); in clean_setting_off no load event happens within 60 s and the status reads no model loaded (MGEN-C-060.6, `rl-004`). Interruption: killing the daemon while the queue phase is reloading also leaves M loaded once with O after the start. Control: with no swap and the setting on, the existing startup load of the last model still happens (`rl-005`, `rl-006`).

### flow:mgen-link-token-migration
**Criteria:** MGEN-C-070.6
**Preconditions:** a configuration directory written by the previous release (its own build, or its schema version) holding link tokens minted with the full, inference and server presets, one with a customised grant (the full preset without `config:write`), one remote-access credential granting all eight previous full-preset capabilities, and one owner key; comfy-stub ready.
**Steps:**
```yaml
- daemon: {start: true, config: previous_release}
- api: {call: link_grants, save: first}
- forEach: {credential: [full, inference, server, custom, remote, owner]}
  do:
    - api: {call: submit, as: $credential}
- daemon: restart
- api: {call: link_grants, save: second}
```
**Observed:** in `first`, the full-preset token's grant lists `media:generate` and its submission is accepted; the inference, server and customised tokens and the remote-access credential keep their grants unchanged and are refused with `permission_denied` naming `media:generate`; the owner key submits; `second` equals `first` byte for byte (the migration ran once). Rule: `mgen_grant_migration/gm-001` to `gm-009`.

### flow:mgen-status-chip
**Criteria:** MGEN-C-080.3, MGEN-C-080.4, MGEN-C-080.5
**Preconditions:** desktop browser on the chat screen; chat-model M loaded and shares GPU on; the next load of M delayed by 5 s; comfy-stub holds renders step by step; nothing queued and the GPU not held.
**Steps:**
```yaml
- assertNotVisible: {id: mgen.status.chip}
- api: {call: submit, save: j1}
- api: {call: submit, save: j2}
- stub: {release: j1, toStep: 12}
- assertVisible: {id: mgen.status.chip}
- forEach: {screen: "every screen of the app shell's navigation"}
  do:
    - ui: {open: $screen}
    - assertVisible: {id: mgen.status.chip}
- ui: {open: chat}
- tapOn: {id: mgen.status.chip}
- assertVisible: {id: mgen.status.panel}
- tapOn: {id: mgen.status.panel.close}
- assertNotVisible: {id: mgen.status.panel}
- stub: {release: all}
- waitForEvent: {job: j2, end: true}
- assertVisible: {id: mgen.status.chip, text: "${string:mgen.stage.reloading}"}
- tapOn: {id: mgen.status.chip}
- assertVisible: {within: mgen.status.panel, text: "${string:mgen.stage.reloading}"}
- wait: {until: "engine reports M loaded"}
- assertNotVisible: {id: mgen.status.chip}
```
**Observed:** before the first job and after M is loaded again the chip is absent; at step 12 the chip's parts `mgen.status.chip.stage`, `mgen.status.chip.percent` and `mgen.status.chip.queue_length` show j1's stage `${string:mgen.stage.rendering}` with step 12 and its total, its percent as the whole number the status read's percent rounds down to, in the locale's format, and `${string:mgen.status.queue_length}` with count 1, on every screen of the shell (MGEN-C-080.3, vector `mgen_status_view/sv-001`, `sv-002`; while j1 is still freeing the GPU the chip shows that stage with no percent, `sv-006`); activating the chip opens the panel, closing it returns to the chat screen with the same route and scroll position and the page-lifetime marker still present (MGEN-C-080.4); after j2's end and until M is loaded, the chip and the panel both show `${string:mgen.stage.reloading}` naming M, and the chip disappears once the engine reports M loaded, within one event of the phase change to idle (MGEN-C-080.5, vector `mgen_status_view/sv-008`).

### flow:mgen-status-panel-and-block
**Criteria:** MGEN-C-080.1, MGEN-C-080.2, MGEN-C-080.6
**Preconditions:** run A on the desktop browser: ComfyUI backend ready, chat-model loaded and shares GPU on, one job rendering held at a step and one queued, and the media store holding the four items of contract:mgen-storage-summary (4 items, 16 MB). Run B in the Android app: link-pair with F as the phone, forwarding backend selected with the link to H, one forwarded job rendering.
**Steps:**
```yaml
- run: A
  do:
    - tapOn: {id: mgen.status.chip}
    - assertVisible: {id: mgen.status.backend_state, within: mgen.status.panel}
    - assertVisible: {id: mgen.status.queue_length, within: mgen.status.panel}
    - assertVisible: {id: mgen.status.running_job, within: mgen.status.panel}
    - assertVisible: {id: mgen.status.gpu_held, within: mgen.status.panel}
    - assertVisible: {id: mgen.status.storage, within: mgen.status.panel}
    - ui: {open: "Settings > ComfyUI"}
    - assertVisible: {id: mgen.status.block, within: settings.comfyui.section}
    - assertVisible: {id: mgen.status.gpu_held, within: mgen.status.block}
    - assertVisible: {id: mgen.status.storage, within: mgen.status.block}
- run: B
  do:
    - tapOn: {id: mgen.status.chip}
    - assertVisible: {id: mgen.status.linked_machine, within: mgen.status.panel}
    - proxy: cut
    - assertVisible: {id: mgen.status.linked_machine, within: mgen.status.panel}
```
**Observed:** in run A the panel and the Settings > ComfyUI block each show `${string:mgen.status.backend_state}` with the ready state, `${string:mgen.status.queue_length}` with count 1, `${string:mgen.status.running_job}` with the running stage and whole-number percent, and `${string:mgen.status.gpu_held}` (MGEN-C-080.1); both show `${string:mgen.status.storage}` with 4 items and the 16 MB total formatted by the locale (MGEN-C-080.6); after the job ends and the model is loaded again, the GPU held line is gone from both and the running line reads `${string:mgen.status.idle}` (negative). In run B the panel shows `${string:mgen.status.linked_machine}` naming H's machine with its link state reachable, and after the cut the same line shows it unreachable without a page reload (MGEN-C-080.2).

### flow:mgen-status-live-percent
**Criteria:** MGEN-C-080.7, MGEN-C-085.1, MGEN-C-085.2
**Preconditions:** desktop browser showing Settings > ComfyUI with the status block and the chip, and the panel opened from the chip (the panel and the block in two tabs of one browser where the panel covers the block); a page-lifetime marker in each tab; comfy-stub runs a 1000-step single-sampler render released one step at a time, so the percent moves in small fractional steps.
**Steps:**
```yaml
- api: {call: submit, save: job}
- repeat:
    untilEvent: {job: job, stage: saving}
    do:
      - stub: {release: job, steps: 1}
      - api: {call: status, job: job, save: read}
      - wait: {until: "the chip shows the percent for read"}
      - readText: {id: mgen.status.chip, save: chip}
      - readText: {id: mgen.status.running_job, within: mgen.status.panel, save: panel}
      - readText: {id: mgen.status.running_job, within: mgen.status.block, save: block}
```
**Observed:** after every step event the chip, the panel and the block show the same percent, equal to the whole number `read.percent` rounds down to, in the locale's percent format with no decimal part, and both page-lifetime markers are still present (MGEN-C-080.7); at the step where `read.percent` is 42.7 all three show 42 (MGEN-C-085.1, vector `mgen_percent_display/pd-001`); at the last sampling step, where `read.percent` is at least 99 and below 100 (99.9 with this script), all three show 99, and 100 is shown only once the job has left rendering (MGEN-C-085.2, `pd-002`). Every step whose fractional part is .5 or more is a case where rounding to nearest would fail.

### flow:mgen-status-gate-only
**Criteria:** MGEN-C-080.8, MGEN-C-080.9, MGEN-C-080.10
**Preconditions:** desktop browser on the chat screen with a page-lifetime marker; gate-node driver with the Settings > ComfyUI gate toggle on; chat-model M loaded and `${string:mgen.settings.shares_gpu}` on; every load of M delayed by 5 s; comfy-stub holds every render until released; generation queue empty and the GPU not held, so the chip is absent; a second tab showing Settings > ComfyUI with the status block; the harness samples the chip's text every 100 ms.
**Steps:**
```yaml
- assertNotVisible: {id: mgen.status.chip}
- gate_acquire
- assertVisible: {id: mgen.status.chip}
- readText: {id: mgen.status.chip.stage, save: chip_stage}
- assertNotVisible: {id: mgen.status.chip.percent}
- assertNotVisible: {id: mgen.status.chip.queue_length}
- forEach: {screen: "every screen of the app shell's navigation"}
  do:
    - ui: {open: $screen}
    - assertVisible: {id: mgen.status.chip.stage, text: "${string:mgen.status.comfyui_rendering}"}
- tapOn: {id: mgen.status.chip}
- readText: {id: mgen.status.running_job, within: mgen.status.panel, save: panel_running}
- assertVisible: {id: mgen.status.gpu_held, within: mgen.status.panel, text: "${string:mgen.status.gpu_held}"}
- readText: {id: mgen.status.running_job, within: mgen.status.block, save: block_running}
- assertVisible: {id: mgen.status.gpu_held, within: mgen.status.block, text: "${string:mgen.status.gpu_held}"}
- gate_release
- assertNotVisible: {id: mgen.status.chip}
- assertNotVisible: {id: mgen.status.gpu_held, within: mgen.status.block}
- wait: {until: "engine reports M loaded"}
- run: drain_while_gate_holds
  do:
    - api: {call: submit, save: j1}
    - waitForEvent: {job: j1, stage: rendering}
    - gate_acquire
    - stub: {release: j1}
    - waitForEvent: {job: j1, end: true}
    - assertVisible: {id: mgen.status.chip.stage, text: "${string:mgen.status.comfyui_rendering}"}
    - assertNotVisible: {id: mgen.status.chip.percent}
    - assertNotVisible: {id: mgen.status.chip.queue_length}
    - tapOn: {id: mgen.status.chip}
    - assertVisible: {id: mgen.status.running_job, within: mgen.status.panel, text: "${string:mgen.status.comfyui_rendering}"}
    - assertVisible: {id: mgen.status.running_job, within: mgen.status.block, text: "${string:mgen.status.comfyui_rendering}"}
    - wait: {seconds: 10}
    - gate_release
    - assertVisible: {id: mgen.status.chip.stage, text: "${string:mgen.stage.reloading}"}
    - assertVisible: {id: mgen.status.running_job, within: mgen.status.panel, text: "${string:mgen.stage.reloading}"}
    - assertVisible: {id: mgen.status.running_job, within: mgen.status.block, text: "${string:mgen.stage.reloading}"}
    - wait: {until: "engine reports M loaded"}
    - assertNotVisible: {id: mgen.status.chip}
```
**Observed:** during the hold the chip shows `${string:mgen.status.comfyui_rendering}` as its stage on every screen of the shell, with no percent part and no queue length part, and it disappears within one event of the gate release, without a page reload (MGEN-C-080.8, vector `mgen_status_view/sv-003`); the panel and the Settings > ComfyUI block each show `${string:mgen.status.running_job}` with `${string:mgen.status.comfyui_rendering}` as the stage and `${string:mgen.status.gpu_held}`, and after the release the block's running line reads `${string:mgen.status.idle}` and its GPU held line is gone (MGEN-C-080.9, `sv-003`, `sv-002`). The status read during the hold reports the GPU hold reason as the gate node alone and phase idle (MGEN-C-112). Negative: a job submitted while the gate node still holds makes the chip show that job's stage, its whole-number percent and the queue length instead, never ComfyUI rendering (`sv-004`). In drain_while_gate_holds, from j1's end until the gate release every chip sample shows `${string:mgen.status.comfyui_rendering}` with no percent and no queue length, and no sample of the chip, the panel or the block shows `${string:mgen.stage.reloading}`; the panel and the block show `${string:mgen.status.running_job}` with ComfyUI rendering and `${string:mgen.status.gpu_held}` (vector `sv-007`); within one event of the gate release the chip, the panel and the block show `${string:mgen.stage.reloading}` naming M, with no GPU held line (`sv-008`), and the chip disappears within one event of the engine reporting M loaded, all without a page reload (MGEN-C-080.10, `mgen_queue_phase/qp-009`). Control: the same run with the gate released before j1 ends shows reloading at j1's end (flow:mgen-status-chip, `sv-008`), so the check can fail.

### inspect:mgen-status-strings-from-keys
**Criteria:** MGEN-C-083.1
**Procedure:** run the web UI with a pseudo-locale catalogue in which every `mgen.` string is wrapped in the markers `⟦` and `⟧` and lengthened by a third; show each parent-owned surface in each of its states: Settings > Media generation (ComfyUI ready, not configured; on the phone, forwarding with and without a link), the status chip (rendering, reloading, ComfyUI rendering during a gate-only hold), the status panel (desktop and phone), and the Settings > ComfyUI status block (also during a gate-only hold); collect every visible text node and accessible name inside `mgen.settings.section`, `mgen.status.chip`, `mgen.status.panel` and `mgen.status.block`.
**Observed:** every collected text is inside markers, apart from the values filled into placeholders (numbers, percents, sizes, model names, machine names, link and availability states); any unmarked word fails and is listed with its test ID. A control run with one string hard-coded by the harness is reported as a failure, so the check can fail.

### flow:mgen-status-locale
**Criteria:** MGEN-C-083.2
**Preconditions:** browser locale de-DE (comma decimal separator); media store holding three items totalling 1,500,000 bytes, so the size has a decimal part; one job rendering at a status percent of 42.7 (the script of flow:mgen-status-live-percent).
**Steps:**
```yaml
- browser: {locale: de-DE}
- tapOn: {id: mgen.status.chip}
- readText: {id: mgen.status.storage, within: mgen.status.panel, save: size}
- readText: {id: mgen.status.running_job, within: mgen.status.panel, save: percent}
- browser: {locale: en-US}
```
**Observed:** in de-DE `size` shows the size with a comma as decimal separator and no period, and `percent` shows the platform's locale percent formatting of 42 with no fraction digits (in de-DE a number, a space and the percent sign); in the en-US control the size uses a period and the percent reads 42% (so the check can fail).

### a11y:mgen-status-chip-keyboard
**Criteria:** MGEN-C-084.3
**Preconditions:** desktop browser on the chat screen; one job rendering held at a step, one queued.
**Steps:**
```yaml
- keyboard: {tabUntilFocused: mgen.status.chip}
- a11yTree: {snapshot: mgen.status.chip}
- keyboard: {press: Enter}
- assertVisible: {id: mgen.status.panel}
- keyboard: {press: Escape}
- keyboard: {press: Space}
- assertVisible: {id: mgen.status.panel}
- keyboard: {press: Escape}
```
**Observed:** the chip is reached by Tab; its accessible name is `${string:mgen.status.chip_label}` with the current stage, percent and queue length; Enter and Space each open the panel; Escape closes it and focus is back on the chip each time; an automated accessibility scan of the chip and the open panel reports no violations at the project's configured level.

### a11y:mgen-status-chip-announcements
**Criteria:** MGEN-C-084.4
**Preconditions:** desktop browser with the live region log on; chip absent; comfy-stub renders 30 steps at 200 ms; no model loaded, so the chip disappears as soon as the job ends.
**Steps:**
```yaml
- api: {call: submit}
- waitForEvent: {job: last, end: true}
- wait: {seconds: 5}
```
**Observed:** the live region log holds exactly two announcements from the chip, both polite: one when it appears and one when it disappears; none of the 30 percent changes is announced.

### a11y:mgen-status-chip-comfyui-name
**Criteria:** MGEN-C-084.5
**Preconditions:** desktop browser on the chat screen; live region log on; gate-node driver with the gate toggle on; chat-model loaded; queue empty; comfy-stub ready and holding renders step by step.
**Steps:**
```yaml
- gate_acquire
- keyboard: {tabUntilFocused: mgen.status.chip}
- a11yTree: {snapshot: mgen.status.chip}
- keyboard: {press: Enter}
- assertVisible: {id: mgen.status.panel}
- keyboard: {press: Escape}
- gate_release
- api: {call: submit}
- stub: {release: last, toStep: 3}
- a11yTree: {snapshot: mgen.status.chip}
```
**Observed:** during the gate-only hold the chip's accessible name is exactly `${string:mgen.status.chip_label_comfyui}`, with no percent and no count in it, the chip is reached by Tab and Enter opens the panel, Escape returns focus to the chip (MGEN-C-084.5, vector `mgen_status_view/sv-003`); the chip's appearing and disappearing are each announced once, politely; once a job renders, the same chip's name is `${string:mgen.status.chip_label}` with the stage, percent and queue length (control, `sv-001`), so the check can fail.

### flow:mgen-remote-status-chip
**Criteria:** MGEN-W-004.1, MGEN-W-004.2
**Preconditions:** a local browser, a remote browser over LAN access with a credential granting `media:generate`, and a second remote browser whose credential lacks it; comfy-stub releases one step at a time; one more job queued.
**Steps:**
```yaml
- api: {call: submit, save: job}
- api: {call: submit}
- repeat:
    times: 10
    do:
      - stub: {release: job, steps: 1}
      - readText: {id: mgen.status.chip, on: [local, remote], save: chips}
- assertNotVisible: {id: mgen.status.chip, on: remote_without_capability}
```
**Observed:** after each step the local and the remote chip show the same stage, the same whole-number percent and the same queue length (MGEN-W-004.1); the browser without `media:generate` never shows the chip during the render (MGEN-W-004.2).

### flow:mgen-android-notification
**Criteria:** MGEN-A-002.2, MGEN-A-002.3, MGEN-A-002.4, MGEN-A-002.5
**Preconditions:** Android app with a link to H; H's comfy-stub holds renders step by step; the notification's existing title and text recorded before the first submission; the app sent to the background after each submission.
**Steps:**
```yaml
- run: one_job
  do: [{call: submit, on: phone, body: {mode: text_to_image}}, {device: {home: true}}, {stub: {release: last, toPercent: 42.6}}, {wait: {seconds: 2}}, {notification: read}]
- run: three_jobs
  do: [{call: submit, on: phone, count: 3}, {device: {home: true}}, {stub: {release: first, toStep: 5}}, {notification: read}, {stub: {release: first}}, {waitForEvent: {on: H, job: first, end: true}}, {wait: {seconds: 2}}, {notification: read}]
- run: queued_video
  do: [{call: submit, on: H, origin: {kind: chat}}, {call: submit, on: phone, body: {mode: text_to_video}}, {device: {home: true}}, {notification: read}]
- run: all_ended
  do: [{stub: {release: all}}, {waitForEvent: {on: H, job: all, end: true}}, {wait: {seconds: 2}}, {notification: read}]
```
**Observed:** one_job: title `${string:mgen.notify.title_image}`, text the job's stage string `${string:mgen.stage.rendering}` with its step and total and 42 % in the device locale's format, and no `${string:mgen.notify.more_queued}` part (MGEN-A-002.2, vector `mgen_notification_line/nl-001`). three_jobs: the line describes the earliest accepted job with `${string:mgen.notify.more_queued}` count 2, then the next one with count 1 (MGEN-A-002.3, `nl-002`, `nl-003`). queued_video: title `${string:mgen.notify.title_video}`, text `${string:mgen.stage.queued}` with its jobs-ahead count, and no percent (MGEN-A-002.4, `nl-004`). all_ended: title and text equal the recorded existing ones (MGEN-A-002.5, `nl-005`).

### measure:mgen-android-notification-rate
**Criteria:** MGEN-A-002.6
**Device:** Android reference phone. **Build:** release.
**Procedure:** link to H; H's comfy-stub sends ten step events per second for 60 s for one forwarded job; the app is in the background; the notification probe records every post of the engine service notification with its time and text.
**Reports:** pass when no two posts during the render are closer together than `value:mgen.notify.min_interval_s`, and the posts show at least two different percents (so the line does follow the job). Reports the shortest gap and the number of posts.

### flow:mgen-android-status
**Criteria:** MGEN-A-004.1, MGEN-A-004.2
**Preconditions:** Android app with a link to H; H runs a job of its own chat, so H's GPU is held; two forwarded jobs from the phone queued behind it; the phone has two forwarded media items stored on H.
**Steps:**
```yaml
- assertVisible: {id: mgen.status.chip, on: phone}
- stub: {release: "H's own job"}
- waitForEvent: {on: phone, job: first, stage: rendering}
- readText: {id: mgen.status.chip, on: phone, save: chip}
- ui: {open: "Settings > Media generation", on: phone}
- assertVisible: {id: mgen.status.block, within: mgen.settings.section}
- assertVisible: {id: mgen.status.linked_machine, within: mgen.status.block}
- assertVisible: {id: mgen.status.queue_length, within: mgen.status.block}
- assertVisible: {id: mgen.status.running_job, within: mgen.status.block}
- assertVisible: {id: mgen.status.storage, within: mgen.status.block}
- assertNotVisible: {id: mgen.status.gpu_held, within: mgen.status.block}
- stub: {release: all}
- waitForEvent: {on: phone, job: all, end: true}
- assertNotVisible: {id: mgen.status.chip, on: phone}
```
**Observed:** the chip shows the earliest forwarded job's stage, its whole-number percent and a count of 2, never counting H's own job, and is absent once both forwarded jobs have ended (MGEN-A-004.1); Settings > Media generation shows the linked machine and its link state, the queued count of this phone's jobs, the running stage and percent, and the storage summary of the phone's two forwarded items, with no GPU held line although H's GPU is held (MGEN-A-004.2). Negative: with none of the phone's forwarded jobs unfinished and H in a gate-only hold (gate-node driver on H), the phone shows no chip and its status block shows no GPU held line.
