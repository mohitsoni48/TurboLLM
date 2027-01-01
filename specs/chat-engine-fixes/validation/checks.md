# Checks · chat engine fixes

How every criterion of `common.md` and `web.md` is observed (`android.md` is a heading-only stub with no criteria). Each method names the criteria it proves, its preconditions, its steps and what is observed. Steps use the parent's harness vocabulary (`specs/media-generation/validation/checks.md` and `specs/media-generation/chat/validation/checks.md`, Harness) plus the additions below, select UI by test ID only (`test-ids.json`) and take text from the Strings tables (`${string:<key>}`), so the test author can bind them to any stack.

Pass rules for every method: a criterion passes only when every listed observation holds in one run; a timeout, a missing event or a harness error is a failure, never a skip. Values come from the Values table (`value:<key>`), never from the method. A characterisation observation ("as today", "as before the change") is recorded by running the same steps on the base commit (the media-generation nsfw-blur branch head the work starts from) and compared with the final commit; the base run must pass, and a difference fails unless a CHEF fix criterion names it.

## Harness

Reused by name from the parent and media-generation/chat: **comfy-stub**, **test-backend**, **chat-model**, **model-script**, **link-pair**, **contract client**, **chat client**, **chat turn**, **event log**, **net-capture**, **storage probe**, **browser driver** (with the live region log, which records every toast and announcement), **log probe**, **telemetry capture**, **skill driver**, **settings driver**, the parent's restarts, and the workflows feature's manifest seam (a manifest workflow given to the daemon's workflow catalogue at boot, `specs/media-generation/workflows/validation/checks.md`). Added here:

- **base and final builds**: the daemon and the web UI built from the base commit and from the final commit of the branch, run the same way, so a characterisation step runs twice. **Today's build** is the same built from the base of the latest revision's work (the parent of revision 18's first test-only commit); a revision 18 observation marked "today" or "as today" is compared with it, and a revision 18 fix check must fail on it.
- **repository inspector**: reads the branch history (commits, their changed files and messages), runs the daemon and web test suites, the type check and the lint at a chosen commit, and searches the source of the daemon and the web UI at a chosen commit (text search and the type checker's symbol and import listing).
- **engine-stub scripts**: comfy-stub scripted per endpoint: answer nothing (connection refused), accept and never answer (past the client's deadline), answer a status (`400`, `500`) with a body, answer `/prompt` with no prompt ID, answer `/prompt` with an error type and node errors whose inputs echo the request's values, or hold one health request's answer for a given time and then answer it with the state the stub had when the request arrived. It records every upload, prompt, delete and health request with its body and arrival time.
- **fault injection**: a test-only seam per daemon boundary the criteria name, present in test builds only, that makes one call throw a given value: the telemetry uploader's transport and queue file access, the skill task's model answer read, the learn-folder file read, the skill library import's read of a skill file and its listing of a sub-folder, the image engine client call, a generation part's settle write, a delay before the chat slot claim (`delay_before_claim_ms`) and a delay in the parent's intake of a submission (`delay_intake_ms`). A thrown value is either an error object with a message or a plain text value.
- **folder fixture**: a temporary folder holding text files the learn-folder task reads, one of them made unreadable for the daemon's user (permissions removed), written at test time.
- **skill library fixture**: a temporary folder holding three sub-folders, each with one skill file in the skill library format (`SKILL.md`), one of the skill files made unreadable for the daemon's user, written at test time.
- **unhandled rejection probe**: the daemon test process records every unhandled promise rejection and every uncaught exception with its stack from boot to the end of the test; a test passes it only when nothing is recorded.
- **two daemons in one process**: two daemon instances booted in one test process with separate data folders, the test-support way the parent's boot tests use.
- **engine-kind stub**: a chat engine stub the daemon runs as a local engine of a chosen kind (`mlx`, the kind of the real-app run that found CHEF-C-097, for a short-default engine; `llama-server` for one that is not), loaded with a chosen context window (the size the chat's context meter shows). Its replies are scripted per request, like model-script, as reasoning chunks, text chunks and tool calls, each counted as the tokens it declares (`{reasoning: 600}`, `{text: "Hello"}`), plus the `usage` and `timings` its final chunk reports and how long the request takes. With `default_cap: 512`, a request that names no reply length ends after 512 tokens with `finish_reason: length`, wherever the script is; a request that names one ends after that many. It records every request body (messages, tool definitions and every field, so the reply length and the key it is sent under can be read) with its arrival time. Revision 18 additions: the kind may also be `mlx-vlm` (the short-default vision kind), which accepts image parts; a script step `{hold: true}` keeps the request open with nothing more sent, and `{accept_only: true}` answers the response headers (200, an event stream) and then sends nothing; the stub records, per request, the time its connection was closed by the daemon (the socket's close or reset as the stub's server sees it) and whether its script had reached its end by then, and it keeps generating a held script's tokens (one per 10 ms) while the connection is open, so a request left open keeps streaming as a real engine does.
- **prompt estimate**: the daemon's existing rough token estimator (the one compaction and the context check use, unchanged by this feature), applied by the test to a recorded request body: its messages, plus its tool definitions as one more entry when it has any. The test calls the daemon's own estimator rather than a copy, so a request's expected reply length is `chef_reply_length` applied to the recorded body.
- **request log reader**: the developer request log read through `GET /api/v1/requests` (and `GET /api/v1/requests/<id>`), polled every 50 ms; an entry is in progress while its status and error are both empty. The log is switched with the settings driver's `requestLog.enabled` (on by default).
- **stop timer**: the time the answer to `POST /api/v1/chat/stop` reaches the chat client, the zero point from which `value:chef.stop.close_ms` is measured against the stub's recorded close time (one clock: the stub and the client run in the test process).
- **history inspector**: the repository inspector's walk of every commit reachable from HEAD through every parent of every merge (not the first-parent line alone), reading each commit's parents, tree, author date, message, changed files with their status, and the merge's own conflict-resolution changes (the combined diff). A ref from before the author-identity rewrite is read as its rewritten copy: the commits reachable from HEAD with the same tree, author date and message as the ref's tip. A chat-engine-fixes commit is one whose message names chat-engine-fixes or a CHEF ID (CHEF-C-100). A change commit names its CHEF engineering ID (CHEF-C-101 to CHEF-C-117) or its proposal or plan ID; a test-only commit changes only test files and test support. A test file is a file the daemon or web suite runs as tests (the suites' test file name pattern); test support is a file under a test folder that the suites do not run as tests (fakes, rigs, stubs, fixtures), which CHEF-C-002.4 counts as support, not as a test.
- **reply reading**: within `chat.message.assistant`, the reasoning disclosure (the control whose accessible name is the parent's "Thinking" or "Thought for N s" label, as on the base), the reply text (`chat.reply.text`), the tool calls (`chat.tool_call`), the error card (`chat.reply.error`), the generation card (`mgch.card`) and the figures row (the text after the reply, read as text: `<p>+<g> tokens`, `<c> cached`, `<x> tok/s`, `<t>s total`), in document order, and the accessibility tree's text of the reply.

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
- Revision 10 additions, checked on the same base (`dexter/refactor-base`, which descends from the nsfw-blur branch head):
  - `turbollm/src/chat/media/chat-media-routes.ts` `retry`: `void follower.follow(...).then(settlePart).finally(close)` has no rejection handler, so a throwing settle write or a follower failing at stop is an unhandled rejection; CHEF-C-012.1 to CHEF-C-012.3 fail on the base commit. The route answers `{jobId, state}` (CHEF-C-012.4).
  - `turbollm/src/chat/parser.ts` (the phase after `CHAN_CLOSE`, lines 95 to 104): text after the closer that does not start with the final marker is dropped up to the marker, or wholly when it is absent; CHEF-C-032.1, CHEF-C-032.2, CHEF-C-032.4 and CHEF-C-032.6 fail on the base commit. The reference keeps this phase as its base parser for CHEF-C-030.7.
  - `turbollm/src/telemetry/ingest.ts` `handleIngest` (catches around `store`, `forward` and `quarantine`, always 202) is the worker's logic; `telemetry-worker/src/index.ts` is its shell and supplies the dependencies. CHEF-C-040.4 is observed by a characterisation of `handleIngest` and a source diff of both files.
  - `turbollm/src/agents/skills.ts` `importSkillsFromFolder` (`readdirSync` and `readFileSync` each in a bare `catch`) runs first in the learn-folder task (`src/agents/agent-routes.ts`); an injected unexpected error is skipped on the base commit, so CHEF-C-044.4 fails there.
  - `turbollm/src/chat/media/forced-routes.ts` `forcedFromContinue` and `forcedEdit`: a `held` read, then `await referenceBytes` or `sentImageBytes` and the parent's intake, with no claim of the slot; CHEF-C-054.1 can fail on the base commit with the intake delayed. `src/chat/chat-routes.ts` `/regenerate` deactivates the last reply after `inflightRefusal` and starts no turn (CHEF-C-054.5).
  - `turbollm/src/chat/media/forced-send.ts` `REFUSAL_STATUS` (400, 403, 429, 422, else 503). On a desktop the parent's intake does not refuse an unreachable local engine (the job fails later, `src/media/queue/backend-starter.ts`); on a forwarding device it refuses `forward_unreachable` at intake (`src/media/backend/forwarding/forwarded-jobs.ts`), which is how CHEF-C-011.9 reaches 503. For the same reason flow:chef-forced-key-overlap refuses its first send with a full queue.
  - `turbollm/src/media/media-status.ts` and the publishers above hold no probe start time, so an older health answer arriving last is recorded; CHEF-C-082.1 can fail on the base commit.
  - `turbollm/src/auth.ts`: admission by an identity login (`src/remote/identity.ts`), by an ungranted stored key over the LAN, and with no key on an open LAN (`isLanExposed`) exists today, and remote-access tokens carry grants (`grantKind` `remote`); `src/link/capabilities.ts` `LINK_PRESETS.full` lists the nine capabilities the daemon defines (vector `chef_config_access` ca-009 to ca-017).
  - The parent tests on the boot-time workflow override: `turbollm/src/media/test/jobs-lifecycle.test.ts` (two `MGEN-C-013.4` tests) and `turbollm/src/chat/media/test/api-details.test.ts` (`MGCH-C-038.2`), both booted with `workflows: [...]`.
  - The shipped workflow manifest data `turbollm/src/media/workflows/manifest/default-workflows.json` names a checkpoint file; `src/media/backend/comfyui/comfyui-graph.ts` builds the built-in graph with `v1-5-pruned-emaonly.safetensors`.
  - The web tests of the Workflows section and the Downloads panel (`web/src/screens/SettingsScreen.media-generation.test.tsx`, `web/src/screens/models/DownloadsPanel.test.tsx`) fake the daemon by request path and answer `/api/v1/settings`; no web source reads `/api/v1/auth/whoami` (the only `whoami` in `web/src/lib/api.ts` is the Hugging Face token check).
- Revision 14 additions, checked on the media-generation branch head of the real-app run (`97443040`, the project root's checkout):
  - `turbollm/src/chat/generation-core.ts` `buildEngineRequest`: the reply length is `clampMaxTokens(chat value, modelDefaults.maxTokens)` (`src/config/config.ts`: a non-positive limit is unlimited, a missing chat value falls back to the limit), and `max_tokens` is deleted when neither is set, on every engine. So CHEF-C-096 is a characterisation, and CHEF-C-097.1 to CHEF-C-097.5 fail on the base commit (no length is sent, and an `mlx` server ends at its default). `src/engines/compat.ts` `shapeForEngine` moves the length to the key each engine reads (`max_completion_tokens` for `litert-lm`, `max_tokens` for every other kind), which CHEF-C-097.7 reuses. The engine kinds `mlx`, `rapid-mlx` and `mlx-vlm` are distinct (`src/engines/catalog.ts`); the run's model was "Qwen3 1.7B 4bit MLX" (`dexter-reports/media-generation/integration/97443040/real-app/step1.log`).
  - The extra pass (BUG-001, `generation-core.ts` lines 1053 to 1155) runs when `needsExtraPass(fullContent)` (`src/chat/think-utils.ts`: content with `<think>` blocks removed, trimmed, is empty) and nothing stopped the turn; routines (`src/routines/chat-runner.ts`) and the extension path (`src/ext/generation.ts`) turn it off. It overwrites `finalUsage`, `finalTimings` and the prompt-progress figures, from which the stats are built after it, so CHEF-C-099.1, CHEF-C-099.2 and CHEF-C-099.4 fail on the base commit; `totalMs` runs from the request start (CHEF-C-099.5). The real-app daemon log shows the extra pass ran (`daemon-log-new-lines.txt` line 12).
  - `turbollm/web/src/screens/chat/MessageBubble.tsx`: a finished reply with no words and no error renders the reasoning disclosure, the tool calls and an empty reply area with no `chat.reply.text`, then the figures row (`StatsRow`, `<p>+<g> tokens`); no stored field tells an empty reply from a stopped one except `stats.aborted`. So CHEF-C-098.1, CHEF-C-098.2 and CHEF-C-098.4 fail on the base commit, and CHEF-C-098.6 and CHEF-C-098.7 are characterisations.
  - The context window the request uses is the turn's `upstream.ctxMax` (`src/chat/chat-upstream.ts`), the same value stored as the reply's `ctxMax` and shown by the context meter.
- Revision 18 additions, checked on the media-generation branch head at the project root (`4f3c7ece`, which merges the revision 15 work):
  - History (CHEF-C-001.3 to CHEF-C-001.6, CHEF-C-002.5, CHEF-C-002.6): HEAD reaches the chat-engine-fixes commits through the second parent of merges; each pre-rewrite chef commit has a rewritten copy (for example `d3868b62` at the tip of `dexter/chat-engine-fixes-web-typescript` and `2455a430` reachable from HEAD share tree `2e74743b`, author date and message; `dexter/media-generation-nsfw-blur-web-typescript` `db0ab087` and `bf0f68dc` share tree `dc2fa347`), and exactly one such copy is reachable from HEAD for each ref, so CHEF-C-001.6 can pass and fails for a first-parent-only walk. The CHEF-C-107 completion commit (`58a5f3c1`) comes after the CHEF-C-109 change (`922c153d`), the case CHEF-C-001.4 names. Existing test files altered by chef commits reachable from HEAD include `src/chat/chat-routes.persist.test.ts` (CHEF-C-099.1), `src/media/test/jobs-lifecycle.test.ts` and `src/chat/media/test/api-details.test.ts` (moved to the manifest seam), and also `src/tools/turn-tool.test.ts`, `src/ext/generation.loop.test.ts`, `src/chat/parser.test.ts`, `src/chat/generation-core.test.ts`, `src/media/test/boot-seam.test.ts` and `web/src/test/mgch-chat-app.tsx`, so CHEF-C-002.6 judges each of these by the change notes and can fail.
  - `turbollm/src/chat/reply-length.ts` `contextReplyLength` is `max(window - estimate, 2048)` with no ceiling, and `src/engines/catalog.ts` marks `mlx` and `mlx-vlm` (`shortDefaultReplyLength`) and not `rapid-mlx` or `llama-server`; so CHEF-C-097.8, CHEF-C-097.12 and CHEF-C-097.13 fail on today's build (it asks for 40960 minus the estimate) and CHEF-C-097.9 to CHEF-C-097.11 pass only with a prompt estimated above 4096 (12288 minus 8192), which the methods supply. `src/ext/context-limit.ts` `estimateRequestTokens` counts text parts only, so an attached image adds nothing to the estimate (CHEF-C-097.13).
  - `turbollm/src/chat/chat-upstream.ts` `callChatUpstream`: with the request log on (`requestLog.enabled`, default true in `src/config/config.ts`) the engine body is split with `tee()`, the turn reads one branch and `drainOpenAiSseForLog` reads the other to its end; the turn's Stop cancels only its own branch, so the engine connection stays open and the log entry stays in progress until the engine ends (CHEF-C-094.1 and CHEF-C-094.7 fail on today's build). With the log off the turn's signal reaches the fetch itself. The fetch is given the turn's signal before any header arrives (CHEF-C-094.3). The log entries are read through `GET /api/v1/requests` (`src/api/diagnostics-routes.ts`); an entry in progress has a null status.
  - `turbollm/web/src/screens/chat/chef-strings.ts` holds the revision 15 wording of `chef.reply.empty` (with "Max response tokens in Settings" and "(Assumption: wording)"), so CHEF-C-098.11 fails on today's build.
  - `turbollm/src/chat/chat-compaction.ts` `buildEngineMessages`: with preserve-thinking on, a past reply with non-blank reasoning is sent as `<think>\n{reasoning}\n</think>\n\n{content}` (or as `reasoning_content` for an engine that takes a reasoning field); `src/chat/db.ts` creates a chat with preserve-thinking on unless the body says otherwise (CHEF-C-098.13).
  - `turbollm/src/chat/generation-core.ts`: the extra pass keeps the last round's figures (CHEF-C-116 at revision 15) even when that round reported none, so CHEF-C-099.7 and CHEF-C-099.8 fail on today's build (0+0 tokens, context 0).
- Test IDs: every ID in `test-ids.json` exists in the web UI on the base commit (`chat.composer.*`, `chat.reply.*`, `chat.tool_call.failed` and `chat.message.*` in `screens/`, `mgch.*` in `media/chat/`, `mgwf.*` in `media/workflows/`, `downloads.*` in `screens/models/DownloadsPanel.tsx`, `mgen.status.*` in `media/`). Toasts have no test ID; they are read from the live region log.

## Methods

### inspect:chef-characterisation-commits
**Criteria:** CHEF-C-001.2, CHEF-C-001.3, CHEF-C-001.4, CHEF-C-001.5, CHEF-C-001.6 (CHEF-C-001.1 is retired and not checked)
**Preconditions:** the branch as handed over; the history inspector; the repository inspector's suite runs at a chosen commit.
**Procedure:** walk every commit reachable from HEAD through every parent. Read the two pre-rewrite refs (`dexter/chat-engine-fixes-web-typescript` and the nsfw-blur branch of the web target) as their rewritten copies. For each change of CHEF-C-100's list (RP-56, RP-54, RP-38 with RP-36, chat RP-33, RP-34, RP-32, RP-35 as telemetry, skills and distiller, workflows RP-33, RP-34, RP-35, RP-46, the CHEF-PLAN-SB-4 fix of CHEF-C-113 after RP-32 and the CHEF-PLAN-SB-1 fix of CHEF-C-112 after RP-34), list its change commits and order them by commit ancestry (author date only to break a tie between commits neither of which is an ancestor of the other); take its first change commit, and the test-only commits naming it that are ancestors of that first change commit. Run each such test-only commit's new tests at its parent. For each later revision (revision 15: CHEF-C-114, CHEF-C-115, CHEF-C-116; revision 18: CHEF-C-114, CHEF-C-115, CHEF-C-116, CHEF-C-117), find that revision's test-only commit naming each change and that change's commit, and run the test-only commit's new tests at its parent, splitting them into characterisation tests (a test file or title marked characterisation, or a test of a criterion marked Characterisation or "as today") and fix tests (the rest). Then list every line of a test that a change commit alters, and read the change's notes.
**Observed:** every change of CHEF-C-100's list has at least one change commit reachable from HEAD, and before its first change commit at least one test-only commit naming it whose new tests all pass at that test-only commit's parent (CHEF-C-001.3). The first change commits come in CHEF-C-100's order, each a descendant of the one before; a later change commit of a change already begun (the CHEF-C-107 completion commit after the CHEF-C-109 change) is grouped with its change and does not count as out of order (CHEF-C-001.4). Each later revision's change has a change commit reachable from HEAD that descends from a test-only commit of the same revision naming it; at that test-only commit's parent its fix tests fail and its characterisation tests pass (CHEF-C-001.5); the revision 18 changes may come in any order among themselves. Each pre-rewrite ref resolves to exactly one commit reachable from HEAD with the same tree, author date and message, and the history checks use that copy wherever they would use the ref (CHEF-C-001.6). Every characterisation test a change alters is listed in that change's notes with a CHEF fix criterion ID, and the altered assertion is the outcome that criterion names (CHEF-C-001.2). Negative controls: a walk of the first-parent line alone finds no chef change commit and fails CHEF-C-001.3; a ref matched by tree alone, or a second copy with the same tree, author date and message, fails CHEF-C-001.6; swapping the first change commits of two listed changes fails CHEF-C-001.4, while a further CHEF-C-107 commit after CHEF-C-109 does not; a commit that also changes non-test source is not test-only; a test that passes only with its change applied does not count as characterisation.

### inspect:chef-suites-and-branch
**Criteria:** CHEF-C-002.3, CHEF-C-002.5, CHEF-C-002.6 (CHEF-C-002.1 is retired and not checked)
**Preconditions:** the history inspector and the repository inspector at the branch head; the base of the latest revision's work: the parent of the first test-only commit of the latest revision (revision 18).
**Procedure:** run the daemon and web test suites at the final commit and at that base, recording every test's result by file and title. Walk every commit reachable from HEAD through every parent; keep the chat-engine-fixes commits that are not merges, and, of merge commits, only a merge whose message names chat-engine-fixes, for its own conflict-resolution changes (a merge's combined diff); merges of other features and the commits they bring are not counted. For each kept commit, list every test file it modifies, deletes or renames that existed at its parent, with the lines it changes or removes, and read the change notes and the commit message. List the branch's ancestry and the main branch's.
**Observed:** every CHEF test (a test whose file or title names a CHEF ID or chat-engine-fixes) passes at the final commit, and every other test that fails at the final commit also fails at the base of the latest revision's work, where a test missing at the base counts as failing there only if it is a CHEF test (CHEF-C-002.5). No kept commit alters or removes an existing test file other than: a characterisation test its change notes list with a CHEF fix criterion ID (CHEF-C-001.2, among them `chat-routes.persist.test.ts` for CHEF-C-099.1); the two parent tests moved to the manifest seam (those of MGEN-C-013.4 and MGCH-C-038.2, judged by inspect:chef-moved-parent-tests); a test file a chat-engine-fixes commit added (the feature's own); and a test replaced by an owner's revise whose commit message names the retired and the new criterion IDs (CHEF-C-070.2 by CHEF-C-070.4); test support changed for the credential read is judged by inspect:chef-web-fake-daemons (CHEF-C-002.6). The branch descends from the nsfw-blur branch of the web target (read as its rewritten copy) and no commit of it is reachable from main (CHEF-C-002.3). Negative controls: a test that passes at the base and fails at the final commit fails CHEF-C-002.5 even when the whole suite already had failures; a test removed from an existing test file of another feature, with no change note naming a CHEF fix criterion, fails CHEF-C-002.6; a test file changed only by a merge of another feature into the branch does not count.

### inspect:chef-web-fake-daemons
**Criteria:** CHEF-C-002.4
**Preconditions:** the repository inspector at the base commit, at RP-46's test-only commit and at the final commit.
**Procedure:** diff every web test file between the base and the final commit. For each changed file, split the changes into fake daemon request handlers (code answering a request path) and everything else. Run the Workflows section tests and the Downloads panel tests at RP-46's test-only commit and at the final commit.
**Observed:** every fake daemon that answers web requests answers `GET /api/v1/auth/whoami` for the credential its tests use with `{capabilities: [...]}` (the full list for the host's own page, the grant for a remote token), added in RP-46's test-only commit, and that commit changes no test assertion (CHEF-C-109). In the Workflows section and Downloads panel test files every assertion line and every write action step (import, edit, delete, choose active, model download, remove, row actions) of the base is present byte-equal at the final commit; only fake daemon handlers changed (CHEF-C-002.4). Negative control: a test whose assertion was changed to expect a read-only page, or whose write action step was removed, fails this check. With the whoami handler removed from a fake daemon, the tests of that file that press a write action fail at the final commit (the handler is needed, so it is not dead support).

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

### contract:chef-media-refusal-status
**Criteria:** CHEF-C-011.9
**Preconditions:** base and final builds; link-pair with forwarding device F, whose media host H is reachable, and a chat C5 on F; chat client as owner on F; net-capture on F's link.
**Steps:**
```yaml
- link: {cut: proxy}
- waitForEvent: {subscriber: F, name: mgen.availability, state: forward_unreachable}
- api: {call: send, daemon: F, as: owner, conversation: C5, body: {content: "/image a fox", requestKey: u1}, save: unreachable}
- api: {call: send, daemon: F, as: owner, conversation: C5, body: {content: "a fox", output: image, requestKey: u2}, save: unreachable_output}
- link: {restore: proxy}
- api: {call: send, daemon: F, as: owner, conversation: C5, body: {content: "/image ", requestKey: u3}, save: in_table}
```
**Observed:** `unreachable` and `unreachable_output` answer 503 on both builds (CHEF-C-011.9, as today); on the final build each `error` holds `code` and `category` both `forward_unreachable`, `message` equal to `reason` and to `${string:mgen.error.forward_unreachable}` with H's name, `reason_key` `mgen.error.forward_unreachable`, and `machine` naming H, exactly vector `chef_refusal_body` rb-011 with its status. `in_table` answers 400 on both builds (rb-015), so a category in the table keeps its own status. C5 gains no message from any of them. Vectors rb-011 to rb-015 fix the status table for categories in and out of it.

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

### flow:chef-retry-follow-handled
**Criteria:** CHEF-C-012.1, CHEF-C-012.2, CHEF-C-012.3
**Preconditions:** final build (base for the negative control); chat client as owner; comfy-stub holding renders until released; a finished forced reply in C1 with one generation part P1, and the same in chats C6 and C7 (parts P6, P7); the unhandled rejection probe; the log probe; fault injection on the part settle write.
**Steps:**
```yaml
- inject: {at: part_settle_write, part: P1, throw: {error: "injected settle failure"}}
- api: {call: part_retry, as: owner, conversation: C1, part: P1, save: retry_one}
- stub: {comfy: {release: $retry_one.jobId}}
- waitForEvent: {job: $retry_one.jobId, end: true}
- wait: {ms: 500}
- api: {call: part_retry, as: owner, conversation: C6, part: P6, save: retry_stop}
- daemon: {stop: real_stop, save: stopped}
- daemon: {start: true}
- api: {call: part_retry, as: owner, conversation: C7, part: P7, save: retry_delete}
- api: {call: delete_conversation, as: owner, conversation: C7}
- stub: {comfy: {release: $retry_delete.jobId}}
- waitForEvent: {job: $retry_delete.jobId, end: true}
- wait: {ms: 500}
```
**Observed:** `retry_one` answers the job ID and state as without the fault; when its job ends the daemon log gets exactly one line naming the conversation, message, part P1 and the job ID with the error's stack and "injected settle failure", and the unhandled rejection probe records nothing (CHEF-C-012.1). `stopped` completes within the daemon's normal stop time with the Retried job still running, and the probe records nothing through the stop (CHEF-C-012.2). After C7 is deleted and its job ends, the probe records nothing (CHEF-C-012.3). Vectors `chef_failure_outcome` fo-027 to fo-029. Negative control: the base build records an unhandled rejection for the first step.

### flow:chef-retry-characterisation
**Criteria:** CHEF-C-012.4
**Preconditions:** base and final builds; chat client as owner; comfy-stub rendering 5 steps at 100 ms; a forced reply in C1 whose generation part P failed `backend_failed`; tab B1 on C1.
**Steps:**
```yaml
- api: {call: part_retry, as: owner, conversation: C1, part: P, save: retry}
- waitForEvent: {job: $retry.jobId, end: true}
- api: {call: conversation_read, as: owner, conversation: C1, save: after}
- ui: {press: {id: mgch.card.retry}}
```
**Observed:** `retry` answers 200 with exactly the keys `jobId` and `state`, the state `queued` or `running` as on the base build; when the job ends, P in `after` names the new job, holds the job's end state `done` and the job's media items, with no refusal (CHEF-C-012.4, MGCH-C-034). The page's card shows the result as on the base build. The answers, the stored part and the card are equal between the base and final builds, apart from IDs.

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
**Criteria:** CHEF-C-030.7, CHEF-C-030.4, CHEF-C-030.5
**Preconditions:** the repository inspector; the parser module of the base commit and of the final commit loaded side by side in one test process; the parser's fixture set (every model output string in the base commit's parser tests and the `chef_reply_hold` vector inputs, joined).
**Procedure:** feed each output to both parsers whole, one character per chunk and in chunks of 7, then end the stream; join each parser's reasoning and content. Classify each output: it must keep its content when it has no channel closer, or when its first channel closer after the channel opener is followed directly by the whole final marker or by nothing (the vector reference's `content_must_equal`).
**Observed:** for every output and split the joined reasoning of the final parser equals the base parser's; for every output that must keep its content, the joined content equals the base's too (CHEF-C-030.7), including outputs with a `<think>` after the opening window (CHEF-C-030.4) and outputs ending mid-tag (CHEF-C-030.5). The classification of each output equals the reference's, and the exempt outputs are exactly those whose closer is followed by something other than the whole marker (rh-020 to rh-030, rh-035, rh-036); their content is judged by inspect:chef-parser-after-closer, not here. Vector cases rh-032 to rh-036 fix both sides: rh-032 to rh-034 must and do equal the base, rh-035 and rh-036 differ in content only. A difference names the output, split and both results. Negative control: the base parser with its after-closer phase replaced by the reference's new one passes; a final parser that also changes a `<think>` reply's content fails.

### inspect:chef-parser-hold-from-tags
**Criteria:** CHEF-C-031.4, CHEF-C-031.1, CHEF-C-031.3, CHEF-C-030.1, CHEF-C-030.2, CHEF-C-030.3
**Preconditions:** the repository inspector at the base and final commits; the parser built with its own tag list, and once with its tag list plus one extra 40-character opener (vector rh-013's tags), the only change.
**Procedure:** read the parser source for hold lengths; feed the vector `chef_reply_hold` inputs to the parser read by read and compare each read's releases.
**Observed:** no hold or window length is written as a number; each is computed from the tag list of its phase (CHEF-C-103). Every read releases exactly the vector's `reads` and `end` (rh-001 to rh-018); `<think>a</think>b` one character per chunk gives reasoning "a" and content "b" on both commits (rh-001, CHEF-C-030.1); the channel opener, closer and final marker one character per chunk give reasoning "R" and content "F" on both commits (rh-002, CHEF-C-030.2); `Hi <think>a</think>b` in one chunk gives content "Hi ", reasoning "a" and content "b" on both commits (rh-003, CHEF-C-030.3); with the extra opener split at character 35 the opener is recognised (CHEF-C-031.4). Negative control: the base parser releases nothing for rh-010 (`Hello`) and rh-012 (`abc`) in that read.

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

### inspect:chef-parser-after-closer
**Criteria:** CHEF-C-032.1, CHEF-C-032.2, CHEF-C-032.3, CHEF-C-032.4, CHEF-C-032.5, CHEF-C-032.6, CHEF-C-032.7
**Preconditions:** the repository inspector at the final commit (and the base for the negative control); the parser built with its own tag list.
**Procedure:** feed each `chef_reply_hold` case rh-019 to rh-031 to the parser in its chunks (or its `text` split as given), read by read, then end the stream; record each read's releases, the end's releases and the joined reasoning and content. Read the parser source for the after-closer hold.
**Observed:** every read and the end release exactly the vector's `reads` and `end`, and the joined text equals its `reasoning` and `content`: two chunks give reasoning "R" and content "Hello there" (rh-019, CHEF-C-032.1); a newline then the marker split as `<|start|>assi` and `stant<|channel|>final<|message|>F` give content "F", the middle read releasing nothing (rh-020, CHEF-C-032.2); the same output whole, per character and in chunks of 7 gives content "F" each time (rh-021 to rh-023, CHEF-C-032.3); text before the marker in one chunk gives "Note F" (rh-024, CHEF-C-032.4); a chunk `Hello` after the closer is released by its own read (rh-025, CHEF-C-032.5); `Hi <|sta` releases "Hi " in its read and `<|sta` at the end (rh-026, CHEF-C-032.6). No content of rh-019 to rh-026 holds `<|start|>`, `<|channel|>` or `<|message|>` (CHEF-C-032.7). Boundaries: whitespace directly after the closer is dropped across chunks and nowhere else (rh-027 to rh-029); a held marker start that does not become the marker is released as content (rh-030); a second marker after the first is content (rh-031). The hold after the closer is computed from the final marker, with no length written as a number (CHEF-C-112). Negative control: the base parser gives no content for rh-019 and rh-025, `stant<|channel|>final<|message|>F` for rh-020 and "F" for rh-024.

### flow:chef-channel-reply-after-closer
**Criteria:** CHEF-C-032.1, CHEF-C-032.4, CHEF-C-032.5, CHEF-C-032.7
**Preconditions:** final and base builds; model-script scripted `[{text: "<|channel|>analysis<|message|>R<|end|>"}, {text: "Hello", hold: true}, {text: " there"}]`; a second script `[{text: "<|channel|>analysis<|message|>R<|end|>Note <|start|>assistant<|channel|>final<|message|>F"}]`; tab B1 on C1; the chat client reading the turn stream.
**Steps:**
```yaml
- ui: {type: "hello", into: {id: chat.composer.input}}
- ui: {press: {id: chat.composer.send}}
- assertText: {id: chat.reply.text, text: "Hello", whileHeld: true}
- stub: {release: model_script}
- assertText: {id: chat.reply.text, text: "Hello there"}
- ui: {type: "again", into: {id: chat.composer.input}}
- ui: {press: {id: chat.composer.send}}
- assertText: {id: chat.reply.text, last: true, text: "Note F"}
```
**Observed:** while model-script holds after `Hello`, the reply shows "Hello" (CHEF-C-032.5), then "Hello there" with reasoning "R" (CHEF-C-032.1); the second reply shows "Note F" (CHEF-C-032.4). The turn stream's content deltas and the stored reply text equal the shown text, and neither the page nor the stored text holds `<|start|>`, `<|channel|>` or `<|message|>` (CHEF-C-032.7). After a reload of B1 both replies show the same text. The base build shows an empty reply and "F" at the same points.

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

### inspect:chef-worker-ingest-unchanged
**Criteria:** CHEF-C-040.4
**Preconditions:** the repository inspector at the base and final commits; the ingest logic the worker runs (`handleIngest` of the daemon tree's telemetry ingest module) loaded from each commit with test dependencies whose `store`, `forward` and `quarantine` can each be made to throw an error object or a plain value; a console capture.
**Procedure:** diff the worker's source folder and the ingest module between the base and the final commit. For each commit, post a valid batch holding one event that is quarantined, with each of store, forward and quarantine made to fail in turn, then all three together, and once with none failing; record each answer's status and body and the console lines.
**Observed:** the worker's source and the ingest module are byte-equal between the commits (CHEF-C-040.4: the ingest's source is unchanged by this feature). Every answer of the final commit equals the base commit's (202 with an empty body in each case on the base), and the console lines are equal (no new logging). Vectors `chef_failure_outcome` fo-023 to fo-026. Negative control: an ingest whose failing store answers 500 fails this check.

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
**Criteria:** CHEF-C-044.1, CHEF-C-044.2, CHEF-C-044.3, CHEF-C-044.4
**Preconditions:** base and final builds; folder fixture with three skill text files, one unreadable; skill library fixture; model-script answering a valid skill for each file; skill driver; log probe. The skill library is emptied of user skills between steps.
**Steps:**
```yaml
- api: {call: learn_folder, folder: $folder_fixture, save: partial}
- inject: {at: learn_folder_file_read, file: "second.md", throw: {error: "injected file failure"}}
- api: {call: learn_folder, folder: $folder_fixture, save: failed}
- api: {call: learn_folder, folder: $skill_library_fixture, save: library_partial}
- inject: {at: skill_library_file_read, file: "beta/SKILL.md", throw: {error: "injected skill file failure"}}
- api: {call: learn_folder, folder: $skill_library_fixture, save: library_file_failed}
- inject: {at: skill_library_folder_list, folder: "gamma", throw: {value: "injected folder failure"}}
- api: {call: learn_folder, folder: $skill_library_fixture, save: library_folder_failed}
```
**Observed:** `partial` learns skills from the two readable files and ends as on the base build (CHEF-C-044.1); `failed` fails the learn-folder task with a line holding "injected file failure" (CHEF-C-044.2) and the daemon log records it. `library_partial` imports the two readable skills with their names, ends done with the same closing line as on the base build, and does not fall back to distilling (model-script receives no request) (CHEF-C-044.3). `library_file_failed` fails the task with a line holding "injected skill file failure", and `library_folder_failed` with a line holding "injected folder failure", neither ending done nor distilling; the daemon log holds each failure naming the learn-folder task (CHEF-C-044.4). Negative control: the base build ends `library_file_failed` done with the other skills imported. Vectors fo-016 to fo-022.

### contract:chef-held-chat-refusals
**Criteria:** CHEF-C-050.1, CHEF-C-050.2, CHEF-C-050.3
**Preconditions:** base and final builds; chat client; model-script holding its first chunk; a chat C2 with enough history for manual compaction, its compaction held by a slow chat model load; storage probe on the attachment store; the existing attachment janitor run on demand with its age limit passed by the test clock.
**Steps:**
```yaml
- api: {call: send, as: owner, conversation: C1, body: {content: "first"}, keepOpen: true}
- api: {call: send, as: owner, conversation: C1, body: {content: "second"}, save: during_reply}
- api: {call: continue, as: owner, conversation: C1, body: {regenerate: true}, save: regenerate_during_reply}
- api: {call: compact, as: owner, conversation: C2, keepOpen: true}
- api: {call: send, as: owner, conversation: C2, body: {content: "third"}, save: during_compaction}
- api: {call: send, as: owner, conversation: C1, body: {content: "with a picture", images: [img1]}, save: image_during_reply}
- run: {attachment_janitor: once, clock_advanced_past_age_limit: true}
```
**Observed:** `during_reply` and `regenerate_during_reply` answer 409 `generation_in_flight`, and C1 gains no message (message count before and after, CHEF-C-050.1); `during_compaction` answers 409 `compaction_in_progress` and C2 gains no message (CHEF-C-050.2). `image_during_reply` answers 409 `generation_in_flight`, C1 gains no message, and the storage probe shows the image file it wrote still present after the answer, as on the base build; after the janitor run that file is gone (CHEF-C-050.3). No other check of this feature expects the attachment store unchanged after this busy refusal. Equal to the base build. Vectors `chef_claims` cl-001 and cl-002.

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
**Preconditions:** final build; chat client; comfy-stub holding renders; the queue filled to `value:mgen.queue.max_jobs` so the first send of key r3 is refused `queue_full` at intake, with one filler job cancelled as soon as `s1`'s refusal is answered so a later send can be accepted (on a desktop the intake does not refuse an unreachable engine, see Feasibility).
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

### flow:chef-forced-regenerate-holds-chat
**Criteria:** CHEF-C-054.1, CHEF-C-054.2, CHEF-C-054.3, CHEF-C-054.4, CHEF-C-054.5
**Preconditions:** base and final builds; chat client as owner; comfy-stub holding renders until released; in C8 a finished forced reply to `/image a red fox` (its last message); fault injection `delay_intake_ms` 300 for the next intake only; model-script answering "ok." and able to hold its first chunk; tab B1 on C8 for the page step.
**Steps:**
```yaml
- inject: {at: parent_intake, delay_ms: 300, times: 1}
- parallel:
    - api: {call: continue, as: owner, conversation: C8, body: {regenerate: true}, save: regen}
    - api: {call: send, as: owner, conversation: C8, body: {content: "hello"}, startAfterMs: 50, save: text}
- api: {call: conversation_read, as: owner, conversation: C8, save: shown}
- api: {call: send, as: owner, conversation: C8, body: {content: "while the job runs"}, save: during_job}
- api: {call: fill_queue, as: owner, jobs: "value:mgen.queue.max_jobs"}
- api: {call: continue, as: owner, conversation: C8, body: {regenerate: true}, save: refused_regen}
- api: {call: send, as: owner, conversation: C8, body: {content: "right after"}, save: after_refusal}
- api: {call: continue, as: owner, conversation: C8, body: {edit: {messageId: $shown.question_of_last_reply, content: "/image a grey wolf"}}, save: refused_edit}
- api: {call: send, as: owner, conversation: C8, body: {content: "right after the edit"}, save: after_edit_refusal}
- api: {call: send, as: owner, conversation: C8, body: {content: "hold the chat"}, keepOpen: true}
- api: {call: continue, as: owner, conversation: C8, body: {regenerate: true}, save: regen_while_streaming}
- api: {call: regenerate_route, as: owner, conversation: C8, save: deactivate_held}
- stub: {release: model_script}
- api: {call: regenerate_route, as: owner, conversation: C8, save: deactivate_idle}
```
**Observed:** of `regen` and `text`, started together while the intake is delayed, one is accepted and the other answers 409 `generation_in_flight`; C8's shown branch holds exactly one reply to the question (one forced reply or one text reply, never both) (CHEF-C-054.1). Repeated 20 times on the final build; on the base build the same steps can end with both accepted. When `text` was the one accepted, a forced Regenerate is sent once its reply ends, so the next step always starts with a forced reply whose job is rendering. `during_job`, sent after the forced reply's run started while its job is still rendering, is accepted and gets its reply (CHEF-C-054.2). `refused_regen` and `refused_edit` are refused `queue_full` and `after_refusal` and `after_edit_refusal` are each accepted, not 409 (CHEF-C-054.3). `regen_while_streaming` answers 409 `generation_in_flight` with the base build's message (CHEF-C-054.4). `deactivate_held` answers the base build's 409 body and deactivates nothing; `deactivate_idle` answers `{ok: true}` and deactivates the last reply, both equal to the base build, and neither takes the slot: a send right after each is answered as on the base build (CHEF-C-054.5). In B1, the page's Regenerate of the forced reply pressed while a reply streams toasts the same `generation_in_flight` text on both builds. Vectors `chef_claims` cl-011 to cl-017.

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
**Criteria:** CHEF-C-070.1, CHEF-C-070.4
**Preconditions:** base and final builds; a manifest workflow `no-negative` version 1 for text to image that leaves negative prompt unmapped, given through the workflows manifest seam and made active; comfy-stub; chat client; tab B1.
**Steps:**
```yaml
- api: {call: send, as: owner, conversation: C1, body: {content: "/image a fox", negative_prompt: "blur", requestKey: n1}, save: forced}
- waitForEvent: {job: $forced.job, end: true}
- api: {call: job_status, job: $forced.job, save: record}
- api: {call: part_details, conversation: C1, message: $forced.reply, part: $forced.part, save: details}
- ui: {press: {id: mgch.result.details}}
- assertVisible: {id: mgch.result.details_panel}
```
**Observed:** the job ends `done`; its record lists `negative_prompt` as ignored and names workflow `no-negative` and version 1 (CHEF-C-070.1). `details` is the MGCH-C-038.3 answer `{job, media}`: its `job` equals `record` field for field, lists `negative_prompt` among its ignored fields and names `no-negative` and version 1; the Details panel shows the ignored field `negative_prompt` and the workflow's name and version 1, with no error (CHEF-C-070.4). Negative controls: a `details` answer whose job record lacks the ignored field, or a panel showing a workflow name other than the record's, fails. The job record observation equals the base build's run through the same manifest seam; the Details answer's shape is the one MGCH-C-038.3 sets for the base this work starts from.

### inspect:chef-moved-parent-tests
**Criteria:** CHEF-C-070.5
**Preconditions:** the repository inspector at the base commit, at the commit of CHEF-C-107's move and at the final commit; the base commit holds the parent's MGCH-C-038.3 change (the Details read answers `{job, media}`).
**Procedure:** take the base tests of MGEN-C-013.4 (the two in the media job lifecycle tests) and of MGCH-C-038.2 (the Details route test). Find each at the move commit and at the final commit by its test name. Split each test's lines into assertion lines (every line that asserts: assertion calls and the expected values they name) and fixture lines (boot options, the workflow fixture and its readiness on the engine stub). Mark as Details assertion lines those assertion lines of the MGCH-C-038.2 test that read the Details answer and that differ between the parent's commit before MGCH-C-038.3 and the base (the lines MGCH-C-038.3 changed). Run each moved test at the move commit with the boot-time workflow option already unusable.
**Observed:** for each of the three tests (two of MGEN-C-013.4, one of MGCH-C-038.2) every base assertion line other than a Details assertion line is present byte-equal and in order, and no assertion line was added or removed; each Details assertion line reads the answer's `job` or `media` record (MGCH-C-038.3), not a flattened list, and asserts the workflow name and version and `negative_prompt` among the ignored fields from the `job` record; only fixture lines changed otherwise, from the boot-time workflow list to a manifest workflow given through the workflows manifest seam with its own ID, name and version, made ready on the engine stub (CHEF-C-070.5, CHEF-C-107). Each passes at the move commit and at the final commit and names that manifest workflow's name and version in what it asserts. Negative controls: a moved test whose expected workflow name or ignored field list was edited, a Details assertion line that reads a flattened summary, an assertion line outside the Details lines that differs from the base, or a test that still boots with the workflow list, fails.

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
**Procedure:** read the media boot options type; search the daemon program code (source files of the daemon's language, tests excluded) for a graph built in code and for checkpoint file names (`.safetensors`, `.ckpt`); search for the field-list resolution of the old override. The shipped workflow manifest data (`src/media/workflows/manifest/default-workflows.json`) and any other data file are not searched, since they name their checkpoints as data (CHEF-C-107).
**Observed:** the media boot options offer no workflow list; no daemon program code builds a graph naming a fixed checkpoint file or holds a checkpoint file name; the field-list resolution is gone (CHEF-C-071.2). The shipped manifest data still names its checkpoint and is not a finding. The base commit fails (`comfyui-graph.ts`, `MediaBootOptions.workflows`).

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

### flow:chef-availability-late-answer
**Criteria:** CHEF-C-082.1, CHEF-C-082.2
**Preconditions:** final build (base for the negative control); comfy-stub stopped, scripted to hold the answer of the next health request for 2 seconds; subscriber S1 recording to the event log; contract client.
**Steps:**
```yaml
- subscribe: {as: owner, save: S1}
- api: {call: status_read, as: owner, noWait: true, save: early_status}
- stub: {comfy: start}
- api: {call: availability_read, as: owner, save: availability}
- waitFor: {request: $early_status, answered: true}
- wait: {ms: 500}
- api: {call: status_read, as: owner, save: after}
```
**Observed:** `availability` answers `ready`; S1 receives `mgen.availability` `ready` and no `unreachable` event after it, including when the held health answer (`unreachable`, from before the start) arrives (CHEF-C-082.1); `after` answers `ready` (CHEF-C-082.2). The event log and comfy-stub's request log show the held request started before the availability read's. Repeated 10 times. Negative control: on the base build the late answer can publish `unreachable` after `ready`. Vectors `chef_availability_owner` ao-008 to ao-012.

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
**Criteria:** CHEF-C-090.1, CHEF-C-090.2, CHEF-C-090.3, CHEF-C-090.4, CHEF-C-090.5, CHEF-C-090.6, CHEF-C-090.7, CHEF-C-090.8
**Preconditions:** final build; the host's own page credential (local browser); remote access on through the ingress with a remote-access token granted `config:read` only, one granted `models:use` only and one revoked; a remote caller with no credential; an identity login of remote access (the remote access identity header the ingress sets, as the parent's remote tests send it); LAN access on with a stored API key carrying no capability grant, used from a LAN address; then LAN access switched to open (no key required) and a LAN peer with no key.
**Steps:**
```yaml
- api: {call: whoami, as: host_page, save: host}
- api: {call: whoami, as: remote_config_read, save: reader}
- api: {call: whoami, as: remote_no_credential, save: anonymous}
- api: {call: whoami, as: remote_revoked, save: revoked}
- api: {call: settings_read, as: remote_no_credential, save: settings_anonymous}
- api: {call: whoami, as: remote_identity_login, save: identity}
- api: {call: whoami, as: lan_key_without_grant, save: lan_key}
- api: {call: settings_read, as: remote_models_use, save: models_use_settings}
- api: {call: whoami, as: remote_models_use, save: models_use}
- settings: {lan_access: open}
- api: {call: whoami, as: open_lan_peer, save: open_lan}
```
**Observed:** `host` answers `{capabilities: [...]}` holding `config:write` (CHEF-C-090.1); `reader` holds `config:read` and not `config:write` (CHEF-C-090.2); `anonymous` and `revoked` are refused with the status and body `settings_anonymous` gets on another `/api/v1/` route (CHEF-C-090.3). `identity` (CHEF-C-090.5), `lan_key` (CHEF-C-090.6) and `open_lan` (CHEF-C-090.7) each answer 200 with exactly every capability the daemon defines (its full capability set read from the daemon's capability definitions, nine on the base commit). `models_use_settings` is refused for a missing capability while `models_use` answers 200 with `{capabilities: ["models:use"]}`, not a capability refusal (CHEF-C-090.8). No answer holds a token, key, key prefix, hash, app secret or any value of the daemon's key store: every answer's keys are only `capabilities`, and every list entry is a capability name the daemon's capability check knows (CHEF-C-090.4). Each list equals the capabilities the daemon's own check grants that caller. Vectors `chef_config_access` ca-008 to ca-017.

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

### inspect:chef-short-default-kinds
**Criteria:** CHEF-C-097.6, CHEF-C-097.7
**Preconditions:** the repository inspector at the base commit and at the final commit.
**Procedure:** read the daemon's engine table and list the engine kinds it marks short-default. List every caller of the chat turn loop and of the request builder, and every other daemon path that sends a chat request to a local engine (titles, compaction, memory, skills, the distiller, the reviewer, routine runs, the extension generation path, the OpenAI-compatible and Anthropic-compatible routes, coding sessions). Diff each of those paths between the base and the final commit. Read the function that computes the context length.
**Observed:** the table marks exactly `mlx` and `mlx-vlm`, the text and vision engines of the Apple-silicon machine-learning framework the owner named at revision 18, and no other kind (not `rapid-mlx`, not `llama-server`) (CHEF-C-114). The context length is computed in one place, from the context window minus the prompt estimate, raised to `value:chef.reply.min_tokens` and then lowered to `value:chef.reply.max_tokens`, both read as named values, and an explicit max tokens is never passed through it (CHEF-C-114, CHEF-C-096.5). The context rule is reached only from the chat conversation turn's request building (send, continue, regenerate, edit, Research rounds and the extra pass), and only when the turn's upstream is a local engine, not a linked host; every other path listed builds its request as on the base, with no new reply length code (CHEF-C-097.6). The asked length is put in the request before the engine's existing field mapping (`shapeForEngine` on the base), which stays unchanged, so a marked kind receives it under the key it reads (CHEF-C-097.7). Negative control: a context length computed inside the engine field mapping, or reached from the routine runner or the extension path, fails; a ceiling written as a bare number at the call site fails.

### flow:chef-reply-length-explicit
**Criteria:** CHEF-C-096.1, CHEF-C-096.2, CHEF-C-096.3, CHEF-C-096.4, CHEF-C-096.5
**Preconditions:** base and final builds; engine-kind stub as `mlx` with context window 40960, then as `llama-server` with the same window; chat client; chat C1 with tools allowed and auto-allow on for `web_search`; the stub scripted per send as: round 1 `{call: web_search, args: {query: "fox"}}`, round 2 `{reasoning: 50}` only (so the extra pass runs), extra pass `{text: "Done."}`.
**Steps:**
```yaml
- settings: {modelDefaults.maxTokens: 2048}
- api: {call: send, as: owner, conversation: C1, body: {content: "find a fox"}, save: s1}
- settings: {modelDefaults.maxTokens: 0}
- api: {call: set_sampling, conversation: C1, body: {max_tokens: 1000}}
- api: {call: send, as: owner, conversation: C1, body: {content: "again"}, save: s2}
- settings: {modelDefaults.maxTokens: 800}
- api: {call: send, as: owner, conversation: C1, body: {content: "once more"}, save: s3}
- engine: {stub_kind: llama-server}
- settings: {modelDefaults.maxTokens: 0}
- api: {call: set_sampling, conversation: C1, body: {max_tokens: null}}
- api: {call: send, as: owner, conversation: C1, body: {content: "plain"}, save: s4}
- engine: {stub_kind: llama-server}
- settings: {modelDefaults.maxTokens: 800}
- api: {call: set_sampling, conversation: C1, body: {max_tokens: 1000}}
- api: {call: send, as: owner, conversation: C1, body: {content: "capped"}, save: s5}
- engine: {stub_kind: mlx, context_window: 40960}
- settings: {modelDefaults.maxTokens: 16000}
- api: {call: set_sampling, conversation: C1, body: {max_tokens: null}}
- api: {call: send, as: owner, conversation: C1, body: {content: "long"}, save: s6}
- settings: {modelDefaults.maxTokens: 0}
- api: {call: set_sampling, conversation: C1, body: {max_tokens: 20000}}
- api: {call: send, as: owner, conversation: C1, body: {content: "longer"}, save: s7}
```
**Observed:** on `mlx`, each of the three requests of `s1` (the tool round, the reasoning-only round and the extra pass) asks for 2048 (CHEF-C-096.1, vector `chef_reply_length` rl-001); each request of `s2` asks for 1000 (CHEF-C-096.2, rl-002); each request of `s3` asks for 800 (CHEF-C-096.3, rl-003). On `llama-server`, every request of `s4` names no reply length (CHEF-C-096.4, rl-005) and every request of `s5` asks for 800 (CHEF-C-096.3 on another engine). The recorded bodies of the base build for the same steps are equal, field for field, to the final build's, so all of CHEF-C-096 is a characterisation. Back on `mlx` with a 40960 window, each of the three requests of `s6` asks for 16000 and each request of `s7` asks for 20000, both above `value:chef.reply.max_tokens`, so the ceiling does not cap an explicit max tokens (CHEF-C-096.5, rl-020, rl-021); the base build sends the same lengths. Vectors rl-004, rl-006 and rl-019 fix the clamp's boundaries (a chat value under the cap kept, a chat value of 0 is none and so takes the capped context rule, an explicit value below the minimum still wins). Negative control: a build that applies the ceiling after the clamp asks for 8192 in `s6` and fails.

### flow:chef-reply-length-context
**Criteria:** CHEF-C-097.2, CHEF-C-097.8, CHEF-C-097.9, CHEF-C-097.10, CHEF-C-097.11, CHEF-C-097.12
**Preconditions:** final build (and the base build for the negative control); engine-kind stub as `mlx`; Settings Max response tokens 0; chat C1 with no chat max tokens, tools allowed and auto-allow on for `web_search`; prompt estimate; `$text_estimated_5000`: a user message the prompt estimate puts at about 5000 tokens for its request body, written at test time, so that 12288 minus each request's estimate lies between `value:chef.reply.min_tokens` and `value:chef.reply.max_tokens` (each estimate between 4096 and 10240; the test asserts this of every recorded body before judging it, and a body outside it is a harness error, a failure); `$text_estimated_3000`: likewise about 3000 tokens.
**Steps:**
```yaml
- engine: {stub_kind: mlx, context_window: 40960}
- api: {call: send, as: owner, conversation: C1, body: {content: "hi"}, script: [{text: "Hello"}], save: plain}
- api: {call: send, as: owner, conversation: C1, body: {content: "find a fox"}, script: [[{call: web_search, args: {query: "fox"}}], [{reasoning: 40}], [{text: "Found one."}]], save: tooled}
- api: {call: continue, as: owner, conversation: C1, script: [{text: "More."}], save: continued}
- api: {call: regenerate, as: owner, conversation: C1, script: [{text: "Again."}], save: regenerated}
- api: {call: edit_and_resend, as: owner, conversation: C1, message: $tooled.user, body: {content: "find a red fox"}, script: [{text: "Red."}], save: edited}
- api: {call: send, as: owner, conversation: C2_research, body: {content: "how tall is a fox"}, script: [[{call: web_search, args: {query: "fox height"}}], [{text: "40 cm [confidence: 0.4]"}], [{call: web_search, args: {query: "fox shoulder height"}}], [{text: "35 to 50 cm [confidence: 0.9]"}]], save: research}
- engine: {stub_kind: mlx, context_window: 12288}
- api: {call: send, as: owner, conversation: C4, body: {content: $text_estimated_5000}, script: [{text: "Mid."}], save: mid}
- api: {call: send, as: owner, conversation: C4, body: {content: $text_estimated_5000}, script: [[{call: web_search, args: {query: "fox"}, result_chars: 2000}], [{reasoning: 40}], [{text: "Found one."}]], save: mid_tooled}
- engine: {stub_kind: mlx, context_window: 4096}
- api: {call: send, as: owner, conversation: C3, body: {content: $text_estimated_3000}, script: [{text: "Short."}], save: small}
```
**Observed:** for every recorded request R, asked(R) = `chef_reply_length` with `context_window` the stub's window, which equals the reply's stored `ctxMax` (the context meter's size), and `prompt_estimate` = the prompt estimate of R's body (its messages, plus its tool definitions when it has any). In particular: on the 40960 window `plain`'s request asks for `value:chef.reply.max_tokens` (CHEF-C-097.8, rl-007; today's build asks for 40960 minus its estimate); `tooled`'s second request (the tool result and the tool definitions) and its third, the extra pass (`tool_choice: none`, no tool definitions), each ask for `value:chef.reply.max_tokens` (CHEF-C-097.12, rl-012, rl-013); `continued`, `regenerated`, `edited` and each round of `research` (the confidence loop's second search included) ask for it too. On the 12288 window `mid`'s request asks for 12288 minus its estimate (CHEF-C-097.9, rl-022); `mid_tooled`'s second request asks for 12288 minus the estimate of that second body, which holds the tool result and the turn's tool definitions (CHEF-C-097.10, rl-026); its third request is the extra pass and asks for 12288 minus the estimate of its own body, which carries no tool definitions (CHEF-C-097.11, rl-027); no order between the second and third lengths is asserted. `small`, on the 4096 window with about 3000 estimated tokens, asks for `value:chef.reply.min_tokens` (CHEF-C-097.2, rl-008). Vectors rl-009 to rl-011 and rl-029 fix the floor's boundaries and rl-023 to rl-025 the ceiling's (difference equal to, one above and one below `value:chef.reply.max_tokens`). Negative controls: on the base build no request of these steps names a reply length; a build with no ceiling fails CHEF-C-097.8 and CHEF-C-097.12; a build that asks for the window minus the first request's estimate in every round fails CHEF-C-097.10; a build that counts tool definitions in the extra pass's estimate fails CHEF-C-097.11.

### flow:chef-reply-length-vision
**Criteria:** CHEF-C-097.13
**Preconditions:** base, today's and final builds; engine-kind stub as `mlx-vlm` with context window 40960; Settings Max response tokens 0; chat C1 with no chat max tokens on the stub's vision model; a PNG image of 512 by 512 pixels.
**Steps:**
```yaml
- api: {call: send, as: owner, conversation: C1, body: {content: "what is in this picture?", attachments: [image_png]}, script: [{text: "A fox."}], save: seen}
- api: {call: send, as: owner, conversation: C1, body: {content: "and now?"}, script: [{reasoning: 30}, {text: "Still a fox."}], save: plain_vision}
```
**Observed:** `seen`'s request holds the image as an image part and asks for `value:chef.reply.max_tokens` under `max_tokens` (CHEF-C-097.13, rl-028); `plain_vision`'s request asks for the same. Today's build asks for 40960 minus the estimate, and the base build for no length, so the check fails on both for the reason it names. Negative control: a build whose estimate counts the image's encoded bytes as text asks for less than the ceiling, or the floor, and fails.

### flow:chef-reply-not-cut-short
**Criteria:** CHEF-C-097.5
**Preconditions:** base and final builds; engine-kind stub as `mlx` with context window 40960 and `default_cap: 512`; Settings Max response tokens 0; chat C1 with no chat max tokens; tab B1 on C1; the stub scripted for every request of the turn as `{reasoning: 600}` then `{text: "Hello"}`.
**Steps:**
```yaml
- ui: {fill: {id: chat.composer.input}, text: "Say hello"}
- ui: {press: {id: chat.composer.send}}
- waitForEvent: {turn: C1, end: true}
- assertText: {id: chat.reply.text, within: chat.message.assistant, equals: "Hello"}
```
**Observed:** on the final build the reply shows "Hello" in `chat.reply.text` after its reasoning disclosure, the first request asks for `value:chef.reply.max_tokens` (40960 minus a short prompt is above the ceiling), the stub did not end it at 512, and no extra pass ran (one request). On the base build the same steps end with no `chat.reply.text` in the reply, both the round and the extra pass end at 512 tokens with `finish_reason: length`, and the figures row reads `<p>+512 tokens`, as the real-app run found; so the check fails on the base for the reason CHEF-C-097 names.

### flow:chef-reply-length-other-requests
**Criteria:** CHEF-C-097.6
**Preconditions:** base and final builds; engine-kind stub as `mlx` with context window 40960; Settings Max response tokens 0; a chat C1 long enough to compact; a routine whose run asks the chat model a question; a link-pair whose host serves a model and whose device has a chat C5 on that host's model; the extension generation path's test client.
**Steps:**
```yaml
- api: {call: send, as: owner, conversation: C_new, body: {content: "name me"}, script: [{text: "ok"}], save: titled}
- api: {call: compact, as: owner, conversation: C1, save: compacted}
- api: {call: run_routine, as: owner, routine: R1, save: routine}
- api: {call: ext_generate, as: owner, body: {prompt: "hi"}, save: ext}
- api: {call: send, as: owner, device: link_device, conversation: C5, body: {content: "hi"}, save: linked}
```
**Observed:** the stub's recorded title request, compaction request and each routine run request, and the extension path's request, are equal field for field (the reply length or its absence included) to those the base build records for the same steps (CHEF-C-097.6, vectors rl-014 to rl-016 and rl-018). The linked host's engine receives for C5's turn the same reply length as on the base build, none here (CHEF-C-114 Assumption, rl-017). Negative control: a final build where the title request asks for the context length fails.

### contract:chef-reply-length-field
**Criteria:** CHEF-C-097.7
**Preconditions:** base and final builds; for each engine kind the final build marks short-default (inspect:chef-short-default-kinds), an engine-kind stub of that kind with context window 40960; Settings Max response tokens 0 on the final build.
**Steps:**
```yaml
- api: {call: send, as: owner, conversation: C1, body: {content: "hi"}, script: [{text: "ok"}], save: asked}
```
**Observed:** for each marked kind, the request carries the asked length under the same key, and only that key, that the base build uses for the same kind when Settings Max response tokens is 1000 (`max_tokens` for `mlx`; `max_completion_tokens` for `litert-lm` if it is marked), and the stub, which reads only that key, ends the reply by it (CHEF-C-097.7). Negative control: the length sent under a key the stub does not read lets the stub's default cap end the reply, which fails.

### flow:chef-empty-reply-notice
**Criteria:** CHEF-C-098.1, CHEF-C-098.2, CHEF-C-098.12, CHEF-C-098.13 (CHEF-C-098.3 is retired and not checked)
**Preconditions:** base and final builds; engine-kind stub as `mlx`; chat C1 created with preserve-thinking off, and chat C7 created with no preserve-thinking field (a new chat's default, on); tab B1 on C1 and a second tab B2 on the same chat; the stub scripted for the turn's round as `{reasoning: 300}` only and for the extra pass as `{reasoning: 200}` only, in both chats; log probe.
**Steps:**
```yaml
- ui: {fill: {id: chat.composer.input}, text: "Why is the sky blue?"}
- ui: {press: {id: chat.composer.send}}
- waitForEvent: {turn: C1, end: true, save: ended}
- assertText: {id: chat.reply.text, within: chat.message.assistant, equals: "${string:chef.reply.empty}"}
- api: {call: read_conversation, as: owner, conversation: C1, save: stored}
- ui: {as: B2, reload: true}
- assertText: {id: chat.reply.text, within: chat.message.assistant, equals: "${string:chef.reply.empty}"}
- ui: {reload: true}
- assertText: {id: chat.reply.text, within: chat.message.assistant, equals: "${string:chef.reply.empty}"}
- api: {call: send, as: owner, conversation: C1, body: {content: "Try again"}, script: [{text: "Rayleigh scattering."}], save: next}
- api: {call: read_conversation, as: owner, conversation: C7, save: c7_settings}
- api: {call: send, as: owner, conversation: C7, body: {content: "Why is the sky blue?"}, save: c7_empty}
- api: {call: send, as: owner, conversation: C7, body: {content: "Try again"}, script: [{text: "Rayleigh scattering."}], save: c7_next}
```
**Observed:** two requests were sent (the round and the extra pass); the turn stream's end (`ended`) says the turn ended with no answer; in B1 the reply shows, in document order, the reasoning disclosure, then `chat.reply.text` holding exactly `${string:chef.reply.empty}`, then the figures row (CHEF-C-098.1; on the base build there is no `chat.reply.text`, only the disclosure and figures). `stored` holds that reply with content `""` and the no-answer marker. After B2's reload and after B1's reload and reopening C1 the same reply shows the notice in the same place (CHEF-C-098.2). In C1 (preserve-thinking off) the engine request of `next` holds that reply as an assistant message whose content is `""`, and no request body holds any sentence of `${string:chef.reply.empty}` (CHEF-C-098.12, vector `chef_history_reply` hr-001). `c7_settings` shows preserve-thinking on; `c7_empty` ends with the notice as in C1; the engine request of `c7_next` holds that reply exactly as the base build's request holds the same stored reply (with its reasoning folded in by today's history builder, as `<think>` text or a reasoning field), its visible text with the reasoning removed is empty, and no sentence of `${string:chef.reply.empty}` appears anywhere in the body (CHEF-C-098.13, hr-002, hr-003). Negative controls: a build that stores the notice as the reply's content, or adds it to the history, sends a sentence of it and fails (hr-004, hr-005); comparing C7 against an expectation of empty content would fail on today's correct history, which is why CHEF-C-098.13 compares with the base build. The daemon log holds the extra pass's line, as on the base, and one line for the turn ending with no answer that names C1 and the reply's message ID and holds nothing else of the chat (CHEF-C-115). Vectors `chef_reply_notice` rn-001, rn-002 and rn-009.

### flow:chef-empty-reply-after-tool
**Criteria:** CHEF-C-098.4
**Preconditions:** final build (and the base build); engine-kind stub as `mlx`; chat C1 with `web_search` allowed and auto-allow on; tab B1; the stub scripted as round 1 `{call: web_search, args: {query: "fox"}}`, round 2 `{reasoning: 100}` only, extra pass `{reasoning: 80}` only.
**Steps:**
```yaml
- ui: {fill: {id: chat.composer.input}, text: "search foxes"}
- ui: {press: {id: chat.composer.send}}
- waitForEvent: {turn: C1, end: true}
- assertVisible: {id: chat.tool_call, within: chat.message.assistant}
- assertText: {id: chat.reply.text, within: chat.message.assistant, equals: "${string:chef.reply.empty}"}
```
**Observed:** the reply shows the `web_search` tool call and after it, in document order, `chat.reply.text` holding `${string:chef.reply.empty}` (CHEF-C-098.4); on the base build the tool call shows with no reply text after it.

### flow:chef-empty-reply-other-endings
**Criteria:** CHEF-C-098.5, CHEF-C-098.6, CHEF-C-098.7, CHEF-C-098.8, CHEF-C-098.9
**Preconditions:** base and final builds; engine-kind stub as `mlx`; chats C1 to C6; tab B1; comfy-stub ready; model-script variant on the stub for the generate tool, auto-allow on for `generate_image` and off for `web_search`.
**Steps:**
```yaml
- api: {call: send, as: owner, conversation: C1, body: {content: "a"}, script: [[{reasoning: 100}], [{text: "The answer."}]], save: rescued}
- api: {call: send, as: owner, conversation: C2, body: {content: "b"}, script: [{reasoning: 100, hold: true}], save: stopped}
- ui: {open: C2}
- assertNotVisible: {id: chat.reply.text, within: chat.message.assistant}
- api: {call: stop, as: owner, conversation: C2}
- api: {call: send, as: owner, conversation: C3, body: {content: "c"}, script: [{reasoning: 50}, {engine_error: "out of memory"}], save: failed}
- api: {call: send, as: owner, conversation: C4, body: {content: "d"}, script: [[{call: generate_image, args: {prompt: "fox"}}], [{reasoning: 30}], [{reasoning: 30}]], save: imaged}
- api: {call: send, as: owner, conversation: C5, body: {content: "e"}, script: [[{reasoning: 100}], [{reasoning: 60, hold: true}]], save: in_extra_pass}
- ui: {open: C5}
- assertNotVisible: {id: chat.reply.text, within: chat.message.assistant}
- stub: {release: in_extra_pass}
- api: {call: send, as: owner, conversation: C6, body: {content: "f"}, script: [{call: web_search, args: {query: "fox"}}], save: waiting}
- ui: {open: C6}
- assertVisible: {id: chat.tool_approval.bar}
- assertNotVisible: {id: chat.reply.text, within: chat.message.assistant}
```
**Observed:** C1's reply shows "The answer." from the extra pass and no notice anywhere in it (CHEF-C-098.5, rn-003). C2, stopped while its reasoning streamed, shows what the base shows for the same steps and no notice, and after a reload still no notice; its stored reply has no no-answer marker (CHEF-C-098.6, rn-004). C3 shows the engine error in `chat.reply.error` with the same text as the base build and no notice (CHEF-C-098.7, rn-005). C4's reply shows its `mgch.card` and no notice, and has no no-answer marker (CHEF-C-098.8, rn-006). While C2's reasoning is held and while C5's extra pass is held (both streaming, before any text) the reply shows no notice, in B1 and in a second tab opened on the chat during the hold (CHEF-C-098.9, rn-007); C5 shows the notice only after the release ends the turn. C6, waiting for the tool approval, shows the approval bar and no notice (rn-008). Each observation that names the base holds on the base build too.

### flow:chef-empty-reply-notice-wording
**Criteria:** CHEF-C-098.11
**Preconditions:** final build (and today's build for the negative control); engine-kind stub as `mlx` with `default_cap: 512`; chats C1, C2 and C3, each with no chat max tokens unless a step sets one; tab B1; the stub scripted for every request as `{reasoning: 20000}` only, so a request ends at the length it asks for with `finish_reason: length` and no visible text; `$text_estimated_5000` as in flow:chef-reply-length-context.
**Steps:**
```yaml
- settings: {modelDefaults.maxTokens: 600}
- engine: {stub_kind: mlx, context_window: 40960}
- api: {call: send, as: owner, conversation: C1, body: {content: "explicit"}, save: by_explicit}
- settings: {modelDefaults.maxTokens: 0}
- api: {call: send, as: owner, conversation: C2, body: {content: "ceiling"}, save: by_ceiling}
- engine: {stub_kind: mlx, context_window: 12288}
- api: {call: send, as: owner, conversation: C3, body: {content: $text_estimated_5000}, save: by_window}
- ui: {open: C1}
- ui: {open: C2}
- ui: {open: C3}
```
**Observed:** the requests asked for 600 (`by_explicit`), `value:chef.reply.max_tokens` (`by_ceiling`) and 12288 minus the estimate (`by_window`), each ending with `finish_reason: length`. Each of the three replies shows `chat.reply.text` with exactly the same text, equal to `${string:chef.reply.empty}` as the spec's Strings table gives it (rn-011 to rn-013). That text, read from the page, is judged by `chef_notice_wording`: it names neither Max response tokens nor Settings (in any letter case) and holds no "(Assumption" note (CHEF-C-098.11, nw-001). Negative control: today's build shows the revision 15 wording, which the judge rejects on all three rules (nw-002 to nw-005).

### a11y:chef-empty-reply-notice
**Criteria:** CHEF-C-098.10
**Preconditions:** final build; the empty reply of flow:chef-empty-reply-notice in C1 and a normal reply "The answer." in another chat; browser driver with the accessibility tree; the web UI's string table.
**Steps:**
```yaml
- ui: {open: C1}
- assertText: {id: chat.reply.text, within: chat.message.assistant, equals: "${string:chef.reply.empty}"}
```
**Observed:** the accessibility tree of the reply holds the notice as its text content, in the reply's text position after the reasoning disclosure and tool calls, not hidden from assistive technology and not only a tooltip or a label; the notice element has the same role, font, size and colour as the normal reply's `chat.reply.text` (today's reply style). The stored content read through the conversation read is `""`. With the web UI's string table entry for `chef.reply.empty` replaced in a test build by a marker text, the reply shows the marker text, so the text comes from the key and not from the stored reply (CHEF-C-098.10).

### flow:chef-extra-pass-figures
**Criteria:** CHEF-C-099.1, CHEF-C-099.2, CHEF-C-099.3, CHEF-C-099.4, CHEF-C-099.5
**Preconditions:** base and final builds; engine-kind stub as `mlx` with context window 40960; chat C1; tab B1; the stub scripted for the round as `{reasoning: 512}` only, reporting usage 900 prompt, 800 cached, 512 completion and timings `prompt_n` 100, `predicted_n` 512, 42.0 tokens per second, 300 prefill tokens per second, taking 12.2 s; and for the extra pass as `{reasoning: 40}` only, reporting usage 950 prompt, 900 cached, 40 completion and timings `prompt_n` 50, `predicted_n` 40, 20.0 tokens per second, 150 prefill, taking 2.0 s.
**Steps:**
```yaml
- ui: {fill: {id: chat.composer.input}, text: "hi"}
- ui: {press: {id: chat.composer.send}}
- waitForEvent: {turn: C1, end: true}
- api: {call: read_conversation, as: owner, conversation: C1, save: stored}
- ui: {reload: true}
- ui: {open: C1}
```
**Observed:** the figures row of the reply reads `900+512 tokens` and `800 cached (89%)` (CHEF-C-099.1; the base build reads `950+40 tokens` and `900 cached`); it reads `42.0 tok/s` and `300 tok/s prefill`, not `20.0` and `150` (CHEF-C-099.2); after the reload and reopening the reply shows the same figures (CHEF-C-099.3). `stored`'s reply stats hold prompt 900, generated 512, cached 800 and `ctxUsed` 1412 (900 + 512, by today's rule), not 990 (CHEF-C-099.4), and the figures tooltip reads `Context: 1412 / 40960`. The total time shown is at least 14.2 s, the round's and the extra pass's durations together (CHEF-C-099.5). Vectors `chef_turn_figures` tf-001, tf-003 (a tool round before the kept round), tf-004 (a round with no timings) and tf-005 (no cached figure in the usage).

### flow:chef-figures-without-extra-pass
**Criteria:** CHEF-C-099.6
**Preconditions:** base and final builds; engine-kind stub as `mlx`; chat C1; the stub scripted as round 1 `{call: web_search, args: {query: "fox"}}` reporting usage 600/0/30, then round 2 `{text: "Found."}` reporting usage 900/800/512 and timings as in flow:chef-extra-pass-figures.
**Steps:**
```yaml
- api: {call: send, as: owner, conversation: C1, body: {content: "search"}, save: turn}
- api: {call: read_conversation, as: owner, conversation: C1, save: stored}
```
**Observed:** no extra pass runs; the reply's stored stats and figures row are those of round 2 (`900+512 tokens`, `800 cached (89%)`, `42.0 tok/s`, `ctxUsed` 1412) and equal, field for field apart from times, those of the base build for the same steps (CHEF-C-099.6, vector tf-002).

### flow:chef-figures-silent-round
**Criteria:** CHEF-C-099.7, CHEF-C-099.8, CHEF-C-099.9
**Preconditions:** final build (and today's build for the negative control); engine-kind stub as `mlx` with context window 40960; chat C1; tab B1; the stub scripted for the round as `{reasoning: 300}` only, ending its stream normally with no usage and no timings in any chunk, taking 3.0 s; and for the extra pass as `{reasoning: 40}` only, reporting usage 950 prompt, 900 cached, 40 completion and no timings, taking 2.0 s. A second chat C2 gets the same script except that the extra pass also reports timings `prompt_n` 50, `predicted_n` 40, 20.0 tokens per second and 150 prefill.
**Steps:**
```yaml
- ui: {fill: {id: chat.composer.input}, text: "hi"}
- ui: {press: {id: chat.composer.send}}
- waitForEvent: {turn: C1, end: true}
- api: {call: read_conversation, as: owner, conversation: C1, save: stored}
- api: {call: send, as: owner, conversation: C2, body: {content: "hi"}, save: timed}
- ui: {reload: true}
- ui: {open: C1}
- ui: {open: C2}
```
**Observed:** C1's figures row reads `950+40 tokens` and `900 cached` (CHEF-C-099.7, vector `chef_turn_figures` tf-006; today's build reads `0+0 tokens`). `stored`'s reply stats hold prompt 950, generated 40, cached 900 and a `ctxUsed` computed from the extra pass's figures by today's rule, 990 and not 0, and the figures tooltip reads `Context: 990 / 40960` (CHEF-C-099.8). After the reload and reopening, C1 shows the same figures (CHEF-C-099.9). C2 shows the extra pass's speeds too, `20.0 tok/s` and `150 tok/s prefill` (tf-007). The total time shown is at least 5.0 s in both. Boundaries fixed by vectors: a round that reported timings but no usage keeps its own figures (tf-008); a tool round that reported usage does not stand in for a silent last round (tf-009); a silent round and a silent extra pass give today's zeros (tf-010), as does a silent round with no extra pass (tf-011). Negative control: a build that adds the extra pass's figures to a reporting round's, or takes them whenever the round's usage lacks a cached figure, fails tf-001 or tf-005 in flow:chef-extra-pass-figures.

### flow:chef-stop-closes-engine
**Criteria:** CHEF-C-094.1, CHEF-C-094.2, CHEF-C-094.3, CHEF-C-094.4, CHEF-C-094.5, CHEF-C-094.7
**Preconditions:** final build (and today's build for the negative controls); engine-kind stub as `mlx` with context window 40960; chat client; chats C1 to C7 with tools allowed and auto-allow on for `web_search`; request log reader; stop timer; Settings Max response tokens 0.
**Steps:**
```yaml
- settings: {requestLog.enabled: true}
- api: {call: send, as: owner, conversation: C1, body: {content: "a"}, script: [{text: "The fox ", hold: true}], save: log_on}
- waitForStub: {request: 1, streamed_tokens_at_least: 3}
- api: {call: stop, as: owner, conversation: C1, save: stop_on}
- settings: {requestLog.enabled: false}
- api: {call: send, as: owner, conversation: C2, body: {content: "b"}, script: [{text: "The fox ", hold: true}], save: log_off}
- waitForStub: {request: 1, streamed_tokens_at_least: 3}
- api: {call: stop, as: owner, conversation: C2, save: stop_off}
- settings: {requestLog.enabled: true}
- api: {call: send, as: owner, conversation: C3, body: {content: "c"}, script: [{accept_only: true}], save: before_first_token}
- waitForStub: {request: 1, headers_sent: true}
- api: {call: stop, as: owner, conversation: C3, save: stop_first}
- api: {call: send, as: owner, conversation: C4, body: {content: "d"}, script: [{hold: true, before_headers: true}], save: before_headers}
- waitForStub: {request: 1, received: true}
- api: {call: stop, as: owner, conversation: C4, save: stop_headers}
- api: {call: send, as: owner, conversation: C5, body: {content: "e"}, script: [[{reasoning: 50}], [{reasoning: 20, hold: true}]], save: in_extra_pass}
- waitForStub: {request: 2, streamed_tokens_at_least: 3}
- api: {call: stop, as: owner, conversation: C5, save: stop_extra}
- api: {call: send, as: owner, conversation: C6, body: {content: "f"}, script: [[{reasoning: 30, hold: true}, {call: web_search, args: {query: "fox"}}], [{text: "Found."}]], save: before_tool_call}
- waitForStub: {request: 1, streamed_tokens_at_least: 3}
- api: {call: stop, as: owner, conversation: C6, save: stop_tool}
- api: {call: send, as: owner, conversation: C7, body: {content: "g"}, script: [[{reasoning: 80, hold: true}], [{text: "Rescued."}]], save: before_extra_pass}
- waitForStub: {request: 1, streamed_tokens_at_least: 3}
- api: {call: stop, as: owner, conversation: C7, save: stop_before_extra}
- api: {call: stop, as: owner, conversation: C7, save: stop_again}
- wait: {ms: 3000}
```
**Observed:** measured from each Stop's answer (stop timer) to the stub's recorded close of the open request's connection, with its script not yet at its end:
- `log_on` (request log on, streaming text): closed within `value:chef.stop.close_ms` (CHEF-C-094.1); today's build keeps the connection open and reading until the held script is released, which fails.
- `log_off` (request log off): closed within `value:chef.stop.close_ms` (CHEF-C-094.2).
- `before_first_token` (headers answered, no token yet) and `before_headers` (request received, nothing answered): each closed within `value:chef.stop.close_ms` (CHEF-C-094.3).
- `in_extra_pass` (Stop while the extra pass's request streams): that second request's connection closed within `value:chef.stop.close_ms` (CHEF-C-094.4).
- After every Stop above, up to the end of the 3 s wait, the stub receives no further chat request for that turn: `before_tool_call` gets no second request and its `web_search` call is not run, `before_extra_pass` gets no extra pass, and `log_on`, `log_off` and `in_extra_pass` get nothing more (CHEF-C-094.5). A second Stop of C7 (`stop_again`) answers as today and causes no request.
- In the request log, the entries of `log_on`, `before_first_token`, `before_headers` and `in_extra_pass`'s second request are no longer in progress (a status or an error is recorded) within `value:chef.stop.close_ms` of their connection's close, each marked as stopped and keeping what was read before Stop (completion tokens up to Stop) (CHEF-C-094.7, CHEF-C-117); today's build leaves `log_on`'s entry in progress while the stub holds. With the log off no entry is written for `log_off`, as today.
The base for every "as today" here is the same steps on today's build. Pass rules: a close later than `value:chef.stop.close_ms`, a close only after the script ended, or a close by the stub itself, fails; each Stop is repeated 5 times per case and every run must pass.

### flow:chef-stop-keeps-streamed
**Criteria:** CHEF-C-094.6
**Preconditions:** today's build and the final build; engine-kind stub as `mlx`; chat C1; tab B1 on C1; the stub scripted as `{text: "The quick brown fox "}` then `{hold: true}`.
**Steps:**
```yaml
- ui: {fill: {id: chat.composer.input}, text: "tell me about foxes"}
- ui: {press: {id: chat.composer.send}}
- waitForText: {id: chat.reply.text, within: chat.message.assistant, contains: "The quick brown fox"}
- api: {call: stop, as: owner, conversation: C1}
- waitForEvent: {turn: C1, end: true}
- api: {call: read_conversation, as: owner, conversation: C1, save: stored}
- ui: {reload: true}
- ui: {open: C1}
```
**Observed:** the reply shows "The quick brown fox" in `chat.reply.text`, is shown as stopped as today (the same stopped mark and figures row as the base), shows no `${string:chef.reply.empty}`, and after the reload shows the same; `stored` holds the same content and is marked stopped (`stats.aborted`), equal field for field apart from times to what today's build stores for the same steps (CHEF-C-094.6). Negative control: a build that throws away the streamed text when it closes the connection, or saves the reply as finished, fails.

### inspect:chef-stop-abort-wiring
**Criteria:** CHEF-C-094.1, CHEF-C-094.2, CHEF-C-094.5
**Preconditions:** the repository inspector at today's build and at the final commit.
**Procedure:** list every engine request the chat turn loop sends (each round, Research round and the extra pass) and the abort each carries; read the request log's copy of a streamed engine body and what Stop does to it; read where the loop starts a request after a Stop; diff the linked host's forwarding of an abort.
**Observed:** every engine request of a chat conversation turn carries the turn's abort; when the request log copies the engine body, Stop cancels the body at its source, so both the turn's read and the log's copy end, and the log entry is finished with what it had read and a note that it was stopped; with the log off the one stream is cancelled as today; after an abort the loop starts no engine request; a linked host's forwarding abort is unchanged; no daemon log line is added for a Stop (CHEF-C-117). Negative control: today's build cancels only the turn's branch of the copied body and fails.
