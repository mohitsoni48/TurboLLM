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
