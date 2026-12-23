# route-modules · web-typescript · seam plan

Feature `route-modules`, target `web-typescript`, phase implementation, 76 bound criteria (RTMD-C-001.1 to RTMD-C-014.7). Branch `dexter/route-modules-web-typescript` at `157d0dcc` (it is an ancestor of `dexter/refactor-base`). Spec: `specs/route-modules/common.md` (`web.md` adds nothing), checks `specs/route-modules/validation/checks.md`.

This is a plan only. No production code or test was written. Numbers in this file use the brief's prefix: suspected bugs `RTMD-SB-n`, spec feedback `RTMD-SF-n` (also in `SPEC-FEEDBACK.md`), refactor proposals `RTMD-RP-n` (also in `REFACTOR-PROPOSALS.md`).

## 1. Assessment

**Weak.** The three files in scope break the quality profile (`.dexter/quality/web/biome.jsonc`). I ran the profile's `biome` and `rules` checks on them at `157d0dcc`:

| File | Non-blank lines (cap 300) | Functions over 50 lines | Functions over complexity 15 | Rules findings |
|---|---|---|---|---|
| `turbollm/src/chat/chat-routes.ts` (1760 lines) | 1019 | 3 (registrar 467, send 72, continue 63) | 6 (send 49, continue 57, approve 53, heard 24, compact 17, send's turnOn 16) | 0 |
| `turbollm/src/code/code-routes.ts` (1262 lines) | 730 | 2 (registrar 473, fork 51) | 7 (create 27, compact 42, fork 55, revert 28, commit 31, exec 20, messages 42) | 0 |
| `turbollm/src/ext/routes.runs.ts` (450 lines) | under | 2 (registrar 141, generate 99) | 1 (generate 69) | 2 × `dexter-sse-hold-open` (lines 92, 433: both ext streams are not wrapped in `holdOpen`) |
| `turbollm/src/ext/routes.chats.ts` (614 lines) | 363 | 2 (registrar 229, message create 51) | 3 (create 23, message create 43, message update 24) | 0 |

Anti-patterns found while reading (file:line), each with a refactor entry or a suspected bug below:
- One closure per registrar holding every handler, its validation, persistence and turn body (`chat-routes.ts:383-1330`, `code-routes.ts:297-1262`, `routes.chats.ts:108-614`, `routes.runs.ts:122-450`). This is the feature's own target.
- Domain logic in the routes file: `runGeneration`, `restoreSetAside`, `autoTitle`, `sideWorkCall`, sandbox and folder-file tool wiring (`chat-routes.ts:1350-1760`).
- Swallowed failures: `autoTitle` (`chat-routes.ts:1692-1742`, `catch {}` and `if (!res.ok) return`), `extractMemoryFacts` (`memory.ts:77-113`), `SideWorkQueue.runOne` (`side-work.ts:103-111`), folder blob removal (`chat-routes.ts:426`), attachment read (`chat-routes.ts:571`).
- Two JSON body readers with different non-object rules: `chat-routes.ts:267` returns the raw parse (so `null` crashes the stop route), `api/http.ts:24-27` reads anything that is not an object as `{}`. `ext/routes.chats.ts:30-32` adds a third. `routes.runs.ts:136` uses an inline fourth.
- Two parsers for the presented key with different header precedence (`auth.ts:387-393` and `ext/auth.ts:62-66`).
- Duplicated shape and size guards in ext generate and ext message create (`routes.runs.ts:149-265`, `routes.chats.ts:358-415`).
- Process-wide mutable module state for credentials and holds (`auth.ts:1236` `admissions`, `:1247` `heldStreams`, `:1280` `heldTurns`).
- Registration mutating `Deps` (`code-routes.ts:683`, `d.deleteCodeSession = ...`).
- Structural tests that read source files by path and break when code moves (section 9).

## 2. What changes

### 2.1 Shared request-parsing layer (RTMD-C-106, RTMD-C-011)

New module `turbollm/src/api/request-body.ts`. It is **not** named `body()`, and it does not replace `api/http.ts`'s `body()`, which other `/api/v1` modules keep using unchanged (RTMD-C-011.7).
- `readJsonRequest(req: Request): Promise<BodyReading>`, where `BodyReading` is `{ kind: 'value', value: unknown } | { kind: 'empty' } | { kind: 'malformed' }`. It reads the text: zero bytes or no body gives `empty`, and anything that fails `JSON.parse` gives `malformed`. That includes whitespace only, `NaN` and trailing text, as vectors `br-001` to `br-010` require. `null` and arrays come back as `value`.
- `readCappedJsonRequest(req: Request, maxBytes: number): Promise<BodyReading | { kind: 'too_large' }>`. This is today's `readCappedJson` (`chat-routes.ts:349-367`), extended with the malformed marker: the declared length is checked before reading, and a chunked body is cut off once it passes the cap (`br-011` to `br-016`). It reads `c.req.raw` itself, so `holdTurn` still finds the caller (the reason the comment at `chat-routes.ts:346-348` gives).
- `MALFORMED_JSON_MESSAGE = 'The request body is not valid JSON.'` (`string:rtmd.error.malformed_json`).

Each group turns a reading into its own answer and keeps today's handling of a body that is not an object. That handling is unpinned (see Owner questions) and must not change by accident:
- Chat: `readChatBody<T>(c)` in the chat support module. `empty` gives `{}`, `value` gives the raw value (as `chat-routes.ts:267` does today), and `malformed` gives `400 {error:{code:'invalid_input', message}}`.
- Code: `readCodeBody<T>(c)` in the Code support module. `empty`, or a `value` that is not an object, gives `{}` (as `api/http.ts` `body()` does today), and `malformed` gives the chat-shaped 400.
- External Chat API: `readExtBody<T>(c)` in `ext/ext-request.ts`. `empty` gives `{}`, `value` gives the raw value (as today), and `malformed` gives `extError(c, 'invalid_request', 'invalid_input', MALFORMED_JSON_MESSAGE)` with no `param` (`ma-004`).

Routes in scope that read a JSON body. Each gets a malformed-body corpus case:
- 13 chat routes: POST and PATCH folders, POST conversations, PATCH conversation, PATCH folder move, approve, send (capped), continue, stop, heard, PUT message, POST compact, fork.
- 13 Code routes: create session, shells/validate, mode, thinking-budget, reasoning-effort, title, archive, compact, fork, revert, git/commit, exec, messages.
- 5 External Chat API routes: POST chats, PATCH chats/:id, POST chats/:id/messages, generate, PATCH messages/:id.

Routes in scope that read no body and are left alone: save-skill, regenerate, activate, the deletes, the GETs, agents install (it checks content-type only), stop, send-now, clear, resume, push, cancel.

### 2.2 Chat routes (RTMD-C-002, RTMD-C-005 to RTMD-C-008, RTMD-C-014.1, RTMD-C-014.7, RTMD-C-102, RTMD-C-103)

Entry point `turbollm/src/chat/chat-routes.ts` stays the one chat entry point (`server.ts:176` is unchanged). It holds:
- the startup reconcile (today's lines 387-388, the same log line);
- `app.use` of the conversation gate on `/api/v1/conversations/:id` and `/:id/*`;
- one `register…Routes(app, d)` call per group, in the order below;
- `registerChatImportRoutes(app, d)` last, as today (see RTMD-SF-7);
- re-exports of the names existing tests import (`recentTitleTurns`, `readCappedJson` (see RTMD-SF-4), `voiceClipsRefusal`, `runGeneration`, `resilientSink`, `EngineStreamError`, `streamChunkError`, `engineErrorText`, `autoTitleFromConversation`), so only the files in section 9 need changing. `chatCodeAuthorization` is **not** re-exported (RTMD-C-103, see RTMD-SF-6).

New modules under `turbollm/src/chat/routes/`. Each registers its group, holds named handler functions over the parsing layer, and stays at or under 300 non-blank lines, 50 lines per function and cognitive complexity 15:

| Module | Group (spec Terms) | Routes |
|---|---|---|
| `chat-route-support.ts` | support (RTMD-C-102) | `chatError` (today's `err`), `inflightRefusal`, `forClient`, `branchEditedQuestion`, `listPage`, `readChatBody`, `STALE_MESSAGE`, `COMPACTING_MESSAGE`. With chat-engine-fixes merged first, CHEF-C-101's one refusal-body builder lives here. |
| `conversation-gate.ts` | gate | `conversationGate(d)` and `runsMcpAgent` (today `chat-routes.ts:476-496`), unchanged |
| `run-viewer.ts` | shared viewer (RTMD-C-103) | `respondWithChatRun`, `forcedResponse`, `KEEPALIVE_MS`. This is the only `setInterval` of the chat routes (see section 9 on `daemon-ticks.test.ts`). |
| `folder-routes.ts` | folders | GET, POST `/api/v1/folders`, PATCH, DELETE `/api/v1/folders/:id` |
| `memory-usage-routes.ts` | memory and usage | GET `/memory`, DELETE `/memory/:id`, GET `/tokens/usage` |
| `conversation-routes.ts` | conversations | GET, POST `/conversations`, GET, PATCH, DELETE `/conversations/:id`, PATCH `/:id/folder`, POST `/:id/save-skill` |
| `tool-approval-routes.ts` | tool approvals | GET `/tools`, POST `/:id/tool-calls/:toolCallId/approve`. The approve handler (complexity 53) becomes named refusal steps called in today's order: body shape, conversation, always-ask, Code-conversation allow, MCP and run_python allow, decision write. The decision write keeps its invariant (policy write before `resolveToolApproval`). |
| `send-route.ts` | send | POST `/:id/messages`, a sequence over the send-turn service (2.3) |
| `continue-route.ts` | continue | POST `/:id/continue`, reusing resolve upstream and run (2.3) |
| `run-control-routes.ts` | run control | POST `/api/v1/chat/stop`, GET `/:id/stream`, POST `/:id/messages/:msgId/heard` |
| `message-action-routes.ts` | message actions | PUT, DELETE `/:id/messages/:msgId`, GET `…/variants`, POST `…/activate`, POST `/:id/fork`, POST `/:id/regenerate` |
| `compaction-routes.ts` | compaction | POST, DELETE `/:id/compact` |
| `export-routes.ts` | export | GET `/api/v1/attachments/:id`, GET `/:id/export` (RTMD-C-002.3 groups the attachment download with export) |
| `share-routes.ts` | share | GET `/:id/share-url`, `getShareTarget` |

Registration order: folders, memory and usage, then the gate, then conversations, tool approvals, send, continue, run control, message actions, compaction, export, share, then import. No two chat routes share a method and path pattern, so this order maps every path to the same handler as today. The inventory judge (`rtmd_inventory_diff`) ignores order. Only one thing moves relative to today: `/api/v1/attachments/:id` and `/api/v1/tools`, which no other pattern overlaps.

Non-route code moves out of the routes file (not route modules, but kept within the same limits):
- `turbollm/src/chat/chat-generation.ts`: `runGeneration`, `GenerationCtx`, `restoreSetAside`, `chatSandbox`, `chatFolderFilesTool`, `reasoningAsField`, `localEngineWithholdsVision`, `sideWorkCall`, `REMOTE_CTX_ASSUMED`.
- `turbollm/src/chat/auto-title.ts`: `autoTitle`, `recentTitleTurns`, `withoutVoiceClips`, `autoTitleFromConversation`. `code/code-run-manager.ts:29` imports from here.

### 2.3 Send-turn service (RTMD-C-005, RTMD-C-006, RTMD-C-007, RTMD-C-014.7, RTMD-C-103)

New directory `turbollm/src/chat/send-turn/`. No step takes a Hono `Context`, and each takes narrow ports (store, turns, upstream resolver, hold, engine, forced-generation port) so a test can call it alone (`contract:rtmd-send-steps-alone`):
- `validate-send.ts`: `validateSend(body, { forced })` returns `{ needs }`, `{ forced: ForcedAnswer }` or `{ refusal }`. It checks in today's order (vector `rtmd_send_refusal_order`): non-string fields, then forced generation (through the injected port, which wraps `forcedFromSend`), field types, reply mode, voice clips, clip in images, non-image attachment, and empty message. It also holds `voiceClipsRefusal`, `sendReplyMode`, `isOptionalBoolean` and the size constants (`MAX_VOICE_CLIPS`, `MAX_VOICE_CLIP_CHARS`, `MAX_MESSAGE_BODY_BYTES`). The body cap and the malformed check happen before it, in the route, at the read.
- `resolve-upstream.ts`: `resolveTurnUpstream(ports, model, needs?)` returns `{ upstream, spoken? }`, `{ hold }` or `{ refusal }`. It wraps `resolveChatUpstream`, `modelHold`, `sendRefusal` (audio and vision refusals, spoken-reply preparation) and `voiceRecordingRefusal` for continue. The unknown-conversation 404 stays between validate and resolve, in the send route, which keeps its place in the order (`so-010`).
- `persist-send.ts`: `persistSend(ports, convId, needs)`. It saves attachments (the only await), then re-reads the conversation, checks busy (`inflightRefusal`), adds the question and placeholder rows and claims the slot, with no await from the re-read to the claim (RTMD-C-005.5). It returns the rows and the `AbortController`, or the refusal. If chat-engine-fixes lands first, the busy check plus claim becomes CHEF-C-105's single claim call.
- `run-turn.ts`: `textTurnBody(...)`, `continueTurnBody(...)` and `heldTurn(...)` (today's `turnOn` closures and `heldTurn`, `chat-routes.ts:147-160, 844-889, 1004-1027`). Each returns a `TurnBody` that writes to a sink, so it can be driven with a captured sink and a scripted engine. The held path has one shape for send and continue: wait out the hold, resolve again, then run, or undo and send one `error` frame.
- `code-routine-decision.ts`: `chatCodeAuthorization(c, d)`, today's export (`chat-routes.ts:63-65`). Both `send-route.ts` and `continue-route.ts` import it from this module. Neither inlines it and no other module re-exports it.
- `startDetachedTurn` (it needs `Context` for `holdTurn`) stays route-side, in `run-viewer.ts` beside the viewer it feeds.

### 2.4 Code routes (RTMD-C-003, RTMD-C-009, RTMD-C-014.2, RTMD-C-104)

Entry point `turbollm/src/code/code-routes.ts` stays the tsup entry (`tsup.config.ts:54`) and the dynamic import target (`server.ts:335`). It creates or receives `runs`, calls `runs.reconcileOnStartup()`, builds the shared `CodeRouteContext` (`{ d, db, runs, compacting, removeWorktree, cachedShellLabel }`), sets `d.deleteCodeSession` as today, and calls one registration per group. It re-exports `toSessionStatus`, `resolveRevertCut`, `contextFilesBlock`, `releaseCodeSessionProcesses` and `deleteCodeSessionWithCleanup`, which tests and other modules import from it today. **Constraint:** no module under `code/routes/` may be imported from anything reachable from `cli.js`'s static graph (chat routes included), or the pi chain leaks into the main bundle (`server.ts:303-337`).

New modules under `turbollm/src/code/routes/`:

| Module | Group | Routes |
|---|---|---|
| `code-route-support.ts` | support | `codeError`, `readCodeBody`, `CodeRouteContext`, `localModelRefusal`, `badContextFiles`, `VALID_MODES`, `compactionInProgress` |
| `session-view.ts` | helpers | `toSidebarRow`, `toSessionStatus`, `relativeTime`, `cleanSessionTitle` and limits, `contextFilesBlock`, `resolveRevertCut` |
| `session-routes.ts` + `session-create.ts` | sessions | POST, GET `/sessions`, GET `/sessions/:id`, GET `/export`, PATCH `/mode`, `/thinking-budget`, `/reasoning-effort`, GET `/last-usage`, PATCH `/title`, POST `/archive`, DELETE `/sessions/:id`. Create (complexity 27) lives in its own helper module so the group stays under 300 lines. |
| `session-history-routes.ts` + `session-fork.ts` | session history | POST `/compact`, `/clear`, `/resume`, `/fork`, `/revert`. Fork (55) and its cleanup-on-failure `finally` go into the helper. |
| `git-command-routes.ts` | git and commands | GET `/git/status`, POST `/git/commit` (commit's error mapping becomes a table of patterns), POST `/git/push`, GET `/git/compare-url`, POST `/exec` |
| `environment-routes.ts` + `shell-choice.ts` | environment | GET `/shells`, POST `/shells/validate`, GET `/agents`, POST `/agents/:id/install`, GET `/stats`; the shell-choice helpers (`chooseNewSessionShell`, `chooseForkShell`, `checkShellChoice`, `shellRefusalStatus`, `listShellOptions`, …) |
| `turn-routes.ts` | turns | POST `/messages`, `/stop`, `/queue/:userMsgId/send-now`, GET `/stream` (still `streamSSE(c, holdOpen(c, …))`, today's frame order: `meta`, `queue`, `todos`, numbered frames) |

### 2.5 External Chat API (RTMD-C-004, RTMD-C-010, RTMD-C-012, RTMD-C-014.3, RTMD-C-105)

`ext/routes.runs.ts` and `ext/routes.chats.ts` keep **every** `app.<verb>(\`${BASE}…\`` registration, and every `c.req.query('…')` and `c.req.header('Idempotency-Key')` read stays in the text between a registration and the next one. `ext/openapi.test.ts:157-214` scans exactly that text, so this plan keeps it working without a test change. Handlers become one-line delegations to named functions in new modules:
- `ext/generate-steps.ts`: the generate handler as named steps, in **today's** order. That order is: read body and shape guard (malformed answer here), scope (`scopeFor`), idempotent replay, validation (empty, size caps), chat reservation and chat lookup, hold wait and model refusal, context fit, limiter charge, persist, start run (idempotency commit, settle release), respond. This differs from the spec's list (RTMD-SF-1).
- `ext/run-stream.ts`: `writeRunStream(c, runs, runId, fromSeq, head?)`, the one stream writer for generate's event stream (with the un-numbered `run` head frame) and for GET `/runs/:id/stream` (no head). It is `streamSSE(c, holdOpen(c, …))`, which clears both `dexter-sse-hold-open` findings. Closing a stream closes only its subscription (`sub.close()`), never the run.
- `ext/ext-request.ts`: `readExtBody`, and the shape guards and size caps the generate and message-create routes share today as copies (`content`, `attachments`, `owner`, `metadata` sizes). Role rules stay per route: generate allows only `user`, message create allows `user` or `assistant`.
- `ext/chat-handlers.ts` and `ext/message-handlers.ts`: named handlers for chats and messages. `ext/ext-middleware.ts`: request id, `extAuth`, rate limit, in today's order, registered from `registerExtChatRoutes`.
- `ext/run-dto.ts`: `toRunDTO`.

### 2.6 Credential hold for External Chat API streams (RTMD-C-012, RTMD-C-105)

The known point from validation is that `holdOpen` (`auth.ts:1254-1263`) returns early for `admission.by === 'local'` or `'identity'`, and for no admission at all. An External Chat API key used from the host is admitted `local` by `lanAuth` (`auth.ts:1013-1017`). Its stream would therefore never be held, and revoking the key would not end it. An open-LAN peer (`by: 'open'`) escapes too, through `endStaleStreams`' `open && !keyRequired` rule (`auth.ts:1356-1357`). The plan makes the hold follow the External Chat API key, whatever the admission:
- `auth.ts`: a new `noteExtCredential(c: Context, keyHash: string)` records the hash of the key `extAuth` resolved, in a `WeakMap<Request, string>` beside `admissions`.
- `ext/auth.ts` `extAuth`: after `resolveTenantFromKey` succeeds, call `noteExtCredential(c, hashKey(key))`, using the key ext auth itself parsed (`presented(c)`), not `auth.ts`'s `presentedKey` (RTMD-SB-3).
- `holdOpen`: before the admission early return, if an ext credential is recorded for `c.req.raw`, register the stream as `{ admission: { by: 'key', ingress: false, ext: true }, keyHash: <ext key hash>, end: () => stream.abort() }` and run the callback inside the hold, whatever `lanAuth` decided. `endStaleStreams` then ends it once `keyHashStillAccepted(hash, d, { ingress: false, ext: true })` is false. That happens when the key is removed through DELETE `/api/v1/keys/:id` or Connect's re-mint, both of which already call `endStaleStreams` (`api/keys-connect-routes.ts:88, 137`). `abort()` runs the stream's `onAbort`, which closes only the subscription, so the run goes on (RTMD-C-012.3). A stream opened with E2 has its own hash, still accepted, so it stays open (RTMD-C-012.4).
- POST `/chats/:id/messages` with `generate` re-enters the app through `app.fetch` (`routes.chats.ts:468`). The inner request passes `extAuth` itself and records its own credential, so a forwarded stream is held too.
- Turns: an External Chat API run is not a chat turn (`holdTurn` is not used), so revocation never cancels it (Assumption in the spec, owner question 2).

### 2.7 Side-call failure log (RTMD-C-013, RTMD-C-108)

- `chat/side-work.ts`: `SideWork` gains `kind: 'title' | 'memory'`. `SideWorkQueueOptions` gains `onFailed(convId, kind, error)`. `runOne`'s silent catch (`:106-108`) calls it once, then goes on to the next call as today.
- `chat/chat-turns.ts`: `afterReplyCall(convId, kind, delayMs, call, opts)`. The queue's `onFailed` writes one line, `[chat] ${kind} side call failed for ${convId}: ${message}` (vector `sl-001`), with no message text. Level per RTMD-SF-11.
- `chat/auto-title.ts` `autoTitle` and `chat/memory.ts` `extractMemoryFacts` drop their catch-all, so a failure reaches the queue. The local-engine-not-running early returns stay (they are skips, not failures). Whether a non-2xx answer counts as a failure is RTMD-SF-9. `autoTitleFromConversation` is called outside the queue (`code/code-run-manager.ts:465`, `void … .then(…)`), so once `autoTitle` throws, that call site needs its own handling, or the throw becomes an unhandled rejection (RTMD-SF-10).
- Call sites: `chat-generation.ts` (today `chat-routes.ts:1621-1636`) and the spoken-reply title (`chat-routes.ts:860`).

## 3. Characterisation corpus: recorder and replay entry points

The test author writes these. The plan fixes the seams.

- **Harness** `turbollm/src/test-support/rtmd/`:
  - `rtmd-daemon.ts`: boots the real daemon in process through `bootTestDaemon` (`test-support/test-daemon.ts:26`) with `api.ext.enabled`. It uses the ext chat-store adapter module the hold suite already uses (`media/test/test-support/ext-chat-store.ts`). It makes the daemon LAN-exposed with "Require an API key" on where a method asks for it, and can reboot on the same data folder (`flow:rtmd-startup-reconcile`).
  - `scripted-engine.ts`: an OpenAI-compatible stand-in on a free port with fixed frames, pause before frame N, refuse or reset the connection, cannot-hear and no-vision modes, and a request log by kind (turn, title, memory).
  - `callers.ts`: host, keyless LAN peer, LAN peer with key K, remote token, ext keys E1 and E2. Keys are revoked through DELETE `/api/v1/keys/:id`.
  - Hold control: the existing `GpuRig` (`media/test/test-support/gpu-rig.ts`).
  - Fixed clock: `t.mock.timers.enable({ apis: ['Date'], now })`. No production clock seam is needed, because the export file name and stored times read `Date`.
  - The keepalive clock (`apis: ['setInterval']`) is used only in `flow:rtmd-chat-viewer`.
- **Corpus files** `turbollm/src/test-support/rtmd/corpus/` (`inventory.json`, `chat.json`, `code.json`, `ext.json`, `outside.json`, `send-order.json`). Each case: `id`, `group`, `caller`, `fixture`, `request` (method, path, headers, body bytes or none), `answer` (status, named headers, normalised body or frame list), `changedBy`. Each file carries `baseCommit`.
- **Recorder** `turbollm/src/test-support/rtmd/record-corpus.ts`, a CLI: `npx tsx src/test-support/rtmd/record-corpus.ts --out src/test-support/rtmd/corpus`. It is run in a git worktree checked out at the base commit (see RTMD-SF-8 for which commit), **before any route moves**, and its output is committed in the test author's commit. The route inventory is read from `app.routes` after boot, with middleware excluded.
- **Judges** `turbollm/src/test-support/rtmd/judges.ts`: TypeScript ports of `rtmd_normalise`, `rtmd_replay_judge`, `rtmd_inventory_diff`, `rtmd_malformed_answer`, `rtmd_side_call_log`, `rtmd_send_refusal_order`, `rtmd_after_cursor` and `rtmd_body_read`. `judges.vectors.test.ts` checks each port against every case of `specs/route-modules/validation/vectors/*.json`.
- **Replay** `replayGroup(daemon, cases)` in `replay.ts`, judged with `rtmd_replay_judge` using the daemon's own origin. `flow:rtmd-corpus-on-base` runs the same replay test files in the base worktree with `RTMD_JUDGE_AS_BASE=1`, so that `changedBy` is ignored.

## 4. Test IDs (proposed files and the criteria each proves)

| Test file | Method(s) | Criteria |
|---|---|---|
| `src/test-support/rtmd/judges.vectors.test.ts` | vectors | judges for all criteria |
| `src/rtmd/route-inventory.test.ts` | contract:rtmd-route-inventory | RTMD-C-001.1 |
| `src/rtmd/admission.test.ts` | rtmd-code-conversation-gate, rtmd-mcp-routine-gate, rtmd-ext-audit-then-scope, rtmd-code-routes-presence | RTMD-C-001.2, .3, .4, .5, .7 |
| `src/rtmd/outside-routes.test.ts` | rtmd-outside-routes-unchanged, rtmd-shared-reader-unchanged | RTMD-C-001.6, RTMD-C-011.7 |
| `src/rtmd/startup-reconcile.test.ts` | flow:rtmd-startup-reconcile | RTMD-C-001.8 |
| `src/rtmd/chat-corpus.test.ts` | contract:rtmd-chat-corpus-replay | RTMD-C-002.1 to .7 |
| `src/rtmd/corpus-on-base.test.ts` + `inspect` script `src/test-support/rtmd/suites-unchanged.ts` | flow:rtmd-corpus-on-base, inspect:rtmd-suites-unchanged | RTMD-C-002.8, .9 |
| `src/rtmd/code-corpus.test.ts` | contract:rtmd-code-corpus-replay | RTMD-C-003.1 to .5 |
| `src/rtmd/ext-corpus.test.ts` | rtmd-ext-corpus-replay, rtmd-ext-generate-202, flow:rtmd-ext-idempotent-replay | RTMD-C-004.1 to .4 |
| `src/rtmd/send-route.test.ts` | rtmd-send-refusal-order, refused-send-stores-nothing, send-body-cap, send-stream, concurrent-sends, send-survives-close, live-audio-frames, capability-refusals, code-routine-decision | RTMD-C-005.1 to .9 |
| `src/rtmd/held-send.test.ts` | flow:rtmd-held-send | RTMD-C-006.1 to .3 |
| `src/rtmd/continue-route.test.ts` | rtmd-continue-refusals, flow:rtmd-regenerate | RTMD-C-007.1 to .5 |
| `src/rtmd/chat-viewer.test.ts` | flow:rtmd-chat-viewer, -revoked | RTMD-C-008.1 to .5 |
| `src/rtmd/code-stream.test.ts` | flow:rtmd-code-stream, -revoked | RTMD-C-009.1, .2 |
| `src/rtmd/ext-streams.test.ts` | flow:rtmd-ext-streams, rtmd-ext-after-cursor | RTMD-C-010.1 to .4 |
| `src/rtmd/malformed-body.test.ts` | rtmd-malformed-body, rtmd-malformed-sweep, inspect:rtmd-corpus-changes-listed | RTMD-C-011.1 to .6, .8 |
| `src/rtmd/ext-revoked-stream.test.ts` | flow:rtmd-ext-revoked-stream (E1 from a LAN peer **and** from the host) | RTMD-C-012.1 to .4 |
| `src/rtmd/side-call-log.test.ts` | flow:rtmd-side-call-log | RTMD-C-013.1 to .3 |
| `src/rtmd/structure.test.ts` | inspect:rtmd-chat-entry-point, -code-entry-point, -generate-steps, -limits-from-profile, measure:rtmd-module-size, -function-complexity, inspect:rtmd-no-suppressions-lint | RTMD-C-014.1 to .6 |
| `src/chat/send-turn/send-steps.test.ts` | contract:rtmd-send-steps-alone | RTMD-C-014.7 |

For RTMD-C-001.7 (a build without Code), `registerCodeRoutesIfSupported` reads `process.platform` directly (`server.ts:323`). The test overrides `process.platform` for that boot. Injecting the platform instead is RTMD-RP-5, and is not needed for this feature.

## 5. Order

The corpus is recorded first, on the base, before any move. Every commit after it replays the whole corpus, judged with `changedBy`.

1. **Test author**: the harness, judges, corpus recorded at the base commit (RTMD-SF-8), and the failing tests. One commit, tests only.
2. **Parsing layer and RTMD-C-011 in place**: add `api/request-body.ts`, then switch the existing handlers in today's files to it, so the malformed answers change once, before anything moves. From this commit on, `changedBy` cases are `listed_change` at every move, and `flow:rtmd-corpus-on-base`'s "passes after every move" holds without a special mode (RTMD-SF-12).
3. **Chat support, gate and run viewer** moved (no behaviour change).
4. **Chat groups**, one commit per group: folders, memory and usage, conversations, tool approvals, run control, message actions, compaction, export, share.
5. **Send-turn service**, then the send route, then the continue route (with `code-routine-decision.ts`).
6. **`chat-generation.ts` and `auto-title.ts`** moved.
7. **RTMD-C-013**: side-work `kind` and the log line; `autoTitle` and `extractMemoryFacts` stop swallowing.
8. **Code**: the support and view modules, then one commit per Code group.
9. **External Chat API**: the stream writer and the generate steps, then chats and messages, then the middleware module.
10. **RTMD-C-012**: `noteExtCredential` and the ext branch of `holdOpen`.
11. Profile checks (`typecheck`, `lint`, `biome`, `rules`) and the whole suite, then hand-over.

## 6. Refactors this plan depends on (proposals)

- **None outside the feature's own files is required.** The `holdOpen` extension (2.6), the `afterReplyCall` signature change (2.7) and the parsing layer (2.1) are part of the feature (RTMD-C-105, RTMD-C-108, RTMD-C-106).
- **Merge order (proposal):** build route-modules **after** chat-engine-fixes and error-surfacing are merged into the refactor base, and record the corpus on that merged base. Section 7 lists the overlaps. Otherwise CHEF-C-011 and CHEF-C-105 changes to the chat send, continue and regenerate routes would show up as corpus differences that name no RTMD-C-011 (RTMD-C-011.8 fails), or CHEF would have to be re-applied onto the split modules by hand.

## 7. File overlaps with chat-engine-fixes (CHEF) and error-surfacing (ERRS)

What each of the other two features touches comes from `specs/chat-engine-fixes/common.md`, `specs/chat-engine-fixes/validation/checks.md` (Feasibility), `specs/error-surfacing/common.md` and `specs/error-surfacing/validation/checks.md` (Feasibility).

| File | route-modules (this plan) | chat-engine-fixes | error-surfacing | Risk |
|---|---|---|---|---|
| `turbollm/src/chat/chat-routes.ts` | split into `chat/routes/*`, `chat/send-turn/*`, `chat-generation.ts`, `auto-title.ts` | CHEF-C-101 (`err` and `forcedResponse` become one refusal builder), CHEF-C-105 (send, continue and regenerate use one claim step), CHEF-C-050/051 characterisation tests drive these routes | none | **High**: the same handlers are rewritten by both. Merge CHEF first, then split. |
| `turbollm/src/chat/chat-turns.ts` | `afterReplyCall` gains `kind` (2.7) | CHEF-C-105 claim primitive (`held` then `claim` becomes one call) | none | Medium: different methods of one class |
| `turbollm/src/auth.ts` | `holdOpen` ext branch, `noteExtCredential` | CHEF-C-109 `GET /api/v1/auth/whoami` (capability read beside `requiredCapability` and `hasCapability`) | none | Low to medium: different functions, one file |
| `turbollm/src/chat/media/forced-routes.ts` | not edited; called through the validate step's forced port (`forcedFromSend`) and by continue (`forcedFromContinue`) | CHEF-C-105 registry (moves `underWay` out of module state), CHEF-C-101 refusal body | none | Medium: if CHEF changes the signatures, RTMD's port adapts |
| `turbollm/src/chat/media/forced-send.ts` | not edited | CHEF-C-101 (`forcedRefusal` body) | none | Low (corpus content only) |
| `turbollm/src/chat/side-work.ts` | `kind`, `onFailed`, the catch logs (2.7) | none in the spec text | none | Low (named in the brief; no CHEF or ERRS requirement found on it) |
| `turbollm/src/chat/memory.ts` | catch-all removed | none | none | Low |
| `turbollm/src/chat/generation-core.ts` | not edited (only called) | CHEF-C-102 (tool argument parse) | none | None for files. CHEF changes stream frames for a bad tool call; the corpus has no such case. |
| `turbollm/src/agents/skill-jobs.ts` | not edited (`saveSkillFromConversation` called) | CHEF-C-042/043 | none | None |
| `turbollm/src/chat/attachment-janitor.ts`, `chat/attachments.ts` | not edited; RTMD-C-005.2 observes the attachment folder | none | ERRS-C-005/107 (fail closed on unreadable rows) | Behavioural only: janitor timing must not run during RTMD-C-005.2 observations |
| `turbollm/src/chat/chat-import-routes.ts` | not edited; registered from the chat entry point; corpus RTMD-C-001.6 | none | ERRS-C-008 is client-side (`web/src/media/gallery/transfer/useChatImport.ts`); daemon answers unchanged | Low |
| `turbollm/src/events/events-routes.ts` | not edited (uses `holdOpen`, whose non-ext behaviour is unchanged) | none | ERRS-C-003/106 (heartbeat write failures) | Low |
| `turbollm/src/boot.ts` | not edited | none | ERRS (janitor log wiring) | None |
| `turbollm/src/code/code-run-manager.ts` | import path of `autoTitleFromConversation`; RTMD-SF-10 handling | none | none | Low |
| `turbollm/src/util/daemon-ticks.test.ts` | the `chat/chat-routes.ts` entry moves to `chat/routes/run-viewer.ts` (section 9) | none | none, but the test already fails on the base (see section 10) | Low |
| Chat route test suites `chat/chat-routes*.test.ts` | RTMD-C-002.9: assertions frozen, import paths only | CHEF adds characterisation tests to them | none | Medium: CHEF's added tests become part of "existing suites" if CHEF lands first |
| `web/src/lib/chat-api.ts`, `chat-session.ts`, `ChatScreen.tsx` | none | CHEF-C-011 readers | ERRS-C-008 (`ChatScreen.tsx`, `useChatImport.ts`) | None for route-modules |

Recommended merge order: **error-surfacing → chat-engine-fixes → route-modules**. Error-surfacing has no file overlap with route-modules and none with chat-engine-fixes in these files, so it can go in either position before route-modules. route-modules records its corpus last.

## 8. Suspected bugs

Each entry has five parts: location, today, why wrong, how to reproduce, and severity. None is fixed or kept in this plan. The owner decides each one.

**RTMD-SB-1 — A Code turn can be stored while a manual compaction runs.**
- **Location:** `turbollm/src/code/code-routes.ts:1152` (the `compacting.has(id)` check), then the awaits at `:1162` (`resolveSessionShell`) and `:1178` (`localModelRefusal`, which waits out a media hold with no time limit), then `db.addMessage` at `:1187`.
- **Today:** the compaction check runs before two awaits. A POST `/compact` that starts during those awaits is not seen, and the message is stored and queued.
- **Why wrong:** the comment at `:1150-1151` says a turn must not be stored while a compaction runs, because it lands past the cut being computed.
- **Reproduce:** hold the GPU for media generation, POST `/api/v1/code/sessions/:id/messages` with content (it waits in `localModelRefusal`), then POST `/compact` on the same session (it also waits), and end the hold. The message row is added while `compacting` holds the session.
- **Severity:** low to medium (history order, rare timing).

**RTMD-SB-2 — The legacy regenerate succeeds on an unknown conversation.**
- **Location:** `turbollm/src/chat/chat-routes.ts:1211-1222`.
- **Today:** POST `/api/v1/conversations/<unknown>/regenerate` answers `200 {ok:true}`. The gate lets an unknown id through (`:480`), and the handler never looks the conversation up.
- **Why wrong:** every other conversation route answers 404 `not_found` for an unknown id. A client is told a reply was set aside when nothing exists.
- **Reproduce:** `curl -X POST /api/v1/conversations/nope/regenerate` answers 200.
- **Severity:** low.

**RTMD-SB-3 — Two parsers for the presented key disagree on header order.**
- **Location:** `turbollm/src/auth.ts:387-393` (`presentedKey`: `X-TurboLLM-Auth`, then `x-api-key`, then `Authorization: Bearer`) and `turbollm/src/ext/auth.ts:62-66` (`presented`: `Authorization: Bearer`, then `X-Api-Key`).
- **Today:** a request carrying two different keys is admitted by `lanAuth` on one key and given a tenant and scopes by `extAuth` from the other.
- **Why wrong:** one request ends up with two credentials. Revoking the one `lanAuth` used ends nothing tied to the tenant key, and the reverse.
- **Reproduce:** with ext enabled and the daemon LAN-exposed with a key required, send `X-Api-Key: <valid key A>` and `Authorization: Bearer <ext key B>` to `GET /api/ext/v1/chats`. It is admitted on A and answered for B's tenant.
- **Severity:** low (both keys must be valid). This plan holds ext streams on the key `extAuth` resolved (2.6).

**RTMD-SB-4 — A refused send can leave its attachment files behind.**
- **Location:** `turbollm/src/chat/chat-routes.ts:810` (`db.attachments.save`), before the 404 re-read at `:812-813` and the busy check at `:816-817`.
- **Today:** a send refused as busy (409 `generation_in_flight` or `compaction_in_progress`), or whose conversation was deleted during the save, has already written its images and clips. They stay until the janitor sweeps them.
- **Why wrong:** the route's own comment (`:788-789`) says a refused send must leave no file behind for the janitor. RTMD-C-005.2 asks for an unchanged attachment store after the busy refusal.
- **Reproduce:** start a send on conversation C and keep the engine paused, then send again to C with a new PNG. The answer is 409 and a new file exists in the attachments folder.
- **Severity:** low (disk only, swept later). See RTMD-SF-3.

**RTMD-SB-5 — A JSON `null` body to stop crashes the route.**
- **Location:** `turbollm/src/chat/chat-routes.ts:267` (`body()` returns the raw parse) and `:1042-1043` (`nonStringField(null, …)`).
- **Today:** POST `/api/v1/chat/stop` with body `null` throws, and Hono answers a bare text/plain 500.
- **Why wrong:** a malformed client request gets a non-JSON 500 instead of a 400. The spec's owner question covers it and leaves the answer unpinned.
- **Reproduce:** `curl -X POST -H 'content-type: application/json' -d 'null' /api/v1/chat/stop`.
- **Severity:** low.

**RTMD-SB-6 — Code stop and send-now succeed on an unknown session.**
- **Location:** `turbollm/src/code/code-routes.ts:1113-1127`.
- **Today:** POST `/api/v1/code/sessions/<unknown>/stop` answers `{ok:true}`, and `…/queue/<id>/send-now` answers `{ok:false}`, both 200.
- **Why wrong:** every other session route answers 404 `not_found` for an unknown session.
- **Reproduce:** `curl -X POST /api/v1/code/sessions/nope/stop` answers 200.
- **Severity:** low.

**RTMD-SB-7 — A title or memory call the engine refuses leaves no trace.**
- **Location:** `turbollm/src/chat/chat-routes.ts:1727` (`if (!res.ok) return`) and `turbollm/src/chat/memory.ts:94`.
- **Today:** an engine answer with a non-2xx status (for example 503 while loading) ends the call silently. No error is thrown, so the queue never sees it, even after RTMD-C-108.
- **Why wrong:** RTMD-C-013 exists so that a failed side call leaves a trace. A refusal is a failure as much as a refused connection.
- **Reproduce:** make the scripted engine answer 500 to the title request. Today there is no log line and the title stays "New chat". With RTMD-C-108 as written, there is still no line.
- **Severity:** low (observability). See RTMD-SF-9.

**RTMD-SB-8 — Any attachment read error is answered as not found.**
- **Location:** `turbollm/src/chat/chat-routes.ts:571` (`readFile(file.path).catch(() => null)`).
- **Today:** EACCES, EIO or EMFILE on an existing attachment answers 404 `not_found` and logs nothing.
- **Why wrong:** a server-side read failure is reported as the client's mistake, and the cause is lost.
- **Reproduce:** `chmod 000` a stored attachment file, then GET `/api/v1/attachments/<id>`. The answer is 404 and the log is silent.
- **Severity:** low.

## 9. Existing tests the refactor breaks without an assertion change

RTMD-C-002.9 allows only import-path changes. These tests read source files by path, or pin today's malformed reading, so the moves or RTMD-C-011 fail them. Each one is in RTMD-SF-4, RTMD-SF-5 or RTMD-SF-6. The implementer does not edit tests.

| Test | Why it fails after the plan |
|---|---|
| `chat/chat-routes.test.ts:213-221` (C1 invariant) | reads `./chat-routes.ts` for exactly two `const isCodeAuthorized = chatCodeAuthorization(c, d)` and `isCodeAuthorized: ctx.isCodeAuthorized`, which move to `send-route.ts`, `continue-route.ts` and `chat-generation.ts` |
| `chat/chat-routes.test.ts:14` | imports `chatCodeAuthorization` with four other names from `./chat-routes.js`. RTMD-C-103 needs it from `send-turn/code-routine-decision.ts`, so the line must split |
| `chat/chat-routes.test.ts:1852` | asserts `readCappedJson('not json') → {ok:true, value:{}}`, today's reading that RTMD-C-011 and RTMD-C-106 change |
| `chat/chat-routes.conversation-body.test.ts:145` | asserts PATCH `/conversations/:id` with `'not json'` answers 200; RTMD-C-011 makes it 400 |
| `chat/chat-agent-routes.body.test.ts:148-164` | expects exactly `api/http.ts`, `chat/chat-routes.ts` and `ext/routes.chats.ts` to declare `async function body<`; after the split neither chat-routes.ts nor routes.chats.ts does |
| `util/daemon-ticks.test.ts:28` | lists the keepalive `setInterval` under `chat/chat-routes.ts`; it moves to `chat/routes/run-viewer.ts` |
| `ext/openapi.test.ts:157-214` | **kept working** by leaving registrations and query/header reads in `routes.chats.ts` and `routes.runs.ts` (2.5) |

## 10. What I ran

- `python3 -B /Users/manish/Documents/dexter/run_dexter.py route-modules --target web-typescript --full`: phase implementation, the 76 bound criteria mapped to methods.
- `git merge --ff-only dexter/route-modules-web-typescript`: fast-forwarded `cdc67d80..157d0dcc`. I linked the main checkout's `turbollm/node_modules` into the worktree (untracked).
- Profile checks on the in-scope files at `157d0dcc`:
  - `sh .dexter/quality/web/biome.sh …`: the findings in section 1.
  - `ast-grep scan --config .dexter/quality/web/sgconfig.yml …`: 2 `dexter-sse-hold-open` errors in `ext/routes.runs.ts`.
- Baseline suites, run with `TURBOLLM_CORE_PATH` set to the core stub: `tsx --test src/chat/chat-routes*.test.ts src/code/code-routes*.test.ts src/ext/*.test.ts src/chat/side-work.test.ts src/chat/memory.test.ts src/server.held-streams.test.ts src/auth.test.ts src/chat/chat-agent-routes.body.test.ts src/util/daemon-ticks.test.ts`. Result: **694 tests, 693 pass, 1 fail**. The failure is `util/daemon-ticks.test.ts` ("every setInterval in the daemon is a daemonTick…"). It fails on the base, because `media/workflows/model-downloads.ts` has a `setInterval` the list does not name. It predates this feature.
- Not run: the full daemon suite, `typecheck`, `lint`, the web suites. No RTMD test exists yet.

## 11. Spec feedback and refactor proposals raised (full text in `SPEC-FEEDBACK.md` and `REFACTOR-PROPOSALS.md`)

| ID | Subject | Recommendation |
|---|---|---|
| RTMD-SF-1 | RTMD-C-105's step list differs from today's generate order: the limiter is charged after the hold wait and the context check, and the chat reservation and lookup sit between validation and the hold | Amend the list to today's order (2.5) |
| RTMD-SF-2 | checks.md says a malformed send to an unknown conversation keeps the 404; today the body is read and checked before the conversation lookup | Placement keeps 413 and 403 only. An unknown conversation gets the malformed answer on send and continue. |
| RTMD-SF-3 | RTMD-C-005.2 says a busy refusal leaves the attachment store unchanged, but RTMD-C-103 fixes the save before the busy check, and the base writes the file (RTMD-SB-4) | Drop the attachment-folder observation for the busy refusal, or decide RTMD-SB-4 as fix-now |
| RTMD-SF-4 | Two existing assertions pin the old malformed reading (`chat-routes.test.ts:1852`, `chat-routes.conversation-body.test.ts:145`), and RTMD-C-002.9 freezes them | Exempt them from RTMD-C-002.9 as RTMD-C-011 changes; the test author updates them |
| RTMD-SF-5 | Source-reading tests pin file paths (`chat-routes.test.ts:213-221`, `chat-agent-routes.body.test.ts:148-164`, `daemon-ticks.test.ts:28`) | Let the test author update path literals and lists; retire the C1 text check in favour of flow:rtmd-code-routine-decision |
| RTMD-SF-6 | RTMD-C-103 moves `chatCodeAuthorization`'s import, but `chat-routes.test.ts:14` imports it with four other names | Allow splitting an import line when the union of names is unchanged; confirm re-exports in the entry points are allowed |
| RTMD-SF-7 | The spec says the import route is "registered from elsewhere"; `registerChatRoutes` registers it (`chat-routes.ts:1329`) | Correct the text; inspect:rtmd-chat-entry-point accepts that one call |
| RTMD-SF-8 | Base commit vs merge order: chat-engine-fixes changes chat send and continue answers (CHEF-C-011, CHEF-C-105) | Record the corpus on the refactor base after CHEF and ERRS are merged, and build route-modules last |
| RTMD-SF-9 | Whether a non-2xx engine answer to a title or memory call is a "failed" side call (RTMD-SB-7) | Yes: count it as a failure, with an error message naming the status |
| RTMD-SF-10 | `autoTitleFromConversation` (Code sessions, agent runs) does not go through the queue; once `autoTitle` stops swallowing, its caller must handle the error | Log the same line (kind `title`) at that call site |
| RTMD-SF-11 | Log level: the spec assumes the "normal log level"; error-surfacing's ERRS-C-101 uses warn lines | Use `console.warn` |
| RTMD-SF-12 | flow:rtmd-corpus-on-base says the corpus passes "after every move", but cases with `changedBy` fail until the fix lands | Land RTMD-C-011 first (order step 2), or judge move commits before the fix as on the base |

Refactor proposals (not done in this feature): RTMD-RP-1 module-level credential and hold state in `auth.ts`; RTMD-RP-2 one presented-key parser; RTMD-RP-3 the ext message create's internal `app.fetch` forward; RTMD-RP-4 registration mutating `Deps` (`d.deleteCodeSession`) and closure `compacting` state; RTMD-RP-5 an injected platform for `registerCodeRoutesIfSupported`; RTMD-RP-6 path-pinned structural tests; RTMD-RP-7 Code session list N+1 reads; RTMD-RP-8 swallowed folder-blob removal.
