# chat-engine-fixes · web-typescript · seam plan

Planning mode. Feature `chat-engine-fixes`, shared revision 8 (spec approval 8cdfcbe6, checks approval 75581360). Target `web-typescript`, phase implementation, 90 bound criteria `CHEF-C-*`. Branch `dexter/chat-engine-fixes-web-typescript`, made from `dexter/refactor-base` (be04395b). That base holds every media-generation part. This plan covers the daemon (`turbollm/src`) and the web page (`turbollm/web/src`). It adds no screen, control or string. Every test drives an entry point that exists today, except the new credential read `GET /api/v1/auth/whoami`, which CHEF-C-090 owns.

Wave 2 builds this feature beside `route-modules` (RTMD) and `error-surfacing` (ERRS). Section 9 lists every overlapping file and recommends a build order.

Numbering: suspected bugs are `CHEF-PLAN-SB-n`, spec feedback is `CHEF-PLAN-SF-n` (full text in `SPEC-FEEDBACK.md`), and refactor proposals are `CHEF-PLAN-RP-n` (full text in `REFACTOR-PROPOSALS.md`). The validation pass already added CHEF-RP-1 to CHEF-RP-4.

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
