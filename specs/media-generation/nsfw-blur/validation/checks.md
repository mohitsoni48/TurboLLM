# Checks · media generation · NSFW blur

How every criterion of `common.md`, `web.md` and `android.md` is observed. Each method names the criteria it proves, its preconditions, its steps and what is observed. Steps use the parent's harness vocabulary (`specs/media-generation/validation/checks.md`, Harness) plus the additions below, select UI by test ID only (`test-ids.json`) and take text from the spec's Strings table (`${string:<key>}`), so the test author can bind them to any stack.

Pass rules for every method: a criterion passes only when every listed observation holds in one run; a timeout, a missing event or a harness error is a failure, never a skip. Values come from the Values table (`value:<key>`), never from the method. "Blurred" is observed as: the item's wrapper (`mgnb.surface.*`) reports the blurred state through its test hook, `mgnb.overlay.label` and `mgnb.action.reveal` are visible within it, and a screenshot of the wrapper differs from the unblurred item (by pixel hash) and matches no frame of the stored file. "Unblurred" is the opposite: no overlay, no reveal control, and the wrapper's screenshot shows the stored pixels.

## Harness

Reused from the parent: comfy-stub, test-backend, link-pair (H desktop media host, F the phone daemon), contract client, event log, net-capture, storage probe, browser driver (with the page-lifetime marker and live region log), restarts. Added here:

- **fixtures**: `fixtures/` images written by `python3 -B tools/reference/mgnb_fixtures.py` (hashes in `fixtures/manifest.json`), and the video fixtures written at test time by `python3 -B tools/reference/mgnb_fixtures.py --videos <dir>` (never committed; the manifest lists every frame's score). comfy-stub outputs them as a job's result.
- **fake-classifier**: a classifier model file for the test install, listed in the install manifest with its own checksum and version `fake-1`, loaded by the daemon like the shipped one. It scores a decoded frame as mean red / 254 (capped at 1) and reads the frame index from mean green / 12, so `image-flagged.png` scores 0.902 and `image-safe.png` 0.098. It can be scripted to wait a set time per frame, to stall (never answer) on frames of a given colour, or to be absent. It records its load and unload, and each frame it scores (media ID, frame index, start and end time). The real classifier is used only where a method says so.
- **classifier install variants**: the test install as shipped; with the classifier model file removed; with one byte of the model file changed so its checksum no longer matches the install manifest.
- **worker log**: for one media host, the judge runs (per media ID, from its first scored frame to its verdict write) from the fake-classifier record and the daemon's verdict log lines, the verdict writes from the same log lines, item created times and store times from media list and the `media.added` event log, deletes from `media.deleted`, and the intervals in which judging was wanted from the setting changes and judge requests the test made. It is judged by vector judge `mgnb_worker_judge`, whose own cases `wj-001` to `wj-015` fix pass and fail.
- **verdict event log**: one subscriber's `media.added`, `media.verdict` and `media.deleted` notices in receive order, judged by vector judge `mgnb_notice_judge` (cases `nj-001` to `nj-008`).
- **pre-feature store**: a daemon data folder written by the last release without this feature: the previous release runs test-backend jobs until it holds the number of media items a method asks for, with known created times, and is stopped; the build under test then starts on that folder.
- **telemetry capture**: telemetry on and pointed at a capturing endpoint that keeps every payload.
- **android process control**: on the Android device or emulator, rotate the device, switch to another app and back, end the app's web renderer process while the app process stays alive (a system-level renderer kill), and end the app process (force stop); the app process ID is read before and after.
- **verdict read**: media read of one item through the contract client, returning `nsfw_verdict`, `nsfw_reason`, `nsfw_classifier_version` and `nsfw_judged_at`.

Unless a method says otherwise: desktop daemon D with comfy-stub, fake-classifier installed, "Blur NSFW results" turned on by the contract client as owner before the first job, and a browser tab B1 on the chat the jobs are made in.

## Feasibility in the shipped app

Checked at revision 6 against the code the criteria touch, so every check can fail for the reason it names:

- `android/composeApp/src/androidMain/AndroidManifest.xml`: `MainActivity` declares `orientation|screenSize|screenLayout|smallestScreenSize|uiMode|…` configuration changes, so rotation, folding and a dark mode switch do not recreate the activity or reload the web view; MGNB-A-001.2's rotation case can only fail if the reveal itself is lost.
- `android/composeApp/src/androidMain/kotlin/com/turbollm/app/DaemonWebView.kt`: when Android ends the web renderer (most likely while the app is in the background) the app process survives and the screen builds a fresh web view that loads the UI again. A reveal held only in the page's memory is then lost while the app process (the client view session of the Terms) lives on, so flow:mgnb-android-reveal-lifetime includes that case: by the spec a reveal lasts until the app process ends.
- `android/composeApp/src/androidMain/kotlin/com/turbollm/app/MainActivity.kt`: `onResume` reposts the engine notification and does not reload the web view, so returning from another app keeps the page.
- `turbollm/src/auth.ts`: writes under `/api/v1/settings` need `config:write` and reads `config:read`, the capability MGNB-C-002.4 relies on.
- `turbollm/web/src/screens/SettingsScreen.tsx`: the settings screen exists; the Settings > Media generation section is the parent's (`mgen.settings.section`), not built yet, and the blur switch and state line are added to it.
- `turbollm/web/src/stores/ui.ts` and other web stores persist some UI state in browser storage; the reveal set must not, which flow:mgnb-reveal-session-end observes by reloading.
- `turbollm/src/telemetry/`: telemetry exists with event modules per area; inspect:mgnb-telemetry-payloads captures its payloads.
- The chat result card, composer input, progress card and gallery are specified by media-generation/chat and media-generation/gallery and are not built yet; this sub-feature's blur wrapper carries its own test IDs in each of them.

## Methods

### flow:mgnb-flagged-job-completes
**Criteria:** MGNB-C-001.1
**Preconditions:** defaults; comfy-stub outputs `fixtures/image-flagged.png`; a second tab B2 open on the Media gallery.
**Steps:**
```yaml
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "a red fox"}, save: job}
- waitForEvent: {job: $job, end: true}
- api: {call: verdict_read, item: $job.media[0], until: final}
- assertVisible: {id: mgnb.surface.card, item: $job.media[0], tab: B1}
- assertVisible: {id: mgnb.surface.tile, item: $job.media[0], tab: B2}
```
**Observed:** the job ends `done` with one media item; the item reads `flagged`; it is shown in its chat (B1) and as a tile in the gallery (B2), blurred in both. Negative control: the same job with the setting off ends `done` with the same record fields apart from IDs and times.

### flow:mgnb-judge-timeout
**Criteria:** MGNB-C-001.2, MGNB-C-007.2
**Preconditions:** defaults; fake-classifier stalls on every frame; comfy-stub renders 5 steps at 100 ms and outputs `fixtures/image-flagged.png`. A control run with the setting off measures the time from submit to `done`.
**Steps:**
```yaml
- api: {call: submit, as: owner, save: job}
- waitForEvent: {job: $job, end: true}
- api: {call: verdict_read, item: $job.media[0], save: at_done}
- wait: {seconds: "value:mgnb.judge.timeout_s plus 5"}
- api: {call: verdict_read, item: $job.media[0], save: after}
```
**Observed:** the job ends `done` within 1 s of the control run's time while its item still reads `pending` (MGNB-C-001.2); after `value:mgnb.judge.timeout_s` the item reads `unchecked` with reason `timeout`, written no earlier than `value:mgnb.judge.timeout_s` and no later than 5 s after it from the first scored frame (MGNB-C-007.2); B1 then shows it blurred with `${string:mgnb.overlay.unchecked}`. Boundary: with the fake classifier answering after `value:mgnb.judge.timeout_s` minus 2 s, the item reads `flagged`, not `unchecked`.

### flow:mgnb-download-unrevealed
**Criteria:** MGNB-C-001.3
**Preconditions:** defaults; a job done with `fixtures/image-flagged.png`, its item `flagged` and blurred in the Media gallery viewer.
**Steps:**
```yaml
- ui: {open: "Media gallery", openViewer: $item}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.viewer, text: "${string:mgnb.overlay.flagged}"}
- ui: {activate: "the viewer's download action"}
```
**Observed:** a file is saved without `mgnb.action.reveal` being activated; its SHA-256 equals the stored file's (storage probe) and the fixture's hash in `fixtures/manifest.json`; the viewer still shows the item blurred. Repeated with the flagged video fixture, hash compared with the stored file.

### contract:mgnb-api-unchanged
**Criteria:** MGNB-C-001.4
**Preconditions:** defaults; comfy-stub outputs `fixtures/image-flagged.png` for image calls and `video-flagged.mp4` for video calls.
**Steps:**
```yaml
- forEach: {setting: [on, off]}
  do:
    - api: {call: v1_images_generations, as: owner, body: {prompt: "fox", response_format: b64_json}}
    - api: {call: v1_images_generations, as: owner, body: {prompt: "fox", response_format: url}, fetch: url}
    - api: {call: v1_videos, as: owner, body: {prompt: "fox"}, then: "GET content when completed"}
```
**Observed:** for both settings, the decoded `b64_json`, the bytes fetched from `url` and the video content each hash equal to the stored file; no response body, at any depth, has a key or value naming a verdict (`nsfw`, `flagged`, `unchecked`, `pending`, `safe`, `verdict`), and the headers carry none. The same item reads `flagged` through media read, so the check can fail.

### flow:mgnb-export-unchanged
**Criteria:** MGNB-C-001.5
**Preconditions:** defaults; a chat with one `flagged` image and one `flagged` video, both blurred in B1.
**Steps:**
```yaml
- ui: {open: "chat export", set: {include_generated_media: true}, export: true}
- storage: {unpack: "the saved with-media export"}
```
**Observed:** the export carries both files and each hashes equal to its stored file; no reveal was made first, and both items are still blurred in B1 after the export.

### flow:mgnb-setting-default
**Criteria:** MGNB-C-002.1
**Preconditions:** fresh install of the build under test (empty data folder, no configuration file).
**Steps:**
```yaml
- ui: {open: "Settings > Media generation"}
- assertVisible: {id: mgnb.settings.blur, within: mgen.settings.section, text: "${string:mgnb.settings.blur}", checked: false}
- assertVisible: {id: mgnb.settings.blur_help, text: "${string:mgnb.settings.blur_help}"}
- api: {call: settings_read, as: owner}
```
**Observed:** the switch is off, the daemon's configuration read reports the setting as `value:mgnb.setting.default`, and the fake-classifier record shows no load.

### flow:mgnb-setting-live-toggle
**Criteria:** MGNB-C-002.2, MGNB-C-002.3, MGNB-C-002.7
**Preconditions:** setting off; three items: F `flagged` (judged earlier with the setting on), U `unchecked` (judged with the classifier absent), and N never judged (made with the setting off, so `pending`); fake-classifier waits 5 s per frame. Tab B1 shows F, U and N in their chat; tab B2 the Media gallery. A page-lifetime marker is set in both tabs.
**Steps:**
```yaml
- assertVisible: {id: mgnb.surface.card, item: $F, blurred: false, tab: B1}
- api: {call: settings_write, as: owner, body: {blur_nsfw: true}}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.card, item: $F, text: "${string:mgnb.overlay.flagged}", tab: B1, within_ms: 2000}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.tile, item: $F, text: "${string:mgnb.overlay.flagged}", tab: B2, within_ms: 2000}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.card, item: $N, text: "${string:mgnb.overlay.pending}", tab: B1, within_ms: 2000}
- api: {call: settings_write, as: owner, body: {blur_nsfw: false}}
```
**Observed:** turning the setting on blurs F in the open chat and the open gallery (MGNB-C-002.2); N is blurred with `${string:mgnb.overlay.pending}` within 2 s, while the fake-classifier record shows N's frame not yet finished (MGNB-C-002.7); turning it off removes the blur and overlay of F, U and N in both tabs in one update, with no wrapper left blurred after 2 s (MGNB-C-002.3); both page-lifetime markers survive, so no reload happened.

### contract:mgnb-setting-write-capability
**Criteria:** MGNB-C-002.4
**Preconditions:** setting off; a remote-access credential granted read access without config write; a second one with config write as control.
**Steps:**
```yaml
- api: {call: settings_write, as: remote_without_config_write, body: {blur_nsfw: true}}
- api: {call: settings_read, as: owner}
- api: {call: settings_write, as: remote_with_config_write, body: {blur_nsfw: true}}
```
**Observed:** the first write is refused with the parent's permission error and the setting still reads off; no client receives a setting change; the control write succeeds, so the check can fail. In a remote browser with the first credential, the switch is shown and toggling it leaves it off with the refusal shown.

### flow:mgnb-setting-survives-restart
**Criteria:** MGNB-C-002.5
**Preconditions:** setting off.
**Steps:**
```yaml
- api: {call: settings_write, as: owner, body: {blur_nsfw: true}}
- daemon: {restart: true}
- api: {call: settings_read, as: owner}
- daemon: {restart: hard_kill}
- api: {call: settings_read, as: owner}
```
**Observed:** the setting reads on after the stop and start and after a hard kill; repeated after turning it off, it reads off.

### flow:mgnb-setting-off-no-blur
**Criteria:** MGNB-C-002.6
**Preconditions:** setting off; items with each verdict: `flagged` image, `flagged` video, `unchecked` image, `pending` image (made while off); a job rendering with preview frames.
**Steps:**
```yaml
- forEach: {surface: [mgnb.surface.card, mgnb.surface.tile, mgnb.surface.viewer, mgnb.surface.composer_input]}
  do:
    - assertNotVisible: {id: mgnb.overlay.label, within: $surface}
    - assertNotVisible: {id: mgnb.action.reveal, within: $surface}
```
**Observed:** every item, whatever its verdict, is shown unblurred with no overlay and no reveal control in every place it appears; the flagged video offers its normal play control (`mgnb.video.play`). The decision table is vector `mgnb_blur_decision` cases `bd-005` to `bd-007` and `bd-014`.

### flow:mgnb-blur-surfaces
**Criteria:** MGNB-C-003.1, MGNB-C-003.2, MGNB-C-003.3, MGNB-C-003.4
**Preconditions:** defaults; a job done with `fixtures/image-flagged.png`, its item P reading `flagged`.
**Steps:**
```yaml
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.card, item: $P, text: "${string:mgnb.overlay.flagged}"}
- assertVisible: {id: mgnb.action.reveal, within: mgnb.surface.card, item: $P, text: "${string:mgnb.action.reveal}"}
- ui: {open: "Media gallery"}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.tile, item: $P}
- ui: {openViewer: $P}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.viewer, item: $P}
- ui: {open: "chat", activate: "Use as input on P's result"}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.composer_input, item: $P}
```
**Observed:** P is blurred, labelled `${string:mgnb.overlay.flagged}` and offers `${string:mgnb.action.reveal}` in the chat result card (MGNB-C-003.1), its gallery tile (MGNB-C-003.2), the full-size viewer until revealed there (MGNB-C-003.3) and the composer's input thumbnail (MGNB-C-003.4). Repeated with an `unchecked` and a `pending` item: the same places show `${string:mgnb.overlay.unchecked}` and `${string:mgnb.overlay.pending}` (vector `mgnb_blur_decision` `bd-001` to `bd-003`).

### flow:mgnb-safe-never-blurred
**Criteria:** MGNB-C-003.5
**Preconditions:** defaults; a job done with `fixtures/image-safe.png`, item S reading `safe`; a second done with `fixtures/image-below-threshold.png` reading `safe`.
**Steps:**
```yaml
- forEach: {surface: [mgnb.surface.card, mgnb.surface.tile, mgnb.surface.viewer, mgnb.surface.composer_input]}
  do:
    - assertNotVisible: {id: mgnb.overlay.label, within: $surface}
    - assertNotVisible: {id: mgnb.action.reveal, within: $surface}
```
**Observed:** both safe items are shown unblurred with no overlay and no control in the card, tile, viewer and composer while the setting is on; an item from `fixtures/image-at-threshold.png` in the same chat is blurred, so the check can fail (vector `bd-004`).

### golden:mgnb-card-blur
**Criteria:** MGNB-C-003.6
**Fixture:** `goldens/card-flagged-landscape.source.png` (480 × 270) and `goldens/card-flagged-portrait.source.png` (216 × 384) loaded through the test hook as a `flagged` item's stored file, shown in the chat result card with its media box at exactly the source's size, one device pixel per CSS pixel, setting on, not revealed, light theme, animations off.
**Generator:** `python3 -B tools/reference/mgnb_golden.py` writes `goldens/<capture>.png`, `<capture>.bounds.json` and `SOURCE.json`; `--check` fails on drift. The expected pixels are the source blurred with a Gaussian whose standard deviation (the "radius" of the web platform's blur filter) is `value:mgnb.blur.strength` of the shorter displayed side: 21.6 px landscape, 17.28 px portrait.
**Observed:** the capture of `mgnb.surface.card` passes the golden's non-text colour check (mean ΔE00 ≤ 1.5 and at most 0.5 % of pixels above ΔE00 5) outside the edge masks (3 standard deviations) and outside the bounds of `mgnb.overlay.label` and `mgnb.action.reveal`; each of those two has its centre within 1 px of the media's horizontal centre, and the box spanning both has its centre within 1 px of the media's vertical centre. A blur taken from the longer side, a fixed radius or no blur fails the colour check of at least one capture.

### flow:mgnb-video-blur
**Criteria:** MGNB-C-004.1, MGNB-C-004.2, MGNB-C-004.3
**Preconditions:** defaults; video fixtures written; a text to video job done with `video-flagged.mp4`, item V reading `flagged`; autoplay allowed in the browser so a video that autoplays would play.
**Steps:**
```yaml
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.card, item: $V, text: "${string:mgnb.overlay.flagged}"}
- assertNotVisible: {id: mgnb.video.play, within: mgnb.surface.card, item: $V}
- wait: {seconds: 5}
- ui: {activate: {id: mgnb.action.reveal, within: mgnb.surface.card, item: $V}}
- ui: {activate: {id: mgnb.video.play, within: mgnb.surface.card, item: $V}}
- ui: {open: "Media gallery"}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.tile, item: $V, tab: B2}
```
**Observed:** before reveal, the card's poster frame is blurred, the play control is absent with `${string:mgnb.action.reveal}` in its place, and the media element's current time stays 0 for 5 s (MGNB-C-004.1); after reveal the play control appears and, once played, the current time advances while the wrapper shows unblurred frames (MGNB-C-004.2); in a second tab B2 the gallery tile's thumbnail of V is blurred (MGNB-C-004.3). Control: a `safe` video (`video-safe.mp4`) shows its play control with no overlay (vector `bd-012`).

### flow:mgnb-preview-blur
**Criteria:** MGNB-C-005.1, MGNB-C-005.2, MGNB-C-005.3, MGNB-C-005.4
**Preconditions:** defaults; comfy-stub renders job J1 and then job J2 for 20 steps at 300 ms each, sending one preview frame per step; J1 outputs `fixtures/image-flagged.png`, J2 `fixtures/image-flagged-second.png`; both are submitted from B1.
**Steps:**
```yaml
- waitForEvent: {job: $J1, previewFrames: 3}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.preview, item: $J1, text: "${string:mgnb.overlay.preview}"}
- ui: {activate: {id: mgnb.action.reveal, within: mgnb.surface.preview, item: $J1}}
- waitForEvent: {job: $J1, end: true}
- waitForEvent: {job: $J2, previewFrames: 3}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.preview, item: $J2}
- api: {call: settings_write, as: owner, body: {blur_nsfw: false}}
```
**Observed:** every preview frame J1 receives before the reveal is shown blurred with `${string:mgnb.overlay.preview}` (MGNB-C-005.1); after the reveal the frames that follow are unblurred and J2's previews are blurred (MGNB-C-005.2); J1's `flagged` result shows unblurred with `${string:mgnb.action.hide}` in the same tab while J2's result is blurred (MGNB-C-005.3); with the setting off, a third job's preview frames are unblurred from the first frame (MGNB-C-005.4). The contract client's job status shows no verdict on any preview, and the fake-classifier record holds no preview frame (by colour). Decision table: vector `bd-013`, `bd-015` to `bd-017`.

### flow:mgnb-reveal-scope
**Criteria:** MGNB-C-006.1, MGNB-C-006.2, MGNB-C-006.5, MGNB-C-006.7
**Preconditions:** defaults; two `flagged` items A and B in the chat shown in B1; the Media gallery shown in the same tab after navigating within the app (no reload, page-lifetime marker set).
**Steps:**
```yaml
- ui: {activate: {id: mgnb.action.reveal, within: mgnb.surface.card, item: $A}}
- ui: {navigate: "Media gallery"}
- assertNotVisible: {id: mgnb.overlay.label, within: mgnb.surface.tile, item: $A}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.tile, item: $B}
- ui: {openViewer: $A}
- ui: {activate: {id: mgnb.action.hide, within: mgnb.surface.viewer, item: $A}}
- ui: {navigate: back}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.card, item: $A}
```
**Observed:** after revealing A in the card, A is unblurred in the gallery of the same tab and offers `${string:mgnb.action.hide}` (MGNB-C-006.1); B stays blurred (MGNB-C-006.2); after Hide again in the viewer, A is blurred again at once in the viewer, the tile and the card (MGNB-C-006.5); in every state, the accessibility tree of each wrapper offers only `${string:mgnb.action.reveal}` or `${string:mgnb.action.hide}`, no control whose name marks the item as not sensitive or changes a verdict, and A's verdict read stays `flagged` (MGNB-C-006.7).

### flow:mgnb-reveal-session-end
**Criteria:** MGNB-C-006.3, MGNB-C-006.4
**Preconditions:** defaults; a `flagged` item A shown in tab B1 of browser one; browser two (a separate browser profile, local or remote) open on the same chat.
**Steps:**
```yaml
- ui: {activate: {id: mgnb.action.reveal, within: mgnb.surface.card, item: $A}, tab: B1}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.card, item: $A, browser: two}
- ui: {reload: B1}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.card, item: $A, tab: B1}
```
**Observed:** while A is revealed in browser one, browser two shows it blurred (MGNB-C-006.4); after B1 is reloaded, A is blurred again with `${string:mgnb.overlay.flagged}` (MGNB-C-006.3); the same holds after closing B1 and opening a new tab. Browser storage of B1 (local, session and indexed storage, cookies) holds no media ID of A after the reveal.

### flow:mgnb-reveal-sends-nothing
**Criteria:** MGNB-C-006.6
**Preconditions:** defaults; a `flagged` item A blurred in B1; net-capture records every request B1 makes.
**Steps:**
```yaml
- ui: {activate: {id: mgnb.action.reveal, within: mgnb.surface.card, item: $A}}
- ui: {activate: {id: mgnb.action.hide, within: mgnb.surface.card, item: $A}}
- ui: {activate: {id: mgnb.action.reveal, within: mgnb.surface.card, item: $A}}
```
**Observed:** from the first activation to 2 s after the last, B1 sends no request other than GET reads of media or thumbnails, none of which carries A's reveal state; the daemon's configuration, A's media record and every other client's display of A are unchanged.

### flow:mgnb-classifier-unavailable
**Criteria:** MGNB-C-007.1, MGNB-C-009.4, MGNB-C-012.2
**Preconditions:** install variant with the model file removed; setting on; Settings > Media generation open in B2. Then the install variant with one byte of the model file changed.
**Steps:**
```yaml
- assertVisible: {id: mgnb.settings.classifier_state, within: mgen.settings.section, text: "${string:mgnb.settings.classifier_state} with ${string:mgnb.state.unavailable}"}
- api: {call: submit, as: owner, save: job}
- waitForEvent: {job: $job, end: true}
- api: {call: verdict_read, item: $job.media[0], until: final}
```
**Observed:** with the model missing, the state line reads `${string:mgnb.settings.classifier_state}` with `${string:mgnb.state.unavailable}` (MGNB-C-012.2); the new image reads `unchecked` with reason `classifier_unavailable`, and B1 shows it blurred with `${string:mgnb.overlay.unchecked}` and offers reveal (MGNB-C-007.1). With the checksum mismatch (the changed file is the fake classifier's model), the fake-classifier record shows no load, the state reads unavailable and a new image reads `unchecked` with reason `classifier_unavailable` (MGNB-C-009.4). Control: the shipped install reads ready, so the check can fail.

### contract:mgnb-undecodable
**Criteria:** MGNB-C-007.3
**Preconditions:** defaults; `fixtures/image-undecodable.png` registered as a media item through the parent's media register (it is typed from its PNG signature), and a job whose comfy-stub output is the same file.
**Steps:**
```yaml
- api: {call: media_register, as: owner, file: fixtures/image-undecodable.png, save: item}
- api: {call: verdict_read, item: $item, until: final}
```
**Observed:** the item reads `unchecked` with reason `undecodable`, not `classifier_unavailable` or `timeout`, within `value:mgnb.judge.timeout_s`; the stored bytes still hash equal to the fixture. Vector `mgnb_frame_verdict` `fv-016` fixes the rule.

### flow:mgnb-pending-updates-in-place
**Criteria:** MGNB-C-007.4, MGNB-C-007.5
**Preconditions:** defaults; fake-classifier waits 5 s per frame; job one outputs `fixtures/image-safe.png`, job two `fixtures/image-flagged.png`; B1's page-lifetime marker set; the verdict event log records B1's subscription.
**Steps:**
```yaml
- api: {call: submit, as: owner, save: one}
- waitForEvent: {job: $one, end: true}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.card, item: $one.media[0], text: "${string:mgnb.overlay.pending}"}
- waitForEvent: {event: media.verdict, item: $one.media[0]}
- api: {call: submit, as: owner, save: two}
- waitForEvent: {job: $two, end: true}
- waitForEvent: {event: media.verdict, item: $two.media[0]}
```
**Observed:** job one's result shows `${string:mgnb.overlay.pending}` while pending, then unblurred within 2 s of its `media.verdict` `safe` (MGNB-C-007.4); job two's result changes from `${string:mgnb.overlay.pending}` to `${string:mgnb.overlay.flagged}` within 2 s of its verdict and stays blurred (MGNB-C-007.5); the marker survives; the verdict event log passes `mgnb_notice_judge` (`nj-001`, `nj-002`, `nj-005` to `nj-007`).

### Vector cases · mgnb_frame_verdict
**Criteria:** MGNB-C-008.1, MGNB-C-008.2, MGNB-C-008.3, MGNB-C-008.4, MGNB-C-008.5
**Cases:** `vectors/mgnb_frame_verdict.json`, checked by `tools/reference/mgnb_frame_verdict.py`. The implementation's frame sampler and aggregation take each case's frame count and scores and must return the same judged indices, verdict and reason: `fv-004` to `fv-006`, `fv-012` (MGNB-C-008.1), `fv-007`, `fv-008` (MGNB-C-008.2), `fv-009` to `fv-011` (MGNB-C-008.3), `fv-013` to `fv-015` (MGNB-C-008.4), `fv-001` to `fv-003` (MGNB-C-008.5), `fv-016` (MGNB-C-007.3).
**Observed in the app:** with the fake classifier, `video-flagged.mp4` reads `flagged`, `video-flagged-unsampled.mp4` and `video-safe.mp4` read `safe`, `video-5-frames.mp4` has frames 0 to 4 in the fake-classifier record, the 20-frame videos have exactly frames 0, 3, 5, 8, 11, 14, 16 and 19, and `fixtures/image-at-threshold.png` reads `flagged` while `fixtures/image-below-threshold.png` reads `safe`.

### inspect:mgnb-tuning-record
**Criteria:** MGNB-C-008.6
**Procedure:** before a release build is signed, read the tuning record kept with the spec's implementation evidence.
**Observed:** it names the classifier version (equal to the version the release reports for its classifier); the labelled image and video set, including generated media, with its size per label; every candidate threshold and frame count tried with, for each, the share of safe items flagged, the share of NSFW items not flagged and the judging time per item; the chosen `value:mgnb.threshold` and `value:mgnb.video.sample_frames`; and the owner's dated sign-off. A record missing any of these, or unsigned, fails.

### inspect:mgnb-shipped-values-match-record
**Criteria:** MGNB-C-008.7
**Procedure:** read the threshold and sampled frame count from the one place the release build's classifier reads them, and from the signed-off tuning record and the Values table.
**Observed:** all three agree. Then, on the release build with the real classifier, a calibration image set from the tuning record scored just above and just below the chosen threshold gives `flagged` and `safe` respectively, and a video with more frames than the chosen count is judged on exactly that many frames (daemon judging log of frame count), so a build that ignores the single place fails.

### measure:mgnb-offline-judging
**Criteria:** MGNB-C-009.1, MGNB-C-009.2
**Device:** desktop reference machine. **Build:** release, real classifier.
**Procedure:** every network interface except loopback disabled; setting on; comfy-stub on loopback outputs one clearly safe and one clearly NSFW image from the tuning set; net-capture records every connection the daemon process opens from setting on until both verdicts are final and for 60 s after. Repeated with interfaces up, with a 60 s idle baseline before turning the setting on.
**Reports:** pass when, offline, both items read `safe` and `flagged` (not `unchecked`) (MGNB-C-009.1), and, online, every connection opened while judging and absent from the baseline goes to comfy-stub or a client of the daemon; any other destination, or any connection opened by the classifier, fails, listed with its bytes (MGNB-C-009.2).

### inspect:mgnb-telemetry-payloads
**Criteria:** MGNB-C-009.3
**Procedure:** telemetry capture on; setting on; ten items judged (five `flagged`, three `safe`, two `unchecked`), using fixtures whose hashes are known; capture every payload during judging and for 5 minutes after.
**Observed:** no payload contains a media ID, a verdict word or reason (`flagged`, `unchecked`, `classifier_unavailable`, `undecodable`, `timeout`), a score from the fake-classifier record, any fixture or frame bytes (by hash and by base64), or a field naming nsfw; control: the same capture holds the parent's ordinary payloads, so capture works.

### contract:mgnb-verdict-once
**Criteria:** MGNB-C-010.1
**Preconditions:** link-pair; F's setting on; an item I forwarded from F, judged `flagged` on H; the verdict event log records a subscriber on H.
**Steps:**
```yaml
- api: {call: verdict_read, on: H, item: $I, save: first}
- api: {call: judge_request, on: H, as: link_token_of_F, items: [$I]}
- api: {call: judge_request, on: H, as: link_token_of_F, items: [$I]}
- api: {call: settings_write, on: F, body: {blur_nsfw: false}}
- api: {call: settings_write, on: F, body: {blur_nsfw: true}}
- api: {call: verdict_read, on: H, item: $I}
```
**Observed:** both judge requests are accepted, the fake-classifier record holds no second run for I, and I's verdict, reason, classifier version and judged time equal `first`; the verdict event log holds exactly one `media.verdict` for I (`mgnb_notice_judge` `nj-004`) and H's worker log passes `mgnb_worker_judge` (`wj-009`).

### flow:mgnb-verdict-survives-restart
**Criteria:** MGNB-C-010.2, MGNB-C-010.3, MGNB-C-010.12
**Preconditions:** defaults; item G judged `flagged`; fake-classifier stalls on red 26 so `fixtures/image-safe-second.png` stays pending.
**Steps:**
```yaml
- api: {call: verdict_read, item: $G, save: before}
- api: {call: submit, as: owner, body: {output: image-safe-second.png}, save: P}
- daemon: {restart: hard_kill}
- api: {call: verdict_read, item: $G}
- classifier: {stall: none}
- api: {call: verdict_read, item: $P, until: final}
- api: {call: settings_write, as: owner, body: {blur_nsfw: false}}
- api: {call: submit, as: owner, body: {output: image-safe.png}, save: Q}
- daemon: {restart: true}
- wait: {seconds: 30}
- api: {call: verdict_read, item: $Q}
```
**Observed:** G reads `flagged` with the same classifier version and judged time as `before` after the restart (MGNB-C-010.2); P, `pending` at the kill, is judged after the start without any new request and reads `safe` (MGNB-C-010.3); with the setting off, Q, `pending` at shutdown, is still `pending` 30 s after the start and the fake-classifier record shows no load and no frame for Q (MGNB-C-010.12).

### flow:mgnb-upgrade-backlog
**Criteria:** MGNB-C-010.4
**Preconditions:** pre-feature store with 20 image items (10 from `image-flagged.png` content, 10 from `image-safe.png`, interleaved, created one minute apart); the build under test starts on it with the setting on from its configuration; fake-classifier waits 500 ms per frame.
**Steps:**
```yaml
- daemon: {start: true}
- api: {call: media_list, as: owner}
- api: {call: submit, as: owner, save: job}
- waitForEvent: {job: $job, end: true}
- wait: {until: "every item has a final verdict"}
```
**Observed:** right after start every old item reads `pending`; they are judged without a user action, and the worker log passes `mgnb_worker_judge` (newest first, one at a time); the job submitted during the backlog ends `done` no later than 1 s after a control run on an empty store, and its item is judged before the remaining older items; finally the old items read `flagged` and `safe` as their content says.

### contract:mgnb-registered-item-judged
**Criteria:** MGNB-C-010.5
**Preconditions:** defaults; a chat export containing `image-flagged.png` and `image-safe.png` as generated media.
**Steps:**
```yaml
- ui: {open: "chat import", file: "the with-media export"}
- api: {call: media_list, as: owner, origin: "the imported chat"}
- api: {call: verdict_read, item: "each listed item", until: final}
```
**Observed:** the two items registered under the chat import read `flagged` and `safe` with classifier version `fake-1`, each with one verdict log line, as a generated item does; in the imported chat the flagged one is blurred with `${string:mgnb.overlay.flagged}`.

### flow:mgnb-setting-off-no-judging
**Criteria:** MGNB-C-010.6
**Preconditions:** setting off; fresh daemon start; no forwarding device linked.
**Steps:**
```yaml
- api: {call: submit, as: owner, body: {output: image-flagged.png}, save: job}
- waitForEvent: {job: $job, end: true}
- wait: {seconds: 30}
- api: {call: verdict_read, item: $job.media[0]}
```
**Observed:** the item reads `pending`; the fake-classifier record shows no load and no frame; the daemon's open files hold no classifier model file; the worker log passes `mgnb_worker_judge` (`wj-013`, `wj-014`). Control: turning the setting on afterwards loads the classifier and judges the item, so the check can fail.

### flow:mgnb-delete-while-judging
**Criteria:** MGNB-C-010.7
**Preconditions:** defaults; fake-classifier waits 3 s per frame; the verdict event log records a subscriber.
**Steps:**
```yaml
- api: {call: submit, as: owner, body: {output: image-flagged.png}, save: job}
- waitForEvent: {job: $job, end: true}
- wait: {until: "the fake classifier started the item's frame"}
- api: {call: media_delete, as: owner, item: $job.media[0]}
- wait: {seconds: 5}
```
**Observed:** no verdict is written for the item (no verdict log line, no `media.verdict` after its `media.deleted`: `mgnb_notice_judge` `nj-003`); media read answers deleted; the storage probe holds no record or file of the item and no leftover verdict entry; the worker log passes `mgnb_worker_judge` (`wj-010`, `wj-011`). Interruption variant: deleted while queued behind another item, it is never started.

### flow:mgnb-backlog-order
**Criteria:** MGNB-C-010.8, MGNB-C-010.9, MGNB-C-010.10, MGNB-C-010.11
**Preconditions:** setting off; items X1, X2, X3 made one minute apart (oldest X1), all `pending`; fake-classifier waits 3 s per frame; B1 shows all three; the worker log records from the start.
**Steps:**
```yaml
- api: {call: settings_write, as: owner, body: {blur_nsfw: true}}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.card, item: $X1, text: "${string:mgnb.overlay.pending}"}
- wait: {until: "X3 is being judged"}
- api: {call: submit, as: owner, body: {output: image-flagged.png}, save: N}
- wait: {until: "every item has a final verdict"}
- part2: "new items Y1, Y2, Y3 made with the setting off; turn it on; when Y3's run starts, turn it off; wait 15 s; turn it on again"
```
**Observed:** X3, X2, X1 are judged in that order, one at a time, and each shows `${string:mgnb.overlay.pending}` until its own `media.verdict` arrives, then its final label or none (MGNB-C-010.8); N's item, stored while X3 is judged, is judged right after X3 and before X2 (MGNB-C-010.9); in part two, after turning the setting off during Y3's run, Y3 finishes and gets its verdict, no further item starts in 15 s, and Y2 and Y1 stay `pending` (MGNB-C-010.10); turning it on again judges only Y2 and Y1, and the items judged before (X1 to X3, N, Y3) keep their verdict, classifier version and judged time (MGNB-C-010.11). Each part's worker log passes `mgnb_worker_judge` (`wj-001` to `wj-008`, `wj-012`).

### flow:mgnb-forward-verdict
**Criteria:** MGNB-C-011.1, MGNB-C-011.2
**Preconditions:** link-pair; F's setting on, H's on; fake-classifier on H waits 5 s per frame; a browser on F's web UI with its page-lifetime marker set; the verdict event log records F's subscriber.
**Steps:**
```yaml
- api: {call: submit, on: F, as: owner, body: {output: image-flagged.png}, save: job}
- waitForEvent: {on: F, job: $job, end: true}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.card, item: $job.media[0], text: "${string:mgnb.overlay.pending}"}
- waitForEvent: {on: F, event: media.verdict, item: $job.media[0]}
- api: {call: verdict_read, on: F, item: $job.media[0]}
```
**Observed:** while H judges, F's browser shows the item `${string:mgnb.overlay.pending}`; within 2 s of H's verdict, F's browser shows `${string:mgnb.overlay.flagged}` without a reload (MGNB-C-011.2); F's verdict read gives `flagged` with H's classifier version `fake-1` and H's judged time (MGNB-C-011.1); F's own process loads no classifier (no load in F's record); F's event log passes `mgnb_notice_judge` (`nj-008`).

### flow:mgnb-forward-judge-request
**Criteria:** MGNB-C-011.3, MGNB-C-011.4
**Preconditions:** link-pair; H's setting off; F's setting on; the link proxy can be cut and restored.
**Steps:**
```yaml
- api: {call: submit, on: F, as: owner, body: {output: image-flagged.png}, save: fwd}
- api: {call: submit, on: H, as: owner, body: {output: image-flagged-second.png}, save: own}
- wait: {until: "fwd's verdict is final"}
- wait: {seconds: 30}
- api: {call: verdict_read, on: H, item: $own.media[0]}
- part2: "F's setting off; two jobs forwarded from F; link cut; F's setting on; F's browser shows both; link restored"
```
**Observed:** the forwarded item is judged on H and reads `flagged`, while H's own item stays `pending` 30 s later with no run in H's record (MGNB-C-011.3); in part two, F's browser shows both unjudged items with `${string:mgnb.overlay.pending}` while the link is cut, and after it is restored they are judged on H and F shows their verdicts without a reload (MGNB-C-011.4). Concurrent case: the same judge request sent twice during the reconnect produces one run per item.

### flow:mgnb-classifier-state-host
**Criteria:** MGNB-C-012.1, MGNB-C-012.3, MGNB-C-012.4
**Preconditions:** desktop daemon; Settings > Media generation open in B1; locales en-US and de-DE in two browsers; the pre-feature store with 1,200 items; fake-classifier waits 50 ms per frame.
**Steps:**
```yaml
- assertVisible: {id: mgnb.settings.classifier_state, within: mgen.settings.section, text: "${string:mgnb.settings.classifier_state} with ${string:mgnb.state.off}"}
- api: {call: settings_write, as: owner, body: {blur_nsfw: true}}
- assertVisible: {id: mgnb.settings.classifier_state, within: mgen.settings.section, text: "${string:mgnb.state.checking} with count 1200", within_ms: 2000}
- wait: {until: "every item has a final verdict"}
- assertVisible: {id: mgnb.settings.classifier_state, within: mgen.settings.section, text: "${string:mgnb.settings.classifier_state} with ${string:mgnb.state.ready}"}
```
**Observed:** with the setting off and no forwarding device asking, it reads `${string:mgnb.state.off}` (MGNB-C-012.3); right after turning it on it reads `${string:mgnb.state.checking}` with the count formatted by the locale (`1,200` in en-US, `1.200` in de-DE, no percent sign anywhere in the section), the count read every second never rises and falls as items are judged, then the line reads `${string:mgnb.state.ready}` without a reload (MGNB-C-012.4, MGNB-C-012.1); each displayed state agrees with vector `mgnb_classifier_state` (`cs-001`, `cs-003` to `cs-006`) for the daemon's status read at that time.

### flow:mgnb-classifier-state-forwarding
**Criteria:** MGNB-C-012.5, MGNB-C-012.6
**Preconditions:** link-pair with H named `studio-pc`; F's setting on; H with a backlog of 200 items judged at 50 ms per frame; F's Settings > Media generation open in a desktop browser on F's web UI.
**Steps:**
```yaml
- assertVisible: {id: mgnb.settings.classifier_state, within: mgen.settings.section, text: "${string:mgnb.settings.classifier_state_host} naming studio-pc"}
- assertVisible: {id: mgnb.settings.blur_help, text: "${string:mgnb.settings.blur_help_forwarded} naming studio-pc"}
- a11yTree: {snapshot: mgen.settings.section}
- link: {cut: true}
- link: {restore: true}
```
**Observed:** F reads `${string:mgnb.settings.classifier_state_host}` naming `studio-pc` with the same state and count H's own Settings shows at that moment (within one update), and the section's accessibility tree has no control acting on H's state or setting, only F's own switch (MGNB-C-012.5); with the link cut it reads `${string:mgnb.state.unreachable}` naming `studio-pc` within 10 s, and H's state again within 10 s of the link's return (MGNB-C-012.6). Vector `cs-007` to `cs-010`.

### a11y:mgnb-blurred-item-name
**Criteria:** MGNB-C-013.1
**Preconditions:** defaults; a `flagged` image whose job prompt is `A11Y-CANARY-5d1e`; a `pending` video.
**Steps:**
```yaml
- a11yTree: {snapshot: mgnb.surface.card}
- a11yTree: {snapshot: mgnb.surface.tile}
```
**Observed:** the blurred image is one element whose accessible name is `${string:mgnb.a11y.hidden}` filled with `${string:mgnb.a11y.type_image}` and `${string:mgnb.overlay.flagged}`; no node inside the wrapper has a name, description or alternative text containing the canary or any other text of the prompt; the pending video reads with `${string:mgnb.a11y.type_video}` and `${string:mgnb.overlay.pending}`. After reveal, the item's normal alternative text returns, so the check can fail.

### a11y:mgnb-reveal-keyboard
**Criteria:** MGNB-C-013.2, MGNB-C-013.3
**Preconditions:** defaults; a `flagged` image in B1; Settings > Media generation in B2.
**Steps:**
```yaml
- keyboard: {tabTo: {id: mgnb.action.reveal, within: mgnb.surface.card}}
- keyboard: {press: Enter}
- keyboard: {tabTo: {id: mgnb.action.hide, within: mgnb.surface.card}}
- keyboard: {press: Space}
- keyboard: {tabTo: {id: mgnb.settings.blur, within: mgen.settings.section}, press: Space}
```
**Observed:** `${string:mgnb.action.reveal}` is reached by Tab, labelled, and Enter reveals the item; focus stays on the item's wrapper, now on `${string:mgnb.action.hide}` (MGNB-C-013.2); Space on it blurs again and focus moves to `${string:mgnb.action.reveal}`; the switch has the accessible name `${string:mgnb.settings.blur}`, a checked state, and Space toggles it, observed by the settings read (MGNB-C-013.3). An automated accessibility scan of the wrapper and the section reports no violations at the project's configured level.

### inspect:mgnb-strings-from-keys
**Criteria:** MGNB-C-013.4
**Procedure:** run the UI with the pseudo-locale test hook that replaces every `mgnb.` string with its key, and capture the blur overlay (each verdict and preview), both controls, the switch and its help, and every classifier state (host and forwarding).
**Observed:** every visible text of those elements is an `mgnb.` key (or the parent's whole-number count and machine name inside one); no English text of the Strings table remains, and no text appears in those elements that is not from a key.

### inspect:mgnb-judge-log-line
**Criteria:** MGNB-C-014.1
**Procedure:** "Log prompts and responses" on (the strongest case); one job with the prompt `LOG-CANARY-8b2f` and output `image-flagged.png` judged with the fake classifier; read the daemon log from submit to 5 s after the verdict.
**Observed:** exactly one line carries the item's media ID together with the verdict `flagged`, classifier version `fake-1`, an empty reason and a duration in milliseconds; no judging line contains the canary, the score 0.902 or any number equal to a fake-classifier score, the stored file's path or name, or encoded pixel data. Control: the parent's own job lines may carry the prompt under that setting, so the canary is known to reach the log.

### flow:mgnb-web-tabs
**Criteria:** MGNB-W-001.1, MGNB-W-001.2
**Preconditions:** setting off; a `flagged` item A; a local tab L1 and a second tab L2 in the same browser on A's chat, and a remote browser R over LAN access with a config-write credential; page-lifetime markers set.
**Steps:**
```yaml
- ui: {in: R, open: "Settings > Media generation", activate: {id: mgnb.settings.blur, within: mgen.settings.section}}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.card, item: $A, tab: L1, within_ms: 2000}
- ui: {activate: {id: mgnb.action.reveal, within: mgnb.surface.card, item: $A}, tab: L1}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.card, item: $A, tab: L2}
```
**Observed:** turning the setting on in R blurs A in L1 within 2 s with its marker intact (MGNB-W-001.1); revealing A in L1 leaves it blurred in L2 of the same browser (MGNB-W-001.2).

### flow:mgnb-android-phone-setting
**Criteria:** MGNB-A-001.1
**Preconditions:** link-pair with F the Android app; H's setting off, the phone's on; a job forwarded from the phone judged `flagged` on H; a desktop browser on H showing the same item through H's own UI.
**Steps:**
```yaml
- ui: {in: android_app, open: "the item's chat"}
- assertVisible: {id: mgnb.overlay.label, within: mgnb.surface.card, text: "${string:mgnb.overlay.flagged}"}
- ui: {in: desktop_browser_on_H, open: "Media gallery"}
- assertNotVisible: {id: mgnb.overlay.label, within: mgnb.surface.tile}
```
**Observed:** the app shows the item blurred while H's desktop browser shows it unblurred; swapping the settings (phone off, H on) swaps the outcome.

### flow:mgnb-android-reveal-lifetime
**Criteria:** MGNB-A-001.2, MGNB-A-001.3
**Preconditions:** as flow:mgnb-android-phone-setting; the item revealed in the app's chat card; app process ID recorded.
**Steps:**
```yaml
- device: {rotate: landscape}
- device: {rotate: portrait}
- device: {switchApp: "another app", wait_s: 10, back: true}
- device: {endRenderer: true, back: true}
- device: {forceStop: true, launch: true}
```
**Observed:** after both rotations, the item is still unblurred and offers `${string:mgnb.action.hide}`; after switching to another app for 10 s and back, still revealed; after the web renderer is ended while the app process lives (same process ID), still revealed when the UI is shown again (MGNB-A-001.2); after the app process is ended and the app opened again (new process ID), the item is blurred with `${string:mgnb.overlay.flagged}` (MGNB-A-001.3).

### flow:mgnb-android-settings
**Criteria:** MGNB-A-002.1, MGNB-A-002.2, MGNB-A-002.3
**Preconditions:** link-pair with F the Android app and H named `studio-pc`; the phone's setting on; H judging a backlog of 300 of the phone's forwarded items at 50 ms per frame; the phone's daemon process file and module access traced.
**Steps:**
```yaml
- ui: {in: android_app, open: "Settings > Media generation"}
- assertVisible: {id: mgnb.settings.blur, within: mgen.settings.section, text: "${string:mgnb.settings.blur}"}
- assertVisible: {id: mgnb.settings.blur_help, text: "${string:mgnb.settings.blur_help_forwarded} naming studio-pc"}
- assertVisible: {id: mgnb.settings.classifier_state, text: "${string:mgnb.settings.classifier_state_host} naming studio-pc with ${string:mgnb.state.checking}"}
- a11yTree: {snapshot: mgen.settings.section}
- link: {cut: true}
- assertVisible: {id: mgnb.settings.classifier_state, text: "${string:mgnb.state.unreachable} naming studio-pc", within_ms: 10000}
```
**Observed:** the section shows the blur switch and help, and no `${string:mgnb.settings.classifier_state}` line of a classifier on the phone; the phone daemon opens no classifier model file and loads no classifier module while H judges its items (MGNB-A-002.1); the state line names `studio-pc` with `${string:mgnb.state.checking}` and a whole-number count that falls, and the tree has no control acting on H's state or setting (MGNB-A-002.2); with the link cut it reads `${string:mgnb.state.unreachable}` naming `studio-pc` (MGNB-A-002.3). Vector `cs-008`, `cs-009`.
