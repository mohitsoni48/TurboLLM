# Checks · media generation · chat

How every criterion of `common.md`, `web.md` and `android.md` of media-generation/chat is observed. Each method names the criteria it proves, its preconditions, its steps and what is observed. Steps use the harness vocabulary below, select UI by test ID only (`test-ids.json`) and take text from the Strings tables of this spec and the parent (`${string:<key>}`), so the test author can bind them to any stack.

Pass rules for every method: a criterion passes only when every listed observation holds in one run; a timeout, a missing event or a harness error is a failure, never a skip. Timing values come from the Values tables (`value:<key>`), never from the method. Vector cases are run by `tools/check_specs.py` against `tools/reference/mgch_*.py`; a method that cites a vector case also observes the same outcome in the running app.

## Harness

Reused by name from the parent's validation (`specs/media-generation/validation/checks.md`, Harness): **comfy-stub**, **test-backend**, **comfy-install**, **chat-model**, **link-pair**, **contract client**, **chat turn**, **event log**, **net-capture**, **storage probe**, **browser driver**, **notification probe**, and the parent's restarts (real stop, hard kill). Fixtures: the parent's `input-4x4.png`, `output-with-metadata.png`, `output-second.png`, and this folder's `fixtures/` (written by `python3 -B tools/reference/mgch_fixtures.py`; `output-2s.mp4` is written at test time as `fixtures/manifest.json` describes).

Added for this feature:

- **model-script**: a tool-capable chat model fixture served through the engine's model router, whose replies are scripted per turn as an ordered list of text chunks and tool calls (`script: [{text: ...}, {call: generate_image, args: {...}}]`). It records every request it receives with arrival time: the messages, the tool definitions offered and any image bytes. A text chunk marked `hold: true` is streamed and then held, with the reply still open, until the test releases it, so a check can act while the model is writing text. A variant with tool calls disabled stands for a model without tool support. It runs as the loaded chat model, so the parent's swap unloads and reloads it like chat-model, and its load can be delayed the same way.
- **chat client**: the existing conversation message API as the web UI and the Android app call it, as a chosen credential (owner, remote-access credential with a grant): send with `output`, generation fields and a request key; read the conversation; list conversations; follow and reattach to the turn stream from a cursor; Stop; Regenerate; switch reply versions; edit and resend; Fork from here; delete a message or chat; answer a pending tool approval (allow once, deny, allow for this chat, always allow). It can drop the answer of a request after the daemon has processed it.
- **media probe**: the parent's media read, list and storage summary through the contract client, plus the storage probe's file list and the media store's item count, stored bytes and a log of every register, copy and delete call it receives.
- **log probe**: reads the daemon log lines written during a step.
- **telemetry capture**: the telemetry sink replaced by a local recorder of every payload sent, with telemetry consent on.
- **skill driver**: the existing skill routes as the owner calls them: list skills, create a skill with a given ID, import a skill from SKILL.md text, learn skills from a folder, save a skill from a conversation; and a seed step that writes a skill file straight into the skill library, standing for a skill that existed before this version.
- **Details route control**: a harness hook in the daemon under test that makes the next read of a part's Details route answer 500, answer 200 with a flat object of mode, prompt, seed and steps, or hold with no answer; used only by flow:mgch-details-failure. The contract client's `part_details` call reads that route as the web client does.
- **page marker**: a value set on the page at load and read later, so a reload or a blank page between two steps is seen; the browser driver also collects console errors between two steps.
- **countLoaders**: the browser driver's count of elements inside a scope that load a URL (image, picture source, video, audio, object, embed, frame, and any element with a background image URL).
- **settings driver**: sets Settings values through the existing settings routes (ComfyUI address, "Log prompts and responses", tool policies and the auto-allow setting, per-chat allowed tools).

## Feasibility in the shipped app

Checked at revision 7 and again at revision 13 (skills, fork, the Android chooser) against the code the criteria touch, so every check can fail for the reason it names:

- `turbollm/src/tools/tool-policy.ts`: the always-ask set holds only `run_python`; a chat override, a global policy ("Always Allow") and the auto-allow setting resolve in that order. `mgch_tool_policy` restates this rule and its contrast case `tp-007` keeps `run_python` asking, so adding the generate tools to the always-ask set fails `tp-002` to `tp-004`.
- `turbollm/web/src/screens/chat/ToolApprovalBar.tsx`: the approval bar shows the tool's friendly name and offers Allow for this chat and Always Allow beside allow and deny.
- `turbollm/src/chat/generation-core.ts`: a chat's `allowedTools` list filters the tool definitions sent to the model, and `autoAllowAll` is read per call; contract:mgch-tool-offer observes the definitions the model receives, not the settings.
- `turbollm/web/src/screens/ChatScreen.tsx` (the `/` and `@` picker near line 422, the send path near line 975) and `turbollm/web/src/lib/skill-mentions.ts`: a lone `/` already opens the skill picker, `/compact` is a composer command, a leading `/<skill-id>` turns that skill on and strips the token before sending, and `@<skill-id>` turns a skill on and stays in the text. With a skill `image` seeded, today's composer turns that skill on and sends "a red fox" to the model, so contract:mgch-forced-commands fails for MGCH-C-010.5 until the command takes precedence; today's `/` list holds only skills, so flow:mgch-command-suggestions fails for MGCH-C-011.4.
- `turbollm/src/agents/skills.ts` (`isValidSkillId`, `toSkillId`, `importSkillsFromFolder`), `turbollm/src/agents/agent-routes.ts` (`POST /api/v1/skills` with a given ID, `POST /api/v1/skills/import` deriving the ID from the name, `POST /api/v1/skills/learn-folder` deriving it from the folder or distilled name), `turbollm/src/agents/skill-jobs.ts` and `turbollm/src/chat/chat-routes.ts` (`save-skill`, deriving it from the distilled name): every path accepts `image` and `video` today, so contract:mgch-reserved-skill-ids fails on each until the store refuses them. `mgch_skill_store` restates `toSkillId`.
- `turbollm/src/chat/db.ts` (`forkConversation`) and `turbollm/src/chat/chat-routes.ts` (fork route near line 1123): Fork copies the shown branch only, shares attachments by reference (the attachment janitor keeps a file any message still references, which is the rule MGCH-C-082.4 observes for media), and is refused with `generation_in_flight` when the forked message is the conversation's running reply (`slotState(...).runningReplyId`). A forced reply or a paused tool reply that stays the running reply while its job runs is refused today, so flow:mgch-fork-unfinished fails for MGCH-C-082.5 and MGCH-C-082.6 until only text streaming refuses. Edit and resend (`branchEditedQuestion`) freezes the edited question and its tail and keeps earlier messages as the same rows; the edit and fork checks observe media item IDs and the media store's counts, which hold for either storage shape.
- `android/composeApp/src/androidMain/AndroidManifest.xml`: the activity declares orientation, screen size, UI mode and the other configuration changes, so no rotation case is needed.
- `android/composeApp/src/androidMain/kotlin/com/turbollm/app/DaemonWebView.kt`: Back goes back in the WebView's history when it can and otherwise finishes the activity, so flow:mgch-android-back fails if the open panel does not take a history entry the page closes on Back; `onShowFileChooser` launches `FileChooserParams.createIntent()`, a document picker limited by the input's `accept`, with no camera capture, which MGCH-A-002 now states.

Checked again at revision 18 for MGCH-C-008, MGCH-C-038.3 and .4, MGCH-C-039 and MGCH-C-090 to MGCH-C-095, so each new check can fail for the reason it names:

- `turbollm/src/chat/media/chat-media-routes.ts` (`GET .../parts/:partId/details`) answers a flat summary (`mode`, `prompt`, `seed`, `size` and the rest at the top level), while `turbollm/web/src/media/chat/generation-types.ts` (`PartDetails`) and `ResultDetails.tsx` read `{ job, media }` and dereference `details.job.mode` without a shape check: this is the Details crash. contract:mgch-details-shape runs that route and that client against each other with no fake between them, so it fails today on the daemon assertion and would fail on the client assertion if only the route were fixed differently; `turbollm/web/src/test/mgch-card-scene.ts` and `turbollm/src/chat/media/test/test-support/chat-media-rig.ts` each hold their own idea of the answer, which is why they never caught it, and neither may stand in for the other side in that check.
- `turbollm/web/src/media/chat/ResultDetails.tsx` uses a query with no error branch (`if (!details.data) return null`), so a failed read shows nothing and a malformed one throws while rendering: flow:mgch-details-failure fails today.
- `turbollm/web/src/media/chat/GenerationResult.tsx`: results use `max-h-96 max-w-full bg-panel-2 object-contain` with an aspect-ratio style, so a portrait result is boxed with panel-coloured bars and the height bound is 384 px, not `value:mgch.result.max_height_px`; measure:mgch-result-frame fails today on the pixel and height observations.
- `turbollm/web/src/screens/chat/MessageBubble.tsx`: the markdown renderer overrides links but not images, so `![x](media-items.abc)` becomes an image element that requests a relative URL: flow:mgch-markdown-image-sources fails today.
- `turbollm/src/tools/approval-gate.ts` and `turbollm/src/tools/execute-with-approval.ts`: the approval wait ends with `timeout` after `tools.chatApprovalWaitMinutes` (`turbollm/src/config/config-bounds.ts`, 0 to 1440, default 30; 1 is the smallest wait that runs out), and the existing no-answer result (`approvalTimeoutResult`) is what MGCH-C-090.2 observes. `turbollm/src/chat/media/generate-tools.ts` builds the tool definitions from `generateToolDefinition`, whose description does not carry the shown note today.
- `turbollm/src/chat/chat-turns.ts` tracks turns waiting on approval; the checks observe the stored message through the conversation read, so they hold for whatever storage shape the build uses.

## Methods

### contract:mgch-tool-offer
**Criteria:** MGCH-C-001.1, MGCH-C-001.4, MGCH-C-001.5, MGCH-C-001.6
**Preconditions:** model-script loaded with tool calls enabled; chat A with tool settings allowing tools and no per-chat list; chat B whose per-chat allowed tools list `generate_video` and `web_search` only; a remote-access credential whose grant lacks `media:generate` and one whose grant holds it; four availability configurations set in turn (ComfyUI address set and comfy-stub ready; no address and no link, `not_configured`; comfy-stub stopped, `stopped_startable`; silent address, `unreachable`).
**Steps:**
```yaml
- forEach: {configuration: [ready, not_configured, stopped_startable, unreachable]}
  do:
    - api: {call: chat_send, conversation: A, as: owner, body: {text: "hello", output: auto}}
- api: {call: chat_send, conversation: B, as: owner, body: {text: "hello"}}
- api: {call: chat_send, conversation: A, as: remote_without_media_generate, body: {text: "hello"}}
- api: {call: chat_send, conversation: A, as: remote_with_media_generate, body: {text: "hello"}}
- modelScript: {read: requests}
```
**Observed:** in every configuration of chat A the model's request lists `generate_image` and `generate_video`, each with `prompt` required and the fields `size`, `negative_prompt`, `seed`, `steps`, `workflow`, `input_image`, and `length_s` on `generate_video` only (MGCH-C-001.1, vector `mgch_tool_offer/to-001`); with no address set they are still listed (MGCH-C-001.6, `to-004`); chat B's request lists `generate_video` and not `generate_image` (MGCH-C-001.4, `to-002`); the credential without `media:generate` gets a request with neither tool while the other tools of the chat are still listed, and the credential with it gets both (MGCH-C-001.5, `to-003`). Negative: the model-script variant without tool calls receives no tool definitions (`to-007`).

### flow:mgch-tool-modes
**Criteria:** MGCH-C-001.2, MGCH-C-001.3
**Preconditions:** comfy-stub ready; chat A where the user attached `input-4x4.png` in an earlier message (reference `a1`); auto-allow on; model-script scripted for four turns: `generate_image {prompt: fox}`, `generate_image {prompt: fox, input_image: a1}`, `generate_video {prompt: waves, length_s: 4}`, `generate_video {prompt: waves, input_image: a1}`.
**Steps:**
```yaml
- forEach: {turn: [image_text, image_input, video_text, video_input]}
  do:
    - api: {call: chat_send, conversation: A, body: {text: "go"}}
    - waitForEvent: {job: $job, end: true}
    - api: {call: status, job: $job}
```
**Observed:** the four job records have modes `text_to_image`, `image_to_image`, `text_to_video`, `image_to_video` in that order (MGCH-C-001.2, MGCH-C-001.3, vectors `mgch_tool_call/tc-001` to `tc-004`); comfy-stub received the bytes of `input-4x4.png` as input for the two input jobs and no input for the others.

### flow:mgch-tool-approval
**Criteria:** MGCH-C-002.1, MGCH-C-002.2, MGCH-C-002.3
**Preconditions:** comfy-stub ready; no global policy, no chat override and auto-allow off for the generate tools; chat A with an attached image `a1`; model-script scripted to call `generate_video {prompt: "a slow pan across a misty harbour at dawn with fishing boats", input_image: a1}`, then on the next turn `generate_image {prompt: fox}`, and to write "ok" after any tool result.
**Steps:**
```yaml
- ui: {open: "chat A"}
- tapOn: {id: chat.composer.input}
- inputText: "animate it"
- tapOn: {id: chat.composer.send}
- assertVisible: {id: chat.tool_approval.bar}
- readText: {id: chat.tool_approval.bar, save: bar}
- api: {call: queue_snapshot, save: pending}
- wait: {seconds: 3}
- api: {call: queue_snapshot, save: still_pending}
- tapOn: {id: chat.tool_approval.allow_once}
- waitForEvent: {job: $job, end: true}
- inputText: "now a fox"
- tapOn: {id: chat.composer.send}
- tapOn: {id: chat.tool_approval.deny}
- modelScript: {read: last_request}
- api: {call: queue_snapshot, save: after_deny}
```
**Observed:** the bar shows the tool's friendly name and `${string:mgch.tool.approval_animate}` with the whole prompt, not cut (MGCH-C-002.1, vector `mgch_tool_call/tc-004`); `pending` and `still_pending` hold no job and comfy-stub received no request before Allow (MGCH-C-002.2, `mgch_tool_policy/tp-001`); after Deny, `after_deny` holds no new job, comfy-stub received nothing more, and the model's last request carries the existing denied tool result for that call (MGCH-C-002.3). Interruption: a reload of the page while the bar is shown brings the bar back and the queue still holds no job.

### flow:mgch-tool-approval-shortcuts
**Criteria:** MGCH-C-002.4, MGCH-C-002.5, MGCH-C-002.6
**Preconditions:** comfy-stub ready; nothing set for the generate tools; chats A, B and C; model-script calls `generate_image {prompt: fox}` or `generate_video {prompt: waves}` as each step needs.
**Steps:**
```yaml
- api: {call: chat_send, conversation: A, body: {text: "image"}}
- tapOn: {id: chat.tool_approval.allow_chat}
- api: {call: chat_send, conversation: A, body: {text: "image again"}}
- api: {call: chat_send, conversation: C, body: {text: "image in C"}}
- assertVisible: {id: chat.tool_approval.bar}
- tapOn: {id: chat.tool_approval.deny}
- api: {call: chat_send, conversation: A, body: {text: "video"}}
- tapOn: {id: chat.tool_approval.always_allow}
- api: {call: chat_send, conversation: B, body: {text: "video in B"}}
- settings: {set: {tools.autoAllowAll: true}, clear: {generate_image: chat_and_global}}
- api: {call: chat_send, conversation: B, body: {text: "image with auto-allow"}}
```
**Observed:** the second `generate_image` call in A submits its job with no approval bar shown (MGCH-C-002.4, vector `mgch_tool_policy/tp-002`), while the same call in C still asks (`tp-008`); after Always Allow on a `generate_video` call in A, the call in B submits with no bar (MGCH-C-002.5, `tp-003`); with auto-allow on, the `generate_image` call in B submits with no bar (MGCH-C-002.6, `tp-004`). Negative: with a global Deny for `generate_image` and auto-allow on, the call is denied without a bar and no job is created (`tp-005`). The browser driver records no approval bar in the three allowed cases.

### flow:mgch-tool-job-lifecycle
**Criteria:** MGCH-C-003.1, MGCH-C-003.2, MGCH-C-003.3
**Preconditions:** comfy-stub holds every render before its first step until released; one other job queued ahead, so the call's job stays queued; auto-allow on; model-script writes "Here:" then calls `generate_image {prompt: fox}`, then writes "Done." after the tool result.
**Steps:**
```yaml
- ui: {open: "chat A"}
- inputText: "draw a fox"
- tapOn: {id: chat.composer.send}
- waitForEvent: {job: $job, state: queued}
- assertVisible: {id: mgch.card, within: chat.message.assistant}
- api: {call: status, job: $job}
- stub: {release: all}
- waitForEvent: {job: $job, end: true}
- modelScript: {read: requests}
```
**Observed:** exactly one job was created for the call and its origin is the assistant message holding the call (MGCH-C-003.1); the card is visible in that message after "Here:" while the job is still `queued` (MGCH-C-003.2); the model received its second request only after the job's end event (arrival time later than the end), and no model request was in flight while the job ran (MGCH-C-003.3).

### contract:mgch-tool-result
**Criteria:** MGCH-C-003.4, MGCH-C-003.5, MGCH-C-003.6
**Preconditions:** comfy-stub ready; auto-allow on; three runs in which model-script calls `generate_image {prompt: fox}` with an empty seed: the render writes `output-with-metadata.png`; the render fails with message "out of memory"; the render is held at step 3 while the test cancels from the card.
**Steps:**
```yaml
- api: {call: chat_send, body: {text: "fox"}}
- waitForEvent: {job: $job, end: true}
- api: {call: status, job: $job, save: record}
- modelScript: {read: last_request, save: result}
```
**Observed:** done: the tool result has status `done`, the job ID, each media item ID with type, width and height, the resolved seed equal to `record`'s seed, steps, size and workflow, and says the user already sees the media (MGCH-C-003.4, vectors `mgch_tool_result/tr-001`, `tr-002`); failed: status `failed`, category `backend_failed` and the parent's reason including "out of memory" (MGCH-C-003.5, `tr-003`); cancelled: status `cancelled` naming the user, after which the model's next output appears in the same reply (MGCH-C-003.6, `tr-004`).

### contract:mgch-tool-shown-note
**Criteria:** MGCH-C-008.1, MGCH-C-008.2
**Preconditions:** comfy-stub ready, writing `output-with-metadata.png`; auto-allow on; chat A allowing tools; model-script calls `generate_image {prompt: fox}` on the first turn and writes "Here it is." after the tool result; a second run whose render fails with "out of memory".
**Steps:**
```yaml
- api: {call: chat_send, conversation: A, body: {text: "draw a fox"}}
- waitForEvent: {job: $job, end: true}
- modelScript: {read: requests, save: requests}
```
**Observed:** in the first request, the descriptions of `generate_image` and `generate_video` each contain `value:mgch.tool.shown_note` word for word (MGCH-C-008.1, vector `mgch_tool_offer/to-001`); in the request after the job ended, the tool result for the call carries `value:mgch.tool.shown_note` and marks its media as shown to the user (MGCH-C-008.2, `mgch_tool_result/tr-001`, `tr-002`). Negative: the failed run's tool result carries the category and reason and no shown mark (`tr-003`). The note is model-facing and the same in every locale: a run with the web UI in another locale offers the same text.

### inspect:mgch-log-privacy
**Criteria:** MGCH-C-003.7
**Procedure:** with "Log prompts and responses" off, model-script calls `generate_image {prompt: "zebra-7f3a quartz lantern", negative_prompt: "kiwi-91bd"}` and the job ends done; the log probe reads every daemon log line written during the turn. Repeated with the setting on.
**Observed:** with the setting off, no line contains "zebra-7f3a", "quartz lantern" or "kiwi-91bd", and the turn's line names the job ID created and the output choice; with the setting on, the prompt appears as the existing setting allows. Negative control: the forced send `/image zebra-7f3a` with the setting off also leaves no prompt text in the log.

### flow:mgch-tool-several-calls
**Criteria:** MGCH-C-004.1, MGCH-C-004.2, MGCH-C-004.4
**Preconditions:** comfy-stub renders each job in 10 steps of 100 ms; auto-allow on; queue empty; run one: model-script calls `generate_image {prompt: one}` then `generate_video {prompt: two}` in one reply and writes "both done" after the results; run two: model-script calls `generate_image` six times in one reply.
**Steps:**
```yaml
- api: {call: chat_send, body: {text: "two things"}}
- waitForEvent: {job: all, end: true}
- api: {call: conversation_read, save: reply}
- modelScript: {read: requests}
- api: {call: chat_send, body: {text: "six things"}}
- waitForEvent: {job: all, end: true}
```
**Observed:** run one creates two jobs accepted in call order, queued one then two, and the reply's generation parts are in that order (MGCH-C-004.1, vector `mgch_reply_parts/rp-002`); the model's next request arrives after the later of the two end events, never between them (MGCH-C-004.2); run two creates six jobs and six cards, and no tool result is a refusal (MGCH-C-004.4). Boundary: with the parent's queue filled to one below `value:mgen.queue.max_jobs`, the first call of the six is accepted and the rest are refused with `queue_full`, so the only limit seen is the parent's.

### contract:mgch-tool-refusals
**Criteria:** MGCH-C-005.1, MGCH-C-005.2
**Preconditions:** comfy-stub ready; auto-allow on; run one: model-script calls `generate_image {prompt: fox, steps: 0}`; run two: the queue is filled to `value:mgen.queue.max_jobs`, then model-script calls `generate_image {prompt: fox}`.
**Steps:**
```yaml
- api: {call: queue_snapshot, save: before}
- api: {call: chat_send, body: {text: "fox"}}
- modelScript: {read: last_request}
- api: {call: queue_snapshot, save: after}
- ui: {open: "the chat"}
- readText: {id: chat.tool_call.failed, save: shown}
```
**Observed:** run one: the tool result is `refused` with `invalid_input` naming steps and `${string:mgen.error.field_invalid}` for it, `after` equals `before` (MGCH-C-005.1, vector `mgch_tool_result/tr-006`); run two: the reply shows the tool call as failed with `${string:mgen.error.queue_full}`, the model received `queue_full` with the same reason, and no job was created (MGCH-C-005.2, `tr-008`). Boundary: `steps: 1` and `steps: 150` are accepted.

### contract:mgch-input-reference
**Criteria:** MGCH-C-006.1, MGCH-C-006.2, MGCH-C-006.3, MGCH-C-006.5
**Preconditions:** comfy-stub ready; auto-allow on; chat A with an attached image `a1` (`input-4x4.png`) and a generated image `g1` (`output-with-metadata.png`); chat B with a generated image `g2`; a generated video `v1` in A; chat F forked from A after `g1`.
**Steps:**
```yaml
- forEach: {reference: [a1, g1, g2, v1, deleted_g1_copy, "ref:none"]}
  do:
    - modelScript: {next: {call: generate_image, args: {prompt: "x", input_image: $reference}}}
    - api: {call: chat_send, conversation: A, body: {text: "use it"}}
- modelScript: {next: {call: generate_image, args: {prompt: "x", input_image: g1}}}
- api: {call: chat_send, conversation: F, body: {text: "use it in the fork"}}
```
**Observed:** `a1` and `g1` each submit a job whose input bytes at comfy-stub equal the attached or generated file (MGCH-C-006.1, MGCH-C-006.2, vectors `mgch_input_reference/ir-001`, `ir-002`); `g2` from chat B is refused `invalid_input` naming the input image and no job is created (MGCH-C-006.3, `ir-003`); in F, `g1` submits a job with the same input bytes (MGCH-C-006.5, `ir-004`). Negative: `v1`, a deleted item and a reference to nothing are each refused `invalid_input` naming the input image (`ir-005` to `ir-007`).

### contract:mgch-model-context
**Criteria:** MGCH-C-006.4
**Preconditions:** chat A; model-script calls `generate_image {prompt: "a red fox"}` and the job ends done with `output-with-metadata.png`; then the user sends "make it blue".
**Steps:**
```yaml
- api: {call: chat_send, body: {text: "a fox please"}}
- waitForEvent: {job: $job, end: true}
- api: {call: chat_send, body: {text: "make it blue"}}
- modelScript: {read: last_request}
```
**Observed:** the request's messages name the generated item by its reference with the mode `text_to_image` and the prompt "a red fox", and contain no image part and no bytes of `output-with-metadata.png` (searched as raw bytes and as base64).

### flow:mgch-stop-tool-generation
**Criteria:** MGCH-C-007.1, MGCH-C-007.2
**Preconditions:** comfy-stub renders 60 steps at 200 ms; auto-allow on; model-script calls `generate_image {prompt: fox}` and would write "after" on any tool result.
**Steps:**
```yaml
- ui: {open: "the chat"}
- inputText: "fox"
- tapOn: {id: chat.composer.send}
- waitForEvent: {job: $job, step: 5}
- tapOn: {id: chat.composer.stop}
- waitForEvent: {job: $job, end: true}
- wait: {seconds: 5}
- modelScript: {read: requests}
```
**Observed:** the job ends `cancelled` and the card shows `${string:mgen.state.cancelled}` (MGCH-C-007.1); model-script received no further request for the reply and the reply holds no text after the card (MGCH-C-007.2). Concurrent: Stop pressed while the job is still queued behind another job cancels only this reply's job; the other job runs on.

### contract:mgch-forced-commands
**Criteria:** MGCH-C-010.1, MGCH-C-010.2, MGCH-C-010.3, MGCH-C-010.4, MGCH-C-010.5
**Preconditions:** comfy-stub ready; model-script loaded and recording; at first no skill with ID `image` or `video`; chat D with no skill turned on. The `skills:` step then seeds skill `image` (instructions "Describe images in detail.") and creates skill `wan` through the skill driver.
**Steps:**
```yaml
- api: {call: chat_send, body: {text: "/image a red fox"}}
- api: {call: chat_send, body: {text: "/video a red fox", images: [input-4x4.png]}}
- api: {call: chat_send, body: {text: "please /image a fox"}}
- api: {call: conversation_read, save: chat}
- modelScript: {read: requests}
- skills: {seed: image, create: [wan]}
- ui: {open: "chat D"}
- tapOn: {id: chat.composer.input}
- inputText: "/image a red fox"
- tapOn: {id: chat.composer.send}
- waitForEvent: {job: $skill_job, state: queued}
- api: {call: conversation_read, conversation: D, save: chat_d}
- inputText: "/wan a short clip"
- tapOn: {id: chat.composer.send}
- api: {call: conversation_read, conversation: D, save: chat_d_after}
- modelScript: {read: requests}
```
**Observed:** the first send submits a `text_to_image` job with prompt "a red fox" (MGCH-C-010.1, vector `mgch_send_route/sr-001`); the second an `image_to_video` job whose input bytes are `input-4x4.png` (MGCH-C-010.2, `sr-002`); the stored user message reads `/image a red fox` exactly, and its reply holds exactly one generation part and no text part (MGCH-C-010.3); model-script received no request for the first two sends and one request for the third, whose last user text is "please /image a fox" (MGCH-C-010.4, `sr-003`). The same sends through the web UI composer give the same records. After the `skills:` step, with skill `image` existing, the composer send submits a `text_to_image` job with prompt "a red fox", the stored user message reads `/image a red fox`, model-script receives no request for it, and `chat_d` shows no skill turned on and the skill's instructions in no request (MGCH-C-010.5, vectors `mgch_leading_token/lt-001`, `lt-002`); the same text sent through the chat client gives the same job and no skill. Contrast: `/wan a short clip` still turns skill `wan` on and the model receives "a short clip" (`lt-004`), so the check fails if the composer stops handling skills altogether; `/imagine a fox` is plain text for the model (`lt-006`).

### flow:mgch-command-suggestions
**Criteria:** MGCH-C-011.1, MGCH-C-011.2, MGCH-C-011.3, MGCH-C-011.4
**Preconditions:** web UI chat screen with an empty composer; at first no skill exists. The `skills:` step then creates skills `code-review` and `wan` and seeds skill `video` through the skill driver.
**Steps:**
```yaml
- tapOn: {id: chat.composer.input}
- inputText: "/"
- assertVisible: {id: chat.composer.suggestion.image, within: chat.composer.suggestions}
- assertVisible: {id: chat.composer.suggestion.video, within: chat.composer.suggestions}
- tapOn: {id: chat.composer.suggestion.image}
- readText: {id: chat.composer.input, save: inserted}
- clearText: {id: chat.composer.input}
- inputText: "/image"
- tapOn: {id: chat.composer.send}
- assertVisible: {id: chat.composer.notice}
- clearText: {id: chat.composer.input}
- attach: {id: chat.composer.attach, files: [input-4x4.png, input-second.png]}
- inputText: "/image a fox"
- tapOn: {id: chat.composer.send}
- assertVisible: {id: chat.composer.notice}
- skills: {seed: video, create: [code-review, wan]}
- clearText: {id: chat.composer.input}
- inputText: "/"
- readText: {id: chat.composer.suggestions, save: slash_entries}
```
**Observed:** the list shows `${string:mgch.command.image}` with `${string:mgch.command.image_hint}` and `${string:mgch.command.video}` with `${string:mgch.command.video_hint}`, and choosing the first leaves `/image ` in the composer (MGCH-C-011.1); `/image` alone sends no request (net-capture shows no chat send) and the notice reads `${string:mgch.command.needs_prompt}` with `/image` (MGCH-C-011.2, vector `mgch_composer_check/cc-001`); with two images it sends nothing and the notice reads `${string:mgch.input.one_image}` (MGCH-C-011.3, `cc-003`). Boundary: one attached image sends (`cc-004`); `/imagine a fox` is sent as text (`cc-007`). After the `skills:` step, `slash_entries` reads `/image`, `/video`, `/code-review`, `/wan` in that order, the two commands with their hints and above every skill, and no entry for the skill `video` (MGCH-C-011.4, vector `mgch_slash_list/sl-001`); the commands are at the top again after the list is closed and reopened.

### contract:mgch-reserved-skill-ids
**Criteria:** MGCH-C-018.1, MGCH-C-018.2
**Preconditions:** the skill library holds skills `code-review` and `wan`; a folder `skills-in/` holding `image/SKILL.md` and `notes/SKILL.md`; a chat whose model-script, asked to save a skill, distils one named "Video".
**Steps:**
```yaml
- skills: {list: true, save: before}
- skills: {create: {skill_id: image, name: "Image", instructions: "Describe images."}, save: create_answer}
- skills: {import: {text: "---\nname: Video\ndescription: d\n---\nAnimate things."}, save: import_answer}
- skills: {import: {text: "---\nname: \"  VIDEO!! \"\ndescription: d\n---\nAnimate things."}, save: import_derived}
- skills: {create: {skill_id: image-tools, name: "Image tools", instructions: "Crop images."}, save: boundary_create}
- skills: {import: {text: "---\nname: Videos\ndescription: d\n---\nList videos."}, save: boundary_import}
- skills: {learn_folder: skills-in/, save: folder_task}
- skills: {save_from_conversation: true, save: chat_task}
- skills: {list: true, save: after}
- storageProbe: {list: skill_library}
```
**Observed:** `create_answer` is a refusal whose message is `${string:mgch.skill.reserved_id}` with `image`, and the skill list and the skill library's files are unchanged by it (MGCH-C-018.1, vector `mgch_skill_store/ss-001`); `import_answer` and `import_derived` are each refused with `${string:mgch.skill.reserved_id}` with `video`, and no `video` skill or file is stored (MGCH-C-018.2, `ss-002`, `ss-003`); the folder import stores `notes` and not `image`, and its task result names `image` with `${string:mgch.skill.reserved_id}`; the skill saved from the chat is not stored and its task result names `video` with the same string. `after` equals `before` plus `image-tools`, `videos` and `notes` only. Boundary: `image-tools` and `videos` are stored (`ss-005`, `ss-006`). Negative: a create with ID `video` is refused the same way (`ss-004`). Concurrent: two creates with ID `image` sent at once are both refused and store nothing.

### flow:mgch-reserved-skill-mention
**Criteria:** MGCH-C-018.3
**Preconditions:** comfy-stub ready; model-script loaded and recording; skill `image` seeded through the skill driver with instructions "Describe images in detail.", standing for a skill made before this version; chat E with no skill turned on and an empty composer.
**Steps:**
```yaml
- skills: {list: true, save: listed}
- ui: {open: "chat E"}
- tapOn: {id: chat.composer.input}
- inputText: "@"
- assertVisible: {id: chat.composer.suggestion.skill, text: "@image", within: chat.composer.suggestions}
- tapOn: {id: chat.composer.suggestion.skill, text: "@image"}
- inputText: "describe this photo"
- tapOn: {id: chat.composer.send}
- waitForText: {id: chat.reply.text, text: "*"}
- api: {call: conversation_read, conversation: E, save: chat_e}
- modelScript: {read: requests}
```
**Observed:** `listed` holds skill `image` unchanged (kept and listed); the `@` list offers `@image`; after choosing it and sending, `chat_e` shows skill `image` turned on, the stored user message reads `@image describe this photo`, and model-script's request carries the skill's instructions "Describe images in detail." (MGCH-C-018.3, vector `mgch_leading_token/lt-003`). Negative: typing `/` in an empty composer offers no `/image` skill entry, only the `/image` command (`mgch_slash_list/sl-003`).

### flow:mgch-panel-open-close
**Criteria:** MGCH-C-012.1, MGCH-C-012.2
**Preconditions:** comfy-stub ready; chat screen with "a lighthouse at night" typed in the composer.
**Steps:**
```yaml
- tapOn: {id: mgch.panel.open}
- assertVisible: {id: mgch.panel}
- assertVisible: {id: mgch.panel.mode_image, selected: true}
- readText: {id: mgch.panel.prompt, save: prompt}
- tapOn: {id: mgch.panel.close}
- assertNotVisible: {id: mgch.panel}
- readText: {id: chat.composer.input, save: composer}
```
**Observed:** the control's name is `${string:mgch.panel.open}`; the panel opens with `${string:mgch.panel.mode_image}` selected and `${string:mgch.panel.mode_video}` not, and the prompt reads "a lighthouse at night" (MGCH-C-012.1); after `${string:mgch.panel.close}` the composer still reads "a lighthouse at night" (MGCH-C-012.2). Negative: an edit to the panel's prompt before closing does not change the composer's text.

### flow:mgch-panel-basic-fields
**Criteria:** MGCH-C-013.1, MGCH-C-013.2, MGCH-C-013.3, MGCH-C-013.4
**Preconditions:** comfy-stub ready; the workflows of media-generation/workflows' fixture set, with the default video workflow's default length known as `L`; composer with `input-4x4.png` attached and "fox" typed.
**Steps:**
```yaml
- tapOn: {id: mgch.panel.open}
- assertVisible: {id: mgch.panel.input_image, within: mgch.panel}
- assertNotVisible: {id: mgch.panel.length}
- tapOn: {id: mgch.panel.generate}
- waitForEvent: {job: first, state: queued}
- tapOn: {id: mgch.panel.open}
- tapOn: {id: mgch.panel.input_remove}
- tapOn: {id: mgch.panel.generate}
- waitForEvent: {job: second, state: queued}
- tapOn: {id: mgch.panel.open}
- tapOn: {id: mgch.panel.mode_video}
- readText: {id: mgch.panel.length, save: length}
```
**Observed:** in Image mode `${string:mgch.panel.prompt}`, `${string:mgch.panel.size}` (its choices are the workflow's size presets) and `${string:mgch.panel.input_image}` are shown and no length (MGCH-C-013.1, vector `mgch_panel_check/pc-001`); the composer's attached image is pre-selected as input (MGCH-C-013.4); the first job is `image_to_image` with input bytes `input-4x4.png`, and after `${string:mgch.panel.input_remove}` the second is `text_to_image` with no input (MGCH-C-013.3); in Video mode `${string:mgch.panel.length}` appears and reads `L` (MGCH-C-013.2, `pc-002`).

### flow:mgch-panel-advanced
**Criteria:** MGCH-C-014.1, MGCH-C-014.2, MGCH-C-014.3, MGCH-C-014.4
**Preconditions:** comfy-stub ready; two image workflows: W1 maps seed, steps and negative prompt; W2 maps seed and steps only.
**Steps:**
```yaml
- tapOn: {id: mgch.panel.open}
- assertNotVisible: {id: mgch.panel.seed}
- tapOn: {id: mgch.panel.advanced}
- assertVisible: {id: mgch.panel.seed}
- assertVisible: {id: mgch.panel.steps}
- assertVisible: {id: mgch.panel.negative_prompt}
- assertVisible: {id: mgch.panel.workflow}
- selectOption: {id: mgch.panel.workflow, option: W2}
- assertDisabled: {id: mgch.panel.negative_prompt}
- inputText: {id: mgch.panel.prompt, text: "fox"}
- inputText: {id: mgch.panel.seed, text: "42"}
- tapOn: {id: mgch.panel.generate}
- waitForEvent: {job: $job, state: queued}
- api: {call: status, job: $job}
```
**Observed:** on opening, `${string:mgch.panel.advanced}` is collapsed and none of its fields is shown (MGCH-C-014.1, vector `mgch_panel_check/pc-001`); expanded, it shows `${string:mgch.panel.seed}`, `${string:mgch.panel.steps}`, `${string:mgch.panel.negative_prompt}` and `${string:mgch.panel.workflow}`, the empty seed showing `${string:mgch.panel.seed_random}` (MGCH-C-014.2, `pc-003`); with W2 the negative prompt is disabled with `${string:mgch.panel.field_unused}` (MGCH-C-014.3, `pc-004`); the job's requested seed is 42 (MGCH-C-014.4). Negative: with W1 the negative prompt is enabled.

### flow:mgch-panel-validation
**Criteria:** MGCH-C-015.1, MGCH-C-015.2, MGCH-C-015.3
**Preconditions:** comfy-stub ready; panel open; for the third case the input image chosen is `fixtures/input-gif-named.png` of the parent (a GIF under a PNG name, refused by the parent's checks), so the refusal comes from the API, not the panel.
**Steps:**
```yaml
- clearText: {id: mgch.panel.prompt}
- assertDisabled: {id: mgch.panel.generate}
- inputText: {id: mgch.panel.prompt, text: "fox"}
- tapOn: {id: mgch.panel.advanced}
- inputText: {id: mgch.panel.steps, text: "0"}
- tapOn: {id: mgch.panel.generate}
- assertVisible: {id: mgch.panel.field_error, within: mgch.panel.steps}
- inputText: {id: mgch.panel.steps, text: "20"}
- inputText: {id: mgch.panel.seed, text: "7"}
- choose: {id: mgch.panel.input_add, file: input-gif-named.png}
- tapOn: {id: mgch.panel.generate}
- assertVisible: {id: mgch.panel.field_error, within: mgch.panel.input_image}
```
**Observed:** with an empty prompt Generate is disabled (MGCH-C-015.1, vector `mgch_panel_check/pc-005`); steps 0 shows `${string:mgen.error.field_invalid}` on steps and net-capture shows no send (MGCH-C-015.2, `pc-007`); the API's `invalid_input` naming the input image is shown on the input image field, the panel stays open, and prompt "fox", steps 20 and seed 7 are unchanged (MGCH-C-015.3). Boundary: steps 1 and 150 send (`pc-008`), 151 does not (`pc-009`).

### flow:mgch-generate-once
**Criteria:** MGCH-C-016.1
**Preconditions:** comfy-stub ready; panel open with prompt "fox"; the chat send answer is delayed 1 s by the harness.
**Steps:**
```yaml
- doubleTap: {id: mgch.panel.generate, intervalMs: 50}
- waitForEvent: {job: all, state: queued}
- api: {call: conversation_read, save: chat}
```
**Observed:** net-capture shows at most two sends carrying the same request key; exactly one job was created and the conversation gained one user message and one assistant reply; Generate was disabled from the first activation until the answer.

### contract:mgch-forced-send-request-key
**Criteria:** MGCH-C-016.2
**Preconditions:** comfy-stub ready; the chat client drops the answer of the first send after the daemon processed it.
**Steps:**
```yaml
- api: {call: chat_send, body: {text: "/image fox", request_key: k1}, dropAnswer: true}
- api: {call: chat_send, body: {text: "/image fox", request_key: k1}, save: second}
- api: {call: conversation_read, save: chat}
```
**Observed:** `second` returns the same user message ID, reply ID and job ID as the first processing; the conversation holds one user message and one reply, and the queue holds one job. Concurrent: two sends with key k2 in parallel also produce one job. Negative: a send with a new key k3 creates a second job.

### flow:mgch-use-as-input
**Criteria:** MGCH-C-017.1
**Preconditions:** a chat with a done image result `g1` of prompt "a red fox".
**Steps:**
```yaml
- tapOn: {id: mgch.result.use_as_input}
- assertVisible: {id: mgch.panel}
- readText: {id: mgch.panel.prompt, save: prompt}
- assertVisible: {id: mgch.panel.input_image}
```
**Observed:** the panel opens with `g1` as its input image (its preview's media item ID is `g1`) and the prompt reads "a red fox"; Generate submits an `image_to_image` job whose input bytes equal `g1`'s file.

### contract:mgch-output-choice
**Criteria:** MGCH-C-020.1, MGCH-C-020.2, MGCH-C-020.3
**Preconditions:** comfy-stub ready; model-script recording.
**Steps:**
```yaml
- api: {call: chat_send, body: {text: "hello"}}
- api: {call: chat_send, body: {text: "waves", output: video}}
- api: {call: chat_send, body: {text: "fox", output: image, seed: 7, steps: 20}}
- api: {call: status, job: all}
- modelScript: {read: requests}
```
**Observed:** the first send is answered by the model (one request recorded) (MGCH-C-020.1, vector `mgch_send_route/sr-004`); the second submits a `text_to_video` job with prompt "waves" and the model receives no request (MGCH-C-020.2, `sr-005`); the third submits a job with requested seed 7 and steps 20 (MGCH-C-020.3). The same three sends from the Android app's view and from a remote browser give the same records.

### inspect:mgch-telemetry-payloads
**Criteria:** MGCH-C-020.4
**Procedure:** telemetry capture on; one forced send `/image zebra-7f3a quartz` and one tool call `generate_image {prompt: "kiwi-91bd lantern", negative_prompt: "mango-44c1", seed: 31337}`, both ending done; then every captured payload is searched.
**Observed:** no payload contains "zebra-7f3a", "quartz", "kiwi-91bd", "lantern", "mango-44c1" or "31337", nor any tool argument name with its value; the payloads sent during the turns are of the kinds the existing telemetry already sends.

### contract:mgch-reply-parts
**Criteria:** MGCH-C-021.1, MGCH-C-021.2, MGCH-C-021.3
**Preconditions:** comfy-stub: the image job writes `output-wide-16x9.png`; the video job writes `output-2s.mp4`; a third render is held at step 4; auto-allow on; model-script writes "Here you go.", calls `generate_image`, then writes "Want another?".
**Steps:**
```yaml
- api: {call: chat_send, body: {text: "fox"}}
- waitForEvent: {job: $job, end: true}
- api: {call: conversation_read, save: image_reply}
- api: {call: chat_send, body: {text: "waves", output: video}}
- waitForEvent: {job: $video, end: true}
- api: {call: conversation_read, save: video_reply}
- api: {call: chat_send, body: {text: "held", output: image}}
- waitForEvent: {job: $held, step: 4}
- api: {call: conversation_read, save: running}
```
**Observed:** `image_reply`'s parts are text "Here you go.", image, text "Want another?" in that order (MGCH-C-021.1, vector `mgch_reply_parts/rp-001`); the image part carries its media item ID, media type `image`, width 16 and height 9, and the video part also carries duration 2 s (MGCH-C-021.2); `running` holds the generation part with the held job's ID and state `rendering` (MGCH-C-021.3).

### contract:mgch-turn-stream
**Criteria:** MGCH-C-022.1, MGCH-C-022.2
**Preconditions:** comfy-stub renders 20 steps at 200 ms; a chat client following the turn stream from its start, and a second client that attaches at step 8.
**Steps:**
```yaml
- events: {subscribe: turn1, stream: turn}
- api: {call: chat_send, body: {text: "fox", output: image}}
- waitForEvent: {job: $job, step: 8}
- events: {subscribe: turn2, stream: turn, reattach: true}
- waitForEvent: {job: $job, end: true}
```
**Observed:** turn1 received a part-added event naming the job ID before any job-progress event, then progress events and one part-done event, with increasing sequence numbers (MGCH-C-022.1); turn2's first events are the parts so far, including the generation part at stage rendering and a step of at least 8, before any later live event, and its later sequence numbers continue turn1's without gaps (MGCH-C-022.2).

### contract:mgch-forced-refusals
**Criteria:** MGCH-C-023.1, MGCH-C-023.2
**Preconditions:** comfy-stub ready; a remote-access credential whose grant lacks `media:generate`.
**Steps:**
```yaml
- api: {call: conversation_read, save: before}
- api: {call: chat_send, as: remote_without_media_generate, body: {text: "fox", output: image}}
- api: {call: chat_send, as: owner, body: {text: "", output: image}}
- api: {call: conversation_read, save: after}
```
**Observed:** the first send is refused with `permission_denied` and `${string:mgen.error.permission_denied}` (MGCH-C-023.1, vector `mgch_send_route/sr-006`); the second with `invalid_input` naming prompt (MGCH-C-023.2, `sr-007`); `after` equals `before` and the queue holds no job. Boundary: a forced send with two images is refused `invalid_input` naming the input image and stores nothing (`sr-009`).

### flow:mgch-card-stages
**Criteria:** MGCH-C-030.1, MGCH-C-030.2, MGCH-C-030.3
**Preconditions:** model-script loaded, so the parent swaps it out; comfy-stub holds renders until released; the model's reload is delayed 10 s; three forced jobs one, two, three from chats the user can see, three in the open chat.
**Steps:**
```yaml
- readText: {id: mgch.card.stage, within: mgch.card, save: queued_two}
- stub: {release: one}
- waitForEvent: {job: one, end: true}
- readText: {id: mgch.card.stage, within: mgch.card, save: queued_one}
- stub: {release: two}
- waitForEvent: {job: three, state: rendering, step: 5}
- readText: {id: mgch.card.stage, within: mgch.card, save: rendering}
- stub: {release: three}
- waitForEvent: {job: three, end: true}
- assertVisible: {id: mgch.result.image, within: mgch.card}
- wait: {until: "the model is loaded again"}
```
**Observed:** three's card reads `${string:mgen.stage.queued}` with 2 ahead, then 1 ahead once one ends (MGCH-C-030.1, vectors `mgch_card_view/cv-001`, `cv-002`); while rendering it reads `${string:mgen.stage.rendering}` with step 5 and the total (MGCH-C-030.2, `cv-003`); the result is shown within one event of three's end while the queue phase is still `reloading`, and the card's text never matched `${string:mgen.stage.reloading}` during the whole run (the browser driver samples it every 100 ms) (MGCH-C-030.3, `cv-004`). The card's title is `${string:mgch.card.title_image}` and its prompt is shown throughout.

### flow:mgch-card-percent
**Criteria:** MGCH-C-031.1, MGCH-C-031.2, MGCH-C-031.3, MGCH-C-031.4
**Preconditions:** comfy-stub scripted so the parent's percent reads 42.7, then 99.9, in two runs; a third run with two sampling passes of 10 steps each where the second pass's first step reports a lower raw progress than the first pass's last.
**Steps:**
```yaml
- waitForEvent: {job: $job, percent: 42.7}
- readText: {id: mgch.card.percent, save: shown}
- a11yTree: {snapshot: mgch.card.progress}
- api: {call: status, job: $job, save: parent}
```
**Observed:** the card shows `${string:mgch.card.percent}` with 42 in the browser locale's format, and the progress bar's value is 42, with no decimal part (MGCH-C-031.3, vector `mgch_card_percent/cp-001`); with 99.9 it shows 99, never 100 (MGCH-C-031.4, `cp-002`); at every sample the card's number equals the parent's status read percent rounded down (MGCH-C-031.1, `cp-004`); across the second pass the sequence of shown numbers never decreases (MGCH-C-031.2, `cp-003`, `cp-006`).

### flow:mgch-card-previews
**Criteria:** MGCH-C-032.1, MGCH-C-032.2, MGCH-C-032.3
**Preconditions:** comfy-stub renders 20 steps at 300 ms and sends a distinct preview frame (frame N is a solid colour encoding N) every 2 steps.
**Steps:**
```yaml
- waitForEvent: {job: $job, preview: 1}
- assertVisible: {id: mgch.card.preview, within: mgch.card}
- waitForEvent: {job: $job, preview: 3}
- countVisible: {id: mgch.card.preview, within: mgch.card, save: previews}
- waitForEvent: {job: $job, end: true}
- assertNotVisible: {id: mgch.card.preview}
- assertVisible: {id: mgch.result.image}
```
**Observed:** a preview appears while rendering, with alt text `${string:mgch.card.preview_alt}` (MGCH-C-032.1); after frame 3 arrives the shown preview's pixels are frame 3's and `previews` is 1 at every sample (MGCH-C-032.2); after the end the card shows the result and no preview (MGCH-C-032.3).

### flow:mgch-card-cancel
**Criteria:** MGCH-C-033.1, MGCH-C-033.2, MGCH-C-033.3, MGCH-C-033.4
**Preconditions:** comfy-stub; four runs: a job queued behind a held job; a job rendering at step 10 of 60 with previews; a job rendering where Cancel is double-activated within 50 ms; a job whose last step and save complete within 20 ms of the Cancel press (the stub finishes saving as the interrupt arrives).
**Steps:**
```yaml
- tapOn: {id: mgch.card.cancel}
- waitForEvent: {job: $job, end: true}
- readText: {id: mgch.card.stage, within: mgch.card, save: end_text}
```
**Observed:** queued: the job ends `cancelled`, the card shows `${string:mgen.state.cancelled}` and Cancel is gone (MGCH-C-033.1, vector `mgch_card_view/cv-005`); rendering: the job ends `cancelled` and the card holds no preview and no result image (MGCH-C-033.2); double: net-capture shows one cancel request while the first is unanswered, the card shows the cancelled state once and the event log has one end event (MGCH-C-033.3); race: the job ends `done` and the card shows the result, not cancelled (MGCH-C-033.4).

### flow:mgch-card-retry
**Criteria:** MGCH-C-034.1, MGCH-C-034.2, MGCH-C-034.3, MGCH-C-034.4
**Preconditions:** comfy-stub fails the first render with "out of memory" and renders later ones; run one is a forced job `fox` with seed 42 and steps 20; run two is a tool-triggered job whose reply has ended with model text after the card.
**Steps:**
```yaml
- waitForEvent: {job: $job, end: true}
- api: {call: status, job: $job, save: failed}
- tapOn: {id: mgch.card.retry}
- waitForEvent: {job: $retried, state: queued}
- api: {call: status, job: $retried, save: retried}
- api: {call: conversation_read, save: chat}
- waitForEvent: {job: $retried, end: true}
- modelScript: {read: requests}
```
**Observed:** the new job's requested fields and input equal `failed`'s (mode, prompt, seed 42, steps 20, workflow) and its origin is the same message (MGCH-C-034.1, vector `mgch_resubmit/rs-001`); the same generation part now names the new job, shows its progress and the reply holds the same number of parts as before (MGCH-C-034.2); in run two, model-script receives no request after Retry and the reply gains no text (MGCH-C-034.3, `rs-002`); Retry is absent on a done card and on a rendering card (MGCH-C-034.4, `cv-003`, `cv-004`). Negative: Retry on a cancelled and on an interrupted card is offered (`cv-005`, `cv-007`).

### flow:mgch-card-failures
**Criteria:** MGCH-C-035.1, MGCH-C-035.2
**Preconditions:** run one: comfy-stub fails the render with message "CUDA out of memory"; run two: a job rendering at step 10 when the daemon is hard-killed and restarted.
**Steps:**
```yaml
- waitForEvent: {job: $job, end: true}
- readText: {id: mgch.card.stage, within: mgch.card, save: text}
```
**Observed:** run one: the card reads `${string:mgen.state.failed}` whose reason contains "CUDA out of memory" (MGCH-C-035.1, vector `mgch_card_view/cv-006`); run two: after the restart the card reads `${string:mgen.state.interrupted}` and shows Retry (MGCH-C-035.2, `cv-007`).

### flow:mgch-card-reopen
**Criteria:** MGCH-C-036.1, MGCH-C-036.2
**Preconditions:** comfy-stub renders 40 steps at 500 ms; the event stream's first event after a resubscribe is delayed 5 s by the harness, so a card that waits for an event is caught.
**Steps:**
```yaml
- waitForEvent: {job: $job, step: 10}
- ui: {reload: page}
- readText: {id: mgch.card.stage, within: mgch.card, withinMs: 1000, save: after_reload}
- ui: {open: "another chat"}
- waitForEvent: {job: $job, end: true}
- ui: {open: "the first chat"}
- assertVisible: {id: mgch.result.image, withinMs: 1000}
```
**Observed:** within 1 s of the reload, before any new event, the card reads `${string:mgen.stage.rendering}` with the step of the parent's status read at that moment (MGCH-C-036.1); a job that ended while another chat was open shows its result at once when the chat is reopened (MGCH-C-036.2). The same holds on the Android app view after the app is closed and reopened.

### flow:mgch-inline-results
**Criteria:** MGCH-C-037.1, MGCH-C-037.2, MGCH-C-037.3, MGCH-C-037.4
**Preconditions:** four forced jobs: an image job writing `output-wide-16x9.png` with prompt "a wide field"; a video job writing `output-2s.mp4` with prompt "waves"; an image job whose workflow writes `output-with-metadata.png` and `output-second.png`; a done image job whose media item is then deleted through the parent's media delete.
**Steps:**
```yaml
- assertVisible: {id: mgch.result.image, within: chat.message.assistant}
- measure: {id: mgch.result.image, save: box}
- assertVisible: {id: mgch.result.video}
- wait: {seconds: 3}
- readMedia: {id: mgch.result.video, save: video_state}
- countVisible: {id: mgch.result.image, within: chat.message.assistant, save: two}
- assertVisible: {id: mgch.result.deleted}
```
**Observed:** the image is shown inline with box width over height 16/9 within one pixel, and alt text `${string:mgch.result.image_alt}` with "a wide field" (MGCH-C-037.1); the video has play controls, label `${string:mgch.result.video_label}`, is paused with current time 0 after 3 s and shows the red first frame (MGCH-C-037.2); the two-output job shows two images in its reply (MGCH-C-037.3, vector `mgch_reply_parts/rp-003`); the deleted item's place reads `${string:mgen.media.deleted}` (MGCH-C-037.4).

### flow:mgch-result-details
**Criteria:** MGCH-C-038.1, MGCH-C-038.2
**Preconditions:** a done forced image job submitted with an empty seed on a workflow that ignores the negative prompt, with negative prompt "blurry".
**Steps:**
```yaml
- tapOn: {id: mgch.result.details}
- assertVisible: {id: mgch.result.details_panel}
- api: {call: status, job: $job, save: record}
- readText: {id: mgch.result.details_panel, save: details}
```
**Observed:** Details shows the seed equal to `record`'s resolved seed (MGCH-C-038.1); it lists the workflow name and version and "negative prompt" among the ignored fields, as in `record` (MGCH-C-038.2); it also shows mode, prompt, negative prompt, resolved size and steps.

### contract:mgch-details-shape
**Criteria:** MGCH-C-038.3, MGCH-C-038.4
**Why this is a contract check:** the Details crash shipped because the daemon route and the web client were each tested against their own fake of the other. This method runs the real daemon route and the real web client against each other, with nothing between them: no route stub, no request interception, no recorded or hand-written answer. It is one check over the shared shape, so it fails when either side moves.
**Preconditions:** the real daemon built from the candidate, with test-backend (or comfy-stub) as the only fake, standing for ComfyUI behind the parent's contract surface; the desktop browser loading the web UI served by that daemon; net-capture on the browser, recording each request and the exact body the daemon returned; two done forced jobs in chat D: image job `ji` (prompt "a red fox", negative prompt "blurry", empty seed, steps 20, size 1216 by 832, workflow ignoring the negative prompt, writing `output-landscape-1216x832.png`) and video job `jv` (prompt "waves", length 2 s, writing `output-2s.mp4`).
**Steps:**
```yaml
- api: {call: status, job: $ji, save: record_i}
- api: {call: status, job: $jv, save: record_v}
- api: {call: media_read, item: $ji_media, save: media_i}
- api: {call: media_read, item: $jv_media, save: media_v}
- api: {call: part_details, conversation: D, part: $ji_part, save: answer_i}
- api: {call: part_details, conversation: D, part: $jv_part, save: answer_v}
- ui: {open: "chat D"}
- browser: {consoleErrors: start}
- tapOn: {id: mgch.result.details, within: mgch.card, index: 0}
- assertVisible: {id: mgch.result.details_panel, within: mgch.card, index: 0}
- readText: {id: mgch.result.details_panel, within: mgch.card, index: 0, save: shown_i}
- tapOn: {id: mgch.result.details, within: mgch.card, index: 1}
- readText: {id: mgch.result.details_panel, within: mgch.card, index: 1, save: shown_v}
- netCapture: {read: [requests, response_bodies], match: "/details", save: wire}
- browser: {consoleErrors: read, save: errors}
```
**Observed:** the daemon's own answer: `answer_i` and `answer_v` are objects holding `job`, equal to `record_i` and `record_v` field for field (id, mode, requested, resolved, workflow with name and version, ignored fields), and `media`, a list holding the part's media records equal to `media_i` and `media_v`, and nothing flattened beside them (no top-level `prompt`, `seed` or `size`) (MGCH-C-038.3, vector `mgch_details_answer/da-001`). The pairing: `wire` holds exactly one Details request per card, both sent by the web client to that daemon and answered 200, and the body the browser received is byte-equal to `answer_i` and `answer_v`; feeding each received body to `tools/reference/mgch_details_answer.py` gives `shows`, never `error`. The client's reading: `shown_i` shows `${string:mgch.panel.mode_image}`, "a red fox", "1,216 × 832" in the browser's number format, steps 20 and the seed equal to `record_i`'s resolved seed, with no `mgch.result.details_error` in the card and no console error (MGCH-C-038.3, `da-001`); `shown_v` shows `${string:mgch.panel.mode_video}`, the length 2 from `record_v` and the duration of `media_v` (MGCH-C-038.4, `da-002`). Negative: today's daemon answers a flat summary of mode, prompt and seed, which this method fails on the daemon assertion, and a client that reads anything but `job` and `media` fails the client assertion; the parsed shape is never asserted against a fixture written by hand. Boundary: a done job with two outputs answers both media records (`da-011`).

### flow:mgch-details-failure
**Criteria:** MGCH-C-094.1, MGCH-C-094.2, MGCH-C-094.3
**Preconditions:** the real daemon and web UI as in contract:mgch-details-shape; chat E with two done image results and one text reply, then a user message and the composer empty; a page-lifetime marker set on the page, so a page reload or blank page is seen; the harness can make the daemon's Details route, for the next read only, answer 500, answer 200 with the flat object `{mode, prompt, seed, steps}` and no job record, or hold the read with no answer until the client's own deadline. This is the only check that bends the daemon's answer, and it does so at the daemon, so the real client still makes and reads the request.
**Steps:**
```yaml
- ui: {open: "chat E"}
- forEach: {answer: [error_500, flat_summary, no_answer]}
  do:
    - harness: {detailsRoute: {next: $answer}}
    - tapOn: {id: mgch.result.details, within: mgch.card, index: 0}
    - waitForText: {id: mgch.result.details_error, within: mgch.card, index: 0, text: "${string:mgch.result.details_failed}"}
    - assertNotVisible: {id: mgch.result.details_error, within: mgch.card, index: 1}
    - assertVisible: {id: chat.message.user}
    - assertVisible: {id: chat.reply.text}
    - tapOn: {id: chat.composer.input}
    - inputText: "still here"
    - readText: {id: chat.composer.input, save: composer}
    - browser: {pageMarker: read, save: marker}
    - tapOn: {id: mgch.result.details, within: mgch.card, index: 0}
    - tapOn: {id: mgch.result.details, within: mgch.card, index: 0}
    - assertVisible: {id: mgch.result.details_panel, within: mgch.card, index: 0}
- netCapture: {read: requests, match: "/details", save: reads}
```
**Observed:** for each failing answer the first card's Details area shows `${string:mgch.result.details_failed}` (MGCH-C-094.1 for the 500, vectors `mgch_details_answer/da-004`, `da-005`; MGCH-C-094.2 for the flat object, `da-003`; the held read, `da-006`); the second card shows no error; the user message, the text reply and the composer stay shown, the composer takes "still here", and the page marker is unchanged, so the page neither reloaded nor went blank (MGCH-C-094.1, MGCH-C-094.2). Activating Details again makes a new Details request (one more in `reads` per retry) and, with the route answering normally, the details panel shows the job's details in place of the error (MGCH-C-094.3, `da-010`). Negative: malformed answers missing the ignored fields, the media records or an object body show the same inline error (`da-007`, `da-008`, `da-009`).

### flow:mgch-card-done-title
**Criteria:** MGCH-C-039.1, MGCH-C-039.2, MGCH-C-039.3, MGCH-C-039.4, MGCH-C-039.5
**Preconditions:** comfy-stub renders 20 steps at 200 ms; chat F; the browser driver samples `mgch.card.title` every 100 ms from send to the end of each run; the event stream's first event after a resubscribe is delayed 5 s by the harness, so a reopened card that waits for an event is caught.
**Steps:**
```yaml
- ui: {open: "chat F"}
- inputText: "/image a red fox"
- tapOn: {id: chat.composer.send}
- waitForEvent: {job: $image_job, state: rendering}
- readText: {id: mgch.card.title, within: mgch.card, save: rendering_title}
- waitForEvent: {job: $image_job, end: true}
- readText: {id: mgch.card.title, within: mgch.card, withinMs: 1000, save: image_done_title}
- inputText: "/video waves"
- tapOn: {id: chat.composer.send}
- waitForEvent: {job: $video_job, end: true}
- readText: {id: mgch.card.title, within: mgch.card, index: 1, save: video_done_title}
- ui: {reload: page}
- readText: {id: mgch.card.title, within: mgch.card, index: 0, withinMs: 1000, save: reopened_title}
- inputText: "/image a slow one"
- tapOn: {id: chat.composer.send}
- waitForEvent: {job: $cancel_job, state: rendering}
- tapOn: {id: mgch.card.cancel, within: mgch.card, index: 2}
- waitForEvent: {job: $cancel_job, end: true}
- readText: {id: mgch.card.title, within: mgch.card, index: 2, save: cancelled_title}
- readText: {id: mgch.card.stage, within: mgch.card, index: 2, save: cancelled_stage}
- tapOn: {id: chat.message.fork, within: chat.message.assistant, index: 0}
- readText: {id: mgch.card.title, within: mgch.card, index: 0, save: fork_title}
```
**Observed:** while rendering the image card reads `${string:mgch.card.title_image}`, and within 1 s of the job's done event it reads `${string:mgch.card.title_image_done}`; no sample after the done event reads the generating title (MGCH-C-039.1, vectors `mgch_card_view/cv-004`, `cv-019`); the done video card reads `${string:mgch.card.title_video_done}` (MGCH-C-039.2, `cv-017`); after the reload the first sample of the done image card, taken before any event arrives, reads `${string:mgch.card.title_image_done}` and no sample reads `${string:mgch.card.title_image}` (MGCH-C-039.3, `cv-018`); the cancelled card shows `${string:mgen.state.cancelled}` and no sample after its end event reads `${string:mgch.card.title_image}` (MGCH-C-039.4, `cv-005`, `cv-020`); the fork's copy of the done image card reads `${string:mgch.card.title_image_done}` (MGCH-C-039.5, `cv-015`). Contrast: failed and interrupted cards read their state text as the title (`cv-006`, `cv-007`). The same holds on the Android app view.

### flow:mgch-setup-card
**Criteria:** MGCH-C-040.1, MGCH-C-040.2, MGCH-C-040.3, MGCH-C-040.4, MGCH-C-040.5
**Preconditions:** desktop daemon; ComfyUI backend with no address set; auto-allow on; model-script calls `generate_image {prompt: fox}` on its turn.
**Steps:**
```yaml
- api: {call: chat_send, body: {text: "/image a fox"}}
- assertVisible: {id: mgch.setup_card, within: chat.message.assistant}
- readText: {id: mgch.setup_card.message, save: message}
- tapOn: {id: mgch.setup_card.open_settings}
- assertVisible: {id: settings.comfyui.section}
- ui: {back: true}
- api: {call: chat_send, body: {text: "draw a fox"}}
- modelScript: {read: last_request}
- settings: {set: {comfyui.address: comfy-stub}}
- tapOn: {id: mgch.setup_card.retry}
- assertVisible: {id: mgch.card}
- settings: {set: {comfyui.address: silent-remote}}
- api: {call: chat_send, body: {text: "/image another fox"}}
```
**Observed:** the reply holds a setup card reading `${string:mgen.setup.not_configured}` with `${string:mgen.setup.open_settings}` and Retry, and no job exists (MGCH-C-040.1, vector `mgch_setup_card/sc-001`); activating it opens Settings at the ComfyUI section (MGCH-C-040.2); the tool call shows the setup card in the reply and the model's tool result is `refused` with `not_configured` and `${string:mgen.error.not_configured}` (MGCH-C-040.3, `mgch_tool_result/tr-007`); Retry after the address is set submits a job and the same part becomes a progress card (MGCH-C-040.4); with a silent address the job fails `backend_unreachable` and the reply shows the setup card with `${string:mgen.error.backend_unreachable}` (MGCH-C-040.5, `sc-003`). Negative: a `backend_failed` job shows a failed card, not a setup card (`sc-007`).

### flow:mgch-panel-availability
**Criteria:** MGCH-C-041.1, MGCH-C-041.2, MGCH-C-041.3
**Preconditions:** desktop daemon; ComfyUI backend; configurations set in turn while the panel stays open: no address; local address with comfy-install and comfy-stub stopped; comfy-stub running.
**Steps:**
```yaml
- tapOn: {id: mgch.panel.open}
- inputText: {id: mgch.panel.prompt, text: "fox"}
- assertVisible: {id: mgch.setup_card, within: mgch.panel}
- assertDisabled: {id: mgch.panel.generate}
- settings: {set: {comfyui.address: local_stopped}}
- assertEnabled: {id: mgch.panel.generate}
- settings: {set: {comfyui.address: local_running}}
- assertNotVisible: {id: mgch.setup_card, within: mgch.panel}
- assertEnabled: {id: mgch.panel.generate}
```
**Observed:** with `not_configured` the panel shows the setup card and Generate is disabled (MGCH-C-041.1, vector `mgch_setup_card/sc-009`); with `stopped_startable` Generate is enabled (MGCH-C-041.2, `sc-010`); when availability becomes `ready` the setup card disappears and Generate is enabled without the panel being closed or reopened (MGCH-C-041.3, `sc-011`). Negative: `unreachable` disables Generate (`sc-013`).

### flow:mgch-waiting-message
**Criteria:** MGCH-C-050.1, MGCH-C-050.3, MGCH-C-050.4
**Preconditions:** model-script loaded; shares GPU on; comfy-stub holds renders; three forced jobs queued from another chat, so the model is swapped out; the model's reload is delayed 10 s; model-script answers "hello back".
**Steps:**
```yaml
- ui: {open: "chat A"}
- inputText: "hello"
- tapOn: {id: chat.composer.send}
- readText: {id: mgch.wait.text, within: chat.message.assistant, save: three}
- stub: {release: one}
- readText: {id: mgch.wait.text, save: two}
- stub: {release: all}
- waitForEvent: {job: all, end: true}
- readText: {id: mgch.wait.text, save: reloading}
- wait: {until: "the model is loaded again"}
- waitForText: {id: chat.reply.text, text: "hello back"}
```
**Observed:** the message is sent and the reply reads `${string:mgen.chat.waiting_for_media}` with 3, then 2 after one job ends (MGCH-C-050.1, vectors `mgch_wait_display/wd-001`, `wd-002`); after the last job ends and while the queue phase is `reloading`, it reads `${string:mgen.stage.reloading}` naming the model and no count (MGCH-C-050.4, `wd-003`); once the model is loaded the reply streams "hello back" with no further user action (MGCH-C-050.3).

### measure:mgch-wait-without-time-limit
**Criteria:** MGCH-C-050.2
**Device:** desktop reference machine and the web UI. **Build:** release.
**Procedure:** comfy-stub holds a forced job for one hour (manual clock where the build allows it, otherwise real time), longer than every existing chat timeout (the chat API's, the web UI's and the engine's request timeouts, read from the build's configuration at test time); the user sends "hello" in another chat; then the job is released and the reload completes.
**Reports:** pass when the reply still shows the waiting text at the end of the hour, the chat API's request is still open, no error is shown or logged, and the reply is answered after the reload. Reports the longest existing timeout found and the wait measured.

### flow:mgch-wait-polling
**Criteria:** MGCH-C-051.1, MGCH-C-051.2
**Preconditions:** as flow:mgch-waiting-message with two jobs; the harness blocks the client's event stream after the reply shows the waiting text; net-capture records the client's model wait state reads.
**Steps:**
```yaml
- events: {block: client}
- stub: {release: one}
- waitForEvent: {job: one, end: true, save: ended_at}
- waitForText: {id: mgch.wait.text, count: 1, save: shown_at}
- stub: {release: all}
- wait: {until: "the reply starts streaming", save: started_at}
- wait: {seconds: 10}
```
**Observed:** `shown_at` minus `ended_at` is at most `value:mgch.wait.poll_s` seconds plus one second, and reads of the model wait state were spaced `value:mgch.wait.poll_s` apart while waiting (MGCH-C-051.1, vector `mgch_wait_latest/wl-001`); no read of the model wait state is made after `started_at` (MGCH-C-051.2). Interruption: an older poll answer arriving after a newer event does not raise the count (`wl-002`).

### flow:mgch-wait-failure-ahead
**Criteria:** MGCH-C-052.1, MGCH-C-052.2
**Preconditions:** as flow:mgch-waiting-message with two jobs; comfy-stub fails the first with "out of memory".
**Steps:**
```yaml
- stub: {release: one}
- waitForEvent: {job: one, end: true}
- assertVisible: {id: mgch.wait.notice, within: chat.message.assistant}
- stub: {release: all}
- wait: {until: "the model is loaded again"}
- waitForText: {id: chat.reply.text, text: "hello back"}
```
**Observed:** the waiting reply shows `${string:mgch.wait.failed_ahead}` with the parent's reason containing "out of memory", and the failed job's own card shows the failure (MGCH-C-052.1, vector `mgch_wait_display/wd-004`); the message keeps showing the waiting text and is answered after the reload (MGCH-C-052.2).

### flow:mgch-wait-reload-failure
**Criteria:** MGCH-C-053.1
**Preconditions:** as flow:mgch-waiting-message with one job; the harness makes the model's reload fail.
**Steps:**
```yaml
- stub: {release: all}
- waitForEvent: {job: all, end: true}
- assertVisible: {id: chat.reply.error, within: chat.message.assistant}
```
**Observed:** the waiting reply ends with the existing reply error display reading `${string:mgen.error.reload_failed}` naming the model; the done job's result is still shown in its own chat.

### flow:mgch-wait-stop
**Criteria:** MGCH-C-054.1, MGCH-C-054.2
**Preconditions:** as flow:mgch-waiting-message: one job rendering and one queued.
**Steps:**
```yaml
- api: {call: queue_snapshot, save: before}
- tapOn: {id: chat.composer.stop}
- api: {call: queue_snapshot, save: after}
- stub: {release: all}
- wait: {until: "the model is loaded again"}
- wait: {seconds: 5}
- modelScript: {read: requests}
```
**Observed:** `after` lists the same jobs in the same states as `before`, and no cancel request was sent (MGCH-C-054.1); the turn ended with no reply text, and model-script received no request for the stopped message after the reload (MGCH-C-054.2).

### flow:mgch-forced-during-swap
**Criteria:** MGCH-C-055.1
**Preconditions:** model swapped out; two jobs in the queue, one rendering and one queued.
**Steps:**
```yaml
- inputText: "/image a fox"
- tapOn: {id: chat.composer.send}
- readText: {id: mgch.card.stage, within: mgch.card, save: stage}
```
**Observed:** within one second the card reads `${string:mgen.stage.queued}` with 2 ahead, and the reply shows no `${string:mgen.chat.waiting_for_media}` and no `${string:mgen.stage.reloading}`.

### flow:mgch-tool-reply-wait
**Criteria:** MGCH-C-056.1, MGCH-C-056.2
**Preconditions:** model-script loaded and swapped out by the queue; auto-allow on; run one: the reply's own job is first with two more jobs from another chat queued behind it; run two: the reply's job is the only one; model reload delayed 10 s; model-script writes "after" on the tool result.
**Steps:**
```yaml
- waitForEvent: {job: $own, end: true}
- assertVisible: {id: mgch.result.image, within: mgch.card}
- readText: {id: mgch.wait.text, within: chat.message.assistant, save: under}
- stub: {release: all}
- wait: {until: "the model is loaded again"}
- waitForText: {id: chat.reply.text, text: "after"}
```
**Observed:** run one: the card shows its result at once, and under it the reply reads `${string:mgen.chat.waiting_for_media}` with 2, then continues with "after" after the reload (MGCH-C-056.1, vector `mgch_wait_display/wd-005`); run two: the card shows the result and under it `${string:mgen.stage.reloading}` naming the model until the model is loaded, then "after" (MGCH-C-056.2, `wd-003`). While the reply is paused, the engine holds no request for it and the gate holds no slot for it, so the swap's unload is not delayed.

### flow:mgch-regenerate
**Criteria:** MGCH-C-080.1, MGCH-C-080.2, MGCH-C-080.3, MGCH-C-080.4
**Preconditions:** comfy-stub ready; chat A with the reply to `/image a red fox` done with media item `m1` (submitted with an empty seed); chat B with a model reply that called `generate_image` and holds `m2`; auto-allow on; model-script calls `generate_image {prompt: fox}` again on the regenerated turn.
**Steps:**
```yaml
- tapOn: {id: chat.message.regenerate, within: chat.message.assistant}
- waitForEvent: {job: $new, state: queued}
- api: {call: status, job: $new, save: regenerated}
- modelScript: {read: requests}
- tapOn: {id: chat.message.version_previous}
- assertVisible: {id: mgch.result.image}
- api: {call: media_read, item: m1}
```
**Observed:** one new `text_to_image` job with prompt "a red fox" is submitted and the model receives no request (MGCH-C-080.1, vector `mgch_resubmit/rs-003`); switching back shows the earlier version's image with media item ID `m1`, whose bytes are unchanged (MGCH-C-080.2); in chat B the new jobs' origin is the new version, and `m2` is still readable and listed with unchanged record (MGCH-C-080.3, `rs-005`); the regenerated forced job's requested seed is empty and its resolved seed is drawn by the backend (MGCH-C-080.4, `rs-004`).

### flow:mgch-edit-branches
**Criteria:** MGCH-C-081.1, MGCH-C-081.2, MGCH-C-081.3
**Preconditions:** comfy-stub ready; chat A: `/image a fox` answered with media item `f1`; chat C: `/image a cat` answered with `c1`, then "describe it" answered by the model.
**Steps:**
```yaml
- tapOn: {id: chat.message.edit, within: chat.message.user}
- inputText: "/image a wolf"
- tapOn: {id: chat.message.edit_save}
- waitForEvent: {job: $wolf, state: queued}
- tapOn: {id: chat.message.version_previous}
- assertVisible: {id: mgch.result.image}
- mediaProbe: {read: [item_count, stored_bytes, store_calls], save: before}
- api: {call: chat_edit, conversation: C, message: "describe it", content: "describe it in French"}
- mediaProbe: {read: [item_count, stored_bytes, store_calls], save: after}
```
**Observed:** the edit submits a `text_to_image` job with prompt "a wolf" whose origin is in the new branch (MGCH-C-081.1, vector `mgch_send_route/sr-001`); the old branch still shows the fox image with media item ID `f1` (MGCH-C-081.2); in chat C the new branch shows the cat image with media item ID `c1`, and between `before` and `after` the item count and stored bytes are equal and the store received no register or copy call (MGCH-C-081.3, `mgch_copy_parts/cy-002`).

### flow:mgch-fork-references
**Criteria:** MGCH-C-082.1, MGCH-C-082.2, MGCH-C-082.3, MGCH-C-082.4
**Preconditions:** comfy-stub ready; chat S with a reply holding generated image `g1`; for the second run chat T with a reply holding generated image `t1`, referenced by no other message.
**Steps:**
```yaml
- mediaProbe: {read: [item_count, stored_bytes, files, store_calls], save: before}
- tapOn: {id: chat.message.fork, within: chat.message.assistant}
- assertVisible: {id: mgch.result.image}
- mediaProbe: {read: [item_count, stored_bytes, files, store_calls], save: after_fork}
- api: {call: chat_delete, conversation: fork}
- api: {call: media_read, item: g1}
- api: {call: media_list}
- ui: {open: "chat T"}
- tapOn: {id: chat.message.fork, within: chat.message.assistant}
- api: {call: chat_delete, conversation: T}
- ui: {open: "fork of T"}
- assertVisible: {id: mgch.result.image}
- api: {call: conversation_read, conversation: fork_of_T, save: fork_after_source_deleted}
- api: {call: media_read, item: t1, save: t1_kept}
- mediaProbe: {read: [item_count, files, store_calls], save: before_fork_delete}
- api: {call: chat_delete, conversation: fork_of_T}
- api: {call: media_read, item: t1, save: t1_after}
- api: {call: media_list}
- mediaProbe: {read: [item_count, files, store_calls], save: after_fork_delete}
```
**Observed:** the new chat's copy of the reply shows the image with media item ID `g1`, and its Details and Use as input work as in S (MGCH-C-082.1, vector `mgch_copy_parts/cy-001`); `after_fork` equals `before` in item count, stored bytes and file list, and the store received no register or copy call (MGCH-C-082.2); after deleting the fork, `g1` is still readable and listed in S (MGCH-C-082.3). Second run: after chat T is deleted, the fork of T still shows the image, its copied part names media item ID `t1`, `t1_kept` returns the bytes and `before_fork_delete` still holds `t1`'s file, and the result shows no `${string:mgen.media.deleted}`; after the fork is deleted, `t1_after` is the parent's not-found answer, `t1` is not in the media list, its file is gone and the store received one delete call for `t1` (MGCH-C-082.4). Contrast: in the first run, deleting the fork while S still references `g1` made no delete call.

### flow:mgch-fork-unfinished
**Criteria:** MGCH-C-082.5, MGCH-C-082.6, MGCH-C-082.7, MGCH-C-082.8
**Preconditions:** comfy-stub renders 60 steps at 200 ms and fails a render on request; model-script loaded; auto-allow on. Chat U: `/image a red fox` sent, its job rendering. Chat V: model-script writes "Here:" then calls `generate_image {prompt: fox}`, then writes "Done." after the tool result, and comfy-stub holds V's render before its first step until released. Chat X: model-script writes "Once upon" and then a chunk with `hold: true`, so the reply is still streaming text.
**Steps:**
```yaml
- ui: {open: "chat U"}
- waitForEvent: {job: $u_job, state: rendering}
- tapOn: {id: chat.message.fork, within: chat.message.assistant}
- readText: {id: mgch.card.stage, within: mgch.card, save: fork_u_stage}
- assertNotVisible: {id: mgch.card.cancel, within: mgch.card}
- waitForEvent: {job: $u_job, end: true}
- assertVisible: {id: mgch.result.image}
- ui: {open: "chat V"}
- waitForEvent: {job: $v_job, state: queued}
- tapOn: {id: chat.message.fork, within: chat.message.assistant}
- modelScript: {read: requests, save: before_release}
- stub: {fail: $v_job, message: "out of memory"}
- waitForEvent: {job: $v_job, end: true}
- ui: {open: "fork of V"}
- assertNotVisible: {id: mgch.card.retry, within: mgch.card}
- api: {call: conversation_read, conversation: fork_of_V, save: fork_v}
- modelScript: {read: requests, save: after_end}
- ui: {open: "chat X"}
- waitForText: {id: chat.reply.text, text: "Once upon"}
- api: {call: chat_list, save: chats_before}
- tapOn: {id: chat.message.fork, within: chat.message.assistant}
- assertVisible: {id: chat.reply.error}
- api: {call: chat_list, save: chats_after}
- modelScript: {release: all}
```
**Observed:** U: the fork is created and its copied card reads `${string:mgen.stage.rendering}` with the job's current step and total, then shows the image when the job is done, with the same media item ID as U's (MGCH-C-082.5, vectors `mgch_fork_gate/fg-001`, `mgch_card_view/cv-013`, `cv-015`). V: the fork is created while V is paused on its job; its copied card follows the job to its end; model-script received no request for the fork, and the fork's copy of the reply ends at the card with no "Done." while V itself continues with "Done." (MGCH-C-082.6, `fg-002`). The fork's copied card shows no Cancel while the job runs and no Retry after it fails, while the source's own card offers Cancel in U while the job runs and Retry in V after the failure (MGCH-C-082.7, `cv-013`, `cv-014`, `cv-016`). X: the fork is refused with the existing `generation_in_flight` refusal and its message, and `chats_after` equals `chats_before` (MGCH-C-082.8, `fg-003`). Boundary: once X's reply has ended, Fork from here on it succeeds (`fg-005`); a tool reply streaming its text after its job ended is refused (`fg-004`). Concurrent: Cancel on U's own card while the fork is open cancels the job, and the fork's copy then shows `${string:mgen.state.cancelled}` with no Retry.

### flow:mgch-not-run-calls
**Criteria:** MGCH-C-090.1, MGCH-C-090.2, MGCH-C-090.3, MGCH-C-090.4
**Preconditions:** comfy-stub ready; no policy, chat override or auto-allow for the generate tools; the existing chat approval wait (`tools.chatApprovalWaitMinutes`) set to 1 through the settings driver; chat N; model-script: turn one calls `generate_image {prompt: "a red fox"}` and, after the tool result, writes "I could not make it."; turn two calls `generate_video {prompt: "waves at dusk"}` and writes "Okay." after the tool result. A second browser is signed in to the same daemon with the owner credential.
**Steps:**
```yaml
- ui: {open: "chat N"}
- inputText: "fox please"
- tapOn: {id: chat.composer.send}
- assertVisible: {id: chat.tool_approval.bar}
- wait: {minutes: 1, plusSeconds: 5}
- readText: {id: chat.tool_call.status, within: chat.message.assistant, save: expired_row}
- assertNotVisible: {id: chat.tool_call.done_mark, within: chat.message.assistant}
- api: {call: queue_snapshot, save: queue_after_expiry}
- modelScript: {read: last_request, save: after_expiry}
- ui: {reload: page}
- readText: {id: chat.tool_call.status, within: chat.message.assistant, save: expired_after_reload}
- assertNotVisible: {id: chat.tool_call.done_mark, within: chat.message.assistant}
- inputText: "a video instead"
- tapOn: {id: chat.composer.send}
- tapOn: {id: chat.tool_approval.deny}
- readText: {id: chat.tool_call.status, within: chat.message.assistant, index: last, save: declined_row}
- assertNotVisible: {id: chat.tool_call.done_mark, within: chat.message.assistant, index: last}
- secondBrowser: {open: "chat N", readText: {id: chat.tool_call.status, within: chat.message.assistant, index: all}, save: other_client}
```
**Observed:** after the wait runs out the `generate_image` row reads `${string:mgch.tool.not_run_expired}` with no done mark, `queue_after_expiry` holds no job for the call and comfy-stub received no request (MGCH-C-090.1, vector `mgch_unrun_call/uc-001`); the model's next request carries the existing no-answer result for that call, the one the existing approval flow gives other tools when the wait runs out (MGCH-C-090.2, `uc-001`); after the reload the row still reads `${string:mgch.tool.not_run_expired}` with no done mark (MGCH-C-090.3, `uc-009`); the declined `generate_video` row reads `${string:mgch.tool.not_run_declined}` with no done mark (MGCH-C-090.4, `uc-002`); the second browser shows the same two texts and no done mark. Contrast: an allowed call whose job ends done shows the done mark. Scope: a `web_search` call that is declined keeps the existing approval flow's display.

### flow:mgch-turn-end-awaiting-approval
**Criteria:** MGCH-C-091.1, MGCH-C-091.2, MGCH-C-091.3, MGCH-C-091.4, MGCH-C-091.5
**Preconditions:** comfy-stub ready; no policy or auto-allow for the generate tools; `tools.chatApprovalWaitMinutes` set to 1; storage probe on the conversation store; four runs in fresh chats: stop (model-script writes "Let me draw that." then calls `generate_image {prompt: "a red fox"}`), expired-only (model-script's whole reply is one `generate_image {prompt: "a red fox"}` call, and after the tool result it writes nothing and ends), restart (model-script calls `generate_video {prompt: "waves at dusk"}`), error (model-script writes "One moment." then calls `generate_image`, and the harness makes the engine end the reply with an error while the bar is shown).
**Steps:**
```yaml
- run: stop
  do:
    - api: {call: chat_send, body: {text: "fox"}}
    - assertVisible: {id: chat.tool_approval.bar}
    - tapOn: {id: chat.composer.stop}
    - api: {call: conversation_read, save: stored_stop}
    - api: {call: queue_snapshot, save: queue_stop}
    - ui: {reload: page}
    - readText: {id: chat.message.assistant, index: last, save: shown_stop}
- run: expired_only
  do:
    - api: {call: chat_send, body: {text: "fox"}}
    - wait: {minutes: 1, plusSeconds: 5}
    - waitForEvent: {turn: end}
    - api: {call: conversation_read, save: stored_expired}
- run: restart
  do:
    - api: {call: chat_send, body: {text: "waves"}}
    - assertVisible: {id: chat.tool_approval.bar}
    - daemon: {restart: hard_kill}
    - ui: {reload: page}
    - readText: {id: chat.message.assistant, index: last, save: shown_restart}
    - api: {call: conversation_read, save: stored_restart}
    - api: {call: queue_snapshot, save: queue_restart}
- run: error
  do:
    - api: {call: chat_send, body: {text: "fox"}}
    - assertVisible: {id: chat.tool_approval.bar}
    - harness: {engine: {failReply: "connection reset"}}
    - api: {call: conversation_read, save: stored_error}
```
**Observed:** stop: `stored_stop` holds one assistant message whose parts are the text "Let me draw that." and then the `generate_image` call with prompt "a red fox" and not-run status `stopped`, and `queue_stop` holds no job (MGCH-C-091.1, vector `mgch_unrun_call/uc-003`); after the reload the message shows "Let me draw that." followed by the call row reading `${string:mgch.tool.not_run_stopped}`, and the message is not empty (MGCH-C-091.2, `uc-003`); the text comes before the call in the stored parts and on screen (MGCH-C-091.5, `uc-006`). expired-only: `stored_expired` holds the assistant message with the call, prompt and status `expired`, shown as `${string:mgch.tool.not_run_expired}` (MGCH-C-091.3, `uc-004`). restart: after the hard kill and restart the chat shows the `generate_video` call with "waves at dusk" and `${string:mgch.tool.not_run_stopped}`, `stored_restart`'s assistant message is not empty, and `queue_restart` holds no job (MGCH-C-091.4, `uc-005`); the same holds after a real stop of the daemon. error: `stored_error` keeps "One moment." and the call as `stopped` (`uc-007`). Negative: no run stores an assistant message with no parts. Concurrent: an expired call followed by a second call pending at Stop keeps each call's own state (`uc-008`).

### contract:mgch-withheld-tools
**Criteria:** MGCH-C-092.1, MGCH-C-092.2, MGCH-C-092.3, MGCH-C-092.4
**Preconditions:** comfy-stub ready; no policy or auto-allow for the generate tools; `tools.chatApprovalWaitMinutes` set to 1; chats P, Q and R allowing tools; model-script, for every request whose tool list holds the tool it wants, calls that tool again (standing for a model that retries), and otherwise writes "I cannot make it." and ends: in P it wants `generate_image`; in Q `generate_video`; in R first `generate_image` and then, once that is gone, `generate_video`.
**Steps:**
```yaml
- api: {call: chat_send, conversation: P, body: {text: "fox"}}
- wait: {minutes: 1, plusSeconds: 5}
- waitForEvent: {turn: end, conversation: P}
- modelScript: {read: requests, conversation: P, save: p_requests}
- browser: {open: "chat P", count: {id: chat.tool_approval.bar, over: turn}, save: p_bars}
- api: {call: chat_send, conversation: Q, body: {text: "waves"}}
- tapOn: {id: chat.tool_approval.deny}
- waitForEvent: {turn: end, conversation: Q}
- modelScript: {read: requests, conversation: Q, save: q_requests}
- api: {call: chat_send, conversation: R, body: {text: "something"}}
- tapOn: {id: chat.tool_approval.deny}
- assertVisible: {id: chat.tool_approval.bar}
- tapOn: {id: chat.tool_approval.deny}
- modelScript: {read: requests, conversation: R, save: r_requests}
- api: {call: chat_send, conversation: P, body: {text: "try again"}}
- modelScript: {read: requests, conversation: P, since: last_send, save: p_next_turn}
```
**Observed:** P: every request of that turn after the expiry lists no `generate_image` and still lists `generate_video`, exactly one approval bar for `generate_image` appeared in the turn, and the turn ended with "I cannot make it." (MGCH-C-092.1, vector `mgch_tool_offer/to-009`); Q: every request after the decline lists no `generate_video` (MGCH-C-092.2, `to-010`); R: the request after `generate_image` was declined still lists `generate_video`, which then asks for approval (MGCH-C-092.3, `to-011`), and after that is declined too the next request lists neither (`to-014`); P's next turn: the first request lists `generate_image` again (MGCH-C-092.4, `to-012`). Negative: an allowed `generate_image` call leaves both tools in the turn's later requests (`to-013`). Bound: without the rule model-script would loop on approvals, so the check fails on the bar count, not on a timeout.

### measure:mgch-result-frame
**Criteria:** MGCH-C-093.1, MGCH-C-093.2, MGCH-C-093.3, MGCH-C-093.4
**Preconditions:** comfy-stub writes this folder's `output-landscape-1216x832.png`, `output-portrait-832x1216.png` and the test-time `output-portrait-2s.mp4` (all solid magenta) for three forced jobs in chat G, cards 0 (landscape image), 1 (portrait image) and 2 (portrait video); light theme; the browser driver's `measure` reports an element's box and, for an image or video, the rectangle its media is painted in; `pixels` reads the screenshot pixels inside a box. Window widths 1440 and 390 px, each at device pixel ratio 1.
**Steps:**
```yaml
- forEach: {window: [{width: 1440, height: 900}, {width: 390, height: 844}]}
  do:
    - ui: {window: $window, open: "chat G"}
    - measure: {id: chat.message.assistant, part: content, save: column}
    - forEach: {result: [{card: 0, media: mgch.result.image}, {card: 1, media: mgch.result.image}, {card: 2, media: mgch.result.video}]}
      do:
        - measure: {id: mgch.result.frame, within: mgch.card, index: $result.card, save: frame}
        - measure: {id: $result.media, within: mgch.card, index: $result.card, painted: true, save: media}
        - pixels: {box: $frame, save: frame_pixels}
    - browser: {read: document.scrollWidth, save: scroll_width}
```
**Observed:** each `frame` is compared with `tools/reference/mgch_result_frame.py` evaluated with that media's size and the measured `column` width: the frame's width and height are within 1 px of the reference, its width over height is within 1 px of the media's ratio, it is no wider than `column` and no taller than `value:mgch.result.max_height_px`. At 1440 px, the 1216 by 832 image (MGCH-C-093.1, vector `mgch_result_frame/rf-001`). The 832 by 1216 image is `value:mgch.result.max_height_px` tall within 1 px with its width keeping the ratio, and `media`'s painted rectangle equals `frame` within 1 px on every side, and every pixel of `frame_pixels` is the fixture's magenta within a tolerance of 8 per channel, so no bars or fill are beside it (MGCH-C-093.2, `rf-002`). At 390 px, the 1216 by 832 image is no wider than `column`, keeps its ratio, and `scroll_width` equals the window width, so the chat does not scroll sideways (MGCH-C-093.3, `rf-003`). The portrait video's frame follows the same bounds and its pixels are all magenta at both widths (MGCH-C-093.4, `rf-004`, `rf-007`). Boundary: a 512 by 512 output is shown at 512 by 512, never scaled up (`rf-005`, `rf-006`). Negative: a frame with a fixed height and the media contained inside it fails the painted-rectangle and pixel observations. The same holds on the Android app view at the phone's width.

### measure:mgch-reply-spacing
**Criteria:** MGCH-C-093.5
**Preconditions:** chat H holding, in order, a user message "draw" followed by a reply whose first part is a done image card (forced, `output-landscape-1216x832.png`), and a user message "hello" followed by a text reply "Hi there." from model-script; window 1440 by 900.
**Steps:**
```yaml
- forEach: {theme: [light, dark]}
  do:
    - ui: {theme: $theme, open: "chat H"}
    - measure: {id: chat.message.user, index: 0, save: user_card}
    - measure: {id: mgch.card, within: chat.message.assistant, index: 0, visible: true, save: card}
    - measure: {id: chat.message.user, index: 1, save: user_text}
    - measure: {id: chat.reply.text, within: chat.message.assistant, index: 1, visible: true, save: text}
```
**Observed:** in each theme, the gap from the bottom of `user_card` to the top of the card's visible box equals the gap from the bottom of `user_text` to the top of the reply text's visible box, within 1 px (MGCH-C-093.5). The visible box is the painted extent of the element (border or first painted content), so a margin hidden inside a wrapper is still counted. The same holds at a 390 px window.

### flow:mgch-markdown-image-sources
**Criteria:** MGCH-C-095.1, MGCH-C-095.2, MGCH-C-095.3, MGCH-C-095.4, MGCH-C-095.5
**Preconditions:** model-script loaded with tool calls disabled; chat M; net-capture on the browser, recording every request the page makes with its URL (including failed and blocked ones) and every DNS lookup made by the browser; a local http fixture server answers `https://example.com/cat.png` through the harness's host mapping with a 4 by 4 PNG. Model-script's replies, one per turn: `![Cat on Beach](media-items.abc)`; `![cat](images/cat.png)`; `![cat](data:image/png;base64,iVBORw0KGgo=)`; `![cat](https://example.com/cat.png)`; `before ![](media-items.abc) after`.
**Steps:**
```yaml
- ui: {open: "chat M"}
- forEach: {turn: [media_items, relative, data_uri, https, empty_alt]}
  do:
    - netCapture: {mark: $turn}
    - tapOn: {id: chat.composer.input}
    - inputText: "show me"
    - tapOn: {id: chat.composer.send}
    - waitForText: {id: chat.reply.text, within: chat.message.assistant, index: last}
    - readText: {id: chat.reply.text, within: chat.message.assistant, index: last, save: text}
    - countLoaders: {within: chat.message.assistant, index: last, save: loaders}
    - netCapture: {read: [requests, dns], since: $turn, save: traffic}
- ui: {reload: page}
- netCapture: {read: [requests, dns], since: reload, save: traffic_after_reload}
```
`countLoaders` counts elements in the reply that load a URL (image, picture source, video, audio, object, embed, frame, and any element with a background image URL).
**Observed:** media_items: the reply reads "Cat on Beach" as plain text, `loaders` is 0, no broken-image mark is painted, and `traffic` holds no request whose URL contains `media-items.abc` and no DNS lookup for `media-items.abc` (MGCH-C-095.1, vector `mgch_markdown_image/mi-001`); relative: `loaders` is 0 and no request ends in `images/cat.png` (MGCH-C-095.2, `mi-002`); data URI: the reply reads "cat", `loaders` is 0 (MGCH-C-095.3, `mi-003`); https: one image element shows the 4 by 4 PNG and `traffic` holds one request to `https://example.com/cat.png`, as today (MGCH-C-095.4, `mi-004`, `mi-006`); empty alt: the reply reads "before after" with nothing between beyond the spacing, and `loaders` is 0 (MGCH-C-095.5, `mi-005`). After the reload, `traffic_after_reload` still holds no request for the non-http sources. Negative: root-relative daemon paths, protocol-relative, `file:`, `javascript:` and `blob:` sources are shown as alt text and load nothing (`mi-007` to `mi-010`, `mi-012`); an upper-case `HTTPS` scheme renders as an image (`mi-011`). The same holds on the Android app view.

### inspect:mgch-string-keys
**Criteria:** MGCH-C-070.1
**Procedure:** the app runs with a pseudo-locale that wraps every localised string as `⟦key⟧`; the browser driver opens the panel (both modes, Advanced expanded, a field error), a card at each stage, a failed, a cancelled and an interrupted card, a setup card, a done image and video result with Details and their done titles, a Details read that failed, a generate call row for each not-run state (expired, declined, stopped), and a waiting reply, and collects every visible text node.
**Observed:** every collected text is either a `⟦mgch.…⟧` or `⟦mgen.…⟧` wrapped string with its arguments, user content (the prompt, a model name, a machine name) or a number; no other text appears.

### flow:mgch-locale-numbers
**Criteria:** MGCH-C-070.2
**Preconditions:** browser locale `de-DE` (groups digits with a dot); a done job with resolved seed 1234567, steps 20 and size 1024 by 768.
**Steps:**
```yaml
- tapOn: {id: mgch.result.details}
- readText: {id: mgch.result.details_panel, save: details}
```
**Observed:** the seed reads `1.234.567`; the size reads with the locale's grouping (`1.024`); the same job in `en-US` reads `1,234,567`.

### a11y:mgch-keyboard-and-labels
**Criteria:** MGCH-C-071.1, MGCH-C-071.2
**Preconditions:** desktop browser and the Android app view with a screen reader; a chat with a running card, a failed card and a done image result.
**Steps:**
```yaml
- keyboard: {tabThrough: mgch.panel}
- keyboard: {tabUntilFocused: mgch.card.cancel}
- keyboard: {press: Enter}
- keyboard: {tabUntilFocused: mgch.card.retry}
- keyboard: {press: Space}
- keyboard: {tabUntilFocused: mgch.result.details}
- keyboard: {press: Enter}
- keyboard: {tabUntilFocused: mgch.result.use_as_input}
- keyboard: {press: Enter}
- keyboard: {tabUntilFocused: mgch.panel.advanced}
- a11yTree: {snapshot: mgch.panel.advanced}
- keyboard: {press: Enter}
- a11yTree: {snapshot: mgch.panel.advanced}
```
**Observed:** every panel control, Cancel, Retry, Details and Use as input is reached by Tab, operated with Enter or Space, and has a non-empty accessible name from its string key (MGCH-C-071.1); the Advanced control is a disclosure whose expanded state reads collapsed, then expanded (MGCH-C-071.2); an automated accessibility scan of the panel, cards and results reports no violations at the project's configured level.

### a11y:mgch-card-announcements
**Criteria:** MGCH-C-071.3, MGCH-C-071.4
**Preconditions:** comfy-stub renders 20 steps at 200 ms; the browser driver records the live region log.
**Steps:**
```yaml
- api: {call: chat_send, body: {text: "/image fox"}}
- waitForEvent: {job: $job, percent: 42.7}
- a11yTree: {snapshot: mgch.card.progress}
- waitForEvent: {job: $job, end: true}
- liveRegion: {read: log}
```
**Observed:** the log holds one polite announcement per stage change (queued, starting, rendering, saving) and one for the end, and none for the 20 step changes (MGCH-C-071.3, vector `mgch_announcements/an-001`); the progress indicator exposes value 42 with maximum 100 (MGCH-C-071.4, `mgch_card_percent/cp-001`); previews and results carry their alt text.

### flow:mgch-web-tab-catch-up
**Criteria:** MGCH-W-001.1, MGCH-W-001.2
**Preconditions:** desktop browser; a page-lifetime marker set; comfy-stub renders 20 steps at 200 ms; a second chat waiting while the model is swapped out with three jobs left.
**Steps:**
```yaml
- waitForEvent: {job: $job, step: 5}
- network: {browser: offline}
- waitForEvent: {job: $job, end: true}
- network: {browser: online}
- assertVisible: {id: mgch.result.image, withinMs: 3000}
- ui: {open: "the waiting chat"}
- tab: {hide: true}
- stub: {release: two_jobs}
- tab: {show: true}
- readText: {id: mgch.wait.text, withinMs: 1000, save: count}
```
**Observed:** after the connection returns the card shows the result without a page reload (the marker is still present) (MGCH-W-001.1); on becoming visible the waiting reply shows 1 left within one second (MGCH-W-001.2, vector `mgch_wait_latest/wl-004`).

### flow:mgch-web-drop-paste
**Criteria:** MGCH-W-002.1, MGCH-W-002.2
**Preconditions:** desktop browser; comfy-stub ready; panel open in Image mode with prompt "fox".
**Steps:**
```yaml
- dropFile: {id: mgch.panel, file: input-4x4.png}
- assertVisible: {id: mgch.panel.input_image}
- paste: {id: mgch.panel, file: input-second.png}
- tapOn: {id: mgch.panel.generate}
- waitForEvent: {job: $job, state: queued}
```
**Observed:** after the drop the input image is `input-4x4.png` (MGCH-W-002.1); after the paste it is `input-second.png` and only one input image is shown; the submitted job is `image_to_image` with input bytes equal to `input-second.png` (MGCH-W-002.1, MGCH-W-002.2). Negative: dropping `input-gif-named.png` is refused on the input image field by the parent's checks.

### flow:mgch-web-remote-browser
**Criteria:** MGCH-W-003.1, MGCH-W-003.2
**Preconditions:** a remote browser over LAN access with a credential holding `media:generate`, and a second with one lacking it; comfy-stub renders 30 steps at 200 ms with previews; net-capture on the remote browser.
**Steps:**
```yaml
- inputText: "/image a fox"
- tapOn: {id: chat.composer.send}
- waitForEvent: {job: $job, step: 5}
- assertVisible: {id: mgch.card.preview}
- tapOn: {id: mgch.card.cancel}
- waitForEvent: {job: $job, end: true}
- switchBrowser: {credential: without_media_generate}
- inputText: "/image a fox"
- tapOn: {id: chat.composer.send}
- readText: {id: chat.composer.input, save: kept}
```
**Observed:** the remote card shows rendering steps and a live preview, and its Cancel ends the job `cancelled`; the remote browser made no request to the ComfyUI address (MGCH-W-003.1); the second browser is refused with `${string:mgen.error.permission_denied}` and the composer still reads `/image a fox` (MGCH-W-003.2, vector `mgch_send_route/sr-011`).

### flow:mgch-android-setup-card
**Criteria:** MGCH-A-001.1, MGCH-A-001.2, MGCH-A-001.3
**Preconditions:** Android app; forwarding backend; run one and two with no link chosen; run three with link-pair whose proxy is cut, H's machine name `desk-pc`.
**Steps:**
```yaml
- inputText: "/image a fox"
- tapOn: {id: chat.composer.send}
- assertVisible: {id: mgch.setup_card}
- tapOn: {id: mgch.setup_card.open_link_settings}
- assertVisible: {id: mgen.settings.section}
- tapOn: {id: mgch.panel.open}
- readText: {id: mgch.setup_card.message, within: mgch.panel, save: offline}
```
**Observed:** the setup card reads `${string:mgen.setup.forward_not_configured}` with `${string:mgen.setup.open_link_settings}`, and no ComfyUI text or link (MGCH-A-001.1, vector `mgch_setup_card/sc-002`); activating it opens Settings > Media generation (MGCH-A-001.2); with the link offline the open panel shows `${string:mgen.error.forward_unreachable}` naming `desk-pc` and Generate is disabled (MGCH-A-001.3, `sc-014`).

### flow:mgch-android-input-picker
**Criteria:** MGCH-A-002.1
**Preconditions:** Android app with link-pair ready; the device's media store holds `input-4x4.png`.
**Steps:**
```yaml
- tapOn: {id: mgch.panel.open}
- tapOn: {id: mgch.panel.input_add}
- system: {chooser: read_mime_filter, save: filter}
- system: {chooser: pick, file: input-4x4.png}
- assertVisible: {id: mgch.panel.input_image}
```
**Observed:** the system chooser opens with a filter that admits images only (`image/*` or the parent's accepted types); the chosen image appears as the panel's input image. Cancelling the chooser leaves the input empty and the panel can open the chooser again.

### flow:mgch-android-back
**Criteria:** MGCH-A-003.1
**Preconditions:** Android app on a chat with "fox" in the composer, opened directly so the WebView has no earlier history.
**Steps:**
```yaml
- tapOn: {id: mgch.panel.open}
- system: {back: true}
- assertNotVisible: {id: mgch.panel}
- assertVisible: {id: chat.composer.input}
- readText: {id: chat.composer.input, save: composer}
```
**Observed:** Back closes the panel, the chat screen is still showing (the activity is not finished), and the composer reads "fox". Repeated with the back gesture.

### flow:mgch-android-forwarded-card
**Criteria:** MGCH-A-004.1, MGCH-A-004.2
**Preconditions:** Android device with link-pair to H (`desk-pc`); comfy-stub on H renders 60 steps at 200 ms; the device switches from Wi-Fi to mobile data (or the proxy is cut and restored on an emulator); for the second case a done forwarded result in a closed chat and H offline.
**Steps:**
```yaml
- waitForEvent: {on: phone, job: $job, step: 10}
- network: {device: switch_to_mobile_data}
- readText: {id: mgch.card.stage, within: mgch.card, save: during}
- waitForEvent: {on: phone, job: $job, state: rendering}
- readText: {id: mgch.card.stage, within: mgch.card, save: after}
- proxy: cut
- ui: {open: "the chat with the done result"}
- assertVisible: {id: mgch.result.host_unreachable}
- proxy: restore
- assertVisible: {id: mgch.result.image}
```
**Observed:** during the switch the card reads `${string:mgen.stage.reconnecting}` naming `desk-pc`, then the current stage and step once the link returns (MGCH-A-004.1, vector `mgch_card_view/cv-011`); the reopened chat shows `${string:mgen.media.host_unreachable}` in place of the result, and the image once H is back without reopening (MGCH-A-004.2).

### flow:mgch-android-chat-not-waiting
**Criteria:** MGCH-A-005.1
**Preconditions:** Android app with its own chat model loaded; a forwarded job rendering on H (H's own model swapped out).
**Steps:**
```yaml
- inputText: "hello"
- tapOn: {id: chat.composer.send}
- waitForText: {id: chat.reply.text, text: "*"}
```
**Observed:** the phone's model starts answering within its normal first-token time while the forwarded job is still rendering, and the reply never shows `${string:mgen.chat.waiting_for_media}` or `${string:mgen.stage.reloading}` (vector `mgch_wait_display/wd-006`); the phone's engine log shows no unload or load during the job.
