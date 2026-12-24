# Seam plan · media-generation/chat · web-typescript · contract revision 20

Bound to approved shared contract revision 20 of media-generation/chat (`specs/media-generation/chat/common.md`, `web.md`, `validation/`), phase implementation, branch `fix/media-chat-web-typescript` at `5fda7bcc`. Android (`android.md`, `MGCH-A-*`) is excluded.

This plan covers only the criteria that revision 20 added or changed: MGCH-C-008.1-.2, MGCH-C-038.3-.4, MGCH-C-039.1-.5, MGCH-C-090.1-.4, MGCH-C-091.1-.5, MGCH-C-092.1-.4, MGCH-C-093.1-.5, MGCH-C-094.1-.3, MGCH-C-095.1-.5, and engineering MGCH-C-101 (shown note), MGCH-C-104 (Details, title, frame), MGCH-C-112 and MGCH-C-113. The structure that revision 15 planned is built; its plan is in git history (`git show 5fda7bcc:docs/dexter/media-generation-chat-web-typescript-plan.md`) and still describes the modules named below. Parent (`src/media/`), gallery and workflows are changed on other branches, so this plan touches only chat-owned code and the shared chat engine seams the criteria need.

This is a plan only. No production code or tests were written. What I ran: `git merge --ff-only fix/media-chat-web-typescript` (refused: the worktree branch started at `main` `16d7cd06`, which has diverged from the target branch; the worktree was clean and held no commit of mine, so I reset the worktree branch to `fix/media-chat-web-typescript` at `5fda7bcc`), `python3 -B run_dexter.py media-generation/chat --target web-typescript --full` (phase implementation, contract 20), and read-only `git`, `grep`, `sed` and `cat` over code, specs, vectors and reference functions. No test, lint, type check or build was run.

## 1. Assessment of the area

- **Daemon chat media** (`turbollm/src/chat/media/`): healthy. Pure domain under `domain/`, one port to the parent (`chat-media-port.ts`). The weak spot is `chat-media-routes.ts:32-49`, which builds its Details answer inline with no declared type.
- **Web chat media** (`turbollm/web/src/media/chat/`): healthy in structure, weak at the Details seam: `ResultDetails.tsx:51-53` has no error branch and trusts the answer's shape; `generation-types.ts:81-92` (`PartDetails`) and the daemon route disagree, and each side's tests use their own fake of the other (`web/src/test/mgch-card-scene.ts`, `src/chat/media/test/test-support/chat-media-rig.ts:327`).
- **Shared chat engine** (`src/chat/generation-core.ts`, `src/tools/execute-with-approval.ts`, `src/tools/approval-gate.ts`, `src/chat/db.ts`): weak (RP-27, RP-37, RP-7). `runGenerationCore` builds the tool list once per turn (`:505-540`); the executor reports every gate outcome as `status: 'done'` text (`execute-with-approval.ts:156-185`); a call awaiting approval is not in the reply until it settles (`generation-core.ts:945`), so a restart loses it. New behaviour goes in through small optional ports; nothing in these files is rewritten.
- **Chat screens** (`web/src/screens/chat/MessageBubble.tsx`): weak (RP-26, RP-52). Changes are limited to the Markdown `img` override, test IDs on tool rows, and handing not-run generate rows and the leading-card flag to chat media components.

## 2. Files, classes and screens that change

### Daemon

| File | Change | Criteria |
|---|---|---|
| `src/chat/media/domain/shown-note.ts` (new, pure) | `SHOWN_NOTE`, the text of `value:mgch.tool.shown_note`, model-facing and not localised. | C-008, C-101 |
| `src/chat/media/domain/tool-definitions.ts` (`DESCRIPTIONS`, `:28-33`) | Each description ends with `SHOWN_NOTE`. The catalogue entries (`generate-tools.ts:35-41`) carry it too, as they reuse the definition. | C-008.1 |
| `src/chat/media/domain/tool-result.ts` (`doneResult`, `:47-60`) | Adds `note: SHOWN_NOTE` beside `shown_to_user: true` (vector `mgch_tool_result/tr-001`, `tr-002`). Failed, cancelled, interrupted and refused results are unchanged (`tr-003`). | C-008.2 |
| `src/chat/media/domain/tool-offer.ts` (`offeredGenerateTools`) | Takes the turn's withheld set: `offeredGenerateTools(settings, withheldThisTurn: ReadonlySet<GenerateToolName>)`. Vectors `mgch_tool_offer/to-009` to `to-014`. | C-092, C-113 |
| `src/chat/media/generate-tools.ts` (`chatGenerateTools`) | Keeps one `GenerateTurnState` per turn: the set of generate tools that ended `expired` or `declined`. Each generate `TurnTool` implements the new optional hooks (section 4, R2): `isOffered()` reads `offeredGenerateTools` with the set; `onAwaitingApproval(call)` and `onNotRun(call, reason)` place the call in the reply's timeline (`placeCall`) and, for `expired` or `declined`, add the tool to the set. The set dies with the turn, so the next turn offers both again. | C-091.5, C-092, C-113 |
| `src/chat/media/generation-parts-store.ts` | `placeCall(db, messageId, callId, replyText)`: as `addPart` (`:20-28`), puts the text written so far and a `{ type: 'tool', id }` block in the timeline; idempotent per call ID. | C-091.5, C-113 |
| `src/chat/media/domain/reply-parts.ts` | The API view also reads `tool` blocks naming a not-run generate call and answers `{ type: 'tool_call', callId, tool, prompt, status }` in timeline order (vector `mgch_unrun_call`). Takes the reply's `toolCalls` as input. Replies with no such block are unchanged (vectors `mgch_reply_parts`). | C-090, C-091, C-113 |
| `src/chat/media/chat-media-routes.ts` (Details, `:32-49`) | Answers `{ job: snapshot.record, media: port.mediaRecords(ids) }` typed `satisfies PartDetailsAnswer` (section 4, R1), where `ids` are the part's media item IDs, or the record's `media_ids` when the part names none. The flat summary is removed. Unknown job: 404 as today. | C-038.3, C-038.4 |
| `src/chat/media/chat-media-port.ts` | `mediaRecords(ids)`: each item through the parent's media view (`media/http/media-views.ts` `mediaView`, `deletedView` for a deleted item), so the Details answer and `GET /api/v1/media/:id` cannot differ. Blocked on MGCH-R20-SF-1 for the `type` field. | C-038.3 |
| `src/tools/turn-tool.ts` | R2: optional `isOffered?(): boolean`, `onAwaitingApproval?(call: TurnToolCall): void`, `onNotRun?(call: TurnToolCall, reason: NotRunReason): void`, and `NotRunReason = 'expired' \| 'declined' \| 'stopped'`. A turn tool with `onNotRun` "shows not run". | C-090-C-092, C-113 |
| `src/tools/execute-with-approval.ts` (`:142-185`) | Returns `notRun` when the call ended at the gate: `expired` for the timeout and for a call answered at once because the reply's wait had run out (`:156-162`), `declined` for a deny, `stopped` for a deny caused by the turn's abort (`signal.aborted` after `waitForToolApproval` answered `deny`, `approval-gate.ts:39-43`). The result text the model reads is unchanged (`approvalTimeoutResult`, "Denied by user."). For a turn tool that shows not run, the frame is `{ status: 'not_run', notRun, result }` in place of `status: 'done'`, and the tool's `onAwaitingApproval` runs before the `awaiting_approval` frame and `onNotRun` before the not-run frame. Every other tool keeps today's frames byte for byte. | C-090, C-091, C-113 |
| `src/chat/generation-core.ts` | (a) Per round, `roundTools` leaves out a turn tool whose `isOffered()` answers false (after `:581`, before the LiteRT pick). (b) When a call of a tool that shows not run starts waiting, the reply records it at once (`{ id, name, args, awaitingApproval: true }` in `allToolCalls`) and saves progress synchronously, before the `awaiting_approval` frame, so a hard kill after the bar is shown still leaves the call stored. (c) When the call settles, that record is replaced by the settled one, carrying `notRun` when the gate ended it. (d) `restoreReplaced` already counts `allToolCalls`, so a turn holding only such a call is never put back or stored empty. | C-091, C-092, C-113 |
| `src/chat/db.ts` (`ToolCallRecord`, `:425`; `abortUnfinishedReplies`, `:1068-1076`) | `ToolCallRecord` gains `notRun?: NotRunReason` and `awaitingApproval?: true` (moved to the contract, R3). The startup reconcile also rewrites, in the rows it cuts off, every record with `awaitingApproval` to `notRun: 'stopped'` (a TypeScript pass over the rows the partial index `idx_messages_unfinished` finds, then the existing `UPDATE`). | C-091.4, C-113 |

### Web

| File | Change | Criteria |
|---|---|---|
| `web/src/media/chat/details-answer.ts` (new, pure) | `readDetailsAnswer(body: unknown): PartDetailsAnswer \| null` checks the shape the reference function `mgch_details_answer.py` checks (job with `id`, `mode`, `requested`, `resolved`, `workflow`, `ignored_fields`; `media` a list of records with `id` and the type field) and `shownDetails(answer)` gives what Details shows. Vectors `mgch_details_answer/da-001` to `da-011`. | C-038.3, C-038.4, C-094 |
| `web/src/lib/mgch-api.ts` (`readPartDetails`, `:110-112`) | Reads `unknown` and throws a `DetailsUnreadable` error when `readDetailsAnswer` refuses it, so a malformed 200 is a failed query, like a 500, a 404 or the 15 s deadline (`READ_DEADLINE_MS`). | C-094 |
| `web/src/media/chat/ResultDetails.tsx` | Error branch: `mgch.result.details_error` with `string:mgch.result.details_failed` inside the card's Details area. No dereference before the shape check. Shows length from the job record and each media record's duration for video (C-038.4). Reading again: closing and opening Details remounts the query, which refetches an errored query (`retryOnMount`) and a stale one. | C-038.3, C-038.4, C-094 |
| `web/src/media/chat/generation-types.ts` (`PartDetails`, `:81-92`) | Removed in favour of the contract type `PartDetailsAnswer` (R1). | C-038.3 |
| `web/src/media/chat/card-view.ts` (`:54`) | `title` follows state: generating title while not ended, `mgch.card.title_image_done` / `title_video_done` once done, the state text (`mgen.state.failed`, `cancelled`, `interrupted`, with its args) once ended otherwise. `title` becomes a `KeyedText`. Vectors `mgch_card_view/cv-004` to `cv-007`, `cv-012`, `cv-014`, `cv-015`, `cv-017` to `cv-020`. | C-039 |
| `web/src/media/chat/GenerationCard.tsx` (`:18`, `:133-144`) | Renders the keyed title (also the fieldset's `aria-label` and the progress bar's label). A reopened done card shows the done title at once: the conversation read already answers the part's current state (`generation-parts-store.ts` `partNow`), which `cardJob` uses before the first status read. `CARD_CLASS` loses its top margin when the card leads the reply (below). | C-039, C-093.5 |
| `web/src/media/chat/result-frame.ts` (new, pure) | `resultFrame(media: { width, height }, maxHeightPx)` answers the frame's largest width (`width * min(1, maxHeightPx / height)`) and its aspect ratio; `MGCH_RESULT_MAX_HEIGHT_PX = 512` (`value:mgch.result.max_height_px`). The column bound is applied in CSS (`min(100%, …)`); the vector test evaluates both with `column_px` (vectors `mgch_result_frame`). | C-093.1-.4 |
| `web/src/media/chat/GenerationResult.tsx` (`MEDIA_CLASS`, `:17-19`; `MediaItemView`, `:31-74`) | Each item sits in a frame element `data-testid="mgch.result.frame"` styled `width: min(100%, <frame width>px)` and `aspect-ratio: w / h`; `BlurredMedia` fills it (`h-full w-full`), and the `img` or `video` fills that (`block h-full w-full`), with no `bg-panel-2`, no `object-contain` and no `max-h-96`. With no known size yet, the media is shown at its natural size within `max-w-full` and the height bound. | C-093.1-.4 |
| `web/src/media/chat/MessageGenerations.tsx` | Renders, in timeline order, generation cards and not-run generate rows (`GenerateCallRow`); takes `leading` (the reply has no reasoning, no tool panel row and no text before its first part) and drops the first card's top margin when set. | C-091.5, C-093.5 |
| `web/src/media/chat/GenerateCallRow.tsx` (new) | A not-run generate call's row: `chat.tool_call` root, the tool's friendly name and the prompt, `chat.tool_call.status` reading `string:mgch.tool.not_run_expired` / `_declined` / `_stopped`, no `chat.tool_call.done_mark`. Used for stored replies and for the live `not_run` frame. | C-090, C-091 |
| `web/src/media/chat/mgch-strings.ts` | Adds `mgch.card.title_image_done` ("Image"), `mgch.card.title_video_done` ("Video"), `mgch.result.details_failed`, `mgch.tool.not_run_expired`, `_declined`, `_stopped`, from the spec's Strings table. | C-039, C-090, C-091, C-094 |
| `web/src/screens/chat/MessageBubble.tsx` | (a) `Markdown` (`:167-232`): an `img` component that renders `<img>` only when `isLoadableImageSource(src)`, else the alt text as plain text (nothing for empty alt), so no element that loads a URL exists. (b) `ToolCallCard` (`:370-416`) and `InlineToolStep` (`:455`): `chat.tool_call` on the row's wrapper (the existing `chat.tool_call.failed` stays on the card), `chat.tool_call.status` on the status text, `chat.tool_call.done_mark` on the done icon; a call with `notRun` or live status `not_run` of a generate tool renders `GenerateCallRow` instead. (c) The completed reply's `ToolCallsPanel` (`:1068-1080`) leaves out calls a timeline `tool` block places; `MessageGenerations` (`:1161`) gets `toolCalls` and `leading`. | C-090, C-091, C-093.5, C-095 |
| `web/src/screens/chat/markdown-image-source.ts` (new, pure) | `isLoadableImageSource(src)`: true only when `new URL(src)` parses with no base and its protocol is `http:` or `https:` (the URL parser lowercases the scheme, so `HTTPS:` passes, `mi-011`). Vectors `mgch_markdown_image/mi-001` to `mi-012`. | C-095, C-112 |
| `web/src/lib/chat-types.ts` (`ToolCallRecord`, `:35`; `LiveToolCall`, `:57`) | `ToolCallRecord` from the contract (R3); `LiveToolCall.status` adds `'not_run'` with `notRun`. | C-090, C-113 |
| `web/src/lib/chat-session.ts` (`:345-348`) | Copies `notRun` from the `tool_call` frame. | C-090 |

### Contract

| File | Change |
|---|---|
| `src/contract/media-chat.ts` (new, types only) | `PartDetailsAnswer { job: DetailsJobRecord; media: DetailsMediaRecord[] }`, with the job record fields the answer guarantees (`id`, `mode`, `state`, `requested`, `resolved`, `workflow { name, version }`, `ignored_fields`) and the media record fields Details reads (`id`, the type field per MGCH-R20-SF-1, `width`, `height`, `duration_s`). Checked by `contract.test.ts` like every contract file. |
| `src/contract/chat.ts` | `ToolCallRecord` (R3) with `notRun` and `awaitingApproval`; `NotRunReason`. |

### Screens whose structure changes

- **Assistant reply** (`MessageBubble.tsx`): a not-run generate call shows as a row in timeline order after the text written before it, not in the tool panel above the text; a reply whose first part is a card has no extra gap above the card; a done result's frame is the media's own size.
- **Result card**: title reads Image or Video once done; Details failure shows inline in the card.
- No new screen, route or dialog.

## 3. Entry points the tests drive

No fake stands between the daemon's Details route and the web client in contract:mgch-details-shape, and no screen or class exists only for tests.

| Method (checks.md) | Criteria | Entry points | Layer the test reaches |
|---|---|---|---|
| contract:mgch-tool-shown-note | C-008.1, .2 | `POST /api/v1/conversations/:id/messages` with model-script (`src/chat/media/test/test-support/model-script.ts`) reading the requests' tool definitions and tool results; comfy-stub. Node test beside `tool-offer.test.ts`. Plus the `mgch_tool_offer` and `mgch_tool_result` vector tests over `offeredGenerateTools`/`generateToolDefinition` and `toolResultFor`. | `tool-definitions.ts`, `tool-result.ts` |
| contract:mgch-details-shape | C-038.3, .4 | Real browser against the real web app and the real daemon: a Playwright stack under `web/e2e/mgch/` built like `web/e2e/msti/test/` (`msti-stack.ts` starts a daemon entry with `bootMediaDaemon` and test-backend, then Vite with its daemon routes sent to it). The daemon entry adds model-script and the chat routes. The test reads `GET .../parts/:partId/details`, `GET /api/v1/media-generation/jobs/:id` and `GET /api/v1/media/:id` itself, opens Details in the page and compares the page's received body (Playwright `response` events, no `page.route`) with the daemon's answer. | `chat-media-routes.ts`, `chat-media-port.ts`, `mgch-api.ts`, `details-answer.ts`, `ResultDetails.tsx` |
| flow:mgch-details-failure | C-094.1-.3 | Same stack. The "Details route control" is a middleware the e2e daemon entry registers in front of the real Details route for the next read only (500, flat object, held); it lives in the test process, never in the shipped daemon. A page marker and the console error collector are Playwright-side. Plus the `mgch_details_answer` vector test over `readDetailsAnswer`/`shownDetails` in Vitest. | `ResultDetails.tsx`, `details-answer.ts`, `mgch-api.ts` |
| flow:mgch-card-done-title | C-039.1-.5 | Vitest card tests on the existing fake daemon scene (`web/src/test/mgch-card-scene.ts`, as `card-stages.test.tsx` and `card-reopen.test.tsx` do): status read, `mgen.job` events, reopen with the first event delayed, Cancel, a reference part. Plus `card-view.vectors.test.ts` with the new title cases. | `card-view.ts`, `GenerationCard.tsx`, `useJobCard.ts` |
| flow:mgch-not-run-calls | C-090.1-.4 | Daemon half: node test with `tools.chatApprovalWaitMinutes` set to 1 through `PATCH /api/v1/settings` and Node's mock timers on the approval wait (`approval-gate.ts` uses `setTimeout`), the approve route `POST .../tool-calls/:toolCallId/approve` with `deny`, the turn stream's `tool_call` frames, `GET /api/v1/conversations/:id` (`toolCalls[].notRun`, `parts`), the queue snapshot and model-script's last request. Web half: Vitest render of a stored reply and of a live `not_run` frame. | `execute-with-approval.ts`, `generation-core.ts`, `generate-tools.ts`, `reply-parts.ts`, `GenerateCallRow.tsx`, `MessageBubble.tsx` |
| flow:mgch-turn-end-awaiting-approval | C-091.1-.5 | Node tests: `POST /api/v1/chat/stop` while the bar is up; an expired-only turn; a hard restart (boot a second daemon on the same data folder after killing the first, which runs `abortUnfinishedReplies` in `registerChatRoutes`); the "error" run (MGCH-R20-SF-6). Observed through `GET /api/v1/conversations/:id` and the queue snapshot. Web: reload render of the stored reply. | `generation-core.ts` (b)-(d), `execute-with-approval.ts`, `db.ts` reconcile, `placeCall`, `reply-parts.ts` |
| contract:mgch-withheld-tools | C-092.1-.4 | Node test: model-script that calls its wanted tool again whenever the request's tool list holds it; deny through the approve route; the wait through mock timers; requests per turn read from model-script; the count of `awaiting_approval` frames per tool. Plus `mgch_tool_offer` vectors `to-009` to `to-014`. | `tool-offer.ts`, `generate-tools.ts` state, `generation-core.ts` (a) |
| measure:mgch-result-frame | C-093.1-.4 | Playwright stack above at 1440 and 390 px; fixtures `output-landscape-1216x832.png`, `output-portrait-832x1216.png` and the test-time `output-portrait-2s.mp4`; `boundingBox` of `mgch.result.frame`, of the media, and screenshot pixels. Plus the `mgch_result_frame` vector test over `resultFrame`. | `GenerationResult.tsx`, `result-frame.ts` |
| measure:mgch-reply-spacing | C-093.5 | Playwright stack, light and dark themes (MGCH-R20-SF-4 on what "visible top" of a text reply is). | `MessageGenerations.tsx`, `GenerationCard.tsx`, `MessageBubble.tsx` |
| flow:mgch-markdown-image-sources | C-095.1-.5 | Playwright stack with model-script replies; network capture through Playwright `request` and `requestfailed` events (DNS is not visible to Playwright; a host-resolver rule for `media-items.abc` that records lookups, or Chrome's `--host-resolver-rules`, is the test author's seam); `countLoaders` as a page script. Plus Vitest of `Markdown` (no `img` element) and the `mgch_markdown_image` vectors over `isLoadableImageSource`. | `MessageBubble.tsx` `Markdown`, `markdown-image-source.ts` |
| inspect:mgch-string-keys (changed) | C-070.1 | Existing pseudo-locale check, now also covering done titles, the Details error and the three not-run rows. | `mgch-strings.ts` |

### Turn stream and stored shapes (what tests assert)

- `tool_call` frame of a generate call that ended at the gate: `{ id, name, args, status: 'not_run', notRun: 'expired' | 'declined' | 'stopped', result }`; `result` is today's text. Other tools: unchanged.
- Stored `ToolCallRecord`: `notRun` as above; `awaitingApproval: true` only while the call waits (and until the startup reconcile closes it as `stopped`).
- Timeline: `{ type: 'tool', id }` for a generate call that waited or was answered at the gate.
- Conversation read `parts`: `{ type: 'tool_call', callId, tool, prompt, status }` for a not-run generate call, in timeline order.
- Details: `PartDetailsAnswer`.

### Test IDs

| Test ID | Element | File |
|---|---|---|
| `chat.tool_call` (new) | wrapper of each tool row, stored and live | `MessageBubble.tsx` (`ToolCallCard`, `InlineToolStep`), `GenerateCallRow.tsx` |
| `chat.tool_call.status` (new) | the row's status text | same |
| `chat.tool_call.done_mark` (new) | the done icon (`CheckCircle2`) | `MessageBubble.tsx` |
| `mgch.result.frame` (new) | each result item's frame | `GenerationResult.tsx` |
| `mgch.result.details_error` (new) | the card's inline Details error | `ResultDetails.tsx` |
| `mgch.result.details`, `.details_panel`, `.image`, `.video`, `mgch.card`, `mgch.card.title`, `.stage`, `.cancel`, `chat.reply.text`, `chat.message.user`, `chat.message.assistant`, `chat.message.fork`, `chat.composer.*`, `chat.tool_approval.*` | existing | unchanged |

### Existing tests that the new contract makes fail (test author's to update)

- `src/chat/media/test/api-details.test.ts` (MGCH-C-038.1, .2) asserts the flat body (`details.body.seed`, `.mode`, `.prompt`); under C-038.3 these read `body.job.resolved.seed` and so on.
- `web/src/test/mgch-card-scene.ts` and `src/chat/media/test/test-support/chat-media-rig.ts` should type their Details answers with the contract's `PartDetailsAnswer`, so neither can drift again.
- Tests that deep-compare a done tool result (contract:mgch-tool-result) gain `note`; tests that read the card title of an ended card (`card-view.vectors.test.ts`, `card-stages.test.tsx`, `card-reopen.test.tsx`) change by the new vectors; tests that expect `status: 'done'` for a denied or timed-out generate call (`tool-approval.test.ts`) change by C-090.

## 4. Refactors this plan depends on (proposals, each under tests first)

- **R1. One Details wire type** (`src/contract/media-chat.ts`). The daemon route answers `satisfies PartDetailsAnswer`; the web client reads `unknown` and narrows it with `readDetailsAnswer` to the same type; both test fakes are typed with it. This is the fix for the reason the crash shipped (checks.md feasibility note). Safety net: `contract.test.ts` (types only), `api-details.test.ts` updated to the new shape, `result-inline.test.tsx`. Size: one new contract file, three changed files.
- **R2. Optional turn-tool hooks** (`src/tools/turn-tool.ts`): `isOffered`, `onAwaitingApproval`, `onNotRun`. `generation-core.ts` and `execute-with-approval.ts` call them only when present, so the folder-files tool, routines and the External Chat API are unchanged. Safety net: `generation-core.turn-tools.test.ts`, the folder-files tool tests, the approval tests (`tool-approval.test.ts`, the executor's own tests), all passing unchanged before the change.
- **R3. `ToolCallRecord` into `src/contract/chat.ts`**. Today it is declared twice (`src/chat/db.ts:425`, `web/src/lib/chat-types.ts:35`) with comments that already differ; this change adds two fields to it, so one declaration keeps daemon and web together. Pure type move, no runtime change. Safety net: daemon and web type checks.

Not in this diff: the larger executor outcome type (MGCH-R20-RP-2), a card-level error boundary (MGCH-R20-RP-3), and SF-45's text split of stored replies.

## 5. Behaviour this plan does not decide (blocked until the owner answers)

Written in `SPEC-FEEDBACK.md` under "media-generation/chat · web-typescript (implementation contract revision 20, planning)":

- **MGCH-R20-SF-1**: Details media records: the reference function and vectors need `type`, the parent's media read answers `media_type`, and the check needs the Details `media` to equal the media read. Blocks the media half of `PartDetailsAnswer` and `readDetailsAnswer` (C-038.3, C-038.4, C-094 negative cases).
- **MGCH-R20-SF-2**: vector `mgch_unrun_call/uc-008` (a call awaiting approval after an earlier call in the same reply expired) cannot happen with the reply-shared approval wait. Decides whether a call answered at once after the wait ran out is `expired` (this plan's reading).
- **MGCH-R20-SF-3**: what the model receives for a call to a generate tool withheld for the rest of the turn (C-092). Blocks that branch only.
- **MGCH-R20-SF-4**: what the "visible top" of a text reply is in measure:mgch-reply-spacing. Blocks the exact card offset (C-093.5).
- **MGCH-R20-SF-5**: whether MGCH-C-112's rule applies to every use of the shared `Markdown` (folder file preview, routine result, Code transcript) or to chat replies only.
- **MGCH-R20-SF-6**: how the "error" run of flow:mgch-turn-end-awaiting-approval ends a turn while no engine request is in flight.

Everything else (C-008, C-038.3 job half, C-039, C-090, C-091, C-092 offer half, C-093.1-.4, C-094 transport and 500/404/held cases, C-095) can be built from the spec and vectors as they stand.

## Suspected bugs

Swept: `src/chat/media/chat-media-routes.ts`, `chat-media-port.ts`, `generate-tools.ts`, `generation-parts-store.ts`, `part-settle.ts`, `chat-media-hooks.ts`, `domain/tool-definitions.ts`, `domain/tool-result.ts`, `domain/tool-offer.ts`, `domain/reply-parts.ts`; `src/tools/execute-with-approval.ts`, `src/tools/approval-gate.ts`, `src/tools/turn-tool.ts`; `src/chat/generation-core.ts` (tool list, round loop, tool execution, catch and finalize), `src/chat/chat-generation.ts`, `src/chat/db.ts` (`ToolCallRecord`, `abortUnfinishedReplies`), `src/chat/routes/conversation-gate.ts`, `src/media/http/job-routes.ts`, `media-routes.ts`, `media-views.ts`, `src/media/media-jobs.ts`, `src/media/queue/job-book.ts`, `job-record.ts`; web `media/chat/ResultDetails.tsx`, `GenerationResult.tsx`, `GenerationCard.tsx`, `card-view.ts`, `MessageGenerations.tsx`, `useJobCard.ts`, `generation-types.ts`, `lib/mgch-api.ts`, `screens/chat/MessageBubble.tsx` (Markdown, tool cards, completed reply), `lib/chat-types.ts`, `lib/chat-session.ts` (`tool_call`), `src/contract/chat.ts`, `contract.test.ts`, `index.css` prose rules. Behaviour revision 20 already names as wrong (the flat Details answer and the crash, the letterbox, the relative image request, `status: 'done'` for expired and declined calls, the call lost on restart) is not repeated here. None is fixed in this plan; the owner decides each one. Numbering continues SB-4 to SB-7 of the earlier plan.

### SB-8: Details answers the job record as the owner, whatever credential asks

- **Location:** `turbollm/src/chat/media/chat-media-routes.ts:35` (`port.status(found.part.jobId)`), `turbollm/src/chat/media/chat-media-port.ts:77-79` (`jobs.status(jobId, OWNER)`); compare `turbollm/src/media/http/job-routes.ts:28-34` (`denied(c, credential, 'status')`, then `jobs.status(id, credential)`) and `turbollm/src/media/domain/access.ts` (a scoped credential needs `media:generate` for job actions; a link token sees only its own records).
- **What the code does today:** any caller that can read the chat (the conversation gate lets every non-Code chat read through, `conversation-gate.ts:26-35`) gets the part's job settings through Details, read with the owner's visibility. With revision 20 the answer becomes the whole job record: `credential` (the submitter's identity), `origin`, `request_key` and `timestamps` as well.
- **Why it looks wrong:** the parent's own status read refuses a credential without `media:generate` (403) and hides other identities' records from link and own-records credentials; the chat route skips both checks, so it answers what the parent's contract surface would refuse.
- **How to reproduce:** create a remote-access API key without `media:generate`; as the owner, make a forced image in chat A. With the remote key: `GET /api/v1/media-generation/jobs/<job>` answers 403; `GET /api/v1/conversations/A/messages/<reply>/parts/<part>/details` answers 200 with the settings (after revision 20, the full record including `credential`).
- **Severity:** Medium after revision 20 (identity and origin of another credential's job exposed), Low today.

### SB-9: A generate call with a missing or repeated tool call ID replays an earlier job

- **Location:** `turbollm/src/chat/media/generate-tools.ts:83` (`requestKey = chat:<conv>:<reply>:<call.call?.id ?? ''>`), `:115` (`partId: part-<callId>`); `turbollm/src/chat/generation-core.ts` tool-call accumulation (SB-7: an ID left `''` when the stream sends none); the parent replays a submission whose request key it has seen.
- **What the code does today:** two generate calls in one reply whose IDs are both empty, or equal across rounds (an engine that numbers calls per request, such as `call_0` every round), get the same request key, so the second submission is answered with the first job, and both parts get the same `partId`. `updatePart` and `settlePart` then find the first part of that ID only.
- **Why it looks wrong:** the request key exists to make a replayed call idempotent (MGCH-C-101), not to merge two different calls; the second prompt is never rendered and the model is told it was, with the first prompt's media. The not-run work of revision 20 adds a timeline `tool` block and a stored record keyed by the same call ID, which would collide the same way.
- **How to reproduce:** a stand-in engine that, in round 1, streams `generate_image {prompt: "a fox"}` with `id: "call_0"` and, after the result, in round 2 streams `generate_image {prompt: "a cat"}` again with `id: "call_0"`, auto-allow on. The queue holds one job; the second tool result names the fox job; the reply holds two parts with `partId` `part-call_0`. With no `id` at all, the same happens with key `chat:<conv>:<reply>:`.
- **Severity:** Medium for engines that reuse or omit call IDs (not checked against each shipped engine in this pass); Low otherwise.

### SB-10: A Stop during a tool's approval wait is reported to the client as a finished call

- **Location:** `turbollm/src/tools/approval-gate.ts:39-43` (abort resolves `deny`), `turbollm/src/tools/execute-with-approval.ts:181-185` (`deny` → `status: 'done'`, "Denied by user."), `turbollm/web/src/screens/chat/MessageBubble.tsx:1076` (stored call status `tc.error ? 'error' : 'done'`).
- **What the code does today:** for every tool (not only the generate tools revision 20 covers), pressing Stop while the approval bar is up sends a `tool_call` frame `status: 'done'` with "Denied by user.", and the stored call shows the green done mark after a reload; the comment at `:174-176` treats this as intended for the result text only.
- **Why it looks wrong:** the user did not deny anything and the tool never ran, yet the row reads "done" with a done mark. Revision 20 fixes this for `generate_image` and `generate_video` only and states other tools keep the existing display, so for `web_search`, `run_python` or an MCP tool the wrong display stays.
- **How to reproduce:** with `web_search` set to Ask, send a message that makes the model call it; press Stop while the bar shows; reload the chat. The `web_search` row shows the done mark and "done".
- **Severity:** Low (wrong state shown; nothing runs).
