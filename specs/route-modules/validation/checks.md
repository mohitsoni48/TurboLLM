# Checks · route modules

How every criterion of `common.md` is observed (`web.md` adds none). Each method names the criteria it proves, its preconditions, its steps and what is observed, in terms the test author can bind to the daemon's own test tooling. Values come from the spec's Values table (`value:<key>`) and text from its Strings table (`string:<key>`), never from a method.

Pass rules for every method: a criterion passes only when every listed observation holds in one run; a timeout, a missing frame, a harness error or a skipped case is a failure, never a skip. Every replay compares answers through vector judge `rtmd_replay_judge` (normalising by `rtmd_normalise`), whose own cases fix pass and fail. A method run on the candidate is also run, unchanged, on the base commit, except where it says the base commit answers differently (the RTMD-C-011 fixes, RTMD-C-012 and RTMD-C-013); a method that passes on the base commit where it says the base commit differs is itself broken.

## Harness

- **base daemon** and **candidate daemon**: the desktop daemon built from the base commit named in the corpus (the refactor base branch's commit after chat-engine-fixes and error-surfacing were merged into it, Terms), and from the candidate under test, each booted in-process on a fresh data folder with the test daemon harness the route suites already use, on a free port, with a fixed clock (so export file names and stored times repeat) and with the External Chat API enabled.
- **scripted engine**: the stand-in chat engine both daemons talk to. Each turn's reply is a fixed list of frames (text deltas, a reasoning delta, one tool call, live audio chunks for a spoken reply), and it can be told to pause before a given frame until released, to fail a request (refuse the connection or reset it mid-answer), to answer a request of a given kind with a given non-2xx status (such as 503 or 500) and a JSON error body, to answer that it cannot hear audio, or to withhold vision. It records every request it receives with its kind (turn, title, memory extraction) and time.
- **hold control**: the media-generation hold of the GPU (MGEN-C-031) started and ended by the test, with the returned model chosen by the test: the same model, none (it does not come back), or one that cannot hear.
- **callers**: **host** (the daemon's own loopback caller), **keyless LAN peer** (another address on a LAN-exposed daemon with "Require an API key" on), **LAN peer with key K** (same, presenting stored key K), **remote token** (a scoped remote-access token on the ingress), **ext key E1** and **ext key E2** (two stored External Chat API keys of one tenant, each with `chats:read`, `chats:write` and `runs:write` unless a method says otherwise), each usable from a LAN peer and from the host. A caller's key is revoked through the daemon's own key removal route.
- **corpus**: the characterisation corpus RTMD-C-101 describes, recorded on the base daemon before any route moves and committed with the tests. One case per file entry: an ID, the route group, the caller, the stores' starting state (fixture conversations, a Code session, a run), the request (method, path, headers, body bytes, including a malformed body and no body where a route reads one), the answer (status, the headers RTMD-C-002 and RTMD-C-004 name, the body or the frame list as event, `id` and data) and `changedBy`, the requirement IDs that change this case (only RTMD-C-011 is allowed). The corpus names the base commit's hash.
- **replay**: run every case of a route group against a daemon and judge each answer with `rtmd_replay_judge` against the recorded one, passing the daemon's own address as the `<origin>` environment text.
- **store probe**: a conversation's messages and their variant groups read straight from the store, the attachment folder's file list, the stored memory facts, the Code session list and each session's title, and the External Chat API's run, message and idempotency entries.
- **log capture**: every line the daemon writes to its log during a method, in order.
- **route inventory**: the method and path pairs registered for the routes in scope, read from the router after boot (middleware excluded), judged by vector judge `rtmd_inventory_diff`.
- **existing suites**: the chat, Code, External Chat API and chat-model hold test files present at the base commit (Terms), the tests chat-engine-fixes and error-surfacing added to or beside them included.
- **source probe**: the candidate's route module files: the chat route group modules and their support module, the Code route group modules, and the External Chat API runs and chats modules (RTMD-C-107), plus the two registration entry points.

## Inventory and admission

### contract:rtmd-route-inventory

Proves RTMD-C-001.1. Preconditions: base and candidate daemons booted, Code supported. Steps: read the route inventory of the routes in scope from each. Observed: `rtmd_inventory_diff` over the base list and the candidate list gives `pass` (no pair added or removed, none registered a different number of times). The judge's cases `iv-001` to `iv-005` fix that order does not matter and that a dropped, added, renamed or doubled route fails.

### contract:rtmd-code-conversation-gate

Proves RTMD-C-001.2 and RTMD-C-001.3. Preconditions: candidate daemon LAN-exposed with "Require an API key" on; a Code session whose conversation has a pending tool call awaiting approval. Steps: as the keyless LAN peer, (1) read the conversation, (2) edit a message of it, (3) send to it, (4) export it; (5) post a Deny to its tool-call approve route; (6) post an Allow to it; then repeat (1) to (4) as the LAN peer with a valid key. Observed: (1) to (4) each answer 403 `api_key_required` with the Code conversation refusal message, equal to the corpus cases; the store probe shows the conversation unchanged and no turn started; (5) answers the recorded Deny answer, not the gate's refusal, and the tool call is denied; (6) answers the recorded refusal of an Allow; the keyed caller's (1) to (4) answer as recorded for an admitted caller.

### contract:rtmd-mcp-routine-gate

Proves RTMD-C-001.4. Preconditions: a chat routine whose agent lists an MCP server tool, with a run conversation; candidate daemon LAN-exposed with a key required. Steps: as the keyless LAN peer, PUT an edit of the run's question, DELETE a message, post a continue; then GET the conversation. Observed: each non-reading request answers 403 `api_key_required` with the MCP routine refusal message and the store probe shows the question unchanged; the GET answers 200 with the conversation, equal to its corpus case. Negative control: the same requests to a routine run whose agent lists no MCP tool are answered as recorded for an admitted caller.

### contract:rtmd-ext-audit-then-scope

Proves RTMD-C-001.5. Preconditions: an ext key holding `chats:read` and `chats:write` but not `runs:write`; a chat. Steps: call generate on the chat with that key. Observed: the answer equals the recorded scope refusal (status, envelope with type and code, normalised); the audit log gains exactly one `run.start` row for that key's tenant naming the refusal; the store probe shows no new message, run or idempotency entry. Boundary: the same call with `runs:write` added answers 202 and the audit row records success.

### contract:rtmd-outside-routes-unchanged

Proves RTMD-C-001.6. Preconditions: the corpus cases of `POST /api/v1/conversations/import`, the folder file routes and the chat agent routes, including each of their refusals and a malformed body for each that reads JSON. Steps: replay them against the candidate. Observed: every case passes `rtmd_replay_judge` with reason `equal`; none lists `changedBy` (these routes are out of scope, so their malformed-body answers stay as recorded).

### contract:rtmd-code-routes-presence

Proves RTMD-C-001.7. Preconditions: two candidate daemons, one booted as a build without Code support (the platform the daemon reports is the Android one, as the Android app's daemon reports it) and one on the desktop, LAN-exposed with a key required. Steps: on the first, call one route of each Code route group; on the second, call the same routes as the host, as the keyless LAN peer, as the LAN peer with a key, and as the remote token. Observed: on the build without Code every call answers as the recorded absent route (the router's not-found answer, not a Code refusal) and the route inventory holds no `/api/v1/code/` pair; on the desktop the keyless LAN peer and the remote token get the recorded Code key check refusal, and the host and the keyed peer get the recorded answers.

### flow:rtmd-startup-reconcile

Proves RTMD-C-001.8. Preconditions: a data folder holding a conversation with two empty unfinished replies, written by stopping a daemon mid-turn twice (or by the store fixture the corpus uses), and the log capture on. Steps: start the candidate daemon on it; then stop it and start it again. Observed: after the first start both replies read as stopped through the conversation read route, as recorded; the log holds exactly one line with the recorded wording and the count 2; the second start writes no such line and changes no message.

## Corpus replay

### contract:rtmd-chat-corpus-replay

Proves RTMD-C-002.1 to RTMD-C-002.7. Preconditions: the corpus cases of every chat route group (at least one success per route and every refusal the route gives on the base commit). Steps: replay each group against the candidate with the stores in each case's starting state and the scripted engine. Observed: every case passes `rtmd_replay_judge` (status, normalised body, `Content-Type`, and `Content-Disposition` where recorded); only cases that list RTMD-C-011 differ. The corpus must hold, and the method fails if any is missing:
- RTMD-C-002.1: folders list, create, rename, delete and their refusals; memory list and delete; token usage; tools list.
- RTMD-C-002.2: conversation list with a first page, a next page and an unknown cursor (400 `invalid_cursor`); create, read, update, delete, folder move and save-skill with their refusals; on the read, the store probe confirms the message holds stored document text and the answer carries none.
- RTMD-C-002.3: attachment download (success and 404), export in both formats (its `Content-Disposition` file name and `application/json` type) and share URL.
- RTMD-C-002.4: message edit, delete, variants, activate, fork, heard report and legacy regenerate, including 409 `stale_message`, 409 `not_spoken_reply` and 409 `spoken_reply`.
- RTMD-C-002.5: tool-call approve for each decision (Allow, Deny, and each other decision the route takes) and each refusal: 403 `api_key_required`, 403 `forbidden`, 404 `not_found`, 400 `invalid_input`.
- RTMD-C-002.6: manual compaction: 404, 400 `nothing_to_compact`, 409 `compaction_in_progress` (a second compaction started while the scripted engine pauses the first), the compacted conversation, and the delete of a compaction.
- RTMD-C-002.7: stop with and without `messageId` while a turn runs and while none does, giving `{ ok: true, stopped }` with `stopped` true and false, and 400 `invalid_input` without `conversationId`.

### contract:rtmd-code-corpus-replay

Proves RTMD-C-003.1 to RTMD-C-003.5. Preconditions: the corpus cases of every Code route group, with a Code session on a scratch git repository and the scripted engine behind the Code agent. Steps: replay each group against the candidate. Observed: every case passes `rtmd_replay_judge` (status, normalised body, headers as recorded). The corpus must hold:
- RTMD-C-003.1: session create, list, read, mode, thinking budget, reasoning effort, last usage, title, archive, delete and export, including 409 `run_active` (a call made while the scripted engine pauses a turn) and the markdown export's `Content-Type` and `Content-Disposition`.
- RTMD-C-003.2: compact, clear, resume, fork and revert, including 409 `session_cleared`, 409 `session_reverted`, 400 `nothing_to_clear`, 400 `not_cleared` and 503 `remote_unavailable` (a session on a linked host that is down).
- RTMD-C-003.3: git status, commit with each refusal the route maps, push, compare URL and exec.
- RTMD-C-003.4: shells, shell validate (403 `host_only` for a LAN caller), agents, agent install (400 `unsupported_media_type` for a non-archive body) and stats.
- RTMD-C-003.5: a turn posted to an idle session (202 with `ok`, `queued`, `steered` and `userMessageId` as recorded), a turn posted while one runs (the recorded queued or steered answer), and 400 `no_task` for a post with nothing to run.

### contract:rtmd-ext-corpus-replay

Proves RTMD-C-004.1 and RTMD-C-004.4. Preconditions: the corpus cases of the External Chat API chats and runs routes, with two owners of one tenant. Steps: replay them against the candidate. Observed: every case passes `rtmd_replay_judge` (status, normalised envelope or body, `Retry-After` and `X-Ext-User-Message-Id` where recorded). The corpus must hold:
- RTMD-C-004.1: chats create, list, read, update and delete; message create, read, update and delete; capabilities; audit; and each shape guard's 400 with its `param` (a non-string `content`, a non-array `attachments`, and every other guard the base commit has).
- RTMD-C-004.4: run list, run read, cancel of a running run, cancel of an ended run (409 `not_active`), and read, stream and cancel of another owner's run (404 `not_found`).

### flow:rtmd-corpus-on-base

Proves RTMD-C-002.8. Preconditions: the base daemon. Steps: read the base commit's hash from the corpus and check, in the repository history, that it is on the refactor base branch and that the merges of chat-engine-fixes and error-surfacing are among its ancestors; replay the whole corpus against it, judging every case with `rtmd_replay_judge` as if its `changedBy` were empty (the base commit must give every recorded answer, the RTMD-C-011 cases' old answers included); then run the existing suites at the base commit. Observed: the hash names such a commit (a corpus recorded on the media-generation branch alone, or on a commit without either merge, fails); every case is `equal`; every existing suite passes. Re-run after each move of the refactor (each commit of the branch that moves a route): the corpus passes with `rtmd_replay_judge` at every one, so a move that breaks a case is caught at that move.

### inspect:rtmd-suites-allowed-changes

Proves RTMD-C-002.10 to RTMD-C-002.14. Every changed hunk is judged with vector judge `rtmd_suite_change` (cases `sc-001` to `sc-017`). Preconditions: the base commit and the candidate. Steps: diff every file of the existing suites between the two; split the diff into changes and give each to the judge with the facts its kind needs:
- RTMD-C-002.11: for each test file with a changed import statement, every import statement of that file at both commits (kind `import`).
- RTMD-C-002.12: for each changed assertion, what it pinned at the base commit, the `changedBy` of the corpus case of the same route and body, and what it pins now (kind `assertion`); an assertion is `old_malformed_reading` only when, run at the base commit, it is about the answer to a malformed body on a route in scope, or about the capped body reader's reading of one.
- RTMD-C-002.13: for each changed line of a test that reads source files, the line at both commits (kind `source_reading`); then run that test on the candidate and check that each path it now names exists and holds the code its base path held (a path literal pointed at a file without that code fails, even where the line passes the judge).
- RTMD-C-002.14: for each removed test, what it asserted (kind `removed_check`); at the base commit the test that counts the lines deriving the code-routine decision in the chat entry point is the one in the chat route suite that matches `const isCodeAuthorized = ` and expects two producers.
- Any other change (an assertion of any other kind, a test name, a skip marker, a timeout, a removed or renamed file) as kind `other`.
Run the existing suites on the candidate. Observed (RTMD-C-002.10): every change is `allowed` by the judge; no existing test file is deleted or renamed away; the decision-counting test is gone from the candidate and `flow:rtmd-code-routine-decision` passes there, as its replacement (RTMD-C-002.14); every existing suite passes on the candidate. Negative control: an import that drops a name, an assertion loosened on a route outside scope, a path change that also changes what is asserted, and a removed test other than the retired one are each reported by the judge (cases `sc-003`, `sc-008`, `sc-012`, `sc-016`).

## Streams and turns

### contract:rtmd-ext-generate-202

Proves RTMD-C-004.2. Preconditions: a chat and ext key E1. Steps: call generate without an event-stream `Accept`. Observed: 202 with the run record equal (normalised) to the recorded case; the `X-Ext-User-Message-Id` header names a message that the message read route returns as the user message this call created (its content is the sent content), and that differs from the record's `message_id`.

### flow:rtmd-ext-idempotent-replay

Proves RTMD-C-004.3. Preconditions: a chat, ext key E1, the scripted engine pausing the reply. Steps: (1) call generate with `Idempotency-Key` X and owner A; (2) while the run is paused, call it again with the same key and owner; (3) call it with key X and owner B; (4) end the run, age the idempotency entry past its replay window (the fixed clock moved on), and call again with key X and owner A. Observed: (2) answers with the same `run_id` as (1) and the store probe shows one user message and one run; (3) answers as recorded for another owner; (4) answers the recorded aged-out refusal and the store probe still shows one run and one user message for key X and owner A. Concurrency: two calls of (1) started together give one run and the same `run_id`, as recorded.

### contract:rtmd-send-refusal-order

Proves RTMD-C-005.1. Preconditions: the corpus's send refusal cases, one per check of RTMD-C-005, and a request body (with conversation and engine state) that fails exactly one check for each. Steps: for each adjacent pair of checks in vector judge `rtmd_send_refusal_order` (cases `so-001` to `so-012`), build one request that fails both, by combining the two single-failure requests, and send it to the candidate; also send the request of `so-013`. Observed: each answer equals the recorded single-failure answer of the check the judge names (status, code and message), never the later one's. Where two adjacent checks cannot both fail in one request, the corpus says so with the reason and the pair is not counted as covered by anything else.

### flow:rtmd-refused-send-stores-nothing

Proves RTMD-C-005.10 and RTMD-C-005.11. Preconditions: a conversation holding one question and reply, the reply in a variant group of two (a Regenerate made earlier); an image and a file attached in some requests. Steps: send each single-failure request of the refusal cases, each carrying an attachment where the check allows, including the upstream refusal with no hold and both busy refusals: 409 `generation_in_flight` (a send while a turn of the conversation is paused by the scripted engine) and 409 `compaction_in_progress` (a send while a manual compaction of it is paused). Read the store probe before and after each. Observed:
- RTMD-C-005.10: after every refusal, the busy refusals included, the conversation's messages, their order, their content and their variant groups (members and which one is active) are unchanged.
- RTMD-C-005.11: after every refusal other than the two busy refusals, the attachment folder's file list is unchanged. The busy refusals' attachment files are not judged: the busy check comes after the attachments are saved and leaves them as today (RTMD-C-005, RTMD-SB-5 deferred).
Negative control: an accepted send with the same attachment adds the question and reply rows and the attachment file, so the probe can see a change.

### contract:rtmd-send-body-cap

Proves RTMD-C-005.3. Preconditions: the candidate daemon; vector judge `rtmd_body_read` fixes the reading order (cases `br-011` to `br-016`). Steps: (1) send a request whose declared `Content-Length` is one byte over `value:rtmd.send_body_max_bytes`, sending headers only and holding the body back; (2) send a chunked body (no declared length) that streams past the cap; (3) send a declared length equal to the cap with a valid body. Observed: (1) answers 413 `payload_too_large` before any body byte is sent (the client never writes the body); (2) answers 413 `payload_too_large` and the connection's upload stops being read once past the cap (the client's write ends with the server having read no more than the cap plus one chunk); (3) is not refused for size. No row or file is stored for (1) or (2).

### flow:rtmd-send-stream

Proves RTMD-C-005.4. Preconditions: a conversation, the scripted engine's fixed reply. Steps: send a text message. Observed: the first frame is `meta` with `id` 0 carrying the user and reply message IDs, which the store probe then finds as the question and reply rows; then the scripted frames with strictly increasing numeric `id`s; the whole frame list passes `rtmd_replay_judge` against the recorded stream.

### flow:rtmd-concurrent-sends

Proves RTMD-C-005.5. Preconditions: a conversation; the scripted engine pausing its reply. Steps: start two sends to the conversation together (both requests written before either answer is read), repeated 20 times on fresh conversations. Observed: in every round exactly one answers an event stream and the other 409 `generation_in_flight`; after release the store probe shows one new question and reply pair.

### flow:rtmd-send-survives-close

Proves RTMD-C-005.6. Preconditions: the scripted engine pausing before its third frame. Steps: send a message, read the first two frames, close the response, release the engine. Observed: the store probe shows the reply complete with every scripted frame's text, not stopped; a run viewer opened after the close follows the turn to its end.

### flow:rtmd-live-audio-frames

Proves RTMD-C-005.7. Preconditions: a model that can speak; the scripted engine's spoken reply with live audio chunks. Steps: send a message asking for a spoken reply with live audio. Observed: `audio_chunk` frames arrive with no `id`, each between two numbered frames, in the order and count recorded; the frame list passes `rtmd_replay_judge`.

### contract:rtmd-capability-refusals

Proves RTMD-C-005.8. Preconditions: the scripted engine answering that it cannot hear; then one that withholds vision. Steps: send a voice clip to the first; send an image to the second. Observed: 409 `audio_unsupported` and 400 `vision_unavailable`, equal to their corpus cases, and nothing stored.

### flow:rtmd-code-routine-decision

Proves RTMD-C-005.9. Preconditions: a test that replaces the exported code-routine authorisation decision, in the module production calls it from, with one that refuses. Steps: send a message, then continue the same conversation, each asking the turn to author a Code routine through the scripted engine's tool call. Observed: both turns run and their routine-authoring tool call is answered as refused; with the decision restored (allowing) the same steps author the routine. A copy or alias of the decision in another module that production calls instead makes this method fail, since the replaced decision is no longer the one consulted. This method replaces the retired source-reading count of the decision's call lines (RTMD-C-002.14).

### flow:rtmd-held-send

Proves RTMD-C-006.1, RTMD-C-006.2 and RTMD-C-006.3. Preconditions: hold control has the GPU held; a conversation. Steps and observations:
- RTMD-C-006.1: send a text message. The response headers and the first frame arrive while the hold is still on; no reply frame arrives until the hold ends with the same model; then the scripted reply frames follow, matching the recorded held stream.
- RTMD-C-006.2: send a text message, end the hold with no model coming back. The stream ends with exactly one `error` frame whose code is `reload_failed`, and the store probe shows neither the question nor the reply row.
- RTMD-C-006.3: send a voice clip, end the hold with a model that cannot hear. The stream ends with exactly one `error` frame of code `audio_unsupported`, and neither row remains.

### contract:rtmd-continue-refusals

Proves RTMD-C-007.2 and RTMD-C-007.3. Preconditions: a conversation ending on a question and its reply, with an earlier question that has an inactive edit. Steps: (1) Regenerate naming a `messageId` that is not the last message; (2) continue with `edit` and `regenerate` together; (3) `edit` of the inactive question. Observed: (1) 409 `stale_message`; (2) 400 `invalid_input`; (3) 409 `stale_message`; each equal to its corpus case, and after each the store probe shows the same active reply, no new variant and no new branch.

### flow:rtmd-regenerate

Proves RTMD-C-007.1, RTMD-C-007.4 and RTMD-C-007.5. Preconditions: a conversation ending on a question and its reply R. Steps and observations:
- RTMD-C-007.1: with the upstream refusing (no engine and no hold), Regenerate. The answer is the recorded upstream refusal and R is still the active reply.
- RTMD-C-007.4: with the GPU held, Regenerate, then end the hold with no model coming back. The stream ends with one `error` frame of code `reload_failed`, and R is the active reply again.
- RTMD-C-007.5: Regenerate with the engine up. The frame list passes `rtmd_replay_judge` against the recorded stream, and the new reply is in R's variant group, active.

### flow:rtmd-chat-viewer

Proves RTMD-C-008.1 to RTMD-C-008.4. Preconditions: a chat turn of the scripted engine with at least six frames, pausable. Steps and observations:
- RTMD-C-008.1: after the turn ends, open the viewer with its `run` and `fromSeq` 3. The first numbered frame has `id` 3 and the rest follow in order, as recorded.
- RTMD-C-008.2: on an idle chat, open the viewer without `run`. 200 with an event stream that ends with no frame.
- RTMD-C-008.3: while the turn is paused mid-reply, open the viewer. The first frame is `meta` with no `id`, then the numbered frames.
- RTMD-C-008.4: with the turn paused and the clock advanced, no frame is due for `value:rtmd.chat_stream_keepalive_ms`. A `: keepalive` comment arrives once that time has passed and not before; the stream stays open.

### flow:rtmd-chat-viewer-revoked

Proves RTMD-C-008.5. Preconditions: LAN-exposed daemon with a key required; a LAN peer with key K starts a turn (paused by the scripted engine) and opens its viewer; a second viewer is open on the same turn with another valid key. Steps: revoke K. Observed: K's viewer ends with no further frame; the turn K started is stopped (the reply is saved as stopped once the engine is released); the other key's viewer ends with the stopped turn rather than being cut, and its frames stop at the same point.

### flow:rtmd-code-stream

Proves RTMD-C-009.1. Preconditions: a Code session with a non-empty checklist and a queued message, its turn paused by the scripted engine mid-turn. Steps: open the session's stream. Observed: the first three frames are `meta`, `queue` and `todos` in that order, then numbered frames from `fromSeq`, as recorded. Boundary: with an empty checklist no `todos` frame is sent.

### flow:rtmd-code-stream-revoked

Proves RTMD-C-009.2. Preconditions: LAN-exposed with a key required; a LAN peer with key K opens a Code session's stream while its turn is paused. Steps: revoke K, then release the turn. Observed: K's stream ends with no frame after the revocation; the session's run completes and the host reads its final message.

### flow:rtmd-ext-streams

Proves RTMD-C-010.1 and RTMD-C-010.4. Preconditions: a chat, ext key E1, the scripted engine pausing between frames. Steps and observations:
- RTMD-C-010.1: call generate with `Accept: text/event-stream`. The first frame is `run` with no `id`, holding `run_id`, `user_message_id`, `message_id` and `event_seq` 0; then numbered frames from 1 whose `id` equals their `event_seq`; the list passes `rtmd_replay_judge` against the recorded stream.
- RTMD-C-010.4: close generate's stream after its second frame; separately open `GET /api/ext/v1/runs/{id}/stream` on another run and close it mid-run. Release the engine. Each run's status reads `completed` and its reply is stored complete.

### contract:rtmd-ext-after-cursor

Proves RTMD-C-010.2 and RTMD-C-010.3. Preconditions: a finished run with five frames; a run with more frames than the replay buffer holds. Steps: open the run stream with each `after` of vector judge `rtmd_after_cursor` (cases `ac-001` to `ac-010`), on a run shaped like the case. Observed: each answer has the status, code and `param` the judge gives, and an accepted stream's first numbered frame has the judge's `firstFrameId`. Explicitly `after=abc`, `after=1.5` and an `after` past the last frame give 400 `invalid_input` with `param` `after`, and an aged-out cursor gives 409 `replay_window_exceeded`.

## Named fixes

### contract:rtmd-malformed-body

Proves RTMD-C-011.1 to RTMD-C-011.4, RTMD-C-011.6 and RTMD-C-011.9 to RTMD-C-011.13. Every answer below is judged with vector judge `rtmd_malformed_answer` (cases `ma-001` to `ma-008`), and the body shapes follow `rtmd_body_read` (cases `br-001` to `br-010`, `br-014`). Steps and observations, each run with the bodies `{"content":` and `   ` (whitespace only):
- RTMD-C-011.1: post the malformed body to the send route of an existing conversation. 400 `invalid_input` with `string:rtmd.error.malformed_json`; the base commit answered "Type a message, record one, or attach an image or file." (its corpus case). The store probe shows nothing added.
- RTMD-C-011.2: post the malformed body to continue on a conversation ending on a question and reply. 400 `invalid_input` with `string:rtmd.error.malformed_json`; no reply placeholder is created, nothing is set aside, the active reply is unchanged and the scripted engine receives no request. The base commit started a plain continue (its corpus case).
- RTMD-C-011.3: post the malformed body to `POST /api/v1/code/sessions`. 400 `invalid_input` with `string:rtmd.error.malformed_json`; the Code session list is unchanged.
- RTMD-C-011.4: post the malformed body to generate with ext key E1 and an `Idempotency-Key`. 400 in the External Chat API envelope, type `invalid_request`, code `invalid_input`, `string:rtmd.error.malformed_json`; the store probe shows no new message, no run, and no idempotency entry (a following well-formed generate with the same `Idempotency-Key` starts a fresh run).
- RTMD-C-011.6: post continue with no body and, separately, with a zero-length body. Each starts a plain continue and streams frames equal to the recorded plain continue.
Placement, each request also judged with vector judge `rtmd_malformed_placement` (cases `mp-001` to `mp-011`), which names the check that answers:
- RTMD-C-011.9: post the malformed body to the send route of a conversation ID that does not exist. 400 `invalid_input` with `string:rtmd.error.malformed_json`, passing `rtmd_malformed_answer`, not 404 (judge case `mp-001`); no conversation is created. The base commit answered the empty-message refusal here (its corpus case, listing RTMD-C-011).
- RTMD-C-011.10: post the malformed body to continue of a conversation ID that does not exist. 400 `invalid_input` with `string:rtmd.error.malformed_json`, not 404 (`mp-002`); the base commit answered 404 `not_found` (its corpus case, listing RTMD-C-011).
- RTMD-C-011.11: send the malformed body to the send route of an existing conversation with a declared `Content-Length` one byte over `value:rtmd.send_body_max_bytes`, holding the body back. 413 `payload_too_large` before any body byte is sent, equal to the recorded case (`mp-003`).
- RTMD-C-011.12: on a LAN-exposed daemon with a key required, post the malformed body as the keyless LAN peer to the send route of a Code session's conversation. 403 `api_key_required` with the Code conversation refusal message, equal to the recorded case (`mp-004`); nothing is stored.
- RTMD-C-011.13: `PATCH /api/v1/code/sessions/{id}/title` with the malformed body for a session ID that does not exist. 404 `not_found`, equal to the recorded case (`mp-005`). Boundary: the same body to the title route of an existing session gets the malformed answer and the session keeps its title (`mp-009`).

### contract:rtmd-malformed-sweep

Proves RTMD-C-011.5. Preconditions: the corpus holds a malformed-body case for every route in scope that reads a JSON body (the corpus lists those routes; the method fails if a route in scope that reads a body has no such case, checked against the route inventory and the request-parsing layer's callers in the source probe). Steps: replay the corpus against the candidate. Observed: every malformed-body case lists RTMD-C-011 and its answer passes `rtmd_malformed_answer` for its route group; every other case of those routes passes `rtmd_replay_judge` with reason `equal`.

### contract:rtmd-shared-reader-unchanged

Proves RTMD-C-011.7. Preconditions: corpus cases on routes outside scope that use the shared body reader (creating a routine, patching settings, updating onboarding), each with a malformed body. Steps: replay them against the candidate. Observed: each answer passes `rtmd_replay_judge` with reason `equal` (the base commit's empty-object reading), and none lists `changedBy`.

### inspect:rtmd-corpus-changes-listed

Proves RTMD-C-011.8. Preconditions: the full corpus replayed against the candidate. Steps: collect every case's `rtmd_replay_judge` result. Observed: no result is `unlisted_change`, `change_by_other` or `listed_change_not_seen`; every `listed_change` case is a malformed-body case. The judge's cases `rj-001` to `rj-010` fix that an unlisted difference, a difference listed under another requirement and a listed change that does not happen each fail.

### flow:rtmd-ext-revoked-stream

Proves RTMD-C-012.1 to RTMD-C-012.4. Preconditions: a chat; ext keys E1 and E2; the scripted engine pausing before frame 3 of a run with at least six frames. Each step is run twice: once with E1 used from a LAN peer and once with E1 used from the host itself, since RTMD-C-012 holds for any stream opened with an External Chat API key. Steps: (1) call generate with an event-stream `Accept` using E1 and read up to the pause; (2) open `GET /api/ext/v1/runs/{id}/stream` on the same run with E1, and a third stream on it with E2; (3) revoke E1; (4) release the engine. Observed:
- RTMD-C-012.1: generate's stream (opened with E1) closes after (3) and before (4), and no frame is received on it after the revocation returns.
- RTMD-C-012.2: the run stream opened with E1 closes the same way, with no frame after the revocation.
- RTMD-C-012.3: after (4) the run reads `completed` with E2 and its reply message holds every scripted frame's text.
- RTMD-C-012.4: the stream opened with E2 receives every frame from the pause to the run's last, in order, then ends with the run.
Base commit: (1) and (2) keep receiving frames after the revocation, so this method fails there, as RTMD-C-012 is a change.

### flow:rtmd-side-call-log

Proves RTMD-C-013.1 to RTMD-C-013.6. Every capture is judged with vector judge `rtmd_side_call_log` (cases `sl-001` to `sl-016`), with the question's and the reply's text as the private texts. Preconditions: auto titles and memory on; the log capture on. Steps and observations:
- RTMD-C-013.1: send a typed message to a new chat, with the scripted engine refusing the connection of the title request. The capture passes the judge for kind `title` with the request error's message; the conversation's title is still the default.
- RTMD-C-013.2: send two voice turns to one chat within the voice quiet window, with the scripted engine resetting the connection of the first memory request. The capture passes the judge for kind `memory`; after the quiet window the scripted engine receives the second turn's memory request (the next held side call ran), and the chat's answers to reads and to a third send are as for a chat with no failure.
- RTMD-C-013.3: in every capture of this method, no line contains the question's or the reply's text (judge violation `message_text` absent).
- RTMD-C-013.4: send a typed message to a new chat, with the scripted engine answering the title request with status 503 and a JSON error body. The capture passes the judge for kind `title` with `status` 503 (one line, naming the status as a number of its own); the conversation's title is still the default. Boundary: the reply's own stream and stored reply equal the recorded ones.
- RTMD-C-013.5: send a typed message holding a fact the memory call would extract, with the scripted engine answering the memory request with status 500. The capture passes the judge for kind `memory` with `status` 500; the store probe shows no memory fact added; a following send to the chat queues its side calls and the scripted engine receives them.
- RTMD-C-013.6: run one turn of a new Code session (title not yet set by its first turn) with the scripted engine refusing the connection of the title request the session makes after the turn. The capture passes the judge for kind `title` with the conversation ID of the session's conversation and the request error's message; the store probe shows the session's title and its conversation's title unchanged; afterwards the daemon still answers the session list and a chat send as recorded, its process has not exited, and the capture holds no unhandled-rejection line (judge case `sl-016` fixes that such a line is not the title line). The same steps with a scripted engine answering the title request 503 give one line naming 503.
Base commit: no line is written for any of these, so the judge gives `no_line` there, as RTMD-C-013 is a change.

## Structure

### inspect:rtmd-chat-entry-point

Proves RTMD-C-014.8. Steps: read the candidate's chat registration entry point in the source probe; boot the candidate with the store fixture of `flow:rtmd-startup-reconcile`. Observed: its body holds the startup reconcile call, the conversation gate's registration on the conversation path and its sub-paths, one registration call per chat route group of the Terms (folders, memory and usage, conversations, tool approvals, send, continue, run control, message actions, compaction, export, share), each into its own module, and, as its last statement, the conversation import route's registration call, as on the base commit; no inline route handler and no other statement; a registration placed after the import route's, or the import route's registration missing or moved before a group, fails; `contract:rtmd-outside-routes-unchanged` gives the import route's answers; the gate is registered before any route under the conversation path (a route registered before it would answer the keyless LAN peer of `contract:rtmd-code-conversation-gate`, which fails that method); the shared helpers RTMD-C-102 names live in one chat route support module.

### inspect:rtmd-decision-home

Proves RTMD-C-014.9. Steps: in the source probe, find the module that defines the exported code-routine authorisation decision and every module that calls it; list the chat registration entry point's exports (its own and re-exported ones); find every test that imports the decision. Observed: the decision is defined and exported once, in the module the send and continue handlers call it from, which is not the chat entry point; the chat entry point neither defines nor exports it, re-exported or aliased; every test that imports it imports it from that module (`flow:rtmd-code-routine-decision` replaces it there); any other name the chat or Code entry point re-exports is one an existing test imports from it (RTMD-C-102). Negative control: adding `export { <decision> } from` its module to the chat entry point fails this method.

### inspect:rtmd-code-entry-point

Proves RTMD-C-014.2. Steps: read the candidate's Code registration entry point. Observed: its body holds one registration call per Code route group of the Terms (sessions, session history, git and commands, environment, turns), each into its own module, with the run manager, the worktree removal seam and the session-auth wiring passed in, and no inline route handler; it is still loaded only where Code is supported (`contract:rtmd-code-routes-presence`).

### inspect:rtmd-generate-steps

Proves RTMD-C-014.3. Steps: read the candidate's generate handler and both External Chat API stream routes. Observed: the generate handler is a sequence of calls to named step functions in the order the base commit runs them, as RTMD-C-105 lists it: read and shape-guard the body, scope, idempotent replay, validation (the empty and size checks), chat reservation and chat lookup, hold wait and model refusal, context fit, limiter charge, persist, start run, respond; each step a function of its own. The same order is read from the base commit's generate handler and must match it (for example, the limiter is charged after the context fit there, so a candidate charging it with validation fails); generate's event stream and the run stream route both write frames through one stream writer function, which is wrapped in the daemon's credential hold; the audit middleware is still registered before the scope check. `flow:rtmd-ext-revoked-stream` and `flow:rtmd-ext-streams` give the behaviour this structure must keep.

### inspect:rtmd-limits-from-profile

Proves where the limits of RTMD-C-014.4 and RTMD-C-014.5 come from. Steps: read the approved quality profile's linter configuration (`.dexter/quality/web/biome.jsonc`) as it applies to the route modules (production files, so the test-file override does not apply) and feed its `linter.rules` to vector judge `rtmd_quality_limits`. Observed: `agreesWithSpec` is true: the profile caps a file at `value:rtmd.module_max_lines` non-blank lines and a function at cognitive complexity `value:rtmd.function_max_complexity` (case `ql-001` is the profile as approved). If the profile and the spec ever differ, this method fails and the owner decides which changes; the measures below always use the profile's configured values, never numbers of their own.

### measure:rtmd-module-size

Proves RTMD-C-014.4. Steps: run the approved profile's `biome` check (`.dexter/quality/web/biome.sh`) on every route module of the source probe; independently count each module's non-blank lines. Observed: the profile check reports no `noExcessiveLinesPerFile` finding, and no module has more than `value:rtmd.module_max_lines` non-blank lines (a module at exactly the cap passes, one line over fails). The method also fails if any route module is missing from the source probe's list, judged against the route inventory: every route in scope is registered from a listed module.

### measure:rtmd-function-complexity

Proves RTMD-C-014.5. Steps: run the approved profile's `biome` check on every route module of the source probe. Observed: no `noExcessiveCognitiveComplexity` finding, at the threshold `inspect:rtmd-limits-from-profile` confirms is `value:rtmd.function_max_complexity`.

### inspect:rtmd-no-suppressions-lint

Proves RTMD-C-014.6. Steps: search every route module for lint or type suppression comments (Biome ignore comments, ESLint disable comments, TypeScript ignore and expect-error comments, and the type-check skip comment); run every profile check that applies to them (`biome`, `rules`, and the project's `lint` and `typecheck`). Observed: no suppression comment is found, and none of the checks reports a finding in a route module.

### contract:rtmd-send-steps-alone

Proves RTMD-C-014.7. Steps: from a test with no HTTP server and no request object, call each send-turn step with plain inputs and fake boundaries (store, upstream resolver, hold, engine): validate with a parsed body that passes and one that fails; resolve upstream with an upstream ready, a hold to wait out, and a refusal; persist with a free chat and a busy one; run with a scripted engine. Observed: validate returns the send's needs or the refusal; resolve returns the upstream, the hold or the refusal; persist saves the attachments, stores the question and placeholder rows and claims the chat, or, for a busy chat, returns the busy refusal and stores no row (the attachments it saved before the busy check stay, as today); run streams the scripted frames to a captured sink; each without constructing a request. Continue's use of resolve upstream and run is driven the same way.
