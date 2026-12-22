# Seam plan · media-generation/chat · web-typescript

Bound to approved shared contract revision 15 of media-generation/chat (`specs/media-generation/chat/common.md`, `web.md`, `validation/`), target revision 2, phase implementation. 147 criteria: every live `MGCH-C-*` sub-criterion plus `MGCH-W-001.1` to `MGCH-W-003.2`. Android (`android.md`, `MGCH-A-*`) is excluded.

Branch `dexter/media-generation-chat-web-typescript`, cut from the verified parent branch `dexter/media-generation-web-typescript` at `1db21b18`. The parent's daemon media module (`turbollm/src/media/`), queue, store, reference index, event hub, GPU hold, model hold and status UI exist there and are consumed through the parent's contract surface only (`specs/media-generation/common.md`, Contract surface for consumers).

This is a plan only. No production code or tests were written. What I ran: `git merge --ff-only dexter/media-generation-chat-web-typescript` (fast-forward to `1db21b18`), `python3 -B run_dexter.py media-generation/chat --target web-typescript --full`, and read-only `grep`/`sed` over the code and specs. No test, lint or type check was run.

## 1. Assessment of the area

The area is **weak**. New code goes into new modules behind small seams; the weak files get wiring only.

- `turbollm/src/chat/chat-routes.ts` is 1 859 lines. The send handler (`:738-886`) and `/continue` (`:890-1032`) are each about 150 lines of interleaved validation, upstream resolution, persistence and turn body (RP-17, RP-24, accepted by the owner as a future feature). This plan adds **one early branch per handler** that hands off to new modules, and puts every new route in a new file.
- `turbollm/src/chat/generation-core.ts` (1 483 lines): `runGenerationCore` is one function of about 770 lines. It fixes the turn's `upstream` once at the start (`GenerationTurn.upstream`, `:160-178`), which a parked tool turn cannot keep across a model swap (section 7, R1).
- `turbollm/src/chat/db.ts` `ConversationStore` (1 729 lines, RP-7). Messages have no parts column; `timeline` is Code-only (`db.ts:461-463`, `:510-512`).
- `turbollm/web/src/screens/ChatScreen.tsx` (2 184 lines, one component): the composer, the `/` and `@` picker (`:417-436`), the send path (`:946-1135`), the ready rule (`:1266`) and the textarea and Send button (`:2050-2135`) are all inline, with two lint suppression comments for hook dependencies. RP-25 (new).
- `turbollm/web/src/screens/chat/MessageBubble.tsx` (1 252 lines). RP-26 (new).
- `turbollm/src/agents/skills.ts` / `agent-routes.ts` / `skill-jobs.ts`: three paths each derive and write a skill ID with no shared choke point besides `SkillStore.write` (`skills.ts:140-145`). Swallowed read errors in `importSkillsFromFolder` (`:192`, `:198`). RP-28 (new).

The parent's media code (`src/media/`, `web/src/media/`) is **healthy**, and the new chat media code is **greenfield** inside the weak host.

## 2. Shape of the new code

### Daemon: `turbollm/src/chat/media/` (new)

| Module | Layer | Owns | Requirements (vectors) |
|---|---|---|---|
| `domain/tool-offer.ts` | pure | Which of `generate_image` / `generate_video` a turn offers: chat allows tools, model calls tools, per-chat `allowedTools`, credential holds `media:generate`; availability is never an input. | C-001.1/.4/.5/.6, C-101 (`mgch_tool_offer`) |
| `domain/tool-definitions.ts` | pure | The two JSON tool schemas: `prompt` required; `size`, `negative_prompt`, `seed`, `steps`, `workflow`, `input_image`; `length_s` on video only. | C-001.1, C-101 |
| `domain/tool-call.ts` | pure | Mode from tool + `input_image` presence; approval text key (`mgch.tool.approval_image/_video/_edit/_animate`) with the whole prompt. | C-001.2/.3, C-002.1 (`mgch_tool_call`) |
| `domain/tool-result.ts` | pure | The structured tool result from the parent's job record or refusal: `done` / `failed` / `cancelled` (by user) / `interrupted` / `refused`. | C-003.4-.6, C-005.1, C-040.3, C-101 (`mgch_tool_result`) |
| `domain/send-route.ts` | pure | Leading `/image ` / `/video ` with output `auto` → forced; explicit `output`; the one-image rule; which rows are stored. Skills are not an input to the route. | C-010, C-020, C-023, C-103 (`mgch_send_route`, `mgch_leading_token`) |
| `domain/generation-part.ts` | pure | The stored part: `{ partId, origin: 'forced' \| 'tool', toolCallId?, kind: 'owning' \| 'reference', jobId \| null, lastState, requested (mode, prompt, fields, input ref), mediaItems[], refusal?, source? }`. | C-021, C-102, C-111 |
| `domain/reply-parts.ts` | pure | The API view of a reply: ordered text / image / video parts from the message's content, timeline and generation parts. | C-021.1/.2, C-004.1, C-037.3 (`mgch_reply_parts`) |
| `domain/copy-parts.ts` | pure | Fork copy: owning parts become references (same job ID and media item IDs, source origin); references stay. | C-081.3, C-082.1/.2, C-111 (`mgch_copy_parts`) |
| `domain/fork-gate.ts` | pure | Fork allowed unless the model is streaming text into that reply; the fork's copy is never resumed. | C-082.5/.6/.8 (`mgch_fork_gate`) |
| `domain/resubmit.ts` | pure | What Retry and Regenerate submit: same requested fields and input; an empty seed stays empty; Retry keeps the origin, Regenerate uses the new version; neither resumes the model. | C-034.1/.3, C-080.1/.3/.4 (`mgch_resubmit`) |
| `domain/input-reference.ts` | pure | `input_image` accepted only for an image attachment, an image media item whose origin is in this chat, or a reference copied into it; video, deleted, other chat, unknown → `invalid_input` on `input_image`. | C-006.1-.3/.5, C-101 (`mgch_input_reference`) |
| `domain/setup-card.ts` | pure | Which failure categories make a setup card and which settings link it carries. | C-040, C-041, C-105 (`mgch_setup_card`) |
| `chat-media-port.ts` | port | The only door to the parent: `availability()`, `takeSubmission` + `jobs.submit(request, identity)`, `jobs.status`, `jobs.cancel`, a per-job end/progress listener over `MediaEventHub.subscribe`, the model wait state, media read for input bytes. Wraps `deps.media`. | C-101, C-104 |
| `generation-parts-store.ts` | data | Reads and writes `messages.generation_parts` and, **in the same transaction**, the parent's reference rows (`media_refs` kind `job` at creation; the parent promotes them to `media` rows when outputs are stored, `media-repository.ts:170`). | C-021, C-102, C-111, MGEN-C-108 |
| `generate-tools.ts` | service | The two `TurnTool`s of one turn: check the call, resolve `input_image`, submit with origin `{kind:'chat', conversation, message}` and the request key (SF-25), write the part, emit `part_added`, park the turn (R3), wait for the job end (cancel it on Stop), emit `part_done`, return the tool result. | C-001-007, C-101, C-102 |
| `forced-send.ts` | service | `/image`, `/video` and output `image`/`video`: check the credential (`media:generate`), validate and submit **before** anything is stored, then store the user message and the assistant reply with one part atomically; a request-key replay returns the stored triple; refusals store nothing; setup refusals store a part with no job and the refusal. | C-010, C-016.2, C-020, C-023, C-040.1, C-055, C-103, C-105 |
| `part-stream.ts` | service | Relays the parent's job events for a reply's parts onto its chat run (`part_added`, `job_progress`, `part_done`, with the run's sequence numbers), and the parts-so-far frame a reattaching viewer gets first. | C-022, C-103 |
| `model-context.ts` | service | Names each image attachment and each generated or copied item of the chat to the model in later turns as a reference plus a text note (mode and prompt), never bytes for generated items. Called from `buildEngineMessages`. | C-006.4, C-101 |
| `waiting-turn.ts` | service | The `waiting` frame a held turn sends once (queued count) and the reload-failure end; used by `heldTurn` and by the resume of a parked tool turn. | C-050, C-053, C-056, C-106 |
| `chat-media-routes.ts` | HTTP | New routes (section 5): Retry of a part, Details read. Registered next to `registerChatRoutes` in `server.ts`, never inside `chat-routes.ts`. | C-034, C-038, C-040.4 |
| `chat-media-log.ts` | service | The per-turn log line: job IDs created and the output choice; prompt and arguments only as `requestLog.captureBodies` allows. | C-003.7, C-110 |
| `strings.ts` | data | Daemon-filled `mgch.` text (only `mgch.skill.reserved_id`); stage and failure text comes from the parent's `media/strings.ts`. | C-018, C-070 |

`domain/` imports nothing from Node, Hono, SQLite or `src/media/` internals. Only `chat-media-port.ts` imports the parent, and only names on its contract surface (`JobService`, `takeSubmission`, `MediaEventHub.subscribe`, `MediaStore` reads, `chat-hold.ts`).

### Web: `turbollm/web/src/media/chat/` (new)

| Module | Owns | Requirements (vectors) |
|---|---|---|
| `mgch-strings.ts` | The `mgch.*` catalogue and `useMgchText`, through the parent's `MgenStringsProvider`, so one pseudo-locale catalogue covers both prefixes. | C-070.1, C-109 |
| `composer-commands.ts` | Pure: the `/` list (commands above skills, skills `image`/`video` left out), the local check (`needs_prompt`, `one_image`), what a leading token turns on. | C-011, C-010.4/.5, C-018.3 (`mgch_composer_check`, `mgch_slash_list`, `mgch_leading_token`) |
| `useComposerCommands.ts` | Hook used by ChatScreen: suggestion state, keyboard, notice, send routing for forced output. Keeps the logic out of `ChatScreen.tsx`. | C-011, C-016 |
| `GenerationPanel.tsx` (+ `panel-check.ts` pure) | `mgch.panel*`: mode, prompt (from the composer), size, length, input image (pre-selected from the composer, drop and paste), Advanced disclosure, field checks, server field errors, the availability setup card, one request key per send, disabled until answered. | C-012-017, C-041, W-002 (`mgch_panel_check`) |
| `GenerationCard.tsx` (+ `card-view.ts`, `card-percent.ts`, `announcements.ts` pure) | `mgch.card*`: title, prompt, stage text, whole percent that never decreases, progress bar, one preview, Cancel (one request per press), Retry, polite live region; read-only for references. | C-030-036, C-071, C-082.7 (`mgch_card_view`, `mgch_card_percent`, `mgch_announcements`) |
| `GenerationResult.tsx`, `ResultDetails.tsx` | `mgch.result*`: images at their aspect, video paused at its first frame, deleted and host-unreachable markers, Details, Use as input. | C-037, C-038, C-017, C-070.2 |
| `SetupCard.tsx` | `mgch.setup_card*`, Open Settings (ComfyUI section focus), Retry. | C-040, C-041 |
| `WaitingNotice.tsx` (+ `wait-display.ts`, `wait-latest.ts` pure) | `mgch.wait*`: jobs-left count, reloading naming the model, the failed-ahead notice, a read every `value:mgch.wait.poll_s` until the reply starts, newest observation wins. | C-050-056, W-001.2 (`mgch_wait_display`, `mgch_wait_latest`) |
| `useJobCard.ts` | One job's snapshot: status read on mount and on every stream (re)open, then `mgen.job` / `mgen.preview` events in order, a read every `value:mgch.card.poll_s` while the stream is down. | C-036, C-104, W-001.1 |
| `lib/mgch-api.ts` | Every network call of the chat media UI (project rule: network in `lib/`): forced send fields, Retry, Details, job cancel, model wait read. | W-003 |

## 3. Existing files that change

| File | Change | Why |
|---|---|---|
| `src/chat/chat-routes.ts` send handler (`:738-886`) | Body type gains `output`, generation fields and `requestKey`. First thing after reading the body: `sendRoute(...)`; when forced, `return forcedSend(c, d, ...)` (new module). Nothing else in the handler changes. | C-010, C-020, C-023, C-103 |
| `src/chat/chat-routes.ts` `/continue` (`:890-1032`) | One early branch: Regenerate of a reply whose parts are forced, or an edit whose new text starts with `/image ` or `/video `, goes to `forcedSend` (new version or new branch, new request key); otherwise unchanged. | C-080.1/.4, C-081.1 |
| `src/chat/chat-routes.ts` fork route (`:1225-1239`) | The refusal reads `fork-gate.ts` with `ChatTurns.phase(convId)` (R3) instead of `slotState(...).runningReplyId === messageId`. | C-082.5/.6/.8 |
| `src/chat/chat-routes.ts` `heldTurn` (`:140-156`) | Sends the `waiting` frame once before `afterChatHold`. SB-5 is not fixed here unless the owner decides. | C-050, C-106 |
| `src/chat/chat-routes.ts` `runGeneration` (`:1660-1741`) | Adds `chatMediaTools(...)` to `turnTools` next to `chatFolderFilesTool`, passes `mayGenerateMedia` (computed in the route from the credential, like `chatCodeAuthorization`), and passes the resume port (R1). | C-001, C-003, C-102 |
| `src/chat/chat-routes.ts` stream route (`:1087-1100`) and `respondWithChatRun` (`:222-252`) | A viewer gets the parts-so-far frame after `meta` (as `synthMeta` does for meta). | C-022.2 |
| `src/chat/generation-core.ts` | R1: between rounds, after a round that parked, `ports.resumeAfterParking()` waits out the hold, emits the wait frames, re-resolves the upstream and recomputes the request shaping, or ends the turn (Stop, reload failed). `upstream` becomes a per-round value. | C-003.3, C-056, C-102 |
| `src/tools/turn-tool.ts`, `src/tools/execute-with-approval.ts` (`:120`) | R2: `TurnTool.run(args, signal, call: { id })`, so the tool builds its request key and part from the call. | C-101 |
| `src/tools/tool-registry.ts` `buildToolDefinitions` (`:196-230`) | Catalogue entries `generate_image` and `generate_video` when not `forGeneration` (as `READ_FOLDER_FILE_CATALOG_TOOL`, `:207`), so Tool Permissions and per-chat allowed tools list them; a generation gets them as turn tools. | C-001.4, C-002 |
| `src/chat/chat-turns.ts` | R3: a turn phase per chat (`streaming` / `parked_on_generation` / `waiting_for_model`); a parked turn leaves `holdsEngine()` and the active-work probe as an approval wait does (`:191-206`). | C-082, C-102 |
| `src/chat/chat-compaction.ts` `buildEngineMessages` | Calls `model-context.ts` to add the reference notes; generated items are never image parts. | C-006.4 |
| `src/chat/db-migrations.ts`, `src/chat/db.ts` | New column `messages.generation_parts TEXT` (R4). `forkConversation` (`:1378-1421`) copies it through `copy-parts.ts` in the loop that already strips `patch` (`:1405-1409`); `addMessage`, `updateMessage` and `rowToMsg` carry it; `MSG_DISPLAY_COLUMNS` (`:603`) includes it. | C-021, C-082, C-111 |
| `src/agents/skills.ts` | `reservedSkillIdRefusal(id)` and the check inside `SkillStore.write` (the single boundary); `importSkillsFromFolder` reports refused IDs with their reason. | C-018.1/.2 |
| `src/agents/agent-routes.ts` (`:27-50`, `:65-82`, `:84-140`), `src/agents/skill-jobs.ts` (`:43-53`), `src/chat/chat-routes.ts` save-skill (`:520-532`) | Map the refusal to `400` with `mgch.skill.reserved_id` (create, import) and to the task result (learn-folder, save from chat). | C-018 |
| `src/server.ts` (`:175-186`) | `registerChatMediaRoutes(app, d)` when `d.media` is wired. | C-034, C-038 |
| `src/media/test-reference-hook.ts` | **Unchanged** in this target: MGEN-C-115 keeps it test-only for the parent's checks. Proposal RP-29: re-point it to `generation-parts-store.ts` once that exists, so the parent's checks exercise the real write. | MGEN-C-053.11, MGEN-C-115 |
| `web/src/screens/ChatScreen.tsx` | Wiring only: `useComposerCommands` replaces the inline `/` picker logic (`:417-436`) and takes the forced branch of `send` (`:946-1135`); the panel open button and `<GenerationPanel/>` beside the composer; test IDs on the composer controls; the ready rule (`:1266`) and the textarea and Send disabling (`:2073`, `:2132`) admit a forced send and a send during a GPU hold (SF-22, SB-4). | C-010-017, C-050, C-055, W-002 |
| `web/src/screens/chat/MessageBubble.tsx` | Renders generation parts in reply order (card, result, setup card), the waiting notice, test IDs on message controls and texts; Fork is shown on a forced reply whose job runs and on a parked tool reply (`:1173` hides it today while `stillGenerating`). | C-021, C-030-041, C-050-056, C-082 |
| `web/src/screens/chat/ToolApprovalBar.tsx`, `web/src/lib/tool-explain.ts` | Generate calls show the `mgch.tool.approval_*` text with the whole prompt; test IDs on the bar and its four buttons. | C-002.1 |
| `web/src/lib/chat-session.ts` (`follow`, `:296-400`), `web/src/lib/chat-types.ts` | New frames `part_added`, `job_progress`, `part_done`, `waiting`, `parts`; `Message.generationParts` and the parts view. | C-021, C-022, C-050 |
| `web/src/lib/chat-api.ts` | Send body gains `output`, fields and `requestKey`; Retry; the forced refusal shape. | C-016, C-020, C-034 |
| `web/src/lib/mgen-stream.ts` (`applyMgenEvent`) | Also feeds the `useJobCard` caches (`mgen.job`, `mgen.preview`, `mgen.model_wait`). | C-104, C-106 |
| `web/src/screens/SettingsScreen.tsx` (`:229-240`) | `?section=network&focus=comfyui` focuses the ComfyUI section from outside Settings (today the focus flag is internal to Settings). | C-040.2 |
| skill screens under `web/src/screens/skills/` | Show the daemon's refusal message (no new logic). | C-018.1/.2 |

## 4. Persisted formats

- `messages.generation_parts TEXT` (JSON array of `generation-part.ts` records): one migration step in `db-migrations.ts`, copied by fork. Text stays in `content`; the order of text and parts is kept in `timeline` with a new block `{ type: 'generation', id: partId }` beside `text` and `tool` (`db.ts:461-463`), written only for replies that hold a part, so every reply without media stays byte-identical.
- Reference rows go into the parent's `media_refs` (no new table) in the same transaction as the part write.
- No new file or config key. The forced send's request key is the parent's job request key (SF-25).

## 5. Entry points the tests drive

All on the real daemon (`bootTestDaemon` with the parent's media boot options) and the real web UI. No screen or class exists only for tests.

### HTTP

| Contract call (checks.md) | Route |
|---|---|
| `chat_send` | existing `POST /api/v1/conversations/:id/messages`; body gains `output` (`auto`/`image`/`video`), `size`, `length_s`, `seed`, `steps`, `negative_prompt`, `workflow`, `input_image` (an `attachment:<id>`, or `images[0]`), `requestKey`. Forced: answers the SSE run as today (meta, `part_added`, job frames until the part ends), or a JSON refusal before anything is stored. |
| `conversation_read` | existing `GET /api/v1/conversations/:id`; each message gains `generationParts` and a `parts` view. |
| follow / reattach | existing `GET /api/v1/conversations/:id/stream?run=&fromSeq=` |
| Stop | existing `POST /api/v1/chat/stop` |
| Regenerate | existing `POST /api/v1/conversations/:id/continue { regenerate, messageId }` |
| switch versions | existing `POST .../messages/:msgId/activate`, `GET .../variants` |
| edit and resend | existing `POST .../continue { edit }` (web UI), `PUT .../messages/:msgId` |
| Fork from here | existing `POST /api/v1/conversations/:id/fork` |
| delete | existing `DELETE /api/v1/conversations/:id`, `DELETE .../messages/:msgId` |
| tool approval | existing `POST .../tool-calls/:toolCallId/approve` |
| card Cancel | parent `POST /api/v1/media-generation/jobs/:id/cancel` |
| card Retry | **new** `POST /api/v1/conversations/:id/messages/:msgId/parts/:partId/retry` (`chat-media-routes.ts`) |
| Details | **new** `GET /api/v1/conversations/:id/messages/:msgId/parts/:partId/details` (job and media records through the parent's reads) |
| status, queue, model wait, media read / list / summary | parent routes, unchanged |
| skills | existing `POST /api/v1/skills`, `/skills/import`, `/skills/learn-folder`, `POST /api/v1/conversations/:id/save-skill` |
| settings | existing `PATCH /api/v1/settings` (ComfyUI address, `requestLog.captureBodies`, tool policies, `autoAllowAll`), `PATCH /api/v1/conversations/:id` (`allowedTools`) |

Turn stream frames added (same `id:` sequence as today): `part_added { partId, jobId|null, origin, state, refusal? }`, `job_progress { partId, jobId, state, stage, step, total, percent }`, `part_done { partId, jobId, state, mediaItems | category, reason }`, `waiting { count } | { reloading, model }`, and on attach a `parts` frame with the reply's parts so far.

### Boot and harness seams

- **model-script**: the test author's scripted chat model at the engine boundary (as the parent's `forward-chat-model.ts` and `stand-in-engine.ts` do), recording each request's messages, tool definitions and image bytes.
- **comfy-stub**, test-backend, link-pair, event log: the parent's (`src/media/test/test-support/`).
- Workflow fixtures W1/W2 for one mode: **not expressible** with `MediaBootOptions.workflows` (one per mode, `media-boot.ts:25-27`); see SF-20.

### Web test IDs (`specs/media-generation/chat/validation/test-ids.json`)

| Test ID | Element | Where |
|---|---|---|
| `chat.composer.input`, `.send`, `.stop`, `.attach` | existing textarea, Send, Stop and attach button | `ChatScreen.tsx` composer (`:2050-2135`) |
| `chat.composer.notice` | new inline notice under the composer (needs_prompt, one_image, refusals) | `ChatScreen.tsx` via `useComposerCommands` |
| `chat.composer.suggestions`, `.suggestion.image`, `.suggestion.video`, `.suggestion.skill` | existing `/` and `@` picker list and entries (`:1942-1960`) | `ChatScreen.tsx` |
| `chat.message.user`, `chat.message.assistant` | message roots | `MessageBubble.tsx` |
| `chat.message.edit`, `.edit_save`, `.fork`, `.regenerate`, `.version_previous`, `.version_next` | existing action buttons and `VariantSwitcher` (`:1034-1038`, `:1159-1173`, `:1184-1235`) | `MessageBubble.tsx` |
| `chat.reply.text`, `chat.reply.error` | reply text block and the existing error card | `MessageBubble.tsx` |
| `chat.tool_call.failed` | the existing tool-call card in its error state (`ToolCallCard`, `:364-416`) | `MessageBubble.tsx` |
| `chat.tool_approval.bar`, `.allow_once`, `.allow_chat`, `.always_allow`, `.deny` | existing bar and buttons | `ToolApprovalBar.tsx` |
| `mgch.panel`, `.open`, `.close`, `.mode_image`, `.mode_video`, `.prompt`, `.size`, `.length`, `.input_image`, `.input_add`, `.input_remove`, `.advanced`, `.seed`, `.steps`, `.negative_prompt`, `.workflow`, `.generate`, `.field_error` | new | `GenerationPanel.tsx` (open button in the composer row) |
| `mgch.card`, `.title`, `.prompt`, `.stage`, `.percent`, `.progress`, `.preview`, `.cancel`, `.retry`, `.live_region` | new | `GenerationCard.tsx` inside the reply |
| `mgch.result.image`, `.video`, `.deleted`, `.host_unreachable`, `.details`, `.details_panel`, `.use_as_input` | new | `GenerationResult.tsx`, `ResultDetails.tsx` |
| `mgch.setup_card`, `.message`, `.open_settings`, `.open_link_settings`, `.retry` | new | `SetupCard.tsx` (in a reply and in the panel) |
| `mgch.wait`, `.text`, `.notice` | new | `WaitingNotice.tsx` inside the reply |
| `settings.comfyui.section`, `mgen.settings.section` | parent's, unchanged | `SettingsScreen.tsx`, `MediaGenerationSection.tsx` |

## 6. Method-to-entry-point mapping

| Method | Criteria | Entry points driven | Layer under test |
|---|---|---|---|
| contract:mgch-tool-offer | C-001.1/.4/.5/.6 | `chat_send` as owner and remote credentials, per-chat `allowedTools`, four availability configurations; model-script requests | `tool-offer.ts`, registry catalogue, turn tools |
| flow:mgch-tool-modes | C-001.2/.3 | `chat_send`, job status, comfy-stub inputs | `tool-call.ts`, `input-reference.ts`, `generate-tools.ts` |
| flow:mgch-tool-approval | C-002.1-.3 | web chat, approval bar buttons, queue snapshot | existing approval gate, `ToolApprovalBar` text |
| flow:mgch-tool-approval-shortcuts | C-002.4-.6 | approve route decisions, settings | existing `resolveToolPolicy` (generate tools not in `ALWAYS_ASK_TOOLS`) |
| flow:mgch-tool-job-lifecycle | C-003.1-.3 | web send, job events, model-script arrival times | `generate-tools.ts`, R1 resume |
| contract:mgch-tool-result | C-003.4-.6 | `chat_send`, card Cancel, model-script last request | `tool-result.ts` |
| inspect:mgch-log-privacy | C-003.7 | daemon log | `chat-media-log.ts`, parent `job-log.ts` |
| flow:mgch-tool-several-calls | C-004.1/.2/.4 | `chat_send`, conversation read | `generate-tools.ts`, part order |
| contract:mgch-tool-refusals | C-005.1/.2 | `chat_send`, queue snapshot, `chat.tool_call.failed` | `tool-result.ts` refused, `MessageBubble` |
| contract:mgch-input-reference | C-006.1-.3/.5 | `chat_send` in A and in a fork F | `input-reference.ts` |
| contract:mgch-model-context | C-006.4 | model-script last request | `model-context.ts` |
| flow:mgch-stop-tool-generation | C-007.1/.2 | web Stop | Stop cancels parked jobs (R3) |
| contract:mgch-forced-commands | C-010.1-.5 | `chat_send`, web composer, skill seed | `send-route.ts`, `forced-send.ts`, `useComposerCommands` |
| flow:mgch-command-suggestions | C-011.1-.4 | web composer `/`, attach, send | `composer-commands.ts` |
| contract:mgch-reserved-skill-ids | C-018.1/.2 | skill routes, learn-folder, save-skill | `skills.ts` reserved check |
| flow:mgch-reserved-skill-mention | C-018.3 | web `@` picker, send | unchanged `@` path |
| flow:mgch-panel-open-close | C-012.1/.2 | `mgch.panel.open` / `.close` | `GenerationPanel` |
| flow:mgch-panel-basic-fields | C-013.1-.4 | panel, attach | `GenerationPanel` (**SF-20**) |
| flow:mgch-panel-advanced | C-014.1-.4 | panel Advanced, workflow select | `GenerationPanel` (**SF-20**) |
| flow:mgch-panel-validation | C-015.1-.3 | panel fields, API refusal | `panel-check.ts` (**SF-20** for ranges from the workflow) |
| flow:mgch-generate-once, contract:mgch-forced-send-request-key | C-016.1/.2 | double Generate, dropped answer | panel request key, `forced-send.ts` replay |
| flow:mgch-use-as-input | C-017.1 | `mgch.result.use_as_input` | `GenerationResult`, panel |
| contract:mgch-output-choice | C-020.1-.3 | `chat_send` with `output` | `send-route.ts`, `forced-send.ts` |
| inspect:mgch-telemetry-payloads | C-020.4 | telemetry capture | no new telemetry; `track()` gets fixed action names only |
| contract:mgch-reply-parts | C-021.1-.3 | conversation read | `reply-parts.ts`, parts store |
| contract:mgch-turn-stream | C-022.1/.2 | turn stream follow and reattach | `part-stream.ts` |
| contract:mgch-forced-refusals | C-023.1/.2 | `chat_send` as a remote credential without `media:generate` | `forced-send.ts` |
| flow:mgch-card-stages, -percent, -previews, -cancel, -retry, -failures, -reopen | C-030-036 | card test IDs, events, page reload | `GenerationCard`, `useJobCard`, Retry route |
| flow:mgch-inline-results, flow:mgch-result-details | C-037, C-038 | result test IDs | `GenerationResult`, Details route |
| flow:mgch-setup-card, flow:mgch-panel-availability | C-040, C-041 | `chat_send`, settings, card Retry, panel | `forced-send.ts` setup part, `SetupCard`, availability events |
| flow:mgch-waiting-message, -wait-polling, -wait-failure-ahead, -wait-reload-failure, -wait-stop, measure:mgch-wait-without-time-limit | C-050-054 | web send during a swap, Stop | `heldTurn` + `waiting-turn.ts`, `WaitingNotice` (**SB-4**, **SB-5**, SF-22) |
| flow:mgch-forced-during-swap | C-055.1 | web `/image` during a swap | `forced-send.ts` never waits |
| flow:mgch-tool-reply-wait | C-056.1/.2 | parked tool turn across a swap | R1 resume, `waiting-turn.ts` |
| flow:mgch-regenerate | C-080.1-.4 | Regenerate, version switch, media read | `/continue` forced branch, `resubmit.ts` |
| flow:mgch-edit-branches | C-081.1-.3 | edit and resend, media probe | `/continue { edit }` forced branch; earlier rows are shared by both branches (`branchEditedQuestion`, `chat-routes.ts:360-369`), so nothing is copied |
| flow:mgch-fork-references, flow:mgch-fork-unfinished | C-082.1-.8 | Fork, deletes, media probe | `copy-parts.ts`, `fork-gate.ts`, the parent's last-reference rule |
| inspect:mgch-string-keys, flow:mgch-locale-numbers | C-070.1/.2 | pseudo-locale catalogue, de-DE | `mgch-strings.ts` + parent formatters |
| a11y:mgch-keyboard-and-labels, a11y:mgch-card-announcements | C-071.1-.4 | keyboard, a11y tree, live region log | panel, card |
| flow:mgch-web-tab-catch-up | W-001.1/.2 | browser offline / hidden | `useJobCard` and `WaitingNotice` read again on stream reopen and on visibility |
| flow:mgch-web-drop-paste | W-002.1/.2 | drop and paste on `mgch.panel` | `GenerationPanel` |
| flow:mgch-web-remote-browser | W-003.1/.2 | LAN browser with and without `media:generate` | same UI; a refusal restores the composer |

## 7. Refactors this plan depends on (in scope, each under tests first)

- **R1. Resume a parked turn on a re-resolved upstream** (`generation-core.ts`). A new optional port `resumeAfterParking(): Promise<{ upstream } | { end }>` is called before the next round when a turn tool reported that it parked. The upstream and the request shaping become per-round values. Every other caller (routines, External Chat API, Code) passes nothing and keeps today's behaviour. Safety net: `generation-core.test.ts`, `generation-core.turn-tools.test.ts`, `chat-routes.generation.test.ts` unchanged. Size: one function, about 30 changed lines; the risk is the 770-line function itself (RP-27).
- **R2. `TurnTool.run` receives its call** (`turn-tool.ts`, `execute-with-approval.ts:120`, the folder-files tool). Safety net: the folder-files tool tests.
- **R3. A turn phase in `ChatTurns`** (`streaming`, `parked_on_generation`, `waiting_for_model`), set by the turn and read by the fork gate, by Stop (cancel the reply's unended jobs) and by `holdsEngine()` and the active-work probe (a parked turn does not hold the engine, so the queue's swap goes ahead). Safety net: `chat-turns.test.ts`, `chat-routes.fork.test.ts`, `chat-routes.stop.test.ts`.
- **R4. `messages.generation_parts`**: column, `rowToMsg` / `addMessage` / `updateMessage`, the fork copy through `copy-parts.ts`. Safety net: `db.fork.test.ts`, `db-migrations.test.ts` (its golden schema hash changes by design).
- **R5. Composer command logic out of `ChatScreen.tsx`** into `useComposerCommands`; the existing skill behaviour is characterised first and kept (`/wan` still turns on skill `wan`, `@image` still works). Safety net: the `ChatScreen*.test.tsx` suite.

Not part of this diff (owner decision): RP-5, RP-15/2/3, RP-17/24. The send and `/continue` handlers each gain one delegating branch; every new route lives in `chat-media-routes.ts`.

## 8. Behaviour this plan does not decide (blocked until the owner answers)

Written in `SPEC-FEEDBACK.md`:

- **SF-20**: the panel's size presets, workflow list, unused fields, length default and ranges come from media-generation/workflows (MGWF-C-060), which has no built target; the parent's catalogue holds one default per mode with no presets. Blocks C-013.1, C-013.2, C-014.2, C-014.3, C-015.2 and the `size` mapping of C-101.
- **SF-21**: whether a forced reply holds its chat while its job runs.
- **SF-22**: whether `/image`, `/video` and the panel work with no chat model loaded, and what the composer allows during a swap.
- **SF-23**: the accepted values of the tools' `size` field.
- **SF-24**: what a chat shows to a credential that may read the chat but lacks `media:generate`.
- **SF-25**: namespacing the job request key built from a tool call ID and from a forced send's key.

Criteria that depend on none of these can be built first: C-001 (except the `size` mapping), C-002 to C-007, C-011, C-012, C-016 to C-018, C-020 to C-023, C-030 to C-041 (C-041's panel needs the panel shell only), C-070, C-071, C-080 to C-082, W-001, W-003. C-010 and C-050 to C-056 need SF-21 and SF-22 for their web half.

## 9. Screen structure changes

Yes. The plan changes existing screens' structure:

- **Chat composer** (`ChatScreen.tsx`): a new "Generate image or video" button in the composer row, the generation panel opening above the composer (in normal flow, like the approval bar), a new inline notice line under it, and two command entries at the top of the `/` list.
- **Message rendering** (`MessageBubble.tsx`): an assistant reply can hold progress cards, inline images and videos, setup cards and a waiting notice, in reply order between text blocks; Fork appears on a forced reply whose job runs and on a tool reply paused on its job.
- **Approval bar** (`ToolApprovalBar.tsx`): text only (the generate calls' approval text); no layout change.
- **Settings**: no structural change; only a deep-link focus parameter for the ComfyUI section.

## Suspected bugs

Swept: `chat/chat-routes.ts` (send, `/continue`, stop, stream, PUT and DELETE message, regenerate, fork, activate, `heldTurn`, `runGeneration`), `chat/generation-core.ts` (tool-call accumulation and the round loop), `chat/chat-turns.ts`, `chat/db.ts` (messages, fork), `chat/held-chat-model.ts`, `media/chat-hold.ts`, `media/test-reference-hook.ts`, `media/media-references.ts`, `tools/turn-tool.ts`, `tools/tool-policy.ts`, `tools/execute-with-approval.ts` (head), `tools/tool-registry.ts` (`buildToolDefinitions`), `agents/skills.ts`, `agents/agent-routes.ts` (skill routes), web `screens/ChatScreen.tsx` (picker, send, ready rule, composer), `screens/chat/MessageBubble.tsx` (empty and awaiting states, actions), `screens/chat/ToolApprovalBar.tsx`, `lib/chat-session.ts` (`follow`), `lib/skill-mentions.ts`, `lib/tool-explain.ts`, `lib/mgen-stream.ts`, `media/mgen-events.ts`. None is fixed in this plan; the owner decides each one. Numbering continues the parent's SB-1 to SB-3.

### SB-4: The web composer cannot send while the chat model is swapped out for media generation

- **Location:** `turbollm/web/src/screens/ChatScreen.tsx:1266` (`ready = ... engineState === 'running' && !!model`), `:1323` (`composerLocked = !ready || ...`), `:959` (`if (!ready) { toast.error('Load a model first.') }`), `:2073` (textarea `disabled={!ready || ...}`), `:2132` (Send `disabled={!ready || ...}`).
- **What the code does today:** while the queue holds the GPU the engine is not `running`, so `ready` is false: the textarea and Send are disabled, and the placeholder reads "Load a model to start chatting".
- **Why it looks wrong:** MGEN-C-031 (verified on the parent branch) holds a chat turn sent during a swap instead of refusing it, and the daemon does so (`chat-routes.ts:776-781`), but the web UI never lets the user send one and tells them to load a model that is only swapped out. The parent's checks drive the API, so none caught it.
- **How to reproduce:** load a chat model with ComfyUI on this machine (shares GPU on); submit a job (`POST /api/v1/media-generation/jobs`) that comfy-stub holds; open a chat in the web UI. The composer is disabled with "Load a model to start chatting" until the job ends and the model is loaded again.
- **Severity:** Medium. A behaviour of the verified parent is unreachable from the main client. MGCH-C-050 and MGCH-C-055 depend on changing it (SF-22).

### SB-5: Stop on a held chat turn leaves an empty unfinished reply

- **Location:** `turbollm/src/chat/chat-routes.ts:140-146` (`heldTurn`: `await afterChatHold(...)`, then `if (held.signal.aborted) return`), with `startDetachedTurn` `:96-117` (no frame and no save on that path); web `MessageBubble.tsx:801-806` (`isAwaitingGeneration`), `:132-135` (`emptyReplyText`).
- **What the code does today:** the placeholder reply keeps `stats: { aborted: false }` and no `totalMs`, and no `done` or `error` frame is sent. The reply then reads "This message is empty."; while any other chat generates (`liveGeneration` is engine-wide) it reads as still being generated; at the next daemon start `abortUnfinishedReplies` marks it stopped.
- **Why it looks wrong:** every other stopped reply is finalized with `aborted: true` and shows "Generation failed or was stopped." or "Stopped". RP-20 lists it as still open.
- **How to reproduce:** during a swap (as in SB-4, through `POST /api/v1/conversations/:id/messages`), press Stop (`POST /api/v1/chat/stop`). `GET /api/v1/conversations/:id` shows the reply with `stats.aborted === false` and no `totalMs`; start a reply in another chat and the stopped one shows as generating.
- **Severity:** Low. Wrong state shown; MGCH-C-054 runs through this path.

### SB-6: A skill folder whose skills all have built-in IDs, or cannot be read, is treated as holding no skills and is distilled by the model

- **Location:** `turbollm/src/agents/skills.ts:208` (`if (!isValidSkillId(f.id) || isBuiltinSkill(f.id)) continue`, counted in neither list), `:192` and `:198` (read errors swallowed); `turbollm/src/agents/agent-routes.ts:104` (`if (imported.length > 0 || skipped.length > 0)`, otherwise `:113` "No skill files found — distilling from the folder…").
- **What the code does today:** such a folder yields `imported = []` and `skipped = []`, so learn-folder reports no skill files and runs LLM distillation over the folder's text files.
- **Why it looks wrong:** the folder did hold SKILL.md files. The user is told it did not, gets model-made skills instead, and never learns why the files were not imported. MGCH-C-018 adds a third silent skip (`image`, `video`) on this path unless it is reported.
- **How to reproduce:** make `skills-in/web/SKILL.md` (`web` is a built-in ID); with a model loaded, `POST /api/v1/skills/learn-folder { "folder": "skills-in" }`. The task shows "No skill files found — distilling from the folder…".
- **Severity:** Low.

### SB-7: A streamed tool call without an `id` runs with an empty ID that cannot be approved

- **Location:** `turbollm/src/chat/generation-core.ts:727-731` (`{ id: '', ... }`, set only `if (tc.id && !entry.id)`), `:735` (the pending announce needs `entry.id`), `:957` (`tool_call_id: tc.id`); the approve route `chat-routes.ts:630` (`/tool-calls/:toolCallId/approve`).
- **What the code does today:** an engine that streams `tool_calls` deltas without an `id` leaves the call's ID empty. It is never announced as pending; an Ask-policy call waits on approval key `<convId>:`, and the web bar posts to `/tool-calls//approve`, which matches no route, so the call waits until the approval wait runs out. Its result goes back with `tool_call_id: ''`.
- **Why it looks wrong:** the call can never be approved, and calls are told apart by ID everywhere: the approval key, the result pairing and, with this feature, the job request key (SF-25).
- **How to reproduce:** a stand-in engine streams one `tool_calls` delta with `index: 0`, a name and arguments and no `id`, for a tool whose policy is Ask. The bar appears, Allow answers 404, and the call ends with the timeout result.
- **Severity:** Low to Medium, depending on which engines omit the ID (not checked against a real engine in this pass).
