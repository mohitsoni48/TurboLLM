# chat-engine-fixes · web-typescript · seam plan

Current: implementation revision 20 against contract revision 21, branch `fix/chef-web-typescript` (6ed7ca88). Section R18 is the plan for what revision 18 adds; section 0 (revision 15) and sections 1 to 9 (revision 8) stay as the record of the earlier changes.

Revision 8 plan. Feature `chat-engine-fixes`, shared revision 8 (spec approval 8cdfcbe6, checks approval 75581360). Target `web-typescript`, phase implementation, 90 bound criteria `CHEF-C-*`. Branch `dexter/chat-engine-fixes-web-typescript`, made from `dexter/refactor-base` (be04395b). That base holds every media-generation part. This plan covers the daemon (`turbollm/src`) and the web page (`turbollm/web/src`). It adds no screen, control or string. Every test drives an entry point that exists today, except the new credential read `GET /api/v1/auth/whoami`, which CHEF-C-090 owns.

Wave 2 builds this feature beside `route-modules` (RTMD) and `error-surfacing` (ERRS). Section 9 lists every overlapping file and recommends a build order.

Numbering: suspected bugs are `CHEF-PLAN-SB-n`, spec feedback is `CHEF-PLAN-SF-n` (full text in `SPEC-FEEDBACK.md`), and refactor proposals are `CHEF-PLAN-RP-n` (full text in `REFACTOR-PROPOSALS.md`). The validation pass already added CHEF-RP-1 to CHEF-RP-4.

## R18. Revision 18 (contract 21): reply ceiling, Stop closes the engine request, notice wording, silent-round figures, history

Planning mode, target revision 20, contract 21. Branch `fix/chef-web-typescript` at 6ed7ca88 (media-generation head, holding the reviewed revision 15 work and the revision 18 spec commit). No production code is written in this step. Numbering: suspected bugs `CHEF-R18-SB-n`, spec feedback `CHEF-R18-SF-n` (`SPEC-FEEDBACK.md`), refactor proposals `CHEF-R18-RP-n` (`REFACTOR-PROPOSALS.md`).

**Assessment.** `reply-length.ts`, `reply-stats.ts`, `chef-strings.ts`: healthy (pure, small). `generation-core.ts` `runGenerationCore`: weak (RP-27; the extra pass is a second stream reader, CHEF-R15-RP-1), so new logic goes into the pure modules and the loop only calls them. `chat-upstream.ts` `callChatUpstream` with `request-log.ts` `drainOpenAiSseForLog`: weak at the seam (transport and log capture in one function, three finalize sites, CHEF-R18-RP-1).

### R18.1 Change order and commits

One test-only commit of revision 18 naming CHEF-C-114, CHEF-C-115, CHEF-C-116 and CHEF-C-117 (test author), then one change commit per ID, in any order (CHEF-C-100). Each change commit body lists every characterisation test it alters with the criterion it serves (CHEF-C-001.2, CHEF-C-002.6). Tests replaced by the owner's revise (CHEF-C-097.1 by .8 and .9, CHEF-C-098.3 by .12 and .13) are the test author's, in a commit whose message names the retired and the new IDs.

### R18.2 CHEF-C-114: the ceiling (CHEF-C-096.5, CHEF-C-097.8 to .13)

- `src/chat/reply-length.ts`: add `MAX_CONTEXT_REPLY_TOKENS = 8192` (`value:chef.reply.max_tokens`); `contextReplyLength` becomes `min(max(window - estimate, MIN), MAX)`. `askForContextReplyLength` already skips an explicit length, so CHEF-C-096.5 (16000 sent as set) holds by today's code. Nothing else changes: `generation-core.ts` already calls it for every round and the extra pass (`askReplyLength`), and `catalog.ts` already marks `mlx` and `mlx-vlm` (CHEF-C-097.13).
- Entry points: send over HTTP on the engine-kind stub as `mlx` and as `mlx-vlm` (image attached), reading the recorded bodies; unit: `contextReplyLength` against the `chef_reply_length` vectors.

### R18.3 CHEF-C-117: Stop closes the engine request (CHEF-C-094)

What today's code does (run in this pass, R18.7): the turn's `ac.signal` reaches `fetch` with the log on or off, and on Node v26.13.1 aborting it closed the engine socket within 4 ms even with the `tee()`. What fails is the log side: `drainOpenAiSseForLog` rejects with an AbortError and `callChatUpstream`'s `drain.catch` finalizes the entry as `drain_error` "Failed to read the response for the request log." with no tokens; a Stop before the headers is finalized `engine_unreachable`. So CHEF-C-094.7 fails today; the "today keeps the connection open" negative control of CHEF-C-094.1 may not (CHEF-R18-SF-1).

- `src/observability/request-log.ts` `drainOpenAiSseForLog`: optional `signal`. On abort it cancels its own reader (with the turn's cancel of the other branch, the tee cancels its source, so the close no longer depends on the runtime erroring the body; Node 18 on Android does not) and resolves with what it read so far and `stopped: true`, instead of rejecting. The gateway passes no signal and keeps today's behaviour.
- `src/chat/chat-upstream.ts` `callChatUpstream`: passes `signal` to the drain; finalizes a stopped drain, and a `call()` rejected while `signal.aborted`, with the stopped note (shape and wording: CHEF-R18-SF-2) and the tokens read (count rule: CHEF-R18-SF-3); when `signal` is already aborted it starts no log entry and no fetch.
- `src/chat/generation-core.ts`: `ac.signal.throwIfAborted()` before the extra pass's `callChatUpstream`. Today a Stop during the round's final flush still builds the extra pass and, with the log on, writes a log entry for a request that is never sent. Rounds already check at their top (577).
- Entry points: `POST /api/v1/conversations/:id/messages`, `POST /api/v1/chat/stop`, `GET /api/v1/requests`, the settings write of `requestLog.enabled`, the engine-kind stub's recorded close time. Unit: the drain with an aborted signal.

### R18.4 CHEF-C-115: notice wording (CHEF-C-098.11 to .13)

- `web/src/screens/chat/chef-strings.ts`: `chef.reply.empty` becomes the spec's text exactly. No other change: `NoAnswerNotice.tsx` reads the key and the stored content stays `""`, so CHEF-C-098.12 and .13 hold by today's history builder (`chat-compaction.ts` `buildEngineMessages`).
- Entry points: the reply view (`chat.message.assistant` > `chat.reply.text`) after a send and a reload; the next send's request body, with the chat created with `preserveThinking` off (.12) and on (.13).

### R18.5 CHEF-C-116: silent-round figures (CHEF-C-099.7 to .9)

- `src/chat/generation-core.ts`: a per-round `roundReported` flag, reset at each round's start and set when that round's stream carries `usage` or `timings`; not a turn-wide test of `finalUsage`, which an earlier tool round leaves set (vector tf-009). The extra pass reads its `usage`, `timings` and `prompt_progress` into locals of its own (today it reads only `usage`, for `onUsage`) and counts its streamed pieces.
- `src/chat/reply-stats.ts`: new pure `keptFigures(lastRound, extraPass?)` mirroring `tools/reference/chef_turn_figures.py` `kept_request`: the extra pass's figures only when the last round reported neither usage nor timings and an extra pass ran. `replyStats` is unchanged; `speedFromTurnClock` stays false once an extra pass ran (tf-006 and tf-007 take speeds only from timings).
- Entry points: send on the `mlx` stub (silent round, then an extra pass with and without timings), `GET /api/v1/conversations/:id`, the figures row and its tooltip after a reload. Unit: `keptFigures` with `replyStats` against tf-001 to tf-011.

### R18.6 History checks (CHEF-C-001.3 to .6, CHEF-C-002.5, .6)

No production code; the work is the commit discipline of R18.1. Existing history is fixed and is not rewritten: the chef commits that altered `turn-tool` (8c16368a), `generation.loop` (2edd9c69), `parser` and `generation-core` (8cb4c408), `boot-seam` (e1d89bf2), `mgch-chat-app.tsx` (f3b1734e) and `chat-routes.persist` (b37d5829) each name a CHEF criterion in their subject; whether their messages list the altered tests as CHEF-C-002.6 reads them is QA's call. CHEF-C-002.5's base is the parent of revision 18's test-only commit (6ed7ca88 if that commit sits directly on it).

**Test IDs.** Existing only: `chat.composer.input`, `chat.composer.send`, `chat.message.assistant`, `chat.reply.text`. None added. **Screens.** No screen changes structure; the only page change is the notice's text.

**Refactors this depends on.** None. CHEF-R18-RP-1 (log capture out of `callChatUpstream`) is recorded, not done.

### R18.7 Run record (this step)

- `git merge --ff-only fix/chef-web-typescript` failed; the worktree branch had no commits of its own and a clean tree, so `git reset --keep fix/chef-web-typescript`; HEAD 6ed7ca88.
- `run_dexter.py chat-engine-fixes --target web-typescript --full`: implementation, revision 20, contract 21.
- Two scratch scripts, not committed: a plain `fetch` with `tee()` against a local SSE server, and today's `callChatUpstream` (through the repository's `tsx`, request log on, a fake `requestLog`) against the same server. Aborting the signal: the server saw its socket close 4 ms after the abort, and the log entry was finalized `drain_error` with no tokens. Cancelling only the turn's branch, with no abort, left the socket open. Node v26.13.1; the daemon requires Node >= 22.13 and was not checked on 22.
- No test suite, type check or lint was run. No criterion is claimed to pass.

## 0. Revision 15 (contract 16): reply length, empty replies, extra pass figures

Planning mode, owner's revise at revision 13, bound as implementation revision 15 against contract revision 16 (spec approval 499a9663e588, checks approval cf9dd7c3680c). Branch `fix/chef-web-typescript`, at b4b68209 (= media-generation, which already holds every earlier CHEF change, CHEF-C-107 included). Sections 1 to 9 below are the revision 8 plan and stay as the record of those changes. This section covers what revision 15 adds: CHEF-C-070.4 and CHEF-C-070.5 (replacing the retired CHEF-C-070.2 and CHEF-C-070.3), the adjusted CHEF-C-107, CHEF-C-096 to CHEF-C-099 and the engineering criteria CHEF-C-114 to CHEF-C-116. No production code is written in this step.

New numbering for this revision: suspected bugs `CHEF-R15-SB-n` (in `## Suspected bugs` below), spec feedback `CHEF-R15-SF-n` (`SPEC-FEEDBACK.md`), refactor proposals `CHEF-R15-RP-n` (`REFACTOR-PROPOSALS.md`). Two earlier test-author proposals are the origin of this work and are closed by it: MGCH-R20-TA-RP-3 (the extra pass replaces the usage, now CHEF-C-116) and MGCH-R20-TA-RP-4 (mlx-lm's 512-token default, now CHEF-C-114).

### 0.1 Assessment of the area

| Area | Files | Assessment |
|---|---|---|
| Request shaping | `src/chat/generation-core.ts` `buildEngineRequest` (1369-1418), `RequestShaping` (1347-1363) | Healthy as a function: pure, small, one call per request. It spreads the chat's sampling over the request's own fields (CHEF-R15-SB-6) and passes a chat value of 0 through the clamp (CHEF-R15-SB-5). |
| Tool loop and extra pass | `src/chat/generation-core.ts` `runGenerationCore` (round loop 554-1055, extra pass 1055-1166, stats 1220-1291) | Weak (RP-27, the 770-line function). The extra pass is a second copy of the round's stream reader (CHEF-R15-RP-1); usage, timings and the prompt-progress fallbacks are turn-wide `let`s that every pass overwrites, which is the CHEF-C-099 defect. New logic goes into new small modules; the loop only calls them. |
| Token estimate | `src/ext/context-limit.ts` `estimateTokens` (string content only); `src/engines/litert-lm-request.ts` `messageText` (private, 262-274: text parts, tool calls, past reasoning) | Healthy but split: the only estimate that handles tool calls, array content and null content is private to the LiteRT-LM module (CHEF-R15-RP-2). |
| Engine table and field mapping | `src/engines/catalog.ts` (`CatalogEngine`, one entry per catalog card, `kind` per entry); `src/engines/compat.ts` `shapeForEngine` (378-385), `applyEngineTokenLimit` (387-400) | Healthy. `shapeForEngine` stays unchanged (inspect:chef-short-default-kinds). |
| Chat persistence | `src/chat/chat-generation.ts` `runGeneration`, `replyPersistence.finalize` (99-111) | Healthy. The one place that knows the reply row, so the one place that can see its generation parts. |
| Reply view | `web/src/screens/chat/MessageBubble.tsx` (1 311 lines; the assistant branch 1107-1240) | Weak (RP-26, RP-47, RP-52): one file for every message kind, hard-coded English. The notice goes into a new small component with its own string table; MessageBubble gains one condition. |
| Stats type | `src/chat/db.ts` `MessageStats` (397-420), stored as JSON in `messages.stats`; `web/src/lib/chat-types.ts` `MessageStats` | Healthy. A new optional field needs no migration. |

### 0.2 Change order and commits

CHEF-C-100's list does not place CHEF-C-114 to CHEF-C-116 (CHEF-R15-SF-6). Proposal, each a test-only commit of characterisation tests followed by its change commit, after workflows RP-46 and after the CHEF-C-112 and CHEF-C-113 fixes:

| # | Change | Criteria | Characterisation first |
|---|---|---|---|
| 12 | Reply length on short-default engines | CHEF-C-096, CHEF-C-097, CHEF-C-114 | all of CHEF-C-096 (explicit lengths, and no length on `llama-server`), CHEF-C-097.6 (title, compaction, routine, extension and linked-host requests recorded on the base) |
| 13 | The extra pass keeps the round's figures | CHEF-C-099, CHEF-C-116 | CHEF-C-099.6 (no extra pass: the last round's figures) |
| 14 | A reply with no answer says so | CHEF-C-098, CHEF-C-115 | CHEF-C-098.5 to CHEF-C-098.9 hold on the base and stay; only CHEF-C-098.1 to .4 and .10 are new outcomes |
| - | CHEF-C-070.4, CHEF-C-070.5, adjusted CHEF-C-107 | test-only | see 0.6 |

13 goes before 14 because 14's checks read the figures row of an empty reply. Both go after 12 because CHEF-C-097.5's stub turn must reach "Hello" before an empty reply can be told from a cut one.

### 0.3 CHEF-C-114: reply length (CHEF-C-096, CHEF-C-097)

**Files and classes that change**

- `src/engines/catalog.ts`: `CatalogEngine` gains `shortDefaultReplyLength?: true`, set on the `mlx` and `mlx-vlm` entries (0.7 lists the proposed kinds with evidence), and an exported `isShortDefaultEngineKind(kind: string): boolean` that reads the table. This is "the daemon's engine table" of CHEF-C-114: one flag on the existing data, no new table. Alternative if the owner prefers it beside the field mapping: a `SHORT_DEFAULT_REPLY_KINDS` set in `compat.ts`. Either way `shapeForEngine` and `applyEngineTokenLimit` stay byte-equal.
- New `src/chat/reply-length.ts` (pure, imports no `Deps`): `contextReplyLength(contextWindow, promptEstimate)` = `max(contextWindow - promptEstimate, MIN_CONTEXT_REPLY_TOKENS)` with `MIN_CONTEXT_REPLY_TOKENS = 2048` (`value:chef.reply.min_tokens`), and `askForContextReplyLength(body, shaping, tools)` that sets `body.max_tokens` only when the body names no `max_tokens` after today's clamp, the turn opted in, the upstream is not remote and the engine kind is marked. It mirrors `tools/reference/chef_reply_length.py`, so the `chef_reply_length` vectors drive it directly.
- `src/ext/context-limit.ts`: gains `estimateRequestTokens(messages, tools)`, built from `messageText` moved here unchanged from `litert-lm-request.ts` (CHEF-R15-RP-2), so "the daemon's existing rough token estimate of that request's messages and tool definitions" is one function. `litertLmToolsFor` then calls the moved function and its numbers stay identical.
- `src/chat/generation-core.ts`:
  - `GenerationTurn` gains `replyLength?: 'fillContext'` (opt-in). Unset keeps today's request, so the routine runner (`src/routines/chat-runner.ts:235`), the extension path (`src/ext/generation.ts:314`) and any future caller need no change and hold no reply-length code (inspect:chef-short-default-kinds' negative control). Proposal: an opt-in on the turn, not a `LoopOptions` field, because `LoopOptions` documents "every field unset is the live chat's behaviour" and an opt-out there would have to be added at the routine and extension call sites.
  - `RequestShaping` gains `fillContext: boolean` (`turn.replyLength === 'fillContext' && !upstream.remote && isShortDefaultEngineKind(engineKind)`), computed once per turn next to `maxLimit` (313).
  - The round loop calls `askForContextReplyLength` after `reqBody.tools` and `tool_choice` are set (599-613) and before `callChatUpstream` (616), so the estimate covers the tools actually sent this round (LiteRT-LM may drop them; unmarked anyway). The extra pass calls it after `buildEngineRequest(..., 'none')` (1064), whose body has no tools and holds the added final-answer prompt. Each request gets its own estimate (CHEF-C-097.3, CHEF-C-097.4). `buildEngineRequest` is unchanged, so the explicit path (CHEF-C-096) is today's code.
  - The context window is `upstream.ctxMax` (`chat-upstream.ts:131`, `ms.model.ctx ?? DEFAULT_CTX`), the value stored as `stats.ctxMax` and shown by the context meter and the figures tooltip. On mlx this is the load profile's context, which mlx-lm does not enforce (`mlx.ts`: "mlx-lm grows the KV cache dynamically").
- `src/chat/chat-generation.ts` `runGeneration` (59-77): passes `replyLength: 'fillContext'` to `runGenerationCore`. Every chat conversation turn reaches the loop through it: send, continue, regenerate and edit (`send-turn/run-turn.ts:78, 94`), Research rounds and the confidence loop (the same loop under `force_web_search`), and voice turns. Title (`auto-title.ts:51`, `max_tokens: 32`), compaction (`chat-compaction.ts:547`, 1024), memory (`memory.ts:95`, 200), distiller (800), reviewer (600), the gateway's two protocols and Code sessions build their own bodies and are untouched.

**Real entry points the tests drive**

- Send (`POST /api/v1/conversations/:id/messages`), continue, regenerate and edit-and-resend over HTTP, and a Research chat (`toolPolicy: force_web_search`), reading the engine stub's recorded request bodies.
- `PATCH /api/v1/conversations/:id` with `sampling: { max_tokens }` for the chat value; Settings `modelDefaults.maxTokens` through the config write.
- For CHEF-C-097.6: a title (a chat still called "New chat"), `POST …/compact`, a routine run, the extension generation route and a linked-host chat.
- Unit level: `contextReplyLength` and the rule against `chef_reply_length` rl-001 to rl-019; `isShortDefaultEngineKind` against the table.

**Engine stub needed (test author)**

An engine-kind stub the daemon reports as kind `mlx` (`manager.currentOpts().engine.kind`, read by `servingEngineKind`), loaded with a settable context window (`status().model.ctx`; 40960 and 4096 in the checks), that:

- ends every reply at `default_cap` (512) completion tokens with `finish_reason: "length"` when the body names no `max_tokens`, and otherwise at the `max_tokens` it names; it reads only `max_tokens` (contract:chef-reply-length-field), so a length sent under any other key lets the cap end the reply;
- scripts per request `{reasoning: N}` streamed as N `delta.reasoning` chunks (mlx-lm's field), `{text}`, `{call, args}`, `hold`, `engine_error`, and per request usage `{prompt_tokens, completion_tokens, prompt_tokens_details: {cached_tokens}}` (the daemon reads cached tokens from `prompt_tokens_details`, not from a top-level `cached_tokens` as the vector input names it), optional llama.cpp `timings` (`prompt_n`, `predicted_n`, `predicted_per_second`, `prompt_per_second`, `prompt_ms`, `predicted_ms`) and a duration;
- records every request body in order, with `tool_choice`, so the extra pass (`tool_choice: "none"`) is told apart.

The model-script server of the media rig (`src/chat/media/test/test-support/model-script.ts`) is the natural base: it has `text`, `call`, `hold` and `usage: 'counted'` today, but no reasoning, cap, timings or duration. The rig registers its stand-in as kind `llama-server` (`chat-media-rig.ts:404`). As kind `mlx` the Manager launches `<binPath> -m mlx_lm server --model … --host … --port …` (`mlx.ts:153-165`), so the stand-in must accept that argument list; or the test uses a `Deps` double whose `currentOpts()` names kind `mlx`, as `chat-routes.litert-lm-sampling.test.ts` does for `litert-lm`. Real mlx-lm sends usage only and never `timings`; the figure checks script timings, which exercises the llama.cpp branch of the stats.

### 0.4 CHEF-C-116: the extra pass keeps the round's figures (CHEF-C-099)

**Files and classes that change**

- `src/chat/generation-core.ts`: the extra pass (1055-1166) reads its stream into locals of its own (`passUsage`, `passTimings`, `passPromptTotal`, `passPromptCached`) instead of the turn's `finalUsage`, `finalTimings`, `lastPromptTotal` and `lastPromptCached` (today's overwrites at 1107, 1109 and 1116-1117). It still calls `ports.onUsage`, `d.manager.setLiveGen` and counts in flight exactly as today, so the machine-wide ledgers record it (CHEF-C-116). Its own figures are read and dropped, per the Assumption that its tokens are not added.
- `totalMs` stays `Date.now() - requestStart`, so CHEF-C-099.5 holds by today's code.
- New `src/chat/reply-stats.ts` (pure): `replyStats(kept, turn)` built from the stats block at 1220-1291 moved unchanged. It takes the kept round's usage, timings, prompt-progress fallbacks and output count, plus the turn's `totalMs`, `ttftMs`, `thinkMs`, `ctxMax`, model and the aborted and failed flags. The rule is then testable against `chef_turn_figures` tf-001 to tf-005 without a stream, and the new branch stays out of the 770-line function (CHEF-R15-RP-3, a proposal this plan depends on).
- Two points the stats rule cannot settle alone: tf-004 expects no generation speed for a kept round with no timings, while today's fallback derives one from the whole turn's time (CHEF-R15-SF-1; on mlx, which never sends timings, see CHEF-R15-SB-2); and "a fallback counting only that round's output" against today's turn-wide `liveOut` (CHEF-R15-SF-2). No code for either is written until the owner answers.

**Entry points**: a send on the `mlx` stub scripted round `{reasoning: 512}` with usage 900/800/512 and timings, extra pass `{reasoning: 40}` with 950/900/40; the stored reply through `GET /api/v1/conversations/:id`; the figures row (`StatsRow`, `MessageBubble.tsx:103-133`) and its tooltip (`Context: … / …`) before and after a reload.

### 0.5 CHEF-C-115: a reply with no answer says so (CHEF-C-098)

**Files and classes that change**

- `src/chat/generation-core.ts`: at the turn's end, `endedWithoutText = !aborted && !engineFailed && !stop && !restored && needsExtraPass(fullContent)`, computed after the extra pass with today's visible-text judge (`think-utils.ts` `needsExtraPass`, unchanged), and passed to `persistence.finalize` with the saved reply. A turn waiting for an approval has not ended and never reaches this point (CHEF-C-098.9).
- `GenerationPersistence.finalize`'s input gains `endedWithoutText?: true`. Only the chat's `replyPersistence.finalize` (`chat-generation.ts:99-111`) reads it: when the row holds no generation part (`db.getMessage(id).generationParts`), it stores `stats.noAnswer: true` with the content left as it is, and logs `[chat] turn ended with no answer conv=<id> message=<id>`. The routine and extension persistences ignore the field. The `done` frame already carries the finalised message, so "the turn stream's end says the same" is `done.data.message.stats.noAnswer` (CHEF-R15-SF-5 asks the owner to confirm this name and place, which API clients see).
- `src/chat/db.ts` `MessageStats` and `web/src/lib/chat-types.ts` `MessageStats`: `noAnswer?: boolean`. Stats are JSON in `messages.stats`; no migration. The restart reconcile (`abortUnfinishedReplies`, `{"aborted":true}`) never sets it, so a stopped reply stays unmarked (CHEF-C-098.6).
- The history sent to the model is built from `content`, which stays `""` (CHEF-C-098.3); nothing in the request builder reads `stats`.
- Web: new `web/src/screens/chat/chef-strings.ts` (`CHEF_STRINGS` holding `chef.reply.empty`, read through the parent's `MgenStringsProvider` fallback as `mgwf-strings.ts` is, so a test build can replace the entry, CHEF-C-098.10) and new `web/src/screens/chat/NoAnswerNotice.tsx`, rendering `<div data-testid="chat.reply.text" className="prose-tllm text-[15px] leading-[1.7] text-ink">` with the keyed text as plain text: the same element and classes as a normal reply's text. `MessageBubble.tsx` shows it when `message.stats.noAnswer && !hasWords && !hasGenerations`: in the last branch (1186) in place of today's empty prose div, and after the segments in the inline-calls branch (1176-1184). It therefore always sits after the reasoning disclosure and tool calls and before the figures row. Precedence over the "This message is empty." error card, for a marked reply with no reasoning either, is CHEF-R15-SF-4.
- The streaming bubble is untouched: the marker exists only once the turn is finalised, so no tab shows the notice while a reply streams, waits in its extra pass or waits for an approval.

**Entry points**: the composer (`chat.composer.input`, `chat.composer.send`), the turn stream's `done` frame, `GET /api/v1/conversations/:id`, a page reload and a second tab, the next send's engine request body, a `web_search` turn (`chat.tool_call`), Stop, an engine error (`chat.reply.error`), a generate turn with a part (`mgch.card`), an approval wait (`chat.tool_approval.bar`) and the browser's accessibility tree.

### 0.6 CHEF-C-070.4, CHEF-C-070.5 and the adjusted CHEF-C-107

No production change. CHEF-C-107's code is in (58a5f3c1). The Details route already answers MGCH-C-038.3's `{job, media}` (`src/chat/media/chat-media-routes.ts:35-56`), and the panel shows the ignored field and `name version` from the job record (`web/src/media/chat/ResultDetails.tsx:34-48`). The work is the test author's: the CHEF-C-070.2 characterisation (`src/chat/test/chef-workflow-details.characterisation.test.ts`) still reads a flat `workflow` and `ignored_fields` and so cannot pass against MGCH-C-038.3 (MGCH-R20-IMPL-1); its CHEF-C-070.4 replacement reads `details.body.job` and checks the panel through `mgch.result.details` and `mgch.result.details_panel`. The CHEF-C-070.3 block of `src/chat/test/chef-history.test.ts` (130-150) becomes CHEF-C-070.5, exempting the Details assertion lines MGCH-C-038.3 changed. If either new check fails on b4b68209 for a reason in production code, that is a new finding for `SPEC-FEEDBACK.md` before any change.

### 0.7 Short-default engine kinds: proposal for the owner to confirm (CHEF-C-114 Assumption)

What each local engine kind's server does with a chat request that names no reply length, and how TurboLLM launches it. "Read here" means the source was read in this pass from the copy installed at `~/.turbollm/engines/rapid-mlx/venv/lib/python3.12/site-packages/` (mlx-lm 0.31.3, mlx-vlm 0.7.2 and rapid-mlx 1.2.3 are all installed in that environment). "Upstream" means the project's known behaviour, not checked in this pass.

| Kind | With no `max_tokens` | Evidence | TurboLLM launch | Proposal |
|---|---|---|---|---|
| `mlx` | Ends at the server's `--max-tokens`, default **512**. Reads `max_completion_tokens`, then `max_tokens`, then the default. | Read here: `mlx_lm/server.py:1169-1172` and `:1841-1846` (`default=512`, "Default maximum number of tokens to generate"). The real-app runs ended every reply at 512 ("947+512 tokens", "885+512 tokens"). | `-m mlx_lm server --model --host --port` plus sampling flags (`src/engines/mlx.ts:153-165`); no `--max-tokens`. | **Mark.** |
| `mlx-vlm` | Ends at `MLX_VLM_MAX_TOKENS` or `DEFAULT_MAX_TOKENS`, **2048** in 0.7.2. | Read here: `mlx_vlm/server/schemas.py:20-21` (`get_server_max_tokens`) and `:687-690` (`max_tokens` field with that `default_factory`), `mlx_vlm/generate/common.py:22` (`DEFAULT_MAX_TOKENS = 2048`), `server/request_normalization.py:145-149`. Earlier releases had a smaller default (upstream, not checked). | `-m mlx_vlm.server --model --host --port` (`src/engines/mlx-vlm.ts:137-141`), no flag and no environment variable; installs unpinned `mlx-vlm` (`:86`). A reasoning model can spend 2048 tokens on reasoning: the same failure as mlx at 512. | **Mark.** |
| `rapid-mlx` | `rapid-mlx serve` with no `--max-tokens` uses **32768**; a request naming none gets that, with no thinking budget added because the base is not under 4096. | Read here: `rapid_mlx/cli.py:7735-7737` (`effective_max_tokens = … else 32768`), `rapid_mlx/service/helpers.py:1680-1710` (`_resolve_max_tokens`). The bare `python -m rapid_mlx.server` entry defaults to 4096 (`server.py:5220-5222`), which TurboLLM does not use. | `serve <model> --host --port` (`src/engines/rapid-mlx.ts:102-106`); installs unpinned `rapid-mlx`. | **Do not mark.** 32768 is fixed and is shorter than a context window above 32768, so it meets the definition's letter there, but no reply has been seen cut by it. Owner decides; marking it is low risk. |
| `koboldcpp` | Upstream: the OpenAI adapter takes `max_tokens` (or `max_completion_tokens`), else its `--defaultgenamt` launch default, a few hundred tokens. Exact value not verified (not installed here). | Upstream only. | No `--defaultgenamt` (`src/engines/koboldcpp.ts:166`, `:186-206`). | **Candidate.** Mark after a verification run on the release TurboLLM installs; not marked until then. |
| `litert-lm` | Runs to the context limit. | `src/engines/compat.ts:337-338` (a plain `max_tokens` is ignored "so a capped request would run to the context limit"); `src/engines/litert-lm.ts:421` sets `max_num_tokens` to the profile's context. | | Do not mark. |
| `llama-server`, `llamafile` | `n_predict` defaults to -1: until end of sequence or a full context. | Upstream llama.cpp server; the check names `llama-server` as the unmarked control. | | Do not mark. |
| `vllm`, `sglang` | vLLM fills the context left after the prompt; SGLang bounds an unset length by the context. | Upstream only. | | Do not mark. |
| `strata`, `turbollm-sdk` | Not known. | No evidence found in the repository or locally. | | Do not mark until evidence exists. |
| `laya`, `moshi-cpp` | Not chat completion engines (decision models; speech). | `catalog.ts:427-448`, `:623-632`. | | Not applicable. |

Proposed list: **`mlx` and `mlx-vlm`**, with `koboldcpp` added once verified. The list is a table flag, so a later change is one line.

### 0.8 Test IDs

All exist on the base and are listed in `specs/chat-engine-fixes/validation/test-ids.json`: `chat.composer.input`, `chat.composer.send`, `chat.message.assistant`, `chat.reply.text`, `chat.reply.error`, `chat.tool_call`, `chat.tool_approval.bar`, `mgch.card`, `mgch.result.details`, `mgch.result.details_panel`. The notice reuses `chat.reply.text`; no test ID is added.

### 0.9 Refactors this revision depends on (proposals)

- CHEF-R15-RP-2: move `messageText` from `litert-lm-request.ts` to `context-limit.ts` as `estimateRequestTokens` (small pure move; the LiteRT-LM tool-fit tests are the net).
- CHEF-R15-RP-3: extract the reply stats block into `reply-stats.ts` (pure move under the existing stats tests, then the kept-round change).
- Recorded only, not done here: CHEF-R15-RP-1 (one stream reader for the rounds and the extra pass) and CHEF-R15-RP-4 (an allow-list for chat sampling keys).

### 0.10 Run record (this step)

- `git merge --ff-only fix/chef-web-typescript` failed: the worktree started on origin/main with no commits of its own and a clean tree, so `git reset --keep fix/chef-web-typescript` was run; HEAD is b4b68209.
- `python3 -B run_dexter.py chat-engine-fixes --target web-typescript --full`: phase implementation, revision 15, contract revision 16.
- Read: the spec, checks, vectors and reference tools named in the brief; the daemon and web code listed above; the installed mlx-lm, mlx-vlm and rapid-mlx server sources.
- No test suite, type check, lint or other program was run. No criterion is claimed to pass.

## 1. Assessment

| Area | Files | Assessment |
|---|---|---|
| Chat routes | `src/chat/chat-routes.ts` (1 760 lines, one registration closure) | Weak. One god function, check-then-act on the slot, a swallowing `body()`, refusal bodies built in four places. RTMD splits it (section 9). |
| Tool loop | `src/chat/generation-core.ts` (1 507 lines; `runGenerationCore` about 770 lines) | Weak. RP-27 and RP-37 cover it. The parse change goes into a new pure function, so the loop gains no branch of its own. |
| Reply parser | `src/chat/parser.ts` | Healthy. Pure and small. Its hard-coded hold lengths are the only defect. |
| Chat media | `src/chat/media/*.ts` | Healthy, with three defects: module state (`forced-routes.ts` `underWay`), a SQL query in the port, and a fire-and-forget Retry follower. |
| Chat slot | `src/chat/chat-turns.ts` (387 lines) | Mostly healthy, but over the 300-line cap (CHEF-PLAN-RP-1). `claim` overwrites the holder unconditionally. |
| Telemetry | `src/telemetry/*.ts` | Weak. 20 catches swallow errors, file system and clock are not injected, and `daily-usage.ts` keeps a module-level cache (CHEF-PLAN-RP-2). |
| Skills | `src/agents/skill-jobs.ts`, `distiller.ts`, `agent-routes.ts` (learn-folder), `skills.ts` (`importSkillsFromFolder`) | Weak. A catch-all becomes "no skill". The tasks are detached IIFEs that report only when a task ID exists. |
| Image engine | `src/media/backend/comfyui/*.ts`, `src/media/queue/job-runner.ts` | Healthy structure. The error model is untyped, the built-in graph is dead code, and the test-only override still exists. |
| Availability | `src/media/media-jobs.ts`, `backend/forwarding/forwarded-jobs.ts`, `media-status.ts`, `queue/backend-starter.ts`, `media-module.ts` | Healthy modules. Ownership is split: two publishers and a third copy in the status board. |
| Auth and web access | `src/auth.ts` (1 374 lines), `web/src/lib/config-access.ts`, `media/workflows/use-workflow-access.ts`, `screens/models/DownloadsPanel.tsx` | `auth.ts` is weak (RP-8). The web hooks are healthy apart from one wrong inference. |

The quality profile (`.dexter/quality/web`) ratchets findings per file. Every legacy file above already carries size and complexity findings, so an edit must not add one. All new logic therefore goes into new small modules, listed per change below, and the legacy files only call them.

## 2. Change order, commits and what each commit may touch

CHEF-C-100 fixes the order. Each change is two commits. The first is test-only: the test author's characterisation tests, which pass on the base. The second is the change itself, with notes that list every characterisation test it alters and the CHEF fix criterion that names the new outcome (CHEF-C-001.2). Characterisation tests drive HTTP routes or modules that exist on the base, so `inspect:chef-characterisation-commits` can run them against be04395b.

| # | Change | Proposal | Criteria |
|---|---|---|---|
| 1 | Generate tools import their types | chat cont. RP-56 | CHEF-C-002.2, CHEF-C-111 |
| 2 | The media port asks the repository | chat cont. RP-54 | CHEF-C-095, CHEF-C-110 |
| 3 | One-step slot claim and the forced-send registry | RP-38 with RP-36 | CHEF-C-050 to CHEF-C-053, CHEF-C-105 |
| 4 | Unparseable tool arguments | chat RP-33 | CHEF-C-020, CHEF-C-021, CHEF-C-102 |
| 5 | Parser hold from tags | RP-34 | CHEF-C-030, CHEF-C-031, CHEF-C-103 |
| 6 | One chat refusal body | RP-32 | CHEF-C-010, CHEF-C-011, CHEF-C-101 |
| 7 | Telemetry, then skills, then distiller | RP-35 | CHEF-C-040 to CHEF-C-044, CHEF-C-104 |
| 8 | Image engine error kinds | workflows RP-33 | CHEF-C-060 to CHEF-C-063, CHEF-C-106 |
| 9 | One workflow path | workflows RP-34 | CHEF-C-070, CHEF-C-071, CHEF-C-107 |
| 10 | One availability owner | workflows RP-35 | CHEF-C-080, CHEF-C-081, CHEF-C-108 |
| 11 | Configuration access from the credential | workflows RP-46 | CHEF-C-090, CHEF-C-091, CHEF-C-109 |

CHEF-C-002 and CHEF-C-100 cover every change. The branch is never merged to main.

## 3. Per change: files, classes, entry points and seams

### 3.1 RP-56: generate tools import their types (CHEF-C-111)

- `src/tools/turn-tool.ts`: export `TurnToolCall` (the third `run` parameter) and `TurnToolOutcome` (its resolved answer), both derived from `TurnTool`.
- `src/chat/media/generate-tools.ts`: delete the two `type` declarations between the imports (lines 9 and 10) and import the two types.
- Entry point: `inspect:chef-types-imported`, which reads the module statements, then the type check and lint. No runtime test.
- Characterisation: none is needed. The test-only commit can carry a tsc-level assertion test if the test author wants one.

### 3.2 RP-54: the media port asks the repository (CHEF-C-095, CHEF-C-110)

- `src/media/store/media-repository.ts` (227 lines): add `chatReferencesMedia(conversationId, mediaId): boolean`, a `media_refs` join `messages` read next to `messageExists`.
- `src/chat/media/chat-media-port.ts`: `chatReferencesMedia` calls `this.media.store.repo.chatReferencesMedia(...)` and drops `this.d.db.handle`. The port keeps `d` for `apiCredential`.
- Entry points:
  - `POST /api/v1/conversations/:id/messages` with a model-script `generate_image` call naming `input_image: media:<id>` (CHEF-C-095.1, CHEF-C-095.2).
  - The same through a forced send (`/image` with `input_image`).
  - `inspect:chef-media-port-no-query` (CHEF-C-095.3).
- Existing rigs: `src/chat/media/test/test-support/chat-media-rig.ts`. Characterisation is CHEF-C-095.1 and CHEF-C-095.2 on the base.

### 3.3 RP-38 with RP-36: one-step claims (CHEF-C-050 to CHEF-C-053, CHEF-C-105)

**Slot.** `src/chat/chat-turns.ts`:
- `claim(convId, ac, replyId)` becomes the one claim operation. In one synchronous step it either takes the slot, or leaves the current holder in place and answers it.
- The answer is a result, not null: `{ taken: true } | { heldBy: AbortController }`.
- `claimForCompaction(convId, ac)` gets the same shape.
- The existing call sites in tests ignore the return value and only claim free slots: `chat-turns.test.ts`, `boot.*-wiring.test.ts`, `active-work.test.ts`, `chat-routes.fork.test.ts`. They stay valid unaltered.
- `inflightRefusal(c, d, convId, text)` becomes a reader of the claim's `heldBy` answer, the existing 409 body for that holder: `generation_in_flight` with the route's text, or `compaction_in_progress`.

**Routes.** `src/chat/chat-routes.ts`. RTMD moves these into its persist step and chat route support module (section 9).
- **Send:** generate the placeholder ID first (`randomUUID()`, as `forced-routes.ts` already does), call `claim` in place of the busy read, then add the question and placeholder rows, passing that ID to `addMessage(..., { id })`.
  - If a row insert throws, release the claim before rethrowing.
  - The claim stays after `attachments.save`, as today (CHEF scope: a busy-refused send's files are left to the janitor). See CHEF-PLAN-SF-4.
- **Continue (regenerate and edit):** claim before the first write (`branchEditedQuestion`, `deactivateMessage`). The refusals ahead of it keep their order.
- **Compact:** `claimForCompaction` answers the holder in place of `inflightRefusal` followed by `claimForCompaction`.
- **Legacy `/regenerate`:** it only reads (busy, then deactivate, both synchronous), and the spec names it under "regenerate". It keeps the read because it takes no slot. That choice is recorded as CHEF-PLAN-SF-10.
- **Test seam `delay_before_claim_ms`:** an optional `beforeClaim?: () => Promise<void>` port on the `ChatTurns` constructor options. Production boot passes none. The send route awaits it before the claim. A test passes it through `BootOptions` or the `ChatTurns` test instance. The test author chooses which; the plan names the port only.

**Forced-send registry.** New file `src/chat/request-key-claims.ts` (about 40 lines), class `RequestKeyClaims`:
- `claim(key)` answers, in one synchronous step, either `{ runs: release }` or `{ waits: Promise<void> }`.
- A waiter re-claims after the earlier send ends.
- A key is dropped when its send ends.
- The class knows nothing about media.

Wiring:
- `ChatTurns` holds one instance, `readonly requestKeys = new RequestKeyClaims()`. `bootDaemon` builds one `ChatTurns` per daemon (`boot.ts:266`), next to the chat in-flight state.
- `Deps` gains no member, because 23 test files build `Deps` by hand with `new ChatTurns()` and test files are read-only. This is recorded as CHEF-PLAN-SF-9.
- `src/chat/media/forced-routes.ts`: delete `underWay` and rewrite `once()` as a loop:
  1. claim;
  2. on `waits`, await, then go to step 1;
  3. on `runs`, read the stored key, replay it if found, otherwise run the fresh send;
  4. release in `finally`.

  The stored-key lookup stays the fallback after a restart (CHEF-C-053.2). The parent's job request key still makes one job.

Entry points:
- `POST /api/v1/conversations/:id/messages`, `/continue` and `/compact`.
- Forced sends with `requestKey`.
- Two daemons through `src/test-support` boot (CHEF-C-053.3).
- `inspect:chef-registry-in-wiring`.

Characterisation: CHEF-C-050.1, CHEF-C-050.2, CHEF-C-052.1 and CHEF-C-052.2 pass on the base. CHEF-C-051.2, CHEF-C-053.1 and CHEF-C-053.4 are fix criteria.

### 3.4 Chat RP-33: unparseable tool arguments (CHEF-C-020, CHEF-C-021, CHEF-C-102)

- New `src/chat/tool-arguments.ts`, a pure function `readToolArguments(name, text): { args: Record<string, unknown> } | { error: string }`.
  - Empty text gives `{}`.
  - Text that parses gives today's cast, so a non-object JSON value keeps today's handling (scope).
  - A `SyntaxError` gives `string:chef.tool.args_not_json` filled with the tool name, the parser message and `text.slice(0, value:chef.tool_args.excerpt_chars)`.
- The string and the value live in a new `src/chat/chef-strings.ts`, or the chat strings table if the test author's tests name one.
- `src/chat/generation-core.ts`, round loop at line 838: after `throwIfAborted`, call it. On `{ error }`:
  - emit `tool_call` `{ status: 'error', result }`;
  - push `allToolCalls` with `error`;
  - push the `role: 'tool'` message and `settled`;
  - `continue` to the next call.
  
  The loop gains no other branch. `beforeToolCall`, the allow-list, approval and the tool are never reached for that call.
- No log line holds the text. The only log of argument text stays the existing prompt log (`chat-upstream` request logging), which already follows the "Log prompts and responses" setting.
- Entry points: model-script tool-call scripts through `POST /messages`, the web reply `chat.tool_call.failed` (`MessageBubble.tsx:378`) and `chat.tool_approval.bar`, the job list, and a `web_search` stub.
- Characterisation: CHEF-C-020.1 and CHEF-C-020.2.

### 3.5 RP-34: parser hold from tags (CHEF-C-030, CHEF-C-031, CHEF-C-103)

- `src/chat/parser.ts`:
  - A tag table `REPLY_TAGS: readonly ReasoningTag[]`, where `ReasoningTag = { open, close, final? }`, replaces the hard-coded `<think>` and channel logic.
  - `initParseState(tags = REPLY_TAGS)` keeps the list in the state. This is the seam CHEF-C-031.4 and vector rh-013 need.
  - `ParseState` gains `windowRead` (characters received while in `initial`) and `tags`. Callers build the state only through `initParseState` and `releaseHeld` (`generation-core.ts:23`).
- **Initial phase:**
  - Search the unreleased text for the earliest opener, as today, because an opener anywhere in the buffered text counts (rh-018).
  - If none is found and `windowRead > longestOpener - 1`, close the window and release everything (today's rule).
  - Otherwise release all but the longest end that is a proper prefix of an opener.
  - Holds are computed by a helper `heldTailLength(text, tags)`. No number is written.
- **Reasoning phase:** hold the longest end that is a proper prefix of this tag's closer.
- **skipFinal phase:** keep today's rule (hold while the buffer is a proper prefix of the final marker). It is already computed from the tag. Keeping it is required by CHEF-C-030; see CHEF-PLAN-SB-1.
- **The copied-note hold** (`withoutCopiedNotes`, `interruption-marks.ts`) is unchanged.
- Entry points: `feedChunk`, `flushState` and `releaseHeld` for the vectors. The fixture equivalence test loads the base parser (a copy from the base commit in the test-only commit) beside the final one. The web flow uses model-script `hold: true` with `chat.reply.text`.
- Characterisation: CHEF-C-030.1 to CHEF-C-030.6 pass on the base. CHEF-C-031 is the fix.

### 3.6 RP-32: one chat refusal body (CHEF-C-010, CHEF-C-011, CHEF-C-101)

- New `src/chat/chat-refusal.ts`:
  - `chatRefusalBody(code, message)` gives `{ error: { code, message } }`.
  - `mediaRefusalBody(parentBody)` gives `{ error: { code: category, message: reason, category, reason, reason_key: <parent code>, fields?, capability?, machine? } }`.
  - `chatRefusalStatus(category)` reads the parent's status map, which closes CHEF-RP-3. That map is exported from `src/media/http/refusal.ts`, and `failureBody` stays unchanged.
- Callers:
  - `chat-routes.ts` `err()` and `forcedResponse`;
  - `forced-send.ts` `forcedRefusal` (its `REFUSAL_STATUS` is deleted);
  - `chat-media-routes.ts` `refusal()` (its `STATUS` is deleted);
  - the 404 built inline in `forced-routes.ts:42`.
- The media routes keep `refuse()` and `failureBody()` byte-equal (CHEF-C-011.6).
- **Status default:** a category missing from a chat map answers 503 today, and the parent's map answers 400. Taking the parent's map would change statuses that CHEF-C-011 does not name. The plan keeps each chat route's current status per category by passing today's chat default, so CHEF-C-011's "status is as today" holds. The CHEF-RP-3 merge waits for the owner (CHEF-PLAN-SF-13).
- **Web:** no production change is needed. `lib/mgch-api.ts` `refusalOf` already reads `category ?? code` and `reason ?? message`. `lib/chat-api.ts` (`sendMessage`, `continueConversation`) reads `message`, so CHEF-C-011.8 follows from the daemon body.
- Entry points:
  - the send, continue and part Retry routes;
  - `POST /api/v1/media-generation/jobs`;
  - the web `ChatScreen` with `chat.composer.*`, `chat.message.regenerate`, `chat.message.edit`, `chat.message.edit_save`, `mgch.card.retry`, the `mgch.panel.*` IDs and the live region.
- Characterisation:
  - CHEF-C-010.1, CHEF-C-010.2, CHEF-C-011.6 and CHEF-C-011.7 pass unchanged.
  - CHEF-C-011.5 is recorded on the base: the old `code` is saved for comparison.
  - The base web test that pins "Request failed with status 429." is altered by this change and listed in its notes under CHEF-C-011.8.

### 3.7 RP-35: telemetry, skills, distiller (CHEF-C-040 to CHEF-C-044, CHEF-C-104)

Three sub-commits in the order the spec gives, each after its own test-only commit.

**Telemetry.**
- New `src/telemetry/failure-log.ts`, class `TelemetryFailureLog`:
  - constructor `(clock: () => number, write: (line) => void)`;
  - `unexpected(operation, error)` writes `[telemetry] <operation> failed: <name>: <message>` at most once per operation every `value:chef.telemetry.log_interval_s`. The interval restarts from the last line written (vector lg-004).
  - New `src/telemetry/expected-errors.ts`, `isExpectedFileError(e)`: `ENOENT`, `EACCES`, `EPERM`, `ENOTDIR` and `SyntaxError` from JSON reads.
- The catches in `queue.ts`, `uploader.ts`, `consent.ts`, `daily-usage.ts`, `ledger.ts`, `log.ts` and `emit.ts` keep today's outcome for an expected error. For anything else they call `failureLog.unexpected(op, e)`, and they never rethrow.
- **Upload failures:** the real `httpTransport` turns a network failure (a fetch `TypeError` or a timeout `AbortError`/`TimeoutError`) into `false`, a failed upload with no log line (fo-005). Any throw that reaches `flush` is then unexpected and logged (fo-006, CHEF-C-041.1).
- **Wiring:** `boot.ts` builds one `TelemetryFailureLog` per daemon (the system clock and `console.warn`) and passes it to `flush`, the `Emitter`, `sendConsentChoice` and the queue calls, as a trailing optional parameter. Existing tests call these without it and keep passing. The default is a logger that writes to `console.warn` with the system clock.
- **Queue fault-injection seam:** an optional `TelemetryFiles` port (`readdir`, `readFile`, `writeFile`, `rm`) on `readQueue`, `enqueue` and `remove`, defaulting to `node:fs`.
- `ingest.ts` (the Cloudflare Worker) is held back, pending CHEF-PLAN-SF-5.

**Skills.**
- `src/agents/skill-jobs.ts`: the catch fails the task with `e instanceof Error ? e.message : String(e)` and logs `console.error('[skills] skill_from_conversation <taskId> failed', e)`, which carries the stack for an error object (CHEF-C-043.2, CHEF-C-043.3).
- Fault-injection seam for "the skill task's model answer read": the distiller's model call through an optional `complete` port on `distillFromConversation`, defaulting to `jsonCompletion`. The test author picks the final name.

**Distiller.**
- `src/agents/distiller.ts` `distill`:
  - the catch keeps only `SyntaxError` from `JSON.parse` (no skill);
  - everything else is rethrown;
  - `jsonCompletion`'s `{ error }` answer stays the engine refusal (CHEF-C-042).
- `collectFolderFiles` skips `isExpectedFileError` (shared, moved to `src/util/expected-fs-errors.ts`) and rethrows anything else. The learn-folder task in `agent-routes.ts:165` then fails with the message and logs it with its stack (CHEF-C-044.2).
- Fault-injection seam for "the learn-folder file read": an optional `readFile` port on `distillSkillsFromFolder`.
- `skills.ts` `importSkillsFromFolder` is held pending CHEF-PLAN-SF-6.

Entry points:
- `flush(dataDir, level, transport)` and `readQueue(dataDir)` with the injected transport or files;
- a chat turn through `POST /messages` with a read-only telemetry folder;
- `POST /api/v1/conversations/:id/save-skill`, the `save_skill` tool, `POST /api/v1/skills/learn-folder` and the `agentTasks` state;
- the log probe.

### 3.8 Workflows RP-33: image engine error kinds (CHEF-C-060 to CHEF-C-063, CHEF-C-106)

- `src/media/backend/comfyui/comfyui-client.ts`:
  - `ComfyUnreachable` for a connection failure or a past deadline. A fetch rejection is wrapped, including an `AbortSignal.timeout` `TimeoutError`.
  - `ComfyRefusal` replaces today's class: `status`, `errorType`, `nodeIds`, with the message built only from those. The `text.slice(0, 300)` quoting goes.
  - `uploadImage` throws `ComfyRefusal(status, 'upload')` on a non-success answer (CHEF-C-061).
  - `queuePrompt` throws `ComfyRefusal` for a non-success answer or a missing `prompt_id`.
  - The prompt-ID and error-type readers go in a new pure module, `comfyui-refusal.ts`.
- `comfyui-backend.ts` `accept`:
  - if the upload succeeded and `queue` throws `ComfyUnreachable`, ask the engine to delete the upload (`removeInput` already logs a failed delete with the upload's name, CHEF-C-062.2), then rethrow;
  - `ComfyRefusal` keeps today's path: delete the upload and emit `backend_failed`.
- `src/media/queue/job-runner.ts`, the `run` catch: `ComfyUnreachable` maps to `backend_unreachable`, `ComfyRefusal` to `backend_failed` with its message, and any other error to `backend_failed`, logged with its stack (`console.error`).
  - The runner must not import ComfyUI types. The kinds go into `src/media/backend/contract.ts` as `BackendUnreachable` and `BackendRefused`, which the ComfyUI classes extend. The test-backend (`src/media/test/test-support/test-backend.ts`) stays untouched.
- **Test seams:**
  - The prompt deadline "shortened for the test build": `ComfyClient` takes `{ callDeadlineMs }`, passed through `MediaBootOptions.comfyDeadlines` (test-only, beside `workflowManifest`).
  - The "image engine client call" fault: `MediaBootOptions.backends.comfyui` already lets a test hand its own backend, or a wrapper over `ComfyClient` can be injected the same way. The test author picks one.
- Entry points: `POST /api/v1/media-generation/jobs`, the job read, comfy-stub scripts and the log probe.
- Characterisation: CHEF-C-060.1 and CHEF-C-060.2 pass on the base.

### 3.9 Workflows RP-34: one workflow path (CHEF-C-070, CHEF-C-071, CHEF-C-107)

- **Test-only commit, done first by the test author:** move `src/media/test/jobs-lifecycle.test.ts` MGEN-C-013.4 (line 180) and `src/chat/media/test/api-details.test.ts` MGCH-C-038.2 (line 41) from `workflows: [IGNORES_NEGATIVE_PROMPT]` to a manifest workflow through `workflowManifest`, with assertions unchanged. A "third image URL test" is not found (CHEF-PLAN-SF-1). Also drop `TestWorkflow` from `media-daemon.ts` and `chat-media-rig.ts`.
- **Change:**
  - Delete `src/media/queue/workflows.ts` (`legacyWorkflows`, `ignoredFields`, `legacyResolved`) and `src/media/backend/comfyui/comfyui-graph.ts`.
  - Remove `MediaBootOptions.workflows`, `MediaModuleOptions.legacyWorkflows`, the `legacy` option of `WorkflowsModule` and `CatalogResolver`, and `legacyIntake`.
  - `comfyui-backend.ts` `accept`: a job with no fixed graph fails `backend_failed` before any upload or prompt (CHEF-C-071.3), through the backend's own `failure` event.
- **Test seam for CHEF-C-071.3:** "a job record with no graph fixed on it" can only reach the local backend through a resolver that fixes none. The forwarding `PASS_THROUGH_RESOLVER` never reaches a local backend. The seam is therefore a direct `ComfyBackend.accept(job, inputs, null)` drive in a unit test, or the test author's injected resolver.
- Entry points: `POST /jobs` with `negative_prompt`, the job record, Details (`mgch.result.details`, `mgch.result.details_panel`), comfy-stub prompt capture and `inspect:chef-no-builtin-graph`. The shipped manifest JSON names `v1-5-pruned-emaonly.safetensors` as data; see CHEF-PLAN-SF-12.

### 3.10 Workflows RP-35: one availability owner (CHEF-C-080, CHEF-C-081, CHEF-C-108)

- New `src/media/availability-owner.ts`, class `AvailabilityOwner`:
  - constructor `(events: MediaEventSink)`;
  - `observe(view: AvailabilityView): void` records the view and publishes `mgen.availability` when the state differs from the last one, comparing state only as today (CHEF-PLAN-SF-8);
  - `current(): AvailabilityView | null`;
  - it is the only `events.publish({ name: 'mgen.availability' })` in the source.
- `media-module.ts` builds it and hands it to `MediaJobs` and, through `ForwardingOptions`, to `ForwardedJobs`.
  - `MediaJobs.availability()` and `noteAvailability()` call `owner.observe` and drop `lastAvailability`.
  - `ForwardedJobs.availability()` does the same.
  - `BackendStarter` keeps calling `jobs().noteAvailability()` and `availability()`.
- `MediaStatusBoard`:
  - drops its own `availability` field and its `event()` copy;
  - `read()` probes through `jobs.availability()`, which reports to the owner, then composes from `owner.current()`;
  - `known()` composes from `owner.current()` and starts a read when it is null, as today.
- The watch (`availability-watch.ts`) and its schedule are unchanged.
- Web: no production change. `lib/mgen-queries.ts` and `lib/mgen-stream.ts` already keep one status query changed in place, and the chip, status panel and setup card all read it.
- Entry points: `GET /api/v1/events`, `GET /api/v1/media-generation/status` and `/availability`, `POST /jobs`, `link-pair` for forwarding, `inspect:chef-one-availability-publisher`, and the web `mgen.status.chip`, `mgen.status.panel`, `mgen.status.backend_state`, `mgch.panel`, `mgch.setup_card` and `mgch.setup_card.message`.
- Characterisation: CHEF-C-080.1 and CHEF-C-080.2 pass on the base.

### 3.11 Workflows RP-46: configuration access from the credential (CHEF-C-090, CHEF-C-091, CHEF-C-109)

**Daemon.**
- New `src/api/auth-routes.ts`, `registerAuthRoutes(app, d)`, called from `registerApi` (`src/api/routes.ts`). `GET /api/v1/auth/whoami` answers `{ capabilities }`:
  - a remote-grant key on the ingress gets `LINK_CAPABILITIES.filter((cap) => hasCapability(resolved, cap))`;
  - every other admitted caller (host page, identity login, ungranted key, open LAN) gets every capability, which is what `lanAuth` grants them today (CHEF-PLAN-SF-7).
  - Grant-carrying non-remote keys never reach `/api/v1` (`verifyKeyValue`'s facade-only rule).
  - The capability computation goes in a pure helper, `src/auth-capabilities.ts`.
- `src/auth.ts` `lanAuth`:
  - today `requiredCapability` returns null for an unmapped path, and null is deny, so a remote token would be refused.
  - Add one admitted-only path check ahead of the capability check: `if (c.req.path === WHOAMI_PATH) return remoteGrant.run(true, next)`.
  - Admission itself (`verifyPresentedKey`, 401) is unchanged (CHEF-C-090.3).

**Web.**
- `web/src/lib/api.ts` gets `getWhoami()`.
- `web/src/lib/config-access.ts` `useConfigAccess()` uses query `['auth', 'whoami']` with `staleTime: Infinity` and `retry: false`, read once per session:
  - pending gives `unknown`;
  - success with `config:write` gives `write`;
  - anything else, error included, gives `none`.
- `use-workflow-access.ts` and `DownloadsPanel.tsx` are unchanged as callers.

**Test support.** The web fake daemons (`web/src/test/mgen-fake-daemon.ts`, `mgwf-fake-daemon.ts`) must answer whoami for their credentials, or existing workflow and download tests lose their write actions. This is test-author work in the test-only commit (CHEF-PLAN-SF-11).

**Entry points:** the whoami route as host, remote `config:read`, anonymous and revoked callers. Web: `mgwf.section`, `mgwf.import.action`, `mgwf.workflow.item`, `mgwf.workflow.edit`, `downloads.item`, and net-capture of the whoami request count.

**Characterisation:** CHEF-C-091.3 (a failed read shows read-only) passes on the base.

## 4. Test IDs

All IDs come from `specs/chat-engine-fixes/validation/test-ids.json`, and each exists on the base:

- `chat.composer.input`, `chat.composer.notice`, `chat.composer.send`
- `chat.message.assistant`, `chat.message.user`, `chat.message.edit`, `chat.message.edit_save`, `chat.message.regenerate`
- `chat.reply.text`, `chat.tool_approval.bar`, `chat.tool_approval.allow_once`, `chat.tool_call.failed`
- `downloads.item`
- `mgch.card.retry`, `mgch.panel`, `mgch.panel.open`, `mgch.panel.close`, `mgch.panel.prompt`, `mgch.panel.steps`, `mgch.panel.generate`, `mgch.panel.field_error`
- `mgch.result.details`, `mgch.result.details_panel`, `mgch.setup_card`, `mgch.setup_card.message`
- `mgen.status.chip`, `mgen.status.panel`, `mgen.status.backend_state`
- `mgwf.section`, `mgwf.import.action`, `mgwf.workflow.item`, `mgwf.workflow.edit`

No test ID is added. Toasts are read from the live region.

## 5. Characterisation order

Each list below is the test-only commit for its change in section 2.

1. RP-56: none (inspection).
2. RP-54: CHEF-C-095.1, CHEF-C-095.2 (tool call and forced send).
3. RP-38 and RP-36: CHEF-C-050.1, CHEF-C-050.2 (send, continue regenerate, compaction), CHEF-C-052.1, CHEF-C-052.2, CHEF-C-051.1 (with images, run 20 times).
4. Chat RP-33: CHEF-C-020.1, CHEF-C-020.2.
5. RP-34: CHEF-C-030.1 to CHEF-C-030.6, plus the base parser copy for the fixture equivalence.
6. RP-32: CHEF-C-010.1, CHEF-C-010.2, CHEF-C-011.6, CHEF-C-011.7 and the base half of CHEF-C-011.5, plus the web readers' base runs (rr-001 to rr-011).
7. RP-35: CHEF-C-040.1 to CHEF-C-040.3, CHEF-C-041.4 (no line), CHEF-C-042.1 to CHEF-C-042.3, CHEF-C-044.1.
8. Workflows RP-33: CHEF-C-060.1, CHEF-C-060.2.
9. Workflows RP-34: the two parent tests moved to the manifest seam, and CHEF-C-070.1, CHEF-C-070.2 through the manifest seam.
10. Workflows RP-35: CHEF-C-080.1, CHEF-C-080.2.
11. Workflows RP-46: CHEF-C-091.3, plus the fake-daemon whoami answers.

## 6. Refactors the plan depends on (proposals)

None blocks the plan. These small extractions happen inside the changes above:

- `RequestKeyClaims` (3.3);
- `readToolArguments` (3.4);
- `heldTailLength` (3.5);
- `chat-refusal.ts` (3.6);
- `TelemetryFailureLog` and `isExpectedFileError` (3.7);
- `comfyui-refusal.ts` and the backend error kinds in `contract.ts` (3.8);
- `AvailabilityOwner` (3.10);
- `auth-capabilities.ts` and `auth-routes.ts` (3.11).

Larger work found while reading is filed as CHEF-PLAN-RP-1 to CHEF-PLAN-RP-6 in `REFACTOR-PROPOSALS.md`. None is in this diff.

## 7. Seams added for tests (production behaviour unchanged)

| Seam | Where | Default in production |
|---|---|---|
| `beforeClaim` | `ChatTurns` options | none |
| `TelemetryFailureLog` clock and write | `boot.ts` wiring | system clock, `console.warn` |
| `TelemetryFiles` | `telemetry/queue.ts` | `node:fs` |
| `complete` | `distillFromConversation` | `jsonCompletion` |
| `readFile` | `distillSkillsFromFolder` | `node:fs` |
| `comfyDeadlines` | `MediaBootOptions` | today's 30 s and 120 s |

## 8. Run record

What was run in this planning pass:

- `git merge --ff-only dexter/chat-engine-fixes-web-typescript`: HEAD is be04395b.
- `python3 -B run_dexter.py chat-engine-fixes --target web-typescript --full`: phase implementation, contract revision 8, 90 criteria.
- A `tsx` probe of `src/chat/parser.ts` on the base (CHEF-PLAN-SB-1).
- The main checkout's `turbollm/node_modules` and `turbollm/web/node_modules` are linked into the worktree, untracked.

No test suite, type check or lint was run. No criterion is claimed to pass.

## 9. Overlap with route-modules and error-surfacing, and build order

The route-modules plan was not yet committed on `dexter/route-modules-web-typescript` when this was written. The table is drawn from `specs/route-modules/common.md` and `specs/error-surfacing/common.md`, and from the code those criteria touch.

| File | chat-engine-fixes | route-modules | error-surfacing | Conflict risk |
|---|---|---|---|---|
| `src/chat/chat-routes.ts` | `err`, `forcedResponse`, the send, continue and compact claim, the in-flight refusal | Split into per-group modules and a send-turn service. `err`, `inflightRefusal` and `forcedResponse` move to a chat route support module. `body()` gets the malformed-JSON answer. Side calls are logged. | none | High |
| `src/chat/chat-turns.ts` | `claim` and `claimForCompaction` results, `requestKeys`, `beforeClaim` | RTMD-C-108: side-work failures reach the queue (`afterReplyCall` and `side-work.ts`) | none | Medium |
| `src/chat/media/forced-routes.ts` | `once` and the registry, the 404 body | Its callers move (the send's validate step, continue) | none | Low |
| RTMD characterisation corpus (test data) | CHEF-C-011 changes forced refusal bodies on send and continue. CHEF-C-031 changes how delta frames are split on stream cases. | Records on the base and allows only RTMD-C-011 diffs (RTMD-C-011.8) | none | High, as test data (CHEF-PLAN-SF-3) |
| `src/media/media-module.ts` | The owner's wiring, removing `legacyWorkflows` | none | Stop waits for the delete-flush task (ERRS-C-006.6, ERRS-C-103), which makes `stop` async | Medium |
| `src/media/backend/forwarding/forwarding.ts` | Passes the owner into `ForwardedJobs` | none | One flush task, link-return reconciliation, link-state report (ERRS-C-103 to ERRS-C-105) | Medium |
| `src/media/backend/forwarding/forwarded-jobs.ts` | `availability()` reports to the owner | none | ERRS-C-011.6 keeps restored jobs as they are (likely untouched) | Low |
| `src/media/backend/forwarding/host-connection.ts` | none (see CHEF-PLAN-SF-8 on whether a `down` report should feed the owner) | none | `down` and `opened` reports | Low |
| `src/boot.ts` | `TelemetryFailureLog` wiring | none expected | Attachment janitor run and stop ordering | Low |
| `src/auth.ts` | `lanAuth` whoami admission | RTMD-C-105 uses the existing credential hold (`holdOpen`). A change is possible if the hold needs a hook. | none | Low |
| `src/chat/generation-core.ts` | The parse point in the tool loop | Possibly none (RTMD-C-103 calls `runGeneration` unchanged) | none | Low |
| `src/chat/attachment-janitor.ts` | none. CHEF relies on it for busy-refused files. | none | Fails closed on malformed rows (ERRS-C-107) | None (behavioural coupling only) |
| `src/media/http/media-events.ts` | none (the watch `join` stays) | none | Relay write failures (ERRS-C-007) | None |
| `web/src` | `lib/config-access.ts`, `lib/api.ts` | none | The chat import warn line (ERRS-C-008) | None |

**Recommended build and merge order:**

1. **route-modules first.** It is the structural move with the largest footprint, and its corpus must be recorded and replayed green on the base before any answer changes. Every CHEF chat-route edit is small and moves cleanly onto the split modules. The reverse would force RTMD to split a file CHEF had just edited.
2. **error-surfacing second, or in parallel with route-modules.** It shares no chat-route file with RTMD. Merging it before CHEF's workflows RP-35 means `media-module.ts` and `forwarding.ts` are resolved once.
3. **chat-engine-fixes last.** Build RP-56 and RP-54 now, since they share no file with the other two. Then merge the route-modules branch into the CHEF branch before RP-38 and RP-36, and merge error-surfacing before workflows RP-35.

   This keeps CHEF-C-100's order and CHEF-C-002.3, because the branch still descends from the nsfw-blur branch. CHEF's characterisation tests must drive HTTP and module entry points that exist on both be04395b and the RTMD result, never RTMD's new module paths, so they still run on the base (CHEF-C-001.1).

   After CHEF's RP-32 and RP-34, the RTMD corpus cases they change must be updated as named differences (CHEF-PLAN-SF-3).

## Suspected bugs

### Revision 18 sweep (CHEF-R18-SB-1 to CHEF-R18-SB-3)

Swept: `callChatUpstream` and its log capture, `drainOpenAiSseForLog`, the Requests panel's row label, the round loop's and the extra pass's usage, timings and abort handling, `reply-length.ts`, `reply-stats.ts`, `chef-strings.ts`. None is fixed by revision 18's criteria. Nothing was run to reproduce them; each "Reproduce" is the proposed check.

#### CHEF-R18-SB-1: A finished request with no status is shown as "pending" in the Requests panel

- **Where:** `turbollm/web/src/screens/engines/RequestsPanel.tsx:68-69` (`entry.status === null ? 'pending' : …`).
- **Today:** an entry finalized with `status: null` and an error (`engine_unreachable` from `callChatUpstream`, and after CHEF-C-117 a Stop before the headers) is labelled "pending" in grey for good; its error message is never shown in the row.
- **Why it looks wrong:** the daemon treats the entry as finished (it has an error); the panel says it is still running.
- **Reproduce:** stop the engine process, send a chat message with the request log on, open Engines > Requests: the row reads "pending".
- **Severity:** low (developer panel). **Recommendation:** fix later; fix now only if the owner wants CHEF-C-094.7's before-headers case to read as stopped in the panel.

#### CHEF-R18-SB-2: The request log's time to first token ignores mlx reasoning

- **Where:** `turbollm/src/observability/request-log.ts:309-313` (`delta.content || delta.reasoning_content`).
- **Today:** mlx-lm streams reasoning as `delta.reasoning`, which the chat loop reads (`reasoning_content ?? reasoning`) and the log does not, so a reasoning reply's logged TTFT is the time to its first answer token, or null when it has none.
- **Why it looks wrong:** the log's TTFT for a request disagrees with the chat's own reading of the same stream.
- **Reproduce:** `mlx` stub, `{reasoning: 300}` over 3 s then `{text: "Hi"}`; `GET /api/v1/requests`: `ttftMs` is about 3000, not the first chunk's time.
- **Severity:** low. **Recommendation:** fix later (one more field in the drain; the gateway's live counter has the same gap).

#### CHEF-R18-SB-3: A silent last round without an extra pass shows an earlier tool round's figures

- **Where:** `turbollm/src/chat/generation-core.ts:438-439, 739-742` (`finalUsage` and `finalTimings` are turn-wide and never reset per round).
- **Today:** round 1 calls a tool and reports usage 600/30; round 2 answers "Found." with no usage or timings. The reply shows `600+30 tokens`, round 1's figures, as the reply's.
- **Why it looks wrong:** revision 18 says a tool round does not stand in for a silent last round when an extra pass ran (tf-009), yet the same silent round without an extra pass shows the tool round's figures, while tf-011 (no tool round) shows zeros. CHEF-C-099.6 pins "as today", so changing it alters a characterisation.
- **Reproduce:** `llama-server` stub, round 1 `{call: web_search}` with usage 600/0/30, round 2 `{text: "Found."}` with none; read `stats.promptTokens`.
- **Severity:** low (a figure). **Recommendation:** fix later as a new criterion, or intended; not in this revision.

### Revision 15 sweep (CHEF-R15-SB-1 to CHEF-R15-SB-7)

The revision 15 sweep covered: `buildEngineRequest` and `clampMaxTokens`; the round loop's stream reading, usage and timings; the extra pass; the stats block; `needsExtraPass`; `chat-generation.ts`'s persistence; `estimateTokens` and LiteRT-LM's `messageText`; `shapeForEngine`; the mlx, mlx-vlm, rapid-mlx and koboldcpp launch commands; the conversation body's sampling check; and MessageBubble's assistant branch and figures row. None of these is fixed by the revision 15 criteria; each needs the owner's decision (fix now as a new criterion with a failing test first, fix later, or intended). Nothing was run to reproduce them in this pass: each "Reproduce" is the proposed check.

#### CHEF-R15-SB-1: A refused extra pass is dropped silently, and the turn ends as if the model had finished

- **Where:** `turbollm/src/chat/generation-core.ts:1071` (`if (res.ok && res.body) { … }` with no `else`).
- **Today:** when the extra pass's request is answered with an HTTP error (a 503 while a model loads, a 400 for a prompt past the context, a linked host that unloaded the model), the answer is discarded unread. No `error` frame is sent and nothing is logged beyond the "making extra pass" line; the turn finalises as a normal end with its empty content.
- **Why it looks wrong:** every other engine refusal in the loop becomes an `engine_error` with the engine's reason (595-629). Here the user sees an empty reply, and after CHEF-C-115 they would see "The model ended without an answer…", which blames the reply length for what was an engine failure.
- **Reproduce:** stub scripted round `{reasoning: 100}` only, then a 503 with a reason body for the request with `tool_choice: "none"`. Observe: no `error` frame, no `chat.reply.error`, `stats.aborted` false; after CHEF-C-115, the empty-reply notice.
- **Severity:** medium. It hides the cause of a failed turn and, with the notice, gives the user the wrong advice.

#### CHEF-R15-SB-2: Generation speed is wrong on every reasoning reply from an engine that sends no timings (mlx, mlx-vlm, LiteRT-LM)

- **Where:** `turbollm/src/chat/generation-core.ts:1268-1275` (the no-timings branch: `stats.genMs = totalMs - ttftMs`, `stats.tps = genTokens / genMs`), with `ttftMs` set only on the first content delta (791, 1141) and never on reasoning.
- **Today:** with no `timings` (mlx-lm sends usage only), the speed is all completion tokens, reasoning included, divided by the time after the first answer token. For a reply that reasons for 10 s and then answers "Hello", `genMs` is a fraction of a second and the speed reads thousands of tok/s. For a reply with no answer text before the extra pass, `ttftMs` comes from the extra pass, so the round's speed is computed over the wrong span.
- **Why it looks wrong:** the figures row shows a speed that no engine produced. CHEF-C-099.2 asks for "the round's" speed, which this fallback cannot give on mlx, the engine the revision 13 run used.
- **Reproduce:** `mlx` stub without timings, round `{reasoning: 600}` over 10 s then `{text: "Hello"}`, usage 300/601. Read `stats.tps` and the figures row.
- **Severity:** low to medium. Wrong figures on every reasoning reply on Apple engines; also feeds `d.manager.recordCompletion` (session averages). Linked with CHEF-R15-SF-1.

#### CHEF-R15-SB-3: Reasoning streamed by the extra pass is left out of "Thought for N s"

- **Where:** `turbollm/src/chat/generation-core.ts:1122-1127` and `1134-1137` (the extra pass appends reasoning but never sets `thinkStart` or `thinkEnd`, as the round does at 766-767 and 785-786).
- **Today:** `thinkMs` covers only the rounds' reasoning; the extra pass's reasoning is shown in the same disclosure but not timed.
- **Why it looks wrong:** the disclosure's "Thought for N s" understates the reasoning it holds; with a round that streamed no reasoning (only content later stripped), the label reads "Thinking" with no time.
- **Reproduce:** round `{reasoning: 100}` over 5 s, extra pass `{reasoning: 200}` over 5 s then `{text: "x"}`. The disclosure reads about 5 s, not about 10 s.
- **Severity:** low (a figure, not data).

#### CHEF-R15-SB-4: A finished reply with reasoning and no text offers Copy, Speak and Edit on empty content

- **Where:** `turbollm/web/src/screens/chat/MessageBubble.tsx:1225-1227` (`(hasWords || spokenClips.length === 0)` gates Copy, Speak and Edit).
- **Today:** a reply with reasoning and no text is not `hasError`, so the action row offers Copy (copies ""), Speak (speaks nothing) and Edit (an empty draft). The comment at 1216-1222 says these make no sense on a message with no content.
- **Why it looks wrong:** the actions do nothing useful, and after CHEF-C-098 the reply shows notice text that Copy would not copy (the stored content is "").
- **Reproduce:** a turn whose round and extra pass give only reasoning; hover the reply; press Copy and read the clipboard.
- **Severity:** low.

#### CHEF-R15-SB-5: A chat max tokens of 0 is sent to the engine as `max_tokens: 0`

- **Where:** `turbollm/src/config/config.ts:2327-2331` (`clampMaxTokens`: with Settings 0 it returns the chat value as it is), used by `generation-core.ts:1384-1386`.
- **Today:** a chat whose sampling holds `max_tokens: 0` (or a negative number; the conversation body accepts any finite number for unknown keys) with Settings Max response tokens 0 sends `max_tokens: 0` or the negative value. mlx-lm accepts 0 (`_validate("max_tokens", int, min_val=0)`) and generates nothing; other engines refuse or treat it as unlimited.
- **Why it looks wrong:** Settings documents 0 as unlimited, and the reference `chef_reply_length` (rl-006) treats a chat value of 0 as no value. Today's request contradicts both.
- **Reproduce:** `PATCH /api/v1/conversations/:id` with `sampling: {max_tokens: 0}`, Settings 0, send on any engine; read the request body. On mlx the reply is empty.
- **Severity:** low (API only; the chat settings dialog offers no max tokens). Linked with CHEF-R15-SF-3.

#### CHEF-R15-SB-6: A chat's sampling can replace the request's own fields and slip past the Settings cap

- **Where:** `turbollm/src/chat/generation-core.ts:1380-1382` (`{ ...requestFields, ...samplingOverride }`), `302-307` (every unknown sampling key passed through), `turbollm/src/chat/conversation-body.ts:14-18` (any key allowed with a number, boolean, string or string list).
- **Today:** a chat's `sampling` is spread over `model`, `messages`, `stream` and `stream_options`, so `{stream: false}` breaks the streamed read and `{model: "x"}` sends another model name. `max_completion_tokens` in a chat's sampling is passed through untouched next to the clamped `max_tokens`; mlx-lm and vLLM read `max_completion_tokens` first, so a non-zero Settings cap is bypassed.
- **Why it looks wrong:** the public API's path deliberately puts its sampling under the request's fields "so no key of it can replace the model, the messages or the stream fields" (`GenerationTurn.engineSampling`), and `applyEngineTokenLimit` exists so a client cannot bypass the cap with `max_completion_tokens`; the chat path has neither guard. Under CHEF-C-114 the same chat would also get a context length in `max_tokens` while mlx-lm uses its `max_completion_tokens`.
- **Reproduce:** `PATCH` a chat's sampling to `{max_completion_tokens: 100000}` with Settings 800 on mlx and send: the body holds both keys and the stub, reading `max_completion_tokens` first, runs past 800. Or `{stream: false}` and send: the turn ends with no text.
- **Severity:** low to medium (needs an API write to the chat; any credential that may edit chats can do it). Design side: CHEF-R15-RP-4.

#### CHEF-R15-SB-7: The token estimate fails on the loop's own messages if called on them directly

- **Where:** `turbollm/src/ext/context-limit.ts:18-22` (`m.content.length`).
- **Today:** `estimateTokens` assumes string content. The tool loop's messages hold `content: null` for an assistant tool-call message (`generation-core.ts:827`) and arrays for image parts; `null.length` throws and an array counts its part count, not its text. Only LiteRT-LM's `messageText` adapter (`litert-lm-request.ts:262-274`) makes the call safe today.
- **Why it looks wrong:** a latent crash for any new caller, CHEF-C-114 included, that passes the loop's messages directly; the plan avoids it by moving the adapter (CHEF-R15-RP-2).
- **Reproduce:** call `estimateTokens` on `[{role: 'assistant', content: null}]`: a `TypeError`.
- **Severity:** low (no current caller hits it).

### Revision 8 sweep (CHEF-PLAN-SB-1 to CHEF-PLAN-SB-10)

The sweep covered every path the changes touch: the chat routes' send, continue, compact and legacy regenerate; the forced routes and Retry; the tool loop's call handling; the reply parser; the telemetry modules; skill writing, the distiller and learn-folder; the ComfyUI client, backend and job runner; the workflow resolver; availability in `MediaJobs`, `ForwardedJobs`, the status board and the backend starter; `lanAuth`'s capability check; and the web config-access hooks.

The behaviours these criteria already fix are not repeated here:

- the slot overwrite;
- the `underWay` race after a refusal;
- the upload leak on an unanswered prompt;
- the "Request failed with status N" toast;
- a `config:read` page offered write actions;
- the 29-character hold.

### CHEF-PLAN-SB-1: Channel replies lose text, or leak tag text, after the reasoning closer

- **Where:** `turbollm/src/chat/parser.ts:96-106` (`skipFinal` phase).
- **Today:** after `<|end|>`, the parser expects `<|start|>assistant<|channel|>final<|message|>`. When the buffered text is not a prefix of that marker and does not contain it, the whole buffer is thrown away (`buf = ''`) and the phase becomes content.
- **Why it looks wrong:**
  - Reply text after `<|end|>` with no final marker in the same read is silently dropped.
  - A marker split after a leading character leaks its second half as reply text.
  - The outcome depends on how the engine chunks its stream.
- **Reproduce** (run in this pass with `tsx` on the base):
  - chunks `["<|channel|>analysis<|message|>R<|end|>", "Hello there"]` give reasoning `R` and content nothing, so "Hello there" is lost;
  - chunks `[…<|end|>, "\n<|start|>assi", "stant<|channel|>final<|message|>F"]` give content `stant<|channel|>final<|message|>F`.
- **Severity:** medium. It affects any harmony-format (gpt-oss style) model whose server sends whitespace or text between the closer and the final marker.
- **Note:** CHEF-C-030 requires the new parser to reproduce this exactly, so fixing it needs its own criterion.

### CHEF-PLAN-SB-2: An older availability probe that finishes late can publish a stale state

- **Where:** `turbollm/src/media/media-jobs.ts:31-43`, `turbollm/src/media/backend/forwarding/forwarded-jobs.ts:49-56`, `turbollm/src/media/media-status.ts:59-62`.
- **Today:** each read awaits the backend, then compares the result with the last published state and publishes on a difference. Reads run concurrently: the watch, the status read, the availability read, each submit and the backend starter.
- **Why it looks wrong:** a probe started before ComfyUI came up but answered after a newer probe saw `ready` publishes `unreachable`, then the next probe publishes `ready` again. Subscribers see a flap, and `MediaStatusBoard.read` stores the older answer. The HEALTH_DEADLINE_MS of 3 s makes the window real.
- **Reproduce:** comfy-stub delays one `/system_stats` answer by 2 s. Start a status read, start comfy-stub, then make an availability read. The event log shows `ready`, `unreachable`, `ready`.
- **Severity:** low to medium (a UI flicker and a wrong chip for up to one watch interval). CHEF-C-108's owner removes the double publisher but not this ordering issue. See CHEF-PLAN-SF-8.

### CHEF-PLAN-SB-3: A forced Regenerate or edit checks the chat slot, then waits, then writes

- **Where:** `turbollm/src/chat/media/forced-routes.ts:94-114` (`forcedFromContinue`, `d.chatTurns.held(conv.id)` and then `await referenceBytes`, `await port.accept`).
- **Today:**
  1. The forced branch returns null when the chat is held, and otherwise proceeds.
  2. It awaits the input image read and the parent's intake.
  3. It then deactivates the replaced reply and stores a new one, without ever taking the slot (forced replies never hold the chat).
- **Why it looks wrong:** a model send that claims the slot during those awaits has its history computed from the chat as it stood. The forced Regenerate then deactivates the last reply and appends rows under the running turn. The branch ends with the forced reply after the model turn's placeholder, so the shown branch can hold two replies to one question.
- **Reproduce:** comfy-stub delays intake (a slow `/object_info` through the readiness follow). Press Regenerate on a forced reply and send a text message to the same chat at once. Read the conversation.
- **Severity:** low (a narrow race, two tabs). CHEF-C-105 names "regenerate" but not the forced branch; see CHEF-PLAN-SF-10.

### CHEF-PLAN-SB-4: The part Retry follower is fire-and-forget with no catch

- **Where:** `turbollm/src/chat/media/chat-media-routes.ts:76-79`.
- **Today:** `void follower.follow(...).then((end) => settlePart(...)).finally(...)` has no `catch`.
- **Why it looks wrong:** if `follow` rejects, or `settlePart` throws (for example the message was deleted and the update fails, or the database is closed at stop), the result is an unhandled rejection. The part is never settled and no log names it. This breaks the "no fire and forget" rule.
- **Reproduce:** Retry a part, then delete its chat while the job runs, or stop the daemon while it runs, and watch for an `unhandledRejection`.
- **Severity:** low to medium. An unhandled rejection can end the process, depending on Node's mode.

### CHEF-PLAN-SB-5: Retry on a part whose job is still running starts a second job

- **Where:** `turbollm/src/chat/media/chat-media-routes.ts:23-29, 60-80`.
- **Today:** Retry checks access and the part kind only. It submits a new job and points the part at it, whatever the state of the part's current job. Two quick Retries make two jobs.
- **Why it looks wrong:** MGCH-C-034 says "Retry replaces the part's job, never adds one". The earlier job keeps running and keeps its references, but no card shows it, and only the queue or a chat delete can end it.
- **Reproduce:** `POST .../parts/:partId/retry` twice in parallel on a part with a running job, then list the queue.
- **Severity:** low. The web offers Retry only on ended parts; the API does not check.

### CHEF-PLAN-SB-6: Tool arguments that parse to JSON `null` reach approval and the tool as `null`

- **Where:** `turbollm/src/chat/generation-core.ts:838-840` (the `as Record<string, unknown>` cast), `turbollm/src/tools/execute-with-approval.ts:203`.
- **Today:** `JSON.parse('null')` gives `null`, which is passed on as the call's arguments object.
- **Why it looks wrong:** tools read `args.<field>`, so a `null` raises a `TypeError` inside the tool or approval path, not a tool error the model can act on. The stored tool call records `args: null`, which page code that iterates `args` may not expect.
- **Reproduce:** model-script emits a `generate_image` call with arguments text `null`. Observe the turn and the reply's tool call.
- **Severity:** low. The spec keeps non-object JSON "as today" (scope), so this needs the owner's decision. Not verified at run time in this pass.

### CHEF-PLAN-SB-7: A tool call answered "no tool registry available" is never shown

- **Where:** `turbollm/src/chat/generation-core.ts:899-901`.
- **Today:** with `beforeToolCall` set and no registry, the result is `Error: no tool registry available.`, and no `tool_call` frame is emitted. Every other branch emits one.
- **Why it looks wrong:** the reply's tool calls lack the call the model was answered about, so the page shows no failed call.
- **Reproduce:** run a routine-style turn through `runGenerationCore` with `beforeToolCall` and no `d.tools`, then inspect the frames.
- **Severity:** low.

### CHEF-PLAN-SB-8: Concurrent skill writes can overwrite one another

- **Where:** `turbollm/src/agents/skill-jobs.ts:46-52`, `turbollm/src/agents/agent-routes.ts:147-148`.
- **Today:** `store.has(id)` is checked, then the model call has already awaited, then `store.write(skill)`. Two tasks that distil the same name both see "absent" and both write.
- **Why it looks wrong:** CHEF-C-042.3 promises an existing skill is left untouched. Under concurrency the second write replaces the first.
- **Reproduce:** start Save as skill on two chats whose model answers name the same skill, with model-script holding both answers and then releasing them together.
- **Severity:** low.

### CHEF-PLAN-SB-9: Skill and learn-folder failures vanish when no task registry is wired

- **Where:** `turbollm/src/agents/skill-jobs.ts:27-58`, `turbollm/src/agents/agent-routes.ts:114-167` (`if (taskId) …` around every report).
- **Today:** `d.agentTasks` is optional. Without it every outcome, failure included, is dropped silently.
- **Why it looks wrong:** a swallowed failure on a path that CHEF-C-043 and CHEF-C-044 make loud.
- **Reproduce:** boot `createApp` with `Deps` lacking `agentTasks`, then call save-skill with no model loaded. Nothing is logged.
- **Severity:** low (production boot wires `agentTasks`). Proposal CHEF-PLAN-RP-4.

### CHEF-PLAN-SB-10: Availability changes in modes or host are never published

- **Where:** `turbollm/src/media/media-jobs.ts:39-43`, `turbollm/src/media/backend/forwarding/forwarded-jobs.ts:51`.
- **Today:** only a change of `state` publishes. A forwarding device whose chosen link moves to another media host while both are `ready` publishes nothing.
- **Why it looks wrong:** the page's status query keeps the old `machine` (the header chip and status panel name the wrong host) until a reread.
- **Reproduce:** on a forwarding device with two linked hosts, both ready, switch the link in Settings > Media generation and watch the event log and the chip.
- **Severity:** low. See CHEF-PLAN-SF-8.

## Spec feedback (summary; full text in `SPEC-FEEDBACK.md`)

| ID | Question | Recommendation |
|---|---|---|
| CHEF-PLAN-SF-1 | The "image URL test" named by CHEF-C-107 and inspect:chef-suites-and-branch does not exist. Only two tests use the boot override. | Amend to name the two tests. |
| CHEF-PLAN-SF-2 | Moving the parent tests to the manifest seam changes their fixture (workflow name and version) but not their assertions. | Confirm that this is "assertions unchanged". |
| CHEF-PLAN-SF-3 | The RTMD corpus allows only RTMD-C-011 diffs, but CHEF-C-011 and CHEF-C-031 change chat-route answers and stream frames. | Allow corpus diffs named by those CHEF criteria; build RTMD first. |
| CHEF-PLAN-SF-4 | RTMD-C-005.2 ("attachment store unchanged after each refused send") against today's busy refusal after the files are written. | RTMD-C-005.2 excludes the busy refusal, as CHEF's scope already does. |
| CHEF-PLAN-SF-5 | `src/telemetry/ingest.ts` runs in the Cloudflare Worker, which has no daemon log. | Leave the ingest catches out of CHEF-C-041 and track them separately. |
| CHEF-PLAN-SF-6 | `importSkillsFromFolder` (learn-folder's first path) swallows read errors but is not listed in CHEF-C-104. | Include it under CHEF-C-044. |
| CHEF-PLAN-SF-7 | What whoami answers for identity logins, ungranted keys and open-LAN peers. | Every capability, as `lanAuth` grants them. |
| CHEF-PLAN-SF-8 | Whether the owner compares state only, and how it orders late probes. | State only, as today; ignore a probe older than the last recorded one. |
| CHEF-PLAN-SF-9 | Where the forced-send registry lives, given that `Deps` cannot gain a required member. | On the per-daemon `ChatTurns`. |
| CHEF-PLAN-SF-10 | Whether the forced Regenerate or edit takes the slot for its submit window. The legacy `/regenerate` takes no slot. | Yes for the forced branch; leave the legacy `/regenerate` as it is. |
| CHEF-PLAN-SF-11 | The web fake daemons must answer whoami. Is that a permitted test-support change under CHEF-C-002.1? | Yes. |
| CHEF-PLAN-SF-12 | inspect:chef-no-builtin-graph's checkpoint search must exclude the shipped manifest JSON. | Amend the method. |
| CHEF-PLAN-SF-13 | The default status of a category missing from the chat maps (503 against the parent's 400). | Keep 503 on chat routes. |

### Revision 15 (full text in `SPEC-FEEDBACK.md`)

| ID | Question | Recommendation |
|---|---|---|
| CHEF-R15-SF-1 | tf-004 expects no generation speed for a kept round without timings; today's fallback derives one from the whole turn (and mlx never sends timings). | Show no speed for a kept round without timings when an extra pass ran, as tf-004 says; leave the no-extra-pass fallback as today. |
| CHEF-R15-SF-2 | "A fallback counting only that round's output" against today's turn-wide `liveOut`, which CHEF-C-099.6 pins for turns without an extra pass. | Apply the per-round count only when an extra pass ran. |
| CHEF-R15-SF-3 | rl-006 treats a chat max tokens of 0 as none; today's clamp sends `max_tokens: 0`, and CHEF-C-096 is called a characterisation. | Treat 0 and negatives as none on every engine (fixes CHEF-R15-SB-5), and drop "characterisation" for that boundary. |
| CHEF-R15-SF-4 | A marked reply with no reasoning and no tool call shows today's "This message is empty." error card; which wins? | The notice, in `chat.reply.text`, since the turn ended on its own. |
| CHEF-R15-SF-5 | Where "the turn stream's end says no answer" lives in the API. | `stats.noAnswer: true` on the stored message, carried by the `done` frame's message. |
| CHEF-R15-SF-6 | CHEF-C-100's order does not place CHEF-C-114 to CHEF-C-116. | 114, then 116, then 115, after workflows RP-46 and the CHEF-C-112 and CHEF-C-113 fixes. |
| CHEF-R15-SF-7 | Is a chat's `max_completion_tokens` sampling key an explicit max tokens? | Yes, for both the clamp and CHEF-C-114 (with CHEF-R15-SB-6 fixed), or refuse the key in the conversation body. |
