# Checks · chat engine fixes

How every criterion of `common.md` and `web.md` is observed (`android.md` is a heading-only stub with no criteria). Each method names the criteria it proves, its preconditions, its steps and what is observed. Steps use the parent's harness vocabulary (`specs/media-generation/validation/checks.md` and `specs/media-generation/chat/validation/checks.md`, Harness) plus the additions below, select UI by test ID only (`test-ids.json`) and take text from the Strings tables (`${string:<key>}`), so the test author can bind them to any stack.

Pass rules for every method: a criterion passes only when every listed observation holds in one run; a timeout, a missing event or a harness error is a failure, never a skip. Values come from the Values table (`value:<key>`), never from the method. A characterisation observation ("as today", "as before the change") is recorded by running the same steps on the base commit (the media-generation nsfw-blur branch head the work starts from) and compared with the final commit; the base run must pass, and a difference fails unless a CHEF fix criterion names it.

## Harness

Reused by name from the parent and media-generation/chat: **comfy-stub**, **test-backend**, **chat-model**, **model-script**, **link-pair**, **contract client**, **chat client**, **chat turn**, **event log**, **net-capture**, **storage probe**, **browser driver** (with the live region log, which records every toast and announcement), **log probe**, **telemetry capture**, **skill driver**, **settings driver**, the parent's restarts, and the workflows feature's manifest seam (a manifest workflow given to the daemon's workflow catalogue at boot, `specs/media-generation/workflows/validation/checks.md`). Added here:

- **base and final builds**: the daemon and the web UI built from the base commit and from the final commit of the branch, run the same way, so a characterisation step runs twice.
- **repository inspector**: reads the branch history (commits, their changed files and messages), runs the daemon and web test suites, the type check and the lint at a chosen commit, and searches the source of the daemon and the web UI at a chosen commit (text search and the type checker's symbol and import listing).
- **engine-stub scripts**: comfy-stub scripted per endpoint: answer nothing (connection refused), accept and never answer (past the client's deadline), answer a status (`400`, `500`) with a body, answer `/prompt` with no prompt ID, or answer `/prompt` with an error type and node errors whose inputs echo the request's values. It records every upload, prompt and delete request with its body.
- **fault injection**: a test-only seam per daemon boundary the criteria name, present in test builds only, that makes one call throw a given value: the telemetry uploader's transport and queue file access, the skill task's model answer read, the learn-folder file read, the image engine client call, and a delay before the chat slot claim (`delay_before_claim_ms`). A thrown value is either an error object with a message or a plain text value.
- **folder fixture**: a temporary folder holding text files the learn-folder task reads, one of them made unreadable for the daemon's user (permissions removed), written at test time.
- **two daemons in one process**: two daemon instances booted in one test process with separate data folders, the test-support way the parent's boot tests use.

Unless a method says otherwise: desktop daemon D with comfy-stub ready, model-script loaded as the chat model, the owner's local browser tab B1 on chat C1, and media generation set up with the shipped text to image workflow.

## Feasibility in the shipped app

Checked against the branch head named in the brief (`dexter/media-generation-nsfw-blur-web-typescript`), so every check can fail for the reason it names:

- `turbollm/src/chat/chat-routes.ts`: `err()` answers `{error:{code,message}}`; `forcedResponse` answers a forced refusal's body as built by `src/chat/media/forced-send.ts` `forcedRefusal`, which is the parent's `failureBody` (`src/media/http/refusal.ts`: `category`, `code` = reason key, `reason`, no `message`). `src/chat/media/chat-media-routes.ts` (part Retry) answers the same parent body. So CHEF-C-011's observations (a `message` and `code` = category) fail on the base commit and CHEF-C-011.5 can compare the old `code` with `reason_key`.
- Web readers of the chat refusal `code` field (searched in `turbollm/web/src` for `error.code`, `env?.error?.code`, `.category`, `.reason` and `ApiError` code checks): `lib/mgch-api.ts` `refusalOf` (forced send of the composer and the generation panel, part Retry, job and media reads; reads `category ?? code` and `reason ?? message`, and `fields`), shown by `media/chat/useComposerCommands.ts` (composer notice), `media/chat/usePanelForm.ts` (panel field errors and failure text) and `media/chat/useJobCard.ts` (Retry toast); `lib/chat-api.ts` `sendMessage` and `continueConversation` (send, Regenerate, Save & Resend; read `code` and `message`), shown by `lib/chat-session.ts` (toast of `message`) and `screens/ChatScreen.tsx` (branches on `code` `stale_message`). `lib/chat-api.ts` `req` serves the other chat routes (edit, delete, fork), whose refusals are chat refusals and do not change. Every reader is covered by flow:chef-web-refusal-readers, flow:chef-web-forced-continue-refusal and inspect:chef-refusal-reader-inventory. A refused Regenerate or Save & Resend is toasted by `lib/chat-session.ts` `follow` (`toast.error` of the `ApiError` message, which `continueConversation` takes from `error.message`, else "Request failed with status N."); `screens/ChatScreen.tsx` `resendEdit` keeps the edit open on any refusal but `stale_message`. A forced refusal's base body has no `message`, so the base page toasts "Request failed with status 429." and CHEF-C-011.8 fails on the base commit.
- `turbollm/src/chat/generation-core.ts`: the tool loop parses `tc.argsBuffer || '{}'` and turns a parse failure into `{}`, so CHEF-C-021's observations fail on the base commit.
- `turbollm/src/chat/parser.ts`: the opening window holds up to 29 characters (`CHAN_ANALYSIS_OPEN.length - 1`) and reasoning holds `closeTag.length - 1`; CHEF-C-031.1 and CHEF-C-031.3 fail on the base commit. The copied-note hold (`src/chat/interruption-marks.ts`) runs after it and holds only text that could start an interruption note; no vector input starts with `[`, a quote or white space, so it does not affect them.
- `turbollm/src/telemetry/queue.ts` and `uploader.ts`: catches with no log; `src/agents/skill-jobs.ts` and `src/agents/distiller.ts`: the distiller's catch answers "no skill" for any error, the skill task reports `'skill save failed'` for a non-error value, and `collectFolderFiles` skips every read error; `src/agents/agent-routes.ts` holds the learn-folder task. CHEF-C-041, CHEF-C-043 and CHEF-C-044.2 fail on the base commit.
- `turbollm/src/chat/chat-turns.ts` (`held`, then a later `claim`) and the send route (busy check, awaits, claim) and `src/chat/media/forced-routes.ts` (module-level `underWay` WeakMap): CHEF-C-051.2 and CHEF-C-053.4 can fail on the base commit.
- `turbollm/src/media/backend/comfyui/comfyui-client.ts`: an upload refusal throws a plain error (read as unreachable), `ComfyRefusal` quotes up to 300 characters of the engine's answer (which can echo prompt text); `comfyui-graph.ts` builds a graph with the fixed checkpoint `v1-5-pruned-emaonly.safetensors`; `src/media/media-boot.ts` offers `workflows` (test builds). CHEF-C-061, CHEF-C-062, CHEF-C-063.1 and CHEF-C-071.2 fail on the base commit.
- `mgen.availability` is published by `src/media/media-jobs.ts` and `src/media/backend/forwarding/forwarded-jobs.ts`; `src/media/media-status.ts` keeps its own copy; `src/media/workflows/availability-watch.ts` is the watch. CHEF-C-081.4 fails on the base commit.
- No `GET /api/v1/auth/whoami` route exists; `src/auth.ts` `requiredCapability` gives `/api/v1/settings` reads `config:read`, and remote-access tokens carry capability grants (`provisionRemoteApiKey`). `web/src/lib/config-access.ts` reads write access from the settings read's success, used by `media/workflows/use-workflow-access.ts` and `screens/models/DownloadsPanel.tsx` (`locked` media model rows), so CHEF-C-091.1 fails on the base commit with a `config:read` token.
- `turbollm/src/chat/media/chat-media-port.ts` holds a `SELECT ... FROM media_refs ... JOIN messages` query; `src/chat/media/generate-tools.ts` declares `TurnToolCall` and `TurnToolOutcome` between its imports. CHEF-C-095.3 and CHEF-C-002.2 fail on the base commit.
- Test IDs: every ID in `test-ids.json` exists in the web UI on the base commit (`chat.composer.*`, `chat.reply.*`, `chat.tool_call.failed` and `chat.message.*` in `screens/`, `mgch.*` in `media/chat/`, `mgwf.*` in `media/workflows/`, `downloads.*` in `screens/models/DownloadsPanel.tsx`, `mgen.status.*` in `media/`). Toasts have no test ID; they are read from the live region log.

## Methods

### inspect:chef-characterisation-commits
**Criteria:** CHEF-C-001.1, CHEF-C-001.2
**Preconditions:** the branch as handed over; the repository inspector.
**Procedure:** list the branch's commits since the base. For each of the listed changes in CHEF-C-100's order (RP-56, RP-54, RP-38 with RP-36, chat RP-33, RP-34, RP-32, RP-35 as telemetry, skills and distiller, workflows RP-33, RP-34, RP-35, RP-46), find its change commit and the test-only commit before it (only test files and test support changed). Check out the base commit with each test-only commit's test files applied alone and run those tests. Then list every test file line a change commit alters that a test-only commit added, and read the change's notes.
**Observed:** every listed change has a test-only commit before it, and its new tests pass on the base commit (CHEF-C-001.1). Every characterisation test a change alters is listed in that change's notes with a CHEF fix criterion ID, and the altered assertion is the outcome that criterion names (CHEF-C-001.2). Negative control: a change commit that also adds or changes non-test source counts as not test-only; a test that passes only with the change applied does not count as characterisation.

### inspect:chef-suites-and-branch
**Criteria:** CHEF-C-002.1, CHEF-C-002.3
**Preconditions:** the repository inspector at the branch head.
**Procedure:** run the daemon and web test suites at the final commit. Diff every test file between the base and the final commit. List the branch's ancestry and the main branch's.
**Observed:** both suites pass with no skipped test that was not skipped on the base. Every existing test file altered is either listed under CHEF-C-001.2 or is one of the parent tests moved to the manifest seam by CHEF-C-107 (MGEN-C-013.4, MGCH-C-038.2 and the image URL test), with its assertions unchanged (CHEF-C-002.1). The branch descends from the media-generation nsfw-blur branch of the web target, and no commit of it is reachable from main (CHEF-C-002.3).

### inspect:chef-types-imported
**Criteria:** CHEF-C-002.2
**Preconditions:** the repository inspector at the final commit.
**Procedure:** run the type check and the lint of the daemon and the web UI. List the statements of the generate tools module (`src/chat/media/generate-tools.ts` on the base) in order, and the exports of the turn tool module.
**Observed:** type check and lint pass with no new suppression. In the generate tools module every import statement comes before the first declaration, and the turn tool call and outcome types are imported from the turn tool module, which exports them (CHEF-C-111). Negative control: the base commit has two type declarations between imports and fails this check.

### contract:chef-chat-refusal-body
**Criteria:** CHEF-C-010.1, CHEF-C-010.2
**Preconditions:** base and final builds; chat client as owner; model-script scripted to hold its first text chunk (`hold: true`).
**Steps:**
```yaml
- api: {call: send, as: owner, conversation: "no-such-chat", body: {content: "hi"}, save: missing}
- api: {call: send, as: owner, conversation: C1, body: {content: "first"}, keepOpen: true}
- api: {call: send, as: owner, conversation: C1, body: {content: "second"}, save: busy}
```
**Observed:** `missing` answers 404 with `error` exactly `{code: not_found, message: "Conversation not found."}` (CHEF-C-010.1); `busy` answers 409 with `error.code` `generation_in_flight` and the base build's message, and `error` has no key but `code` and `message` (CHEF-C-010.2). Both bodies are byte-equal between the base and final builds. Also sent to continue and regenerate while held, each equal to its base answer. Vectors `chef_refusal_body` rb-001, rb-002 and rb-010 fix the bodies.

### contract:chef-media-refusal-body
**Criteria:** CHEF-C-011.1, CHEF-C-011.2, CHEF-C-011.3, CHEF-C-011.4, CHEF-C-011.5
**Preconditions:** base and final builds; chat client as owner and as a remote-access credential granted `models:use` without `media:generate`; comfy-stub holding every render so the queue can be filled to `value:mgen.queue.max_jobs`; a finished forced reply in C1 with one generation part P.
**Steps:**
```yaml
- api: {call: send, as: owner, conversation: C1, body: {content: "/image ", requestKey: k1}, save: empty_prompt}
- api: {call: send, as: remote_without_media, conversation: C1, body: {content: "a fox", output: image, requestKey: k2}, save: denied}
- api: {call: fill_queue, as: owner, jobs: "value:mgen.queue.max_jobs"}
- api: {call: send, as: owner, conversation: C1, body: {content: "/image a fox", requestKey: k3}, save: full}
- api: {call: part_retry, as: owner, conversation: C1, part: P, save: retry_full}
- api: {call: continue, as: owner, conversation: C1, body: {regenerate: true, messageId: $P.message}, save: regenerate_full}
```
**Observed:** `empty_prompt` answers 400 with `error.code` and `error.category` both `invalid_input`, `error.message` equal to `error.reason`, and `error.fields` naming `prompt` (CHEF-C-011.1). `denied` answers 403 with `error.code` `permission_denied`, `error.capability` `media:generate` and a non-empty `error.message` (CHEF-C-011.2). `full` answers 429 with `error.code` `queue_full` and `error.message` equal to `${string:mgen.error.queue_full}` (CHEF-C-011.3). `retry_full` and `regenerate_full` answer the same status and the same set of keys as `full` (CHEF-C-011.4). On the base build the same steps answer the same statuses, and each base body's `code` equals the final body's `reason_key` (CHEF-C-011.5). Each final body equals the vector `chef_refusal_body` case for its refusal (rb-003 to rb-008); nothing is stored for any of them (the chat's message count is unchanged).

### contract:chef-media-routes-body-unchanged
**Criteria:** CHEF-C-011.6
**Preconditions:** base and final builds; contract client as owner and as the remote credential without `media:generate`; the queue filled as above.
**Steps:**
```yaml
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: ""}, save: invalid}
- api: {call: submit, as: remote_without_media, body: {mode: text_to_image, prompt: "a fox"}, save: denied}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "a fox"}, save: full}
```
**Observed:** each body is byte-equal between the base and final builds, and none carries `message` or `reason_key` (vector rb-009 fixes the shape).

### flow:chef-web-refusal-readers
**Criteria:** CHEF-C-011.7, CHEF-C-011.4, CHEF-C-010.2
**Preconditions:** base and final builds, each with the same browser driver session steps; the queue filled to `value:mgen.queue.max_jobs` with comfy-stub holding; a finished forced reply in C1 whose card is shown; the workflow's steps limit narrowed below the parent's range through the manifest seam so only the daemon refuses a steps value; model-script holding its first chunk for the in-flight case. The live region log is recorded.
**Steps:**
```yaml
- ui: {type: "/image a red fox", into: {id: chat.composer.input}}
- ui: {press: {id: chat.composer.send}}
- assertVisible: {id: chat.composer.notice, text: "${string:mgen.error.queue_full}"}
- assertText: {id: chat.composer.input, text: "/image a red fox"}
- ui: {press: {id: mgch.card.retry}}
- assertLiveRegion: {text: "${string:mgen.error.queue_full}"}
- ui: {press: {id: mgch.panel.open}}
- ui: {type: "a red fox", into: {id: mgch.panel.prompt}}
- ui: {type: "the narrowed limit plus one", into: {id: mgch.panel.steps}}
- ui: {press: {id: mgch.panel.generate}}
- assertVisible: {id: mgch.panel.field_error, within: mgch.panel}
- ui: {press: {id: mgch.panel.close}}
- api: {call: send, as: owner, conversation: C1, body: {content: "hold the chat"}, keepOpen: true}
- ui: {type: "second question", into: {id: chat.composer.input}}
- ui: {press: {id: chat.composer.send}}
```
**Observed:** for every step the page shows the same text in the same place in the base and final runs: the composer notice reads `${string:mgen.error.queue_full}` and the typed text stays (forced-send reader, CHEF-C-011.7); the card's Retry announces the same reason (part Retry reader, CHEF-C-011.4); the panel marks the steps field with the same field error text (forced-send reader's `fields`); the in-flight send shows the same reply-follow behaviour and live region text, and no new message (model-turn reader, CHEF-C-010.2). The live region logs of the two runs are equal for these steps. A Save & Resend of a question no longer on the shown branch (changed in a second tab first) puts the typed text back into the composer in both runs (the `stale_message` branch). Vector `chef_refusal_reading` rr-001 to rr-011 fixes each reader's code, text and fields for the old and new bodies.

### inspect:chef-refusal-reader-inventory
**Criteria:** CHEF-C-011.7
**Preconditions:** the repository inspector at the base and final commits.
**Procedure:** in the web UI source, list every place that reads the `error` object of a response from a chat route (`/api/v1/conversations/...`: send, continue, part Retry), whether through a shared request helper or directly: reads of `error.code`, `error.category`, `error.reason`, `error.message`, `error.fields`, and branches on an error's code. Map each to the reader kind of vector `chef_refusal_reading` (forced_send, part_retry, model_turn) and to the step of flow:chef-web-refusal-readers that drives it.
**Observed:** every reader found on either commit maps to a reader kind and a flow step; a reader added on the branch that no step drives, or one that reads `error.code` expecting a `mgen.error.` key, fails. At the base commit the list is: `lib/mgch-api.ts` refusal reading (forced send, Retry), `lib/chat-api.ts` send and continue readers and their `stale_message` and toast consumers. The model-turn reader of a media refusal (a forced Regenerate or Save & Resend) maps to flow:chef-web-forced-continue-refusal.

### flow:chef-web-forced-continue-refusal
**Criteria:** CHEF-C-011.8
**Preconditions:** base and final builds, each with the same browser driver session steps; the manifest seam adds a text to video workflow beside the shipped text to image one; tab B1 on C1, where `/image a red fox` and then `/video waves` were answered with finished forced replies (comfy-stub rendered both); then comfy-stub holds every render and the queue is filled to `value:mgen.queue.max_jobs`; a remote browser tab B2 on C2 with the remote-access credential granted `models:use` without `media:generate`, where the owner earlier answered `/video waves` (forced reply finished). net-capture records the continue requests and their answers. The live region log is recorded.
**Steps:**
```yaml
- ui: {in: B1, press: {id: chat.message.regenerate, within: chat.message.assistant, last: true}}
- assertLiveRegion: {in: B1, text: "${string:mgen.error.queue_full}"}
- ui: {in: B1, press: {id: chat.message.edit, within: chat.message.user, message: "/image a red fox"}}
- ui: {in: B1, type: "/image a grey wolf", into: focused}
- ui: {in: B1, press: {id: chat.message.edit_save}}
- assertLiveRegion: {in: B1, text: "${string:mgen.error.queue_full}"}
- assertText: {in: B1, focused: true, text: "/image a grey wolf"}
- ui: {in: B2, press: {id: chat.message.edit, within: chat.message.user, message: "/video waves"}}
- ui: {in: B2, type: "/video calm waves", into: focused}
- ui: {in: B2, press: {id: chat.message.edit_save}}
- assertLiveRegion: {in: B2, text: "the error.message of the captured 403 answer"}
- api: {call: send, as: owner, conversation: C1, body: {content: "hold the chat"}, keepOpen: true}
- ui: {in: B1, press: {id: chat.message.regenerate, within: chat.message.assistant, last: true}}
```
**Observed:** in the final run the Regenerate of the forced `/video` reply (refused 429 `queue_full`) adds one toast to the live region log reading `${string:mgen.error.queue_full}`; the Save & Resend of the `/image` question (refused 429) adds one toast reading `${string:mgen.error.queue_full}`, and the edit stays open with the typed text; in B2 the Save & Resend of the `/video` question (refused 403 `permission_denied`) adds one toast equal to the captured answer's `error.message`, the parent's reason naming `media:generate` (CHEF-C-011.8, vector `chef_refusal_reading` rr-013 and rr-014). Negative: no toast of the final run reads "Request failed with status 429." or "Request failed with status 403."; the base run of the same steps toasts exactly those texts at the same points (rr-012, rr-015), so the check fails on the base commit. Every other observation is equal between the runs: one toast per refusal, no new message or version in either chat (the conversation read is unchanged), and the edit stays open. Concurrent: the Regenerate pressed while a chat reply streams is refused as a chat refusal and toasts the same `generation_in_flight` message in both runs (rr-008), so the change touches media refusals only. The `stale_message` Save & Resend keeps its base behaviour (flow:chef-web-refusal-readers).

### flow:chef-tool-args-parsed
**Criteria:** CHEF-C-020.1, CHEF-C-020.2
**Preconditions:** base and final builds; model-script with tool calls; tool policy for `generate_image` set to ask; a test tool with no parameters offered to the chat (the parent's tool fixtures), whose calls the log probe records.
**Steps:**
```yaml
- api: {call: send, as: owner, conversation: C1, body: {content: "draw"}, script: [{call: generate_image, args_text: "{\"prompt\": \"a cat\"}"}]}
- assertVisible: {id: chat.tool_approval.bar}
- ui: {press: {id: chat.tool_approval.allow_once}}
- api: {call: send, as: owner, conversation: C1, body: {content: "run it"}, script: [{call: no_parameter_tool, args_text: ""}]}
```
**Observed:** the `generate_image` call reaches the approval bar and, once allowed, submits one job whose requested prompt is "a cat" (CHEF-C-020.1); the empty-argument call runs with no arguments and its result reaches the model (CHEF-C-020.2). Both equal the base build's outcome. Vectors `chef_tool_args` ta-001, ta-002 and ta-009.

### flow:chef-tool-args-unparseable
**Criteria:** CHEF-C-021.1, CHEF-C-021.2, CHEF-C-021.3, CHEF-C-021.4, CHEF-C-021.5, CHEF-C-021.6, CHEF-C-021.7
**Preconditions:** final build; model-script with tool calls; `web_search` offered with a search stub that records queries; "Log prompts and responses" off, then on; the log probe; contract client to list jobs; tab B1 on C1.
**Steps:**
```yaml
- api: {call: send, as: owner, conversation: C1, body: {content: "draw"}, script: [{call: generate_image, args_text: "{\"prompt\": \"a cat\""}, {call: generate_image, args_text: "{\"prompt\": \"a dog\"}"}, {round: 2, text: "Done."}]}
- assertNotVisible: {id: chat.tool_approval.bar, while: first_call}
- assertVisible: {id: chat.tool_call.failed, within: chat.message.assistant}
- api: {call: send, as: owner, conversation: C1, body: {content: "long"}, script: [{call: generate_image, args_text: {prefix: "{\"prompt\": \"", repeat: "a", times: 300}}]}
- api: {call: send, as: owner, conversation: C1, body: {content: "search"}, script: [{call: web_search, args_text: "{query: cats}"}]}
```
**Observed:** for the first call no approval bar is shown and no job is created by it (job list before and after, CHEF-C-021.1); model-script's next request holds a tool result for that call starting "Error: the arguments of generate_image are not valid JSON" and quoting `{"prompt": "a cat"` (CHEF-C-021.2); the reply's tool call for it is shown failed (`chat.tool_call.failed`) with the same text (CHEF-C-021.4); the second call in the round reaches approval and, allowed, creates its job (CHEF-C-021.5); model-script receives a second round and the reply ends with "Done." (CHEF-C-021.7). The long call's quoted text is cut to `value:chef.tool_args.excerpt_chars` characters (CHEF-C-021.3). The search stub records no query (CHEF-C-021.6). With prompt logging off no daemon log line written during the steps holds the argument text; with it on, only the existing prompt log holds it. Interruption: a Stop pressed while the round's first call runs means the unparseable call after it is neither answered nor shown failed (the stop check comes first). Concurrency: two unparseable calls in one round are each answered with their own text. Vectors `chef_tool_args` ta-003 to ta-008 and ta-010.

### inspect:chef-parser-fixture-equivalence
**Criteria:** CHEF-C-030.6, CHEF-C-030.4, CHEF-C-030.5
**Preconditions:** the repository inspector; the parser module of the base commit and of the final commit loaded side by side in one test process; the parser's fixture set (every model output string in the base commit's parser tests and the `chef_reply_hold` vector inputs, joined).
**Procedure:** feed each output to both parsers whole, one character per chunk and in chunks of 7, then end the stream; join each parser's reasoning and content.
**Observed:** for every output and split the joined reasoning and content of the final parser equal the base parser's (CHEF-C-030.6), including outputs with a `<think>` after the opening window (CHEF-C-030.4) and outputs ending mid-tag (CHEF-C-030.5). A difference names the output, split and both results.

### inspect:chef-parser-hold-from-tags
**Criteria:** CHEF-C-031.4, CHEF-C-031.1, CHEF-C-031.3
**Preconditions:** the repository inspector at the final commit; the parser built with its tag list plus one extra 40-character opener (vector rh-013's tags), the only change.
**Procedure:** read the parser source for hold lengths; feed the vector `chef_reply_hold` inputs to the parser read by read and compare each read's releases.
**Observed:** no hold or window length is written as a number; each is computed from the tag list of its phase (CHEF-C-103). Every read releases exactly the vector's `reads` and `end` (rh-001 to rh-018); with the extra opener split at character 35 the opener is recognised (CHEF-C-031.4). Negative control: the base parser releases nothing for rh-010 (`Hello`) and rh-012 (`abc`) in that read.

### flow:chef-reply-text-early
**Criteria:** CHEF-C-031.1, CHEF-C-031.2, CHEF-C-031.3
**Preconditions:** final and base builds; model-script scripted `[{text: "Hello", hold: true}, {text: " world"}]`; a second script `[{text: "Hi <thi", hold: true}, {text: "nk>x</think>y"}]`; a third `[{text: "<think>"}, {text: "abc", hold: true}, {text: "</think>z"}]`; tab B1 on C1.
**Steps:**
```yaml
- ui: {type: "hello", into: {id: chat.composer.input}}
- ui: {press: {id: chat.composer.send}}
- assertText: {id: chat.reply.text, text: "Hello", whileHeld: true}
- stub: {release: model_script}
- assertText: {id: chat.reply.text, text: "Hello world"}
```
**Observed:** while model-script holds after `Hello`, the reply shows "Hello" (CHEF-C-031.1; the base build shows nothing until more than 29 characters). With the second script, "Hi " is shown while held and `<thi` is not; after release the reasoning shows "x" and the reply "Hi y" (CHEF-C-031.2). With the third, the reasoning shows "abc" while held (CHEF-C-031.3). The same is read on the turn stream by the chat client (delta frames before the release).

### flow:chef-telemetry-best-effort
**Criteria:** CHEF-C-040.1, CHEF-C-040.2, CHEF-C-040.3
**Preconditions:** base and final builds; telemetry consent on with telemetry capture; the log probe.
**Steps:**
```yaml
- fs: {makeReadOnly: telemetry_folder}
- api: {call: send, as: owner, conversation: C1, body: {content: "hi"}, script: [{text: "Hello."}]}
- fs: {restore: telemetry_folder}
- fs: {write: {queued_event: "corrupt.json", bytes: "{not json"}, also: [valid_event_1, valid_event_2]}
- run: {telemetry_upload_once: true}
- run: {ingest: {storage: failing}, save: ingest_answer}
```
**Observed:** the turn completes with its reply and no error frame, toast or failed status (CHEF-C-040.1); the corrupt queued file is gone and both valid events reach telemetry capture (CHEF-C-040.2); the ingest answers its client with the base build's status and body (CHEF-C-040.3). No log line is written for any of these expected failures. Vectors `chef_failure_outcome` fo-001 to fo-005.

### flow:chef-telemetry-unexpected-logged
**Criteria:** CHEF-C-041.1, CHEF-C-041.2, CHEF-C-041.3, CHEF-C-041.4
**Preconditions:** final build; telemetry consent on; three queued events with known field values (machine ID, event names, a log text); fault injection makes the uploader's transport throw an error with message "injected upload failure"; a test clock.
**Steps:**
```yaml
- run: {telemetry_upload_once: true}
- repeat: {times: 9, within_s: "value:chef.telemetry.log_interval_s minus 10", do: {run: {telemetry_upload_once: true}}}
- clock: {advance_s: "value:chef.telemetry.log_interval_s"}
- run: {telemetry_upload_once: true}
- fs: {remove: telemetry_local_file}
- run: {telemetry_read_local: true}
```
**Observed:** the first upload writes one daemon log line naming the upload step, the error name and "injected upload failure" (CHEF-C-041.1); the line holds none of the queued events' field values, the machine ID or log text (CHEF-C-041.2); the ten failures within the interval write one line in total (CHEF-C-041.3), and the failure after the interval writes a second; reading the removed file writes no line (CHEF-C-041.4). No caller sees an error. Vectors `chef_log_gate` lg-001 to lg-004 and `chef_failure_outcome` fo-006.

### flow:chef-skill-known-outcomes
**Criteria:** CHEF-C-042.1, CHEF-C-042.2, CHEF-C-042.3
**Preconditions:** base and final builds; skill driver; chat C1 with a finished exchange; a skill `fox-drawing` seeded in the library.
**Steps:**
```yaml
- engine: {unload: chat_model}
- api: {call: save_skill_from_conversation, conversation: C1, save: no_model}
- engine: {load: model_script, script: [{text: "{\"name\": \"x\", "}]}
- api: {call: save_skill_from_conversation, conversation: C1, save: cut_json}
- engine: {load: model_script, script: [{text: "{\"name\": \"fox-drawing\", \"procedure\": \"draw\"}"}]}
- api: {call: save_skill_from_conversation, conversation: C1, save: existing}
```
**Observed:** `no_model` fails with "Could not write a skill: No model loaded." (CHEF-C-042.1); `cut_json` ends done with "No clear reusable skill found in this conversation." (CHEF-C-042.2); `existing` ends done and the `fox-drawing` skill file's bytes are unchanged (CHEF-C-042.3). The same through the in-chat `save_skill` tool. Each equals the base build's line. Vectors fo-007 to fo-011.

### flow:chef-skill-unexpected-failure
**Criteria:** CHEF-C-043.1, CHEF-C-043.2, CHEF-C-043.3
**Preconditions:** final build; skill driver; log probe; fault injection on the skill task's model answer read.
**Steps:**
```yaml
- inject: {at: skill_model_answer_read, throw: {error: "injected read failure"}}
- api: {call: save_skill_from_conversation, conversation: C1, save: thrown_error}
- inject: {at: skill_model_answer_read, throw: {value: "plain thrown text"}}
- api: {call: save_skill_from_conversation, conversation: C1, save: thrown_value}
```
**Observed:** `thrown_error` fails with a line holding "injected read failure" (CHEF-C-043.1); `thrown_value` fails with a line holding "plain thrown text", not "skill save failed" (CHEF-C-043.2); neither says "No clear reusable skill found". The daemon log holds a line for each failure naming the skill task, with the error's stack for the error object (CHEF-C-043.3). Vectors fo-012 to fo-015.

### flow:chef-learn-folder-errors
**Criteria:** CHEF-C-044.1, CHEF-C-044.2
**Preconditions:** base and final builds; folder fixture with three skill text files, one unreadable; model-script answering a valid skill for each file; skill driver.
**Steps:**
```yaml
- api: {call: learn_folder, folder: $folder_fixture, save: partial}
- inject: {at: learn_folder_file_read, file: "second.md", throw: {error: "injected file failure"}}
- api: {call: learn_folder, folder: $folder_fixture, save: failed}
```
**Observed:** `partial` learns skills from the two readable files and ends as on the base build (CHEF-C-044.1); `failed` fails the learn-folder task with a line holding "injected file failure" (CHEF-C-044.2) and the daemon log records it. Vectors fo-016 to fo-018.

### contract:chef-held-chat-refusals
**Criteria:** CHEF-C-050.1, CHEF-C-050.2
**Preconditions:** base and final builds; chat client; model-script holding its first chunk; a chat C2 with enough history for manual compaction, its compaction held by a slow chat model load.
**Steps:**
```yaml
- api: {call: send, as: owner, conversation: C1, body: {content: "first"}, keepOpen: true}
- api: {call: send, as: owner, conversation: C1, body: {content: "second"}, save: during_reply}
- api: {call: continue, as: owner, conversation: C1, body: {regenerate: true}, save: regenerate_during_reply}
- api: {call: compact, as: owner, conversation: C2, keepOpen: true}
- api: {call: send, as: owner, conversation: C2, body: {content: "third"}, save: during_compaction}
```
**Observed:** `during_reply` and `regenerate_during_reply` answer 409 `generation_in_flight`, and C1 gains no message (message count before and after, CHEF-C-050.1); `during_compaction` answers 409 `compaction_in_progress` and C2 gains no message (CHEF-C-050.2). Equal to the base build. Vectors `chef_claims` cl-001 and cl-002.

### flow:chef-slot-race
**Criteria:** CHEF-C-051.1, CHEF-C-051.2, CHEF-C-051.3
**Preconditions:** final build (and base for the delay case's negative control); chat client; idle chat C3; two fixture images; fault injection `delay_before_claim_ms` set to 200.
**Steps:**
```yaml
- parallel:
    - api: {call: send, as: owner, conversation: C3, body: {content: "one", images: [img1]}, save: a}
    - api: {call: send, as: owner, conversation: C3, body: {content: "two", images: [img2]}, save: b}
- inject: {at: before_slot_claim, delay_ms: 200}
- parallel:
    - api: {call: send, as: owner, conversation: C3, body: {content: "three"}, save: c}
    - api: {call: send, as: owner, conversation: C3, body: {content: "four"}, save: d}
```
**Observed:** of `a` and `b`, exactly one streams a reply and the other answers 409 `generation_in_flight`; C3 holds one new question and one reply (CHEF-C-051.1). With the delay, `c` and `d` again end with one reply and one 409 (CHEF-C-051.2); on the base build with the same delay the negative control can end with two replies or a broken slot. The refused send's answer does not change which turn holds C3: the holding turn's Stop still stops it and its reply completes (CHEF-C-051.3). Repeated 20 times per case. Vectors cl-003 and cl-004.

### flow:chef-forced-key-repeat
**Criteria:** CHEF-C-052.1, CHEF-C-052.2
**Preconditions:** base and final builds; chat client; contract client to list jobs; comfy-stub renders 5 steps at 100 ms.
**Steps:**
```yaml
- api: {call: send, as: owner, conversation: C1, body: {content: "/image a fox", requestKey: r1}, save: first}
- waitForEvent: {job: $first.job, end: true}
- api: {call: send, as: owner, conversation: C1, body: {content: "/image a fox", requestKey: r1}, save: again}
- parallel:
    - api: {call: send, as: owner, conversation: C1, body: {content: "/image a cat", requestKey: r2}, save: x}
    - api: {call: send, as: owner, conversation: C1, body: {content: "/image a cat", requestKey: r2}, save: y}
```
**Observed:** `again` returns the reply ID and job ID of `first`, and C1 holds one reply for r1 (CHEF-C-052.1); `x` and `y` make one job and one reply between them, both answering its IDs (CHEF-C-052.2). Equal to the base build. Vectors cl-005 and cl-006.

### flow:chef-forced-key-overlap
**Criteria:** CHEF-C-053.1
**Preconditions:** final build; chat client; the first send of key r3 refused after it started (comfy-stub stopped so the first submit is refused `backend_unreachable` at accept, then started again); comfy-stub holding renders.
**Steps:**
```yaml
- parallel:
    - api: {call: send, as: owner, conversation: C1, body: {content: "/image a fox", requestKey: r3}, save: s1}
    - api: {call: send, as: owner, conversation: C1, body: {content: "/image a fox", requestKey: r3}, startAfter: s1_under_way, save: s2}
    - api: {call: send, as: owner, conversation: C1, body: {content: "/image a fox", requestKey: r3}, startAfter: s1_under_way, save: s3}
```
**Observed:** C1 holds at most one stored reply for r3 and the job list holds at most one job for it; `s2` and `s3` answer the same reply when one is stored. Repeated 20 times. Vectors cl-007 and cl-008.

### flow:chef-forced-key-restart
**Criteria:** CHEF-C-053.2
**Preconditions:** final build; a forced send with key r4 answered and stored in C1.
**Steps:**
```yaml
- daemon: {restart: real_stop}
- api: {call: send, as: owner, conversation: C1, body: {content: "/image a fox", requestKey: r4}, save: after_restart}
```
**Observed:** `after_restart` returns the stored reply's ID and job ID; the job list gains no job and comfy-stub records no new prompt. Vector cl-009.

### flow:chef-two-daemons
**Criteria:** CHEF-C-053.3
**Preconditions:** final build; two daemons in one process, D1 and D2, each with its own test-backend holding renders and a chat; the same client request key r5.
**Steps:**
```yaml
- parallel:
    - api: {call: send, daemon: D1, as: owner, body: {content: "/image a fox", requestKey: r5}, save: one}
    - api: {call: send, daemon: D2, as: owner, body: {content: "/image a fox", requestKey: r5}, save: two}
```
**Observed:** each daemon stores its own reply and makes its own job; neither answer waits for the other (both answer while the other's render is still held). Vector cl-010.

### inspect:chef-registry-in-wiring
**Criteria:** CHEF-C-053.4
**Preconditions:** the repository inspector at the final commit.
**Procedure:** search the daemon source for module-level mutable state holding forced sends or request keys (module-scope `Map`, `WeakMap`, `Set` or `let` in the chat and chat media modules), and read where the forced-send registry and the chat slot claim are created and used.
**Observed:** no module-level registry of forced sends exists; the registry is created by the daemon's wiring next to the chat in-flight state and reached through it (CHEF-C-053.4). The slot claim and the registry claim each take or answer in one synchronous step, with no await between the check and the registration, and the send, continue and regenerate routes call the claim instead of a busy read followed by a later claim (CHEF-C-105). Negative control: the base commit's `underWay` WeakMap fails.

### flow:chef-engine-unreachable-refused
**Criteria:** CHEF-C-060.1, CHEF-C-060.2
**Preconditions:** base and final builds; contract client; engine-stub scripts; the input fixture `input-4x4.png`.
**Steps:**
```yaml
- stub: {comfy: answer_nothing}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "a fox"}, save: unreachable}
- waitForEvent: {job: $unreachable, end: true}
- stub: {comfy: {prompt: {status: 400, error_type: prompt_outputs_failed_validation, node_errors: {"6": {}}}}}
- api: {call: submit, as: owner, body: {mode: image_to_image, prompt: "a fox", input_image: input-4x4.png}, save: refused}
- waitForEvent: {job: $refused, end: true}
```
**Observed:** `unreachable` fails `backend_unreachable` with `${string:mgen.error.backend_unreachable}` (CHEF-C-060.1); `refused` fails `backend_failed` and comfy-stub records a delete of the uploaded input (CHEF-C-060.2). Equal to the base build. Vectors `chef_engine_failure` ef-001, ef-002, ef-009.

### flow:chef-engine-upload-refused
**Criteria:** CHEF-C-061.1
**Preconditions:** final build (base for the negative control); engine-stub answers 400 to the input upload.
**Steps:**
```yaml
- stub: {comfy: {upload: {status: 400}}}
- api: {call: submit, as: owner, body: {mode: image_to_image, prompt: "a fox", input_image: input-4x4.png}, save: job}
- waitForEvent: {job: $job, end: true}
```
**Observed:** the job ends `backend_failed` and its reason names the upload and 400; comfy-stub records no prompt. The base build ends it `backend_unreachable`. Vectors ef-003 and ef-010.

### flow:chef-engine-prompt-unanswered
**Criteria:** CHEF-C-062.1, CHEF-C-062.2
**Preconditions:** final build; engine-stub accepts the upload and never answers the prompt; the client's prompt deadline shortened for the test build; log probe.
**Steps:**
```yaml
- stub: {comfy: {upload: accept, prompt: never_answer}}
- api: {call: submit, as: owner, body: {mode: image_to_image, prompt: "a fox", input_image: input-4x4.png}, save: one}
- waitForEvent: {job: $one, end: true}
- stub: {comfy: {upload: accept, prompt: never_answer, delete: {status: 500}}}
- api: {call: submit, as: owner, body: {mode: image_to_image, prompt: "a fox", input_image: input-4x4.png}, save: two}
- waitForEvent: {job: $two, end: true}
```
**Observed:** `one` fails `backend_unreachable` and comfy-stub records a delete of the uploaded name (CHEF-C-062.1); for `two` the delete answer is 500, the daemon log names the upload, and the job still ends `backend_unreachable` (CHEF-C-062.2). Vectors ef-004 to ef-006.

### flow:chef-engine-refusal-reason
**Criteria:** CHEF-C-063.1, CHEF-C-063.2
**Preconditions:** final build; engine-stub refuses the prompt with error type `prompt_outputs_failed_validation` and node errors for nodes 6 and 3 whose inputs echo the request's prompt text "a red fox in snow" and the seed; fault injection on the image engine client call; log probe.
**Steps:**
```yaml
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "a red fox in snow", seed: 424242}, save: refused}
- waitForEvent: {job: $refused, end: true}
- inject: {at: image_engine_client_call, throw: {error: "injected client failure"}}
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "a fox"}, save: other}
- waitForEvent: {job: $other, end: true}
```
**Observed:** `refused`'s reason, read through the job status read and the job record, passes judge `chef_refusal_reason_judge` with the refusal and request values ["a red fox in snow", "424242"] (CHEF-C-063.1); `other` fails `backend_failed`, not `backend_unreachable`, and the daemon log holds the error with its stack (CHEF-C-063.2). Judge cases rj-001 to rj-004 fix pass and fail; vectors ef-007 and ef-008.

### flow:chef-manifest-ignored-field
**Criteria:** CHEF-C-070.1, CHEF-C-070.2
**Preconditions:** base and final builds; a manifest workflow `no-negative` version 1 for text to image that leaves negative prompt unmapped, given through the workflows manifest seam and made active; comfy-stub; chat client; tab B1.
**Steps:**
```yaml
- api: {call: send, as: owner, conversation: C1, body: {content: "/image a fox", negative_prompt: "blur", requestKey: n1}, save: forced}
- waitForEvent: {job: $forced.job, end: true}
- api: {call: job_status, job: $forced.job, save: record}
- ui: {press: {id: mgch.result.details}}
- assertVisible: {id: mgch.result.details_panel}
```
**Observed:** the job ends `done`; its record lists `negative_prompt` as ignored and names workflow `no-negative` and version 1 (CHEF-C-070.1); Details of the generation part lists the ignored field and the workflow as MGCH-C-038.2 requires (CHEF-C-070.2). Equal to the base build run through the same manifest seam.

### contract:chef-engine-graph-from-workflow
**Criteria:** CHEF-C-071.1
**Preconditions:** final build; the shipped text to image workflow's graph (its manifest file) and mapping; comfy-stub recording prompts.
**Steps:**
```yaml
- api: {call: submit, as: owner, body: {mode: text_to_image, prompt: "a fox", seed: 7, steps: 12, size: "512x512"}, save: job}
- waitForEvent: {job: $job, end: true}
```
**Observed:** the prompt comfy-stub received equals the workflow's graph with the job's mapped values (prompt, seed, steps, width, height) set at the mapped node inputs, and nothing else changed.

### inspect:chef-no-builtin-graph
**Criteria:** CHEF-C-071.2
**Preconditions:** the repository inspector at the final commit.
**Procedure:** read the media boot options type; search the daemon source (tests excluded) for a graph built in code and for checkpoint file names (`.safetensors`, `.ckpt`) in graph-building code; search for the field-list resolution of the old override.
**Observed:** the media boot options offer no workflow list; no daemon source builds a graph naming a fixed checkpoint file; the field-list resolution is gone. The base commit fails (`comfyui-graph.ts`, `MediaBootOptions.workflows`).

### flow:chef-job-without-graph
**Criteria:** CHEF-C-071.3
**Preconditions:** final build; a test-only seam that hands the local backend a job record with no graph fixed on it; comfy-stub recording requests.
**Steps:**
```yaml
- inject: {at: local_backend_handover, job: {mode: text_to_image, graph: null}}
- waitForEvent: {job: $injected, end: true}
```
**Observed:** the job fails `backend_failed`; comfy-stub records no prompt and no upload.

### flow:chef-availability-watch
**Criteria:** CHEF-C-080.1, CHEF-C-080.2
**Preconditions:** base and final builds; comfy-stub stopped; an event stream subscriber S1 recording to the event log, making no other read; the workflows availability watch interval of the build.
**Steps:**
```yaml
- subscribe: {as: owner, save: S1}
- stub: {comfy: start}
- waitForEvent: {subscriber: S1, name: mgen.availability, within: "watch interval plus 1 s"}
- unsubscribe: {subscriber: S1}
- wait: {intervals: 3}
```
**Observed:** S1 receives exactly one `mgen.availability` with state `ready` within the watch interval, with no client read in between (CHEF-C-080.1); with no subscriber for three watch intervals comfy-stub records no health request from the watch (CHEF-C-080.2). Equal to the base build. Vector ao-001.

### flow:chef-availability-single-publish
**Criteria:** CHEF-C-081.1, CHEF-C-081.2
**Preconditions:** final build (base for the negative control); comfy-stub stopped; subscriber S1; contract client.
**Steps:**
```yaml
- subscribe: {as: owner, save: S1}
- stub: {comfy: start}
- parallel:
    - api: {call: status_read, as: owner, save: status}
    - api: {call: availability_read, as: owner, save: availability}
- wait: {intervals: 1}
- api: {call: status_read, as: owner, save: after}
```
**Observed:** S1 receives exactly one `mgen.availability` for the start (CHEF-C-081.1); `after`'s availability equals that event's state (CHEF-C-081.2). Repeated 20 times; the base build can publish twice. Vectors ao-002, ao-003, ao-005 to ao-007.

### flow:chef-availability-forwarding
**Criteria:** CHEF-C-081.3
**Preconditions:** final build; link-pair, F subscribed (S2) and the link proxy open.
**Steps:**
```yaml
- link: {cut: proxy}
- waitForEvent: {subscriber: S2, name: mgen.availability, state: forward_unreachable}
- api: {call: status_read, daemon: F, as: owner, save: status}
- api: {call: submit, daemon: F, as: owner, body: {mode: text_to_image, prompt: "a fox"}, save: refused}
```
**Observed:** S2 receives `forward_unreachable` exactly once through the cut, the status read, and the refused submit; the status read answers `forward_unreachable`. Vector ao-004.

### inspect:chef-one-availability-publisher
**Criteria:** CHEF-C-081.4
**Preconditions:** the repository inspector at the final commit.
**Procedure:** search the daemon source (tests excluded) for every publish of `mgen.availability`, and for where the status board gets its availability.
**Observed:** exactly one daemon module publishes `mgen.availability`, the availability owner created in the media wiring; the status board reads from it and keeps no copy of its own (CHEF-C-108). The base commit fails (two publishers).

### flow:chef-availability-page-surfaces
**Criteria:** CHEF-C-081.5
**Preconditions:** final build; comfy-stub stopped; tab B1 on C1 with the header chip shown, the status panel open (`mgen.status.panel`) and the generation panel open showing its setup card.
**Steps:**
```yaml
- stub: {comfy: start}
- waitForEvent: {subscriber: B1, name: mgen.availability}
- assertVisible: {id: mgen.status.chip}
- assertText: {id: mgen.status.backend_state, within: mgen.status.panel}
- assertNotVisible: {id: mgch.setup_card, within: mgch.panel}
- stub: {comfy: stop}
- waitForEvent: {subscriber: B1, name: mgen.availability}
- assertVisible: {id: mgch.setup_card.message, within: mgch.panel}
```
**Observed:** after one event, the chip, the status panel's backend state and the generation panel's setup card all show the event's state with no page read between (net-capture shows no status request), and they agree after the stop too.

### contract:chef-whoami
**Criteria:** CHEF-C-090.1, CHEF-C-090.2, CHEF-C-090.3, CHEF-C-090.4
**Preconditions:** final build with LAN access on; the host's own page credential (local browser); a remote-access token granted `config:read` only; a remote caller with no credential and one with a revoked token.
**Steps:**
```yaml
- api: {call: whoami, as: host_page, save: host}
- api: {call: whoami, as: remote_config_read, save: reader}
- api: {call: whoami, as: remote_no_credential, save: anonymous}
- api: {call: whoami, as: remote_revoked, save: revoked}
- api: {call: settings_read, as: remote_no_credential, save: settings_anonymous}
```
**Observed:** `host` answers `{capabilities: [...]}` holding `config:write` (CHEF-C-090.1); `reader` holds `config:read` and not `config:write` (CHEF-C-090.2); `anonymous` and `revoked` are refused with the status and body `settings_anonymous` gets on another `/api/v1/` route (CHEF-C-090.3). No answer holds a token, key, key prefix, hash, app secret or any value of the daemon's key store: every answer's keys are only `capabilities`, and every list entry is a capability name the daemon's capability check knows (CHEF-C-090.4). Each list equals the capabilities the daemon's own check grants that caller (vector ca-008 for the host page).

### flow:chef-config-access-page
**Criteria:** CHEF-C-091.1, CHEF-C-091.2, CHEF-C-091.3, CHEF-C-091.4
**Preconditions:** base and final builds; desktop media host D with a media model download row present and a workflow imported; a remote browser on D with a token granted `config:read` but not `config:write` (R1), one with `config:read` and `config:write` (R2), and one whose whoami read is made to fail by net-capture's fault rule (R3); a fourth with `config:write` whose settings read is refused by a fault rule (R4).
**Steps:**
```yaml
- ui: {as: R1, open: "Settings > Media generation"}
- assertVisible: {id: mgwf.section}
- assertNotVisible: {id: mgwf.import.action, within: mgwf.section}
- assertNotVisible: {id: mgwf.workflow.edit, within: mgwf.workflow.item}
- ui: {as: R1, open: "Models > Downloads"}
- assertNoActions: {within: downloads.item, row: media_model}
- ui: {as: R2, open: "Settings > Media generation"}
- assertVisible: {id: mgwf.import.action, within: mgwf.section}
- ui: {as: R2, open: "Models > Downloads"}
- assertActions: {within: downloads.item, row: media_model}
- ui: {as: R3, open: "Settings > Media generation"}
- assertNotVisible: {id: mgwf.import.action, within: mgwf.section}
- ui: {as: R4, open: "Settings > Media generation"}
- assertVisible: {id: mgwf.import.action, within: mgwf.section}
```
**Observed:** R1 sees the Workflows section read-only (no import, edit, delete, choose-active, model download or remove action) and the media model rows with no actions (CHEF-C-091.1; on the base build R1 is offered them); R2 is offered the write actions and row actions (CHEF-C-091.2); R3 sees read-only and no row actions, as on the base build (CHEF-C-091.3); R4 is offered write actions although its settings read failed, and R1 is not although its settings read succeeded (CHEF-C-091.4). Before the credential read answers (held by a delay rule) no write action is shown. The page reads whoami once per session (net-capture: one request across both screens). Vectors `chef_config_access` ca-001 to ca-007.

### flow:chef-input-reference
**Criteria:** CHEF-C-095.1, CHEF-C-095.2
**Preconditions:** base and final builds; model-script with tool calls; an image M1 generated earlier in C1 and an image M2 generated in another chat C4.
**Steps:**
```yaml
- api: {call: send, as: owner, conversation: C1, body: {content: "edit it"}, script: [{call: generate_image, args: {prompt: "make it blue", input_image: $M1}}]}
- api: {call: send, as: owner, conversation: C1, body: {content: "edit that"}, script: [{call: generate_image, args: {prompt: "make it red", input_image: $M2}}]}
```
**Observed:** the first call submits a job whose input is M1 (CHEF-C-095.1); the second is refused `invalid_input` naming the input image and creates no job (CHEF-C-095.2). The same with a forced send naming each. Equal to the base build.

### inspect:chef-media-port-no-query
**Criteria:** CHEF-C-095.3
**Preconditions:** the repository inspector at the final commit.
**Procedure:** search the chat's media port module for query text and database handle use; read the media repository's interface.
**Observed:** the chat's media port holds no query text and no database handle; it calls a media repository read answering whether a chat references a media item (CHEF-C-110). The base commit fails (its `SELECT ... FROM media_refs`).
