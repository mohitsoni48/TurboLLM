# Route modules · common

The daemon's three busiest HTTP route files are split into one module per route group, with no change to what any client sees. Today one chat registration function holds every chat route (folders, memory, conversations, tool approvals, the streaming send, continue, stop, the run viewer, message actions, compaction, branching, export and share), and its send handler alone carries validation, upstream resolution, the hold for media generation, the model refusals, persistence and the turn body in one closure. The Code routes are one 470-line registration function, and the External Chat API's generate handler is one long function whose two event streams are not tied to the credential that opened them. The web UI, the Android app and external integrators depend on every answer these routes give, so this feature first records those answers (status codes, JSON bodies, headers and stream frames) as a characterisation corpus on the current code, then moves the routes into per-concern modules behind the same entry points and replays the corpus after every step. Three named fixes ride along, each from the accepted proposals: a malformed JSON body is answered as `invalid_input` instead of being read as an empty one, the External Chat API's streams end when their credential is revoked, and a failed chat title or memory call leaves a log line instead of no trace.

Scope: the routes registered by the chat route registration (`/api/v1/folders` and `/api/v1/folders/{id}`, `/api/v1/memory`, `/api/v1/tokens/usage`, `/api/v1/conversations` and every route under `/api/v1/conversations/{id}` that registration owns, `/api/v1/attachments/{id}`, `/api/v1/tools`, `/api/v1/chat/stop`); every Code route under `/api/v1/code/`; the External Chat API run routes (`POST /api/ext/v1/chats/{id}/messages/generate`, `GET /api/ext/v1/runs`, `GET /api/ext/v1/runs/{id}`, `GET /api/ext/v1/runs/{id}/stream`, `POST /api/ext/v1/runs/{id}/cancel`) and its chat routes (`/api/ext/v1/capabilities`, `/api/ext/v1/chats…`, `/api/ext/v1/messages/{id}`, `/api/ext/v1/audit`); the characterisation corpus of those routes; their split into route-group modules and the send turn's named steps; the malformed-JSON answer on those routes; holding the External Chat API's two streams to their credential; a log line for a failed title or memory side call, a refused engine answer included, and for the title call Code sessions and agent runs make outside the side-work queue.

Not in scope: any change to a route's answer other than the three named fixes; the conversation import route, which is in its own module and is registered by the chat registration function as its last call, and the folder file routes and chat agent routes, which are in their own modules and registered by the server; all three keep their answers and are covered only by the inventory check (RTMD-C-001); the shared body reader used by the other `/api/v1` route modules (settings, routines, terminal, agents, diagnostics and the rest), whose empty-object reading of a malformed body is unchanged; a JSON body that parses to something other than an object (`null`, an array, a number, a string), whose answers are neither pinned nor deliberately changed (see Owner questions); the still-open parts of the chat-model hold (routines skipping with `comfyui_busy`, a held turn stopped during the wait keeping `stats.aborted: false`, the 202-and-follow shape for long held requests); the silent catch in restoring what a Regenerate set aside (a separate proposal); the media module's builder, the web client's media stream parser and the network-info query (listed beside these files in the same proposal, not route work); the settings PATCH refusing unknown fields; the plan's suspected bugs RTMD-SB-1 to RTMD-SB-6 and RTMD-SB-8 (a Code turn stored during a manual compaction, the legacy regenerate and Code stop and send-now succeeding on an unknown ID, the two presented-key parsers, a busy-refused send's attachment files, a `null` body to stop, an attachment read error answered as not found), which the owner deferred and which keep today's behaviour; the web client and the Android app, which need no change; merging to the main branch.

Owns: the route inventory of the routes in scope; the characterisation corpus and its replay rule; the module layout of those route groups and the send turn's steps; the malformed-JSON answer on the routes in scope (`string:rtmd.error.malformed_json`); the credential hold of the External Chat API's run streams; the side-call failure log line. It cites and does not restate: the chat-model hold and its answers (media-generation MGEN-C-031, MGEN-C-033), the External Chat API's error envelope, scopes, audit and idempotency rules, the daemon's admission rules for keys, LAN access and remote access, and the turn, run and store behaviour behind the routes.

Approved by: (pending owner review)

Platforms in scope: web (the desktop daemon that serves the web UI, LAN and remote access, and the External Chat API; `web.md` adds nothing). The Android app's daemon bundles the same chat routes without the Code routes; it is verified only through this corpus, run on the desktop daemon.

## Terms

- **Route in scope**: a method and path listed in Scope.
- **Route group**: the routes that change for one reason. Chat: folders, memory and usage, conversations, tool approvals, send, continue, run control (stop, run viewer, heard report), message actions (edit, delete, variants, activate, fork, the legacy regenerate), compaction, export, share. Code: sessions (create, list, read, settings, title, archive, delete, export), session history (compact, clear, resume, fork, revert), git and commands (status, commit, push, compare URL, exec), environment (shells, agents, stats), turns (messages, stop, send now, stream). External Chat API: runs, chats.
- **Base commit**: the commit of the refactor base branch after chat-engine-fixes and error-surfacing are merged into it, from which the implementation starts, recorded in the corpus (set by the owner's plan-feedback revise, RTMD-SF-8). It holds every media-generation part.
- **Existing suites**: the chat, Code, External Chat API and chat-model hold test suites on the base commit, including the tests chat-engine-fixes and error-surfacing added to them or beside them.
- **Characterisation corpus**: recorded request and answer pairs taken on the base commit, replayed against the refactored daemon.
- **Normalised**: generated IDs, timestamps, `request_id` values and cursor tokens replaced by stable placeholders in order of first appearance, so two answers compare equal when only those differ.
- **Malformed body**: a request body of one or more bytes that does not parse as JSON. An absent or zero-length body is not malformed.
- **Side call**: the title or memory-extraction call a finished chat reply schedules on the side-work queue.
- **Direct title call**: the title call a Code session or an agent run makes for its conversation without the side-work queue.
- **Failed call**: a side call or direct title call that throws, cannot reach the engine, or gets an engine answer whose status is not 2xx.

## Values

Feature-local values, cited as `value:<key>`. Existing values are pinned as they are today.

| Key | Value | Note |
|---|---|---|
| `value:rtmd.chat_stream_keepalive_ms` | 20000 | Existing: idle time before a chat run viewer gets an SSE comment |
| `value:rtmd.send_body_max_bytes` | 8 × 44 MiB + 64 MiB | Existing: the send route's body cap |
| `value:rtmd.module_max_lines` | 300 | Assumption: non-blank lines per route module, the cap already applied to the media store |
| `value:rtmd.function_max_complexity` | 15 | Assumption: cognitive complexity per function, the linter rule's default threshold |

## Strings

Cited as `string:<key>`. API error text is English (see `accessibility-and-localization`).

| Key | English |
|---|---|
| `string:rtmd.error.malformed_json` | The request body is not valid JSON. |

## Product requirements

### Inventory and characterisation

- **RTMD-C-001** Every route in scope keeps its method, path and admission. Given the daemon at the base commit and after the refactor, When the routes in scope are listed and called by each kind of caller (host, keyless LAN peer with a key required, scoped key, remote token), Then the same method and path pairs exist, none is added or removed, and each caller gets the same admission answer: the LAN and Code key checks, the chat conversation gate for Code and MCP-routine conversations, and the External Chat API's audit-then-scope order.
  - **RTMD-C-001.1** `RTMD-C-102` The method and path pairs registered for the routes in scope after the refactor equal the recorded list from the base commit.
  - **RTMD-C-001.2** `RTMD-C-102` A keyless LAN peer with a key required gets 403 `api_key_required` with the Code conversation refusal on a read, an edit, a send and an export of a Code session's conversation, as recorded.
  - **RTMD-C-001.3** `RTMD-C-102` A keyless LAN peer can still post a Deny to the tool-call approve route of a Code session's conversation and gets the recorded answer, not the conversation gate's refusal.
  - **RTMD-C-001.4** `RTMD-C-102` A non-reading request to an MCP routine's run conversation from a caller the Code key check refuses gets 403 `api_key_required` with the MCP routine refusal, and a read of it is answered.
  - **RTMD-C-001.5** `RTMD-C-105` An External Chat API key without `runs:write` calling generate gets the recorded scope refusal, and an audit row for `run.start` is written.
  - **RTMD-C-001.6** `RTMD-C-102` `POST /api/v1/conversations/import`, the folder file routes and the chat agent routes answer their recorded corpus cases unchanged.
  - **RTMD-C-001.7** `RTMD-C-104` `/api/v1/code/` routes on a build without Code support are still absent, and on the desktop each still requires the Code key check.
  - **RTMD-C-001.8** `RTMD-C-102` A daemon started with two empty unfinished replies marks both stopped once at startup and logs the count, as recorded.

- **RTMD-C-002** The chat routes answer as on the base commit. Given the corpus cases of each chat route group (at least one success per route and every refusal the route gives today), When they are replayed against the refactored daemon with the same stores and a scripted engine, Then each answer has the recorded status, normalised JSON body, `Content-Type`, and `Content-Disposition` where present.
  - **RTMD-C-002.1** `RTMD-C-101` Folders, memory, token usage and tools cases replay equal.
  - **RTMD-C-002.2** `RTMD-C-101` Conversation list (including an unknown cursor's 400 `invalid_cursor`), create, read, update, delete, folder move and save-skill cases replay equal; the read still omits each message's stored document text.
  - **RTMD-C-002.3** `RTMD-C-101` Attachment download, export (its `Content-Disposition` file name and `application/json` type) and share URL cases replay equal.
  - **RTMD-C-002.4** `RTMD-C-101` Message edit, delete, variants, activate, fork, heard report and legacy regenerate cases replay equal, including 409 `stale_message`, 409 `not_spoken_reply` and 409 `spoken_reply`.
  - **RTMD-C-002.5** `RTMD-C-101` Tool-call approve cases replay equal for every decision and every refusal (403 `api_key_required`, 403 `forbidden`, 404 `not_found`, 400 `invalid_input`).
  - **RTMD-C-002.6** `RTMD-C-101` Manual compaction cases replay equal: 404, 400 `nothing_to_compact`, 409 `compaction_in_progress`, the compacted conversation, and the delete of a compaction.
  - **RTMD-C-002.7** `RTMD-C-101` Stop cases replay equal: `{ ok: true, stopped }` with and without `messageId`, and 400 `invalid_input` without `conversationId`.
  - **RTMD-C-002.8** `RTMD-C-101` The corpus replays green against the base commit, and the existing route suites pass there.
  - **RTMD-C-002.9** Retired: it allowed no change to the existing suites but import paths, which the owner's plan-feedback revise widens (RTMD-SF-4, RTMD-SF-5, RTMD-SF-6, RTMD-SF-8); replaced by RTMD-C-002.10 to RTMD-C-002.14.
  - **RTMD-C-002.10** `RTMD-C-101` After the refactor the existing suites pass, and judged by their diff against the base commit every changed line is of a kind RTMD-C-002.11 to RTMD-C-002.14 allow.
  - **RTMD-C-002.11** `RTMD-C-101` A changed import statement of an existing test only changes the module it imports from or is split into one statement per module, and the union of names that test file imports is unchanged.
  - **RTMD-C-002.12** `RTMD-C-101` A changed assertion of an existing test pinned the old reading of a malformed body on a route in scope (or the capped body reader's reading of one), is listed as changed by RTMD-C-011, and now pins the answer RTMD-C-011 gives (or the capped reader's malformed result).
  - **RTMD-C-002.13** `RTMD-C-101` A changed line of an existing test that reads source files changes only a file path literal or an expected list of files, and what the test asserts about the code is unchanged.
  - **RTMD-C-002.14** `RTMD-C-101` The existing source-reading check that counts the code-routine decision's call lines in the chat entry point is removed, and RTMD-C-005.9 is its replacement.

- **RTMD-C-003** The Code routes answer as on the base commit. Given the corpus cases of each Code route group, When they are replayed against the refactored daemon, Then each answer has the recorded status, normalised JSON body and headers.
  - **RTMD-C-003.1** `RTMD-C-101` Session create, list, read, mode, thinking budget, reasoning effort, last usage, title, archive, delete and export cases replay equal, including 409 `run_active` and the markdown export's headers.
  - **RTMD-C-003.2** `RTMD-C-101` Compact, clear, resume, fork and revert cases replay equal, including 409 `session_cleared`, 409 `session_reverted`, 400 `nothing_to_clear`, 400 `not_cleared` and 503 `remote_unavailable`.
  - **RTMD-C-003.3** `RTMD-C-101` Git status, commit (each mapped refusal), push, compare URL and exec cases replay equal.
  - **RTMD-C-003.4** `RTMD-C-101` Shells, shell validate (403 `host_only`), agents, agent install (400 `unsupported_media_type`) and stats cases replay equal.
  - **RTMD-C-003.5** `RTMD-C-101` A turn posted to a session answers 202 with `ok`, `queued`, `steered` and `userMessageId` as recorded, and 400 `no_task` when there is nothing to run.

- **RTMD-C-004** The External Chat API routes answer as on the base commit. Given the corpus cases of the runs and chats routes, When they are replayed, Then each answer has the recorded status, normalised error envelope or body, and the `Retry-After` and `X-Ext-User-Message-Id` headers where present.
  - **RTMD-C-004.1** `RTMD-C-101` Chats create, list, read, update, delete, message create, message read, update and delete, capabilities and audit cases replay equal, including each shape guard's 400 with its `param`.
  - **RTMD-C-004.2** `RTMD-C-105` Generate without an event-stream `Accept` answers 202 with the run record and the `X-Ext-User-Message-Id` header naming the created user message.
  - **RTMD-C-004.3** `RTMD-C-105` Generate retried with the same `Idempotency-Key` and owner reattaches to the same run, and an aged-out replay is refused as recorded rather than starting a second run.
  - **RTMD-C-004.4** `RTMD-C-105` Run list, read, cancel (409 `not_active` on an ended run) and other owners' runs (404 `not_found`) replay equal.

### Streams

- **RTMD-C-005** The send route decides and answers as today. Given a conversation and a scripted engine, When `POST /api/v1/conversations/{id}/messages` is called, Then refusals come in today's order (body cap, non-string fields, forced generation, field types, reply mode, voice clips, clip in images, non-image attachment, empty message, unknown conversation, upstream refusal unless held, model capability refusal, busy chat), a refused send stores no row and, except the busy refusal, no file (the busy refusal comes after the attachments are saved and leaves them as today, narrowed by the owner's plan-feedback revise, RTMD-SF-3), and an accepted send answers an event stream whose frames equal the recorded ones.
  - **RTMD-C-005.1** `RTMD-C-103` A body that fails two checks gets the earlier check's answer, for each recorded pair of adjacent checks.
  - **RTMD-C-005.2** Retired: it asked for an unchanged attachment store after the busy refusal too, which the base commit does not give (RTMD-SF-3); replaced by RTMD-C-005.10 and RTMD-C-005.11.
  - **RTMD-C-005.3** `RTMD-C-106` A declared length over `value:rtmd.send_body_max_bytes` gets 413 `payload_too_large` without the body being read, and a chunked body is cut off once it passes the cap.
  - **RTMD-C-005.4** `RTMD-C-103` An accepted text send streams `meta` first with `id` 0 and the user and reply message IDs, then the scripted reply's frames with increasing `id`s, equal after normalising to the recorded stream.
  - **RTMD-C-005.5** `RTMD-C-103` Of two sends to one conversation started together, one streams and the other gets 409 `generation_in_flight`, and only one question and reply pair is stored.
  - **RTMD-C-005.6** `RTMD-C-103` Closing the send's response mid-reply does not stop the turn; the reply is saved complete.
  - **RTMD-C-005.7** `RTMD-C-103` A spoken reply asked with live audio streams `audio_chunk` frames without an `id`, between numbered frames, as recorded.
  - **RTMD-C-005.8** `RTMD-C-103` A model that cannot hear gets 409 `audio_unsupported` for a voice-clip send, and an engine that withholds vision gets 400 `vision_unavailable` for an image send.
  - **RTMD-C-005.9** `RTMD-C-103` A test that makes the exported code-routine decision refuse sees both a send's and a continue's turn run with Code routine authoring refused.
  - **RTMD-C-005.10** `RTMD-C-103` After each refused send, the busy refusals (409 `generation_in_flight` and 409 `compaction_in_progress`) included, the conversation's messages and variant groups are unchanged.
  - **RTMD-C-005.11** `RTMD-C-103` After each refused send other than the busy refusals, the attachment store is unchanged.

- **RTMD-C-006** A send held for media generation behaves as today (MGEN-C-031, MGEN-C-033). Given the GPU is held for media generation, When a send arrives, Then its stream opens at once and waits, and when the hold ends the turn runs on the returned model; when the model does not come back, or comes back unable to take the send, the send's question and reply rows are removed and the stream ends with one `error` frame carrying the recorded code.
  - **RTMD-C-006.1** `RTMD-C-103` A held text send's stream opens before the hold ends and its reply frames follow the hold's end.
  - **RTMD-C-006.2** `RTMD-C-103` A held send whose model does not come back ends with an `error` frame of code `reload_failed`, and its question and reply rows are gone.
  - **RTMD-C-006.3** `RTMD-C-103` A held voice-clip send whose returned model cannot hear ends with an `error` frame of code `audio_unsupported`, and its rows are gone.

- **RTMD-C-007** Continue, Regenerate and Save & Resend behave as today. Given a conversation ending on a question and its reply, When `POST /api/v1/conversations/{id}/continue` is called plain, with `regenerate`, or with `edit`, Then the refusals and their order are as recorded, nothing is set aside or branched when the call is refused, and an accepted call streams the recorded frames.
  - **RTMD-C-007.1** `RTMD-C-103` A Regenerate refused by its upstream leaves the replaced reply active.
  - **RTMD-C-007.2** `RTMD-C-103` A Regenerate naming a `messageId` that is not the last message gets 409 `stale_message`, and nothing is set aside.
  - **RTMD-C-007.3** `RTMD-C-103` `edit` with `regenerate` gets 400 `invalid_input`, and `edit` of an inactive question gets 409 `stale_message`.
  - **RTMD-C-007.4** `RTMD-C-103` A held Regenerate whose model does not come back shows the replaced reply active again and ends with an `error` frame of code `reload_failed`.
  - **RTMD-C-007.5** `RTMD-C-103` An accepted Regenerate streams frames equal after normalising to the recorded stream, and its reply joins the replaced reply's variant group.

- **RTMD-C-008** The chat run viewer behaves as today. Given a chat turn, When `GET /api/v1/conversations/{id}/stream` is opened with or without `run`, `fromSeq` and `audio`, Then it replays and follows the run by today's rules, keeps an idle stream open with comments, ends a lagging viewer with `lagged`, and ends when its caller's way in is withdrawn.
  - **RTMD-C-008.1** `RTMD-C-103` With `run` and `fromSeq` 3, the viewer's first numbered frame has `id` 3.
  - **RTMD-C-008.2** `RTMD-C-103` Without `run` and with no turn holding the chat, the answer is 200 with an empty event stream.
  - **RTMD-C-008.3** `RTMD-C-103` A viewer attaching to a run under way gets an un-numbered `meta` frame first.
  - **RTMD-C-008.4** `RTMD-C-103` A viewer with no frame due for `value:rtmd.chat_stream_keepalive_ms` gets a `: keepalive` comment.
  - **RTMD-C-008.5** `RTMD-C-103` Revoking the key a LAN viewer used ends its stream and stops the turn that key started.

- **RTMD-C-009** The Code run stream behaves as today. Given a Code session, When `GET /api/v1/code/sessions/{id}/stream` is opened, Then it sends the in-flight `meta` when a turn runs, then `queue`, then `todos` when the checklist is not empty, then the run's numbered frames from `fromSeq`, and it ends when the key that opened it is revoked while the run goes on.
  - **RTMD-C-009.1** `RTMD-C-104` A stream opened mid-turn starts with `meta`, `queue` and `todos` frames in that order, as recorded.
  - **RTMD-C-009.2** `RTMD-C-104` Revoking the key that opened the stream ends it, and the session's run still completes.

- **RTMD-C-010** The External Chat API run streams send today's frames. Given a run, When generate is called with an event-stream `Accept`, or `GET /api/ext/v1/runs/{id}/stream` is opened with or without `after`, Then generate's stream starts with an un-numbered `run` frame holding `run_id`, `user_message_id`, `message_id` and `event_seq` 0, both streams send the run's frames with `id` equal to `event_seq`, a non-integer or past-the-end `after` gets 400 `invalid_input` with `param` `after`, an aged-out cursor gets 409 `replay_window_exceeded`, and closing a stream never cancels the run.
  - **RTMD-C-010.1** `RTMD-C-105` Generate's event stream starts with the `run` frame as recorded, followed by numbered frames from 1.
  - **RTMD-C-010.2** `RTMD-C-105` `after=abc`, `after=1.5` and an `after` past the last frame each get 400 `invalid_input` with `param` `after`.
  - **RTMD-C-010.3** `RTMD-C-105` A cursor older than the replay buffer gets 409 `replay_window_exceeded`.
  - **RTMD-C-010.4** `RTMD-C-105` Closing either stream mid-run leaves the run running to completion.

### Named fixes

- **RTMD-C-011** A malformed body is refused, not read as empty. Given a route in scope that reads a JSON body, When it receives a malformed body, Then it answers 400 with code `invalid_input` and `string:rtmd.error.malformed_json` (in the External Chat API envelope with type `invalid_request`) at the point where it reads its body, and changes nothing; checks made before the body is read (path lookups, gates, the body cap, content type) keep their place, and an absent or empty body is read as today. Send and continue read the body before they look the conversation up, so only the body cap's 413 and the conversation gate's 403 come before their malformed answer, and an unknown conversation gets the malformed answer; Code routes that look the session up before reading the body keep their 404 first (made explicit by the owner's plan-feedback revise, RTMD-SF-2).
  - **RTMD-C-011.1** `RTMD-C-106` A malformed body to the send route gets 400 `invalid_input` with `string:rtmd.error.malformed_json`, where the base commit answered "Type a message, record one, or attach an image or file."
  - **RTMD-C-011.2** `RTMD-C-106` A malformed body to continue gets 400 `invalid_input` with `string:rtmd.error.malformed_json`, no reply placeholder is created and nothing is set aside, where the base commit started a plain continue.
  - **RTMD-C-011.3** `RTMD-C-106` A malformed body to `POST /api/v1/code/sessions` gets 400 `invalid_input` with `string:rtmd.error.malformed_json`, and no session is created.
  - **RTMD-C-011.4** `RTMD-C-106` A malformed body to generate gets 400 with type `invalid_request`, code `invalid_input` and `string:rtmd.error.malformed_json`, and no message, run or idempotency entry is created.
  - **RTMD-C-011.5** `RTMD-C-106` For every route in scope that reads a JSON body, its malformed-body corpus case gets the new answer, and its other cases still replay equal.
  - **RTMD-C-011.6** `RTMD-C-106` A continue with no body still starts a plain continue as recorded.
  - **RTMD-C-011.7** `RTMD-C-106` A malformed body to a route outside scope that reads the shared body reader (for example creating a routine) gets the same answer as on the base commit.
  - **RTMD-C-011.8** `RTMD-C-101` Every corpus case whose answer differs from the base commit names RTMD-C-011, and no other case differs.
  - **RTMD-C-011.9** `RTMD-C-106` A malformed body to the send route of a conversation that does not exist gets 400 `invalid_input` with `string:rtmd.error.malformed_json`, not 404.
  - **RTMD-C-011.10** `RTMD-C-106` A malformed body to continue of a conversation that does not exist gets 400 `invalid_input` with `string:rtmd.error.malformed_json`, not 404.
  - **RTMD-C-011.11** `RTMD-C-106` A malformed body to the send route with a declared length over `value:rtmd.send_body_max_bytes` gets 413 `payload_too_large`, as recorded.
  - **RTMD-C-011.12** `RTMD-C-106` A malformed body to the send route of a Code session's conversation from a keyless LAN peer with a key required gets the gate's 403 `api_key_required`, as recorded.
  - **RTMD-C-011.13** `RTMD-C-106` A malformed body to the title route of a Code session that does not exist gets 404 `not_found`, as recorded.

- **RTMD-C-012** An External Chat API stream ends when its credential goes. Given a stream opened by generate or by the run stream route with an External Chat API key, When that key is revoked, Then the stream closes without further frames, the run goes on, and streams opened with other keys stay open.
  - **RTMD-C-012.1** `RTMD-C-105` Revoking the key ends generate's event stream with no frame after the revocation.
  - **RTMD-C-012.2** `RTMD-C-105` Revoking the key ends a `GET /api/ext/v1/runs/{id}/stream` with no frame after the revocation.
  - **RTMD-C-012.3** `RTMD-C-105` After the revocation the run completes and its reply is stored, as read with another valid key.
  - **RTMD-C-012.4** `RTMD-C-105` A stream opened with a second key that is not revoked keeps receiving frames to the run's end.

- **RTMD-C-013** A failed side call leaves a trace. Given a finished chat reply schedules a title or memory side call, or a Code session or agent run makes a direct title call, When that call fails (a thrown error, an unreachable engine, or an engine answer whose status is not 2xx), Then the daemon writes one log line naming the conversation ID, the kind of call and the error message, with no message text, and the chat's answers and the next queued side call are unaffected. (The refused engine answer and the direct title call were added by the owner's plan-feedback revise, RTMD-SF-9 and RTMD-SF-10; the first fixes RTMD-SB-7.)
  - **RTMD-C-013.1** `RTMD-C-108` A title call whose engine request fails writes one log line with the conversation ID, `title` and the error, and the conversation keeps its title.
  - **RTMD-C-013.2** `RTMD-C-108` A memory call that throws writes one log line with the conversation ID, `memory` and the error, and the next held side call of that conversation still runs.
  - **RTMD-C-013.3** `RTMD-C-108` Neither log line contains the question's or the reply's text.
  - **RTMD-C-013.4** `RTMD-C-108` A title side call the engine answers with status 503 writes one log line with the conversation ID, `title` and an error naming status 503, and the conversation keeps its title.
  - **RTMD-C-013.5** `RTMD-C-108` A memory side call the engine answers with status 500 writes one log line with the conversation ID, `memory` and an error naming status 500, and no memory fact is stored.
  - **RTMD-C-013.6** `RTMD-C-108` A Code session's direct title call whose engine request fails writes one log line with the conversation ID, `title` and the error, the session keeps its title, and the daemon keeps serving requests.

### Structure

- **RTMD-C-014** Each route group can be changed on its own. Given the refactored source, When the route modules are inspected and measured, Then each route group is its own module, each entry point only registers groups, each handler is a named function over the request-parsing layer, and the modules are within the size, complexity and lint limits.
  - **RTMD-C-014.1** Retired: it left no room for the conversation import route's registration call, which the chat entry point makes last (RTMD-SF-7); replaced by RTMD-C-014.8.
  - **RTMD-C-014.2** `RTMD-C-104` The Code registration entry point holds one registration call per Code route group and no handler body.
  - **RTMD-C-014.3** `RTMD-C-105` The generate handler is a sequence of named steps, and both External Chat API streams are written by one stream writer.
  - **RTMD-C-014.4** `RTMD-C-107` No route module has more than `value:rtmd.module_max_lines` non-blank lines.
  - **RTMD-C-014.5** `RTMD-C-107` No function in the route modules exceeds cognitive complexity `value:rtmd.function_max_complexity`.
  - **RTMD-C-014.6** `RTMD-C-107` The route modules carry no lint or type suppression comment, and the project's linter reports no finding in them.
  - **RTMD-C-014.7** `RTMD-C-103` The send turn's validate, resolve upstream, persist and run steps can each be called alone in a test, without an HTTP request.
  - **RTMD-C-014.8** `RTMD-C-102` The chat registration entry point holds the startup reconcile, the conversation gate, one registration call per chat route group and, last, the conversation import route's registration call, and no handler body.
  - **RTMD-C-014.9** `RTMD-C-103` The chat registration entry point does not export the code-routine authorisation decision; only the module production calls it from does.

## Engineering requirements

- **RTMD-C-101** Engineering. Serves: RTMD-C-002, RTMD-C-003, RTMD-C-004, RTMD-C-005, RTMD-C-007, RTMD-C-008, RTMD-C-010. The characterisation corpus is recorded on the base commit before any route moves: per route in scope, one success case and one case per refusal the route gives, a malformed-body case per route that reads a JSON body, and stream cases driven by a scripted engine with fixed frames. Each case stores the request, the status, the normalised body or frame list (event, `id`, data), and the headers named in RTMD-C-002 and RTMD-C-004. The corpus passes on the base commit and after every move; a case is changed only by RTMD-C-011, and every change is listed in the corpus with the requirement that made it. The existing suites keep their assertions, with only these changes allowed (widened by the owner's plan-feedback revise, RTMD-SF-4 to RTMD-SF-6): an import may change its module or be split into one statement per module when the union of imported names is unchanged; an assertion that pinned the old malformed reading of a route in scope, listed as changed by RTMD-C-011, is updated to the new answer by the test author; in tests that read source files, file path literals and expected file lists may change with no change to what they assert; and the source-reading check of the code-routine decision's call lines is retired in favour of the behavioural check of RTMD-C-005.9.
- **RTMD-C-102** Engineering. Serves: RTMD-C-001, RTMD-C-002, RTMD-C-014. The chat registration function stays the one chat entry point and the server calls it as today. It runs the startup reconcile of unfinished replies once, registers the conversation gate on `/api/v1/conversations/{id}` and its sub-paths before any route under them, then calls one registration function per chat route group, each in its own module, in an order that matches every path to the same handler as on the base commit. After the groups it calls the conversation import route's registration, last, as on the base commit. Shared helpers (the error answer, the in-flight refusal, the client view of messages, the edit-branching transaction) live in one chat route support module. The chat and Code entry points may re-export helper names that existing tests import from them, except the code-routine authorisation decision (RTMD-C-103).
- **RTMD-C-103** Engineering. Serves: RTMD-C-005, RTMD-C-006, RTMD-C-007, RTMD-C-008, RTMD-C-014. The send is a send-turn service with four steps: validate (the parsed body to the send's needs, or the request's refusal), resolve upstream (the upstream, or the hold to wait out, or the refusal), persist (attachments saved, then the conversation re-read, the busy check, the question and placeholder rows and the in-flight claim, with no wait between the busy check and the claim), and run (the detached turn, held or not). Continue reuses resolve upstream and run. The held path keeps one shape for send and continue: wait out the hold, resolve again, run or undo and send one `error` frame. The code-routine authorisation decision stays one named, exported function that both send and continue call, and its tests drive it from the module production calls it from, which is not the chat entry point. The run viewer is one function shared by send, continue, forced generation and the viewer route.
- **RTMD-C-104** Engineering. Serves: RTMD-C-001, RTMD-C-003, RTMD-C-009, RTMD-C-014. The Code registration function stays the one Code entry point, loaded as today only where Code is supported, and calls one registration function per Code route group. The run manager, worktree removal seam and session-auth wiring are passed in as today.
- **RTMD-C-105** Engineering. Serves: RTMD-C-001, RTMD-C-004, RTMD-C-010, RTMD-C-012, RTMD-C-014. The generate handler runs named steps in today's order (listed as the base commit runs them by the owner's plan-feedback revise, RTMD-SF-1): read and shape-guard the body, scope, idempotent replay, validation (the empty and size checks), chat reservation and chat lookup, hold wait and model refusal, context fit, limiter charge, persist, start run, respond. One stream writer serves generate's stream and the run stream route; it is wrapped in the daemon's credential hold for streams, so revoking the key ends it through its abort, which closes only the subscription. Middleware order (audit before scope) is unchanged.
- **RTMD-C-106** Engineering. Serves: RTMD-C-005, RTMD-C-011. The routes in scope read their bodies through one request-parsing layer that returns a parsed value, an empty-body marker (read as `{}`, as today), or a malformed marker; the send route's capped reader returns too large, malformed or a value. Each route group answers the malformed marker in its own envelope. The shared body reader used by other `/api/v1` modules is not changed.
- **RTMD-C-107** Engineering. Serves: RTMD-C-014. Size and complexity are measured with the project's linter configuration on the route modules: the chat route group modules and their support module, the Code route group modules, and the External Chat API runs and chats modules.
- **RTMD-C-108** Engineering. Serves: RTMD-C-013. A side call's failure is reported once, at the side-work queue, with the conversation ID, the call kind and the error message: the title and memory calls stop swallowing their own errors and let them reach the queue, an engine answer whose status is not 2xx becomes an error naming that status, and the queue logs and continues. A direct title call's failure is reported once, with the same line (kind `title`), at its call site, and is not left unhandled (extended by the owner's plan-feedback revise, RTMD-SF-9 and RTMD-SF-10). Nothing else about the side calls (delays, the voice quiet window, skips while the model is out) changes.

## Design concerns

- `boundaries-and-data-ownership`: applies. Only the HTTP layer moves: stores, the turn and run services, the hold and the admission rules stay where they are and are called as today (RTMD-C-102, RTMD-C-103, RTMD-C-104, RTMD-C-105). The new malformed-body answer is confined to the routes in scope; the shared body reader of other modules is untouched (RTMD-C-106, RTMD-C-011.7). Requirements: RTMD-C-001, RTMD-C-011, RTMD-C-014.
- `concurrency-and-idempotency`: applies. The send's busy check and in-flight claim keep no wait between them, so two concurrent sends still give one stream and one 409 (RTMD-C-005.5); refusals still come before any row, and before any file except on the busy refusal (RTMD-C-005.10, RTMD-C-005.11); continue sets nothing aside until every check has passed (RTMD-C-007); the External Chat API idempotent replay keeps its place before validation (RTMD-C-004.3). Requirements: RTMD-C-004, RTMD-C-005, RTMD-C-007.
- `lifecycle-recovery-and-persistence`: applies. The startup reconcile of unfinished replies runs once, as today (RTMD-C-001.8); turns stay detached from their requests, so closing a response never stops one (RTMD-C-005.6, RTMD-C-010.4); a held turn that cannot be answered still undoes its rows or restores what it set aside (RTMD-C-006, RTMD-C-007.4). Requirements: RTMD-C-005, RTMD-C-006, RTMD-C-007, RTMD-C-010.
- `network-sync-and-ordering`: applies. Stream frame order, `id` numbering, resume cursors, keep-alive comments and the lag rule are pinned by the corpus (RTMD-C-005, RTMD-C-008, RTMD-C-009, RTMD-C-010). Requirements: RTMD-C-005, RTMD-C-008, RTMD-C-009, RTMD-C-010.
- `performance-and-scalability`: applies narrowly. The send body cap is still enforced before and while reading (RTMD-C-005.3); the split adds no extra body reads or buffering per request (RTMD-C-106). No other performance target changes. Requirements: RTMD-C-005.
- `resource-use`: applies. Each stream still releases its subscription and keep-alive timer when it ends; a revoked External Chat API stream now releases them too instead of running to the run's end (RTMD-C-012). Requirements: RTMD-C-008, RTMD-C-012.
- `privacy-and-security`: applies. The conversation gate and the Code and scope checks keep their coverage, including routes added later under a conversation (RTMD-C-001); the code-routine decision cannot be bypassed by moving it (RTMD-C-005.9); a revoked External Chat API key stops receiving a run's frames (RTMD-C-012); the new log line holds no message text (RTMD-C-013.3). Requirements: RTMD-C-001, RTMD-C-012, RTMD-C-013.
- `accessibility-and-localization`: does not apply. No screen changes; the routes answer machine clients and the web UI, which acts on `code`. The one new message is English, as every existing API error message is (Assumption).
- `observability-and-release`: applies. A failed side call or direct title call, a refused engine answer included, is logged once (RTMD-C-013); existing log lines (the startup reconcile count, a failed turn) are unchanged (RTMD-C-001.8). No flag: the refactor ships whole on the branch, each move keeping the corpus green (RTMD-C-002.8, RTMD-C-101), with no merge to the main branch. Requirements: RTMD-C-002, RTMD-C-013.

## Assumptions

- Assumption: the module size cap is 300 non-blank lines and the function complexity cap is the linter rule's default of 15 (`value:rtmd.module_max_lines`, `value:rtmd.function_max_complexity`).
- Assumption: the malformed-body answer applies only to the routes in scope; other `/api/v1` modules keep reading a malformed body as `{}`.
- Assumption: an absent or zero-length body is still read as `{}` on every route.
- Assumption: a revoked External Chat API key ends only the stream; the run is not cancelled.
- Assumption: the side-call log names the call kind (`title` or `memory`) and is written at the daemon's normal log level, since the daemon has no debug level.
- Assumption: the existing suites may change only as RTMD-C-101 allows (import modules, malformed-reading assertions named by RTMD-C-011, source-reading file paths, the retired call-line check).
- Assumption: the error a refused engine answer becomes names its status as `engine answered <status>`; the criteria only require that the status is named.

## Owner questions

- A JSON body of `null` on some chat routes (for example stop) answers today with a bare 500 that is not JSON, and an array is read as an empty object. Recommended: answer any non-object body on the routes in scope with 400 `invalid_input` and "The body must be a JSON object.", the message the folder and conversation routes already give. This spec leaves those answers unpinned and unchanged until the owner decides.
- Should the External Chat API's revoked-key rule also cancel the run? This spec assumes not, matching a client that disconnects.
