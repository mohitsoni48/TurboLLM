# Chat engine fixes · common

An owner-accepted refactor of the chat and image-engine code found while building media generation. It pins today's behaviour with characterisation tests first, then makes eleven listed changes, each with one observable outcome: one refusal body on the chat routes; a tool call whose arguments do not parse is answered with an error the model can act on; the reply parser shows text as soon as it cannot be the start of a tag; errors in telemetry, skill writing and skill distilling are no longer swallowed silently; the chat slot and the forced-send request keys are claimed in one step, with the forced-send registry held by the daemon's wiring; the image engine client tells "did not answer" from "answered and refused"; the test-only workflow override and its built-in graph are removed; availability has one owner that alone publishes its changes; the page learns whether it may write configuration from a read of its own credential; the chat's media port stops querying the chat database itself; and the generate tools' types are imported, not declared between imports. Behaviour not named by one of those changes stays exactly as it is.

Scope: from `REFACTOR-PROPOSALS.md` (cited by section and line, since numbers repeat across sections): first section RP-32 (line 310), RP-33 (line 319), RP-34 (line 328), RP-35 (line 337), RP-36 (line 346), RP-38 (line 364); "Raised by media-generation/chat (continued)" RP-54 (line 624) and RP-56 (line 644); workflows section RP-33 (line 465), RP-34 (line 475), RP-35 (line 485) and RP-46 (line 594). The daemon and the web page only (the web target), built on the media-generation nsfw-blur branch of the web target named in the Dexter state, which holds every media-generation part; no merge to main.

Not in scope: every other proposal in `REFACTOR-PROPOSALS.md`, including the split of the chat routes file and the tool loop (first section RP-37), the agent routes' untyped context and fire-and-forget folder learning (RP-57), the panel form hook (RP-55), the download manager and download seams (workflows RP-32, RP-36, RP-47, RP-48), the media status stream applier (RP-31); the media routes' own failure body, which stays as the parent defines it (MGEN-C-014); the OpenAI-compatible and Anthropic-compatible wire errors (media-generation/api); a tool call whose arguments parse to valid JSON that is not an object, which keeps today's handling; the copied-note hold at the start of a reply, which is unchanged and still applies after the tag hold; output download failures of the image engine, which keep today's handling; a database-level unique index on forced-send request keys (Assumption: not added, see CHEF-C-105); attachment files written by a send that is then refused as busy, which the existing janitor removes as today; Android and iOS.

Owns: the observable outcomes of the listed changes below, the `chef.` strings and `value:chef.` values, and the credential read `GET /api/v1/auth/whoami` (CHEF-C-090, CHEF-C-109). It cites and does not restate: the parent's failure categories, reasons and their `string:mgen.error.` keys and the media routes' failure body (`specs/media-generation/common.md`, MGEN-C-014); forced sends, request keys, part Retry, input-image references and Details (`specs/media-generation/chat/common.md`, MGCH-C-006, MGCH-C-016, MGCH-C-023, MGCH-C-034, MGCH-C-038, MGCH-C-101, MGCH-C-103); workflow manifests, readiness and the availability watch (`specs/media-generation/workflows/common.md`, MGWF-C-011); job records and ignored fields (MGEN-C-013); availability events (MGEN-C-004); the existing chat in-flight refusals, tool approval flow, background task lines and telemetry contract (best-effort, never surfaced).

Approved by: (pending owner review)

Platforms in scope: web (`web.md`), with the daemon behind it. Android (`android.md`) is a stub.

## Terms

- **Characterisation test**: a test written before a change that passes on the base commit and pins today's behaviour.
- **Chat routes**: the conversation routes under `/api/v1/conversations/`, including send, continue, regenerate and a generation part's Retry.
- **Media refusal**: a refusal whose cause is the media generation parent (a parent category such as `invalid_input`, `permission_denied`, `queue_full`, `mode_not_served`).
- **Image engine**: the local image generation backend the daemon drives over its HTTP interface.
- **Tag**: a marker the reply parser looks for in model output: the reasoning openers `<think>` and `<|channel|>analysis<|message|>`, the closers `</think>` and `<|end|>`, and the channel final marker.
- **Opening window**: the start of a reply in which the parser still looks for a reasoning opener; today it closes once more than the longest opener's length minus one characters have been received without an opener.
- **Availability owner**: the one daemon object that holds the last observed availability and publishes `mgen.availability`.

## Values

Feature-local values, cited as `value:<key>`. Each marked `Assumption:` was not set by the owner.

| Key | Value | Note |
|---|---|---|
| `value:chef.tool_args.excerpt_chars` | 200 | Assumption: the most characters of unparseable tool arguments quoted back to the model |
| `value:chef.telemetry.log_interval_s` | 60 | Assumption: an unexpected telemetry failure of one operation is logged at most once per this many seconds |

## Strings

Cited as `string:<key>`. English text is given here until the project has a shared localisation area. These strings are read by the model and shown in the reply's tool call, as other tool errors are today.

| Key | English |
|---|---|
| `string:chef.tool.args_not_json` | Error: the arguments of {tool} are not valid JSON ({detail}), so the call was not run. Arguments received: {excerpt} |

## Product requirements

### Common rules

- **CHEF-C-001** Each change starts from characterisation tests. Given a listed change, When it is made, Then tests pinning the behaviour it touches are added first and pass on the base commit, and a characterisation test the change alters is one whose outcome a fix below names.
  - **CHEF-C-001.1** `CHEF-C-100` For each listed change, the history holds a test-only commit before the change whose new tests pass on the base commit.
  - **CHEF-C-001.2** `CHEF-C-100` Every characterisation test altered by a change pins an outcome that a CHEF fix criterion names, and the change's notes list it with that criterion ID.
- **CHEF-C-002** Nothing else changes. Given the change set, When the daemon and web suites run, Then every existing test passes unaltered except those named under CHEF-C-001, and the build's type and lint checks pass.
  - **CHEF-C-002.1** `CHEF-C-100` The daemon and web test suites pass on the final commit, with no existing test altered other than those listed under CHEF-C-001.2 and the parent tests moved to the manifest seam (CHEF-C-070).
  - **CHEF-C-002.2** `CHEF-C-111` The type check and lint pass, and the generate tools module declares no type between its import statements.
  - **CHEF-C-002.3** `CHEF-C-100` The work is on a branch made from the media-generation nsfw-blur branch of the web target and is not merged to main.

### One refusal body on the chat routes (first section RP-32)

- **CHEF-C-010** Chat refusals keep their body. Characterisation. Given a chat route refusal that does not come from media generation, When it is answered, Then its status, `error.code` and `error.message` are as today and the body carries no other key.
  - **CHEF-C-010.1** `CHEF-C-101` A send to a conversation that does not exist answers 404 with `error.code` `not_found` and `error.message` "Conversation not found.", and no other key in `error`.
  - **CHEF-C-010.2** `CHEF-C-101` A send while the chat's reply is streaming answers 409 with `error.code` `generation_in_flight` and today's message.
- **CHEF-C-011** Media refusals on the chat routes carry `code` and `message` too. Assumption: `code` is the parent category and the reason's string key moves to `reason_key`. Given a forced send, a forced Regenerate or edit, or a generation part's Retry refused by media generation, When it is answered, Then the status is as today and `error` holds `code` (the parent category), `message` (the parent's reason), `category`, `reason` and `reason_key`, plus `fields`, `capability` or `machine` when the parent names them.
  - **CHEF-C-011.1** `CHEF-C-101` `/image ` with an empty prompt answers 400 with `error.code` and `error.category` both `invalid_input`, `error.message` equal to `error.reason`, and `error.fields` naming prompt.
  - **CHEF-C-011.2** `CHEF-C-101` Output `image` from a credential without `media:generate` answers 403 with `error.code` `permission_denied`, `error.capability` `media:generate` and a non-empty `error.message`.
  - **CHEF-C-011.3** `CHEF-C-101` A forced send refused for a full queue answers 429 with `error.code` `queue_full` and `error.message` equal to the text of `string:mgen.error.queue_full`.
  - **CHEF-C-011.4** `CHEF-C-101` A part Retry refused by media generation answers with the same keys as a refused forced send.
  - **CHEF-C-011.5** `CHEF-C-101` `error.reason_key` of a refused forced send equals the `code` the same refusal carried before the change.
  - **CHEF-C-011.6** `CHEF-C-101` A refused submission on the media routes (not a chat route) answers exactly the body it answered before the change.
  - **CHEF-C-011.7** `CHEF-C-101` The web page shows the same refusal text for a refused `/image ` as before the change.
  - **CHEF-C-011.8** `CHEF-C-101` A forced Regenerate or Save & Resend of an `/image` or `/video` message refused by media generation makes the web page toast the parent's reason (for example the text of `string:mgen.error.queue_full` for a full queue), not "Request failed with status N.".

### Tool arguments that do not parse (first section RP-33)

- **CHEF-C-020** Parsed arguments run as today. Characterisation. Given a tool call whose argument text parses as JSON, or is empty, When the turn handles it, Then approval and the tool get those arguments, empty text being no arguments.
  - **CHEF-C-020.1** `CHEF-C-102` A `generate_image` call with valid arguments reaches approval and submits a job with its prompt.
  - **CHEF-C-020.2** `CHEF-C-102` A call with empty argument text runs with no arguments, as today.
- **CHEF-C-021** Unparseable arguments are reported to the model. Given a tool call whose argument text is not valid JSON, When the turn reaches it, Then it is not shown for approval and not run, no job is made, and the model receives `string:chef.tool.args_not_json` naming the tool, the parse error and up to `value:chef.tool_args.excerpt_chars` characters of the text received; the reply shows the call as failed with that text, and the turn goes on.
  - **CHEF-C-021.1** `CHEF-C-102` A `generate_image` call with argument text `{"prompt": "a cat"` shows no approval bar and creates no job.
  - **CHEF-C-021.2** `CHEF-C-102` The model's tool result for that call starts with "Error: the arguments of generate_image are not valid JSON" and quotes the received text.
  - **CHEF-C-021.3** `CHEF-C-102` Argument text longer than `value:chef.tool_args.excerpt_chars` characters is quoted cut to that many characters.
  - **CHEF-C-021.4** `CHEF-C-102` The reply's tool call for it is shown as failed with the same text.
  - **CHEF-C-021.5** `CHEF-C-102` A second call in the same round with valid arguments still runs after the unparseable one.
  - **CHEF-C-021.6** `CHEF-C-102` A `web_search` call with unparseable arguments runs no search.
  - **CHEF-C-021.7** `CHEF-C-102` After the error result, the model gets its next round and its reply continues.

### The reply parser's hold (first section RP-34)

Assumption: the proposal says every delta loses its last 29 characters; the code holds text only in the opening window (until more than 29 characters arrive) and the last closer-length characters while reasoning. Both holds are covered.

- **CHEF-C-030** Tag recognition stays the same. Characterisation. Given any split of a model's output into chunks, When the parser reads it, Then the reasoning text and the content text it produces, joined, are those it produces today.
  - **CHEF-C-030.1** `CHEF-C-103` `<think>a</think>b` sent one character per chunk gives reasoning "a" and content "b".
  - **CHEF-C-030.2** `CHEF-C-103` The channel opener, closer and final marker sent one character per chunk give the channel's reasoning and its final content, as today.
  - **CHEF-C-030.3** `CHEF-C-103` `Hi <think>a</think>b` in one chunk gives content "Hi ", reasoning "a" and content "b".
  - **CHEF-C-030.4** `CHEF-C-103` A `<think>` arriving after the opening window has closed is shown as content text, as today.
  - **CHEF-C-030.5** `CHEF-C-103` At the end of the stream, held text is released, as today.
  - **CHEF-C-030.6** `CHEF-C-103` For every output in the parser's fixture set, split whole, per character and in chunks of 7, the joined reasoning and content equal those of the parser before the change.
- **CHEF-C-031** Text that cannot start a tag is shown at once. Given a chunk whose end cannot be the start of a tag being looked for, When it is read, Then all of it is released in that read; only an end that could start a tag is held, and only until the next chunk decides it.
  - **CHEF-C-031.1** `CHEF-C-103` A reply whose first chunk is `Hello` releases content "Hello" from that chunk's read (today: nothing until more than 29 characters).
  - **CHEF-C-031.2** `CHEF-C-103` A first chunk `Hi <thi` releases "Hi " and holds `<thi`; a next chunk `nk>x` gives reasoning "x".
  - **CHEF-C-031.3** `CHEF-C-103` While reasoning, a chunk `abc` is released as reasoning from that chunk's read.
  - **CHEF-C-031.4** `CHEF-C-103` With a tag list holding an extra 40-character opener, that opener sent in two chunks split at character 35 is recognised, with no other change to the parser.

### Errors in telemetry, skill writing and distilling (first section RP-35)

- **CHEF-C-040** Telemetry stays best-effort. Characterisation. Given a telemetry failure, When it happens, Then no caller and no user sees an error, and the expected failures keep today's outcomes: a missing or unreadable local file reads as empty, an unreadable queued event is removed, a refused or failed upload leaves the queue for a later try, and the ingest answers its client as today when storing fails.
  - **CHEF-C-040.1** `CHEF-C-104` With the telemetry folder not writable, a chat turn that records usage completes normally.
  - **CHEF-C-040.2** `CHEF-C-104` A corrupt queued event file is removed and the other queued events are read.
  - **CHEF-C-040.3** `CHEF-C-104` An ingest whose storage fails answers its client with today's status.
- **CHEF-C-041** An unexpected telemetry failure is logged. Given a telemetry operation fails for a reason outside its named expected failures, When it is caught, Then the daemon log gets one line naming the operation and the error's name and message, at most once per operation every `value:chef.telemetry.log_interval_s` seconds, with no event payload, machine ID or log text in it.
  - **CHEF-C-041.1** `CHEF-C-104` An injected unexpected error in the uploader writes one daemon log line naming the upload step and the error message.
  - **CHEF-C-041.2** `CHEF-C-104` That line holds none of the queued events' field values.
  - **CHEF-C-041.3** `CHEF-C-104` The same error repeated ten times within `value:chef.telemetry.log_interval_s` seconds writes one line.
  - **CHEF-C-041.4** `CHEF-C-104` A missing telemetry file read as empty writes no log line.
- **CHEF-C-042** Writing a skill from a chat ends as today for known outcomes. Characterisation. Given Save as skill or `save_skill`, When the task ends, Then: no model loaded fails it with "Could not write a skill: No model loaded."; an engine refusal fails it with the engine's reason; model output with no JSON object or with unparseable JSON ends it done with "No clear reusable skill found in this conversation."; an existing skill ID ends it done and leaves the skill untouched.
  - **CHEF-C-042.1** `CHEF-C-104` With no model loaded, the task fails with "Could not write a skill: No model loaded."
  - **CHEF-C-042.2** `CHEF-C-104` Model output `{"name": "x", ` ends the task done with "No clear reusable skill found in this conversation."
  - **CHEF-C-042.3** `CHEF-C-104` A distilled name equal to an existing skill's ID ends the task done and leaves that skill's file unchanged.
- **CHEF-C-043** Any other failure fails the skill task with its cause. Given a failure while distilling or writing other than unparseable model output, When it happens, Then the task fails with a line naming the cause, never "No clear reusable skill found", and the daemon log records the error.
  - **CHEF-C-043.1** `CHEF-C-104` An injected error thrown while reading the model's answer fails the task with a line holding the error's message.
  - **CHEF-C-043.2** `CHEF-C-104` A thrown value that is not an error object fails the task with a line holding its text, not "skill save failed".
  - **CHEF-C-043.3** `CHEF-C-104` The daemon log holds a line for that failure naming the task.
- **CHEF-C-044** Learning skills from a folder skips only expected file errors. Given a folder to learn from, When a file or sub-folder cannot be read because it is missing, not permitted or gone, Then it is skipped as today; any other failure fails the learn-folder task with a line naming the cause.
  - **CHEF-C-044.1** `CHEF-C-104` A folder with one file that may not be read learns skills from its other files.
  - **CHEF-C-044.2** `CHEF-C-104` An injected unexpected error while reading a file fails the learn-folder task with a line holding its message.

### One-step claims on the chat slot and forced-send keys (first section RP-36, RP-38)

- **CHEF-C-050** A held chat refuses another turn. Characterisation. Given a chat whose slot is held, When a send, continue or regenerate comes, Then it is refused 409 `generation_in_flight`, or `compaction_in_progress` while a compaction holds it, and no message is stored.
  - **CHEF-C-050.1** `CHEF-C-105` A send during a streaming reply answers 409 `generation_in_flight` and the chat gains no message.
  - **CHEF-C-050.2** `CHEF-C-105` A send during a manual compaction answers 409 `compaction_in_progress`.
- **CHEF-C-051** Two turns can never both take a chat. Given two turns for one chat arriving together, When both reach the slot, Then exactly one takes it and the other is refused as in CHEF-C-050, whatever waits happen before the claim.
  - **CHEF-C-051.1** `CHEF-C-105` Two sends with images to one idle chat, started together, end with one reply and one 409 `generation_in_flight`.
  - **CHEF-C-051.2** `CHEF-C-105` With a test delay inserted before the slot claim, two sends to one idle chat still end with one reply and one 409.
  - **CHEF-C-051.3** `CHEF-C-105` Claiming a held slot answers the current holder and leaves it in place.
- **CHEF-C-052** A repeated forced send is answered once. Characterisation of MGCH-C-016. Given a forced send with a request key, When it is sent again, Then the same question, reply and job are answered.
  - **CHEF-C-052.1** `CHEF-C-105` A forced send resent with its request key after it was answered returns the same reply ID and job ID, and the chat holds one reply.
  - **CHEF-C-052.2** `CHEF-C-105` Two forced sends with one request key started together make one job and one reply.
- **CHEF-C-053** Any number of sends with one key make one reply, and the registry is the daemon's. Given forced sends sharing a request key, When they overlap, including after the first was refused, Then at most one job and one reply are made; after a restart a resend is answered from the stored reply; and two daemons in one process never share the registry.
  - **CHEF-C-053.1** `CHEF-C-105` Three forced sends with one request key, started while the first is under way and the first being refused, end with at most one stored reply and one job.
  - **CHEF-C-053.2** `CHEF-C-105` After a daemon restart, a forced send with the request key of a stored reply returns that reply and makes no job.
  - **CHEF-C-053.3** `CHEF-C-105` Two daemons in one process given the same request key each make their own reply, neither waiting on the other.
  - **CHEF-C-053.4** `CHEF-C-105` No module-level registry of forced sends exists; the daemon's wiring holds it.

### Image engine errors (workflows section RP-33)

- **CHEF-C-060** Unreachable and refused prompts end as today. Characterisation. Given a job handed to the image engine, When the engine does not answer, Then the job fails `backend_unreachable`; When the engine refuses the prompt, Then the job fails `backend_failed` and the uploaded input image is removed.
  - **CHEF-C-060.1** `CHEF-C-106` A job submitted while the engine's address answers nothing fails `backend_unreachable` with `string:mgen.error.backend_unreachable`.
  - **CHEF-C-060.2** `CHEF-C-106` An image to image job whose prompt the engine refuses fails `backend_failed`, and the engine stub records a delete of the uploaded input.
- **CHEF-C-061** A refused input upload is a refusal. Given an image to image job, When the engine answers its input upload with a refusal, Then the job fails `backend_failed` with the refusal's status in the reason, not `backend_unreachable`.
  - **CHEF-C-061.1** `CHEF-C-106` An engine stub answering 400 to the input upload ends the job `backend_failed`, whose reason names the upload and 400.
- **CHEF-C-062** An upload whose prompt never ran is removed. Given the input image was uploaded, When the prompt is not answered (no connection or past its deadline), Then the job fails `backend_unreachable` and the daemon asks the engine to delete the upload; a failed delete is logged and does not change the job's outcome.
  - **CHEF-C-062.1** `CHEF-C-106` With an engine stub that accepts the upload and leaves the prompt unanswered past its deadline, the job fails `backend_unreachable` and the stub records a delete of the upload.
  - **CHEF-C-062.2** `CHEF-C-106` When that delete also fails, the daemon log names the upload and the job still ends `backend_unreachable`.
- **CHEF-C-063** A refusal's reason names the error, not the request's values. Given the engine refuses a prompt, When the job's reason is written, Then it holds the engine's error type and the node IDs it names, and no value from the request.
  - **CHEF-C-063.1** `CHEF-C-106` A refusal whose node error carries the received prompt text gives a reason naming the error type and that node ID, without the prompt text.
  - **CHEF-C-063.2** `CHEF-C-106` An error of neither kind thrown while handing a job to the engine fails it `backend_failed`, not `backend_unreachable`, and logs the error. Assumption.

### One workflow path (workflows section RP-34)

- **CHEF-C-070** Unmapped fields are still recorded as ignored. Characterisation of MGEN-C-013.4 and MGCH-C-038.2, through a manifest workflow. Given a workflow that leaves negative prompt unmapped, When a job sets a negative prompt, Then the job runs and its record lists negative prompt as ignored, with the workflow name and version.
  - **CHEF-C-070.1** `CHEF-C-107` A job with a negative prompt on a manifest workflow that leaves it unmapped ends done, and its record lists `negative_prompt` as ignored and names the workflow and version.
  - **CHEF-C-070.2** `CHEF-C-107` Details of that job's generation part lists the ignored field and the workflow, as MGCH-C-038.2 requires.
- **CHEF-C-071** The engine runs only a workflow's graph. Given any job on the local image engine, When it is handed over, Then the prompt is the graph fixed on the job by its workflow, with the mapped values; the daemon has no boot-time workflow list and no built-in graph.
  - **CHEF-C-071.1** `CHEF-C-107` The prompt the engine stub receives for a text to image job equals its workflow's graph with the job's mapped values set.
  - **CHEF-C-071.2** `CHEF-C-107` The media boot options offer no workflow list, and no daemon source builds a graph naming a fixed checkpoint file.
  - **CHEF-C-071.3** `CHEF-C-107` A job reaching the local engine with no graph fixed on it fails `backend_failed` and sends the engine no prompt. Assumption.

### One availability owner (workflows section RP-35)

- **CHEF-C-080** Availability changes are published as today. Characterisation of MGEN-C-004.2 and MGWF-C-011.1. Given a client subscribed to the event stream, When the image engine starts or stops outside the daemon, Then one `mgen.availability` event arrives within the watch interval with no client read; with no subscriber, the watch sends the engine nothing.
  - **CHEF-C-080.1** `CHEF-C-108` Starting the engine stub while one client is subscribed and reads nothing sends one `mgen.availability` with state `ready`.
  - **CHEF-C-080.2** `CHEF-C-108` With no subscriber for three watch intervals, the engine stub receives no health request from the watch.
- **CHEF-C-081** One owner holds and publishes availability. Assumption: reads keep asking the engine as today; only who records and publishes changes. Given any observation of availability (the watch, a status read, an availability read, a submit, a backend start), When it differs from the last one, Then exactly one `mgen.availability` is published, by the availability owner, and every later read answers the owner's value until the next observation.
  - **CHEF-C-081.1** `CHEF-C-108` A status read and an availability read made together just after the engine starts produce one `mgen.availability` event.
  - **CHEF-C-081.2** `CHEF-C-108` After an `mgen.availability` event, the status read's availability equals that event's state.
  - **CHEF-C-081.3** `CHEF-C-108` On a forwarding device, a media host going out of reach is published once as `forward_unreachable`, and the status read then answers it.
  - **CHEF-C-081.4** `CHEF-C-108` One daemon module publishes `mgen.availability`; no other source publishes it.
  - **CHEF-C-081.5** `CHEF-C-108` The page's header chip, status panel and generation panel setup card show the same availability after one event.

### Configuration access from the credential (workflows section RP-46)

- **CHEF-C-090** The page can read its own capabilities. Assumption: the read is `GET /api/v1/auth/whoami`. Given any caller the daemon admits, When it reads its credential, Then the answer lists the capabilities the daemon grants that caller, and nothing secret.
  - **CHEF-C-090.1** `CHEF-C-109` The host's own page reading it gets a list holding `config:write`.
  - **CHEF-C-090.2** `CHEF-C-109` A remote token granted `config:read` only gets a list holding `config:read` and not `config:write`.
  - **CHEF-C-090.3** `CHEF-C-109` A remote caller with no valid credential is refused as on other `/api/v1/` routes.
  - **CHEF-C-090.4** `CHEF-C-109` The answer holds no token, key or secret.
- **CHEF-C-091** Configuration write controls follow `config:write`. Given the Workflows section or the Downloads panel, When the credential read answers, Then write controls are offered only if it lists `config:write`; until it answers the access is unknown, and a failed read counts as no access, both as today.
  - **CHEF-C-091.1** `CHEF-C-109` A page on a media host whose credential holds `config:read` but not `config:write` shows the Workflows section read-only and the Downloads panel's media model rows with no actions (today both offer write actions).
  - **CHEF-C-091.2** `CHEF-C-109` A page on a media host whose credential holds `config:write` offers the Workflows section's write actions and the media model rows' actions.
  - **CHEF-C-091.3** `CHEF-C-109` A page whose credential read fails shows the Workflows section read-only and the media model rows with no actions, as today.
  - **CHEF-C-091.4** `CHEF-C-109` Write access no longer depends on whether the settings read succeeded.

### Input references through the repository (chat continued section RP-54)

- **CHEF-C-095** Input image references resolve as today. Characterisation of MGCH-C-006. Given a generate call or forced send naming a media item as its input, When it is resolved, Then an item referenced by a message of the same chat, or copied into it, is accepted and any other is refused `invalid_input` naming the input image.
  - **CHEF-C-095.1** `CHEF-C-110` A generate call naming an image generated earlier in the same chat submits a job with it as input.
  - **CHEF-C-095.2** `CHEF-C-110` A generate call naming an image of another chat is refused `invalid_input` naming the input image.
  - **CHEF-C-095.3** `CHEF-C-110` The chat's media port holds no database query text; it asks the repository whether a chat references a media item.

## Engineering requirements

- **CHEF-C-100** Engineering. Serves: CHEF-C-001, CHEF-C-002. Each listed proposal is its own change, preceded by a test-only commit of characterisation tests that pass on the base. Changes are made in this order of risk, so a failing one can be held back alone: RP-56, RP-54, RP-38 with RP-36, chat RP-33, RP-34, RP-32, RP-35 (telemetry, skills, distiller), workflows RP-33, RP-34, RP-35, RP-46. The branch is made from the media-generation nsfw-blur branch of the web target and not merged to main.
- **CHEF-C-101** Engineering. Serves: CHEF-C-010, CHEF-C-011. One function builds every chat route refusal body: `{error:{code,message}}`, extended for a media refusal with `category`, `reason`, `reason_key` (the parent's reason string key), and `fields`, `capability` and `machine` when present, with `code` set to the category and `message` to the reason. The forced send, forced continue and part Retry answers go through it; the media routes keep the parent's body builder unchanged.
- **CHEF-C-102** Engineering. Serves: CHEF-C-020, CHEF-C-021. The tool loop parses each call's argument text once, after the stop check between calls and before the caller's before-call hook, the allow-list, approval and the tool. Empty text is no arguments. A parse failure records the call as an error with `string:chef.tool.args_not_json` as its result (tool name, the parser's error message, the text cut to `value:chef.tool_args.excerpt_chars`), emits the tool call as failed, adds the result to the model's messages and goes on to the next call. Tool argument text is logged only as the existing prompt logging setting allows.
- **CHEF-C-103** Engineering. Serves: CHEF-C-030, CHEF-C-031. The parser's hold is computed from the tag list of its phase: it holds the longest end of the unread text that is a proper prefix of some tag of that phase, and releases everything before it. The opening window still closes once more characters than the longest opener's length minus one have been received without an opener, so the set of recognised tags is unchanged. No hold length is written as a number. The copied-note hold after the parser is unchanged.
- **CHEF-C-104** Engineering. Serves: CHEF-C-040, CHEF-C-041, CHEF-C-042, CHEF-C-043, CHEF-C-044. In the telemetry modules, the skill-writing task and the distiller, each catch handles named, expected errors (file missing, not permitted or gone; unparseable JSON from disk or from the model) with today's outcome, and treats anything else as unexpected. Telemetry keeps its best-effort contract: an unexpected error is logged through a rate-limited logger (`value:chef.telemetry.log_interval_s` per operation) holding the operation, error name and message only, and is not rethrown to the caller. The distiller rethrows unexpected errors; the skill and learn-folder tasks fail with the cause's message (or its text for a non-error value) and log it with its stack.
- **CHEF-C-105** Engineering. Serves: CHEF-C-050, CHEF-C-051, CHEF-C-052, CHEF-C-053. The chat slot has one claim operation that, in one synchronous step, takes the slot or answers the current holder; the send, continue and regenerate routes use it instead of a busy read followed by a later claim, and refuse with the existing in-flight refusal when it answers a holder. Forced sends have a registry object, created by the daemon's wiring next to the chat in-flight state, whose claim of a request key, in one synchronous step, registers the caller or answers the send already under way; a waiter re-claims after the earlier send ends, so only one fresh send per key runs at a time. The stored-key lookup stays the fallback after a restart and the parent's job request key still makes one job. Assumption: no database unique index is added, because forced parts are stored inside message records.
- **CHEF-C-106** Engineering. Serves: CHEF-C-060, CHEF-C-061, CHEF-C-062, CHEF-C-063. The image engine client raises two error kinds: unreachable (no connection or past its deadline) and refused (an answer with a non-success status or a prompt with no ID, carrying the status, the engine's error type and the node IDs it names, never input values). The backend maps unreachable to `backend_unreachable` and refused to `backend_failed`, and asks the engine to delete an uploaded input whenever the prompt never ran, logging a failed delete. The job runner fails a job by the kind it receives; any other error fails it `backend_failed` and is logged with its stack.
- **CHEF-C-107** Engineering. Serves: CHEF-C-070, CHEF-C-071. The parent tests that used the boot-time workflow override (MGEN-C-013.4, MGCH-C-038.2 and the image URL test) are first moved to a manifest workflow through the workflows manifest seam; then the boot option, the field-list resolution and the built-in graph builder are deleted. The resolver always resolves through the workflow catalogue (or passes through on a forwarding device), and the backend sends only the graph fixed on the job.
- **CHEF-C-108** Engineering. Serves: CHEF-C-080, CHEF-C-081. One availability owner per daemon, created in the media wiring, holds the last observed availability (local backend or forwarding link). Every availability probe (watch tick, status read, availability route, submit, backend start and its `starting` note) reports its result to it; it publishes `mgen.availability` on change and is the only publisher; the status board reads from it instead of keeping its own copy. The watch schedule (the workflows availability watch interval, only while a subscriber is connected) is unchanged. The page keeps one status query changed in place by events.
- **CHEF-C-109** Engineering. Serves: CHEF-C-090, CHEF-C-091. `GET /api/v1/auth/whoami` needs no capability beyond being admitted; it answers `{ "capabilities": [ ... ] }`, the capabilities the daemon's own capability check grants this request (every capability for the host's own page). The page reads it once per session through one shared query; configuration access is `write` when the list holds `config:write`, `none` when it does not or the read fails, and `unknown` until it answers.
- **CHEF-C-110** Engineering. Serves: CHEF-C-095. The media repository offers a read answering whether a media item is referenced by a message of a given conversation; the chat's media port calls it and holds no query of its own.
- **CHEF-C-111** Engineering. Serves: CHEF-C-002. The tool-call and tool-outcome types of a turn tool are exported by the turn tool module and imported by the generate tools module.

## Design concerns

- `boundaries-and-data-ownership`: applies. Media refusals keep the parent as the source of category and reason while the chat routes own their body (CHEF-C-011); the chat's media port reads references through the repository, not the chat tables (CHEF-C-095); workflows are the only source of an engine graph (CHEF-C-071); availability has one owner (CHEF-C-081); the page learns its access from its own credential, not from another read's success (CHEF-C-090, CHEF-C-091). Requirements: CHEF-C-011, CHEF-C-071, CHEF-C-081, CHEF-C-090, CHEF-C-091, CHEF-C-095.
- `concurrency-and-idempotency`: applies. The chat slot and forced-send keys are claimed in one step, so no await can split a check from its act (CHEF-C-051, CHEF-C-053); repeated and overlapping forced sends make one job and reply (CHEF-C-052, CHEF-C-053); simultaneous availability observations publish once (CHEF-C-081). Requirements: CHEF-C-050, CHEF-C-051, CHEF-C-052, CHEF-C-053, CHEF-C-081.
- `lifecycle-recovery-and-persistence`: applies. After a restart the stored reply answers a resent key (CHEF-C-053); an upload whose prompt never ran is removed (CHEF-C-062); the forced-send registry lives and dies with the daemon's wiring (CHEF-C-053). Requirements: CHEF-C-053, CHEF-C-062.
- `network-sync-and-ordering`: applies. An engine that does not answer is told apart from one that refuses (CHEF-C-060, CHEF-C-061, CHEF-C-062); availability changes reach subscribers without reads, once each (CHEF-C-080, CHEF-C-081); streamed reply text keeps its order and tag recognition while it is released sooner (CHEF-C-030, CHEF-C-031). Requirements: CHEF-C-030, CHEF-C-031, CHEF-C-060, CHEF-C-061, CHEF-C-062, CHEF-C-080, CHEF-C-081.
- `performance-and-scalability`: applies. Reply text reaches the page as soon as it cannot be a tag (CHEF-C-031); unexpected telemetry failures are rate-limited in the log (CHEF-C-041); the watch still probes only while subscribed (CHEF-C-080). Requirements: CHEF-C-031, CHEF-C-041, CHEF-C-080.
- `resource-use`: applies. Uploaded inputs of prompts that never ran are deleted from the engine (CHEF-C-062); the forced-send registry drops a key when its send ends (CHEF-C-053); the watch sends nothing with no subscriber (CHEF-C-080). Requirements: CHEF-C-053, CHEF-C-062, CHEF-C-080.
- `privacy-and-security`: applies. Telemetry failure lines hold no event payload, machine ID or log text (CHEF-C-041); engine refusal reasons hold no request values such as prompt text (CHEF-C-063); unparseable tool arguments are quoted only to the model that wrote them and the reply, cut to a fixed length, and logged only as the prompt logging setting allows (CHEF-C-021); the credential read answers only the caller's own capabilities and no secret, and unauthenticated remote callers are refused (CHEF-C-090); write controls are no longer offered to read-only credentials (CHEF-C-091). Requirements: CHEF-C-021, CHEF-C-041, CHEF-C-063, CHEF-C-090, CHEF-C-091.
- `accessibility-and-localization`: applies. Refusal `message` is the parent's keyed reason, so the page shows the same text as before for a forced send (CHEF-C-011.7) and the parent's reason instead of a bare status line for a refused forced Regenerate or Save & Resend (CHEF-C-011.8); the tool error text is a keyed string (CHEF-C-021). No new control or screen is added; hiding write controls for read-only credentials uses the existing no-access state (CHEF-C-091). Requirements: CHEF-C-011, CHEF-C-021, CHEF-C-091.
- `observability-and-release`: applies. Unexpected telemetry, skill, distiller and engine errors are logged with their cause and skill tasks fail with it (CHEF-C-041, CHEF-C-043, CHEF-C-044, CHEF-C-062, CHEF-C-063); every change is preceded by characterisation tests and the full suites guard it (CHEF-C-001, CHEF-C-002). No feature flag: by the owner's rule the work stays on its branch and is not merged to main (CHEF-C-002). Requirements: CHEF-C-001, CHEF-C-002, CHEF-C-041, CHEF-C-043, CHEF-C-044, CHEF-C-062, CHEF-C-063.
