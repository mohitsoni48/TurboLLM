# Spec feedback

## media-generation · web-typescript (contract revision 38)

Raised while planning (`docs/dexter/media-generation-web-typescript-plan.md`). All five are resolved by contract 43.

### SF-1: How a stopped local ComfyUI is started (MGEN-C-003, MGEN-C-110; blocks C-003.1, C-003.2, C-003.4, C-004.2)

- **Status:** Resolved: the owner chose the start command and working folder fields in Settings > ComfyUI (contract 43, MGEN-C-003.7).

- **Open question:**
  - The spec says TurboLLM "starts ComfyUI" from its install location, "known from Settings > ComfyUI or the gate node install", but it does not say *how* ComfyUI is started.
  - The existing Settings > ComfyUI has no install-location field: it has enabled, address, reverse gate and the gate-node install path (`comfyui.gatePath` = `<ComfyUI>/custom_nodes/turbollm_gate`). The parent "adds only its status block" to that section.
  - The harness's comfy-install has "a launcher", but ComfyUI installs differ: a git clone run with `python main.py` and some Python environment, the Windows portable build's `run_nvidia_gpu.bat`/`python_embeded`, the ComfyUI Desktop app.
  - Users will notice which process starts, with which Python, which arguments (`--listen`, `--port` taken from the configured address?), where its console and logs go, and whether TurboLLM stops it again.
- **Options:**
  1. Take the install location only from `gatePath` (two levels up). Run a fixed per-platform launcher looked up in that folder (`main.py` through a Python found by rule X). The port comes from the configured address. The process is detached and never stopped by TurboLLM. Consequence: no new setting, but several install types cannot be started.
  2. Add a "Start command" field to Settings > ComfyUI (the user pastes their own launcher), used as given. Consequence: works for every install type, but contradicts "adds only its status block" and needs a config-write capability check.
  3. Support only installs the gate node was installed into, and look for known launchers in order (portable `.bat`, `main.py` with the bundled venv). Consequence: an unknown layout reads `unreachable`, not `stopped_startable`.
- **Decision needed:** the start rule and where the install location comes from.

### SF-2: The retention sweep never removes ordinary chats (MGEN-C-053.3, MGEN-C-057.4, vectors ri-011, ri-012)

- **Status:** Resolved by the owner in contract 43.

- **Open question:**
  - flow:mgen-origin-lifecycle and flow:mgen-media-notices use "C2/C4/C6 older than the retention period … the retention sweep removes C2".
  - The existing sweep (`turbollm/src/chat/retention.ts:1-22`, `:111-127`) folds gateway usage rows and prunes routine runs (and their conversations) beyond the newest `routineRunsKept` per routine, by count, not age. Its header says: "Left alone on purpose: … the messages of ordinary chats."
  - No chat is ever removed by age, so the precondition cannot be built from ordinary chats.
- **Options:**
  1. Read "a chat removed by the retention sweep" as a routine-run conversation pruned beyond `routineRunsKept`. Rewrite the checks' preconditions in those terms; no product change.
  2. Add an age-based retention for ordinary chats. Consequence: a new user-visible data-deletion rule, outside this feature's scope.
- **Decision needed:** which one. Option 1 needs a checks.md edit by the validation author.

### SF-3: Parent lifecycle checks depend on the media-generation/chat routes (MGEN-C-053.*, C-055.7, C-056.3-.5, C-057.4, C-057.8, C-058 fork half)

- **Status:** Resolved by the owner in contract 43.

- **Open question:**
  - The harness's chat fixture makes referencing messages only "through the daemon's own chat routes as media-generation/chat specifies them: a forced `/image` reply … Fork from here, message edit and Regenerate make copies", "never by a direct store call".
  - The `/image` command and the message parts that carry media IDs belong to media-generation/chat, a later target.
  - In this target the parent can provide the reference column (`messages.media_refs`), its triggers and fork's copy of it, but no chat route writes a media reference yet. The checks above cannot run, and so cannot fail for the right reason, until the chat target lands.
- **Options:**
  1. Sequence the chat sub-feature's message-part write before QA of these parent criteria, and mark them `block` for this target until then.
  2. Allow a parent-owned seam in the checks: a chat write that adds a media reference (for example registering media under an origin message, which MGEN-C-055 already allows) as the way referencing messages are built in parent flows.
  3. Move these criteria's verification to the chat target.
- **Decision needed:** how these criteria are verified in this target.

### SF-4: The gate node acquires for TurboLLM's own ComfyUI prompts (MGEN-C-030.8, C-034, C-080.8-.10)

- **Status:** Resolved: TurboLLM marks its own prompts (`extra_data.turbollm`) and the gate node leaves the hold to the queue (contract 43, MGEN-C-034.6).

- **Open question:**
  - The installed gate node (`turbollm/src/comfyui/gate-template.ts`) hooks ComfyUI's `PromptQueue.put`/`task_done`, so it calls `/api/v1/comfyui/acquire` for every prompt, including the ones the generation queue submits. With the gate toggle on, each TurboLLM job makes the gate node a second GPU holder.
  - If the node's `release` (sent when ComfyUI's own queue drains) reaches TurboLLM after the job's `saving` ends, the queue phase goes `idle` with hold reason "gate node". The chip then briefly shows "ComfyUI rendering" (a gate-only hold) after every TurboLLM job, and the reload waits for that release.
  - The spec defines a gate-only hold as "a render started directly in ComfyUI"; it does not say how TurboLLM tells its own prompts apart.
- **Options:**
  1. Ignore gate-node acquires while the queue holds and a TurboLLM prompt is executing (identified by its client ID). Consequence: a user render queued in ComfyUI during a TurboLLM job is not counted until its own next acquire (gate node v4 acquires per prompt).
  2. Count every acquire as the spec reads today. Consequence: a short "ComfyUI rendering" phase after each job.
  3. Ship gate node v5, which skips TurboLLM's client ID. Consequence: users must update the node.
- **Decision needed:** which behaviour users should see.

### SF-5: Where Settings > Media generation sits (MGEN-C-001, C-002.3, C-084.1)

- **Status:** Resolved: Settings > Media generation sits directly after Network & sharing (contract 43).

- **Open question:**
  - The spec names "Settings > Media generation" but not its place in the two-pane Settings layout (`SettingsScreen.tsx:125-133`: General, Models & loading, Voice, Tools & safety, Network & sharing, Experimental, System).
  - Settings > ComfyUI lives in "Network & sharing".
- **Options:**
  1. A new category "Media generation" in the rail. Consequence: changes the Settings navigation for every user.
  2. A section in "Network & sharing", directly above ComfyUI. Consequence: no navigation change; the setup link and the ComfyUI section share a pane.
- **Decision needed:** placement.

## media-generation · web-typescript (implementation, contract revision 43): tests that disagree with the approved spec

SF-6 to SF-10 are resolved. SF-11 to SF-14 are still open: those tests are left failing, the implementation follows the spec, and each needs the test author's update (SF-12 needs the owner's or spec author's keys).

### SF-6: Golden tests that pin the settings and capability lists from before this feature

- **Status:** Resolved: test author commit 3539c618.

- `src/link/types.test.ts` expects exactly eight `LINK_CAPABILITIES`; MGEN-C-070.5 / C-111 add `media:generate` (nine).
- `src/contract/settings.test.ts` (`DECLARED`) and `src/api/settings-equivalence.test.ts` (`NEW_KEYS`, the ComfyUI object shape) do not know `mediaGeneration` or `comfyui.startCommand` / `comfyui.workingFolder` (MGEN-C-001, MGEN-C-003.7). They also fail `npm run typecheck` (TS2741 / TS2322 in those two test files only).

### SF-7: Pre-existing guard and router tests that encode the refusals MGEN-C-031 / MGEN-C-034.4 replace

- **Status:** Resolved: test author commit 3539c618.

- `src/engines/comfy-guard.swap.test.ts` "a release landing while the render kills a starting load still has the reload of it reported once" asserts the SB-2 behaviour: a release that lands during the acquire's unload leaves the model unloaded and suspended until a second release. MGEN-C-034.4 (owner decision on SB-2) requires the model to be loaded again once the unload ends, with no holder left.
- `src/gateway/model-router.test.ts` "route: a load refused by the ComfyUI pre-start hook is a retryable 503" expects a 503 when a render acquires during the load's pre-start hook; MGEN-C-031 holds that request instead (the test author changed the equivalent real-guard test in `model-router.comfy-reload.test.ts` to "held"). Its ComfyGuard double also lacks `gpuClaimed()`, so the held path rejects with a TypeError there.

### SF-8: MGEN-C-034.3's control run cannot observe the backstop

- **Status:** Resolved: test author commit 3539c618.

`src/media/test/gpu-lease.test.ts` enables mocked timers only after the silent job reaches `rendering`. The queue's lease is armed when the queue takes the GPU, before that, so it is a real 1-minute timer and `t.mock.timers.tick(2 * 60_000)` never fires it; the test then waits 30 s real time for a reload. The first half of the test (a progress event every 5 s renews the lease, no reload) runs on mocked timers and is satisfied. Suggested fix: enable the mocked timers before submitting the silent job, or advance real time.

### SF-9: Wording of the `media:generate` capability in the Turbo Link screens

- **Status:** Resolved: the owner kept the texts as they are ("Generating images and videos on"; "Generate images and videos with this machine’s media generation, and read, list and delete the media it made for you."). No longer open.

### SF-10: The raw-spawn guard does not list the ComfyUI start (MGEN-C-003)

- **Status:** Resolved: test author commit 3539c618.

`src/test-support/raw-spawn-guard.test.ts` fails on `media/backend/comfyui/comfy-launcher.ts#launch:spawn`. MGEN-C-003 says the start command runs "detached from TurboLLM" and TurboLLM "never stops a ComfyUI it started", so it must not be tethered (util/tether.ts kills tethered programs with the daemon). The site needs adding to `RAW_SPAWN_SITES` with that reason; the list lives in the test file.

### SF-11: MGEN-C-006.3 grants a "full" link token that now includes `media:generate`

`src/media/test/forward-setup.test.ts` (MGEN-C-006.3) builds the token it expects to lack `media:generate` from `[...LINK_PRESETS.full]`. MGEN-C-070 puts `media:generate` into the full preset (`link/capabilities.ts`), so that token has the capability, H accepts the submission, and the test fails. Suggested fix: grant `LINK_PRESETS.full` minus `media:generate` (the inverse of the harness's `fullGrant()`).

### SF-12: No `string:` keys for the mode names and the status panel's close control (MGEN-C-001.2, MGEN-C-083.1, MGEN-C-084)

MGEN-C-001.2 needs Settings > Media generation to list "text to image", "text to video", "image to image" and "image to video", and MGEN-C-083.1 needs every visible text there to come from an `mgen.` key, but common.md's Strings table has no mode names (the children have `mggl.mode.*` and `mgwf.mode.*`). The status panel's close control needs a label (MGEN-C-084), and there is no key for it either. Provisional keys were added to `web/src/media/mgen-strings.ts`: `mgen.mode.text_to_image` "Text to image", `mgen.mode.text_to_video` "Text to video", `mgen.mode.image_to_image` "Image to image", `mgen.mode.image_to_video` "Image to video", `mgen.status.close` "Close". Please add them to common.md or name the keys to use.

### SF-13: The forward-pair harness never selects the fake engine (MGEN-C-005.4)

`src/media/test/forward-queue.test.ts` (MGEN-C-005.4, through `test-support/forward-pair.ts`) expects H to load the chat model again after the forwarded render. H's guard does reload it only while the engine it was unloaded from is the selected one (`ComfyGuard` / `isOnSelectedEngine`, logged as "not reloading host-chat: Fake engine is no longer the selected engine"). The other rigs (`gpu-rig.ts`, `jobs-daemon.ts`) set `config.activeEngineId = 'fake-engine'`; `forward-pair.ts` does not. Suggested fix: set it in the pair's host config.

### SF-14: `SettingsScreen.test.tsx` renders the Network & sharing category with no QueryClient

Four tests of `web/src/screens/SettingsScreen.test.tsx` (the drafts, port, open LAN and key-required ones that open Network & sharing) now fail with "No QueryClient set". MGEN-C-080 puts the live media status block inside Settings > ComfyUI, which reads the media status query (`lib/mgen-queries.ts`); the file mocks `../lib/queries` wholesale and renders without a provider. Suggested fix: render under a `QueryClientProvider`, or also mock `../lib/mgen-queries` (`useMediaGenerationStatus: () => ({ data: undefined })`).

## media-generation · web-typescript (implementation rev 8, QA fix of adc48dc8): choices to confirm

### SF-15: Where the web tab shows a job that finished while it was away (MGEN-W-002.1)

- **Status:** Open (surface built as directed by the coordinator; the owner confirms or changes it).

MGEN-W-002.1 asks the tab to show a job that finished meanwhile "done with its media item IDs", and `validation/test-ids.json` names no surface for a finished job. Built: the status panel and the Settings > ComfyUI status block (they share `MediaStatusDetails`) list the jobs the page saw end, latest first, as `mgen.status.recent_jobs` (a list) of `mgen.status.recent_job` rows (`data-job-id`), each showing its end state text (`mgen.state.done`, `mgen.state.failed` with the reason, `mgen.state.cancelled`, `mgen.state.interrupted`) and carrying one `data-media-id` element per media item. A job the page followed that the reconnect snapshot no longer lists is read once from `GET /api/v1/media-generation/jobs/:id`, because the daemon's snapshot lists only live jobs (MGEN-C-105). Choices the spec leaves open: (a) the two test IDs should be added to the test-id table; (b) the list keeps the 5 latest ended jobs (`RECENT_JOBS_SHOWN`), options: another number, or only the jobs that ended while the tab was away; (c) the list has no heading, since common.md's Strings table has no key for one (e.g. `mgen.status.recent_jobs` "Recent jobs"); (d) the media items are referenced by ID only (no thumbnail or link), as the criterion asks.

### SF-16: A routine that comes due while the GPU is held for media generation is skipped, not held (MGEN-C-031)

- **Status:** Open.

MGEN-C-031 holds "a chat turn or any other request" that needs the chat model. A routine does not refuse with `model_not_loaded`: `routines/model-swap.ts` and `routines/execute.ts` record the run as `skipped` with `skipReason: 'comfyui_busy'` (an existing rule from before this feature: "ComfyUI is rendering — try approving again shortly"). This pass left that unchanged. Options: (1) keep the skip (a routine is background work and runs again at its next time); (2) hold the run until the model is back, as a chat turn is (a run could then start long after its due time, and a hold of many minutes keeps the run open).

### SF-17: What a held request that is not a chat stream answers when its model does not come back (MGEN-C-033)

- **Status:** Open.

MGEN-C-033 ends a held chat turn with `mgen.error.reload_failed` naming the model. POST `.../compact`, a Code session turn and compact, and the External Chat API generate are now held too (the HTTP request stays open, with no time limit, until the hold ends or the client goes away); when the model is not back at the hold's end they answer HTTP 503 with code `reload_failed` and the `mgen.error.reload_failed` text (the External Chat API: error type `engine`, `retryable: true`). Before this pass they answered 409 `model_not_loaded` at once. Please confirm the status and code, or name others.

### SF-18: The ComfyUI start fields before the daemon has said where the browser runs (MGEN-C-003.8)

- **Status:** Open.

The fields become read-only with `mgen.settings.local_only` once `GET /api/v1/settings/network` answers `isHost: false`. Until that read answers (a moment after Settings opens) they are shown editable; a change made in that moment by a remote browser is refused by the daemon (403 `host_only`) and shown as a failed save. Options: (1) as built; (2) read-only until the answer arrives, which briefly shows the fields read-only on this computer too.

### SF-19: A held send that the model that came back cannot take (MGEN-C-031)

- **Status:** Open.

A send carrying a voice clip, an image, or asking for a spoken reply is now held during a swap or a gate-only hold, and checks what the model can take once it is back (after the engine has answered its audio probes). When that model cannot take it (it does not hear audio, this machine's engine reads no images, it cannot answer aloud), the turn ends with an `error` frame carrying the same code and text the send would have been refused with before (`audio_unsupported`, `vision_unavailable`, `audio_output_unsupported`, ...), and the question and its empty reply are removed (their stored clips and images go with the attachment janitor's next sweep). A /continue whose question is a voice recording puts back what it set aside, as a Regenerate refused by the engine does. Please confirm that removing the question, rather than keeping it unanswered, is what the owner wants.

## media-generation/chat · web-typescript (implementation rev 2, planning): questions before building

### SF-20: The panel and the tools need the workflows capabilities read, which is not built (MGCH-C-013, MGCH-C-014, MGCH-C-015, MGCH-C-101)

- **Status:** Open. Blocks MGCH-C-013.1, MGCH-C-013.2, MGCH-C-014.2, MGCH-C-014.3, MGCH-C-015.2 and the `size` mapping of the tools.

The panel's size presets, length default and range, the workflow list, the fields a workflow does not use, and the steps and length ranges all come from the workflow capabilities read of media-generation/workflows (MGWF-C-060, MGWF-C-061). That feature has no built target. The parent branch holds one built-in workflow per mode (`turbollm/src/media/queue/workflows.ts`) with no presets and no list route, and `MediaBootOptions.workflows` can replace a mode's workflow but cannot give two workflows for one mode, which flow:mgch-panel-advanced needs (W1 and W2). Options: (1) build media-generation/workflows (web-typescript) first and build this feature on it; (2) this feature adds a minimal capabilities read (fields, ranges, defaults and presets for the built-in workflows only, with the shape MGWF-C-060 names) that the workflows feature later takes over; (3) keep the five criteria blocked and build the rest now.

### SF-21: Whether a forced reply holds its chat while its job runs (MGCH-C-010, MGCH-C-021, MGCH-C-080)

- **Status:** Open.

A forced reply (`/image`, `/video`, the panel, output `image`/`video`) has no model turn. The spec does not say whether, while its job is queued or running, the chat accepts another send, a Regenerate or an edit. The daemon's in-flight slot (`ChatTurns.claim`) refuses a second turn in the same chat today. Options: (1) a forced reply holds no slot: the user may keep chatting or send another `/image` while the job runs (the card keeps updating in its own reply); (2) it holds the slot until the job ends, as a text reply does. Option 1 matches MGCH-C-102 (a parked turn holds nothing) and is planned unless the owner says otherwise.

### SF-22: `/image`, `/video` and the panel with no chat model loaded, and the composer during a swap (MGCH-C-010, MGCH-C-050, MGCH-C-055)

- **Status:** Open.

The web composer is disabled while no chat model is running (`ChatScreen.tsx:1266`, `:2073`, `:2132`), which also covers the time the model is swapped out for a job (SB-4 in the plan). A forced send needs no chat model, and MGCH-C-050/MGCH-C-055 expect sends during a swap. Options: (1) the composer stays enabled whenever a chat model is chosen or swapped out by the queue, and with no model at all accepts only `/image`, `/video` and the panel (a plain message answers "Load a model first."); (2) enabled only while a model is loaded or swapped out; with no model chosen, forced output is also unavailable. Planned: option 1.

### SF-23: The accepted values of the tools' `size` field (MGCH-C-001, MGCH-C-101)

- **Status:** Open.

MGCH-C-101 lists `size` among the tool arguments without its form. Options: (1) `"<width>x<height>"` within the workflow's range; (2) a preset name from MGWF-C-061; (3) both. Tied to SF-20.

### SF-24: What a chat shows to a credential that may read it but lacks `media:generate` (MGCH-C-023, MGCH-W-003)

- **Status:** Open.

A remote browser without `media:generate` gets refusals on send, and MGCH-W-003.2 restores its composer. The spec does not say what such a viewer sees for media already in the chat (results, cards, Retry, Cancel, Use as input): the media read itself needs `media:generate` (MGEN-C-070). Options: (1) results show the parent's "not allowed" marker, and Cancel, Retry, Use as input and the panel are hidden; (2) the buttons show and answer with the refusal. Planned: option 1.

### SF-25: The job request key built from a tool call or a forced send (MGCH-C-016.2, MGCH-C-101)

- **Status:** Open.

MGCH-C-101 makes the tool call ID the job's request key. The parent scopes request keys by credential only (`media/domain/queue-model.ts:55`), and nothing guarantees that an engine's call IDs are unique across chats (an engine may number them per turn; not checked against each engine in this pass), so the same ID in two chats under one owner key would return the first chat's job. Options: (1) the chat namespaces the key (`chat:<conversation>:<message>:<call id>`; forced: `chat:<conversation>:<client key>`) before it reaches the parent; (2) the parent scopes request keys by origin too. Planned: option 1, which changes no parent behaviour.

## media-generation/chat · web-typescript (implementation rev 4, daemon half)

Numbered from SF-37 because the media-generation/workflows branch uses SF-26 to SF-36.

### SF-37: The waiting count counts running and queued jobs, not the parent's model-wait count (MGCH-C-050, MGCH-C-053)

- **Status:** Open.

The parent's `modelWait().count` counts only queued jobs (`jobsLeft`). The chat tests expect the `waiting` frame to count the running job too ("one job ahead" while one job renders). The daemon counts `queueSnapshot().jobs` (running plus queued). The two readings disagree by one while a job renders. Should the parent's model-wait count include the running job, so that both surfaces read the same number?

### SF-38: `generation_parts` is a late column, not a migration

- **Status:** Open (implementation note).

`db-migrations.test.ts` pins the number of migrations at 59, so the new `messages.generation_parts` column is added through `ensureLateColumns`, as earlier late columns were. A database opened by an older build simply has no column (the older build does not read it). If the owner prefers a numbered migration, the migrations test count needs updating by the test author.

### SF-39: The reserved skill ID message lives in `agents/skills.ts`

- **Status:** Open (implementation note).

MGCH-C-018 names the key `mgch.skill.reserved_id`. The daemon has no string catalogue, so the English text is `reservedSkillIdMessage()` in `turbollm/src/agents/skills.ts`, and the routes return it with code `reserved_skill_id`. The web half shows its own keyed text.

### SF-40: A swapped-out chat model that does not come back during a parked tool turn

- **Status:** Open.

When a turn parked on its generate jobs resumes and the chat model it used does not load again, the turn ends with an `error` frame whose message is `reloadFailedMessage(hold)` and whose code is `engine_error` (the generation core's generic code for a thrown error), not a dedicated `reload_failed` code. The held-send path (MGEN-C-031) has the same message. Should both carry a dedicated code that clients can key on?
### SF-41: The workflow capabilities fixture in the chat web tests does not match the workflows plan's shape (MGCH-C-013, MGCH-C-014, MGCH-C-015; SF-20)

- **Status:** Resolved, option 1 (see the update below).

`web/src/test/mgch-composer-daemon.ts` answers a capabilities read with fields carrying `range: [min, max]`, a `length_s` field and size presets inside `width`/`height`. The workflows plan (section 5, `@contract/media-workflows`) has `fields.length` with `min`/`max`/`default`, and `presets` on the workflow. The chat panel is built against the plan's shape behind `useWorkflowCapabilitiesSeam()` (`web/src/media/chat/panel-workflows.ts`), so the five SF-20 tests (MGCH-C-013.1, 013.2, 014.2, 014.3, and the panel workflow read) stay red until MGWF-C-060 lands. Then either the fixture or the plan's shape has to change. Options: (1) the test author updates the fixture to the plan's shape; (2) the plan takes the fixture's shape. Proposed: option 1.

### SF-42: The panel in a chat that does not exist yet (MGCH-C-012, MGCH-C-016)

- **Status:** Open.

The composer creates a chat on the first send. The spec does not say whether the panel can be opened on a blank chat screen. This build shows the panel's open button only in an existing chat: opening it on a blank screen would need the chat-creation step that is now inline in `ChatScreen.send` (RP-42). A typed `/image` in a new chat creates the chat as a plain send does. Options: (1) keep it as built; (2) Generate creates the chat first.

### SF-43: Whether the composer keeps its text after a panel Generate (MGCH-C-016)

- **Status:** Open.

The panel starts from the composer's text and first image. The spec does not say whether an accepted Generate clears them from the composer. This build leaves the composer as it was, because the panel's prompt may have been edited away from it. Options: (1) leave it; (2) clear it when the panel started from it.

### SF-44: The panel sends size only when it differs from the workflow default (MGCH-C-013, MGCH-C-016)

- **Status:** Open.

The forced send body takes a preset name (SF-23). This build sends `size` only when the chosen preset is not the workflow default, so a send at the default follows a later change of the default. Options: (1) as built; (2) always send the chosen preset.

### SF-45: A stored reply interleaves text and generation parts only while it streams

- **Status:** Open.

While a reply streams, its timeline puts each generation card where its tool call happened. A stored reply's `timeline` carries `generation` blocks, but this build renders a stored reply's cards after its text (the timeline-ordered card list is kept, the text is not split). Options: (1) as built; (2) split stored text around generation blocks as the stream does.

### SF-46: Link down and reconnecting states on the chat card are not wired (MGCH-C-030, MGCH-C-037)

- **Status:** Open.

`media/chat/card-view.ts` has `linkDown` and `queuePhase` inputs from the vectors, but the card passes `linkDown: false` and `queuePhase: 'idle'`: the web tests do not cover them on the card, and the parent's link status does not yet say which job a dropped link affects. Options: (1) wire them from the parent's link status and `mgen.queue` once that says it per job; (2) leave them as the vectors only.

### SF-47: MGCH-W-001.2 expects a timed model wait read under fake timers turned on after the read was scheduled

- **Status:** Resolved by the test author (option 1): fake timers now start before the waiting frame.

The test mounts the waiting notice (which reads the model wait state at once and schedules the next read `value:mgch.wait.poll_s` later), then calls `vi.useFakeTimers` and waits up to 4 s of fake time for a timed read. A timer scheduled before `vi.useFakeTimers` is a real timer and does not fire on fake time; the 40-step loop takes only milliseconds of real time. No implementation that reads at mount and schedules the next read with `setTimeout`/`setInterval` (or TanStack's `refetchInterval`) passes it. Options: (1) the test author turns on fake timers before the waiting frame arrives, as MGCH-C-051.1 does; (2) the spec asks for something else. Proposed: option 1.

### SF-41 (update after MGWF-C-060 merged, commit a97b1082): the chat tests still read capabilities in another shape

- **Status:** Resolved, option 1 (test author, fix mode). `web/src/test/mgch-composer-daemon.ts` now serves
  `@contract/media-workflows` `WorkflowCapabilities` (typed by the contract): all eight fields per workflow, `min`/
  `max`/`default` ranges, `fields.length` for video, `presets` on the workflow, `readiness`, `frames`, `waiting`,
  `models`, `host`. `src/chat/media/test/tool-offer.test.ts` reads `workflow.presets` of the active text to image
  workflow, checks the landscape preset differs from the default preset, drives a `generate_image` call with
  `size: "landscape"` and asserts the job's requested width and height equal the preset. MGCH-C-013.1, 013.2 and the
  preset case pass; each fails when the panel's preset or length read, or the daemon's preset lookup, is removed.

The panel now reads `useWorkflowCapabilities()` and `@contract/media-workflows`, which the workflows feature built and
tests (MGWF-C-060.2, MGWF-C-061.1): presets on the workflow (`workflow.presets`), length as `fields.length` with
`min`/`max`/`default`. Three chat tests read another shape and stay red for that reason only:
- `web/src/media/chat/panel-fields.test.tsx` MGCH-C-013.1 and MGCH-C-013.2: `web/src/test/mgch-composer-daemon.ts`
  serves presets inside `fields.width`/`fields.height` and length as `fields.length_s` with `range`. The panel shows no
  presets (`expected [] to deeply equal ['square', 'landscape']`) and no length default (`expected +0 to be 6`).
- `src/chat/media/test/tool-offer.test.ts` "MGCH-C-001.1 (MGCH-C-101 size, SF-23) ... landscape preset": it reads the
  real daemon's capabilities and looks for `workflow.fields.size.presets`; the contract has no `size` field (the eight
  fields are prompt, negative_prompt, input_image, width, height, length, seed, steps) and the daemon answers
  `presets: [{name: 'landscape', width: 1216, height: 832, ...}]` on the workflow. The test fails at its precondition
  before the tool call. The daemon maps a preset name to the workflow's preset size (MGCH-C-101), but no test of mine
  could show it: the test file is read-only to the implementer.
Options: (1) the test author reads `workflow.presets` and `fields.length` (`min`, `max`, `default`) in both places, as
proposed in SF-41; (2) the contract changes shape, which reopens MGWF-C-060 and the Workflows section. Proposed: (1).
MGCH-C-014.2, MGCH-C-014.3 and MGCH-C-015.2 read only IDs, names, `supported` and the steps range, which both shapes
share.

### SF-48: What the panel shows before the capabilities read answers, or when it fails (MGCH-C-013, MGCH-C-014, MGCH-C-107)

- **Status:** Open.

The panel opens at once; the capabilities read is a network read (on a forwarding device, through the link) that may
be slow or refused (`retry: false`). The spec says the panel's fields come from the read but not what it shows until
then. This build, without choosing values of its own: the size field with no choices, no workflow choices, no field
marked unused, the parent's steps (1 to 150) and length (1 to 30 s) ranges for the local checks; a Generate meanwhile
sends no size and no workflow, so the daemon uses the active workflow's defaults and checks the ranges itself. A
failed read leaves the panel in that state with no message. Options: (1) as built; (2) Generate disabled and a
loading note until the read answers, and an error text (which key?) when it fails; (3) the built-in default
workflow's values (`value:mgwf.preset.*`, `value:mgwf.default.video_length_s`) until the read answers, which may
differ from the host's active workflow.

### SF-49: The size field for a workflow without size presets (MGCH-C-013.1, MGWF-C-061)

- **Status:** Open.

The default image to image and image to video workflows report width and height unsupported and `presets: null` (the
size follows the input image). MGCH-C-013.1 says Image mode shows size, so with an input image the panel shows the size
field with no choices (and sends none). Options: (1) as built; (2) hide the field for such a workflow; (3) show it
disabled with `string:mgch.panel.field_unused`, as MGCH-C-014.3 does for advanced fields.

### SF-50: A size preset name when the capabilities read is refused (MGCH-C-101)

- **Status:** Open.

A tool call or forced send with `size: "landscape"` needs the workflow's presets. On a forwarding device whose media
host is out of reach the read is refused; this build then refuses the size as `invalid_input` on `size` ("must be
<width>x<height> or a size preset name of the workflow"), while a `<width>x<height>` size needs no read. A preset name
the workflow does not list is refused the same way. Options: (1) as built; (2) leave the size out and let the job run
at the workflow default; (3) answer with the parent's link refusal instead.

## media-generation/workflows · web-typescript (implementation rev 2, planning): questions before building

Raised while planning (`docs/dexter/media-generation-workflows-web-typescript-plan.md`). No production code is written for these until answered; every other criterion can be built.

### SF-26: Readiness when ComfyUI answers but its node listing cannot be read, and for a backend with no listing (MGWF-C-010, MGWF-C-012, MGWF-C-103)

- **Status:** Open. Blocks the parent-compatibility rule (plan section 9).

MGWF-C-103 computes readiness from ComfyUI's node listing and defines `not_checked` only for a backend that is not `ready`. It does not say what a workflow reads when ComfyUI answers its health check but `GET /object_info` fails, times out or returns something that is not a listing (an old ComfyUI, a proxy, a stub), nor for a selected backend that has no listing at all (the parent's test backend). This matters beyond tests: the parent's own verified tests run on a comfy-stub with no listing and on the test backend, and every one of their jobs would be refused if such a workflow read anything that refuses. Options: (1) `not_checked`, so jobs are accepted and a fault shows at render time as the backend reports it (as MGWF-C-012 already allows for a stopped ComfyUI), with one log line naming the listing failure; (2) `invalid` with a new reason string, refusing jobs until the listing can be read; (3) keep the last good listing while ComfyUI answers. Planned: option 1 (with 3 when a listing was read before), which keeps the parent's tests green and the comfy-stub listing opt-in.

### SF-27: The shipped default models (MGWF-C-004)

- **Status:** Open. Blocks MGWF-C-004.1 to .5 and the real shipped manifest; nothing else.

MGWF-C-004 leaves the choice to implementation within four rules (open licence allowing download, use and redistribution; nodes built into the target ComfyUI version; renders within 12 GiB; owner sign-off in a decision record). No candidate was verified in this planning pass. Candidates to evaluate: text to image FLUX.1 [schnell] (Apache-2.0) at fp8; text to video and image to video Wan 2.1 T2V 1.3B, or Wan 2.2 TI2V 5B (Apache-2.0); image to image an instruction-edit model, for which no candidate meeting both the licence rule and 12 GiB was found yet (several edit models carry non-commercial licences, others exceed 12 GiB). Options: (1) the implementer researches and proposes one set with evidence in the decision record, the owner signs off, then the manifest is built; (2) the owner names the models; (3) the image to image default may use a model above 12 GiB or a different licence class (a spec change). The decision record path is proposed as `docs/decisions/media-generation-workflows-defaults.md` (force-added). Everything else of the feature is built and tested on the test manifests.

### SF-28: The parent's verified test submits `workflow_id: 'default'` (MGEN-C-010.2, MGWF-C-051)

- **Status:** Open.

`turbollm/src/media/test/jobs-submission.test.ts:150` (MGEN-C-010.2, verified on the parent) submits `workflow_id: 'default'`, the ID the parent's placeholder catalogue used. MGWF-C-051 refuses an unknown workflow ID with `invalid_input`, and the default IDs this feature uses are `default.<mode>` (the vectors' `default.text_to_image`, `default.image_to_video`). Once this feature lands, that parent test fails. Options: (1) the test author changes the test to `default.text_to_video` (a test edit on the parent's criterion, re-verified with this target); (2) `default` is accepted as an alias of the mode's default workflow (one more ID rule users could see; MGWF-C-051 would need to say so); (3) the default IDs become the bare word `default` per mode (but IDs must be unique across modes for MGWF-C-051.2's "workflow of another mode" refusal). Planned: option 1.

### SF-29: Which setting is "the install location in Settings > ComfyUI" (MGWF-C-028, MGWF-C-107)

- **Status:** Open. Blocks the install-location half of MGWF-C-028 and `mgwf_destination/de-002`.

MGWF-C-107 says the install is "the parent folder of the gate node's custom nodes folder or the location in Settings > ComfyUI", and `de-002` has an `install_location` with no gate node. Settings > ComfyUI has no install location: the approved parent replaced it with a start command and a working folder (MGEN-C-003). Options: (1) the working folder is the install location (often true, but a user may start ComfyUI from a launcher script in another folder, and then models would be written to the wrong place); (2) a new field "ComfyUI folder" in Settings > ComfyUI, changed only from this computer like the start fields; (3) only the gate node install counts (drop `de-002`). Also needed for (1) and (2): which wins when the gate path and the location disagree. Planned if the owner has no preference: option 2, gate path winning, because a wrong destination writes multi-gigabyte files where ComfyUI never looks.

### SF-30: A model download when the free disk space cannot be read (MGWF-C-022, MGWF-C-107)

- **Status:** Open.

The existing guard skips the check when `statfs` fails and starts the download (`downloads.ts:763-770`, SB-9). MGWF-C-022 states the rule only for a known free space. Options: (1) refuse with `string:mgwf.download.insufficient_disk` showing the needed size and "unknown" free (a new string); (2) start, as today, and log; (3) refuse for model downloads only and leave chat model downloads as they are. Planned: none until answered; the disk rule itself is built.

### SF-31: The Downloads panel and the Turbo Link downloads façade can pause, resume, cancel and discard media model downloads without `config:write` (MGWF-C-070, MGWF-C-109)

- **Status:** Open.

Media model files are ordinary rows of the download manager, so they show in the existing Downloads panel (MGWF-C-023.2) and answer its controls, which need `downloads:write` (`auth.ts:810`), not `config:write`; the Turbo Link façade also exposes `DELETE /api/link/v1/downloads/:id` (`link/link-client.ts:228`). MGWF-C-070 says pausing, resuming or cancelling a model download needs `config:write` and is refused to any linked device. Options: (1) the downloads routes check `config:write` (and refuse link tokens) for rows that belong to a media model set; (2) the Downloads panel shows those rows read-only with a pointer to Settings > Media generation > Workflows; (3) accept that the Downloads list follows its own rules. Planned: options 1 and 2 together, if the owner agrees.

### SF-32: This computer's host name as a local address also changes the parent's `shares_gpu` default (MGWF-C-107, MGEN-C-032.3)

- **Status:** Open.

MGWF-C-107 counts this computer's host name as local (`de-007`). The parent's locality helper (`media/domain/shares-gpu-default.ts:10-15`, `media/shares-gpu.ts:14-18`) knows loopback and interface addresses only. Options: (1) one helper for both: a ComfyUI address written as the host name then also defaults "shares this computer's GPU" to on (consistent; a visible change for users who typed their host name); (2) two helpers, the parent unchanged. Planned: option 1.

### SF-33: How quickly the daemon notices a ComfyUI started outside TurboLLM (MGWF-C-011.1, MGEN-C-004)

- **Status:** Open.

MGWF-C-011.1 needs the rows to change when ComfyUI starts while the section is open, and MGWF-C-103 fetches the listing on the backend's `ready` transition. Today the daemon reads availability only when some client asks (SB-8), at worst every 30 s from an open browser. Planned: a daemon-side availability watch with an injected clock; the interval is user-visible as the delay before rows update. Options: (1) every 5 s while any event-channel subscriber is connected, never otherwise; (2) every 5 s always; (3) every 2 s while subscribed. Planned: option 1 unless the owner prefers otherwise.

### SF-34: Manifest entries without ranges, defaults or presets (MGWF-C-102, MGWF-C-060.2, MGWF-C-061.1)

- **Status:** Open (confirmation).

MGWF-C-102 says each manifest entry holds ranges, defaults and presets; the test manifests (`fixtures/manifest-*.json`) hold none. Planned: these fields are optional in the manifest; when absent, ranges are the parent's bounds intersected with the mode's side range (`value:mgwf.image.side_range`, `value:mgwf.video.side_range`), the video length range and default are `value:mgwf.default.video_length_s`, presets are `value:mgwf.preset.image` or `.video`, the fps is the entry's or `value:mgwf.default.fps`, and steps and other defaults are the graph's value at the field's first target (as for an imported workflow). This matches the vectors (`mgwf_resolve/rs-001`, `mgwf_presets/ps-001`, `ps-002`). Please confirm.

### SF-35: What a browser without `config:write` sees in the Workflows section, and the capability of Check again and the edit read (MGWF-C-070, MGWF-W-001)

- **Status:** Open.

MGWF-W-001 covers a browser with `config:write`. A remote browser with only `media:generate` can read the capabilities but every write is refused. Options for the screen: (1) the rows and readiness show, and every write control (import, edit, replace, delete, choose, download, remove, pause, resume, cancel, Check again) is hidden, with a line saying changes need a credential with configuration access; (2) the controls show and answer with the refusal. And for the API: Check again changes nothing stored but makes the daemon fetch from ComfyUI; the edit dialog needs the stored graph's nodes. Planned: (1), with Check again and the edit read both under `config:write`.

### SF-36: The message for a file nested too deeply to be a graph (MGWF-C-042.6, MGWF-C-104)

- **Status:** Open (low).

MGWF-C-104 asks for a nesting limit; measure:mgwf-import-hostile-files only says the deep file must not be accepted. The message is not given. Options: (1) `string:mgwf.import.error.not_a_graph` (no new string); (2) a new string ("This file is nested too deeply to be a ComfyUI workflow."). Planned: option 1, with a nesting limit of 64.

### SF-37: The replacement test reads problems from a 200 answer through a helper that ignores every answer under 300 (MGWF-C-047.2)

- **Status:** Resolved by the test author (test was wrong). The replacement's flagged targets are now read from `body.problems` of the 200 answer by a separate `flaggedProblem` helper (`is-workflow-jobs.ts`); `problemNamed` still only accepts refusals, so the stale-save step still needs a refusal. The mapping comparison now ignores fields listed with no targets (`input_image: []`, `length: []` mean unmapped, as an absent field does). MGWF-C-047.2 passes.

`mgwf-edit-delete-active.test.ts` (MGWF-C-047.2, vector mc-014) asserts that `POST /workflows/:id/replacement` answers 200 and then calls `problemNamed(replacement, 'mgwf.mapping.error.missing_target', ...)`. `problemNamed` reads `problemsOf` (`test-support/is-workflow-jobs.ts:64`), which returns no problems for any status below 300, so the assertion cannot pass for any 200 answer, whatever it carries. The daemon answers 200 with `{ replacementId, nodes, mapping, problems: [{ code: 'mgwf.mapping.error.missing_target', field, params: { node, input, ... } }], readiness }`. Options for the test author: (1) read `body.problems` for a 2xx answer in `problemsOf`; (2) expect the replacement to answer 4xx with the flagged targets (it is not a refusal: the user is shown the targets to remove). Option 1 seems intended.

### SF-38: The shipped manifest is a placeholder until the default models are decided (SF-27, MGWF-C-004)

- **Status:** Open (follows SF-27).

The owner decided to build against the test manifest and decide the default models later (MGWF-C-004 waived). The daemon bundles `turbollm/src/media/workflows/manifest/default-workflows.json`, which holds the parent's own built-in graphs (`comfyui-graph.ts`: the SD 1.5 checkpoint loader, KSampler at 20 steps, the image and animated WEBP savers at 8 fps) with no model files to download, so readiness reads `models_missing` only when that checkpoint is absent and the Download models action never appears for a default until real entries replace it. Nothing else depends on its content; tests use `MediaBootOptions.workflowManifest`.

### SF-39: The `models` part of a mode's capabilities: one shape for the web tests and the daemon tests (MGWF-C-028, MGWF-C-060)

- **Status:** Decided by the implementer (please confirm).

The web fixtures (`web/src/test/mgwf-spec.ts` `ModeModels`) read the row's route as `route`, `manualReason` and `manualFiles`; the daemon checks read `modes[mode].models.manual: [{ workflowId, reason, files }]`. `@contract/media-workflows` `ModeModels` carries both: `route`, `manualReason` and `manualFiles` summarise the mode's active workflow (what the row shows), and `manual` lists every manual-route workflow of the mode, plus `download` (the set in progress) and `removable`. Neither test set needs changing.

### SF-40: The parent's storage probe counts the workflow records under `<data>/media/workflows/` as media files (MGEN-C-043.3, MGEN-C-060.4, MGWF-C-101)

- **Status:** Resolved by the test author (helper was out of date). `mediaStorageFiles` skips everything under `<data>/media/workflows/` (plan section 4 records), as it skips the swap record; any other file under `<data>/media` still counts. MGEN-C-043.3 and MGEN-C-060.4 pass.

The workflows plan (section 4) and the workflows checks (`mgwf-defaults.test.ts:217`, `mgwf-privacy.test.ts:59`, `is-workflow-jobs.ts:54`) keep the kept default copies and imported records under `<data>/media/workflows/`. The parent's `mediaStorageFiles` (`src/media/test/test-support/progress-storage.ts:28`) lists every file under `<data>/media` except `swap-record.json` as a media, partial or temporary file, so `MGEN-C-043.3` (progress-cancel) and `MGEN-C-060.4` (progress-restart) now see `workflows/defaults/<mode>.json` (written the first time a default's version takes effect, which any job or capabilities read does). Both tests otherwise pass. Proposed: the probe's `NOT_MEDIA` also skips `workflows/` (as it skips the swap record, which lives there for the same reason). The other option, moving the workflow records out of `<data>/media`, breaks the workflows checks instead.

### SF-41: The parent's longest video (30 s, `mgen_submission/sub-021`) against the workflows default length range of 1 to 5 s (MGEN-C-011.5, MGWF-C-063.1, SF-34)

- **Status:** Open.

Under SF-34 a manifest entry without a length range gets `value:mgwf.default.video_length_s` (1 to 5 s, default 3), and MGWF-C-063.1 refuses 6 s on the default text to video workflow (test manifest). The parent's verified `MGEN-C-011.5` vector sub-021 accepts 30 s on text to video with the shipped defaults. The placeholder shipped manifest (SF-38) therefore gives its two video defaults an explicit length range of 1 to 30 s, default 3, which keeps the parent's behaviour until the real defaults are chosen; the real manifest must either carry a range up to 30 s or the parent vector must change with it.

### SF-42: Strings the Workflows section needs that `common.md` has no key for (MGWF-C-073.1, MGWF-W-001.2)

- **Status:** Open.

Three visible texts have no `mgwf.` key: (1) the message for a drop of more than one file or a folder (MGWF-W-001.2): the web catalogue carries a provisional `mgwf.import.drop_one_file` = "Drop one workflow file at a time." in `turbollm/web/src/media/workflows/mgwf-strings.ts`; (2) the remove control of a mapping target reuses `mgwf.remove.accept` ("Remove") and the mapping step's cancel reuses `mgwf.confirm.decline` ("Cancel"); (3) no key announces a download start, so the live region says the mode name with `mgwf.download.progress`. The spec should add keys for (1) and (3), and either confirm the reuse in (2) or add `mgwf.mapping.target_remove` and `mgwf.mapping.cancel`.

### SF-43: The web test harness reads an uploaded file with `File.text()`, which the pinned jsdom (25.0.1) does not have (MGWF-C-040, MGWF-C-043-047, MGWF-C-049, MGWF-C-071.2, MGWF-C-072.1, MGWF-C-073.1, MGWF-W-001)

- **Status:** Resolved by the test author (harness was wrong). `mgwf-fake-daemon.ts` reads the uploaded part with `FileReader.readAsText` (`textOf`); no tool or config change. All 55 tests in `web/src/media/workflows/` and the 5 in `src/lib/mgwf-queries.test.tsx` pass.

`turbollm/web/src/test/mgwf-fake-daemon.ts:126` records a multipart body with `await part.text()`. Vitest's jsdom environment gives the page jsdom's `File` and `FormData`, and jsdom 25.0.1 implements neither `Blob.text()` nor `arrayBuffer()`, so every import or replacement call throws `TypeError: part.text is not a function` inside the fake and the mapping step never opens. No implementation can avoid it: jsdom's `FormData` only accepts jsdom blobs. With a local, uncommitted shim that gave the uploaded `File` a `text()` through `FileReader`, 54 of the 55 tests in `src/media/workflows/` passed; the shim was removed before the commit. Fix in the harness: read the part with `FileReader` (jsdom has it), or move the web dev dependency to a jsdom release with `Blob.text()`.

### SF-44: MGWF-C-071.2 expects a node label inside the prompt block, but the import answer it builds has no prompt target

- **Status:** Resolved by the test author (test was wrong). checks.md flow:mgwf-markup-as-text expects the node label inside the prompt block, so the daemon maps node 6 (the markup-titled positive encoder); the test's import answer now carries `proposals.text_to_image.prompt = [["6","text"]]`. MGWF-C-071.2 passes and would fail if the title were rendered as markup.

`MappingDialog.test.tsx` "MGWF-C-071.2" imports `t2i-markup-title.json` and looks for `mgwf.mapping.node_label` inside the prompt field block. The answer comes from `importAnswer()`, whose proposals come from `vectors-proposal` cases, and no case covers `t2i-markup-title.json`, so every field is unmapped and the block correctly shows `mgwf.mapping.unmapped` with no target. The answer should carry `proposals.text_to_image.prompt = [["6","text"]]` (or a proposal vector for that graph should be added).

### SF-45: MGWF-C-012.2 (a job queued while ComfyUI is stopped) against the parent's MGEN-C-003.5

- **Status:** Open.

`mgwf-edit-delete-active.test.ts` MGWF-C-012.2 expects a job submitted with ComfyUI stopped and no start command to stay queued. The parent's verified MGEN-C-003.5 fails such a job at once when the backend cannot be started. The two cannot both hold; the daemon keeps the parent behaviour until the spec says which wins.

### SF-46: MGWF-C-002.3 expects `models_missing` on a fresh install with every file of the new version placed

- **Status:** Resolved by the test author (test was wrong). checks.md flow:mgwf-update-new-model's negative case is a fresh data folder on the same stub, where the LoRA is absent; the fresh world now places every v2 file except `mgwf_detail_lora.safetensors`. MGWF-C-002.3 passes.

`mgwf-defaults.test.ts` MGWF-C-002.3 places every model file of manifest v2 (including the LoRA) and then expects the v2 default to read `models_missing`. Under MGWF-C-010.1 a workflow whose referenced files are all present and whose node types are known reads `ready`. Either the test should leave one v2 file out, or the criterion's wording needs a case explaining why it is missing.

### SF-47: MGWF-C-042.6 failed once with a status poller seeing a `Response` that failed `instanceof Response`

- **Status:** Test hardened by the test author. The poller judged a read by `instanceof Response` and recorded only `String(result)`, so a rejection and a foreign-realm answer looked alike. It now counts a rejection (with its name, message and cause), a non-answer or a non-2xx status as a failure, so a recurrence names its real cause. No cross-realm source was found in the workflow world (no stubbed `fetch` or `Response`). MGWF-C-042.6 passed in 3 runs.

One run of `mgwf-import.test.ts` failed MGWF-C-042.6 because the parent's status poller received three answers that failed `instanceof Response`; a standalone probe of the same stubs gave `true`. It looks like a test-environment flake (two `Response` realms), not a product failure; recorded so QA does not read it as a regression if it recurs.

### SF-48: Two download recovery tests read the partial file after the model-host stub destroyed its socket before its writes drained (MGWF-C-025.1, MGWF-C-027.2)

- **Status:** Resolved by the test author (harness was wrong). `model-host.ts` now waits for the write callback of the last piece before a cut, then 300 ms for the client to read it, before destroying the socket; uncut responses are unchanged. MGWF-C-025.1 and MGWF-C-027.2 passed in 5 runs. MGWF-C-027.2 does not use the cut; its empty partial file was not reproduced.

`model-host.ts` `stream()` writes the first MiB without waiting for `drain` and then calls `res.socket.destroy()`. A destroyed socket drops what the kernel has not sent, and the client's fetch then errors its body stream, which by the streams standard discards chunks already queued. On this machine the daemon received none of those bytes in every run, so MGWF-C-025.1 reads "the bytes received are kept (0)". The daemon keeps whatever prefix it did write and Try again asks `Range: bytes=<prefix>-` (a media model row whose body ends short now fails `network` and keeps its `.part`). MGWF-C-027.2 failed the same way on two runs while MGWF-C-027.1, with the same setup up to that point, passed: the partial file was empty when the test read it. Suggested harness fix: end the cut response only after `drain` (or after a short pause), so a known prefix reaches the client.

### SF-49: MGWF-C-020.1 waits for a partial file of a download that is not throttled

- **Status:** Resolved by the test author (test was racy). MGWF-C-020.1 now waits for the first model-host request (`until`) in place of a partial file of an unthrottled download.

`mgwf-downloads.test.ts` MGWF-C-020.1 calls `waitForPartBytes(w, VIDEO.t2v, 1)` after the accept with no throttle on the model host; a few-MiB file on loopback can finish before the first poll, so the `.part` never exists when looked at. It passed in the last runs; it can fail on a fast machine.

### SF-50: MGWF-C-025.2 fails about one run in three: the resumed file's checksum differs, or the set never reaches done

- **Status:** Fixed in the product by the implementer (a product race, as suspected); QA to confirm. Cause: the daemon's teardown (boot.ts `close`) stopped downloads only for a restart (`pauseAll`); a plain `close()`, which the workflow world's in-process `reboot()` uses, left the first daemon's download manager running, so its throttled transfer went on appending to the `.part` that the second daemon restored paused and resumed from. `pauseAll` also waited only for the rows it paused itself, not for a run of a row paused or cancelled just before that was still closing its `.part`. Now every close calls `DownloadManager.stop()`: nothing starts from then on, every run is aborted, and the stop resolves only once every run has returned (its body read aborted and its write stream closed; `pipeline()` settles only after every stream has), before the store closes. A run ended by the stop leaves its row as the manifest has it (no `cancelled`, no persist), which `restore()` brings back paused, so a shutdown still does not pause rows. `pauseAll` now waits for every run that is still ending. The media model downloads ignore row changes after their stop (no ticker restarted, no event sent by a stopped daemon). MGWF-C-025.2: 8 of 8 runs of `mgwf-download-recovery.test.ts` passed (5/5 tests each); before the fix it failed 2 of 6 (test author's runs).

`mgwf-download-recovery.test.ts` MGWF-C-025.2 failed in 2 of 6 runs at 442401f0 plus the test fixes of SF-48 (the model host serves this throttled, uncut file exactly as before): once `mgwf_t2v_1b.safetensors finishes with its checksum` (the verified file's bytes differ from the manifest's), once `no event for "the text_to_video set done" within 120000 ms` after nine `mgwf.download` events. The test reads the `.part` size after `first.reboot()` returns and expects Resume to ask `Range: bytes=<size>-`. A wrong checksum fits a write of the first daemon's download landing in the `.part` after its stop returned (the reboot runs in the same process), so the resume starts from a size that later grows. Suggested check for the implementer: the download manager's stop awaits the abort of each body read and the close of each `.part` handle before it resolves.

## media-generation/gallery · web-typescript (planning)

Raised while planning `docs/dexter/media-generation-gallery-web-typescript-plan.md` (contract revision 21, target revision 2). Numbering starts again at SF-1 for this section. No production code was written. Each entry gives a recommended answer. The suspected bugs SB-13 to SB-21 are in the plan's "Suspected bugs" section. Parent follow-ups SF-12 and SF-15 touch the gallery; SF-16 and SF-18 do not (plan, section 8).

### SF-1: How thumbnails are decoded: the daemon has no image or video decoder (MGGL-C-004.1, .2, .4, .5, MGGL-C-003.4, MGGL-C-102)

- **Status:** Open. Blocks every thumbnail criterion, and with them every flow that waits for "tiles show thumbnails".

**The problem.** MGGL-C-102 makes thumbnails on the media host, decoded from the stored file under a pixel limit and written without metadata. The daemon's dependencies (`turbollm/package.json`) hold no image decoder or encoder and no video decoder. The parent reads video width, height and duration by parsing MP4 and WebM boxes itself (`src/media/store/mp4-facts.ts`, `webm-facts.ts`); that gives no pixels. MGGL-C-004.2 needs the first frame of an H.264 or VP9 video, which takes a real video decoder. MGGL-C-003.4 needs the first screen of tiles within 2 s with half the thumbnails not yet made.

**Options:**

1. **A native image library (sharp/libvips) plus an ffmpeg binary for video.** Fast enough for C-003.4. Adds native packages for each desktop platform to the release, and an ffmpeg binary (licence and size: an LGPL build is tens of MB).
2. **Pure JavaScript or WebAssembly image decoders (PNG through `zlib`, JPEG, WebP through wasm) in a worker pool, and ffmpeg for video only when the host has one.** For example, the one ComfyUI's video nodes install, or a path set in Settings. No native packages. Video thumbnails show `string:mggl.thumb_unavailable` on hosts without ffmpeg, so C-004.2 holds only where ffmpeg is found. C-003.4 is at risk for 2048 px images without a warm cache.
3. **Bundle ffmpeg and use it for images and video alike.** One tool and predictable results; the largest download and the licence obligations of option 1.

**Recommendation:** option 2 for images and option 1's ffmpeg for video, bundled as an LGPL build only if the owner accepts the size. Otherwise video thumbnails are unavailable where no ffmpeg is found, and C-004.2's check runs on a host that has one. Thumbnails are written as JPEG (small, no metadata). The choice is recorded in `docs/stack-decision.md` once decided.

### SF-2: A chat file that leads the archive and carries each item's hash, against a streamed first byte and "a file gone when reached" (MGGL-C-105, MGGL-C-033.2, MGGL-C-034.2, MGGL-C-032.2)

- **Status:** Open. Blocks the with-media export.

**The conflicts:**

1. MGGL-C-105 puts `chat.turbollm-chat.json` first, with each description's byte size and content hash. The media record has no hash (MGEN-C-108). Computing hashes at export time means reading every media file (up to 4 GiB) before the first byte, which breaks MGGL-C-033.2, where the first bytes arrive before the last media file is read.
2. MGGL-C-105 also says "an item whose file is gone when reached is written as a description marked deleted". By the time that entry is reached, the chat file has already been sent with that item's entry name and hash, and the archive size is already fixed.

**Recommendation:**

1. The parent records `sha256` on the media record. It is an extension field (MGEN-C-108), computed while the file is staged, so it costs no extra read. Items stored before this change are backfilled once in the background at daemon start. On a forwarding device, the host's record carries the hash.
2. An export pins its fixed item set against the orphan sweep from start to end and reads pinned files even when an item is deleted meanwhile. A delete during an export therefore always yields a complete entry, which MGGL-C-034.2 allows ("either complete ... or absent").
3. A file removed outside TurboLLM during an export aborts the download. The browser shows a failed download, and the log line says `failed`. No archive is ever a valid-looking file with a missing entry.
4. The sentence "written as a description marked deleted" then applies only to items already deleted when the export starts.

### SF-3: The created time of imported items, and Media register taking one (MGGL-C-040.3, MGGL-C-005.7, MGEN-C-055)

- **Status:** Open.

**The conflicts:**

- MGGL-C-040.3 lists imported items "with their recorded mode, prompt and created time", which reads as the original created time from the export.
- flow:mggl-import-live-other-browser (MGGL-C-005.7) expects the three imported items "at the top in created-time order". With original created times they sort among the existing items, including their own originals, not at the top.
- Media register (MGEN-C-055, `registration-body.ts`) takes no created time: the store stamps the registration time.

**Options:**

1. **Original created time.** The gallery shows the item where it was made. Register gains `created_at`, and C-005.7's observation becomes "in created-time order".
2. **Import time.** The items appear at the top, and C-040.3's "created time" becomes the import's.

**Recommendation:** option 1. Accept `details.created_at` on Media register for any caller, held to a time between 0 and now. Pass it on to the media host for a forwarded registration, and keep the host's value on the device (SB-16). Revise C-005.7's observation.

### SF-4: How long a download address lives, and how the viewer plays a video from a remote browser (MGGL-W-002.3, MGGL-C-006.2, MGGL-C-104)

- **Status:** Open.

MGGL-W-002 asks for a "short-lived, single-use" download address, but no value gives its lifetime, and flow:mggl-web-remote-download needs one ("after its lifetime"). MGGL-C-006.2 expects the viewer's seek to be answered with 206 ranges. A `<video>` element cannot send the API key header, so a remote browser needs an address of its own. A single-use address cannot serve the several range requests one playback makes.

**Recommendation:**

- **Download address:** 60 s, single use, bound to the item and to the credential that asked.
- **View address:** reusable for 10 minutes, item- and credential-bound, inline (not an attachment), range-capable, and answering not found once the item is deleted.
- Both lifetimes go in the Values table as `value:mggl.download.address_s` and `value:mggl.view.address_s`, read in tests through the injected clock.
- The route that serves them (`/api/v1/media-transfer/:token`) is exempt from the API key check because the token is the credential. This needs the owner's security sign-off.

### SF-5: Whose local time names a download and an export (`value:mggl.download.name`, `value:mggl.export.name`, MGGL-W-002.4)

- **Status:** Open.

`value:mggl.download.name` uses "local created time", and the checks use the browser's time zone (contract:mggl-download-bytes sets the browser to UTC+01:00). The daemon builds the attachment name (MGGL-C-104) and does not know the browser's zone. The existing text-only export names its file with the UTC date (plan SB-21).

**Recommendation:** the page sends its IANA time zone when it asks for an address. Both names, download and with-media export, use it, and so does the text-only export name made through the dialog. The name is not file content, so MGGL-C-031.3 is unaffected. Please confirm the change to the existing text-only name.

### SF-6: What the workspace sidebar shows in Media mode (MGGL-W-001)

- **Status:** Open.

MGGL-W-001 places Media in the workspace mode control but does not say what the sidebar below it lists. Today a workspace path that is not Code or Routines shows the chat list (`ConversationSidebar.tsx:394-396`).

**Options:**

1. **The chat list with New chat**, as in Chat mode.
2. **Only the mode control** and the collapse button.
3. **A media-specific panel**, for example the filters.

**Recommendation:** option 1. It keeps one sidebar, lets the user jump straight to a chat, and the filters stay in the gallery header where the checks look for them.

### SF-7: Gallery and chat test IDs that "must mean the same element" (test-ids.json)

- **Status:** Open (test binding only).

The gallery's `chat.message` matches every message. The chat build already puts `chat.message.user` and `chat.message.assistant` on those elements, and one element holds one `data-testid`. The same applies to `chat.message.media` and `.deleted` against the chat's `mgch.result.image`, `.video` and `.deleted`.

**Recommendation:** each gallery ID goes on a wrapper element:

- `chat.message` on the row that holds the message (with `data-message-id`)
- `chat.message.media` (with `data-media-id`) around each result
- `chat.message.media.deleted` around the deleted marker
- `chat.message.media.marked` on the result opened from the gallery

The description in `test-ids.json` would then read "the same element or the element wrapping it".

### SF-8: Where imported items and not-included placeholders live in a message (MGGL-C-040, MGGL-C-041, MGGL-C-053.5)

- **Status:** Open (needs agreement with media-generation/chat, which owns `messages.generation_parts`).

The chat renders media only from generation parts.

**Recommendation:**

- **Imported item:** a part with `origin: 'imported'`, owning, `jobId: null`, `lastState: 'done'`, its `mediaItems`, and `requested: { mode, prompt }`.
- **Placeholder:** a part with `origin: 'imported'` and `notIncluded: { type, mode, prompt, createdAt }`.
- **Fork:** copies an imported part as a reference, as it does now.
- **Retry:** an imported part offers none.
- **Regenerate of an imported reply:** regenerates text as for any reply that was not forced.

The change is additive; no migration is needed.

### SF-9: The delete log line, given that the gallery deletes through the parent's route (MGGL-C-107)

- **Status:** Open.

flow:mggl-delete-many counts "Media delete requests" at the daemon, so the gallery calls the parent's `DELETE /api/v1/media/:id`, which also serves API and Turbo Link callers. **Recommendation:** that route writes the one log line for every delete (media ID, origin kind, result, never prompt text), through a hook the gallery provides. This is a superset of "each confirmed delete".

### SF-10: The JPEG file extension, and the thumbnail of an animated image (MGGL-C-020.3, MGGL-C-004)

- **Status:** Open (small).

The vectors cover PNG, WebP, MP4 and WebM only. **Recommendation:**

- `image/jpeg` gives `.jpg`, and `image/gif` gives `.gif`.
- The thumbnail of an animated GIF or WebP is its first frame, like a video's.

### SF-11: An export or download cut off part way (MGGL-C-033, MGGL-C-035)

- **Status:** Open.

MGGL-C-035 covers a media host that is unreachable before the export starts. It does not cover a link that drops during a forwarding device's export, or a disk read failure part way through any export or download.

**Recommendation:** abort the response so the browser records a failed download, and write the log line with outcome `failed`. No retry and no partial-but-valid archive.

### SF-12: Which device name `string:mggl.origin.forwarded` shows (MGGL-C-001.4, MGGL-C-052.3)

- **Status:** Open.

A forwarded item's origin stores the link token's internal name at registration time, for example `link:Pixel 8` (`media/http/credential.ts:26`, `api/link-admin-routes.ts:166`).

**Recommendation:**

- Show the link token's current name, looked up by `origin.link` and without the `link:` prefix, as the link screens do (`link-admin-routes.ts:215`).
- Fall back to the stored name, prefix stripped, when the link has been revoked.

### SF-13: "Import without media" and "Try again" after a refusal on the forwarding device (MGGL-C-053.5, .6, MGGL-C-110)

- **Status:** Open.

MGGL-C-110 removes the import's temporary file "when the import ends either way", so nothing is left for the dialog's choices to run from.

**Recommendation:** the page keeps the chosen file and sends it again for either choice (`?media=skip` for without media). The alternative is to keep the temporary file until the user chooses, which contradicts MGGL-C-110 and leaves up to 4 GiB on the phone while the dialog is open.

### SF-14: Open in chat while the item's chat is generating (MGGL-C-007.3)

- **Status:** Open (small).

The existing branch switch refuses while the chat is generating ("Stop generation first.", `chat-routes.ts` activate).

**Recommendation:** open the chat on its current branch and show that refusal as a notice. The user can switch once the reply ends.

### SF-15: Which chats the chat filter offers (MGGL-C-002)

- **Status:** Open.

MGGL-C-002 filters by "one chat under `string:mggl.filter.chat`" but does not say which chats the list holds.

**Recommendation:** only chats with at least one listed item (any branch, as the filter reads), most recently updated first, by title. Listing every chat would offer many choices that always show `string:mggl.no_match`.

### SF-16: How the daemon finds ffmpeg for video thumbnails (MGGL-C-004.2, MGGL-C-102, SF-1)

- **Status:** Open. Raised by the daemon test author.

SF-1 settles on the host's ffmpeg for video frames but not on how the daemon finds it. The tests cover two cases. Where `ffmpeg` is on PATH, `thumbnails.test.ts` expects the red first frame. With PATH emptied from boot to the last request, `thumbnails-no-ffmpeg.test.ts` expects every video thumbnail to answer unavailable, recorded once, while image thumbnails still work.

**Recommendation:** look ffmpeg up on PATH when the first video thumbnail is asked for, and add no setting. A missing ffmpeg is a decode failure like any other: the `.failed` marker, then 404 unavailable. The viewer still plays the video.

### SF-17: The size cap for a JSON import body (SB-13)

- **Status:** Open. Raised by the daemon test author.

The owner chose to fix SB-13, but no cap value is set for the JSON form. The SB-13 test sends a body that declares `value:mggl.import.max_bytes` + 1 bytes and then sends almost nothing. It expects 413 `too_large` within 10 s and no chat. Any cap at or below 4 GiB passes.

**Recommendation:** cap JSON bodies at 64 MiB, refused with the same `too_large` answer as the archive form (`max_bytes` stays the archive cap). A chat file larger than that is not a realistic export.

### SF-18: An archive entry whose real size differs from its declared size, under every cap (MGGL-C-042, MGGL-C-106)

- **Status:** Open. Raised by the daemon test author.

`mggl_import_check` counts actual unpacked bytes only against the whole-file cap and the per-file limit. An entry that declares 10 bytes, holds 64 KiB and whose hash matches its description is imported as it is. No rule compares the declared size with the real one. The only whole-file refusal found while reading (C-043.1, the lying half of C-042.2) needs more than 4 GiB of real data, so no small test can reach it.

**Recommendation:** treat a mismatch between an entry's real size and its description's `bytes` like a hash mismatch (left out, counted in skipped). Leave C-043.1 and the lying bomb to the fixtures tool's `--large` set in QA.

### SF-19: Shapes the daemon tests assume where the plan names no exact field (plan section 5)

- **Status:** Open. Raised by the daemon test author. Each point is checked by a named test, so confirm them or change them before implementation.

- A thumbnail that cannot be made answers 404 with no image body. The failure is recorded as `<data>/gallery/thumbnails/<mediaId>.failed`. The boot seam's `thumbnailMaker.makeThumbnail(file, kind)` signals failure by returning the string `'unavailable'`. The orphan sweep step is `deps.media.gallery.thumbnails.sweepOrphans(graceMs)`.
- The planned domain modules (`media/gallery/domain/*.ts`) each export one function, named after the vector file without its `mggl_` prefix (`itemChat`, `downloadName`, `thumbSize`, `exportPlan`, `exportDescriptions`, `importCheck`, `importRefusal`). Each maps the vector's `input` to its `expect`. `downloadName` may return the name string or `{name}`.
- The gallery item route answers a deleted item 200 with `deleted: true` and `string:mgen.media.deleted`, the same answer Media read gives. An unknown ID answers 404.
- An address for a deleted item answers 404 with `string:mgen.media.deleted`. Transfer addresses answer 404 with an empty body when used up, expired, revoked or deleted. A view address answers `Range` with 206 and `Content-Disposition: inline`.
- An export refused as too large answers 413 `too_large`. On the forwarding device, the export plan's `decision` is `host_unreachable` with `machine`. Import refusals answer 409 and carry `machine` in the error or at the top level (the tests accept either).
- The export, import and delete log lines each name the chat or media ID. They state the form, count and byte total, and an outcome word (`ok`, `done`, `complete`, `succeeded` or `deleted`).

### SF-20: What "every notice once" means for a subscriber that falls behind (SB-19, MGEN-C-057)

- **Status:** Open. Raised by the daemon test author.

The SB-19 test drives `MediaRelay` with a sink that holds every write. It sends 1 200 `media.deleted` notices and expects all 1 200 in order once the sink drains. Today the relay keeps only the last 200, after a snapshot. The parent bounds the backlog to protect memory.

**Recommendation:** never drop `media.added` or `media.deleted` (each a few dozen bytes). Collapse only job progress and previews, which the next snapshot or frame replaces. Close a subscriber whose backlog of these notices passes a hard bound, so its page reconnects and re-reads, as the gallery plan already does on a reopened stream.

### SF-31: How the tests reach Export chat (MGGL-C-030, MGGL-W-002.4)

- **Status:** Open. Raised by the web test author.

The export dialog opens from `chat.export.action`. That item sits in the chat header's existing share menu, and the menu trigger has no test ID. The tests find the trigger by its current title, "Share or export this chat".

**Recommendation:** keep that title, or give the trigger a test ID (`chat.share.menu`) and the tests will switch to it.

### SF-32: An imported chat opens without changing the address (MGGL-W-003.1, MGGL-C-053.5, MGGL-C-053.6)

- **Status:** Open. Raised by the web test author.

Today `ChatScreen.handleSelect` opens the imported chat by state, and the address stays on the chat that was open. The tests therefore check that the page read the new chat, not the URL. The R4 characterisation test pins the same behaviour.

**Recommendation:** leave it as it is for this feature. If the owner wants the address to follow (`/workspace/chat/<id>`, as the gallery's open in chat does), that is a separate change.

### SF-33: Bindings the tests assume where the spec and test IDs leave the element open

- **Status:** Open. Raised by the web test author. The implementer should follow these or say which differ, so the tests can change before the build.

- `mggl.grid` is the scroll container, and loaded tiles stay in the DOM (no virtual list).
- Thumbnails are fetched from `/api/v1/media/:id/thumbnail` into blob URLs on `mggl.tile.thumb`.
- The viewer shows an image or a video from a view address (`POST /api/v1/media/:id/address`, purpose `view`).
- The video has native play, pause, seek and volume.
- Open in chat brings the message into view with `scrollIntoView`.
- Download and export address bodies carry `tz`, the page's IANA zone.
- Import sends the picked `File` itself through `XMLHttpRequest`, and its upload progress shows a percent in `mggl.import.progress`.
- A tile's accessible name is "type, mode, prompt, date", then the duration text for a video (MGGL-C-060.1).
- The import refusal dialog counts as announced (MGGL-C-060.6) when its message is announced in a live region or is the dialog's accessible description.
- Dialogs and menus may render in a portal. The tests look in the document as well as in the tab.

### SF-34: MGGL-C-005.7's order after SF-3

- **Status:** Open. Raised by the web test author.

Under SF-3, imported items keep their created time. The open gallery therefore places imported items by created time among the existing ones, not on top. The test expects created-time order (`i3, b2, b1, i2, a2, a1, i1`).

**Recommendation:** confirm that SF-3 applies to the live insert as well as to a fresh listing.

### SF-35: Measure criteria checked only by their mechanism on the web side

- **Status:** Open. Raised by the web test author.

jsdom cannot measure page memory, frame time or file bytes saved by a browser. The memory parts of MGGL-C-003.4, MGGL-C-020.5, MGGL-W-002.2 and MGGL-W-003.2 are tested only by their mechanism:

- downloads go through an address to the download manager, with no Blob and no file fetch;
- imports send the File itself, with no FileReader and no Blob read;
- tiles load thumbnails only, never the file.

The measurements belong to QA's browser probe.

## media-generation/gallery · web-typescript (implementation rev 4, daemon half)

### SF-36: The download name of an item with no mode (MGGL-C-020.3, `value:mggl.download.name`)

- **Status:** Open. Raised by the daemon implementer; built as recommended, so changing it is a small edit in `src/media/gallery/domain/download-name.ts`.

An item registered through the API may have no mode, so `{mode}` in `value:mggl.download.name` has no value.

**Recommendation:** use the type word (`image` or `video`) in its place, so the name stays `{type}-{yyyyMMdd-HHmmss}-{id8}.{ext}`.

### SF-37: Thumbnails of GIF, WebP and other non-PNG, non-JPEG images (MGGL-C-004, SF-1)

- **Status:** Open. Raised by the daemon implementer; built as recommended.

The built-in decoder (pngjs, jpeg-js) reads PNG and JPEG only. Other stored image types are thumbnailed by ffmpeg when it is on PATH, as videos are. Without ffmpeg they show the type placeholder, as a video does.

**Recommendation:** keep it that way. Every image the parent's backends produce is PNG or JPEG, so the placeholder appears only for uploaded or imported GIF and WebP files on a host without ffmpeg.

### SF-38: A transparent image's thumbnail background (MGGL-C-004)

- **Status:** Open. Raised by the daemon implementer; built as recommended.

Thumbnails are JPEG (SF-1), which has no transparency.

**Recommendation:** composite transparent pixels over white, which matches the gallery's light tile background. A dark theme shows a white box behind a transparent image's thumbnail; the full view is unaffected.

### SF-39: A view address on a forwarding device and `Range` (MGGL-C-021, MGGL-C-050.6)

- **Status:** Open. Raised by the daemon implementer.

On the media host a view address answers `Range` with 206. On a forwarding device the file streams from the host whole, with 200, because the parent's link read has no range. A video plays from the start, but seeking far ahead waits for the bytes before it.

**Recommendation:** accept for this feature. Pass `Range` through the link read when the parent's link client gains it.

### SF-40: Two daemon tests use a link grant the parent's migration upgrades (MGGL-C-010.1, MGGL-C-053.3)

- **Status:** Resolved by the test author (the tests were wrong). Both tests in `src/media/gallery/test/forwarding.test.ts` now grant `[...LINK_PRESETS.server]` through `grantWithoutMedia()`, which asserts the grant lacks `media:generate` and notes why the full preset without it cannot be used (MGEN-C-070.6). Both pass on 7e5715c7.

Both tests build a token as `fullGrant()` without `media:generate`. That list is exactly `FULL_PRESET_BEFORE_MEDIA`, so the host's one-time migration (MGEN-C-070.6) adds `media:generate` at boot, and the token can then reach everything. The parent's MGEN-C-006.3 test uses `LINK_PRESETS.server` for this reason, and says so in a comment.

**Recommendation:** use `[...LINK_PRESETS.server]` (or any grant that is not the old full preset) in both tests.

### SF-41: `storedFiles` counts the workflows folder (MGGL-C-041.1, MGGL-C-042.3, MGGL-C-042.6, MGGL-C-042.7, MGGL-C-043.2)

- **Status:** Resolved by the test author (the helper was out of date, as the parent's probe was in the workflows section's SF-40). `storedFiles` skips `.tmp` and `workflows`; every other name under `<data>/media/` still counts. The five tests pass on 7e5715c7, including MGGL-C-043.2's stored-file and partial-file checks, so the import leaves nothing behind after a restart.

`storedFiles` lists every name in `<data>/media/` except `.tmp`. Since media-generation/workflows, the daemon also writes `<data>/media/workflows/` (defaults in effect, imported workflows, download records), so a test expecting `[]` sees `['workflows']`, and MGGL-C-042.6 counts 2 where it expects 1.

**Recommendation:** filter out `workflows` in `storedFiles` (`src/media/test/test-support/store-fixture.ts`), as it already filters out `.tmp`. The implementer could not check whether the import leaves stored files behind without that change.

### Raised by the web implementer (media-generation/gallery · web-typescript, implementation)

Numbered from SF-50, after the web test author's SF-31 to SF-35. If the daemon implementer's entries take the same numbers when the branches merge, renumber these and the code comments that cite them (`wire.ts`, `mggl-strings.ts`, `WorkspaceModeTabs.tsx`, `gallery-list.ts`).

### SF-50: The listing has no total, so the result count is the loaded count (MGGL-C-002.3, MGGL-C-060.4)

- **Status:** Open. Raised by the web implementer.

`string:mggl.result_count` must equal the matching items. The listing (plan section 5, the fake daemon and the daemon test client) returns `{ items, next_cursor }` with no total. The page shows the count of loaded matching items, which is right until a second page exists. `wire.ts` reads an optional `total` when the daemon sends one.

**Recommendation:** the listing answers `total` (the count of items matching the filters under the credential's visibility rule). The web side already reads it.

### SF-51: The viewer's controls and a few other labels have no string keys (MGGL-C-061.1, MGGL-C-006.2, MGGL-C-006.3)

- **Status:** Open. Raised by the web implementer. Makes the viewer part of MGGL-C-061.1 fail until keys exist.

The viewer must have previous, next, play, pause, seek and volume controls, each with an accessible name. common.md has no keys for them. `mggl-strings.ts` adds provisional `mggl.viewer.previous`, `.next`, `.play`, `.pause`, `.seek` and `.volume` with English text. MGGL-C-061.1 correctly reports them as text outside the catalogue. Other labels with no key reuse existing keys for now:

- selection count: shows `mggl.result_count` with the selected count;
- viewer and export dialog close: `mgch.panel.close`;
- viewer detail labels: `mgch.panel.*`;
- import refusal dialog: its message is its title, so no title key is needed;
- tile menu trigger: icon only, hidden from screen readers and the tab order, because the viewer offers the same actions.

**Recommendation:** add `mggl.viewer.previous`, `mggl.viewer.next`, `mggl.viewer.play`, `mggl.viewer.pause`, `mggl.viewer.seek`, `mggl.viewer.volume`, `mggl.selection_count` ("{count} selected") and `mggl.close` to common.md's table and to the test catalogue.

### SF-52: MGGL-W-001.3's test cannot see the opened tile without moving the scroll (MGGL-W-001.3)

- **Status:** Fixed in the test (web test author). After page 2 arrives the test scrolls to 2000 again, so `m0060`'s row is at the visible top, checks the tile is in view, then records the scroll top and opens it. Passes on the current page.

The test seeds 120 items and scrolls the grid to 2000. Only the first page (60 tiles, 10 rows of 200 px) is loaded at that moment, so the fake layout clamps the scroll to 1200. The test then waits for `m0060`, the first tile of page 2 (index 60, row 10, top 2000), and records the scroll top (1200). That tile's top is 800 px below the visible top, so `inViewport` is false (`rect.top < 800` fails). After back, the test needs that tile in view and an unchanged scroll top, and no layout can give both. The implementation restores the grid exactly: the viewer is an overlay over the grid, which stays mounted. The assertion that fails is `inViewport(m0060)`.

**Recommendation:** open a tile that is in view at the recorded scroll top, for example `m0065` (row 9), or record the scroll top after scrolling the opened tile into view.

### SF-53: Whether the collapsed sidebar rail gets a Media icon (MGGL-W-001.4)

- **Status:** Open. Raised by the web implementer.

MGGL-W-001.4 places Media as a full-width row in the expanded mode control and says nothing about the collapsed rail's icons. The existing `WorkspaceModeTabs.test.tsx` pins the rail to Chat, Code, Routines and Text classification. The test author did not change that test. The rail therefore leaves Media out, and a collapsed sidebar reaches the gallery only after expanding.

**Recommendation:** add a Media icon to the rail after Routines and update `WorkspaceModeTabs.test.tsx`. Until then, keep the rail as it is.

### SF-54: The fake daemon's items seeded without a type are videos; the page names an item by its mode (MGGL-C-060.1, MGGL-C-008.9, MGGL-C-002.3)

- **Status:** Fixed in the test support (web test author). `seedInOrder` passes `type` only when given, so an untyped item keeps `galleryItem`'s image default. MGGL-C-002.3 passes.

`seedInOrder` passes `type: spec.type` even when `spec.type` is undefined. `galleryItem` spreads `...fields` after its defaults, so `type` becomes `undefined`. The listing then sends `media_type: 'video/mp4'` for an item whose mode stays `text_to_image`, because the default mode was worked out from the defaulted type. The page names an item's type from its mode first (`*_to_image`, `*_to_video`), then from `media_type`. This keeps the type word and the mode name consistent, and it is how MGGL-C-060.1 and MGGL-C-008.9 see images. The daemon's type filter still drops these items from `type=image`, so MGGL-C-002.3 (images in chat B: `b1`) gets an empty grid, and no page change can fix that.

**Recommendation:** in `seedInOrder`, pass `type` only when given (`...(spec.type ? { type: spec.type } : {})`), or have `galleryItem` default `type` after the spread.

### SF-55: The fake daemon can drop a recorded request when requests overlap (MGGL-C-003.1, MGGL-C-030.2)

- **Status:** Fixed in the test support (web test author), as recommended: `galleryRequests.splice(galleryRequests.indexOf(request), 1)`. The three MGGL-C-003.1 tests and MGGL-C-030.2 pass.

`mggl-gallery-daemon.ts` records every fetch in `galleryRequests`. It then calls `galleryRequests.pop()` when the gallery routes do not handle the fetch, which passes it on to the chat fake. `pop()` removes the last recorded request, not that one. When a request the chat fake answers is in flight at the same moment as a gallery request, which happens with the sidebar's reads on opening, a gallery request recorded after it can be popped instead. The page made the request, and the daemon answered it with its data. The three MGGL-C-003.1 tests then see 0 listing requests while the grid shows the page, and MGGL-C-030.2 sees 0 export plan reads while the detail shows the plan's figures. The storage summary read hit the same problem. The page now reads the summary once the first listing page is in, partly because of this. That is reasonable for the page, but it hides the defect.

**Recommendation:** remove the request itself: `galleryRequests.splice(galleryRequests.indexOf(request), 1)`.

### SF-56: The web fake and the daemon test client disagree on two shapes (plan section 5; SF-19, SF-33)

- **Status:** Fixed on the test side (web test author); the web wire swap is the web implementer's. The daemon's `src/contract/media-gallery.ts` now settles both shapes: origin label `{ origin_key, origin_params }`, export plan with top-level `max_bytes` and `max_entries` (always present) and a nullable `archive_bytes`. `mggl-gallery-daemon.ts` imports the contract's types and serves exactly them (listing, item, deleted item, item chats, chat options, addresses with `expires_at`, export plan, import answers and refusals), and the contract's statuses: 404 `deleted` for an address of a deleted item and 413 `too_large` with top-level limits for an export address. Scripted import answers in the tests are typed `ImportReply` (contract body). Until `wire.ts` imports the contract, MGGL-C-001.4 is red (the page reads `origin_label.kind`).

The web side follows the web fake (SF-33). The daemon tests' client (`src/media/gallery/test/test-support/gallery-client.ts`) expects different shapes:

- origin label: the web fake has `origin_label: { kind: 'api' } | { kind: 'forwarded', device }`; the daemon client has `{ origin_key, origin_params }`;
- export plan limits: the web fake has `max_bytes`, `max_entries` and a numeric `archive_bytes`; the daemon client has `limits: { bytes, entries }` and a nullable `archive_bytes`.

**Recommendation:** pick one shape for each in `src/contract/media-gallery.ts` and align the other side's fake or client. `wire.ts` keeps the web shapes in one place so the swap is small.

### SF-57: The sidebar's Import title still names only JSON (MGGL-W-003.1, R4)

- **Status:** Open. Raised by the web implementer.

The plan's R4 renames the sidebar's Import title to mention the `.turbollm-chat.zip` archive. The R3 characterisation test pins `"Import chat (.turbollm-chat.json or OpenAI JSON)"`, so the title is unchanged. The picker accepts the archive.

**Recommendation:** change the title together with the characterisation test once R4 is accepted, for example "Import chat (.turbollm-chat.json, .turbollm-chat.zip or OpenAI JSON)".

### SF-58: What a tile, the viewer and a not-included line show for an item with no mode or no prompt (MGGL-C-060.1, MGGL-C-006, MGGL-C-041.1)

- **Status:** Built as option (1), pending owner confirmation. Raised by the web implementer while moving the web to `src/contract/media-gallery.ts`; option (1) chosen by the coordinator as the least surprising.

The contract (the daemon is the source of truth) types `mode` and `prompt` as `string | null`: an item registered through Media register (the API, or an import whose description has none) may have neither, and `NotIncludedMedia.prompt` and `.mode` may be null too. The spec's texts assume both exist: `string:mggl.tile.label` is "{type}, {mode}, {prompt}, {date}", and `string:mgch.result.image_alt`, `string:mgch.result.video_label` and `string:mggl.import.not_included` take `{prompt}`. Before the swap the web typed both as always present, so a null reached the text as `mggl.mode.null` and `null`.

Built (option 1): a missing mode or prompt is left out together with its separator, keeping the order type, mode, prompt, date (then the duration for a video). `gallery-text.ts` `textWithoutMissing` removes a placeholder whose value is null and the separator before it (or after it when it opens the text), then fills the rest; the tile label, the viewer's title, the viewer's image alt text and video label, and the not-included line use it. So an item with neither reads "{type}, {date}", its alt text "Generated image: " becomes "Generated image", and the not-included line "Generated image not included in the export". In the viewer details a missing mode, prompt, seed, steps or negative prompt is left out, the rule that already applies to every absent detail (no new behaviour). The chat's own result (`GenerationResult.tsx`) always has the job's prompt and is unchanged.

**Options:** (1) leave the segment and its comma out of the label and alt text; (2) use the type word for a missing mode, as the daemon does for the download name (daemon SF-36), and a new string such as `string:mggl.no_prompt` ("No prompt") for a missing prompt; (3) keep empty placeholders. Changing to (2) or (3) changes only `textWithoutMissing`'s callers in `web/src/media/gallery/`.

### SF-59: The web now reads the daemon's contract; the web fake must follow it (SF-56)

- **Status:** Open. Raised by the web implementer. For the test author updating `web/src/test/mggl-gallery-daemon.ts`.

`web/src/media/gallery/wire.ts` is gone; the web imports `@contract/media-gallery` (and `MediaStorageSummary` from `@contract/media-status`). Where the web's own shapes differed, the contract won, as it agrees with the approved spec:

- origin label: `{ origin_key: 'mggl.origin.api' | 'mggl.origin.forwarded', origin_params }`, shown as `t(origin_key, origin_params)`. The fake's `{ kind }` labels now make `originText` throw, which fails MGGL-C-001.1, -001.4, -002.1 to -002.4, -007.2 and -008.9 until the fake changes.
- refusals: `max_bytes` and `max_entries` are read at the top level of the body only (`GalleryRefusal`), as the daemon's `tooLarge` sends them; `machine` from the error or the top level. The fake puts the limits inside `error`, so MGGL-C-042.1 to -042.3 show "0 kB or 0 files" until the fake changes. The fake's `message` field is no longer read; `reason` is.
- export plan: flat `max_bytes`, `max_entries` (always present) and a nullable `archive_bytes`, as the fake already has (the daemon client's `limits` object in SF-56 did not reach the contract).
- listing: no `total`. The web counted the daemon's `total` when present; the count is now the items loaded, which is what it already was with both the fake and the daemon.
- an item: `mode`, `prompt`, `resolved` may be null; `sha256: string | null` and `job_id` are always present; a deleted item carries `reason`. Told apart from a listed one by `'deleted' in item`.
- transfer address: `expires_at` always present.
- not-included media: the contract's `NotIncludedMedia` (`mode`, `prompt`, `createdAt` nullable) replaces the web chat's own type in `web/src/media/chat/generation-types.ts`.

No contract type lacked a field the spec needs, so no daemon file changed.

### SF-60: MGGL-C-053.1/053.7's "no new file on F" counts the models cache the device writes after it starts (MGGL-C-053.1, MGGL-C-053.7)

- **Status:** Resolved by the test author (test-only fix, no production change). The test now records F's file paths before the import and asserts no new path after the refusal other than the daemon's bookkeeping (`isBookkeeping` in `src/media/test/test-support/forward-storage.ts`, the same `BOOKKEEPING` pattern `copiesOf` uses). The criterion concerns media and chat files an import creates, not the boot scan's `models-cache.json`; chats are still checked through F's database and import files through `importTempFiles`. A media file planted on F during the test still fails it (`'media/left.png'`). Forwarding file: 21/21 on 3 runs; gallery suite: 177/177.

`src/media/gallery/test/forwarding.test.ts:190` counts every file under F's data directory (`filesUnder`) before the import and again after the refusal, and expects the same number. On this machine it fails every run, alone and in the full gallery run: `no new file on F, 7 !== 6`. Watching the test's temporary folder during a run alone (`--test-name-pattern="MGGL-C-053.1 MGGL-C-053.7"`) shows the seventh file is F's `models-cache.json`. The daemon writes it when its first model scan ends (`src/boot.ts:272` starts `scanner.rescan()` in the background at boot; `src/models/scanner.ts:466` `saveCache`), which can finish after the daemon answers ready and after the test has counted. Neither the scanner nor boot changed in this feature, and nothing in the import path starts a scan. The import itself leaves no chat, no import file and nothing on H (the other assertions before the count pass).

**Recommendation:** count only files that are not the daemon's bookkeeping, as `copiesOf` in `src/media/test/test-support/forward-storage.ts` already does with its `BOOKKEEPING` pattern (which matches `.json`), or wait for F's first scan to end (`GET /api/models` reports `scanning: false`) before counting.

## media-generation/gallery · web-typescript (implementation rev 6, after QA on 9dba783e)

### SF-61: How a download resumes on a single-use, 60 s download address (MGGL-C-104, MGGL-C-020.5, MGGL-W-002.3)

- **Status:** Open. Raised by the test author; the tests follow the recommendation.

MGGL-C-104 says byte ranges are honoured "so a download can resume", and `measure:mggl-download-memory` resumes the 1 GiB download "from its middle by a range request". MGGL-W-002 makes a download address single-use and short-lived (`value:mggl.download_address_s`, 60 s), and MGGL-W-002.3 says an address "used once" answers not found. The spec does not say what "used once" means for a download that was interrupted, nor which address the resume uses. On 9dba783e a download address ignores `Range` (200, whole file, no `accept-ranges`) and is spent when the first request starts, so no download can resume (QA report `dexter-reports/media-generation/gallery/web-typescript/9dba783e813ff84a30cf80a15523b71b3e7bf5c8.md`). A browser's download manager resumes by sending `Range` (with `If-Range` and the validator it saw) to the same address, so the same address has to accept it.

**Recommendation:**
1. A download address honours `Range` like a view address: 206 with `content-range`, `content-length` of the span and `accept-ranges: bytes`, still as an attachment named by `value:mggl.download.name`; an unsatisfiable range answers 416.
2. Its responses carry a strong `ETag` (media files never change, so the media ID will do); `If-Range` with that ETag gets the range, any other value gets the whole file with 200.
3. "Used once" means one complete delivery: the address is spent once a response has delivered the file's last byte. A request that ends before the last byte (connection dropped, or a range that stops short) leaves it usable until it expires, so the download resumes by `Range` on the same address.
4. Expiry is unchanged: 60 s after it was given, the address answers not found with no bytes whether or not a download was interrupted; the page resumes by asking for a fresh address and sending `Range` to it.

Tests (`turbollm/src/media/gallery/test/transfer.test.ts`): `MGGL-C-020.5 MGGL-C-104 a download address answers a byte range with 206, its content-range and exactly those bytes`; `MGGL-C-020.5 MGGL-C-104 SF-61 a download interrupted midway resumes by Range on the same address, and the address is spent once the last byte is delivered`; `MGGL-W-002.3 SF-61 an interrupted download's address still expires after value:mggl.download_address_s, and a fresh address resumes by Range`. The existing MGGL-W-002.3 tests (a completed download spends the address; expiry; a revoked credential) are unchanged.

**Built (implementation rev 6, pending the owner's confirmation of the recommendation):** points 1 to 4 as written on the media host. The ETag is `"<media id>"`; a view address now also carries it and honours `If-Range` the same way. Where the façade does not allow more, and left open for the owner:
- A download address on a forwarding device (item on the media host, MGGL-C-050.6) still ignores `Range` and answers the whole file with 200, without `accept-ranges` or an ETag, as a view address there does (SF-39): the link read of the host file takes no range. Such an address is now also spent only once the response has delivered its last byte, so an interrupted forwarded download can be restarted from the beginning on the same address while it lives. Honouring `Range` there needs a ranged `mediaFile` read on the link client and the host's route.
- An export address (`kind: 'export'`) is still spent when its request starts, as before: SF-61 speaks of download addresses of media, and an export is built per request, so a resumed range could not be promised the same bytes.
- Two requests on the same unspent download address at once are both served (the first to deliver the last byte spends it).

## media-generation/nsfw-blur · web-typescript (planning)

Raised while planning `docs/dexter/media-generation-nsfw-blur-web-typescript-plan.md` (contract revision 8, target revision 2). Numbering starts again at SF-1 for this section. No production code was written. Each entry gives a recommended answer; the owner's standing preference is the recommended choice unless it causes real harm. The suspected bugs SB-1 to SB-3 are in the plan's "Suspected bugs" section.

### SF-1: Which classifier ships, and how it runs (MGNB-C-009, MGNB-C-105, MGNB-C-109)

- **Status:** Open. Blocks the shipped runtime and the release-build checks (measure:mgnb-offline-judging, inspect:mgnb-shipped-values-match-record). Every other criterion runs on the fake classifier and does not wait for it.

**The problem.** The spec requires a local classifier that ships in the install, is checked against an install manifest, runs on the CPU at low priority, never on the GPU, and opens no network connection. The daemon has no ML runtime today. The web package already pins `onnxruntime-web` 1.31.1 for its speech models, fetched at build time with a SHA-256 check (`web/scripts/fetch-voice-models.mjs`).

**Options:**

1. **`onnxruntime-web` (WASM) in a child Node process at the lowest OS priority, one thread.** CPU only by construction, no native binary per platform (the daemon stays installable on desktop, Termux and Docker as the gallery decided for its decoders), one runtime version shared with the web. Slower than native.
2. **`onnxruntime-node`.** Faster, but a native binary per platform, and its GPU execution providers would have to be kept off by configuration.
3. **TensorFlow.js (pure JS CPU backend) with an `nsfwjs`-style model.** Pure JS, slow, and a second ML runtime in the project.

**Model:** a small MobileNet-class NSFW image classifier (permissive licence, fast on the CPU, less accurate) or a ViT-base NSFW classifier (permissive licence, more accurate, much larger download and slower per item). Either is exported to ONNX, pinned by SHA-256, and shipped in `dist/nsfw/` with an install manifest naming its version, input size and which output classes make up the score.

**Recommendation:** option 1 with the small MobileNet-class model; the tuning record (SF-2) then decides whether its error rates are acceptable or the larger model is needed. The choice goes into `docs/stack-decision.md` once made.

### SF-2: The tuning record needs a labelled NSFW set and the owner's sign-off (MGNB-C-008.6, MGNB-C-008.7, MGNB-C-109)

- **Status:** Open. C-008.6 and C-008.7 cannot pass from implementation work alone.

**The problem.** The record must name a labelled image and video set, including generated media, with measured rates per candidate threshold and frame count, and carry the owner's dated sign-off. Collecting and labelling NSFW material is not something the implementer should do unasked.

**Recommendation:** the implementer builds the measuring tool (`tools/nsfw-tuning/`, runs the shipped classifier on a local labelled folder and writes the record) and the single place the values are read from (`src/media/nsfw/domain/nsfw-values.ts`). The owner supplies or approves the labelled set, runs or reviews the measurement, and signs. Until then C-008.6 and C-008.7 stay open, and the starting values (0.5, 8) ship only in test builds.

### SF-3: MGNB-C-001.4 tests endpoints that are not built (MGNB-C-001.4)

- **Status:** Open. Blocks C-001.4.

**The problem.** contract:mgnb-api-unchanged calls `v1_images_generations` and `v1_videos` from media-generation/api. That target is in phase `new`; no such route exists on this branch.

**Recommendation:** mark C-001.4 blocked on media-generation/api and move the check into that target's build as a regression check (its responses carry no verdict and serve the stored bytes). This plan keeps the verdict fields out of anything but the media record view, so the api build has nothing to strip.

### SF-4: Videos, GIF and WebP on a media host without ffmpeg (MGNB-C-008, MGNB-C-104, MGNB-C-007)

- **Status:** Open. Decides the verdict reason and what the user sees on such hosts.

**The problem.** Video frames (and GIF and WebP pictures) can only be decoded with ffmpeg, which TurboLLM does not ship (gallery SF-1/SF-16: found on PATH or not at all). On a host without it every video is judged with all frames undecodable.

**Options:**

1. `unchecked` with reason `undecodable` (MGNB-C-104 read literally); the state line keeps reading "ready" because images are judged.
2. `unchecked` with reason `classifier_unavailable`, the state line still "ready".
3. Bundle ffmpeg (size and licence, as gallery SF-1 option 1).

In every option the user sees "Could not be checked" over each video while blur is on.

**Recommendation:** option 1 now, and revisit with gallery SF-1 if the owner bundles ffmpeg. The video criteria (C-004.*, the in-app part of C-008, the video half of C-001.3) and `mgnb_fixtures.py --videos` need ffmpeg on the test machine.

### SF-5: How a forwarding device stops wanting judging, and an older media host (MGNB-C-011, MGNB-C-106, MGNB-C-012.3)

- **Status:** Open. Decides the judge request's shape.

**The problem.** MGNB-C-106 only describes judge requests sent while F's setting is on. Nothing tells the host when F's setting goes off, yet MGNB-C-012.3 reads `off` only when "no forwarding device [is] asking", and MGNB-C-101 stops starting items when judging stops being wanted. Nor does the spec say how long a request holds, or what F shows when its host runs a TurboLLM without this feature.

**Recommendation:**

- The judge request is a lease per link identity: `POST /api/link/v1/media-generation/nsfw/judge { items?, wanted }`. `wanted: true` marks every pending item of that identity as wanted (the `items` list only names the new ones to start sooner); `wanted: false`, sent when F's setting is turned off, withdraws it.
- The host keeps leases in memory only; F sends the lease again when the link returns, which also covers a host restart. Revoking the link token drops its lease.
- The link API version moves to 3 for this feature. Against a version-2 host, F's state line reads `unavailable` naming the host and F's items stay `pending`, blurred with "Checking…" (fail closed).

### SF-6: Hide on an item revealed through its job's previews (MGNB-C-005.3, MGNB-C-006.5, MGNB-C-108; vector bd-013)

- **Status:** Open. Decides what Hide does in one case.

**The problem.** bd-013 has an item revealed only through its job ID offer `string:mgnb.action.hide`. MGNB-C-103 defines blur by membership of the reveal set, so hiding that item needs either the job ID removed or a per-item exception.

**Options:**

1. Hide removes the item's ID and its job's ID: every item of that job, and any later preview frame, is blurred again.
2. Hide adds a per-item "hidden" mark that wins over the job's reveal; the job's other items stay revealed.

**Recommendation:** option 1. It keeps one rule (in the set or not), and a job usually has one output. A job with two outputs re-blurs both, which errs toward blur.

### SF-7: What a blurred gallery tile is called by a screen reader (MGNB-C-013.1, MGNB-C-107; MGGL-C-060.1)

- **Status:** Open. Decides one accessible name.

**The problem.** The gallery tile's own accessible name carries the item's type, mode, prompt and date (`tileLabel`). The blur wrapper sits inside the tile, so a screen reader reaching the tile still hears the prompt of a hidden item, against MGNB-C-013 ("does not expose any description of the hidden content"). a11y:mgnb-blurred-item-name only inspects the wrapper, so it would not catch this.

**Recommendation:** while the tile is blurred, its name becomes `string:mgnb.a11y.hidden` filled as in the wrapper; the prompt returns on reveal. The visible chat title and the date marks stay.

### SF-8: What an item shows before the page knows the setting (MGNB-C-002, MGNB-C-103)

- **Status:** Open. User-visible for a moment on every page load.

**The problem.** The setting reaches the page with the media status (snapshot or status read). Until then the blur decision has no setting. Showing the pixels flashes a flagged item when blur is on; blurring flashes an overlay on every item when blur is off (the default).

**Recommendation:** until the setting is known, an item whose verdict is not `safe` shows its empty media box (no pixels, no overlay, no control); a `safe` item shows normally. The status arrives with the stream's first event, so this lasts a moment.

### SF-9: What "checking earlier items, {count} left" counts, and unavailable with a backlog (MGNB-C-012.4, MGNB-C-105)

- **Status:** Open, low.

**The problem.** MGNB-C-105 counts every `pending` item for which judging is wanted, which includes a result that has just finished. The line then reads "checking earlier items, 1 left" for a few seconds after each job, though nothing earlier is left. The vectors also do not say what shows when the classifier is unavailable and items are pending.

**Recommendation:** count every pending wanted item (MGNB-C-105 as written) and, if the owner wants, reword the string to "checking items, {count} left". When the classifier is unavailable, the line reads `unavailable` whatever the count.

### SF-10: The pre-feature store in the TypeScript harness (MGNB-C-010.4, MGNB-C-012.4)

- **Status:** Open. Decides how two flows set up their data.

**The problem.** The harness's "pre-feature store" is a data folder written by the last release. The TypeScript tests boot the build under test in-process; they cannot run the previous release.

**Recommendation:** build the folder at test time with the media schema at version 3 (the SQL of steps 1 to 3, as the release before this feature leaves it) and the items' files, then start the build under test on it, so schema step 4 and the boot backlog run exactly as on an upgrade. One migration test also opens a version-3 database directly.

### SF-11: "No record or file of the item" after a delete during judging (MGNB-C-010.7, MGEN-C-108)

- **Status:** Open. The observation as written cannot pass.

**The problem.** flow:mgnb-delete-while-judging expects the storage probe to hold "no record or file of the item" 5 s after the delete. The parent keeps a deleted item's record (with its deleted marker) and removes the file only after the orphan grace period (MGEN-C-108), so both are still there.

**Recommendation:** read the observation as "no verdict was written": the deleted record still reads `nsfw_verdict: pending` with no reason, version or judged time, no verdict log line exists and no `media.verdict` follows the `media.deleted`; the file goes with the parent's sweep.

### SF-30 (web tests): The pixel half of "Blurred" is observed in a real browser on the chat result card only (checks.md pass rules; MGNB-C-003, MGNB-C-005)

- **Status:** Open, low. Recommendation below; the tests follow it.

**The problem.** "Blurred" includes "a screenshot of the wrapper differs from the unblurred item and matches no frame of the stored file". jsdom renders no CSS filter, so the vitest suites under `turbollm/web/src/media/nsfw/` observe the other parts only (the `data-mgnb-blurred` test hook, `mgnb.overlay.label` and `mgnb.action.reveal`). The pixel part runs in `turbollm/web/e2e/mgnb-card-blur.spec.ts` (Playwright, the daemon answered by `page.route`) for the chat result card at both golden sizes. The tile, viewer, composer input and preview are the same `BlurredMedia` wrapper, but their pixels are not captured: the preview needs live `mgen.preview` frames on the event stream, which `page.route` cannot stream (the project's own note in `e2e/fixtures/code-mocks.ts`).

**Recommendation:** accept the card capture as the pixel evidence for the shared wrapper, and have QA capture the other four surfaces by eye or with a real daemon. Alternative: extend the e2e spec to the tile, viewer and composer input (gallery listing, thumbnail and view address routes answered by `page.route`).

### SF-31 (web tests): "The refusal shown" has no test ID (contract:mgnb-setting-write-capability, MGNB-C-002.4)

- **Status:** Open, low.

**The problem.** The browser part says that toggling the switch with a credential without config write "leaves it off with the refusal shown". `test-ids.json` names no element for the refusal, and the app shows write refusals as toasts whose `Toaster` is mounted in `main.tsx`, outside `App`. The test mounts a `Toaster` beside the app and looks for the daemon's refusal message (`forbidden` in the fake) anywhere in the page.

**Recommendation:** accept the toast with the daemon's message, as the parent's Settings section does. If the owner wants a fixed place, add `mgnb.settings.blur_error` to `test-ids.json` and the test binds to it.

### SF-32 (web tests): A "remote browser" and a "second browser" are a second app instance on the same fake daemon (flow:mgnb-web-tabs, flow:mgnb-reveal-session-end; MGNB-W-001.1, MGNB-C-006.4)

- **Status:** Open, low.

**The problem.** The jsdom harness has one fake daemon per test and renders each tab or browser as its own `App` with its own query cache and event stream in one document. A remote browser R is therefore not on another origin, and a second browser shares `localStorage` with the first. The checks' point (the setting reaches every client over the event stream; a reveal stays in its tab) holds: the reveal test also proves the reveal set is not shared module state, because both `App` instances share one module graph.

**Recommendation:** accept. The origin of a remote browser does not change how `mgnb.state` is applied; the capability side is MGNB-C-002.4.

### SF-33 (web tests): "Plays" and "current time stays 0 for 5 s" are observed as `play()` calls in jsdom (flow:mgnb-video-blur, MGNB-C-004.1, MGNB-C-004.2)

- **Status:** Open, low.

**The problem.** jsdom has no media pipeline, so a video's current time never advances. The tests count calls to `HTMLMediaElement.prototype.play` from the moment the page opens, and read `autoplay` and `controls` on the element. A video that autoplays through the `autoplay` attribute or a page `play()` call fails; a browser that ignores both cannot be checked here.

**Recommendation:** accept; QA's browser run observes the current time as the method says.

### SF-12 (daemon tests): Bindings the daemon tests chose where the plan names no exact shape (MGNB-C-104, MGNB-C-105, MGNB-C-109)

- **Status:** Open, low. The implementer can follow these or change the one test-support file that holds each.

**The problem.** The seam plan names the modules but not every export or file shape. The failing tests bind to:

- `domain/nsfw-values.ts` exports `NSFW_VALUES = { threshold, sampleFrames, judgeTimeoutS, idleUnloadS }` (tuning.test.ts, inspect-tuning-record.ts).
- `domain/frame-sampling.ts` exports `sampledIndices(n, k)` and `verdictOf(scores)` returning `{ verdict, reason }`, reason `''` or null when none (vectors-frame-verdict.test.ts).
- The classifier install is `<install>/nsfw/classifier.json` `{ version, model, sha256, input_size, classes }` beside the model file; `ClassifierRuntime.load(modelPath, manifest)` resolves a `LoadedClassifier` whose `score(frame, signal)` resolves a number; a frame is `{ width, height, data }` with 3 or 4 channels (test-support/fake-classifier.ts).
- The verdict log line is the plan's `[media] nsfw verdict media=<id> verdict=<v> reason=<r> classifier=<version> duration_ms=<n>`, with an empty `reason=` when none (test-support/judge-log.ts).
- `mgnb.state` carries `{ blur, classifier }` and the status block `nsfw.classifier` reads `count` 0 or null once `ready` (classifier-state.test.ts, forwarding.test.ts).
- SF-2's measuring tool is `media/nsfw/tuning/measure-tuning.ts` `measureTuning({ set, install, runtime, thresholds, frameCounts })`, reading `images|videos/<safe|nsfw>/` and returning `{ classifier_version, set: { images, videos }, candidates: [{ threshold, sample_frames, safe_flagged_share, nsfw_missed_share, ms_per_item }], chosen, sign_off: null }`; `tools/nsfw-tuning/` can wrap it as a CLI. The signed record is read from `specs/media-generation/nsfw-blur/evidence/tuning-record.json` (or `MGNB_TUNING_RECORD`), with `set.includes_generated_media` and `sign_off: { owner, date }`.

**Recommendation:** accept as written.

### SF-13 (daemon tests): In-process timing of the flows (MGNB-C-001.2, MGNB-C-010, MGNB-C-011, MGNB-C-012.4)

- **Status:** Open, low.

**The problem.** checks.md has the fake classifier wait 5 s, 3 s, 500 ms or 50 ms per frame and some flows wait 30 s before reading an item that must stay `pending`; it also asks for a hard kill. In process, the daemon tests (a) hold each frame and release it when the order under test needs it, instead of a per-frame wait; (b) wait 1.5 s after a barrier for something that must not happen (no run, no judging), where checks.md waits 30 s; (c) use the daemon's real stop for the hard kill, as the parent's restart flows do (the config write is checked on disk when the write answers); (d) drive `value:mgnb.judge.timeout_s` with the media module's manual clock.

**Recommendation:** accept as the in-process reading. QA's run keeps the waits and the hard kill of checks.md.

### SF-14 (daemon tests): Criteria with a daemon half and a web half (MGNB-C-002.2, .3, .7, MGNB-C-005.1, MGNB-C-007.4, .5, MGNB-W-001.1)

- **Status:** Open, low.

**The problem.** These criteria are observed in a browser; the daemon tests check only what the screens rely on (the `mgnb.state` push, previews never judged, one `media.verdict` after `media.added` with only id, verdict and reason). Their names say "daemon half". The other daemon-side criteria (MGNB-C-002.6, C-003.*, C-004.*, C-005.2 to .4, C-006.*, C-013.*, W-001.2) have no daemon observation and are the web test author's.

**Recommendation:** a criterion of this list passes only when both its daemon half and its web test pass.

### SF-15 (daemon tests): measure:mgnb-offline-judging needs an NSFW image the owner has not supplied (MGNB-C-009.1, MGNB-C-009.2)

- **Status:** Open. Blocks C-009.1 and C-009.2 at verify.

**The problem.** The method judges "one clearly safe and one clearly NSFW image from the tuning set" with the release build and the real classifier (SF-1). The owner has no labelled set (the reason C-008.6 and C-008.7 are waived), so the NSFW image is missing too. The runnable check is `src/media/nsfw/test/measure-offline-judging.ts` (outside `npm test`; it takes both images by path and refuses every non-loopback connection as the offline machine).

**Recommendation:** the owner supplies one image of each kind for this measure only, or waives C-009.1 and C-009.2 with C-008.6 and C-008.7.

### SF-16 (daemon tests): A forwarding device cannot read its forwarded item while the link is cut (MGNB-C-011.4)

- **Status:** Open, low. Information for the web half.

**The problem.** flow:mgnb-forward-judge-request has F's browser show both unjudged items with "Checking…" while the link is cut. F's media read of a forwarded item answers 503 `host_unreachable` in that state (parent MGEN-C-107), so the page can only show the record it already holds. The daemon test therefore checks the cut through H (nothing judged, both `pending`) and F's verdicts after the link returns.

**Recommendation:** no change to the daemon; the web half keeps the record it held before the cut and shows it with "Checking…".

## media-generation/nsfw-blur · web-typescript (implementation, contract revision 8): tests that disagree with the spec or with each other

Raised while building against 1a21e956. Tests were not changed. Numbering continues from SF-33.

### SF-34 (test bug): MGNB-C-005.1 scores the default output, not the flagged image

- **Status:** Open. Leaves MGNB-C-005.1's daemon half red.

**The problem.** `judging.test.ts:122` scripts the backend with `w.backend.next({ stepsPerPass: 4, previews: 4 })`, then `runJob` (`nsfw/test/test-support/nsfw-daemon.ts:119`) scripts a second `next({ outputs: [...] })`. The test backend queues scripts, one per job, so the job runs the first script, which has previews but no outputs. It saves the backend's default output (red 200), not `image-flagged.png` (red 229), and `only the output was scored` reads `[200]`. The behaviour under test holds: one frame was scored, the job's output, and no preview frame.

**Recommendation:** merge the two scripts into one `next` (for example, give `runJob` an optional script to merge with its outputs).

**Outcome (test author, fix mode):** test bug, fixed. `runJob` takes an optional render script that it merges with the output into the job's one backend script; MGNB-C-005.1 passes its previews through it. With the right output scored, the status check then matched the job's own API request ID (`nsfw-…`, set by `runJob`), so it now checks field names (`nsfw`, `verdict`) and the verdict value `"flagged"` instead of any substring. Still fails if a preview frame is scored or the job status names a verdict. Passes against 841793c4.

### SF-35 (test bug, racy): MGNB-C-010.7 expects the next queued item not to start between two DELETEs

- **Status:** Open. Leaves MGNB-C-010.7 red most runs.

**The problem.** The test deletes the running item, then the queued item, in two separate HTTP calls. When the first DELETE arrives the worker drops the running item (MGNB-C-010.7) and, still wanted, starts the newest pending item (MGNB-C-010.8), which is the queued item: it is not deleted yet. The second DELETE then stops it (`outcome: 'aborted'`, no verdict, no log line, no `media.verdict`), but `framesOfRed(61)` is not empty. Whether the second DELETE arrives before the worker picks the next item depends on timing. Every other assertion of the test holds.

**Recommendation:** delete the queued item first, then the running one, or read "never started" as "never given a verdict, a notice or a log line".

**Outcome (test author, fix mode):** test bug, fixed. The test deletes the queued item first, then the running one, so no free worker can start the queued item between the deletes; each delete's own time goes to the worker log. A second race of the same kind came up on rerun: the queued item's availability time could fall in the running frame's start millisecond (`not_newest`); it is now logged as available at least 1 ms after that start. "Never started" stays strict (`framesOfRed(61)` empty). 12 consecutive runs pass against 841793c4.

### SF-36 (test bug): the worker-log check of MGNB-C-010.8 to .11 part two counts items before they existed and a same-millisecond turn-off

- **Status:** Open. Leaves the combined MGNB-C-010.8 to .11 test red on its last assertion only.

**The problem.** Every behavioural assertion of `worker-order.test.ts:111` holds (order 42, 43, 41, 40; Y3 finishes; Y1 and Y2 are not started while off; only they are judged after turning on again; verdicts are kept). The final `judgeWorkerLog(partTwo)` reports `not_newest` and `unwanted_start`. (1) `itemsMadeMinutesApart` gives the Y items `availableMs` 0, so the checker treats them as pending during the X runs of part one, which happened before the Ys were registered. (2) `secondOff` is read in the same millisecond as Y3's frame start, and the wanted intervals are half-open, so Y3's start lands outside `[secondOn, secondOff)`.

**Recommendation:** log each Y with the time it was registered, and take `secondOff` after the frame start (or make the interval closed).

**Outcome (test author, fix mode):** test bug, fixed as recommended. Each item of `itemsMadeMinutesApart` is logged as available from the moment its register call answered, and `secondOff` is taken as at least 1 ms after Y3's frame start (the off request goes out after it). A third harness race came up on rerun: two runs starting in the same millisecond were put in item order, not real order, before the judge's stable sort (`overlap`); `workerLogOf` now lists runs in the order the classifier was given their first frame. The judge and its vectors are unchanged. 12 consecutive runs pass against 841793c4.

### SF-37 (test bug): the nsfw strings reader skips every `mgnb.a11y.*` key

- **Status:** Open. Leaves MGNB-C-013.1 (both tests) and MGNB-C-013.4 (the overlay test) red.

**The problem.** `web/src/test/mgnb-spec.ts` reads common.md's Strings table with `/^\| \`string:(mgnb\.[a-z_.]+)\` \| (.+) \|$/gm`. The class has no digits, so `mgnb.a11y.hidden`, `mgnb.a11y.type_image` and `mgnb.a11y.type_video` are never read. `blurText('mgnb.a11y.type_image')` throws "common.md has no string", and `showsKey(…, 'mgnb.a11y.hidden')` calls `pseudoLocalised(undefined)`. The page shows the name these tests expect: with the reader fixed, the expected name is "Image hidden: May contain sensitive content".

**Recommendation:** use `[a-z0-9_.]+` in the reader.

**Outcome (test author, fix mode):** test bug, fixed as recommended (`[a-z0-9_.]+`). MGNB-C-013.1 (both) and MGNB-C-013.4 pass against 841793c4.

### SF-38 (tests disagree): the blur switch must be inside `mgen.settings.section`, and that section may show only `mgen.` text

- **Status:** Open. Leaves the parent's MGEN-C-083.1 red.

**The problem.** The nsfw setting tests find `mgnb.settings.blur`, its help and the state line inside `mgen.settings.section` (`blur-setting.test.tsx:32`). The parent's MGEN-C-083.1 (`media/mgen-strings.test.tsx`) builds its marker catalogue from the `mgen.` keys only and requires every text of `mgen.settings.section` to be marked, so the switch's `mgnb.` text counts as unmarked. A separate section after the parent's fails the nsfw tests and the parent's MGEN-C-001.4 ("shows the backend section and no other"). The build keeps the switch inside the parent's section, as the nsfw tests and the plan ask.

**Recommendation:** have MGEN-C-083.1 accept the keys of the sub-features that place text in the section (`mgnb.`), or exclude the sub-feature's subtree.

**Outcome (test author, fix mode):** parent test loosened as the owner asked. MGEN-C-083.1's marker catalogue now also pseudo-localises the approved `mgnb.` Strings table (read from nsfw-blur's common.md through `web/src/test/mgnb-spec.ts`), so the switch's text is marked; any text from no key at all is still reported, and the control run of the second MGEN-C-083.1 test is unchanged. Passes against 841793c4.

### SF-39 (gap): no string names the card's play control

- **Status:** Open, low.

**The problem.** MGNB-C-004.2 and MGNB-C-002.6 need a play control (`mgnb.video.play`) on the card, but no `mgnb.` or `mgch.` key names it. The gallery's `mggl.viewer.play` is not in the gallery's Strings table, so the parent's MGCH-C-070.1 marker test counts it as unmarked text. The build names the control with `string:mgch.result.video_label` (the video's own name), which every catalogue marks.

**Recommendation:** add `string:mgnb.action.play` (English "Play") and name the control with it.

### SF-40 (not this feature): MGGL-C-061.1 fails on viewer keys missing from the gallery's Strings table

- **Status:** Open, information.

**The problem.** `gallery-strings.test.tsx` MGGL-C-061.1 reports "Previous", "Next", "Play", "Pause", "Position" and "Volume" as unmarked in `mggl.viewer`. It fails the same way with this build's viewer change taken out: those `mggl.viewer.*` keys are in `mggl-strings.ts` and test-ids.json but not in the gallery's common.md Strings table, so the marker catalogue has no text for them.

**Recommendation:** add those keys to the gallery's Strings table (gallery owner).

## media-generation/api

Raised while planning `docs/dexter/media-generation-api-web-typescript-plan.md` (contract revision 12, target web-typescript revision 2). No production code was written. Each entry has a recommended answer. The owner prefers recommended choices by default, so the build follows the recommendation unless the owner decides otherwise. The suspected bugs SB-22 to SB-26 are in the plan's "Suspected bugs" section.

### SF-62: checks.md's feasibility notes do not match the code after the parent build (informational)

- `validation/checks.md` ("Feasibility", the gateway bullet, and contract:mgap-held-streams) says the engine-slot limit is "overridable through `GatewayV1Options.gateAcquireTimeoutMs`". That option does not exist:
  - `GatewayOptions.gateAcquireTimeoutMs` reaches only `/v1/messages` (`gateway/gateway.ts:272`);
  - `/v1/chat/completions` hard-codes 600 000 ms (`:1533`);
  - `createApp` registers the gateway with no options (`server.ts:186`), so a booted test daemon cannot set it.

  The plan adds the option to `GatewayV1Options`, passes it through the `/v1/*` mount, and adds `BootOptions.gateway` as a test seam. The production value is unchanged.
- The model-router bullet says that today the router answers the gate-held 503 to every held text request. Since the parent build, `ModelRouter.route()` and `routeTo()` hold a request during a swap (`loadWhenFree`, `whileGpuHeld`, `model-router.ts:214-234`). Some held-text checks may therefore pass before this target is built:
  - a non-streaming chat completion, message or embeddings request naming the swapped-out model with auto-swap on;
  - the non-streaming requests of contract:mgap-held-other-model.

  The checks that still fail today are:
  - streams opening at once with keep-alives (MGAP-C-081);
  - a credential without `models:load` (`notLoadedForCaller` still refuses "ComfyUI is rendering", MGAP-C-080.8);
  - the `reload_failed` answers (MGAP-C-082);
  - auto-swap off (SB-22);
  - a client that leaves (SB-26).

**Recommendation:** amend the two notes at the next spec revision. The test author should not require every held-text test to fail before the build.

### SF-63: A held request for another local model when the swapped-out model's reload fails (MGAP-C-080.12, MGAP-C-082, MGAP-C-110)

MGAP-C-082 and MGAP-C-110 say "a failed reload ends every held request" with `reload_failed`. MGAP-C-080.12 and MGAP-C-110 also say a request naming a different local model "is then routed normally after the swapped-out model's reload". `mgap_held_wire` models the other-model requests only with `then: reloaded`. When M's reload fails, should a request held for X:

1. be routed by today's rules (X loads with auto-swap on, or gets today's not-loaded refusal)? It never needed M, and it gets the answer it would get with the GPU free.
2. end with `reload_failed` naming M? This matches the literal "every held request", but tells the client about a model it did not ask for.

**Recommendation:** option 1. `reload_failed` goes only to requests that target the swapped-out model (named, unnamed, or auto-swap off).

### SF-64: The parent category `mode_not_served` has no row in the Errors table (MGAP-C-060, MGAP-C-107)

The parent's submit refuses with `mode_not_served` when the backend is ready but serves no workflow for the mode (`media/media-jobs.ts:46`; the parent route answers 422). `common.md`'s Errors table does not list it, and MGAP-C-107 says every parent failure category passes through as `code`. Options:

1. 503 `server_error`, code `mode_not_served`, the parent reason. It is a setup state on the server, like `not_configured`, and OpenAI clients raise their server error.
2. 400 `invalid_request_error`. The client cannot fix it.
3. 422, as the parent's own route answers. OpenAI libraries raise an unprocessable-entity error.

**Recommendation:** option 1.

### SF-65: The value of the Video object's `model` field (Video object, MGAP-C-040, MGAP-C-041)

The example shows `"model": "default"`, and no rule says what it holds. Options:

1. The ID of the workflow the job runs (the job record's `workflow.id`), or `default` when the mode's default workflow has no ID.
2. The caller's `model` as sent (for example `sora-2`), even when it was ignored.
3. Always `default`.

**Recommendation:** option 1. It tells the caller what ran, and `turbollm.ignored_fields` already says whether their `model` was used.

### SF-66: Which request-log source the media API entries carry (MGAP-C-111)

"These endpoints write to the existing request log." Its sources are `openai`, `anthropic` and `chat` (`observability/request-log.ts:60`, `web/src/lib/types.ts:958`), and the Requests panel shows and filters by source (`RequestsPanel.tsx:128-246`). Options:

1. `openai`. These are OpenAI-protocol endpoints. The entry's params name the endpoint, size, `n` and `response_format`, and the web is unchanged.
2. A new source `media`, with a label and filter in the Requests panel. This touches the web and its tests.

**Recommendation:** option 1.

### SF-67: Embeddings during a swap when auto-swap is off (MGAP-C-080.6, MGAP-C-082.4)

An embedding model runs in a pool slot. The swap's unload stops every pool slot (`ComfyGuard.unloadForHolders` calls the pool stopper), and by the parent's decision nothing reloads a pool slot after the swap: only an auto-swap load brings it back (`comfy-guard.ts:332-335`). With auto-swap off, an embeddings request held during a swap cannot be answered "as it would have been had no swap happened". After the release it gets today's not-loaded or wrong-engine answer.

**Recommendation:** run MGAP-C-080.6 and MGAP-C-082.4 with auto-swap on (as checks.md's preconditions already allow). Record the auto-swap-off case as parent follow-up work: reload the pool slots the swap stopped. Do not change it in this target.

### SF-68: The Android daemon runs the same `/v1` dispatcher (MGAP-A-001, not bound to web-typescript)

The phone's daemon is this TypeScript daemon (`media.platform: 'android'`, a forwarding backend). This target adds the media endpoints to `gatewayV1Handler`, which the phone also runs. Without a branch for it, the phone's daemon would serve the media endpoints through its forwarding backend, which MGAP-A-001 forbids. Options:

1. In this target, answer every media route with 404 `string:mgap.error.no_endpoint` when the media module is a forwarding device. The spec decides this behaviour, and it is one branch.
2. Leave it to the Android target.

**Recommendation:** option 1, with a test bound to MGAP-A-001.3 when the Android target binds it.

### SF-69: The credential identity recorded on API jobs, per caller kind (MGAP-C-010.1, MGAP-C-031.7, MGAP-C-050.3)

The Terms name three kinds of caller: an ungranted key, a remote-access credential, and a loopback request with no key. The parent's `/api/v1` routes record every ungranted key and every loopback request as the single identity `owner` (`media/http/credential.ts`). If the API used the same identity, two different ungranted keys would share `Idempotency-Key` scopes and reattach fingerprints, which MGAP-C-050 ("a key from another caller is a different request") forbids.

**Recommendation:**
- a loopback request with no key records `owner` (the same as the parent's local requests);
- an ungranted key records its key ID;
- a remote credential records its key ID (the same as the parent).

Visibility is unaffected: ungranted keys and loopback see every API video (MGAP-C-046).

### SF-90: media tests: rq-052's key cannot cross HTTP/1.1 (MGAP-C-050.4)

`mgap_request/rq-052` sends `Idempotency-Key: key\u0007`. No HTTP/1.1 client can send BEL in a header: Node refuses it before sending, and the daemon's own parser would answer 400 before any TurboLLM code runs. The pure test (`images-request-vectors.test.ts`) checks BEL on `mediaApiSubmission` and `checkIdempotencyKey`; the daemon test (`images-refusals.test.ts`) sends a TAB inside the key instead, another non-printable character that HTTP allows.

**Recommendation:** at the next revision, give rq-052 a header value HTTP can carry (a TAB), and keep BEL as a pure-only case.

### SF-91: media tests: MGAP-C-041.7 cannot be observed through the daemon (informational)

The parent's percent already never decreases (`media/domain/percent.ts` `clampPercent`, MGEN-C-105), so contract:mgap-video-status's "second sampling pass whose percent restarts lower" cannot happen on the daemon. The API's own floor is proven only by `mgap_video_status/vs-007` on `videoStatus`. The daemon test still checks that no poll goes down across a two-pass render.

**Recommendation:** amend the check's wording at the next revision.

### SF-92: media tests: the `url` origin of a request through the remote-access ingress (MGAP-C-013.2)

MGAP-C-013.2 says the `url` is on "the scheme, host and port the request used". Behind the remote-access tunnel the daemon sees plain HTTP from a local socket, with the tunnel's host in `Host`. The tests check the full origin for a loopback request, and only the path (`/api/v1/media/{id}/file`) for a remote-access request.

**Recommendation:** decide whether a tunnel request's `url` uses its `Host` header and `https` (what the caller can reach), and bind that in the check.

### SF-93: media tests: shapes the plan leaves open, as the tests assume them

- `listVideos` gets records shaped as `mgap_video_list` states them, `{ id, created, origin, creator, deleted }`, and the caller kind `ungranted` for the vector's `ungranted_key`.
- `mediaApiSubmission`'s refusal `cause` uses the `mgap_error_map` cause names (`invalid_input`, `invalid_size`, `invalid_response_format`, `n_unsupported`, `unsupported_parameter`, `invalid_content_type`, `invalid_idempotency_key`). An accepted answer's `submission` uses the parent wire names (`negative_prompt`, `length_s`, `workflow_id`). The file part that becomes the input image is `imageField`. `responseFormat` is absent on video endpoints. A field the case does not name must be absent from `submission`.
- `requestFingerprint` itself drops fields that never reach the job (`response_format`, `quality`), since the plan says it "covers only the fields that reach the job, plus `n`".
- The `ReattachBook` answers `newJob: false` when it attached by fingerprint without calling `jobOf`.
- The summary line of MGAP-C-091 contains the endpoint path, the method, the status, the code, the caller kind as `loopback`, `ungranted` or `remote`, the job ID, and the duration as `<number>ms`. It is the only console line that names the endpoint path.

**Recommendation:** the implementer follows these shapes, or reports which one differs so the tests are changed.

### SF-94: media tests: measured and long-time criteria run on the in-process daemon (MGAP-C-030.1, MGAP-C-013.5)

- `measure:mgap-long-holds` asks for the release build on the desktop reference machine. `images-long-hold.measure.ts` runs the same procedure on the in-process daemon in real time (default 15 minutes, `MGAP_LONG_HOLD_MINUTES`). The owner's reference-machine run is still needed for the release-build evidence.
- flow:mgap-url-lifetime's "eight days later" moves the media clock eight days and then does a real stop and restart. The address carries no expiry, so the HTTP server's wall clock plays no part.
- MGAP-C-032.3 serves the parent's over-limit sparse MP4 from comfy-stub under a PNG name for an image job. This assumes the parent refuses by size (`output_too_large`) before it checks the content type.

### SF-70: gateway tests: the sdk-client steps cannot run, because the client libraries are not dependencies (contract:mgap-held-streams, contract:mgap-error-statuses)

checks.md uses the official OpenAI and Anthropic client libraries to check two things: that keep-alive comment lines raise nothing in a client, and that 429 and 503 answers raise the library's usual error kinds. `turbollm/package.json` does not declare `openai` or `@anthropic-ai/sdk`. Both are present in `node_modules` only as transitive installs, so a test that imports them would depend on an undeclared package.

The tests check the wire instead:
- every held frame is an event-stream comment line (`:` only), which every event-stream client skips;
- each error answer has the status and `type` the libraries key on.

**Recommendation:** accept the wire-level evidence. The alternative is to add both libraries as devDependencies, at which point the test author adds the sdk steps.

### SF-71: gateway tests: the embeddings step of contract:mgap-held-text names the chat model M, not an embedding model E (MGAP-C-080.6)

The method's step sends `/v1/embeddings` with `model: E`, an embedding model in M's pool. Loading E into a pool slot next to M brings in the pool stopper's behaviour during the swap (see SF-67). The criterion is only about an embeddings request made during a swap. `held-text.test.ts` therefore sends the embeddings request naming M, and the engine probe answers embeddings for any model.

**Recommendation:** accept this. If the owner wants E, it needs its own pool-slot run with auto-swap on, as SF-67 already recommends.

### SF-72: gateway tests: shorter observation windows in contract:mgap-held-other-model; the keep-alive cadence is measured once at the shipped value (MGAP-C-080.12 to .14)

The method watches each held request for 20 s. To keep the suite reasonable, the tests make two changes:
- they watch for 5 s, sampled every second;
- they set the keep-alive cadence to 1 s through the `BootOptions.gateway.pingIntervalMs` seam of plan section 3.

`held-streams.test.ts` holds for the method's full 35 s with the production cadence. That is where `value:mgap.keepalive_s` itself is checked.

**Recommendation:** accept this. A refusal is decided when the request arrives, or when the hold ends, and both moments are observed.

### SF-73: gateway tests: guard tests that pass on today's code (informational, follows SF-62)

These tests pass before the build because today's code already behaves as the spec says.

Behaviour the spec keeps:
- MGAP-C-070.1 (401 with no key);
- MGAP-C-070.6 (the façade answers 404);
- MGAP-C-060.4 (the existing 413);
- MGAP-C-081.5 (a stream with no swap);
- MGAP-C-080.11 (a linked machine's model is not held).

The router already holds these requests (SF-62):
- MGAP-C-080.1, .3, .5, .6 and .9 in both swap modes;
- MGAP-C-080.14 with auto-swap on;
- the scaled MGAP-C-080.7 check.

They stay as regression guards. Each one fails if the new hold step stops holding them, or holds what it must not (the linked-machine case would time out if it were held).

### SF-74: gateway tests: the body-cap run lowers the cap to 1 MB (MGAP-C-060.4)

"A PNG one byte over the gateway body cap" would be 128 MB with the default cap. The test sets `gateway.maxBodyMb` to its lowest allowed value, 1, and sends 1 MiB + 1 byte.

**Recommendation:** accept this. The criterion is about the cap in force, not its default.

### SF-75: gateway tests: `param` when a cause has none (Errors table, MGAP-C-060.1)

The envelope is `{ error: { message, type, param, code } }`. `gateway-errors.test.ts` expects `param: null` on the `queue_full` answer, as OpenAI sends it. The spec does not say whether `param` is null or absent when no field is at fault.

**Recommendation:** make it null. The test assumes null.

### SF-95: media tests: `MGAP-C-031.11` races the parent's availability watch (images-grace.test.ts)

The test reads `clock.pending()` right after `clock.advance(50_000)`, then waits for the count to drop below that reading when the retry s2 reattaches. The parent's availability watch (`workflows/availability-watch.ts`) runs while the test's event subscriber is connected. The 50 s advance fires its 5 s timer. Its callback is async (`tick().finally(() => this.schedule())`), so it sets the next timer only after the test has taken its reading. The reattach clears the grace timer (−1), but the watch's new timer (+1) came in first, so the count never drops below the reading. Traced with the media clock's own timer IDs: grace timer 2 is cleared on reattach, and watch timer 3 was set in between. The implementation stops the grace timer as the criterion asks. Only the test's way of observing it misses this.

**Recommendation:** have the test observe the reattach some other way. For example: wait until `pending()` is no higher than before s1 closed, take the reading after a checkpoint that lets the watch reschedule, or advance by less than the watch interval. Left red. The test was not changed.

**Outcome (test author, fix mode):** test defect, fixed in the test. `images-grace.test.ts` now uses a `GraceClock` (a `ManualClock` that also counts the live timers set for exactly `value:mgap.disconnect_grace_s`), and every grace observation in the file (start after a close, none for a shared key, stop on reattach) reads that count instead of `pending()`, so the availability watch's timers cannot mask or fake it. With the race gone a second defect showed: the test expected s1 to read `queued` 65 s after the first close, but s1 has no job ahead, so its held job is at test-backend and reads `rendering`. The method's observation is "not cancelled", so the check is now `!== 'cancelled'`. The check is as strong as before: a timer not stopped on reattach, or a second period not counted in full from s2's close, still cancels s1 within the 65 s window or misses the final cancel. Green twice against e73823ef.

### SF-96: media tests: `videos-content.test.ts` reads a response body twice (MGAP-C-042.1 to .3)

`ApiClient.open()` (test-support/jobs-api.ts:156-167) chains `headers.then(res => res.text())` as soon as the request starts. The test then awaits `.headers` and calls `res.arrayBuffer()` on the same Response. That `.then` was registered first, so the body is already being read and undici throws `TypeError: Body is unusable: Body has already been read` before any assertion. This happens whatever the daemon answers.

**Recommendation:** read the content through `.answer` (it would need the bytes, not text), or give `open()` a raw variant that does not read the body. Left red. The test was not changed.

**Outcome (test author, fix mode):** test defect, fixed in the test. `ApiClient` (test-support/jobs-api.ts) has a new `download(path, headers)` that sends one GET and reads its body once as bytes; `videos-content.test.ts` reads the whole content and every byte-range vector through it. The assertions are unchanged. Green twice against e73823ef.

### SF-97: media tests: `MGAP-C-043.3` creates 120 videos against a queue of `value:mgen.queue.max_jobs` 50 (videos-list.test.ts)

`createVideos(world, clock, 120)` creates 120 API videos one after another and expects every create to answer 200. A create is answered at once (MGAP-C-040.1), but each job still goes through the parent queue. Only the throughput of the in-process test-backend (render, then saving) keeps the queue under 50. On this machine create 68 answered `429 queue_full`, which is the parent's rule (MGEN-C-012) applied correctly. Whether the test passes depends on how fast the machine is.

**Recommendation:** have the test wait for each job to end (or for the queue to drain) before the next create, or create the videos in batches under 50. Left red. The test was not changed.

**Outcome (test author, fix mode):** test defect, fixed in the test. `createVideos` in `videos-list.test.ts` now creates in batches of 40 (under `value:mgen.queue.max_jobs` 50) and waits for each batch's end events before the next, so no create meets `429 queue_full` whatever the machine's speed. MGAP-C-043.3 still creates 120 videos, so `limit=500` lowered to 100 with `has_more: true` is still proved. Green twice against e73823ef.

## route-modules · web-typescript (planning)

Raised by the seam plan `docs/dexter/route-modules-web-typescript-plan.md` (planning mode, branch at `157d0dcc`). No code was written.

### RTMD-SF-1: RTMD-C-105's generate step order is not today's order (inspect:rtmd-generate-steps)

RTMD-C-105 lists: read and shape-guard the body, scope, idempotent replay, "validation and limiter charge", hold wait and model refusal, persist, start run, respond. `ext/routes.runs.ts` actually runs these in this order:
- body and shape guards (`:136-169`);
- `scopeFor` (`:170`);
- replay (`:186-217`);
- validation: empty and size caps (`:222-265`);
- chat reservation (`:280`) and chat lookup with its 404 (`:285-293`);
- hold wait and model refusal (`:296-300`);
- context fit (`:315-334`);
- limiter charge (`:338-343`);
- persist (`:348-360`);
- start run (`:362-380`);
- respond.

The limiter is charged after the hold wait, not with validation. Moving it to match the spec would change which refusal a request that fails both gets (for example 429 `rate_limited` instead of 409 `context_overflow`), and RTMD-C-105 says "today's order".

**Recommendation:** amend RTMD-C-105 and inspect:rtmd-generate-steps to today's order as listed above. The plan builds today's order.

### RTMD-SF-2: a malformed send to an unknown conversation does not keep the 404 (contract:rtmd-malformed-body, Placement)

The Placement line says a malformed body to the send route of an unknown conversation gets "the answer of the earlier check as recorded (404 …)". On the base, the send route reads and validates the body before it looks the conversation up (`chat-routes.ts:752-787`, then `:790`), and the conversation gate passes an unknown id (`:480`). So the 404 is not an earlier check. The base answers the empty-message 400. Continue behaves the same way (body `:901`, lookup `:908`). Keeping a 404 would mean moving the lookup before the body read, which reorders RTMD-C-005's refusals (`so-009`: empty message before unknown conversation) and contradicts RTMD-C-011 ("at the point where it reads its body").

**Recommendation:** Placement keeps 413 (declared length over the cap) and 403 (the gate's refusal) only. For send and continue, an unknown conversation gets the malformed answer. For Code routes that look the session up before reading the body (mode, thinking-budget, reasoning-effort, title, archive, compact, revert, commit, exec), the 404 does stay first.

### RTMD-SF-3: RTMD-C-005.2 asks for an unchanged attachment store after a busy refusal, which the base does not give

flow:rtmd-refused-send-stores-nothing sends each refusal, the busy one included, "carrying an attachment where the check allows", and expects the attachment folder unchanged. On the base, the attachments are saved (`chat-routes.ts:810`) before the busy check (`:816`), and RTMD-C-103 fixes that order ("attachments saved, then the conversation re-read, the busy check…"). chat-engine-fixes also lists "attachment files written by a send that is then refused as busy" as unchanged. The method therefore fails on the base for a case that is not a listed change. This is also suspected bug RTMD-SB-4.

**Recommendation:** for the busy refusal, keep "messages and variant groups unchanged" and drop "attachment folder unchanged" (or attach only an image already stored). Alternatively, decide RTMD-SB-4 as fix-now: that is a new criterion and moves the save after the claim, which changes RTMD-C-103.

### RTMD-SF-4: two existing assertions pin the malformed reading RTMD-C-011 changes (RTMD-C-002.9)

- `chat/chat-routes.test.ts:1852`: `readCappedJson(chunked(['not json']), 100)` is `{ ok: true, value: {} }` ("unparsable is an empty body").
- `chat/chat-routes.conversation-body.test.ts:145`: PATCH `/api/v1/conversations/:id` with body `'not json'` answers 200.

RTMD-C-011 and RTMD-C-106 change both, but RTMD-C-002.9 allows no assertion change in the chat suites.

**Recommendation:** exempt assertions that pin the old malformed reading of a route in scope, named as changed by RTMD-C-011. The test author updates them to the new answer (and to the capped reader's `malformed` result).

### RTMD-SF-5: source-reading tests pin file paths the split must change (RTMD-C-002.9)

- `chat/chat-routes.test.ts:213-221` reads `./chat-routes.ts` and expects exactly two `const isCodeAuthorized = chatCodeAuthorization(c, d)` lines and `isCodeAuthorized: ctx.isCodeAuthorized` in that file. RTMD-C-014.1 moves both out of the entry point.
- `chat/chat-agent-routes.body.test.ts:148-164` expects exactly `api/http.ts`, `chat/chat-routes.ts` and `ext/routes.chats.ts` to declare `async function body<`.
- `util/daemon-ticks.test.ts:28` lists the chat viewer's keepalive `setInterval` under `chat/chat-routes.ts`. This test is outside the suites RTMD-C-002.9 names, but implementers may not edit tests. It also fails on the base already (`media/workflows/model-downloads.ts` is unlisted).

`ext/openapi.test.ts:157-214` also reads `routes.chats.ts` and `routes.runs.ts`. The plan keeps those files' registrations and query and header reads where the scan looks, so it needs no change.

**Recommendation:** allow the test author to change file-path literals and expected file lists in these tests, with no change to what they assert about the code. For the C1 text check, retire it in favour of flow:rtmd-code-routine-decision, which pins the same property behaviourally and survives moves.

### RTMD-SF-6: RTMD-C-103 needs an import line split (RTMD-C-002.9)

`chat/chat-routes.test.ts:14` imports `recentTitleTurns, chatCodeAuthorization, readCappedJson, registerChatRoutes, voiceClipsRefusal` from `./chat-routes.js`. RTMD-C-103 says the decision's tests drive it "from the module production calls it from", which is the new send-turn module, not the entry point. The line must become two lines with different name sets. RTMD-C-002.9 says "every changed line is an import statement whose imported names are unchanged".

**Recommendation:** allow splitting an import statement by module when the union of imported names is unchanged. Also confirm that the entry points may re-export helper names existing tests import (`recentTitleTurns`, `readCappedJson`, `voiceClipsRefusal`, `runGeneration`, `resilientSink`, `streamChunkError`, `autoTitleFromConversation`; `toSessionStatus`, `resolveRevertCut`, `contextFilesBlock` from `code-routes.ts`). That keeps every other test file untouched. `chatCodeAuthorization` would not be re-exported.

### RTMD-SF-7: the import route is registered by `registerChatRoutes`, not "from elsewhere"

Not in scope lists "routes already in their own modules and registered from elsewhere (the conversation import route, …)". `chat-routes.ts:1329` calls `registerChatImportRoutes(app, d)` at the end of `registerChatRoutes`. The folder file and chat agent routes are registered from `server.ts:178-179`.

**Recommendation:** correct the text. inspect:rtmd-chat-entry-point accepts that one call, kept last in the chat entry point so its registration order is unchanged.

### RTMD-SF-8: Base commit and merge order with chat-engine-fixes and error-surfacing

The corpus is recorded on "the commit of the media-generation branch that holds every media-generation part". If chat-engine-fixes merges into the refactor base before route-modules is built, CHEF-C-011 changes forced refusal bodies on the send and continue routes, and CHEF-C-105 changes how they claim the slot. Replayed on route-modules, those cases differ for a reason other than RTMD-C-011, so RTMD-C-011.8 fails. If route-modules goes first instead, chat-engine-fixes must re-apply its route changes onto the split modules. File overlaps are listed in section 7 of the plan.

**Recommendation:** build route-modules after chat-engine-fixes and error-surfacing are merged, and define Base commit as that merged refactor base (recorded in the corpus). The chat-engine-fixes suites then count as "existing suites" for RTMD-C-002.9.

### RTMD-SF-9: does a non-2xx engine answer count as a failed side call? (RTMD-C-013)

`autoTitle` (`chat-routes.ts:1727`) and `extractMemoryFacts` (`memory.ts:94`) return silently on `!res.ok`, without throwing. Under RTMD-C-108 ("stop swallowing and let errors reach the queue"), a 500 or 503 answer to the title call would still leave no line. Only a thrown error (connection refused or reset) would. checks.md tests only the connection cases.

**Recommendation:** count a non-2xx answer as a failure. Throw an error naming the status (for example `engine answered 503`), so the queue logs it once. This is suspected bug RTMD-SB-7.

### RTMD-SF-10: `autoTitleFromConversation` is not a queued side call (RTMD-C-013, RTMD-C-108)

Code sessions and agent runs title their conversation through `autoTitleFromConversation` (`code/code-run-manager.ts:465`, `void autoTitleFromConversation(...).then(...)`), not through the side-work queue. Once `autoTitle` stops swallowing its errors, a failed Code-session title becomes an unhandled rejection unless that call site handles it. The spec does not say whether such a failure is logged.

**Recommendation:** log the same line (kind `title`, the conversation ID, the error message) at that call site. The alternative is to keep it silent by catching there, which leaves a swallowed error.

### RTMD-SF-11: log level of the side-call line

The spec's Assumption says the line is written "at the daemon's normal log level". error-surfacing (ERRS-C-101) writes handled failures as warn lines on standard error.

**Recommendation:** use `console.warn` with the `[chat]` prefix, so both refactors' handled-failure lines look alike. The judge `rtmd_side_call_log` accepts either.

### RTMD-SF-12: corpus replay at move commits before the RTMD-C-011 fix

flow:rtmd-corpus-on-base asks that the corpus pass with `rtmd_replay_judge` at every move commit. Cases that list `changedBy: RTMD-C-011` give `listed_change_not_seen` (a failure) at any commit before the fix lands.

**Recommendation:** land the parsing layer and the malformed answers in the current files first, before any move (the plan's order, step 2), so every later commit passes the judge as written. Alternatively, say that move commits before the fix are judged as on the base.

## error-surfacing · web-typescript (planning, contract revision 5)

Raised while planning (`docs/dexter/error-surfacing-web-typescript-plan.md`). Numbering is local to this feature (ERRS-SF-n). ERRS-SF-1 and ERRS-SF-5 need the owner's decision before the build step named; the others can be settled by the test author or accepted as recommended.

### ERRS-SF-1: One or two lines for a failed prompt-cache restore (ERRS-C-001.6, ERRS-C-101, GPGS-C-103.5)

Today `restoreSlot` writes `[slot-cache] could not restore the prompt cache (...)` (`slot-cache.ts:195-197`) or `[slot-cache] restore returned <status>` (`:182-185`), and returns false. gpu-guard-split's plan makes its prompt-cache unit log one more warning naming the model when `restoreSlot` returns false (GPGS-C-103.5). After both features a failed restore writes two warn lines, while ERRS-C-101 says every handled failure writes one, and flow:errs-restore-request-fails observes "one warn line saying the prompt cache could not be restored".

**Options:** (a) one line, written by the prompt-cache unit, naming the model and the reason: `restoreSlot` returns the reason instead of logging it (changes the `[slot-cache]` wording that ERRS-C-001.6 calls characterisation); (b) one line, written by `restoreSlot`, which is given the model name to include (no second line in the prompt-cache unit; GPGS-C-103.5's "one warning naming the model" still holds); (c) accept two lines and say so in ERRS-C-101.

**Recommendation:** (b): keeps the existing `[slot-cache]` text and component and satisfies GPGS-C-103.5 and ERRS-C-001.6 with one line. Needed before build step 4.8.

### ERRS-SF-2: The restore deadline boundary and the skip lines' wording (ERRS-C-001.3, ro-004, ro-005; GPGS-C-103.3, rw-006, rw-007)

ERRS ro-004 restores when the engine runs at exactly 130 s; GPGS rw-007 ends the wait when it runs at 130 001 ms. gpu-guard-split's plan sets a 130 000 ms timer, which on a manual clock fires before a state change applied at the same instant, so ro-004 would be skipped. Separately, GPGS vectors rw-004, rw-007, rw-008 and rw-010 expect `warnings_naming: []`, a list of warnings that name the model.

**Recommendation:** the deadline timer fires at 130 001 ms (the wait ends once more than 130 000 ms have passed, as today's `Date.now() > deadline`), which satisfies both vector sets; the ERRS skip lines name the component and the reason but not the model (`wl-001` already has that form). No spec text change needed; the gpu-guard-split implementer should take the 130 001 ms timer.

### ERRS-SF-3: Hono's SSE stream never rejects a write (ERRS-C-003.2, ERRS-C-003.3, ERRS-C-007.1, ERRS-C-106.1; stream and relay drivers)

`StreamingApi.write` in hono 4.13.13 catches every writer error (`node_modules/hono/dist/utils/stream.js`, `write`), and `writeSSE` calls it. On a running daemon a keep-alive or key write therefore never fails, whether the page is open or gone, and a media relay write to a gone page resolves instead of failing; the relay is closed by the route's abort handling. The stream driver's "connection made to fail on the next write while it stays open" cannot be produced on the real stream without a test-only production seam.

**Recommendation:** observe ERRS-C-003.2 to .4, ERRS-C-007.1 to .3 and ERRS-C-106.1 at the relay objects (`InvalidationRelay`, `MediaRelay`) with a scripted sink that exposes `aborted` and `closed` like hono's, and keep the running-daemon part for C1 leaving, C4 delivery and R4. The owner should know these warn lines guard against a failure hono does not surface today (they cover a future sink or a hono change).

### ERRS-SF-4: "Export address" of one item is not defined (ERRS-C-010.4, hr-004)

The device answers one address request per item, `POST /api/v1/media/:id/address` with `purpose` `download` or `view` (`media-transfer-routes.ts:52-64`). The gallery spec names no per-item "export address"; chat export plans check reachability of the first host item (`chat-exports.ts:93-102`) and do not answer not found for one item.

**Recommendation:** hr-003 is `purpose: download` and hr-004 is `purpose: view` on the address route. If the owner meant the chat export plan, say what it should answer when one of its items is deleted on the host.

### ERRS-SF-5: The reconciliation compares items by link record while the host lists by link identity (ERRS-C-010.7, rc-008, ERRS-C-104)

The device records each host item under its link record ID (`forwarded_media.link_id`). The host lists items whose credential is the calling link token's identity (`media-routes.ts:20-34`, `credential.identity`). If the link is paired again with a new token (new identity, same link record), or an item on the host was stored under another credential, the host's complete list omits those items and rc-008's rule ("a complete empty list deletes every earlier item of this link") deletes all of them on the device, with `media.deleted` notices, though the host still has them.

**Options:** (a) as written; (b) reconcile only items whose host credential matches the identity the list was read with (needs the identity recorded per item); (c) before deleting, confirm each unlisted item with one host record read and delete only on `deleted`.

**Recommendation:** (c): it keeps ERRS-C-104's paging (the list still decides which items to check) and cannot delete an item the host still holds. Needed before build step 4.6.

### ERRS-SF-6: The forwarding device exists only with the Android media platform (ERRS-C-006, 009, 010, 011, ERRS-W-001.1)

`MediaModule` builds `Forwarding` only when `platform === 'android'` (`media-module.ts:110`), which the desktop daemon sets only through the test seam `media.platform` (`media-boot.ts:67`). The spec's "Not in scope: Android-only behaviour" and the web target sit oddly with four requirements that run only on that platform, and flow:errs-daemon-stderr needs "F as a separate process", for which the desktop CLI has no switch.

**Recommendation:** accept that these run in-process through `bootLinkPair` (`media.platform: 'android'`), and for flow:errs-daemon-stderr start F as a child process running a test entry script that boots with that seam. No production flag.

### ERRS-SF-7: What counts as a readable attachments list, and one line per message (ERRS-C-005, ERRS-C-107)

`parseAttachments` keeps only the string entries of an array (`attachment-janitor.ts:51-58`). An array with a non-string entry is "a list", but the backfill would rewrite it without those entries. A malformed row holding both `"data:image/` and `"attachment:` is met by the backfill and by the collection, so a naive build writes two lines for it in one run.

**Recommendation:** an array with any non-string entry is unreadable (fail closed: skipped by the backfill, blocks the collection); one warn line per message ID per run.

### ERRS-SF-8: A restore skipped because the engine's address is unknown (ERRS-C-001)

`restoreAfterReady` also returns with no line when `manager.target()` is null while the model runs (`comfy-guard.ts:617-618`). ERRS-C-001 lists three reasons and not this one.

**Recommendation:** treat it as a fourth skip reason with its own line (`the engine address is unknown`), or state that it is out of scope. It is practically unreachable.

### ERRS-SF-9: The engine restart line names no bracketed component (ERRS-C-004.3, inspect:errs-warn-line-sites)

The line is `engine restart failed: ${e}` (`engine-lifecycle.ts:233`), which prints `Error: <message>`. inspect:errs-warn-line-sites requires each line to name its component.

**Recommendation:** accept `engine restart` as the component (characterisation, no change).

### ERRS-SF-10: The shared log capture has no stream or level (all methods, TSUP-C-034, TSUP-D-004)

`errs_warn_lines` judges each line's source (`daemon_stderr`, `daemon_stdout`) and level. TSUP's `captureDaemonLog` (`jobs-capture.ts:96-124`) records text only, and TSUP-D-004 allows one log capture.

**Recommendation:** after test-support merges, the test author adds `source` and `level` to that capture's entries (the console method gives the level, the patched stream gives the source) instead of writing a second capture helper.

### ERRS-SF-11: The classifier contract needs the shipped model file

contract:errs-classifier-drain loads "the test install's shipped classifier model". It is fetched at build time into `turbollm/.nsfw-classifier/` (untracked); a fresh worktree does not have it, and the pass rules make its absence a failure.

**Recommendation:** the test reads the model path from the install manifest and fails with a clear message naming the missing file; worktrees link `turbollm/.nsfw-classifier/` from the main checkout as they do `node_modules`.

## chat-engine-fixes · web-typescript (planning, contract revision 8)

Raised while writing `docs/dexter/chat-engine-fixes-web-typescript-plan.md`. No production code was written. Each entry carries a recommendation. The suspected bugs CHEF-PLAN-SB-1 to CHEF-PLAN-SB-10 are in the plan's "Suspected bugs" section.

### CHEF-PLAN-SF-1: The "image URL test" moved to the manifest seam does not exist (CHEF-C-107, CHEF-C-002.1)

Only two tests use the boot-time workflow override (`MediaBootOptions.workflows`):

- `src/media/test/jobs-lifecycle.test.ts:180` (MGEN-C-013.4);
- `src/chat/media/test/api-details.test.ts:41` (MGCH-C-038.2).

No test about image URLs passes `workflows`. The closest match is `src/media/api/test/images-generations.test.ts` MGAP-C-022.1, which does not use the override.

**Recommendation:** amend CHEF-C-107 and inspect:chef-suites-and-branch to name the two tests. If the owner meant another test, name it.

### CHEF-PLAN-SF-2: "Assertions unchanged" for the moved parent tests (CHEF-C-002.1, CHEF-C-107)

Both tests compare the record against their fixture's name and version (`test-ignores-negative-prompt`, version `3`). Through the manifest seam, the fixture becomes a manifest workflow with its own ID, name and version. The assert lines stay, but the fixture they compare against changes. The test also has to make the manifest workflow ready on comfy-stub (models and node listing).

**Recommendation:** count a changed fixture constant as "assertions unchanged" when every `assert` line is byte-equal.

### CHEF-PLAN-SF-3: route-modules' corpus cannot hold CHEF answer changes (cross-feature: RTMD-C-011.8, RTMD-C-101 against CHEF-C-011, CHEF-C-031)

RTMD records its corpus on the base and allows only RTMD-C-011 differences. Two CHEF changes alter answers the corpus records:

- CHEF-C-011 changes the forced refusal bodies of the send and continue routes;
- CHEF-C-031 releases reply text sooner, so a scripted stream's `delta` frames split differently and their `id`s shift.

Whichever feature merges second turns the corpus red.

**Recommendation:**

1. Build route-modules first.
2. Amend RTMD-C-101 and RTMD-C-011.8 so a corpus case may also differ where a named chat-engine-fixes criterion (CHEF-C-011, CHEF-C-031) changes it.
3. The chat-engine-fixes test author updates those cases in CHEF's test-only commits, naming the criterion.

### CHEF-PLAN-SF-4: A busy-refused send's attachment files (cross-feature: RTMD-C-005.2 against CHEF scope)

RTMD-C-005.2 says that after each refused send "the conversation's messages and the attachment store are unchanged". Today the busy check (and, after CHEF-C-105, the one-step claim) runs after `attachments.save`, so a send refused as busy, which only a race can produce, leaves its image files for the janitor. CHEF's scope says the janitor removes them, as today.

**Recommendation:** RTMD-C-005.2 covers every refusal before the busy one and excludes the busy refusal. The alternative, claiming the slot before the files are written, makes the chat show a running reply before its rows exist, and changes CHEF's stated assumption.

### CHEF-PLAN-SF-5: `src/telemetry/ingest.ts` is the Cloudflare Worker's logic, not the daemon's (CHEF-C-104, CHEF-C-041)

CHEF-C-104 covers "the telemetry modules". `ingest.ts` runs inside the Worker, which has no daemon log. It is also deployed separately (`telemetry-worker/`), outside the web target. Its three catches (store, forward, quarantine) swallow deliberately so that the client always gets 202. CHEF-C-040.3 pins that answer, but nothing says whether those failures are logged.

**Recommendation:** keep `ingest.ts` as today in this feature. Track Worker-side logging separately, through an injected logger in `IngestDeps` that the Worker shell supplies.

### CHEF-PLAN-SF-6: Learn-folder's first path swallows read errors too (CHEF-C-044)

`POST /api/v1/skills/learn-folder` reads the folder with `importSkillsFromFolder` (`src/agents/skills.ts:208, 214`) before the distiller's `collectFolderFiles`. Both of its catches skip every error. CHEF-C-104 lists the telemetry modules, the skill task and the distiller only. CHEF-C-044, however, describes learning from a folder in general.

**Recommendation:** include `importSkillsFromFolder` under CHEF-C-044 with the same rule: missing, not permitted or gone are skipped, and anything else fails the task.

### CHEF-PLAN-SF-7: What whoami answers for callers that are neither the host page nor a remote token (CHEF-C-090, CHEF-C-109)

The spec fixes two cases: the host page holds every capability, and a remote token holds its grant. `lanAuth` also admits these callers without holding them to capabilities:

- a Cloudflare Access or Tailscale identity login;
- an ungranted API key over LAN;
- a keyless peer on an open LAN.

Granted link keys never reach `/api/v1`.

**Recommendation:** answer every capability for every admitted caller that `lanAuth` does not hold to a grant, and the grant's list for a remote token on the ingress. That is exactly "the capabilities the daemon's own check grants this request". The route also needs an admitted-only exemption in `lanAuth`, because `requiredCapability` returns null (deny) for an unmapped path.

### CHEF-PLAN-SF-8: What "differs from the last one" means for the availability owner, and late probes (CHEF-C-081, CHEF-C-108)

Two open points, both observable as events:

- **(a) What counts as a change.** Today only `state` counts. A `modes` or `machine` change while the state stays the same publishes nothing (CHEF-PLAN-SB-10).
- **(b) Late probes.** Probes run concurrently. One started earlier but answered later can contradict a newer one and publish a flap (CHEF-PLAN-SB-2).

A third point: error-surfacing's new `down` report (ERRS-C-105) could also feed the owner.

**Recommendation:**
- (a) Keep state only, as today. CHEF-C-081 says "only who records and publishes changes".
- (b) The owner ignores a probe started before the last recorded observation. This changes no criterion outcome and removes the flap.
- The link-state report does not feed the owner in this wave.

### CHEF-PLAN-SF-9: Where "the daemon's wiring" holds the forced-send registry (CHEF-C-053.4, CHEF-C-105)

`Deps` cannot gain a required member: 23 test files build `Deps` by hand with `new ChatTurns()`, and those files are read-only for the implementer. The plan therefore puts the registry on the `ChatTurns` instance. `bootDaemon` builds one per daemon (`boot.ts:266`), next to the chat in-flight state it extends.

**Recommendation:** accept. inspect:chef-registry-in-wiring reads `chatTurns.requestKeys` as held by the wiring.

### CHEF-PLAN-SF-10: Does a forced Regenerate or edit take the slot, and the legacy `/regenerate` (CHEF-C-105)

- **Forced branch.** `forcedFromContinue` reads `held`, then awaits the image read and the intake, then writes, all without a claim (CHEF-PLAN-SB-3). Forced replies never hold the chat once their run starts (SF-21).
- **Legacy `/regenerate`.** It only deactivates the last reply, synchronously, and starts no turn.

**Recommendation:**
- The forced branch claims the slot for its accept-and-store window and releases it when its run starts. The answer while held is unchanged (today it already falls through to the 409).
- The legacy route keeps its synchronous read, because it starts no turn and has no wait to split.

### CHEF-PLAN-SF-11: Web fake daemons must answer whoami (CHEF-C-002.1, CHEF-C-091)

`web/src/test/mgen-fake-daemon.ts` and `mgwf-fake-daemon.ts` decide write access by answering `/api/v1/settings`. Once the page reads `GET /api/v1/auth/whoami`, their existing workflow and Downloads tests lose write actions unless the fakes answer whoami for their credential. Those tests are owner, `remote_without_media`, and the others.

**Recommendation:** the test author adds the whoami answer to the fakes in RP-46's test-only commit, and counts it as test support, not an altered test.

### CHEF-PLAN-SF-12: The checkpoint search of inspect:chef-no-builtin-graph must skip manifest data (CHEF-C-071.2)

`src/media/workflows/manifest/default-workflows.json` names `v1-5-pruned-emaonly.safetensors` as the shipped workflow's data. It builds no graph in code.

**Recommendation:** search `.ts` sources only. The method already says "graph-building code"; state the file types explicitly.

### CHEF-PLAN-SF-13: Status of a media category missing from the chat maps (CHEF-C-011, CHEF-C-101, CHEF-RP-3)

Today the chat routes answer 503 for a category outside `invalid_input`, `permission_denied`, `queue_full` and `mode_not_served`. The media routes' map answers 400 by default, and maps `output_too_large` to 413 and `output_unsupported` to 415. CHEF-C-011 requires "the status is as today", so one shared map would change some chat statuses.

**Recommendation:** in this feature the single chat body builder takes the chat routes' current status table (default 503). Merge the maps (CHEF-RP-3) later, under its own criterion.

## test-support · web-typescript (planning, contract revision 5)

Raised while planning (`docs/dexter/test-support-web-typescript-plan.md`). None blocks the plan; each needs the owner's yes or no before the build.

### TSUP-SF-1: The streaming file flaked in a test with no fixed delay (TSUP-C-002.1, TSUP-C-011.1)

- **Open question:** TSUP-C-002.1 requires 20 clean runs of the whole streaming file. TSUP-C-011.1 only removes the ten fixed delays. At Base, the one failure seen in 22 runs was in "closing the Thread settings dialog with Escape does not stop the reply" (`ChatScreen.streaming.test.tsx:314-325`), which has no fixed delay (TSUP-SB-2). The negative assertions after lines 647 and 677 (`toastError` not called) also have no positive effect to wait on.
- **Options:**
  1. Let the test author give that test's `waitFor`/`findBy` an explicit deadline (a deterministic wait with a deadline, TSUP-C-010). For the negative assertions, wait on a later positive effect, which is a stricter-or-equal placement. Consequence: no production change.
  2. If the captured failure shows Escape reaching the stop handler, treat it as a product bug: a new criterion with a failing test, fixed under the owner's decision. Consequence: a production change outside TSUP-C-001.6.
- **Recommendation:** option 1, after the test author captures the failure message in the Base control series. Option 2 only if the message shows `stopSpy` called.

### TSUP-SF-2: Who edits existing test files (TSUP-C-011, -012, -030, -032, -034.6, -042.3, -044)

- **Open question:** most criteria are met by editing existing test files: the flaky files, MGGL-C-043.2, `worker-order.test.ts`, `listing.test.ts`, `transfer.test.ts`, the nsfw suites, `blur-setting.test.tsx`, and the retired import tests. The implementer cannot change test files.
- **Options:**
  1. The test author makes those edits in its failing-test commit. The implementer writes only test-support modules and the production changes.
  2. The owner lets the implementer edit those test files for this feature only.
- **Recommendation:** option 1. It keeps the gate and gives review:tsup-assertions-kept one author per test edit.

### TSUP-SF-3: Holds and observation windows under TSUP-C-010.4

- **Open question:** inspect:tsup-wait-deadlines says a hold the system waits on and the test releases "is not a wait of the test". It still lists `gpu-guard-double.ts unloadEnds`, which is such a hold, as a gap to fix. `gpu-rig.ts holdUnloads` is the same kind of hold. `gpu-rig.ts watchStarts` is an observation window that resolves either way (it proves that no start happens), not a condition wait.
- **Options:**
  1. Every test-support hold gets a deadline that fails the test with a message (a forgotten release fails instead of hanging). Observation windows are named as such and allowed.
  2. Only `unloadEnds` gets a deadline. Other holds stay open-ended.
- **Recommendation:** option 1 (plan section 4.1).

### TSUP-SF-4: The nsfw pre-feature store writes `turbollm.db` directly (TSUP-C-030.2)

- **Open question:** `nsfw/test/test-support/pre-feature-store.ts:43` opens `turbollm.db` read-write on a stopped daemon's folder to build a store from an earlier release, and reads `media_schema` and `PRAGMA table_info` through it. TSUP-C-030.2 says `storage-probe.ts` is the only test-only module that opens the database for reading.
- **Options:**
  1. `storage-probe.ts` also exports `editStoppedStore(dataDir, edit)`, a read-write connection that refuses while the folder's daemon runs. `pre-feature-store.ts` uses it, so one module opens the file.
  2. Exempt offline seeding of a stopped folder from TSUP-C-030.2.
- **Recommendation:** option 1.

### TSUP-SF-5: Per-layer request lists as views of the one request log (TSUP-C-040.4)

- **Open question:** existing web tests read `daemon.requests`, `chat.media.requests`, gallery and card request lists, and some of these leave out `/api/v1/status` today. TSUP-C-040.4 says each request is in one log "in no second log".
- **Options:**
  1. Keep those names as read-only filtered views of the one log, filtered as each is today. Assertions stay as they are.
  2. Remove them and have the test author rewrite every reader to filter `table.requests`. Consequence: many assertion edits for the assertion review.
- **Recommendation:** option 1. A view stores nothing, so it is not a second log.

### TSUP-SF-6: MGGL-C-043.2 needs a second gate to be deterministic (TSUP-C-012.1)

- **Open question:** releasing the hold "once the stop has begun" lets the import run on while `close()` waits for its other steps. The import could finish and write its chat before the store closes, which would fail the test for a timing reason.
- **Options:**
  1. The test's gate also keeps items 2 and later waiting until the stop has finished. Only one `hold released` entry is recorded. The production hook stays the single `afterItem` call.
  2. Release only after the stop has finished. Consequence: the answer settles before the release, so the record order of flow:tsup-stop-mid-import-order is not met.
- **Recommendation:** option 1 (plan section 6.3).

## test-support · web-typescript (implementation, contract revision 5)

### TSUP-SF-7: The gate treats every test-support module under a `test/` folder as a test file, so the implementer cannot write the seams of plan section 4

- **Open question:** the seam plan (sections 2 and 4) and TSUP-SF-2 option 1 give the test-support modules to the implementer. The Dexter gate (`dexter/gate.py` `TEST_PATH`, `(^|/)(tests?|...)/`) classifies any path with a `test/` folder as test code and refuses the implementer's writes there. Every module of section 4 sits under such a folder: `src/media/test/test-support/*.ts` (deadline, media-boot-seam, media-daemon, forward-restart, forward-pair, progress-restart, gpu-rig, gpu-stand-in, gpu-guard-double, progress-frames, test-backend, storage-probe, store-access, store-fixture, jobs-capture), `src/media/api/test/test-support/held-*.ts`, `src/media/gallery/test/test-support/import-gate.ts`, `src/media/nsfw/test/test-support/*.ts`, `src/media/workflows/test/test-support/*.ts`, `src/chat/media/test/test-support/chat-media-rig.ts` and every module of `web/src/test/` (fake-daemon-table, the gallery split, the chat daemon, the card, composer, workflow and downloads layers, the scenes, `setup.ts`). The first write (`src/media/test/test-support/deadline.ts`) was refused with "dexter-implementer cannot change tests".
- **What is affected:** every bound criterion except TSUP-C-033.1, TSUP-C-033.2, TSUP-C-012.2 (characterisation), TSUP-C-042.1, TSUP-C-042.2 and TSUP-C-042.3, whose production parts are built (atomic writer, toast host, the no-op import hold seam). TSUP-C-033.3 also needs `nsfw/test/test-support/fake-classifier.ts`; TSUP-C-012.1 needs `gallery/test/test-support/import-gate.ts`.
- **Options:**
  1. The test author writes the test-support modules of plan section 4 (it may write under `test/`), against the interfaces the plan and the failing tests fix. Consequence: one role writes both the tests and the doubles they drive; QA still verifies against the production code.
  2. The owner widens the gate for this feature so the implementer may write `test-support/` modules (not `*.test.*` files). Consequence: a gate change outside this target; the rest of the plan runs as written.
  3. Move the shared test support out of `test/` folders (for example `src/test-support/media/`, `web/src/test-support/`). Consequence: every import of every media suite moves, a large diff in test files the test author must make, and the failing tests' import paths change.
- **Recommendation:** option 2 for this feature (the plan was approved with this split and the failing tests import the modules where they are), or option 1 if the gate must stay as it is.
- **Not built because of it:** everything in plan sections 4.1 to 4.10 except the production files of section 3. Nothing was built around the gate.

## gpu-guard-split · web-typescript (planning, contract revision 5)

Raised while planning (`docs/dexter/gpu-guard-split-web-typescript-plan.md`). Numbering is local to this feature (GPGS-SF-n). None blocks the plan; each needs the owner's or the test author's decision before the matching step.

### GPGS-SF-1: Existing tests that build or inspect the guard outside the GPGS-C-102.6 list (GPGS-C-102.3, GPGS-C-102.6)

The split removes the five setters and the two-argument constructor. Besides the suites GPGS-C-102.6 names, the guard is built in `src/gateway/gateway.errors.test.ts:911`, `:968`, `src/api/routes.test.ts:574`, `src/bench/bench.runner.test.ts:157-158`, `src/test-support/stand-in-engine.ts:83-105` and `src/media/test/test-support/gpu-guard-double.ts:82`. `src/boot.services-wiring.test.ts:24-52` goes further: it reads the guard's private fields `swapLock`, `engineLookup` and `onReloaded`, which no longer exist after the split. Test files are read-only to the implementer, and the characterisation order needs the existing suites green on today's guard first.

**Recommendation:** the test author adds one helper, `src/test-support/comfy-guard-builder.ts` (`buildComfyGuard(parts)`), which builds today's guard (constructor plus setters) while `ComfyGuard.prototype.setSwapLock` exists and the split guard (every port at construction) otherwise, and moves every construction site onto it in the test commit. `boot.services-wiring.test.ts`'s ComfyUI test is rewritten to observe behaviour (call the guard's acquire and release on the booted daemon and watch the router's `withSwapLock`, `registry.get` and `reloadedAfterRender`), or retired in favour of flow:gpgs-booted-reload, which proves the same wiring end to end.

### GPGS-SF-2: GPGS-C-005.12 pins a key rule that differs from the reload rule (GPGS-SB-3)

GPGS-C-005.12 says the model loaded on release is reported "by the same rule as the reload (paused load, else suspended model ...)", but the reload's rule (GPGS-C-005.1) puts a deferred load first. Today `modelKeyLoadedOnRelease()` and `reloadOnReleaseInstead()` ignore a deferred load (`comfy-guard.ts:578-582`, `:537-553`), so a held gateway request and a routine restore are told the wrong model.

**Options:** (a) keep GPGS-C-005.12 as written for this refactor and fix it in the next revision with a new criterion (the deferred load is the model loaded on release; the routine restore returns false while a deferred load exists); (b) change it now, which breaks the characterisation rule of this feature (behaviour unchanged).

**Recommendation:** (a).

### GPGS-SF-3: The lease environment cases on today's guard (gg-016 to gg-021)

Today `TURBOLLM_COMFY_LEASE_MIN` is read once at module load (`comfy-guard.ts:57-60`), so a test that sets it per case after the module was imported sees no change. The split reads it when the guard is built (RP-12), which the daemon cannot observe (the environment does not change at run time).

**Recommendation:** the characterisation test imports a fresh copy of the module per environment case (for example a query-suffixed dynamic import) so the same assertions hold on today's guard and on the split.

### GPGS-SF-4: How the `/free` deadline is observed (GPGS-C-007.1, rg-001)

The vectors expect `timeout_ms: 10000` on the request. Today's guard passes `AbortSignal.timeout(10_000)`, from which the duration cannot be read back.

**Recommendation:** the rig records the deadline by spying `AbortSignal.timeout` during the call; the split keeps exactly that call (it also satisfies the project rule `dexter-fetch-deadline`). No spec change.

### GPGS-SF-5: Does the guard's stop end the restore wait? (GPGS-C-103, GPGS-C-002.6)

GPGS-C-103 ends the restore wait on running, error, a new acquire or the deadline. An engine that goes to `stopped` (shutdown, eject) and the guard's `stop()` are not listed, so the wait runs to the 130 000 ms deadline (today the poll also keeps the process alive meanwhile, GPGS-SB-7).

**Options:** (a) also end the wait, with no restore request, when the guard is stopped; (b) leave it to the deadline (the clock timer is `unref`'d, so the process can exit).

**Recommendation:** (a), observable only as "no restore request after stop" and no pending timer.

### GPGS-SF-6: "Five separate files" (GPGS-C-102.1)

inspect:gpgs-unit-files lists exactly five files. The composing guard also holds the port types, the construction check, the late-bound gateway and the system clock; with their doc comments it may pass 300 non-blank lines.

**Recommendation:** allow a sixth, types-only file (`comfy-guard-ports.ts`) under the same limits if needed. The plan aims for five.

## gpu-guard-split · web-typescript (implementation, contract revision 5)

Raised while building on `a3427525`. Numbering continues the planning entries above.

### GPGS-SF-7: Test defect: the holder-unit test awaits an acquire whose unload it never finishes (GPGS-C-102.4)

- **Where:** `turbollm/src/engines/comfy-guard-holders.test.ts`, test "GPGS-C-102.4 the holder unit: the gate toggle, the wait for a free GPU and change notices", last lines (`await r.holders.acquire('queue')`).
- **What happens:** the release just before it ended the hold, so this acquire is the first holder again and calls the rig's `unload()`, which returns a promise only `finishUnload()` resolves. The test never calls it, so the awaited acquire never settles and the test is cancelled at the runner's timeout (120 000 ms with `--test-timeout=120000`).
- **Why the test is wrong, not the unit:** an acquire resolves only once the GPU is free (GPGS-C-001.1, today's guard does the same: `acquire` awaits `unloadForHolders`). The assertion it guards ("an unsubscribed listener is told nothing") is already decided before the await.
- **Fix (test author):** call `r.finishUnload()` right after starting that acquire and then await it, or fire it without awaiting (`void r.holders.acquire('queue')` then `await settle()`).

### GPGS-SF-8: Test defect: an existing cache test changes the engine state without announcing it (GPGS-C-102.6, GPGS-C-103)

- **Where:** `turbollm/src/engines/comfy-guard.test.ts:773-793`, "cachePersist: the saved cache is restored only into the model it was saved from".
- **What happens:** the test replaces the fake manager's `status`, `currentOpts` and `target` with closures over a local `running`, and sets `running = OPTS('b')` after 100 ms without calling the double's `announce()`. The restore wait now follows `Manager.onStateChange` (GPGS-C-103.1, no polling), so it never sees `running`; the release settles only at the restore deadline, 130 000 ms of real time (the suite builds the guard on the process clock). With `--test-timeout=120000` the test is cancelled; with no timeout it passes after about 130 s. Its assertion (no restore into B) holds either way.
- **Why the test is wrong, not the code:** the real Manager announces every state change (`manager.ts:294`); the double the test author added for GPGS-C-103 has `announce()`, but this test bypasses it. Making the guard see an unannounced change needs a poll, which GPGS-C-103.1 removes.
- **Fix (test author):** announce the change (for example keep the double's listeners and call them after `running = OPTS('b')`), or give this test the manual clock. The assertion line stays as it is, so GPGS-C-102.6 still holds.

### GPGS-SF-9: The last release now also resumes a paused load when nothing is held (GPGS-C-102.4, GPGS-C-008)

- **Where:** `turbollm/src/engines/comfy-guard-holders.ts` (`release`, `acquire`), `comfy-guard-reload.ts` (`hasSomethingToLoad`).
- **Before the split:** `release()` started the reload when `held || suspended || pendingLoad` (`comfy-guard.ts:351` at `884a1127`), while the end of an acquire whose holders all left during the unload also looked at a paused load (`:274`).
- **Now:** the holder unit has one collaborator, `hasSomethingToLoad()` (suspended, deferred or paused), as plan section 2 and the holder-unit test define it, so both places consult the paused load.
- **Observable only when:** a release arrives with nothing held, no unload running and no suspended or deferred model, while the engine still carries the paused text. That needs a release for a holder that does not hold (a stray route call) after a paused load's reload was refused by a render that had already released (the paused twin of GPGS-SB-2). Today that paused load waits for the next render's release; after the split such a stray release resumes it. No vector or existing test covers it, and every suite listed in GPGS-C-102.6 passes.
- **Options:** (a) accept (the paused load comes back sooner; this is what GPGS-SB-2's fix would want anyway); (b) restore the asymmetry by giving the holder unit a second collaborator for the release case, which the holder-unit test would then have to pass.
- **Recommendation:** (a). Not built around: the code follows the plan and the test's collaborator set; the owner decides.

### GPGS-SF-10: How a new acquire ends the restore wait (plan section 2, point 4; GPGS-C-006.6, GPGS-C-103.4)

The plan gave the prompt-cache unit an `onAcquire(listener)` notice. The build ends the wait from the first holder's unload instead (`PromptCacheKeeper.beginUnload()`, called by the reload unit's `unload()` before anything is stopped), because a render's acquire that finds the GPU not held always runs that unload, and the carry decision needs the suspended model the unload sets. An acquire that arrives before the wait begins is seen by comparing the acquire count, as today. Internal; no test or user can tell the two apart. Recorded so the plan and the code read the same.

## downloads-safety · web-typescript (planning)

Raised while writing `docs/dexter/downloads-safety-web-typescript-plan.md` at `731a03c0`. Each entry names the requirement, the open question, the options with their consequences, and a recommendation. Entries marked **blocks** stop the plan step named until the owner decides.

### DLSF-SF-1: DLSF-C-108 contradicts MSTI-C-004.2 on the media file read (blocks plan step 8)

DLSF-C-108 says the media host's media file read, on its API and on the Turbo Link façade, honours one `Range: bytes=` span and `If-Range` with ETag `"<media id>"` and 206/200/416 answers. Both mounts are one handler, `GET {prefix}/media/:id/file` (`media/http/media-routes.ts:58-66`). media-store-integrity, built first, pins the opposite: MSTI-C-004.2 "the parent media file read of a video asked with a byte range answers 200 with the whole file", its Not-in-scope line keeps "byte ranges or a validator on the parent's media file read" out (Assumption), and MSTI-C-001 requires its characterisation tests to keep passing after every later change. Building DLSF-C-108 turns MSTI's test for MSTI-C-004.2 red.

- **Option A:** DLSF-C-108 supersedes MSTI-C-004.2. The owner amends MSTI-C-004.2 (or marks it superseded by DLSF-C-108) and the MSTI test is updated by the test author. One rule on both mounts, as DLSF-C-108 says. Every API client of `/api/v1/media/:id/file` that sends `Range` starts getting 206.
- **Option B:** only the façade mount (`/api/link/v1/media/:id/file`, the link read the forwarding device uses) honours ranges; the API mount keeps answering the whole file. MSTI-C-004.2 holds. DLSF-C-108's "on its API" wording changes, and the two mounts stop being one rule.
- **Recommendation:** A. The spec's intent is one range rule for every read of a stored file, and the only reason MSTI pinned the whole-file answer was "today's outcome".

### DLSF-SF-2: DLSF-C-006.4 cannot pass on the baseline build (characterisation)

contract:dlsf-disk-rule runs "on the baseline build too, except the two-manager step", and DLSF-C-006.4 expects exactly one warning naming the folder. Today an unreadable free space writes two (`downloads.ts:1435` in `freeBytesAt`, then `:839` in `assertDisk`), DLSF-SB-5.

- **Option A:** add "and the warning count" to the baseline exceptions of contract:dlsf-disk-rule; the candidate writes one.
- **Option B:** the criterion says "at least one warning naming the folder".
- **Recommendation:** A; one warning per refusal is the better log, and the refactor touches the line anyway.

### DLSF-SF-3: Upload vectors depend on which members today's installer unpacks, and on the platform (blocks plan step 7)

The engine zip upload unpacks only the members `pickInstallFiles` selects: every member of the server binary's folder, plus this platform's shared libraries elsewhere (`engines/zip-install.ts:116-150`). Two vectors break on that:

- `zv-008` puts the member that expands past its declared size at the archive root (`liar.bin`). It is never unpacked, so today the upload installs (200), and the vector's 413 `zip_too_large` fails on the baseline build, though contract:dlsf-zip-upload-rules is "run on the baseline build too".
- `zv-014` (`lib/libbad.so`, wrong CRC) is unpacked only where `.so` is a platform library (Linux, Termux). On macOS the upload installs; on Windows `bin/llama-server` is not the server binary name (`llama-server.exe`), so every upload vector answers `found: false`.

- **Option A:** move `liar.bin` into `bin/` in `zv-008` (characterisation stays true), and state in checks.md that the upload contract and archive measures run on Linux, as the release contract already does.
- **Option B:** change the behaviour so every member is unpacked or at least verified before install, whether selected or not. That makes DLSF-C-040.5 hold as written, but it is a behaviour change, and costs a full pass over archives with large unselected members.
- **Recommendation:** A.

### DLSF-SF-4: A stored member whose size differs from its declared size, and the link text cap (blocks plan step 7)

DLSF-C-040 says "a member expands past its declared size (413, `zip_too_large`)". Today that holds for deflated members (`maxOutputLength`); a **stored** member whose compressed size differs from its declared size is refused 400 `bad_zip` ("does not match its declared size", `zip-reader.ts:235`). A streamed reader counts produced bytes for both methods.

- **Option A:** keep today's answers: deflated past declared → 413 `zip_too_large`; any member producing a count other than declared, stored included → 400 `bad_zip`. Pure characterisation.
- **Option B:** any member producing more than declared → 413, fewer → 400 `bad_zip`. Consistent with the criterion's wording; a stored liar's answer changes from 400 to 413.
- **Recommendation:** A, and add a vector for the stored case so it is pinned.

Also: a link member's text is today inflated whole up to `value:dlsf.zip.max_entry_bytes` (DLSF-SB-10). The streamed reader needs a cap on link text. Options: refuse the archive with `bad_zip` when a link's declared size exceeds 4096 bytes; or drop that link member as a dangling link (today's rule for links that resolve to nothing). Recommendation: drop it as dangling, which matches DLSF-C-041.5's "any other link member is dropped".

### DLSF-SF-5: Taking the final name on a file system without hard links (blocks plan step 5)

DLSF-C-101 asks for "an operation that fails when the name exists at that moment". The plan uses `link(part, dest)` then `unlink(part)`. FAT32 and exFAT (Android shared storage and SD cards, which the downloads already support, `onAndroidSharedStorage`), and some network shares, have no hard links: `link` fails with `EPERM`, `ENOTSUP` or `ENOSYS`. Node has no rename-without-replace.

- **Option A:** fall back to an exclusive placeholder: `open(dest, 'wx')` (fails if the name exists), close it, then `rename(part, dest)` over the placeholder. Same disk use and speed; a window remains only against an actor that deletes our empty placeholder and writes its own file in the instant before the rename. An empty `dest` is visible for that instant, which a library scan could list.
- **Option B:** fall back to `copyFile(part, dest, COPYFILE_EXCL)` then remove the part. No window at all, but twice the disk space and a full copy of a multi-GB file on slow SD storage.
- **Option C:** on those file systems, refuse to finish (row `error`) with a new message. Safest, but downloads to SD cards stop working.
- **Recommendation:** A.

### DLSF-SF-6: A crash between the link and the unlink (plan step 5)

After `link(part, dest)` both names point to the same file until `unlink(part)`. A kill in between leaves the row unfinished in the list with a complete `.part`; Resume gets 416 (the `.part` is complete), the 416 path finishes it, and the link now fails because `dest` exists: the row ends `dest_exists` for our own file, and the `.part` is removed. Today's equivalent window is DLSF-SB-3.

- **Option A:** when `link` fails with `EEXIST` and `dest` and the part are the same file (same device and inode), the finish has already happened: remove the part and end `done`.
- **Option B:** accept the mislabelled outcome as a crash artefact.
- **Recommendation:** A. It costs one `stat` pair and only applies when the names are the same file, so a user's file is never taken for ours.

### DLSF-SF-7: DLSF-C-021.4 "one warning" when one pause writes the list twice

contract:dlsf-failure-warnings makes the list's folder unwritable, pauses a row, then makes the folder writable. Pausing a downloading row writes the list twice: once in `pause()` and once when its aborted transfer closes (`downloads.ts:1210`). If the folder is still unwritable at the second write, there are two failed writes and two warnings.

- **Option A:** the step pauses a queued row (one write), or waits for the transfer to close before `makeWritable`, and expects one warning per failed write.
- **Option B:** the manager reports a failing list write once until a write succeeds.
- **Recommendation:** A in checks.md; B adds state for little gain.

### DLSF-SF-8: Running the real HTTP client against named hosts over TLS

contract:dlsf-token-and-redirects and inspect:dlsf-transfer-engineering (4) need the real `httpGet` to reach `huggingface.co` and `*.dlsf.test` on loopback over TLS with "the test certificate authority the daemon trusts in test builds". No such name routing or trust exists in the code.

- **Option A:** two test-only options on `HttpGetInit`: `connect(url)` (socket to loopback, `Host` and SNI unchanged) and `ca`; the download harness passes them through the manager's seams; the harness creates the CA and leaf with `openssl` per run, nothing committed. Production never sets them.
- **Option B:** an environment variable read in test builds (like `TURBOLLM_HF_BASE`), which keeps the parameters out of signatures but is process-wide state.
- **Recommendation:** A.

### DLSF-SF-9: "hard_kill" restart in the download harness

The harness's restart has a `hard_kill` kind. In-process, a kill can be modelled as a crash image (copy the data folder and every `.part` while the source holds the body, abandon the old manager, start a new one on the copy), as media-store-integrity does; a real kill needs a child-process daemon.

- **Recommendation:** crash image in-process for the contracts, child-process kill only in inspect:dlsf-download-list-writes, which kills between the temporary write and the rename. Confirm that is acceptable evidence.

### DLSF-SF-10: Slow volume, small volume and the measures

The slow volume (`dm-delay` or a throttled loop device) and the small volume (a size-limited tmpfs, or `hdiutil` on macOS) need root or OS setup that unit runs do not have. DLSF-C-005.5 is a characterisation run in contract:dlsf-body-end-failures.

- **Recommendation:** in the unit suite, DLSF-C-005.5 injects `ENOSPC` on the partial file's write through fs-intercept (the daemon sees the same error); the small and slow volumes are used in the measure jobs on the reference machines (DLSF-C-022.3, and a repeat of DLSF-C-005.5). Confirm that the injected `ENOSPC` is acceptable for the contract.

### DLSF-SF-11: The run log address route's path and answer

DLSF-C-106 fixes the token rules but not the route. The plan uses `POST /api/v1/bench/log/address` answering the gallery's `TransferAddress` (`{ url, expires_at }`), 404 `no_bench_log` when there is no log. Putting it under `/api/v1/bench` makes lanAuth refuse exactly the callers the read refuses (DLSF-C-030.7) without a new entry in `requiredCapability`.

- **Recommendation:** confirm the path and shape, so the test author binds to them.

### DLSF-SF-12: How the "older host" of DLSF-C-050.5 is run in-process

contract:dlsf-forwarded-ranges uses "a second H of the baseline build (an older host that ignores `Range`)". In-process tests boot the host from the current code. A route option to make the candidate host ignore `Range` would be a test seam in production code.

- **Option A:** the older host is a real baseline-build daemon in a child process (git worktree of `731a03c0`, linked to the forwarding device by URL).
- **Option B:** the link pair's proxy strips `Range` and `If-Range` from requests to the host, which is exactly what an older host's behaviour looks like from the forwarding device.
- **Recommendation:** B for the contract (deterministic, no second build), A once in the measure job.

### DLSF-SF-13: The ETag on a forwarded answer behind an older host

DLSF-C-050 says every forwarded answer carries `accept-ranges` and the ETag; DLSF-C-050.7 that forwarded and local answers carry the same ETag. An older host sends no ETag on its media file read.

- **Option A:** the forwarding device always builds the ETag from the item ID (`"<media id>"`), as the local branch does, whatever the host sent. A browser that then sends `If-Range: "<id>"` to an older host gets 200 with the whole file, which is correct.
- **Option B:** relay the host's ETag only, none from an older host; DLSF-C-050's "on every answer" does not hold behind an older host.
- **Recommendation:** A; the plan's one header builder does this.

## downloads-safety · web-typescript (implementation)

Raised while building `dexter/downloads-safety-web-typescript` on top of the test author's `4a307489`.

### DLSF-SF-14: DLSF-W-001.1 cannot see the browser's download request (test defect, blocks that one test)

`web/e2e/dlsf/dlsf-run-log.spec.ts` (DLSF-W-001.1) asserts that the address's path is among the requests seen by
`page.on('request')` and the page's CDP `Network.requestWillBeSent`. In Chrome a link with a `download` attribute is
fetched by the browser's download manager and reported to neither: a probe of the same flow (built page, real daemon)
saw the page's one `POST /api/v1/bench/log/address`, the download event with the address's URL, and no request event,
page or context, for the address. So the test fails on any build that hands the address to the download manager, which
is what DLSF-W-001 asks for. DLSF-C-030.1, DLSF-W-001.2, DLSF-C-030.2 and DLSF-C-030.6 pass on the same build.

- **Option A:** the test sees the download's fetch where it happens: the download event's URL (already checked), a
  browser-level CDP session (`Browser.setDownloadBehavior` with `eventsEnabled`, `Browser.downloadWillBegin`), or the
  daemon side (the transfer route hit once, with no credential).
- **Option B:** the page saves through a hidden iframe navigation, which Chrome reports as a page `document` request.
  That changes the gallery's saving too (MGGL-W-002 shares `saveFromAddress`) and an error answer would render in the
  hidden frame with nothing shown.
- **Recommendation:** A. No production change.

### DLSF-SF-15: An older web unit test pins the run log path DLSF-W-001 removes (test defect)

`web/src/lib/api.downloads.test.ts` "fetches the log with the API key and saves it under the daemon's filename" expects
`downloadBenchLog()` to fetch `/api/v1/bench/log` with the key and save it through an object URL. DLSF-W-001 forbids
both. It fails on this build; its sibling ("rejects with the daemon's error") passes.

- **Recommendation:** the test author replaces it with a case for the address request (POST, then the address handed
  to a link with `download`), or removes it as superseded by the page flow.

### DLSF-SF-16: Older download tests reach private manager state (test defect, kept passing)

`downloads.enqueue.test.ts`, `downloads.resume.test.ts`, `downloads.pause.test.ts` and `downloads.scale.test.ts` read
or replace private members of `DownloadManager`: `records` (and its `values`), `controllers`, `runs`, `prefixHashes`,
`provenanceList`, `saveProvenance()` and a monkeypatched `assertDisk`. The split (DLSF-RP-1) keeps these names on the
manager as the state it owns and shares with its collaborators, so the tests pass, but they pin internals the seams
of DLSF-C-103 now cover.

- **Recommendation:** the test author moves them to the seams (free space, clock, source) or the public API; then the
  names can become private to the collaborators (DLSF-RP-24). Not blocking.

### DLSF-SF-17: Two archive edge cases the criteria leave open (decided provisionally)

- A link member whose declared text is within `value:dlsf.zip.max_link_bytes` but whose compressed data is over 64 KiB
  is dropped as dangling without reading it (deflate needs only a few bytes over 4096 for 4096 bytes of text, so the
  rest can only be padding). DLSF-C-043 names declared and produced length only.
- A link whose deflated text is longer than its declared size but within the cap is refused 413 `zip_too_large`, as
  any deflated member that expands past its declared size (DLSF-C-040); one that produces more than the cap is dropped
  (DLSF-C-043.3).
- **Recommendation:** confirm both, or name the compressed-size rule in DLSF-C-043.

### DLSF-SF-18: A media host's 206 whose `content-range` does not fit the item

The forwarding device relays a host's 206 with its own headers built from the span the host names. A 206 whose
`content-range` is missing, malformed or names another size is answered 502 with no body (the host read is cancelled),
and the address is not spent. No criterion names this answer.

- **Recommendation:** confirm 502, or name the answer in DLSF-C-050.

### DLSF-SF-19: The route-table tests pin the diagnostics routes without the run log address (test defect)

`turbollm/src/api/diagnostics-routes.test.ts` ("registerDiagnosticsRoutes mounts its routes in their registration
order") and `turbollm/src/api/routes.route-table.test.ts` ("registerApi mounts every /api/v1 route ...") list every
route; DLSF-C-106 adds `POST /api/v1/bench/log/address` (DLSF-SF-11), so both fail with that one extra line and
nothing else changed. (`registerDownloadsHfRoutes mounts its routes ...` fails on the baseline too: its routes are
registered twice.)

- **Recommendation:** the test author adds `POST /api/v1/bench/log/address` after `GET /api/v1/bench/log` in both lists.

### DLSF-SF-20: MSTI's characterisation test for MSTI-C-004.2 is red on the merged code, as DLSF-C-108 says (test update owed)

On the merge of media-store-integrity into this branch, `GET {prefix}/media/:id/file` answers through MSTI's
`answerStoredFile` with rules `single_range` and `media_id` (DLSF-C-108, `common.md` line 9: "It supersedes MSTI-C-004.2
... and this feature updates that feature's check for MSTI-C-004.2 to the new answer"). The MSTI characterisation test
`media/test/characterisation/msti-char-serve.test.ts` ("MSTI-C-004.1 MSTI-C-004.2 ...", vectors `msti_serve_answer`
sa-002 and sa-003) still expects 200 with the whole file and so fails; `dlsf-host-media-file-ranges.test.ts` expects
206 on the same route on both mounts. Both cannot pass. The merge brief said "MSTI-C-004.2 keeps /:id/file whole-file",
which contradicts the approved downloads-safety spec; the code follows the spec.

- **Option A (spec as approved):** the test author updates sa-002/sa-003 (or that test) to the DLSF-C-108 answer.
- **Option B:** the owner reverses DLSF-C-108 on the API mount (DLSF-SF-1 option B) and the DLSF host test changes.
- **Recommendation:** A, as already decided in DLSF-SF-1.

### DLSF-SF-21: A local 416 and a relayed 416 now carry different headers

MSTI-C-004 / MSTI-SF-8 (vector `msti_serve_answer` sa-005) require a local 416 to carry only `content-range` and no
`accept-ranges` or ETag. Vector `dlsf_forwarded_range` fr-004 and fr-005 require a forwarding device's 416 to carry
`accept-ranges: bytes` and the ETag. DLSF-C-108 asks for the headers of a transfer answer to be built in one place for
the local and forwarded branches. On the merged code both live in `media/http/stored-file-answer.ts`
(`unsatisfiable`, `relayedUnsatisfiable`), so both vectors are met, but a browser sees two forms of 416 for the same item
depending on where it is stored.

- **Option A:** keep both forms (today's merge).
- **Option B:** align fr-004/fr-005 to MSTI-SF-8 (no `accept-ranges`, no ETag on any 416).
- **Option C:** amend MSTI-SF-8 so every 416 also carries `accept-ranges` and the ETag.
- **Recommendation:** B; a 416 carries no representation, and MSTI-SF-8 was approved as today's form.

### DLSF-SF-22: A ranged read of an item whose file is gone answers 416, not not found (suspected bug, not changed)

- **Where:** `turbollm/src/media/http/stored-file-answer.ts` `answerStoredFile`: the asked span is judged against
  `item.bytes` before `store.file` finds the file missing.
- **Today:** a live item whose file is not in place, asked with `Range: bytes=<size>-`, answers 416 with
  `content-range`; asked with no range or a satisfiable one it answers not found (null, then each route's 404). Since the
  merge this also applies to the media file read `/:id/file`, which honours ranges (DLSF-C-108).
- **Why it looks wrong:** MSTI-C-004 says "an item ... whose file is not in place answers as each route does today",
  i.e. not found, whatever the range.
- **Reproduce:** register an item, remove its stored file from media storage, `GET /api/v1/media/<id>/file` with
  `Range: bytes=999999999-` gives 416; without `Range` gives 404.
- **Severity:** low (a client resuming against a lost file sees 416 instead of 404).

## media-store-integrity · web-typescript (planning)

Raised while planning `docs/dexter/media-store-integrity-web-typescript-plan.md` (contract revision 5, target revision 2, base `157d0dcc`). No production code or tests were written. Each entry has a recommended answer. The suspected bugs MSTI-SB-1 to MSTI-SB-10 are in the plan's "Suspected bugs" section. These entries use an `MSTI-` prefix so they cannot collide with entries that features built in parallel add.

### MSTI-SF-1: Which tests are "the characterisation checks" (MSTI-C-001.1, MSTI-C-001.2, MSTI-C-107)

The parent's suites already name most pinned criteria (for example `store-*.test.ts` names MGEN-C-050 to MGEN-C-058). Some of them reach `ConversationStore`'s private handle (`store-fixture.ts` `rawDb`), and they change for other features' reasons. inspect:msti-characterisation-unchanged diffs "the characterisation test files" between `pinned` and the candidate.

**Recommendation:** a dedicated suite, `src/media/test/characterisation/msti-char-*.test.ts` plus `web/e2e/msti/msti-char-*.spec.ts`, committed alone as `pinned`. Only those files are judged by the diff. The parent's suites keep running as regression tests but are not the pinned set.

### MSTI-SF-2: "The file layout is its own part" (MSTI-C-106, inspect:msti-store-file-lengths)

Today `media-files.ts` holds both the file layout (paths, the ID pattern, listing stored IDs) and the file I/O (staging, moving, reading, removing).

**Recommendation:** split the layout into `store/media-layout.ts` (about 40 lines). The inspection then reads a file named for each of registration, the orphan sweep and the layout. The other option is to accept `media-files.ts` as the layout part, which needs no split but reads less clearly against the inspection.

### MSTI-SF-3: MSTI-C-002.8's window ends where? (MSTI-C-101, MSTI-C-102)

MSTI-C-101 makes the records visible in one transaction. The job's `done` state is a separate write afterwards (`job-runner.ts:84-85`). A stop between the two leaves visible items while the job reads `interrupted` (MSTI-SB-1). The holds in flow:msti-restart-job-saving all fall before visibility, so this window is not tested.

**Options:**
1. Write the job's `done` record in the visibility transaction. This closes the window and makes the job and its items atomic. It costs a callback from the placement into the job book.
2. State that the saving window ends when the records become visible. This keeps today's behaviour, so the job can read `interrupted` while its items exist.

**Recommendation:** option 1, as a new criterion with a failing test first.

### MSTI-SF-4: Which credential finishes an interrupted API delete at boot (MSTI-C-105)

MSTI-C-105 says each video's job is read "with the caller's credential". `Videos.completeInterruptedDeletes` runs at boot with no caller.

**Recommendation:** the request's credential for `delete`. `OWNER` for the boot completion, which is a system action and sees every job (vis-001 to vis-004).

### MSTI-SF-5: The answer of an API video delete whose file removal fails (MSTI-C-003.2, MGAP-C-044.3)

On Windows a file being streamed cannot be removed (`EBUSY`/`EPERM`). Today the video and its item are marked deleted and announced, and only then does the removal throw, so the request answers 500 (MSTI-SB-6). MSTI-C-103 says the file is removed "before it returns".

**Options:**
1. Answer deleted, leave the file to the orphan sweep and log the failure. The caller sees success, and the disk is freed later.
2. Keep today's 500. The caller sees a failure for a delete that happened, and a retry answers 404.

**Recommendation:** option 1, as a new criterion.

### MSTI-SF-6: Test IDs for the pinned gallery criteria (MSTI-C-001.1)

`validation/test-ids.json` lists only `mgch.result.video` and `mgch.result.image`. The pinned MGGL-C-006.2, MGGL-C-008.6 and MGGL-C-020.4 are gallery viewer and delete behaviours, which are selected by the gallery's own IDs (`mggl.viewer.*`, `mggl.delete.*` in `specs/media-generation/gallery/validation/test-ids.json`).

**Recommendation:** the characterisation suite uses the gallery's test IDs for those criteria. At the next revision, `test-ids.json` should cite that file.

### MSTI-SF-7: The browser checks need a daemon behind Vite, and ffmpeg (informational)

The Playwright config proxies `/api` to a fixed `127.0.0.1:6996` (`web/vite.config.ts`). The chat flows need a test daemon with the comfy-stub, and `video-seek.mp4` is made by ffmpeg.

**Recommendation:**
- A test-only Playwright config and launcher that boots a test daemon on a free port and starts Vite with an inline proxy override. `vite.config.ts` is not edited.
- On machines without a native core, `TURBOLLM_CORE_PATH` points at the core stub.
- A missing ffmpeg is a harness error (a failure), never a skip.

### MSTI-SF-8: Headers of a 416 answer from the one serve step (MSTI-C-104)

MSTI-C-104 says the serve step "always sets the stored content type, `x-content-type-options: nosniff` and the content length of the body sent". Today a 416 answer carries only `content-range: bytes */<size>` (sa-005, sa-006, sa-017 judge only that header).

**Options:**
1. Keep 416 answers as they are today (only `content-range`, and an empty body).
2. Add the stored type and `nosniff` to the 416 answer as well.

**Recommendation:** option 1. "Always" is read as applying to answers that carry the file's bytes, so no answer changes beyond the two named assumptions.

### MSTI-SF-9: A retried registration while the first is still storing (MSTI-C-101, MGEN-C-055.5)

During a store the record exists but is not visible. A retry with the same request key arriving in that window has two choices. If the lookup ignores not-visible records (planned), it stores a second item, as today's race already does (MSTI-SB-3). If the lookup returns the not-visible record, it answers with an item that is not yet visible, which MSTI-C-002 forbids.

**Recommendation:** ignore not-visible records in the request-key lookup now. Track the race under MSTI-SB-3.

## media-store-integrity · web-typescript (implementation, contract revision 9): tests that disagree with the spec

Raised while building on the failing tests of `58e91260`. Test files are read-only for the implementer; each entry names the test, why it fails against a build that meets the criterion, and a proposed fix for the test author. No production code works around them.

### MSTI-SF-10: The MSTI-C-007.4 poll reads the job and the listing in two requests (test defect)

`src/media/test/integrity/msti-job-done.test.ts`, `pollWhileSaving`: each poll sends `GET .../jobs/:id` and only then `GET /api/v1/media` (all pages). The job's `done` state and its items' visibility commit together in one transaction, and the live job is updated in the same synchronous step, so no single request can see one without the other. Two sequential requests can: when the commit falls between the status answer and the listing, the poll records "`saving` with both outputs listed" although nothing broke the rule. In the run on the candidate, 3 of 20 polling runs hit that window (`run 9`, `run 10`, `run 15`), each with one poll only.

**Proposed fix:** read the listing first and the status second (a commit between them then shows "not listed, done", which the done branch accepts because it reads the files itself), or retry a poll whose two reads disagree once and fail only when the disagreement persists.

### MSTI-SF-11: The MSTI-C-007.4 concurrency variant counts the registrations' moves as the job's outputs (test defect)

Same file, test "concurrency: the same while two large registrations store at the same time": `outputs = w.faults.movedIds(since)` names every move into place since the poll began, which includes the two concurrent registrations' moves (their 8 MiB uploads are still staging when the poll starts). Those registrations are legitimately listed while the job is still `saving`, so every poll after their moves records "`saving` with <registration IDs> listed" (every poll after those moves, in the run on the candidate), and a `done` poll would also fail its "media IDs equal the outputs" comparison.

**Proposed fix:** take the job's outputs from the fault log entries whose media IDs are not among the registrations' answered IDs, or from `status.media_ids` once done, and judge listed IDs only against those.

### MSTI-SF-12: When the end event of a job cancelled while saving is sent (informational, built)

MSTI-C-008 says a job cancelled while saving ends `cancelled` and media storage holds no file of its outputs without waiting for the orphan sweep; flow:msti-cancel-while-saving reads storage "right after the end". A cancel can land while a move into place is in flight (the fault injector holds it), and that move cannot be called back, so the file appears in place for a moment before the store's rollback removes it. The build saves the `cancelled` state and answers the cancel with it at once (the cancel answer and a status read say `cancelled`, as today), and sends the job's `mgen.job` end event once the save has rolled back, a few milliseconds later. A cancel of a job that is not saving is unchanged. Without this the check failed in 1 of 2 runs of the suite.

**Question for the owner:** confirm that the end event of a job cancelled while saving may follow the cancel answer by the time the rollback takes. The alternative (event at once) leaves a short window in which a subscriber that saw the end still finds a moved file.

### MSTI-SF-13: MSTI-C-002.10 samples "move in flight" before its read (test defect, timing)

In flow:msti-listing-during-stores the test takes the moves in flight from the fault log, then for each one sends a read over HTTP, and counts a 200 as "read before its move completed". The move can finish, and the item be made visible, while that read is on its way, so a correct store can be counted as a violation. The build makes an item visible only after all of its placement's moves have finished, in the same transaction as its record (media-placement.ts). The test passed 6 of 6 runs alone and in the integrity runs, and failed once (2 items) in one whole-suite run on a loaded machine. **Proposed fix:** count a violation only when the move's `ran` entry in the fault log comes after the read's answer (or take the in-flight set again after the read and require the item to still be in it).

## error-surfacing · web-typescript (implementation, contract revision 9)

Raised while building. Three are test defects (ERRS-SF-12 to ERRS-SF-14): each leaves a test failing that no production change can make pass as the criterion is written. ERRS-SF-15 and ERRS-SF-16 record choices a failing test fixed, for the owner to confirm.

### ERRS-SF-12: ERRS-C-017.2 compares the config file after a daemon start with the file a bare load writes (test defect)

- **Where:** `turbollm/src/config/config.errs-load.test.ts`, the ERRS-C-017.2 tests (cr-001, cr-002): `assert.deepEqual(JSON.parse(readFileSync(run.configPath)), defaultConfigFile())`.
- **What happens:** the reset works (one `config.json.broken-<seconds>` backup with the original bytes, mode 0600; `config.json` rewritten with the defaults by the load). The test then boots a daemon on the store before reading the file, and the boot's first run writes its own settings (`modelDirs` and `primaryModelDir` naming the data folder's `models`, `grantsMigrated: true`). `defaultConfigFile()` is a load with no boot, so the two can never be equal, for this reset or for the existing broken-JSON reset.
- **Proposed fix:** read `config.json` right after `ConfigStore.load` (before `bootOnStore`), or compare with the file a daemon started on an empty folder leaves.
- **Status:** the two ERRS-C-017.2 tests fail on the last assertion only; the backup assertions before it pass.

### ERRS-SF-13: The dq-003 listing test scripts the retried delete's success, so H never deletes the item (test defect)

- **Where:** `turbollm/src/media/test/errs-forward-delete.test.ts`, "ERRS-C-016.3 the item a refused delete was retried for is gone from the host listing (dq-003)".
- **What happens:** the host stub answers A's first delete 500 and its second 200 from the script (`answers.a` is `[500, 200]`), so the second request never reaches H; the device marks A's delete sent (as the vector test of the same case expects), and H still lists A.
- **Proposed fix:** script only the 500 (`statuses = [500]`), so A's second delete reaches H.
- **Status:** fails on "a and b gone from the host listing"; the vector test of dq-003 (requests, queue) passes.

### ERRS-SF-14: The reconcile tests' "last page before the first record read" counts a late registration's own read (test defect)

- **Where:** `turbollm/src/media/test/errs-forward-host-record.test.ts`, `reconcileCase`: `firstRead` is the first item read since `since` (before the link returns), while `record_reads` is counted from `readsFrom` (after the late registrations), as its own comment says a registration's follow-up read (the NSFW verdict follower reading the new item) is not the reconciliation's.
- **What happens:** in rc-005 and rc-014 the late item's verdict read happens while page 1 is held, before any reconciliation listing can end, so `lastPage <= firstReadAt` cannot hold whatever the reconciliation does. A second listing makes it worse: the verdict follower (`ForwardedVerdicts.catchUp`) lists the host on every link return too (ERRS-RP-7). The build reads the list to its end before any record read of its own (the record reads, deletions and announcements of all fourteen cases match the vectors).
- **Proposed fix:** take `firstRead` from `readsFrom` like `record_reads`, and count the last page among the reconciliation's own list requests (or settle ERRS-RP-7 so one listing serves both).
- **Status:** rc-005 and rc-014 fail on that assertion only (rc-014 passed in one run and failed in the next: it is a race between the two listings and the late read).

### ERRS-SF-15: A job event handed to a page that has stopped reading counts as unsent (ERRS-C-007.4, ERRS-C-007.3)

- **Where:** `turbollm/src/media/events/media-relay.ts` (`unsentEvents`).
- **Choice the test fixed:** contract:errs-relay-write-failures' R3 offers `value:errs.relay.max_pending_events` + 1 job events after its first snapshot was read, with the reader stopped, and expects the resync. The first of them is already handed to the stream, so with only the queue counted the bound was never passed and no resync came. The relay now also counts that one in-flight job or status event as unsent. The backlog vectors rb-001 to rb-007 (first snapshot in flight) are unchanged.
- **For the owner:** confirm that an event written to a stream the page is not reading counts as unsent. Consequence: a page that stops reading in the middle of the events gets its resync one event earlier.

### ERRS-SF-16: What the restart failure line, the skip lines and the refusal line say

- **ERRS-C-004.3:** `Manager.load` never throws on a failed start, so the restart reads the failed-load state after the load and writes `engine restart failed: <error message> (<the engine's last output line>)`; the engine's own last line is what names the cause (the forced `errs forced start failure`). TurboLLM's own `[turbollm] ...` lines are skipped.
- **ERRS-C-001:** `[comfy-guard] prompt-cache restore skipped: the engine failed` / `the model was not ready in time` / `a different model is running` / `the engine address is unknown`; a failed restore request is one `[slot-cache] could not restore the prompt cache of <model> (<reason>)` line (ERRS-SF-1 option (b)).
- **ERRS-C-016.5:** `[media] the media host refused to delete <media ID> (status <status>); it stays queued`.
- **ERRS-C-011.3:** `[media] the media host <machine> cannot be reached; retrying`.
- **For the owner:** wording only; change it here if another wording is wanted.

## route-modules · web-typescript (integration of the refactor base, contract revision 9)

Found while merging test-support, gpu-guard-split, downloads-safety (with media-store-integrity) and error-surfacing
onto `dexter/refactor-base`. Each is a test or vector of one feature that another feature's reviewed change breaks; no
test or vector was edited. The owner decides each.

### RTMD-SF-INT-1: error-surfacing's restore driver builds the guard with the constructor gpu-guard-split removed (test update owed)

- **Where:** `turbollm/src/test/test-support/errs/restore-driver.ts:83` (`new ComfyGuard(store, manager, 30, slots)`),
  used by `src/engines/comfy-guard.errs-restore.test.ts` and `comfy-guard.errs-restore.characterisation.test.ts`.
- **What breaks:** gpu-guard-split (GPGS-C-101.1) builds the guard from one ports object and refuses a missing port,
  so the driver's guard throws `ComfyGuard needs store`; every later test in the file then fails on
  `MockTimers is already enabled`. 22 of the errs run's 203 tests fail this way, and the type check fails at that line
  (which also fails GPGS-C-102.3's type check test).
- **Also owed:** the driver's scripted manager has no `onStateChange`; the split guard's restore waits on that
  readiness change (GPGS-C-103.1, no polling), so the driver must announce its scripted state changes.
- **Options:** (a) the error-surfacing test author moves the driver to `buildQuietGuard`
  (`src/engines/test/test-support/comfy-guard-builder.ts`) with the process clock and adds a state change emitter;
  (b) reopen GPGS-C-101 to keep a positional constructor (undoes the split's construction contract).

### RTMD-SF-INT-2: downloads-safety's run log world imports a store-access type test-support removed (test update owed)

- **Where:** `turbollm/src/api/test/test-support/run-log-world.ts:8,21` imports `type ConfigDirDaemon` from
  `media/test/test-support/store-access`; test-support (TSUP) replaced it, and `bootFromConfigDir` now returns a
  `MediaDaemon`.
- **What breaks:** the type check (`TS2305`, and `TS7006` at line 96 as a follow-on). At run time the import is erased,
  so the dlsf run log tests still run.
- **Option:** `type Daemon = MediaDaemon` in that file (a one-line test change for the downloads-safety test author).

### RTMD-SF-INT-3: gpu-guard-split's characterisation vector gg-054 pins silence where ERRS-C-001.4 now writes a skip line

- **Where:** `specs/gpu-guard-split/validation/vectors/gpgs_guard.json` gg-054 ("moved engine: the old binary's cache
  is not restored into the new one"), run by `src/engines/comfy-guard.characterisation.test.ts`.
- **What happens:** the reloaded model runs on the moved binary, so its cache key differs from the saved file; no
  restore is sent (as gg-054 wants), and error surfacing's ERRS-C-001.4 line
  `[comfy-guard] prompt-cache restore skipped: a different model is running` is written, which gg-054's effect list
  does not hold.
- **Options:** (a) add the skip line to gg-054's expected effects (vector change, gpu-guard-split validation author);
  (b) a separate reason for "same model, different engine binary or version" (spec change to ERRS-C-001.4).

### RTMD-SF-INT-4: when the not-ready skip line is written: ERRS-C-001.9 (130 001 ms) and GPGS-C-103.3/.4 (one 130 000 ms timer)

- **Where:** `turbollm/src/engines/comfy-guard-prompt-cache.ts` (`waitForReadiness`).
- **The two rules:** ERRS-C-001.8/.9 (polling era) restore a model running at exactly 130 000 ms and end the wait at
  130 001 ms with the not-ready line, nothing written at 130 000 ms. GPGS-C-103.4 allows only one deadline timer of
  130 000 ms and no polling.
- **Built in the merge:** the single 130 000 ms timer; when it fires, a model already running is still restored
  (ERRS-C-001.8), otherwise the wait ends with the not-ready line at 130 000 ms. GPGS rw-006/rw-007 hold; ERRS-C-001.9's
  "no line at 130 000 ms" check (ro-003, ro-005) would fail by 1 ms once RTMD-SF-INT-1 lets it run.
- **Options:** (a) ERRS-C-001.9 accepts the line at the deadline timer (vector/test change); (b) GPGS-C-103.4 allows a
  1 ms grace timer after the deadline, writing the line at 130 001 ms; (c) GPGS-C-103.4's deadline timer becomes
  130 001 ms.

### RTMD-SF-INT-5: GPGS-C-102.3's "no caller outside the guard changed" diff fails on any merged base

- **Where:** `turbollm/src/engines/comfy-guard.source.test.ts:121` diffs `turbollm/src` against its pre-split commit,
  so every source file the other merged features changed (downloads, media, chat, config, ...) is listed.
- **Option:** compare against the merge base of the gpu-guard-split branch, or run it only on that branch's own
  candidate (test change for the gpu-guard-split test author).

### RTMD-SF-INT-6: media-store-integrity's characterisation awaits `HeldOutput.pulled`, which test-support made a method (test update owed)

- **Where:** `turbollm/src/media/test/characterisation/msti-char-store.test.ts:74` (`await held.pulled`) and `:216`
  (`await half.pulled`); test-support changed `HeldOutput.pulled` (`src/media/test/test-support/progress-frames.ts`)
  from a promise to `pulled(deadlineMs?)`.
- **What breaks:** `await half.pulled` no longer waits, so `MGEN-C-060.4 characterisation after a hard stop while a job
  renders and while it writes its output ...` fails its precondition (`a partial output file is in the temporary
  folder`, 0 !== 1) on every run here. It passes on `dexter/downloads-safety-web-typescript` (fc60398f) alone. The
  `:74` test passes by timing only. Editing these files also trips MSTI-C-001.2 (characterisation pinned), so the
  owner decides whether the pin moves.
- **Option:** `await half.pulled()` and `await held.pulled()` (test change for the media-store-integrity author).

### RTMD-SF-INT-7: two test-support shape inspections list other features' test helpers (test or spec update owed)

- **TSUP-C-034.6** (`src/media/test/log-capture-sources.test.ts:59`): `downloads/test/test-support/download-harness.ts`
  (downloads-safety) and `engines/test/test-support/guard-rig.ts` (gpu-guard-split) assign a console method, besides
  `jobs-capture.ts`.
- **TSUP-C-030.2** (`src/media/test/test-support-storage-shape.test.ts:131`):
  `src/media/test/integrity/test-support/store-probe.ts` (media-store-integrity, lines 16, 55, 85) opens
  `turbollm.db` outside `storage-probe.ts`.
- **Options:** (a) the downloads-safety, gpu-guard-split and media-store-integrity helpers move onto
  `captureDaemonLog` and the storage probe; (b) the inspections are scoped to the files test-support owns, or list
  these helpers as allowed (spec change to TSUP-C-034.6 / TSUP-C-030.2).

### RTMD-SF-INT-8: MGWF-C-071.1 passed only because the old log capture counted each console line twice (suspected product gap)

- **Where:** `turbollm/src/media/workflows/test/mgwf-privacy.test.ts:66-68` expects at least three log lines naming the
  saved workflow's ID (save, edit, job). The daemon writes two: `[workflows] saved ...` and `[workflows] edited ...`;
  the job's lines (`src/media/job-log.ts`) name the job ID, origin and mode, never the workflow ID or version.
- **Why it now fails:** before test-support, `captureDaemonLog` recorded every console call twice (the console wrapper
  and the stream write), so two lines counted as four. test-support's capture records each write once (TSUP-C-034), so
  the test now fails on every run (it passes on `dexter/downloads-safety-web-typescript` fc60398f alone).
- **Suspected bug:** MGWF-C-071.1 asks for one log line per job naming the workflow, mode and version; no such line is
  written. Reproduce: run the test above on this merge. Severity: low (log content only).
- **Options:** (a) the job log line also names the workflow ID and version (production change under media-generation
  workflows, owner decision); (b) MGWF-C-071.1 drops the job line.

### RTMD-SF-INT-9: ERRS-C-016.6 dq-006 timed out once in the full suite (informational)

- `src/media/test/errs-forward-delete.test.ts` dq-006 hit the 60 s test timeout in the full serial run (one test also
  reported cancelled), and passed in the errs suite run and in two runs of that file alone. Timing under load, not
  traced further.

### RTMD-SF-INT-10: chat-engine-fixes' history inspections cannot find their base once the branch is merged (test or spec update owed)

- **Tests:** `src/chat/test/chef-history.test.ts`: `inspect:chef-characterisation-commits`, CHEF-C-002.1 and the four
  CHEF-C-070.3 cases fail with `no test(chat-engine-fixes) commit since the nsfw-blur branch`.
- **Cause:** `chefBase()` (`src/chat/test/test-support/chef-history.ts:95`) walks the first-parent chain from HEAD;
  after the merge (ca409a8d) the chat-engine-fixes commits sit on the second parent, so none is found. The same
  helper's `firstParentCommits` would also miss them if `CHEF_BASE` were set. All other chef tests pass on the
  merged tree. Not a product defect.
- **Options:** run these inspections only on the feature branch (QA evidence at d3868b62 stands); or let the helper
  follow the merge's second parent when HEAD is an integration merge.

### RTMD-SF-INT-11: chat-engine-fixes raises `lanAuth`'s cognitive complexity from 73 to 76 (quality baseline)

- `src/auth.ts` `lanAuth`: the reviewed candidate d3868b62 adds the whoami early return (CHEF-C-090.8), taking
  Biome `noExcessiveCognitiveComplexity` from 73 (157d0dcc and 7115a403) to 76. Every other finding on the files this
  merge changes is at or below the 157d0dcc baseline. Not changed in the merge; the owner decides whether the early
  return moves out of `lanAuth` (for example a route-level exemption) or the rise is accepted.
- **Resolved (production fix, no behaviour change):** the remote-grant branch (the whoami answer and the capability
  check) moved out of `lanAuth` into `holdToRemoteGrant`. Biome now reports `lanAuth` at 57 (baseline 73), 63/62
  lines (baseline 75/74), the new helper under 15, and the file at 598 counted lines (baseline 598). The remaining
  size is RTMD-RP-INT-11 in `REFACTOR-PROPOSALS.md`.

## chat-engine-fixes · web-typescript (implementation, contract revision 12)

Raised while building the plan's changes on `dexter/chat-engine-fixes-web-typescript`. Each entry names the failing test, what the code does, and a recommendation. The implementer cannot edit tests.

### CHEF-IMPL-SF-1: CHEF-C-021.4 reads a `status` field the stored tool call does not have

- **Test:** `src/chat/test/chef-tool-args.test.ts:81` asserts `stored?.status === 'error'` on the stored reply's tool call.
- **What the code does:** the stream frame carries `status: 'error'` (asserted at line 77, passes). The stored `ToolCallRecord` has no `status` field on the base or now; a failed call is stored with `error` set, and the web derives "failed" from `error` (`MessageBubble.tsx`). The stored call holds `error` starting with the not-JSON text, which line 82 accepts.
- **Recommendation:** assert `stored?.error` is set (the stored form of a failed call), or the spec says the stored record gains `status`, which would be a schema change outside CHEF-C-102.

### CHEF-IMPL-SF-2: CHEF-C-021.3 races a rejection against the turn's end

- **Test:** `src/chat/test/chef-tool-args.test.ts:92` races `turn.finished()` against `firstApproval(turn)`. When the turn ends with no approval (the behaviour asked for), `firstApproval` rejects ("the turn ended with no frame for an approval request", `chat-turn.ts:95`) in the same tick, and the rejection wins the race.
- **What the code does:** the stream is `[meta, tool_call, tool_call, delta, done]`: no approval, the call failed, the round ended.
- **Recommendation:** map the approval wait's rejection to `'ended'` (`firstApproval(turn).then(() => 'asked approval', () => 'ended')`), or check the frames after `turn.finished()`.

### CHEF-IMPL-SF-3: eight existing tests pin the hold and flush behaviour CHEF-C-103 and CHEF-C-112 change

- **Tests** (`src/chat/parser.test.ts`): "think: EOS with open think block flushes remaining buf as reasoning", "EOS flush: reasoning phase flushes remaining buf as reasoning event", "lookahead: chunk shorter than 29 chars is held in buf, not emitted", "releaseHeld: a short line held by the lookahead is released at once, and not again at the end", "releaseHeld: reasoning still open is released as reasoning", "skipFinal: no CHAN_FINAL_SKIP present — buf cleared, phase becomes content". And in `src/chat/generation-core.test.ts`: "interruptedTail asStreamed: a broken-off reply keeps no text the parser held back; the live chat keeps it" and "interruptedTail asStreamed: a stop that ends the read quietly streams the held-back text before it ends the turn", whose 5-character reply is no longer held back (it holds no tag prefix), so it streams at once.
- **What changed:** the parser now holds only a possible tag prefix (`heldTailLength`), not a fixed 29-character window, and the final-marker skip keeps text after the closer. The chef parser, reply-stream and characterisation suites pass; these eight pin the old window and buffer layout.
- **Recommendation:** the test author updates them in a test-only commit naming CHEF-C-103 / CHEF-C-112 (CHEF-C-002.1 lists altered existing tests).

### CHEF-IMPL-SF-4: `bootMediaDaemon` drops the `comfyDeadlines` seam, so CHEF-C-062.1 and CHEF-C-062.2 wait past their limit

- **Tests:** `src/media/test/engine-failure.test.ts` CHEF-C-062.1 and CHEF-C-062.2, through `engine-failure.ts` `engineRig`, pass `comfyDeadlines: { callDeadlineMs: 1500 }` to `bootMediaDaemon`. `media-daemon.ts:113` builds the `MediaSeam` from a fixed field list that leaves `comfyDeadlines` out, so the daemon keeps the 30 s production deadline and the 12 s end wait (`END_WAIT_MS`) runs out.
- **What the code does:** `MediaBootOptions.comfyDeadlines` reaches `ComfyClient` (media-boot.ts, media-module.ts, comfyui-backend.ts). With the default shortened to 1.5 s locally (not committed), all eight engine failure tests passed.
- **Recommendation:** `bootMediaDaemon` passes `comfyDeadlines: opts.comfyDeadlines` into the seam (and `MediaSeam` declares it).

### CHEF-IMPL-SF-5: ef-007's "not JSON" prompt answer arrives as a JSON string

- **Test:** `engine-failure.test.ts` CHEF-C-063.2 faults `/prompt` with body `'not json at all'`; `comfy-fault-front.ts:106` sends `JSON.stringify(body)`, a valid JSON string.
- **What the code does:** a prompt answer that is not a JSON object is treated as an error of neither kind (logged with its stack, `backend_failed`); an object with no prompt ID is a refusal (ef-008). The test passes.
- **Recommendation:** none needed for the test. If "not JSON" was meant, the front could send the body raw when it is a string; the code throws the parse error as an error of neither kind too.

### CHEF-IMPL-SF-6: CHEF-C-107 cannot remove the workflow override while the parent tests use it (CHEF-C-070.3 pending)

- **Tests still using `workflows: [...]`:** `src/media/test/jobs-lifecycle.test.ts:180` (MGEN-C-013.4), `src/chat/media/test/api-details.test.ts:41` (MGCH-C-038.2) and `src/media/test/boot-seam.test.ts:105` (TSUP-C-020.2).
- **What was built:** CHEF-C-071.3 only. `ComfyBackend.accept` fails a job with no fixed graph before any upload or prompt; the legacy override now fixes the built-in graph on the job at intake (`workflow-resolver.ts`), so the three tests pass. `queue/workflows.ts`, `comfyui-graph.ts`, `MediaBootOptions.workflows` and `legacyWorkflows` stay; `inspect:chef-no-builtin-graph` (CHEF-C-071.2) fails until they go.
- **Recommendation:** after the owner decides CHEF-C-070.3, the test author moves the three tests to a manifest workflow; then the override, `legacyIntake` and `comfyui-graph.ts` are deleted in one commit.

### CHEF-IMPL-SF-8: CHEF-C-050.2's compaction depends on a short reply being held until the end of the stream

- **Test:** `src/chat/test/chef-compaction-refusal.characterisation.test.ts` (CHEF-C-050.2, characterisation). It passes at the CHEF-C-102 commit and fails from the CHEF-C-103 commit on: the compact route answers 400 `nothing_to_compact`, so the held summary request never reaches model-script ("2 of 3 requests within 30000 ms").
- **Cause:** model-script reports no usage. On the base the parser held any reply shorter than 29 characters until the end-of-stream flush, which does not count toward the streamed-delta token fallback, so the two short replies of `compactableChat` were stored with `ctxUsed: 0` (no measurement). CHEF-C-103 streams them at once, so they are stored with `ctxUsed: 1` (one streamed delta, no prompt size). `calibratedTokenScale` (`chat-compaction.ts:354`) reads 1 as a real measurement and clamps the scale to 0.5, and `pickCompactionCut` then finds the whole pool fits the kept tail. A reply of 29 characters or more is counted the same way on the base, so the code path is not new; the test passed on the base only because both replies were short.
- **Not changed:** fixing it in program code means no longer writing `ctxUsed` when the engine reported no prompt size (as already done for a failed turn, `generation-core.ts:1233`). That changes stored stats for every engine without usage reporting and is outside CHEF-C-103, so it was left for a decision.
- **Recommendation:** model-script reports a usage chunk (prompt and completion tokens) in `compactableChat`'s turns, or the test reads the turn's stats; if the owner prefers the program fix, a criterion for "ctxUsed is written only with a prompt size" and its own change commit.

### CHEF-IMPL-SF-9: CHEF-C-001.1 finds no characterisation test for CHEF-C-112

- **Test:** `src/chat/test/chef-history.test.ts:67` ("its test-only commits add characterisation tests"). The only test-only commit naming CHEF-C-112 or CHEF-C-032 before it (`test(chat-engine-fixes): failing tests for parser, tool arguments, refusal bodies and config access`) adds no `*.characterisation.test.ts` file.
- **What the code does:** the change commits are in CHEF-C-100 order, each naming only its own CHEF-C-1nn ID (the first assertion passes).
- **Recommendation:** the test author adds a characterisation test for CHEF-C-032 in a test-only commit before the CHEF-C-112 change, or CHEF-C-001.1 exempts a change whose criteria have no characterisation half.

### CHEF-IMPL-SF-10: the CHEF-C-107 completion commit puts CHEF-C-107 after CHEF-C-109 in the history, so CHEF-C-001.1's order assertion fails

- **Test:** `src/chat/test/chef-history.test.ts:67` ("the change commits name CHEF-C-100's changes in its order"). `changes()` joins only consecutive change commits naming the same criterion. The first CHEF-C-107 commit (354582d3) sits before CHEF-C-108 and CHEF-C-109; the completion commit (58a5f3c1), made as its own change commit as the brief asked, comes after CHEF-C-109 because the parent tests moved to a manifest workflow only in ff2413ac. The found list ends `..., CHEF-C-107, CHEF-C-108, CHEF-C-109, CHEF-C-107`.
- **What was not done:** no history rewrite. The branch was not rebased; the commit was not squashed into 354582d3.
- **Options:** (a) reorder the branch so ff2413ac and the completion commit follow 354582d3, before the CHEF-C-108 commit (a history rewrite of a shared branch; changes() then joins both CHEF-C-107 commits); (b) the owner accepts the order at verify, as for CHEF-IMPL-SF-9; (c) CHEF-C-001.1 joins every commit of a criterion, wherever it appears.
- **Recommendation:** the owner decides at verify, together with CHEF-IMPL-SF-9.

### CHEF-IMPL-SF-7: failures found on the base, unchanged by this work

Run on a worktree of the base (13802852) with the same core stub: `src/media/workflows/test/mgwf-manifest.test.ts` MGWF-C-004.1 to MGWF-C-004.5, `mgwf-comfy-refusal.test.ts` MGWF-C-012.2, `mgwf-privacy.test.ts` MGWF-C-071.1, `src/media/nsfw/test/persistence.test.ts` MGNB-C-010.2, `src/api/routes.route-table.test.ts` (its list already differs on the download routes; the credential read adds `GET /api/v1/auth/whoami` to it), and web `src/media/gallery/gallery-strings.test.tsx` MGGL-C-061.1.

## route-modules · web-typescript (implementation, contract revision 9) · chat slice

Raised while building the chat slice (chat entry point, chat route groups, send-turn steps, malformed chat bodies, side-call log). Numbering local to this pass (RTMD-IMPL-SF-n).

### RTMD-IMPL-SF-1: the send-steps run test cannot pass with a correct run step (test update owed)

- **Test:** `src/rtmd/test/send-steps.test.ts` "run streams the scripted frames to a captured sink, for send and for continue" (RTMD-C-014.7).
- **Problem 1, the ports object:** `portsFor` builds `{ ...rtmd.deps, store: rtmd.db, turns, upstream, hold, forced }`. `Deps.store` is the daemon's config store (`d.store.snapshot()`), so the spread replaces it with the conversation store. Any run step needs the config (approval wait, titles, memory, auto-compaction, tool policies): with this object the generation cannot read it. The built `TurnPorts` is `{ deps, store, turns, upstream, hold }` (`chat/send-turn/turn-ports.ts`): the persist and resolve steps use `store`, `turns`, `upstream`, `hold`, which the test supplies, and pass; the run step reads `ports.deps`, which the test does not supply (it fails in `maybeAutoCompact` with `d` undefined).
- **Problem 2, the fake upstream:** the resolve fake answers `{ url, model, kind }`. A `ChatUpstream` is `{ target, modelField, modelName, ctxMax, ... }`; with the fake the engine request goes to `undefined/v1/chat/completions`, so no `delta` frame can arrive whatever the step does.
- **Recommendation:** in `portsFor` add `deps: rtmd.deps`, and make the default upstream `{ target: rtmd.engine.url, modelField: 'rtmd-model', modelName: 'RTMD Model', ctxMax: 32768 }`. The validate, resolve and persist tests pass as written.

### RTMD-IMPL-SF-2: RTMD-C-014.9's re-export check misses a dynamic import (test update owed)

- **Test:** `src/rtmd/test/structure.test.ts` RTMD-C-014.9, "the entry points re-export only names tests import". It looks for `import … NAME … from '…chat-routes'`.
- **Problem:** `src/chat/stream-error.test.ts:20,31` read `engineErrorText` with `const { engineErrorText } = await import('./chat-routes')`, which the pattern does not match. The entry point keeps `export { engineErrorText, streamChunkError } from '../engines/engine-error'` so that suite keeps passing unchanged (RTMD-C-002.10); dropping it would break it, and changing a dynamic import line is not an import change the suite-change judge allows.
- **Recommendation:** the check also accepts `await import('…chat-routes…')` destructuring. Until then RTMD-C-014.9 fails on this name once the `chatCodeAuthorization` import follow-up (RTMD-IMPL-SF-3) is made.

### RTMD-IMPL-SF-3: existing-suite follow-ups after the chat layout (test author, allowed by RTMD-C-101)

Exactly what moved, so each change is an import, a path literal or a malformed-reading assertion:
- `src/chat/chat-routes.test.ts:14` imports `recentTitleTurns, chatCodeAuthorization, readCappedJson, registerChatRoutes, voiceClipsRefusal` from `./chat-routes.js`. Split it: `import { chatCodeAuthorization } from './send-turn/code-routine-decision.js'`, the other four stay on `./chat-routes.js` (the entry re-exports them). Until then the whole file fails to load (TS2305 in typecheck).
- `src/chat/chat-routes.test.ts:213-221`: the retired decision-counting check (RTMD-C-002.14); `const isCodeAuthorized = chatCodeAuthorization(c, d)` no longer exists in any file.
- `src/chat/chat-routes.test.ts:1820-1828`: `readCappedJson` (still exported under that name from the entry, defined in `api/request-body.ts`) now answers a `BodyReading`: `{ kind: 'value', value }`, `{ kind: 'empty' }`, `{ kind: 'malformed' }` or `{ kind: 'too_large' }`. Lines 1825 to 1828 become `{kind:'value',value:{a:1}}`, `{kind:'too_large'}`, `{kind:'malformed'}` (was `{ok:true,value:{}}`) and `{kind:'empty'}`.
- `src/chat/chat-routes.conversation-body.test.ts:145`: PATCH `/conversations/:id` with `'not json'` now answers 400 `invalid_input` "The request body is not valid JSON." (RTMD-C-011), not 200.
- `src/chat/chat-agent-routes.body.test.ts:163`: no chat file declares `async function body<` any more (the chat routes read through `readChatBody` over `api/request-body.ts`); the expected list loses `'chat/chat-routes.ts'`.
- `src/util/daemon-ticks.test.ts:28`: the reply stream keepalive `setInterval` moved from `chat/chat-routes.ts` to `chat/routes/run-viewer.ts` (count 1, same reason).
- Optional: `src/code/code-run-manager.ts:29` and `src/media/test/gpu-model-hold-requests.test.ts:13` import `autoTitleFromConversation` from `chat/chat-routes`, which re-exports it from `chat/auto-title.ts`; both keep working unchanged.

### RTMD-IMPL-SF-4: the chat corpus case `ch-tokens-usage` depends on the wall clock (test update owed)

- **Case:** `src/rtmd/test/corpus/chat.json` `ch-tokens-usage` (RTMD-C-002.1, also counted by RTMD-C-011.8 and RTMD-C-002.8). Recorded at 2026-12-23T16:31Z: `peakHour` 22 and hourly buckets of that time.
- **What happens:** the case makes a turn now and reads `/tokens/usage?range=7d`. Replayed after the local hour changed (17:51Z here), `peakHour` and the bucket counts differ, so the case reads `unlisted_change body` on any code. It passed in the first run of this pass (same hour) and failed in the second, with no change to the usage route or the store.
- **Recommendation:** run the case under the fixed clock the plan names (`t.mock.timers.enable({ apis: ['Date'], now: FIXED_NOW })`), or normalise `peakHour`, `firstMessageAt` and the bucket `start`s.

### RTMD-IMPL-SF-5: `api/request-body.ts` is shared by both builders

The request-parsing layer (RTMD-C-106) is `turbollm/src/api/request-body.ts`: `readJsonRequest(req)`, `readCappedJson(req, max)` (the name the existing chat suite imports, not the plan's `readCappedJsonRequest`), `MALFORMED_JSON_MESSAGE` and `BodyReading` (`value` / `empty` / `malformed`, plus `too_large` from the capped reader). The Code and External Chat API builder reads its bodies through the same layer; if that branch adds the same file, the merge keeps one copy with these names.

### RTMD-IMPL-SF-6: the side-call line's level and the direct title call's reporting place

- The line is `console.warn('[chat] <kind> side call failed for <conversation id>: <error message>')`, per RTMD-SF-11's recommendation (the spec's Assumption says "the daemon's normal log level"); a non-2xx engine answer is the error `the engine answered with status <n>`.
- RTMD-C-108 says the direct title call's failure is reported "at its call site". `code/code-run-manager.ts` (the call site) is outside this slice and carries inherited profile findings (309 non-blank lines, a 225-line function of complexity 38) that touching it would oblige cleaning. So `autoTitleFromConversation` itself reports its failure once with the same line and never rejects; `code-run-manager.ts` is unchanged and its `void … .then(…)` can no longer leave a rejection unhandled. If the owner wants the line written in `code-run-manager.ts`, that file needs its own refactor first (REFACTOR-PROPOSALS RTMD-IMPL-RP-1).

## route-modules · web-typescript (implementation, contract rev 9): Code and External Chat API slice

Raised by the Code and ext builder (one of two parallel builders; the chat builder owns `chat/**` and `server.ts`). Numbering `RTMD-IMPL-CX-SF-n`.

### RTMD-IMPL-CX-SF-1: existing tests whose source-file paths the split changes (test follow-ups, RTMD-C-101)

The implementer does not edit tests. These need a path-literal or expected-list change only (allowed by RTMD-C-101):
- `turbollm/src/code/worktree-wiring.test.ts` reads only `code/code-routes.ts`. The handlers moved to `code/routes/*.ts`, so "the turn enqueue path passes agentCwd" fails (`const enqueueParams` is now in `code/routes/turn-routes.ts`), and the two scans pass vacuously. Change `ROUTES` to the text of `code/code-routes.ts` plus every `code/routes/*.ts`. I ran the test's own three predicates over that text: no offender, no unclassified `run.repoRoot`, and the enqueue line contains `repoRoot: agentCwd(run)`.
- `turbollm/src/chat/chat-agent-routes.body.test.ts` "only the modules that deliberately differ declare their own body() reader" expects `ext/routes.chats.ts` in its list; that file no longer declares `async function body<`. The ext reader is now `readExtBody` (`ext/ext-request.ts`) and the Code one `readCodeBody` (`code/routes/code-route-support.ts`). The test's regex does not see either name, so it no longer guards what it was written for; the test author should list or match the new readers (see RTMD-IMPL-CX-RP-1). The chat builder's change to `chat/chat-routes.ts` touches the same list.
- `turbollm/src/code/shells/light-imports.test.ts` still passes, but `HEAVY_SOURCES` names only `code/code-routes.ts`; adding `/^code\/routes\//` keeps the pi chain out of the light roots if one of them ever imports a route module.

### RTMD-IMPL-CX-SF-2: RTMD-C-012's hold is built in `ext/`, not in `auth.ts` as plan 2.6 says (seam change, please confirm)

The plan adds `noteExtCredential` and an ext branch to `holdOpen` in `auth.ts`. The brief for this slice forbids new shared helpers outside `code/` and `ext/`, and `auth.ts` carries inherited profile findings (598 counted lines, `lanAuth` complexity) that a touched file must clear. Built instead: `extAuth` records the resolved key's hash on the context (`extKeyHash`); `ext/run-stream.ts` (the one writer of both streams) is `streamSSE(c, holdOpen(c, …))` as the plan asks, and also aborts the stream when the `ExtKeyWatch` port that `ext/mount.ts` builds (`ConfigStore.onUpdate` and `keyHashStillAccepted(hash, d, { ext: true })`) says its key is no longer accepted. The observable behaviour is RTMD-C-012's: a stream opened with E1 (from a LAN peer or from the host) closes on E1's removal with no later frame, the run completes, a stream opened with E2 stays open. Differences from plan 2.6 that the owner may care about: the check runs on every stored-settings write (not only where `endStaleStreams` is called), and a route harness that registers the ext routes without `mount.ts` gets no key watch (`keys` is optional on `ExtRouteDeps`). RTMD-RP-1's `CredentialHolds` would be the place to fold both mechanisms into one.

### RTMD-IMPL-CX-SF-3: `GET /api/ext/v1/openapi.json` moved from `ext/mount.ts` to the end of `registerExtRunRoutes`

measure:rtmd-module-size (RTMD-C-014.4) requires every inventory route to be registered from a source-probe module; the inventory includes `GET /api/ext/v1/openapi.json`, which the base registers in `ext/mount.ts` (outside the probe), so the check failed on the base for that route alone. It is now the last registration of `registerExtRunRoutes`, which `mount.ts` calls immediately before where it registered it, so the registration order and the answer are unchanged. A harness calling `registerExtRunRoutes` directly now also has the route (the manifest documents it). Alternative if the owner prefers: add `ext/mount.ts` to the probe's `EXT_ROUTE_MODULES` and move it back.

### RTMD-IMPL-CX-SF-4 (suspected bug RTMD-SB-CX-1): a JSON `null` body to an External Chat API write route answers 500

- **Location:** `turbollm/src/ext/ext-request.ts` `readExtBody` (as on the base: `ext/routes.chats.ts:30-32` `body()` and `ext/routes.runs.ts:136`), read by `chat-handlers.ts` `createChat`/`updateChat`, `message-handlers.ts` `createMessage`/`updateMessage` and `generate-steps.ts` `readGenerateBody`.
- **Today (and after this slice, unchanged on purpose):** a body that parses to `null` is returned as is, and the first field read (`b.owner`, `b.content`) throws a TypeError, which `extErrorHandler` answers as 500 `internal`.
- **Why wrong:** a client's bad request is reported as a server failure; every other bad shape on these routes gets 400 `invalid_input` with a `param`.
- **Reproduce:** `curl -X POST -H 'Authorization: Bearer <ext key>' -H 'content-type: application/json' -d 'null' <daemon>/api/ext/v1/chats` answers 500.
- **Severity:** low. The spec's owner question leaves non-object bodies unpinned, so this slice keeps the base answer (an array or a number goes through the same path and fails per field or is read as no fields).

### RTMD-IMPL-CX-SF-5: per-group body readers instead of plan 2.1's shared `api/request-body.ts`

The brief forbids a new shared helper outside `code/` and `ext/`, so the Code and ext groups each read the body text themselves (same rule as `rtmd_body_read`: no bytes is empty, a `SyntaxError` is malformed). The chat builder owns the chat reader. One shared reader is RTMD-IMPL-CX-RP-1.

### RTMD-IMPL-INT-SF-1: integration of the two slices (body readers, `readCappedJson`)

- The Code and ext readers now read through the shared `readJsonRequest` (RTMD-IMPL-CX-RP-1, RTMD-IMPL-CX-SF-5 and RTMD-IMPL-SF-5 resolved). They read hono's `c.req` (cached text), not `c.req.raw`: the ext audit middleware reads `c.req.json()` again after the handler for the actor, and a consumed raw stream would record `default` instead of the body's `owner`. The chat reader reads `c.req` too. The answers are unchanged: no bytes is empty, whitespace, `NaN` or trailing text is malformed, a JSON `null` to an ext write route still reaches the handler as before (RTMD-IMPL-CX-SF-4 still open).
- `readCappedJson` keeps its old result (`{ ok: true, value }`, `{}` for no body or a malformed one, `{ ok: false }` past the cap) as an adapter over `readCappedJsonRequest`, which the send route uses; the existing chat route suite's assertions on it stay as they were (RTMD-C-002.10 to 002.14). RTMD-IMPL-INT-RP-1 proposes removing the adapter.
- Test follow-up still owed (RTMD-IMPL-CX-SF-1, second bullet): the chat agent route suite's body-reader scan should name `readChatBody`, `readCodeBody`, `readExtBody` and `readJsonRequest`.
- Test follow-up (RTMD-C-014.4 measure:rtmd-module-size): its last assertion wants every inventory route registered from a source-probe module, but the inventory lists the conversation import, folder file, message-part retry/details and chat export routes, which the spec's Scope keeps in their own modules outside the chat route groups (`chat/chat-import-routes.ts`, `chat/folder-file-routes.ts`, the media gallery export modules), covered only by the inventory check (RTMD-C-001). Moving them would be outside the target, so the product keeps them where they are; the check (or the probe) should exclude or list those modules.
- Observed, not route-modules: `api/downloads-hf-routes.test.ts` "registerDownloadsHfRoutes mounts its routes in their registration order" and `api/routes.route-table.test.ts` "registerApi mounts every /api/v1 route in its original registration order" fail identically on the base commit 318d449b (the four `/api/v1/downloads/:id` routes are registered twice); neither file changed in this feature.

## media-generation/workflows · web-typescript (implementation, contract revision 18): seam plan questions

From the revision 18 seam plan (`docs/dexter/media-generation-workflows-web-typescript-plan.md`, section R18.7). No code has been written for any of these.

### MGWF-R18-SF-1: The native size the shipped video defaults state (MGWF-C-066.1, MGWF-C-102)

- **Status:** Open. Blocks the `native` value of `default.text_to_video` and `default.image_to_video` only.
- **Question:** MGWF-C-066.1 says every entry states its model's native size, and video entries keep `value:mgwf.preset.video`. The bundled video entries are the SF-38 placeholder. They render frames with the SD 1.5 checkpoint (`v1-5-pruned-emaonly.safetensors`), whose native size is 512 × 512, at 832 × 480 (the landscape video preset). The test manifests state 832 × 480 for their video models.
- **Options:**
  - **(a) 512 × 512.** True for the model. The capabilities read then reports a native size below the 832 × 480 default preset.
  - **(b) 832 × 480.** Matches the default preset and the test manifests, but is not the model's native size.
  - **(c) Hold the video entries' `native` until SF-27 picks real video models.** Then MGWF-C-066.1 fails for those two entries meanwhile.
- **Recommendation:** (a).

### MGWF-R18-SF-2: An image to image default with no size: the default preset or the input image's size (MGWF-C-066, MGWF-C-062, MGWF-C-004)

- **Status:** Open. Nothing new is built for it; owner to confirm.
- **Question:** two rules disagree for the image to image default with no size:
  - MGWF-C-066 says a job on an image-mode default that gives no size "resolves to the default preset" (512 × 512 on SD 1.5).
  - MGWF-C-062 says that in an image mode whose workflow maps size, a missing size is the input image's size scaled into the range (256 to 2 048).
  - MGWF-C-004's assumption says the image to image output follows the input image.
- **Current behaviour:** MGWF-C-066.3 needs the shipped image to image default to map width and height to a scale node, so that it has presets. Once it does, `domain/size.ts` applies MGWF-C-062: a 4 000 × 3 000 photo renders at 2 048 × 1 536 on SD 1.5, 12 times its native pixel count. Before the mapping, the graph had no scale node, so a photo was encoded at its full size.
- **Options:**
  - **(a) Keep MGWF-C-062.** The output follows the input image, capped at the range. MGWF-C-066's sentence then applies to text to image only and should say so.
  - **(b) Apply MGWF-C-066 to image to image too.** A sizeless job renders at the default preset, square 512 × 512, which changes the aspect of non-square inputs.
  - **(c) Fit the input image's aspect to the native size.** The long side is 1.5 × native at most. This is a new rule.
- **Planned build:** without an answer, the build keeps (a), which is today's resolver unchanged. MGWF-C-066.6 to .8 test text to image only.

### MGWF-R18-SF-3: An imported workflow's manual list against the card body's missing files (MGWF-C-030.1, MGWF-C-074, cv-007, golden:mgwf-section-layout)

- **Status:** Open. Blocks how the manual list is rendered for imported and manual-route workflows.
- **Question:** three places disagree:
  - flow:mgwf-imported-no-download (MGWF-C-030.1) selects `mgwf.row.manual_list` **within the imported workflow's item**, with `string:mgwf.manual.title` and `string:mgwf.manual.reason_imported`. `WorkflowItem.tsx` renders it there today.
  - MGWF-C-074 and `mgwf_card_view` put the **active** workflow's missing files in the card body as `mgwf.row.missing_models` (cv-007).
  - The layout golden's item content (`cards-mixed.json`, "Detail LoRA test", not active, `models_missing`) lists name, version, badges and readiness, and no manual list.
- **Effect today:**
  - An active imported workflow missing a file lists it twice: once in the body, once in its item's manual list.
  - A manual-route default (remote ComfyUI, MGWF-C-028.1) also lists each file twice: `mgwf.row.missing_models` and `mgwf.row.manual_list` with sources.
  - The mixed golden's content check may fail on the item's extra text.
- **Options:**
  - **(a) The manual list replaces `mgwf.row.missing_models` whenever the files must be placed by hand.** It goes in the body for the active workflow, in the item for a non-active one. The golden's content comparison then ignores an item's manual list.
  - **(b) `mgwf.row.missing_models` always lists the files.** The manual title, reason and sources are added inside it when the route is manual. MGWF-C-030.1's check then selects the list in the body for an active import.
  - **(c) Keep both.** The spec accepts the duplicate file names, since only the state text is limited to once.

### MGWF-R18-SF-4: Where the model controls and notes sit in a card (MGWF-C-074.5, MGWF-C-020, MGWF-C-031)

- **Status:** Open. Blocks the placement of those controls only.
- **Question:** MGWF-C-074.5 says nothing of the card sits between the header and `mgwf.workflow.list` except the body parts. MGWF-C-074 names those as the missing files or nodes, the manual list and the download set. Today these sit in a row with Check again, between the header and the list:
  - `mgwf.row.models_download`;
  - `mgwf.row.models_remove`, offered when every file is present, so the body would otherwise be empty;
  - the per-file download lines;
  - `mgwf.row.download_done`;
  - `mgwf.remove.result`.
- **Options:**
  - **(a) Body parts.** Download models and the download lines belong to the missing-files and download-set part. Remove downloaded models, the done note and the removal result become a body part of their own when present.
  - **(b) Header.** Download models and Remove downloaded models follow Check again in the header, and the notes stay in the body.
  - **(c) Footer.** Remove downloaded models and the notes go after the workflow list.
- **Recommendation:** (a).

### MGWF-R18-SF-5: "No other number equals a workflow's version" against the readiness count (MGWF-C-074.3, flow:mgwf-card-content)

- **Status:** Open. Affects the check's wording, not code.
- **Question:** run B's text to video card has the default at version 1 and the header badge `string:mgwf.readiness.models_missing` with count 1 ("1 model files missing"). Its missing file is `mgwf_t2v_1b.safetensors`, which contains a 1. A literal reading of "no other number in the card's visible text equals a workflow's version unless it is inside a `string:mgwf.row.version` or `string:mgwf.row.waiting_version` text" fails on the badge whatever the UI does.
- **Options:**
  - **(a) The check excludes the readiness badge's count and file names.** It counts standalone numbers outside data placeholders.
  - **(b) Change the fixture** so the count differs from every version.

### MGWF-R18-SF-6: Binding the section state hook (golden:mgwf-section-layout)

- **Status:** Proposed by the implementer (plan R18.4), test author to confirm.
- **Proposal:** the harness's section state hook "makes the daemon's capabilities read report a `fixtures/cards-*.json` state". The proposed binding follows `web/e2e/mgnb-card-blur.spec.ts`: the Playwright suite runs the real app on the Vite dev server and answers the capabilities read by `page.route` with the fixture converted to `@contract/media-workflows`. This adds no test hook to the daemon.
- **Alternative:** if a daemon-side hook is required, a test-build-only `MediaBootOptions.workflowCardsState`.


## media-generation/workflows · web-typescript (implementation, contract revision 18): found while building

### MGWF-R18-IMPL-SF-1: The shipped image to video default cannot "keep the video presets" without a graph change (MGWF-C-066.1, MGWF-C-066.9, MGWF-C-002, owner decision SF-1)

- **Test:** `turbollm/src/media/workflows/test/mgwf-native-size.test.ts`, "MGWF-C-066.9 MGWF-C-066.1 the shipped video defaults report native 512 × 512 and keep value:mgwf.preset.video with landscape as default". It fails for `image_to_video`: the read reports `presets: null`.
- **Why:** the bundled `default.image_to_video` graph maps no width or height (LoadImage, VAEEncode, RepeatLatentBatch; no size node). The contract gives presets only "when width and height are supported" (`WorkflowCapability.presets`, MGWF-C-061), so it had no presets before revision 18 either. "Keep" holds for text to video only. The same test file also asserts that the video defaults stay version 1, and MGWF-C-002 makes any graph change a new version.
- **Options:**
  1. Add a mapped scale node to the image to video graph (as image to image now has) and bump it to version 2. The video presets then apply. The test's "video defaults stay version 1" assertion must change.
  2. Report the manifest's stated presets even when width and height are unmapped. This breaks the contract rule above, and a preset the user picks could not be applied to the graph.
  3. Change the test to expect `presets: null` for image to video (native 512 × 512 only).
- **Built:** native 512 × 512 on both video entries, no graph or version change. Nothing for the presets question.

### MGWF-R18-IMPL-SF-2: MGWF-C-062.4 still expects 1024 × 1024 from the manifest-v1 text to image default (test conflict)

- **Test:** `turbollm/src/media/workflows/test/mgwf-submit-resolution.test.ts:77`, "MGWF-C-062.4 a text to image job with no size resolves to the default preset’s 1024 × 1024", vector `mgwf_size/sz-012`. It passed on `9c1add4c` and fails on this candidate with 512 × 512.
- **Why:** `fixtures/manifest-v1.json` now states native 512 × 512 and the SD 1.5 presets (square 512 default). The updated MGWF-C-060.1 test in `mgwf-capabilities-read.test.ts` requires that the same default report those presets. Its default size is then 512 × 512, so a job with no size resolves to 512 × 512 (as MGWF-C-066.6 says for the shipped default). Both tests cannot pass.
- **Ask:** the test author should move MGWF-C-062.4's expectation to 512 × 512, or point it at a fixture whose native size is 1024.

### MGWF-R18-IMPL-SF-3: Two layout assertions count the badge itself as containing the next element (flow:mgwf-card-content, golden:mgwf-section-layout)

- **Tests:**
  - `web/src/media/workflows/WorkflowsSection.cards.test.tsx` `expectHeaderThenBodyThenList` (line 123). Failing cases are "MGWF-C-074.5 … Check again is in the header right after the badge" and "MGWF-C-074.2 … while the text to video set downloads".
  - `web/e2e/mgwf-section-layout.spec.ts` `followsOrder`, which checks the `follows` relation in all 12 captures.
- **Why they cannot pass:** `Node.contains` returns true for the node itself.
  - The vitest filter `!badge.contains(element)` removes the badge from `order`. `order.indexOf(badge)` is then -1, so the check requires Check again to be the first test-ID element in the header, before the title. The golden's `follows` rule requires Check again after the badge, so no element order satisfies both.
  - In `followsOrder`, the filter `!element.contains(subject)` removes the subject (Check again) itself from `after`. The relation can then never read `follows`. Every capture reports "the subject comes before the reference".
- **Built:** DOM order title, badge, Check again (MGWF-C-074.5). Putting Check again first in the DOM and moving it visually with CSS would satisfy the vitest check, but reading order would no longer match what is seen (WCAG 1.3.2), so it was not done.
- **Ask:** use `element !== badge && !badge.contains(element)` in the first, and `element === subject || !element.contains(subject)` in the second.

### MGWF-R18-IMPL-SF-4: The golden's layout probe scrolls each element to the centre before measuring it (golden:mgwf-section-layout)

- **Test:** `web/e2e/mgwf-section-layout.spec.ts` `probe()` calls `element.scrollIntoView({ block: 'center' })`, then reads `getBoundingClientRect()`. The Settings page is taller than 900 px, so every probe scrolls. The boxes of two probes then come from different scroll positions.
  - `gap_equals` between cards measures nonsense: -51, -110, -203.
  - Each `above` header reads bottom 465.5, which is the viewport centre.
  - At 390 px, `fully_visible` reports every pair of titles, badges and buttons as overlapping, because each was moved to the same centre.
- **Evidence it is the probe, not the layout:** on this candidate the content checks, `same_text_style`, `same_button_style`, `at_end_of`, `centred_on`, `inside` and `no_horizontal_scroll` report nothing in any capture. Only the cross-element geometry fails.
- **Ask:** scroll once, or measure page-relative boxes (`rect.top + scrollY` of the scrolling container), before comparing two elements.

### MGWF-R18-IMPL-SF-5: No string for a failed capabilities read (SB-14)

- **Built per the owner's fix-now decision:** `mgwf.section.read_error` shows the failure as the section already shows every failed workflow call (`failureText`: the `mgwf.`/`mgen.` text of the error code when one exists, else the code). `mgwf.section.read_retry` reads `string:mgwf.download.retry`.
- **Visible consequence:** for `forward_unreachable` there is no key without a machine name, so the message is the code "forward_unreachable".
- **Ask:** a `string:mgwf.` key for this message (for example "The workflows could not be read." with the reason), or confirm `string:mgen.error.forward_unreachable` with the linked host's name.

## media-generation/workflows · web-typescript (implementation, target revision 13): after the owner clarify IMPL-SF-1..5

### MGWF-R13-IMPL-SF-1: common.md has no row for `mgwf.section.read_failed`, and the spec names no test IDs for the read failure (MGWF-C-060.3, SB-14, owner decision IMPL-SF-5)

- **Built:** `mgwf.section.read_failed` = "Could not reach the media host. Check the link and try again." in `web/src/media/workflows/mgwf-strings.ts`, shown in `mgwf.section.read_error` for every failed capabilities read, with Try again (`string:mgwf.download.retry`) in `mgwf.section.read_retry`. The text is the owner's, as quoted in `WorkflowsSection.cards.test.tsx`.
- **Missing from the spec:** the Strings table in `specs/media-generation/workflows/common.md` has no `mgwf.section.read_failed` row, and the spec does not name the test IDs `mgwf.section.read_error` and `mgwf.section.read_retry`. A strings check built from the table would flag the text as unmarked.
- **Ask:** add the row and the two test IDs to common.md.

### MGWF-R13-IMPL-SF-2: `fixtures/object-info.json` lacks RepeatLatentBatch and SaveAnimatedWEBP (MGWF-C-066.9, MGWF-C-010)

- **Found:** the shipped video graphs use `RepeatLatentBatch` (image to video) and `SaveAnimatedWEBP` (both video defaults), which are ComfyUI built-ins but are not in the test fixture listing. With the fixture alone the shipped image to video default reads `nodes_missing`; the new MGWF-C-066.9 portrait test adds both to the served listing itself (`listShippedVideoNodes`).
- **Ask:** add both node definitions to `fixtures/object-info.json` so every check on the shipped defaults sees a real ComfyUI's built-ins.

### MGWF-R13-IMPL-SF-3: the shipped manifest's `built_in_listing` is empty (MGWF-C-004.2)

- **Found:** `src/media/workflows/manifest/default-workflows.json` has `"built_in_listing": ""` (and `"comfyui_version": ""`), so MGWF-C-004.2 fails reading a directory (EISDIR) before it compares any node type. This is unchanged by this revision; the image to video default now also uses `ImageScale`, which the listing must contain.
- **Ask:** the release check's captured listing (and the ComfyUI version it comes from) are still owed with the decision record (SF-27).

## media-generation · web-typescript (planning, contract revision 48): model reload after a render and the backend section rows

Raised while writing the seam plan (`docs/dexter/media-generation-web-typescript-plan.md`, section 11). No code was written. Each item blocks only the code named in it.

### MGEN-R48-SF-1: gpu-guard-split vector gg-029 encodes the dropped reload that MGEN-C-036.4 forbids (MGEN-C-036.4, pr-005; GPGS-C-004.4, GPGS-C-005.6)

- **Conflict:** `specs/gpu-guard-split/validation/vectors/gpgs_guard.json` gg-029 says that when "the refusing holder releases before the refusal settles", the model stays suspended with `holders: []` and nothing loaded, and loads only at a later render's release. `mgen_pending_reload` pr-005 says the attempt starts again at once in exactly that case.
- **Effect:** building MGEN-C-036.4 makes `turbollm/src/engines/comfy-guard.characterisation.test.ts` (gpu-guard-split, phase reviewed) fail on gg-029. The implementer may not change that test.
- **Options:**
  - (a) Revise gg-029 to expect the reload (recommended: gg-029 is the manual-test bug, plan SB-4).
  - (b) Keep gg-029 and drop pr-005.

  Under (b), MGEN-C-036.4 cannot hold.

### MGEN-R48-SF-2: gpu-guard-split gg-033 and gg-034 say an engine no longer selected is only logged; MGEN pr-012 says it is a reported failure (MGEN-C-036.4, .6, .7; GPGS-C-005.3)

- **Conflict:** gg-033 expects the effect `log not reloading model-m: llama.cpp not selected` and no warning. gg-034 expects the same for a paused load, with its text cleared. pr-012 expects a failure with the reason "its engine is no longer the selected engine": the warn line, the failed-load state, the notice and the event.
- **Effect:** either suite fails, whichever is built.
- **Options:**
  - (a) Revise gg-033 and gg-034 to the failure.
  - (b) Treat a switched engine as the user's choice: no failure. pr-012 is then rewritten, and MGEN-C-036.4's "never stopped with neither" needs an exception.
- **Also undecided:** gg-034's case. A paused user load whose engine was switched is "the load the user asked for meanwhile" (MGEN-C-036), so it is a pending reload too.

### MGEN-R48-SF-3: Row layout at 390 px: MGEN-C-009.3 and MGEN-C-009.4 disagree

- **Conflict:** flow:mgen-settings-row-layout wants the shares-GPU checkbox at the row's right content edge at 1280 and 390 px (MGEN-C-009.3). It also wants the control placed as General > Theme places its own, at both widths (MGEN-C-009.4). The Theme row (`SettingsScreen.tsx:480`, `flex-col items-start … sm:flex-row sm:justify-between`) stacks its control under the text, at the left, below 640 px.
- **Options:**
  - (a) The shared row keeps the control at the end at every width, and the Theme row changes with it on phones (a visible change to General).
  - (b) The shares row stacks like Theme on phones, and MGEN-C-009.3's 390 px clause is dropped.
  - (c) The comparison of MGEN-C-009.4 runs at 1280 only.

### MGEN-R48-SF-4: Is dismiss per browser or for every client, and does it survive a page reload? (MGEN-C-036.7, pr-009)

- **Open:** "the notice stays until the model is running or the user activates dismiss". flow:mgen-reload-failure-notice dismisses in one browser and does not say what the other browser shows, or what a page reload shows.
- **Options:**
  - (a) Per browser, in memory: the other browser and a reload show it again until the model runs.
  - (b) Daemon-wide: a dismiss route clears the reported failure for every client, and the existing failed-load state stays (pr-009).
  
  Under (b), the route needs `models:load`, and a credential that dismisses hides the notice from the owner.

### MGEN-R48-SF-5: What "load again" loads after the engine was switched during the render (pr-012, MGEN-C-036.8)

- **Open:** "loads the same model with the same load options". When the failure is that M's engine is no longer selected, the recorded options name the old engine.
- **Options:**
  - (a) Load on the recorded engine (against the user's engine selection).
  - (b) Load M on the selected engine with that engine's profile, as the Engines Restart does (`restartEngine`). Those are then not "the same load options".
  - (c) Offer no load again for this reason.

### MGEN-R48-SF-6: The outcome of a reload that meets another start (`BusyError`) or the daemon stopping (MGEN-C-116)

- **Open:** MGEN-C-116 allows three outcomes, and everything not refused is failed. Two cases are unclear.
  - **`BusyError`:** today a start that finds another model starting throws `BusyError` (`manager.ts:501-504`). That other start is a user's or the gateway's load, which MGEN-C-116 says replaces the record. Reporting it as failed shows a notice and the failed-load state while the user's model loads.
  - **Daemon stopping:** a reload stopped because the daemon is stopping (`comfy-guard-reload.ts:225`, gpgs gg-041) would write the failed-load state and send a notice during shutdown.
- **Options:**
  - (a) `BusyError` counts as "replaced by the user's load" (record removed, nothing reported), and shutdown counts as neither, only a log line.
  - (b) Both are failures as MGEN-C-116 reads literally.

### MGEN-R48-SF-7: Who sees the notice when a credential may load models but may not read the status (MGEN-C-036.7 assumption)

- **Open:** the assumption shows the notice "to every client whose credential may load models". `/api/v1/status` and the invalidations need `config:read` (`auth.ts:819, 822`). The event channel admits `config:read` or `media:generate` only. A remote grant of `models:load` without `config:read` can load models but receives neither the status field nor the event.
- **Options:**
  - (a) Also admit `models:load` to the event channel, for the reload events only.
  - (b) The notice needs `config:read` too: reword the assumption.

## media-generation and gpu-guard-split · web-typescript (implementation, contract revisions 48 and 10): conflicts found while building the reload

### MGEN-R48-IMPL-SF-1: a start rejected for a reason other than its engine is only logged (GPGS-C-005.10, gg-042; MGEN-C-116)

- **Conflict:** MGEN-C-116 says every error that is not a refusal is a reported failure: a log line, the failed-load state, the status field and the event. gpu-guard-split vector gg-042 runs on both builds. It expects a start rejected with `spawn failed: no free port` to write one warn line and report nothing.
- **Built:** the GPGS reading. A start that throws anything other than "engine gone" or "no longer selected" writes `[comfy-guard] <model>: reload after ComfyUI failed: <reason>` as a warning and reports nothing. Two cases are reported: a start whose engine exits (the failed-load state), and an engine that is gone or no longer selected.
- **Ask:** say which rule applies to a start that throws before the engine runs (no free port, a preflight error).

### MGEN-R48-IMPL-SF-2: SF-6 (a stop reports nothing) and the guard's "the daemon is stopping" warning (GPGS-C-002.6 / GPGS-C-005.9 / GPGS-C-010.9) — resolved; one parent test update owed

- **Resolved (coordinator, from the approved checks):** not a conflict. SF-6 says a reload stopped by the daemon's shutdown reports no outcome and no notice. gpu-guard-split's approved checks keep the guard's existing warning: `specs/gpu-guard-split/validation/checks.md` line 38 (GPGS-C-010.9: the existing check that throws "the daemon is stopping" logs the existing warning of GPGS-C-005.9 without naming the model, and the check accepts it) and line 143 (`warningsContaining: {"the daemon is stopping": 1}`), plus vectors gg-041 and gg-072 (`warn reload failed: the daemon is stopping`).
- **Built:** a start the stop cut short writes `[comfy-guard] reload after ComfyUI failed: the daemon is stopping` as a warning, names no model, and reports nothing: no outcome line, no failed-load state, no reload failure record, no notice (`comfy-guard-reload.ts` `thrownEnd`, `STOPPING_WARNING` in `comfy-guard-reload-attempt.ts`). An attempt a new render had already refused before the stop writes no warning (gg-073). A release that arrives after the stop writes the same warning, as before (gg-041, gg-072).
- **Test update owed (test author):** `turbollm/src/media/test/gpu-reload-pending.test.ts:372` (MGEN-C-036.5 SF-6) asserts that no `[comfy-guard]` line at all follows the announce, so it now fails on exactly this one warning. Per the resolution it should forbid outcome lines (lines naming the model: `reloaded <model>`, `<model>: reload after ComfyUI failed`, `reload of <model> refused`) and accept the stopping warning, which names no model.

### MGEN-R48-IMPL-SF-3: an engine gone during the render is a reported failure (GPGS-C-010.7), but two engine swap tests expect no failure

- **Conflict:** GPGS-C-010.7 and MGEN-C-116 cover an engine that is removed during the render, or moved to a binary that does not exist. Both put it in the failed-load state with the engine gone text. The two engine swap tests "an engine purged during a render" and "an engine moved to a binary that is missing during a render" assert `state: 'stopped'` and `err: null` afterwards.
- **Built:** GPGS-C-010.7. The two swap tests fail on the state: they get `error` with the engine gone text.
- **Ask:** update the two swap tests to expect the failed-load state.

### MGEN-R48-IMPL-SF-4: the judge for ERRS-C-001.11 forbids the model name in every log line, including the reload announce (ERRS-C-001.11; MGEN-C-036.5, .6)

- **Conflict:** ERRS-C-001.11 says no restore skip line names the model. The `errs_warn_lines` judge in the error-surfacing restore tests uses `forbidden: [errs-model-7c1a]`, and it checks every captured line, not only the skip lines. MGEN-C-036.5 and .6 need the announce line and the outcome line to name the model. The parent never-dropped test pairs those two lines by the model name.
- **Built:** the announce `[comfy-guard] ComfyUI released the GPU — reloading <model>.` and one outcome line that names the model. The skip lines do not name it. Cases ro-002, ro-003, ro-006, ro-013, ro-014 and ro-015 fail on `leak`, and every leak comes from the announce or outcome line.
- **Ask:** either limit `forbidden` for ERRS-C-001.11 to that check's own lines (those containing every `names` entry), or say the announce must not name the model, which means MGEN-C-036.5 must change.

### MGEN-R48-IMPL-SF-5: the event's load options carry only the context size

- **Open:** MGEN-C-116 says the failure is sent with the model's "load options". The recorded start options include absolute paths: the engine binary, the model file, and files named in `extraArgs`, such as a projector. The event reaches remote credentials that hold `models:load`.
- **Built:** `options: { ctx }`, the context size the model was loaded with. The full options stay on the daemon, and load again uses them.
- **Ask:** name the load options the event should carry.

### MGEN-R48-IMPL-SF-6: MGEN-C-035.4's held run reads the engine state Stopped while the render holds the GPU, which MGEN-C-036 forbids

- **Conflict:** `src/media/test/gpu-start-paths.test.ts` ("MGEN-C-035.4 a same-engine restart that fails, with no hold or after being held…", line 113) loads M, starts a render, asks for a restart that is held, and then asserts the engine status reads `stopped` while the render runs. Since revision 48, MGEN-C-036 and MGEN-C-116 say that while a reload is pending (from the render's unload of M) the engine state the status reports "never reads Stopped": it reads `reload_pending`. The MGEN-C-035.4 scenario itself asks only for the failed-load state after each run and no success; it does not ask for `stopped` during the hold.
- **Built:** MGEN-C-036. The test fails at line 113 with `reload_pending` (it passed on 398496a9, before the pending reload existed). Its other assertions are not reached in the held run.
- **Ask:** update the held run's intermediate assertion to `reload_pending` (or drop it), as MGEN-C-036.3 reads it.

### MGEN-R48-IMPL-SF-7: at 390 px the nsfw-blur row keeps its checkbox at the row's end while the General and shares-GPU rows stack it under the text (MGEN-C-009, MGNB-C-002)

- **Seen:** QA at e8b635b6 (`settings-390-light.png`). At 390 px the General Theme row and the shares-GPU row (both `SETTING_ROW_CLASS` in `turbollm/web/src/components/SettingRow.tsx`: a column below 640 px) put the control under the text, as the owner's SF-3 decided. The "Blur NSFW results" row (`turbollm/web/src/media/nsfw/BlurSetting.tsx:30`) is a `label` with `flex items-center justify-between` at every width, so its checkbox stays at the right end, and its help sits outside the row, not as the row's description.
- **Not changed here:** MGEN-C-009 says "Rows other features add to this category (media-generation/nsfw-blur's blur setting) are theirs and are not changed here", so the parent target leaves it.
- **Ask:** should media-generation/nsfw-blur adopt the General row layout (title, description, control: `SettingRow`) for its blur row, as a new MGNB criterion with a layout check? Option A: yes, the category reads as one list at every width; the switch's accessible description becomes the help text. Option B: keep it; the category mixes two row layouts on narrow screens.

## media-generation · web-typescript (implementation, contract revision 48): the owner's render-time clarify

### MGEN-R48-CLR-SF-1: the engine chip's reload pending label is now "Paused for media", but common.md still says "Unloaded for media generation" (MGEN-C-036.9, MGEN-C-083.1)

- **Clarify:** "the reload pending label fits on one line in the 1440 sidebar, shortened to Paused for media if needed."
- **Why it was needed:** at 1440 px the rail is `xl:w-48` (192 px) with `xl:px-3`, and the chip's block has `xl:pl-3`. The pill's padding, border, dot and gap take 32 px, which leaves about 124 px for the text at 12 px. "Unloaded for media generation" is about 170 px wide. Even with no block padding and a smaller pill it does not fit, and the e2e also requires the pill to end inside the rail. Making the rail wider would change every screen's layout, which the clarify did not ask for. `mgen-engine-chip-layout.spec.ts` failed with "wraps onto 2 lines" and passes with the short label.
- **Built:** `mgen.engine.reload_pending` = "Paused for media" in `turbollm/web/src/media/mgen-strings.ts`.
- **Ask:** change the row in `specs/media-generation/common.md` (line 122) to "Paused for media". Until then, two web tests that read their expected text from common.md fail: `src/media/ReloadNotice.test.tsx` "MGEN-C-036.9 the shell engine state reads the reload pending label…" and `src/media/mgen-strings.test.tsx` "MGEN-C-083.1 every visible text…" (catalogue text of mgen.engine.reload_pending).

### MGEN-R48-CLR-SF-2: `mgen.composer.reload_pending` is not in common.md's Strings table

- **Built:** the key, with the clarified text "While the image renders the chat model is unloaded. It loads again when the render ends.", is in `mgen-strings.ts`. The chat composer shows it as its placeholder while the engine reads `reload_pending` with a `pendingReload` and no chat model is loaded.
- **Ask:** add the row `string:mgen.composer.reload_pending` to common.md's Strings table and add a criterion for it, so the string tests check it the same way as the other keys.

### MGEN-R48-CLR-SF-3: "Send disabled" applies to plain chat text; a forced /image or /video still sends (MGCH-C-055.1, SF-22)

- **Conflict to note:** the clarify says the composer shows the message "with Send disabled". Approved MGCH-C-055.1 (owner SF-22) says that while the model is swapped out, Send stays usable for a forced `/image a fox`.
- **Built:** both. The ready rule (`ChatScreen.tsx`, `ready` and the Send button's `!ready && !commands.forcedCommand(...)`) is unchanged. Plain text cannot be sent: Send is disabled, and Enter shows "Load a model first." and sends nothing. A typed `/image …` or `/video …` still enables Send. Also unchanged is MGCH-C-050's case: while the queue phase is `reloading` and the status names the model (`useMediaAccess().swappedOut`), the composer takes plain messages, and the daemon holds them until the model is loaded.
- **Ask:** confirm. If Send should also be disabled for a forced command during the render, MGCH-C-055.1 must change.

### MGEN-R48-CLR-SF-4 (suspected bug, not fixed): nodes ComfyUI answers from its cache are never counted, so a re-run's percent stays low until the job ends (MGEN-C-105, MGEN-C-040.2)

- **Location:** `turbollm/src/media/backend/comfyui/comfyui-backend.ts`, `hear()` and `progress()`. `nodesTotal` is every node of the graph (line 120). `nodesDone` counts only nodes that got an `executing` message. The `execution_cached` message, which lists the nodes ComfyUI did not run again, is ignored.
- **What happens:** on a second render of the same workflow with only the seed changed, ComfyUI caches the loaders and text encoders and sends no `executing` for them. With the rev 48 unit count (7 nodes, 4 of them cached, 20 steps), the last sampling step reads 20 / 26, about 77%, instead of about 92%. The bar then jumps to 100 when the job ends. Before rev 48 the same gap existed: the old formula topped out near 71%.
- **Reproduce:** run a default text to image job twice against a real ComfyUI, with the same prompt and a new seed. Read `mgen.job` percent at the last step of the second job.
- **Severity:** low. The percent is cosmetic, but the bar on repeat renders, which are the common case, stops well short of the end.
- **Ask:** fix now (count `execution_cached` nodes as done), fix later, or intended.

### MGEN-R48-CLR-SF-5 (open): a workflow with more than one sampler holds the bar during most of the later sampler (MGEN-C-105)

- **Open:** a sampler's step count is known only once its first `progress` arrives. The rev 48 rule counts the running sampler as its steps, and every other node, earlier samplers included, as one unit. When a second sampler starts, the unit total grows. Because the sent percent never decreases (`clampPercent`), the bar holds where the first sampler left it until the second sampler's steps catch up: for 9 nodes with two 20 step samplers, it holds at about 86% for the first 15 of the second sampler's 20 steps. All four shipped default workflows have one `KSampler`, so only imported workflows with several samplers (two pass video, hires fix) are affected.
- **Options:** (A) keep this. (B) the backend reads each sampler's `steps` input from the graph when the job is accepted, so every step of every sampler is counted from the start. This is exact for `KSampler`, and it is a guess for custom samplers whose steps come from another node. (C) count earlier samplers' steps as done units, which shortens the hold but does not remove it.
- **Built:** A. It is the plain reading of the clarify. No code was written for B or C.

## media-generation · web-typescript (implementation, contract revision 48): the freeing stage's model and the chip before the first step

### MGEN-R48-FIX-SF-1: what the header chip shows between "rendering" starting and the first reported step (MGEN-C-080.3)

- **Brief:** show the previous stage text or a stage text without counts, using only existing approved strings, then "Rendering, step N of M" once a step is known.
- **Why not the previous stage:** the previous stage is "Freeing the GPU (unloading {model})". The test (`Shell.media-status-freeing.test.tsx`) requires the chip to leave that text when the job reports `rendering`, and keeping it would also be wrong once the GPU is free.
- **Built:** while the running stage is `rendering` and the job has not reported both a step and a total, the chip (and its accessible name, and the status panel's "Now: …" line, which share `StatusWords.stage` in `turbollm/web/src/media/mgen-status-text.ts`) shows `string:mgen.status.comfyui_rendering` ("ComfyUI rendering"), an approved string with no placeholders. Once the job reports a step it shows `string:mgen.stage.rendering` with the numbers. The percent next to it is unchanged (the job's percent, whole and rounded down).
- **Ask:** confirm "ComfyUI rendering" for this window, or name another approved text. The same string is also what the chip shows during a gate-only hold (MGEN-C-080), so the two read the same.
- **Not changed:** the chat card (`card-view.ts`) still fills `job.step ?? 0`, so it can read "Rendering, step 0 of 0" in the same window (RP-16); it belongs to the chat card feature.

### MGEN-R48-FIX-SF-2: the running job's `model` is set only while the job is freeing the GPU (MGEN-C-030.6, MGEN-C-041)

- **Built:** the job event, the job snapshot (status read and subscriber snapshot), the queue snapshot's `running` and the status's `running` carry `model`: the chat model's name while the job's state is `freeing_gpu`, and null in every other state (the field is always present). The status's top-level `model` is unchanged (the model being reloaded, while the phase is reloading). A job that runs while the gate node already holds the GPU never enters `freeing_gpu`, so its `model` stays null.
- **Ask:** add `model` to the job event and snapshot shape in common.md (MGEN-C-041, MGEN-C-105) if it should be part of the contract other targets build to.
## media-generation/chat · web-typescript (implementation contract revision 20, planning)

Raised while planning the revision 20 criteria (docs/dexter/media-generation-chat-web-typescript-plan.md, section 5). Nothing below is built.

### MGCH-R20-SF-1: Details media records name their type `type`, the parent's media read names it `media_type` (MGCH-C-038.3, MGCH-C-038.4, MGCH-C-094)

- **Status:** Open. Blocks the media half of the Details answer and of the client's shape check.
- **The conflict:** contract:mgch-details-shape requires the answer's `media` to equal the parent's media read (`media_i`, `GET /api/v1/media/:id`) and requires each received body, fed to `tools/reference/mgch_details_answer.py`, to give `shows`. The reference refuses a media record without `type` (`records_of`), and vectors `mgch_details_answer/da-001`, `da-002`, `da-011` use `type`. The parent's media read answers `media_type` and no `type` (`turbollm/src/media/http/media-views.ts` `mediaView`). Both observations cannot hold.
- **Options:** (1) the Details answer carries the parent's view unchanged, and the reference and vectors read `media_type` (no daemon change beyond the route; spec change in chat validation). (2) The route adds `type` beside the parent's fields; then `media` is not equal to the media read field for field, so the check's equality becomes "every field of the media read, plus `type`". (3) The parent's media view gains `type` (parent-owned, another branch; every media read changes).

### MGCH-R20-SF-2: A call awaiting approval after an earlier call of the same reply expired cannot happen (MGCH-C-090, MGCH-C-091, vector `mgch_unrun_call/uc-008`)

- **Status:** Open. Does not block building; decides one vector and one reading.
- **The conflict:** the reply's approval wait is shared by its calls (`turbollm/src/tools/execute-with-approval.ts` `ApprovalWaitBudget`): once it has run out, every later Ask call of the reply is answered at once with the no-answer result and never shows the bar. `uc-008` (flow:mgch-turn-end-awaiting-approval, "Concurrent") has `generate_image` expire and then `generate_video` pending at Stop in the same reply.
- **Options:** (1) keep the shared wait; `uc-008`'s second call is answered at once and stored `expired`, and the plan reads "its approval wait runs out" (MGCH-C-090) as the reply's wait, so a call answered at once after it is `expired`. (2) The generate tools get a wait of their own per call (changes the existing approval flow for them, and the model can again hold the chat through repeated waits, which MGCH-C-092 limits per tool only).

### MGCH-R20-SF-3: What the model receives for a call to a generate tool withheld for the rest of the turn (MGCH-C-092)

- **Status:** Open. Blocks only that branch.
- **The question:** a withheld tool is not offered, but a model can still name it (small models do). The spec says no further approval request appears; it does not say what the call is answered with or how its row reads.
- **Options:** (1) answer at once with the result of the earlier not-run call (no-answer or denied) and store the row with the same not-run state; (2) answer as a tool the turn does not offer (`Error: unknown tool "generate_image"`, as an unlisted tool is answered today) with an error row; (3) a new model-facing text saying the user did not run it earlier in this turn.

### MGCH-R20-SF-4: The "visible top" of a text reply in measure:mgch-reply-spacing (MGCH-C-093.5)

- **Status:** Open. Blocks the exact card offset.
- **The question:** the check compares the gap above a card's visible box with the gap above the text reply's "visible box, the painted extent of the element (border or first painted content)". For text, the element's box and the first line's ink differ by the half-leading and the glyph's internal space (about 5 to 8 px at 15 px type with line height 1.7).
- **Options:** (1) the `chat.reply.text` element's box (the card then has no top margin when it leads the reply); (2) the first line's ink box (the card is offset by the measured difference, which changes with font and zoom).

### MGCH-R20-SF-5: Which renders MGCH-C-112's image rule covers

- **Status:** Open. Does not block chat replies.
- **The question:** MGCH-C-112 applies the rule in "the shared reply renderer". That component (`Markdown` in `turbollm/web/src/screens/chat/MessageBubble.tsx`) also renders folder file previews (`folder-files/FilePreview.tsx`), routine run results (`RoutineEditPage.tsx`) and Code transcripts (`CodeTranscript.tsx`). A folder's README with `![diagram](docs/diagram.png)` shows a broken image today and would show its alt text.
- **Options:** (1) every use of `Markdown` (one rule, the plan's default); (2) chat and Code replies only, through a prop.

### MGCH-R20-SF-6: How the "error" run of flow:mgch-turn-end-awaiting-approval ends the turn (MGCH-C-091, vector `uc-007`)

- **Status:** Open. Test seam question.
- **The question:** while a call awaits approval the turn has no engine request in flight (`turbollm/src/chat/generation-core.ts` waits in `executeToolCallWithApproval` between rounds), so the harness cannot make "the engine end the reply with an error while the bar is shown". The only ways a turn ends during the wait are its abort controller (Stop, deleting the chat, an engine stop) or the process ending.
- **Options:** (1) the run stands for an engine stop (the engine's kill switch aborting live turns) and observes the same `stopped` state; (2) the harness makes the sink throw; (3) drop the run, as Stop and restart already cover the turn ending during the wait.

## media-generation/chat · web-typescript (implementation, contract revision 20)

Raised while building on `fix/media-chat-web-typescript` (tests at `609e81ef`). The owner's clarify answers SF-1 to SF-6, SB-8 and SB-9 are built as decided; the items below are what building met.

### MGCH-R20-IMPL-1: CHEF-C-070.2 pins the old flat Details answer (conflicts with MGCH-C-038.3)

- **Status:** Open. One existing test fails by design.
- **The conflict:** `turbollm/src/chat/test/chef-workflow-details.characterisation.test.ts:35` reads `body.workflow_name` and `body.workflow_version` from the flat Details answer. MGCH-C-038.3 (and SF-1) makes the answer `{job, media}`, so the same facts are now at `job.workflow.name` and `job.workflow.version`, and the test reads `undefined`. It passes at `609e81ef` and fails on the candidate. The CHEF-C-070.3 failures in the same run are git-ancestry checks that fail at `609e81ef` too.
- **Options:** (1) the chat-engine-fixes owner updates the characterisation test to read `job.workflow` (the facts it pins are unchanged); (2) keep a flat copy of the fields in the answer (MGCH-C-038.3 forbids anything but `job` and `media`).

### MGCH-R20-IMPL-2: the request key format is pinned, so SB-9 adds a position only when the call ID repeats

- **Status:** Open. Built as described; confirm or change.
- **The conflict:** `turbollm/src/chat/media/test/tool-lifecycle.test.ts:36` pins `request_key` to `chat:<chat>:<reply>:<callId>`. SB-9 says the key includes the message and the call position.
- **Built:** the key keeps `chat:<chat>:<reply>:<callId>` for a call ID used once in the reply; an empty ID, or an ID already submitted in the reply, gets `#<n>` (its position among the reply's generate calls) appended, so two calls never share a job (`turbollm/src/chat/media/generate-tools.ts`, `callKey`). Part IDs follow the same key.
- **Options:** (1) keep this; (2) always append the position and update the lifecycle test's expected key.

### MGCH-R20-IMPL-3: the not-run hooks are a separate port, not members of `TurnTool` (plan R2)

- **Status:** Informational.
- **Why:** `turbollm/src/tools/turn-tool.test.ts:36` pins `TurnTool`'s members to `definition`, `name`, `run`. The not-run hooks (`withheldResult`, `awaitingApproval`, `notRun`) are in `NotRunTurnTool` (`turbollm/src/tools/not-run-tool.ts`), which extends `TurnTool`; the executor checks for it with `showsNotRun`. Other tools keep their existing frames unchanged.

### MGCH-R20-IMPL-4: the stored not-run fields extend `ToolCallRecord` and are not added to it

- **Status:** Informational.
- **Why:** `turbollm/src/ext/dto.test.ts:16` builds a `Required<ToolCallRecord>` and maps every field to the External Chat API. Adding `notRun` and `awaitingApproval` to `ToolCallRecord` would put them on that API. They are on `GatedToolCallRecord` in `turbollm/src/chat/db.ts`, which the chat turn stores; the External API DTO is unchanged. This also means plan R3 (one `ToolCallRecord` declaration, MGCH-R20-RP-1) was not done here.

### MGCH-R20-IMPL-5: how a video's length and its items' durations read in Details (MGCH-C-038.4)

- **Status:** Open. Presentation choice.
- **Built:** one Length row: the job's `length_s` in the locale's number format, then each media item's `duration_s` in parentheses with at most two fraction digits, for example `4 (4.04)`. With no `length_s` only the durations show.
- **Options:** keep this, or name a format (separate Duration row per item, seconds unit text).

### MGCH-R20-IMPL-6: Details reads media from this daemon only

- **Status:** Open. Does not block.
- **Built:** the `media` records of a Details answer come from this daemon's media store (the live item, or its deleted view). An item a forwarding device holds only on its host is not read again from the host for Details. SF-1 says the records equal "the parent media read"; on a forwarding device that read goes to the host.
- **Question:** should a forwarding device's Details read media records from the host?

### MGCH-R20-IMPL-7: the result frame reaches over the card's padding to meet the column bound (MGCH-C-093.1, MGCH-C-093.3)

- **Status:** Open. Design choice to confirm.
- **The conflict:** measure:mgch-result-frame takes the column as the assistant message's content width. The card's 12 px padding and 1 px border make its content box 26 px narrower, so a frame inside it cannot reach the reference width (it measured 678 px against 704 px at 1440 and 332 px against 358 px at 390).
- **Built:** a frame wider than the card's content box reaches out over the card's padding and border, evenly on both sides, up to the card's outer edges (`turbollm/web/src/media/chat/GenerationResult.tsx`, `frameStyle`; `MGCH_CARD_INSET_PX` in `result-frame.ts`). A wide image therefore spans the card edge to edge. A frame that fits, such as a portrait result at the height bound, stays inside the padding.
- **Options:** (1) keep edge-to-edge media in the card; (2) the check measures the card's content box as the column; (3) the card loses its side padding.

### MGCH-R20-IMPL-8: the engine-error end of a waiting turn is reachable only through the test hook

- **Status:** Informational, per SF-6.
- **Built:** `turbollm/src/chat/turn-test-hooks.ts` (`endTurnWithEngineError`) aborts the waiting turn with an `EngineStreamError`. `generation-core.ts` treats an abort whose reason is that error as an engine failure, not a Stop. No production path aborts a turn with that reason today, so the branch exists for the hook's run of flow:mgch-turn-end-awaiting-approval.

### MGCH-R20-IMPL-9: a leading command in a send with output `image` or `video` (MGCH-C-010.1 web composer body, MGCH-C-020)

- **Status:** Open. Spec wording to update; the built behaviour follows the coordinator's brief and the existing MGCH-C-020 text.
- **The gap:** MGCH-C-103 strips a leading `/image ` or `/video ` only with output `auto`, and MGCH-C-020 says output `image` or `video` uses "the message text as prompt". The web composer posts the typed text with the command and `output: 'image'`, so on 49eab8c1 the job prompt was `/image a red fox`.
- **Built (`turbollm/src/chat/media/domain/send-route.ts`, `explicitOutputPrompt`):** with output `image` or `video`, a leading command naming that same output (as `leadingCommand` reads it) is not part of the prompt: `/image a red fox` with output `image` gives prompt `a red fox`; `/image` alone with output `image` is refused with `invalid_input` on `prompt`, as `/image` alone is with `auto` (MGCH-C-011.2). The stored user message still reads as typed (MGCH-C-010.3).
- **Mismatched case:** a leading command naming the other output (`/video waves` with output `image`) is kept as text: the explicit output decides the kind and the whole trimmed text is the prompt, as MGCH-C-020 reads today. No client sends this (the web composer derives `output` from the command). Options: (1) keep the text as is (built); (2) strip any leading command and keep the explicit output; (3) refuse with `invalid_input` on `output`.
- **Proposed spec change:** MGCH-C-103: "With output `image` or `video`, a leading command naming the same output is not part of the prompt." and a vector in `mgch_send_route` for `/image a red fox` with output `image` and for the mismatched case.

### MGCH-R20-IMPL-10: what a card shows between the change to rendering and the first step (MGCH-C-030.2, MGCH-C-071.3, MGCH-C-109)

- **Status:** Open. Spec wording to confirm; the built behaviour follows the coordinator's brief.
- **The gap:** the parent sends the change to `rendering` before the backend reports a step (`turbollm/src/media/queue/job-book.ts`), so that snapshot carries no step and total. The only approved rendering text, `string:mgen.stage.rendering`, names both. On 4ad434a5 the card turned the missing numbers into 0 and showed and announced "Rendering, step 0 of 0", the live region keeping it for the whole render.
- **Built (`turbollm/web/src/media/chat/card-view.ts` `keepsEarlierStage`, `GenerationCard.tsx` `useShownStage`, `useAnnounced`):** no approved string without counts exists, so a rendering snapshot without step and total has no stage text of its own. The card keeps the stage line it showed before (for example `string:mgen.stage.starting_backend`) until the first step arrives, then shows `string:mgen.stage.rendering` with that step and total. The live region announces the rendering stage once, at that first step, with the first step's text. A card opened on a rendering job that has not reported a step yet (nothing shown before) shows no stage line until the step arrives; the title, percent and Cancel are unchanged.
- **Options:** (1) keep this; (2) add a string such as `mgen.stage.rendering_started` ("Rendering") to the parent's strings, shown and announced at the stage change, then the counted text from the first step on (the announcement stays one per stage).

### MGCH-R20-IMPL-11: Enter on a command typed in full, and the suggestion list after the needs-prompt notice (MGCH-C-011.2)

- **Status:** Informational.
- **Built (`turbollm/web/src/media/chat/useComposerCommands.ts`, `listKeyOf`, `isTypedInFull`):** while the `/` list is open, Enter on the highlighted `/image` or `/video` entry when the composer already holds exactly that command is the composer's, not the list's: the message goes to the send check, which shows `string:mgch.command.needs_prompt` and sends nothing. Enter on a partial token (`/ima`) still chooses the entry and inserts `/image `. Tab, the arrows and Escape are unchanged.
- **Also built (owner-reported, no criterion):** while the needs-prompt or one-image notice shows for the composer's text, the suggestion list is closed, so it no longer stays open over the reply; editing the text clears the notice and the list follows the text again.
## media-generation/gallery · web-typescript (implementation contract revision 26, planning)

Raised while planning the revision 26 criteria (docs/dexter/media-generation-gallery-web-typescript-plan.md, section 7). Nothing below is built.

### MGGL-R26-SF-1: What Media does after a file is picked from its Import (MGGL-W-005.3, MGGL-W-005.4)

- **Status:** Open. Blocks the import wiring in the Media screen; nothing else waits on it.
- **The gap:** MGGL-W-005 gives Media's toolbar the same controls as Chat's, Import included. MGGL-W-005.4 says choosing Import "opens the existing import picker". Today Media has no Import: `WorkspaceTwoColumnShell` never passes `onImport`, and `ConversationSidebar.tsx:615` hides the button without it. In Chat, a finished import opens the new chat (`ChatScreen` `handleSelect`). Its progress, the skipped-files line (`mggl.import.result`), the refusal dialog on a forwarding device and the model-mismatch banner all live in ChatScreen's state. The spec does not say what Media shows during and after an import.
- **Options:**
  1. Media runs the import itself, shows its progress, result line and refusal dialog on the Media screen, and opens the new chat when it succeeds with nothing to report. A skipped-files result then stays on Media with the chat one click away.
  2. Media runs the upload and, on success, opens the new chat, handing the result (skipped count, model mismatch) to the chat screen through the route's state, so the same lines appear there as after an import from Chat. A refusal dialog stays on Media.
  3. Media's Import first switches to Chat and opens the picker there. Not possible: a file chooser needs the user's gesture, which a navigation loses.
- **Recommendation:** option 2, which behaves as Chat's Import does.

### MGGL-R26-SF-2: Which string names the tile menu button (MGGL-C-065.5, MGGL-C-061.1, MGGL-C-109)

- **Status:** Open. Blocks only the button's accessible name; the rest of MGGL-C-065 can be built.
- **The gap:** MGGL-C-065.5 needs the menu button labelled, and a11y:mggl-tile-menu needs "a non-empty accessible name that names the action". The Strings table has no key for it. Today the button is `aria-hidden` and has no name. Every gallery text must come from a `mggl.` or `mgen.` key (MGGL-C-061.1).
- **Options:** (1) reuse `string:mggl.sidebar.more` ("More actions"), so each tile's button reads "More actions" and the tile's own label gives the context; (2) a new key such as `string:mggl.tile.menu` ("Actions for this {type}"), filled with the type word; (3) a new key that names the item ("Actions for {label}"), which repeats the long tile label on every button.
- **Recommendation:** option 1 or 2.

### MGGL-R26-SF-3: The visible text of the items in the More actions menu (MGGL-W-005.4)

- **Status:** Open, low stakes. Does not block the layout.
- **The gap:** in the toolbar, New chat, New folder and Import are icon buttons whose only text is an English `title` ("New chat (Ctrl+N)", "New folder", "Import chat (.turbollm-chat.json or OpenAI JSON)"), not string keys. Once they move into `string:mggl.sidebar.more`, each needs visible item text. The spec names only the menu's own key.
- **Options:** (1) the items show the existing `title` texts unchanged (the chat list is not a gallery surface under MGGL-C-061.1); (2) new `mggl.sidebar.*` keys for the three items.
- **Recommendation:** option 1, with the long Import title shortened to "Import chat" in the menu and the file kinds kept in the tooltip.

### MGGL-R26-SF-4: The shape of the tile's picture area (MGGL-C-065, MGGL-C-111)

- **Status:** Open, low stakes. Does not block; every shape passes the checks.
- **The gap:** the Assumption fixes "one shape across the grid" but not which shape. Today's tile is 200 px tall in columns of at least 180 px, close to square, with the caption over the picture.
- **Options:** (1) a square picture area with the caption strip below it, so a tile is a little taller than wide; (2) a 4:3 picture area, which wastes less space on landscape images and more on portrait ones; (3) keep the tile 200 px tall overall, so the picture area is shorter than wide.
- **Recommendation:** option 1. A square gives every aspect ratio the same worst-case side bars.

### MGGL-R26-SF-5: checks.md's revision 24 feasibility note on the list toolbar is inaccurate (informational)

- **Status:** Informational.
- **The note:** "Media renders the same sidebar through `components/WorkspaceTwoColumnShell.tsx` … so the two toolbars already hold the same controls" (`validation/checks.md:45`).
- **The code:** Media's toolbar has no Import, because the shell does not pass `onImport` (see MGGL-R26-SF-1). flow:mggl-web-list-toolbar's "every toolbar control present in Chat is present in Media" fails on the shipped build for that reason, as well as for the field width the note does name.

## media-generation/gallery · web-typescript (implementation, contract revision 26)

Raised while building revision 26 against the test author's tests at `49540282`. Six Vitest tests still fail. The
entries below explain why the product was not bent to them.

### MGGL-R26-IMPL-1: gallery-viewer.test.tsx expects the chat title in the origin row (MGGL-C-006.1, MGGL-C-066.4)

- **Test:** `web/src/media/gallery/gallery-viewer.test.tsx:64` has `expect(field(viewer, 'origin')).toContain('Trip ideas')` for an item made in a chat.
- **Spec:** MGGL-C-066 puts the chat title on the `string:mggl.viewer.chat` row (`mggl.viewer.chat`). The origin row `string:mggl.viewer.origin` appears only for an item with no chat, in place of the chat row (MGGL-C-066.4). `gallery-viewer-rows.test.tsx` checks it that way.
- **Built:** the chat row. The plan's section 6 list of tests to update missed this one.
- **Asked:** update the test to read `mggl.viewer.chat`.

### MGGL-R26-IMPL-2: gallery-a11y C-060.1 and gallery-tile-menu C-065.5 disagree on Tab from a tile

- **Test:** `gallery-a11y.test.tsx:47` expects the next Tab from the focused tile to leave every tile. `gallery-tile-menu.test.tsx` (MGGL-C-065.5, "reachable by keyboard from its tile") expects Tab from the tile to reach that tile's menu button.
- **Built:** the tab-stop tile's menu button is in the tab order (`tabIndex` 0), the others' are not. MGGL-C-065.5 passes and C-060.1's last step fails.
- **Asked:** C-060.1's step should expect the menu button of the same tile, or leave the tile only after it.

### MGGL-R26-IMPL-3: gallery-filters C-002.4 looks for the All item without opening the chat filter (MGGL-C-064)

- **Test:** `gallery-filters.test.tsx:110` calls `findIn(tab.root, 'mggl.filter.chat.all')` with the filter closed.
- **Built:** MGGL-C-064 asks for a themed list control with no native select. Its items, All among them, exist only while the list is open (Radix menu). The trigger shows "All chats" as its value.
- **Asked:** open `mggl.filter.chat` first, or read the trigger's value.

### MGGL-R26-IMPL-4: gallery-header-counts C-063.1 and C-063.4 run a word-boundary pattern over textContent

- **Test:** `itemCountsOn` matches `/\b\d[\d,]* items?\b/g` against the `textContent` of `mggl.screen`.
- **Problem:** `textContent` joins neighbouring elements with no separator. The storage figure "… used by 1 item" is followed directly by the type filter's legend "Type", so the text reads "1 itemType" and `\b` after "item" fails. Any real header with an element after the figure fails the same way. checks.md's `collectText` means visible text, where block elements are separate.
- **Built:** the figure as the spec words it, in its own `<p>`. Nothing was added only to put whitespace into `textContent`.
- **Asked:** collect the text per element (each text node or element joined with a space) before matching.

### MGGL-R26-IMPL-5: `mggl.tile.menu_label` is not in common.md's Strings table, so C-061.1 flags it

- **Test:** `gallery-strings.test.tsx` (MGGL-C-061.1) builds its marker catalogue from common.md's Strings table. The owner's SF-2 decision added `mggl.tile.menu_label` ("More actions for {title}"), which the table does not have yet, so "More actions for" shows as unmarked text.
- **Built:** the key in `mggl-strings.ts`, as decided.
- **Asked:** add the key to the Strings table (or to the test's catalogue).

### MGGL-R26-IMPL-6: placeholderFits subtracts the field's padding twice in Chrome (MGGL-W-005.1)

- **Helper:** `web/e2e/mggl/test/mggl-layout.ts` `placeholderFits` takes `field.clientWidth - paddingLeft - paddingRight`.
- **Problem:** for an `<input>` Chrome reports `clientWidth` without the padding. A 103 px field with 1 px borders and 24 + 6 px padding reads `clientWidth` 71, not 101. The test's own reference split (`searchMinimum`) counts the padding once, so the two judges disagree by the padding.
- **Built:** the split follows the reference. The field's padding is now small (`pl-5 pr-0.5`, a 12 px icon), so both judges hold at every layout the test runs. A wider padding would fail the helper while the placeholder is visibly whole.
- **Asked:** use `getBoundingClientRect().width` minus borders and padding.

### MGGL-R26-IMPL-7: The tile column minimum is an implementation choice (MGGL-C-065, MGGL-C-003.1)

- **Spec:** no value for tile width.
- **Found:** at 390 x 844 with the old 180 px minimum the grid has one 358 px column. The fourth band tile then lies outside `value:mggl.prefetch_screens`, and `mggl-tile.e2e.ts` expects its thumbnail without scrolling.
- **Built:** a 170 px minimum, so a phone-width window shows two columns. Columns are whole pixels (`GalleryGrid.tsx` `tileColumns`), so a thumbnail's edges are not half-covered. The viewer's media area is laid on whole pixels too (`viewer-frame.ts` `wholePixelFrame`).
- **Asked:** confirm, or give a tile size.

### MGGL-R26-IMPL-8: Notes on the decisions as built

- **SB-3:** built as "the chosen chat is no longer among the chat options". It resets to All chats when the chat is deleted, and also when every item of that chat is deleted, because the options list only chats that have media.
- **SF-2:** `{title}` is the tile's accessible name. While the tile is blurred, that is the blur's hidden name, so the label never reveals the prompt.
- **Suspected bug (SF-1):** Media's Import reads a JSON file's model in the page while the upload runs. If that read ends after the upload has finished and the chat has opened, the model-mismatch line is not passed on. Chat's own Import shows it whenever it arrives. Rare on small files. Not fixed: it needs a shared import state that outlives the route.

### MGGL-R26-IMPL-9: The viewer band test failed once under load (MGGL-C-067.1, MGGL-C-067.2)

- **Found:** in a full run of `playwright.mggl.config.ts` on a loaded machine, `mggl-viewer.e2e.ts:28` failed at "1440-light band-1280x720 drawn whole" (`bandsOnEdges` false). Run alone straight after, all three viewer tests passed. The change under test (sidebar toolbar wiring) does not touch the viewer.
- **Asked:** the test author to check whether `drawnPicture` samples before the picture has finished decoding, and wait for it if so.

## chat-engine-fixes · web-typescript · revision 15 plan (contract 16)

Raised while planning CHEF-C-096 to CHEF-C-099 and CHEF-C-114 to CHEF-C-116 (`docs/dexter/chat-engine-fixes-web-typescript-plan.md`, section 0). No production code exists for any of these; each needs the owner's answer before the code that depends on it is written.

### CHEF-R15-SF-1: The kept round's generation speed when it has no timings (CHEF-C-099.2, CHEF-C-116, vector tf-004)

- **Question:** tf-004 expects `generation_tps: null` for a kept round with usage and no timings, but CHEF-C-116 says the stats are built "by today's rules and fallbacks", and today's fallback (`generation-core.ts:1268-1275`) derives a speed as completion tokens over `totalMs - ttftMs`. That span is the whole turn after the first answer token, so with an extra pass it includes the extra pass, and `ttftMs` itself comes from the extra pass when the round gave no text. mlx-lm, the engine of the revision 13 run, never sends `timings`, so on mlx every kept round takes this branch.
- **Options:** (a) as tf-004: no speed for a kept round without timings when an extra pass ran; the figures row omits `tok/s`. (b) A speed over the kept round's own duration (its first to last streamed token): a new rule, needs a vector. (c) Today's derivation: contradicts tf-004 and shows a speed mixed from two requests.
- **Recommendation:** (a) for this criterion; CHEF-R15-SB-2 (wrong speed on every reasoning reply without timings) is a separate fix-now-or-later decision.

### CHEF-R15-SF-2: Which output the generated-token fallback counts (CHEF-C-116)

- **Question:** CHEF-C-116 says "a fallback counting only that round's output". Today the fallback for a missing `completion_tokens` is `liveOut` (`generation-core.ts:1232`), the count of content deltas over the whole turn, every round included. CHEF-C-099.6 pins today's figures for a turn with no extra pass, field for field.
- **Options:** (a) count only the kept round's deltas when an extra pass ran, keep today's turn-wide count otherwise; (b) count only the last round's deltas in every turn, which changes interrupted multi-round turns and conflicts with CHEF-C-099.6 for those; (c) keep the turn-wide count always.
- **Recommendation:** (a).

### CHEF-R15-SF-3: A chat max tokens of 0 (CHEF-C-096, vector rl-006)

- **Question:** rl-006 and `chef_reply_length.user_reply_length` treat a chat value of 0 (or below) as no chat value. Today `clampMaxTokens(0, 0)` returns 0, so the request carries `max_tokens: 0` (CHEF-R15-SB-5). CHEF-C-096 is described as "as today" and its check compares bodies field for field with the base, which holds for the checked steps (1000, 2048, 800, none) but not for 0.
- **Options:** (a) treat 0 and negatives as none on every engine (changes today's request for that input, fixes the bug); (b) treat them as none only inside the CHEF-C-114 rule on marked engines and keep today's `max_tokens: 0` elsewhere (rl-006 then holds only on marked engines); (c) keep today's behaviour and amend rl-006.
- **Recommendation:** (a), recorded as a named change rather than a characterisation.

### CHEF-R15-SF-4: The notice against today's "This message is empty." card (CHEF-C-098, CHEF-C-115)

- **Question:** a turn that ends on its own with no reasoning, no tool call and no text (an engine that answers an empty stream) is marked by CHEF-C-115. Today MessageBubble shows such a reply as `isEmptyFinish`, an error card in `chat.reply.error` reading "This message is empty." (`MessageBubble.tsx:1120`, `1163-1167`). CHEF-C-098 says the notice shows "where its text would be".
- **Options:** (a) the marker wins: the notice in `chat.reply.text`, no error card; (b) the error card stays for replies with no reasoning, the notice only for replies with reasoning or tool calls.
- **Recommendation:** (a): the turn did end on its own, and an error card for it is the confusion CHEF-C-098 removes.

### CHEF-R15-SF-5: The no-answer marker in the API (CHEF-C-115)

- **Question:** CHEF-C-115 asks for a stored marker and a turn stream end that "says the same", but names neither. Both are visible to API clients.
- **Proposal:** `stats.noAnswer: true` on the stored assistant message (stats are JSON; no migration), and the `done` frame's existing `message` carries it. No new frame field.
- **Recommendation:** confirm the name and place.

### CHEF-R15-SF-6: Where CHEF-C-114 to CHEF-C-116 sit in CHEF-C-100's order

- **Question:** CHEF-C-100 lists the order of every change and places the CHEF-C-112 and CHEF-C-113 fixes, but not CHEF-C-114 to CHEF-C-116. The history inspection of CHEF-C-001.1 checks that order.
- **Recommendation:** after workflows RP-46 and the two fixes: CHEF-C-114, then CHEF-C-116, then CHEF-C-115, each after its own test-only commit, and the history inspection told of them.

### CHEF-R15-SF-7: A chat's `max_completion_tokens` as an explicit max tokens (CHEF-C-096, CHEF-C-114)

- **Question:** the explicit max tokens is "the chat's own sampling setting for max tokens". A chat's sampling may also hold `max_completion_tokens`, which today reaches the engine untouched beside the clamped `max_tokens`, and which mlx-lm and vLLM read first (CHEF-R15-SB-6). If it is not explicit, CHEF-C-114 adds a context `max_tokens` that mlx-lm then ignores.
- **Options:** (a) treat it as the chat's max tokens for the clamp and for CHEF-C-114; (b) refuse the key in the conversation body; (c) leave it as an engine passthrough.
- **Recommendation:** (a) or (b), with CHEF-R15-SB-6 decided at the same time.

## chat-engine-fixes · web-typescript · revision 15 implementation (contract 16)

Raised while implementing plan section 0 on `fix/chef-web-typescript` (from f3b1734e). Three tests fail for a reason in the test, not the code, and one approved string shows its spec annotation to users. Tests and specs are read-only for the implementer; each needs the test author's or the owner's change.

### CHEF-R15-IMPL-SF-1: CHEF-C-097.3's ordering assertion contradicts CHEF-C-114 for the extra pass (test defect)

- **Test:** `turbollm/src/chat/test/chef-reply-length.test.ts:60`, assertion at `:73`: "the extra pass asks for less than the second, by its prompt".
- **Why it is wrong:** CHEF-C-114 asks for the window minus the estimate of "that request's messages and tool definitions". The second request carries the turn's tool definitions (`tools`, web_search among them); the extra pass is built with `tool_choice: "none"` and no `tools` (unchanged by this feature: "the extra pass's prompt and when it runs, which are unchanged"). Its estimate is therefore smaller than the second request's and its length larger. In the run, `assertContextRule` passed for all three bodies (each asks for the window minus its own estimate, the test's own `contextLengthFor`), and only this ordering line failed.
- **Fix proposed:** drop the ordering line for the extra pass, or compare it against an estimate without tools (rl-013 is already covered by the per-body rule). The second-versus-first ordering (`:72`) holds and stays.

### CHEF-R15-IMPL-SF-2: CHEF-C-098.3 expects `""` where today's history folds the reasoning in (test defect)

- **Test:** `turbollm/src/chat/test/chef-reply-notice.test.ts:88`, assertion at `:100`: the empty reply is sent as an assistant message with content `""`.
- **Why it is wrong:** a new chat has `preserveThinking` on by default (`db.ts` `createConversation`, `$pt` defaults to 1), and on an engine without a reasoning field (`mlx`) the history builder sends a past reply as `<think>\n{reasoning}\n</think>\n\n{content}` (`chat-compaction.ts` `effectiveTailText`). The stored content is `""` and the notice is in no part of the request, which is what CHEF-C-098.3 and CHEF-C-115 ask ("the history sent to the model is unchanged"); changing the history builder would break that.
- **Fix proposed:** assert the content's visible text (think blocks removed) is `""`, or create the chat with `preserveThinking: false`. The notice-absence check at `:102` passes as written.

### CHEF-R15-IMPL-SF-3: A characterisation test of the extra pass's figures is changed by CHEF-C-116 and not listed (test to update)

- **Test:** `turbollm/src/chat/chat-routes.persist.test.ts:458`, "a final-answer pass stopped mid-reply reports its own streamed prompt and cache, not the first round's (e2e F-D)": expects `promptTokens` 150 and `cachedTokens` 120 from the stopped extra pass's `prompt_progress`.
- **Why:** CHEF-C-116 says the loop keeps "the usage, timings and prompt-progress figures of the last round before the extra pass; the extra pass's usage and timings are read but never replace them", so the stored figures are now the round's (100 and 0). It passes on f3b1734e and fails after the change, as intended by the criterion.
- **Fix proposed:** the test author alters it to the kept round's figures and lists it under CHEF-C-001.2 with CHEF-C-116 (CHEF-C-002.1 otherwise flags the change).

### CHEF-R15-IMPL-SF-4: `string:chef.reply.empty` carries its "(Assumption: wording)" note into the page

- **Where:** `specs/chat-engine-fixes/common.md:46`: the English cell ends with "(Assumption: wording)". `chef-reply-scene.ts` `chefString`, `chef-vectors` and vector `chef_reply_notice` (rn-001, rn-002, rn-009 `shown_text`) take the whole cell, so the tests require the page to show the note.
- **Built:** the page shows the cell as approved (`web/src/screens/chat/chef-strings.ts`), note included, so the checks pass. A user reads "… raise Max response tokens in Settings. (Assumption: wording)".
- **Options:** (a) move the note out of the cell (into the Note column or the requirement) and regenerate the vector; the code change is the one string. (b) Keep it until the wording is confirmed.
- **Recommendation:** (a).

### CHEF-R15-IMPL-SF-5: Still open from the plan: CHEF-R15-SF-4 and CHEF-R15-SF-7

- **CHEF-R15-SF-4** (a marked reply with no reasoning, tool call or text): no decision was given, so no code was written for it. Such a reply still meets today's `isEmptyFinish` and shows today's "This message is empty." card in `chat.reply.error`; the notice shows only where that card does not (every case the checks cover). Option (a) of SF-4 is a one-condition change in `MessageBubble.tsx`.
- **CHEF-R15-SF-7** (a chat's `max_completion_tokens`): not decided; the request keeps today's handling of that key, and the context length is added under `max_tokens` beside it.

## chat-engine-fixes · web-typescript · revision 18 plan (contract 21)

Raised while planning revision 18 (plan section R18). No code written.

### CHEF-R18-SF-1: Today's build may already close the engine connection on Stop (CHEF-C-094.1, inspect:chef-stop-abort-wiring)

- **Claim in checks.md (Feasibility, revision 18):** with the request log on, Stop cancels only the turn's branch of the `tee()`, so the engine connection stays open; CHEF-C-094.1's negative control expects today's build to fail.
- **Observed in this pass:** `callChatUpstream` passes the turn's signal to `fetch` with the log on too. Driving today's `callChatUpstream` (request log on) against a local SSE server and aborting the signal, the server saw its socket close 4 ms later (Node v26.13.1). What does fail today is the log entry: finalized as `drain_error` with no tokens and no stopped note (CHEF-C-094.7).
- **Consequence:** CHEF-C-094.1 to .3 may pass on today's build, so a test-only commit's "fix tests fail on the parent" (CHEF-C-001.5) would not hold for them. The real-app run's engine that kept generating may be the engine still in prefill (the spec's own Assumption) or another runtime.
- **Options:** (a) mark CHEF-C-094.1 to .3 as characterisation, keep CHEF-C-094.7 as the fix; (b) have the test author confirm on the daemon's shipped Node version first, then decide. **Recommendation:** (b), then (a) if it closes there too.

### CHEF-R18-SF-2: How a stopped request is marked in the request log (CHEF-C-094.7, CHEF-C-117)

- "Finished … and a note that the request was stopped" leaves open the entry's shape and the text a developer reads: the Requests panel row shows `error.message` when an error is set, else the status.
- **Options:** (a) `status` as received (200) with `error: {code: 'stopped', message: 'Stopped.'}`: the row shows "Stopped." in the error colour; (b) `status` 200, no error, `finishReason: 'stopped'`: the row shows "200" in green, the note only in the detail view; (c) a new `stopped: true` field and a panel change. A Stop before the headers has no status, so (b) cannot apply to it and it would read "pending" today (CHEF-R18-SB-1).
- **Recommendation:** (a), with the owner's wording.
- **Owner's answer (2026-12-25):** (a). A stopped request's log entry ends as an error with code `stopped` (status as received; none before the headers). Tested by `src/chat/test/chef-stop-closes-engine.test.ts` (CHEF-C-094.7), which asserts the code and leaves the message's wording to the implementer.

### CHEF-R18-SF-3: "Completion tokens up to Stop" when the engine sends usage only at the end (CHEF-C-094.7)

- mlx-lm and llama-server send `usage` in the last chunk, which a stopped request never gets, so today's drain records 0.
- **Options:** (a) count streamed content and reasoning deltas as tokens (one per chunk on mlx-lm and llama-server; approximate elsewhere), as the chat's own `outputPieces` fallback does; (b) record 0 and only the stopped note.
- **Recommendation:** (a).
- **Owner's answer (2026-12-25):** (a). Tokens up to Stop are counted from the streamed chunks. Tested by `src/chat/test/chef-stop-closes-engine.test.ts`: 3 text chunks give 3 completion tokens, 20 mlx-lm `delta.reasoning` chunks of the extra pass give 20, and the drain given an aborted signal counts the chunks it read.

## chat-engine-fixes · web-typescript · revision 18 test author (contract 21)

Raised while writing revision 18's failing tests.

### CHEF-R18-SF-1 result: the close already happens on Node v26.13.1

- `src/chat/test/chef-stop-close-timing.characterisation.test.ts` runs CHEF-C-094.1 to .5 five times per case on the base (5b5da651): every Stop closed the stub's connection well within `value:chef.stop.close_ms` with the request log on and off, before the first token, before the headers and during the extra pass, and no request followed. They are therefore marked characterisation. Only Node v26.13.1 is installed here; Node 22.13 (the daemon's minimum) was not checked. CHEF-C-094.7 (the log entry) fails on the base as the plan said.

### CHEF-R18-TA-SF-1: vector chef_turn_figures tf-011 cannot be reached by a chat turn (CHEF-C-099.6)

- **Vector:** a silent round with no extra pass gives `0+0 tokens` and context 0 ("today's zero figures").
- **Code path:** a chat round with no visible text always runs the extra pass, so a round with no extra pass has streamed its answer; with no usage reported, `src/chat/reply-stats.ts` takes generated tokens from the streamed pieces (`completion_tokens || outputPieces`), so today's build stores `0+1 tokens` and context 1 for a one-chunk answer. The reference `round_figures` has no streamed-piece fallback.
- **Options:** (a) correct the vector to today's fallback (generated = the answer's streamed pieces, context = that count); (b) drop tf-011, which no chat turn can reach as written.
- **Test meanwhile:** the tf-011 case of `src/chat/test/chef-turn-figures.test.ts` is marked `todo` with this ID, so it runs and is reported but does not fail the suite.

### CHEF-R18-TA-SF-2: revision 15's test commit is not test-only (CHEF-C-001.5)

- **Rule:** a test-only commit changes only test files and test support; revision 15's change must descend from a test-only commit of revision 15 naming it.
- **History (fixed, not rewritten):** f3b1734e, the only commit saying "Revision 15 (contract 16)", also changes `REFACTOR-PROPOSALS.md`, so it is not test-only. The other revision 15 test commit, b37d5829, is a test-only commit but comes after the change commits.
- **Options:** (a) the owner accepts the repository's proposal and feedback documents in a test-only commit (the history checks then read f3b1734e as test-only); (b) revision 15's CHEF-C-001.5 is accepted as failing on fixed history.
- **Test meanwhile:** the revision 15 CHEF-C-001.5 tests of `src/chat/test/chef-history.test.ts` are marked `todo` with this ID. Revision 18 keeps its documents in a separate docs commit after its test-only commit.


## chat-engine-fixes · web-typescript · revision 18 implementer (contract 21)

Raised while building revision 18 (change commits for CHEF-C-114 to CHEF-C-117).

### CHEF-R18-IMPL-SF-1: the revision 15 persistence test of CHEF-C-099.1 contradicts revision 18's CHEF-C-116 (block)

- **Test:** `turbollm/src/chat/chat-routes.persist.test.ts`, "CHEF-C-099.1 a final-answer pass stopped mid-reply keeps the prompt and cache figures of the round before it". Its round streams `prompt_progress` {total 100, cache 0}, reasoning and `finish_reason: stop`, with no `usage` and no `timings`; the extra pass streams `prompt_progress` {total 150, cache 120} and text, then the turn is stopped. It expects `promptTokens` 100 and `cachedTokens` 0 (the round's).
- **Spec at contract 21:** CHEF-C-116: "unless the kept round reported neither usage nor timings, in which case the extra pass's usage, timings and prompt-progress figures are kept instead"; the reference `chef_turn_figures.py` `kept_request` tests only `usage` and `timings`. That round reported neither, so the spec keeps the extra pass's figures: 150 and 120. The test was written for revision 15 and was not updated with revision 18's tests (98b374b5); it passes at 31ab3667 and fails at 18569e21 (`150 !== 100`), the only failure in the chef suites after the change.
- **Options:**
  - (a) The spec stands: the test author updates the test to the extra pass's 150 and 120 (or to a round that reports usage), in a commit whose notes list it with CHEF-C-099.7. No code change.
  - (b) The owner revises CHEF-C-116 so a round's `prompt_progress` counts as reporting figures: the round is kept here (100, 0) and a silent round with prompt progress but no usage never takes the extra pass's figures. One line in `generation-core.ts` (set `roundReported` on a `prompt_progress` chunk); the reference and vectors gain a prompt-progress input.
- **Recommendation:** (a). A round that reported only its prompt progress has no generated-token or speed figures of its own, which is the case revision 18 meant to fix.
- **Meanwhile:** the code follows the spec as written (option a); the test is read-only for the implementer and still fails.
