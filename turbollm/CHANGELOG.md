# Changelog

All notable changes to **TurboLLM** are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## How releases work

We tie one **git tag** to every **npm publish**, and accumulate changes under
`[Unreleased]` between publishes. To cut a release:

1. Move the `[Unreleased]` notes into a new `## [x.y.z] - YYYY-MM-DD` section.
2. Bump `version` in `package.json` to `x.y.z`.
3. Commit: `chore(release): vx.y.z`.
4. Tag it: `git tag vx.y.z` (matches the npm version, prefixed with `v`).
5. `npm publish`, then `git push && git push --tags`.
6. (Optional) Create a GitHub Release from the tag, pasting that section's notes.

So "what's new since the last publish" is always the `[Unreleased]` section, and every
published version on npm has a matching `vX.Y.Z` tag in git.

---

## [Unreleased]

### Added
- After you have chatted on three different days, an empty chat shows one small line linking to TurboLLM on GitHub. It
  appears once.

### Fixed
- A `/v1` request with an invalid body now gets a 400 that says what is wrong. Before, some got a 500, which clients
  retry: an Anthropic request with no `messages`, or chat and embeddings bodies that are not JSON (#453).
- **Report a bug** and **Send feedback** in Settings opened a page that does not exist. They now open TurboLLM's GitHub
  issues and discussions.
- A draft model (DFlash, EAGLE3, Gemma 4 MTP assistant) was listed as a normal model, and Load failed with "unknown
  model architecture". It is now marked **Draft model**, is left out of `/v1/models` and the model pickers, and
  downloads without the vision projector.
- On Windows, NVIDIA GPUs older than Turing (GTX 10 series, Quadro P series and earlier) got the CUDA 13 build, which
  cannot run on them: every load crashed with "no kernel image is available". Vulkan is now the recommended build for
  them, and a load that fails this way says that the CUDA build does not support the GPU.

## [1.16.8] - 2026-12-24

### Changed
- An empty chat on a machine with no models now has a **Download a model** button, or says that your model is still
  downloading. It used to say only "Select a model above to begin".
- When an engine install fails, the banner now offers **Retry** where the install can be repeated, and **Open Engines**
  where it can't. After a failed first-run setup, Retry starts again with the engine recommended for your hardware.
- If usage stats are on: a message now counts once however you send it (Enter, the button or voice), a model load you
  stop no longer counts as a failed load, and quitting waits up to 1.5 seconds to send what is still queued (except
  with `turbollm --stop` on Windows).

### Fixed
- In the setup wizard, leaving the auto-tune step with Back or Skip, or with Continue while auto-tune is still running,
  now stops auto-tune and loads your model again. It could leave you with no model loaded.
- The auto-tune step no longer says you can chat while it runs, and no longer shows the result of an earlier run for
  another model.
- The download dialog no longer preselects a speculative-decoding companion file, which can't chat on its own. These
  files are labelled "Not a chat model", and you can still pick them.

### Discord
- New to TurboLLM? An empty chat now has a "Download a model" button instead of leaving you to find it yourself.
- If an engine install fails, you can often retry it right from the message.
- Leaving auto-tune early during setup now loads your model again.
- The download window no longer picks helper files that can't chat on their own.

## [1.16.7] - 2026-12-23

### Changed
- On Windows and Linux with a separate NVIDIA or AMD GPU, a model you haven't tuned or set GPU layers or MoE
  offload for now lets llama.cpp decide how much of it goes on the GPU, on engines that support llama.cpp's
  auto-fit. It keeps the VRAM headroom from Settings free. On our RTX 5070 Ti, an untuned Qwen3.6-35B-A3B went
  from 98.6 to 136.3 tokens per second. Settings with their own GPU layers or MoE offload, including auto-tuned
  ones, keep that placement, and other machines (Macs, Android, AMD APUs) keep today's defaults.
- With those GPUs and engines, auto-tune also measures llama.cpp's own placement and keeps whichever is faster,
  unless you turned Auto-fit off for that model.
- The model settings show an estimate for the whole model on the GPU when auto-fit is on.

### Fixed
- Turning on Auto-fit on an engine that doesn't support it no longer risks loading the model on the CPU.
- On Alpine Linux, TurboLLM now says why the default engine can't run, before downloading it: the official llama.cpp
  Linux builds are made for glibc, and Alpine uses musl. The first start downloaded the CPU and Vulkan builds and
  ended with "Could not run the binary"; with gcompat installed it said to install `libgomp`, which can't help. The
  message now gives the two ways that work: build llama.cpp from source on the machine, or run TurboLLM on a
  glibc-based system (the `node:22-slim` Docker image instead of `node:22-alpine`).
- On Arch Linux, the command to install a missing library is now `pacman -Syu`, the full upgrade Arch supports,
  instead of the partial upgrade `pacman -Sy`. The Install button in the engine build guide, which TurboLLM runs
  itself, keeps `pacman -Sy`, so one click doesn't upgrade the whole system.
- The messages for an engine that can't start on Linux point to the Engines page. They said "Settings → Engines",
  and Settings has no Engines section.

### Discord
- Models you haven't tuned can now run faster on Windows and Linux PCs with an NVIDIA or AMD graphics card. On our RTX 5070 Ti, Qwen3.6-35B-A3B went from 98.6 to 136.3 tokens per second with no tuning.
- Auto-tune now also tries llama.cpp's own setup and keeps whichever is faster.
- If you tuned a model or set its GPU layers yourself, that setup stays. Macs, Android and AMD chips with shared memory are unchanged.

## [1.16.6] - 2026-12-23

### Fixed
- Android: the app did not get the 1.16.5 update, because it could not be built. This release delivers it. Nothing
  changes on Windows, macOS or Linux.

### Discord
- The Android app now gets the 1.16.5 update, which did not build for phones the first time.
- Nothing changes on Windows, macOS or Linux.

## [1.16.5] - 2026-12-22

### Added

- **Files in chat folders.** Add text, code, PDF and image files to a folder (up to 50 files and 200 MB); chats in
  that folder can read them, asking before each read, and a split view previews them next to the chat (#341).
- **Choose the Code agent's shell per session**: Git Bash, MSYS2, PowerShell, WSL, a POSIX shell or a custom path,
  with a default in Settings. A shell that has gone missing is never silently replaced (#52).
- **1Cat-vLLM engine** for NVIDIA Tesla V100 on Linux x86-64, installed at a pinned, checksum-verified version (#346).
- **Scanned PDFs can be read.** With "Read PDFs in fetch_url" on (Settings → Tool permissions; off by default),
  `fetch_url` runs English OCR on scanned pages, up to 10 pages. The OCR model is downloaded once, on first use (#312).
- **moshi.cpp engine for recorded voice turns (experimental).** Engines → moshi.cpp builds the pinned moshi.cpp from
  source on Windows x64 or Linux x64 (CUDA when the local toolkit can build it, else CPU) and runs NVIDIA's PersonaPlex:
  record a message of up to 30 seconds and get a spoken reply with its transcript, saved in the chat. You add the
  PersonaPlex model files to the Library yourself. PersonaPlex is released under the NVIDIA Open Model License, which
  the Engines screen shows and asks you to accept before it installs moshi.cpp, and is based on Kyutai's Moshi
  (CC-BY-4.0). Nothing from a turn is written to disk.
- **Strata engine (experimental).** Engines → Strata installs the pinned Strata v0.2.30 release, every package
  checked against its SHA-256 and Strata's own signature, and loads GGUF models including the Qwen4
  tiers, Qwen3.6-35B-A3B, Hy4-Flash and Inkling-2-Mini. It needs NVIDIA driver 575 or newer on Windows x64 or
  Linux x64, or an Apple Silicon Mac. A file it cannot run is refused before loading, with Strata's reason. It
  listens on 127.0.0.1 with a new key for each load. Tools are not sent to it yet, and Auto-tune does not apply.

### Changed

- **The External Chat API sends a tool call's public fields only**: `id`, `name`, `args`, `result` and `error`, on
  `include=tool_calls` and on a run's `tool_call` events (with their `status`). Fields the daemon keeps for itself, such
  as `run_python`'s stored-file references or Code's diffs, no longer go out; the OpenAPI document now lists exactly
  these fields. No API chat could hold those fields, so no client received them. A field added to a tool call later
  stays internal until it is made public on purpose.

### Fixed

- **The Discord invite link works again.** The old link had stopped working.
- **Some addresses could slip past the private-network block in `fetch_url`** when written in an unusual form, and
  text that is not an IP address was treated as public. Both are now refused.
- **Updating an MCP server with an empty (null) URL no longer wipes its stored API key**; the update is refused.
- **Sending the wrong kind of value to the REST API now returns a 400 error** instead of crashing with a 500.
- **The manual engine build guide works a second time**: each build clones into a fresh folder (#365).
- **Hidden characters in a tool call to approve are shown and warned about.** A right-to-left override, a zero-width
  space or another invisible or control character in `run_python`'s code, another tool's details or a routine's
  blocked call is marked where it sits (`⟨U+202E⟩`), with a warning above it: such characters can make code look
  different from what runs, and the code is drawn in the order it runs, not the order an override fakes. Emoji like
  👩‍💻, words in Hindi, Persian and other scripts that write with joiners, and the England, Scotland and Wales flags
  are not warned about: their invisible characters are part of what shows. Copying the code still copies it exactly.
  Long lines of code wrap instead of running off the side, `run_code`'s JavaScript is shown whole as `run_python`'s
  is rather than its first 80 characters, and a routine's blocked call shows its whole arguments rather than the
  first 240 characters.
- **This computer's folders are no longer shown in what `run_python` prints.** The sandbox runs from under your home
  folder, so a Python traceback or stray print could show your account name; those folders now appear as `<sandbox>`,
  `<turbollm>` and `~`, in its output, its errors and the text files quoted back to the model. Files a run saves are
  never changed. This covers what the code prints by accident, not code set on finding the name: the sandbox has no
  network, so what it prints reaches only your model and you.
- **A routine whose model calls `run_python` is told at once that it cannot run there**, and goes on, instead of
  stopping to wait for an approval that still would not have run it.
- **A `run_python` run that saves no files no longer reads the size of every file in the chat**, and a file's size is
  read from disk once, so long chats with many files do not slow every run.
- **A Linux system missing a library the engine needs is now told what to install.** On a minimal server or cloud
  image (a clean Ubuntu 24.04 server, for one), the first start downloaded the CPU build of llama.cpp, could not run
  it because `libgomp.so.1` was missing, downloaded the Vulkan build, which failed the same way, and ended with
  "Could not download a default engine", although both downloads had worked. TurboLLM now names every library the
  build lacks (asking `ldd` about the engine and the libraries it loads later, not only the first one the system
  refused) and gives the command that installs them on this distribution (refreshing the package lists first, which a
  fresh container doesn't have, and without `sudo` when TurboLLM runs as root, as in a container). Libraries a zip install or a source build keeps beside the engine are found, as the launch
  finds them. A missing NVIDIA driver library points at the driver, or at a container started without the GPU, not
  at a package. A missing library every build needs, or a system too old for the build, stops the first start at
  once instead of downloading builds that fail the same way; a missing GPU runtime still falls back to the next
  build, as before. A system whose glibc is older than the build needs is told so before any download. A native
  engine that ran before and stops starting (a system upgrade removed a library it needs) gets the same message;
  Python engines (vLLM, SGLang, MLX) keep their own, since their libraries come from their environment.

### Discord

- Chat folders can now hold files that your chats can read and preview.
- The Code agent lets you pick which shell it uses.
- Scanned PDFs on the web can now be read, plus new experimental engines and 1Cat-vLLM for Tesla V100.
- Safety and setup fixes, including clearer help when a Linux system is missing a library.

## [1.16.4] - 2026-12-14

Gets the 1.16.3 update onto the Android app. Nothing changes in the npm package or the desktop app.

### Fixed

- The Android app's 1.16.3 update never reached Google Play: a build check meant to catch one kind of regular
  expression the app's built-in runtime can't load also flagged safe code (a guarded regular expression in the daemon
  and the web UI's own files, which run in the app's browser view). The check now looks only at what the runtime
  actually loads, so the Android app gets this release.

### Discord

- The Android app's 1.16.3 update was held back by an over-strict build check. 1.16.4 fixes that, so the Android app
  catches up with everything in 1.16.3.
- Nothing changes for desktop or npm users.

## [1.16.3] - 2026-12-13

Voice conversation (Beta) grows up: interrupt a reply just by talking over it, a voice overlay that shows who is
speaking, much faster speech-to-text, and a cleaner Settings → Voice page.

### Added

- **Interrupt by speaking.** In a voice conversation the microphone stays open while the reply is read aloud. Start
  talking and the reading pauses at once; if what you said is real words, the reply and its stream stop and your
  sentence is sent as your next turn. A short "mm-hm" or "okay", a cough, or the reply's own voice coming back through
  the speakers lets it carry on. Tell it whether you use speakers or headphones in Settings → Voice. Tap, Stop and Esc
  still interrupt too.
- **Only what you heard is kept.** A reply you interrupt is saved up to the last sentence you actually heard and
  marked as interrupted, so the model knows what you missed. The cut never lands inside a code block or a name like
  `fmt.Println`.
- **Voice overlay.** While a voice conversation runs, an animated orb over the chat shows your live voice, the
  reply's speech and captions, in place of the loading spinner. Collapse it to a small pill above the message box;
  it remembers your choice and goes still when your system asks for reduced motion.
- **Speech detection that knows when you are done.** A small speech model and an end-of-turn model run inside the
  page, so a pause mid-sentence no longer sends your turn too early and background noise no longer starts one. Both
  ship with TurboLLM and run offline. A "Wait after I stop mid-sentence" setting (Advanced) adjusts the patience.
- **A lighter speech-to-text model for voice conversations.** When the GPU is busy with your chat model, voice
  conversations use a small model on the CPU (about half a second per turn) while dictation keeps the model you chose.
  Pick it under Speech recognition → In conversations, or leave it on Automatic.
- **GPU speech-to-text on NVIDIA (Windows).** Settings → Voice can install whisper's CUDA build next to the CPU one.
  Speech-to-text then runs on the GPU whenever there is room beside your chat model, gets the GPU ready in the
  background so your first turn is not slow, never pushes your chat model out, and gives the memory back before a
  model loads.

### Changed

- **Settings → Voice is organised by task:** Voice conversation, Voice messages, Read aloud and Speech recognition,
  then Advanced. The long list of speech models moved into a **Manage models…** dialog; the Speech recognition card
  shows one status line and a dropdown of the models you have.
- **Replies are read as they stream, including the model's own words before a tool runs** ("Let me check that…"),
  instead of a canned filler phrase.
- **The package is about 26 MB larger once installed** (about 13 MB more to download): the in-page speech detection
  runtime and its two small models ship with TurboLLM so voice works offline.

### Fixed

- Stopping a reply while a tool was still running could leave the reply empty in the chat's history.
- A reply stopped mid-stream showed 0 cached prompt tokens in its stats.

### Discord

- Voice conversation (Beta) now lets you interrupt a reply just by talking over it, like a real conversation; a quick "mm-hm" doesn't count.
- A new voice overlay shows who's talking, with your live voice and captions, and folds away into a small pill.
- Speech-to-text is much faster: about half a second per turn on CPU, and NVIDIA owners on Windows can run it on the GPU.
- Settings → Voice is tidier, with the speech model list tucked behind "Manage models".

## [1.16.2] - 2026-12-11

The Android app now lives in this repository and is built and tested by the same CI as the desktop app and the npm
package. Nothing changes in how TurboLLM works on your computer.

### Changed

- **One repository for every platform.** The Android app and its Kotlin SDK moved into this repository under
  `android/`, with their history. The old TurboLLM-Android repository is archived and points here.
- **Android builds and checks run in CI.** Each pull request that touches the daemon, the core or the app now
  builds the Android app, runs its unit tests and starts it on an emulator to check the built-in server answers, the
  check that would have caught the 2026-12-04 Android launch crash before it reached Play review.
- **The Android llama.cpp engines are built in CI** from the TurboLLM-Android-Llama fork at a pinned commit and shipped
  only if their checksums match the pin.

### Discord

- TurboLLM's Android app now lives in the main TurboLLM repository, so every platform is built and tested together.
- Changes that affect the Android app are now checked on an Android emulator before they can ship, so launch crashes get caught early.
- Nothing changes for you on desktop or npm with this update.

## [1.16.1] - 2026-12-05

Qwen4 and Gemma's per-layer embedding tables, thinking levels that follow each model, and Draft and Load mode working
on current llama.cpp builds.

### Added

- **Thinking levels follow each model.** The thinking slider shows the levels the loaded model's own chat template
  accepts and starts on that model's default: Qwen4 offers Off / Low / High / xhigh and starts on High, while
  Qwen3.8 keeps Off / Low / Medium / xhigh. Your saved choice is never changed: Medium picked on Qwen3.8 is sent as
  High on Qwen4 and is still Medium when you switch back. The same fitting applies to the API (`reasoning_effort`,
  top-level or in `chat_template_kwargs`), Code sessions and Turbo Link. A model on this machine whose template lists
  no levels (gpt-oss, for one) keeps the thinking control and sending as before.
- **Per-layer embeddings** setting (*Model → Advanced*, on llama.cpp builds with `--lazy-mode`, for models that carry
  a per-layer embedding table such as Qwen4 and Gemma 4 E-series): **Disk** reads the table on demand, **RAM** keeps it
  loaded, **Auto** lets the engine decide (disk for tables over 4 GiB). It matters only when memory-mapping is off.
- **RAM warnings for per-layer embedding tables.** The model dialog says when a Load mode setting puts the table in
  RAM: memory-mapping turned off while the table isn't read from disk, or `mmap+mlock`, which locks it. On an engine
  without `--lazy-mode` it names an installed engine that has it for tables over 4 GiB.

### Changed

- **A model on a Turbo Link host running an older TurboLLM, or one whose template lists no levels,** shows the
  thinking-budget slider in Chat. It used to show the local model's thinking control and send that model's level to
  the remote one.

### Fixed

- **VRAM estimate for Qwen4, Gemma 4 E-series and Gemma 3n.** Their per-layer embedding table (10.7 GiB in
  Qwen4-35B-A3B Q4_K_XL) was counted as GPU memory, though it never goes to the GPU, so the fit badge said "overflow"
  and new profiles put more experts on the CPU than needed. On an RTX 5070 Ti, Qwen4's estimate is now 16.4 GB against
  about 15.5 GB used (it was 20.7 GB).
- **Qwen4 failed with a "medium" thinking level** ("Unexpected reasoning effort medium"), and with any level while
  thinking was turned off by the budget slider. Levels are now read from each model's template and fitted before they
  are sent.
- **Draft speculative decoding failed to start on current llama.cpp.** b12986 and the TurboQuant fork exit on
  `--spec-type draft`; TurboLLM now sends `draft-simple` where the engine asks for it.
- **Load mode never showed its options on current llama.cpp builds.** The engine's option list is now read correctly,
  and each engine is checked once after updating, so the choices appear without a manual Re-probe.
- **The Android app could abort at launch.** The embedded daemon no longer uses regex syntax that the app's Node
  runtime can't parse.

### Discord

- Qwen4 works properly: its thinking slider shows the levels it actually supports, and "medium" no longer errors.
- Qwen4's and Gemma's big embedding tables no longer count as GPU memory, so TurboLLM fits more of the model on your
  GPU.
- New **Per-layer embeddings** setting to keep that table on disk or in RAM.
- Draft speculative decoding and the Load mode setting work on the newest llama.cpp builds.

## [1.16.0] - 2026-11-29

Hands-free voice, Python in the chat, and models that answer aloud; plus forking, switching agents mid-chat and
skills that are on by default.

### Added

- **Voice conversation** (Beta, off by default: *Settings → Voice → Voice conversation*). Turn it on, press the new
  conversation button next to the microphone, and talk: TurboLLM records until you stop speaking, sends the message,
  answers aloud and opens the microphone again for your next turn. Tap the microphone while a reply is being written
  or spoken to cut in. A turn that goes wrong (no speech, a failed transcription or send, a reply that never starts)
  ends that turn, not the mode; the next tap starts a fresh one. Hiding the tab or moving to another chat ends it.
  - **With most models** it uses the speech-to-text and read-aloud setup you already have: while it is on, recordings
    are sent as text, recording stops on silence and every reply is read aloud; your own voice settings apply again
    once it is off.
  - **With an audio-to-audio model loaded on this machine** (one that hears and answers aloud, see below) what you say
    is sent to it as audio and its spoken reply plays while it is still being generated. Tapping the microphone
    mid-reply stops it, and the chat keeps only the part you heard. Spoken replies are given a short built-in voice
    instruction rather than your chat's long system prompt, so the model answers you instead of tripping over it.
    While the conversation runs, the audio players on messages are hidden and the words stay. Speech-to-text is not
    needed to talk; without it the bar above the chat box says what you said is not written down.
- **Voice message transcripts.** When speech-to-text is set up (*Settings → Voice*), what you said in a voice message
  that got a spoken reply is written down in the background and shown under the message. Those words are used when the
  chat is sent back to a model, summarised or exported, instead of a bare "voice message" placeholder. The reply never
  waits for it.
- **`run_python` chat tool** (Experimental, with the Python sandbox switched on and its runtime installed; desktop
  only). A chat model can run Python (Pyodide inside Deno) on the files attached in the chat: pandas, numpy,
  matplotlib, Pillow and sympy, with no network, no access to your files, no environment and no programs. Every run
  asks first and shows the whole code, with **Allow once** only: Allow for this chat, Always Allow and Auto-allow all
  do not apply to it, and a Deny in Tool permissions still blocks it. Charts and images it saves appear on the reply;
  CSV, JSON and text come back to the model. A run is stopped after 60 seconds, and the Python interpreter's own
  memory is limited to 512 MB (files a run writes to its working folder are held separately and are not counted in
  that limit yet). Only one run goes at a time across all chats, and the sandbox is closed after 10 minutes idle. Not offered to routines, Code
  sessions, the External Chat API, remote-access tokens or keyless LAN callers, and only the host or a caller with an
  API key can allow a run.
- **Audio-to-audio models.** A model that takes speech in and gives speech back, such as
  [LFM3-Audio-2B](https://huggingface.co/LiquidAI/LFM3-Audio-2B-GGUF) on llama.cpp b11960 or newer, can now answer in
  its own voice.
  - **In the chat.** When the loaded model answers aloud, a recording sent with **Send as audio** gets a spoken reply: its text
    with a player under it (never playing by itself outside a voice conversation), kept with the conversation and replayable after a reload. The clip is stored
    like a voice message's, so retention and the cleanup of unused files treat it the same, and earlier turns go back to the model as
    text. Stop cancels the reply in the engine and keeps what had arrived.
  - **How the app knows.** The loaded model's `audioOut` flag (new, optional, absent on older daemons) on `GET /api/v1/status` comes from
    the engine's own `GET /v1/models` (`output_modalities` has both `text` and `audio`), not from the model's name. Nothing about
    spoken replies is shown for a model that does not have it.
  - **API.** `POST /v1/chat/completions` with `modalities: ["text", "audio"]` and `audio: { voice, format }` returns `message.audio`
    (base64 `wav` or `pcm16`, with its transcript) in OpenAI's shape. A request that asks for audio is never forwarded to an engine, and is
    refused with a code when it cannot be answered: `audio_output_unsupported` (a text-only model, a linked machine, an engine with no
    way to return audio), `audio_stream_unsupported`, `audio_format_unsupported`, or `audio_not_returned` (502) when an engine that
    should speak sends no audio. A request that does not ask for audio is unchanged.
  - **Limits.** Over the API a finished clip, not a stream; WAV input only; local models only; one engine slot is held while the model speaks.
    Stop works within a fraction of a second once the reply is under way, and in about 2.4 s before (while the engine reads
    the recording) on an idle 4-core CPU, longer when the machine is busy, and never more than 30 s. Regenerate and Edit & resend answer in text. An audio request naming a model that is not loaded loads it first.
    llama.cpp returns speech only over its `/v1/realtime` WebSocket, which is what TurboLLM uses.
- **Files from `run_python` to download.** CSV, JSON, text and Python files a run saves now appear under its card as
  download chips with their names and sizes, as well as coming back to the model. They are only ever served as
  downloads, under their own extension, never opened as a page. A CSV with cells a spreadsheet may run as formulas
  (starting with = + - or @) is marked with a warning. Files the code made come back into a fresh sandbox, so a
  follow-up still finds `cleaned.csv` after the sandbox closed when idle. A chat keeps at most 500 MB of files;
  deleting a message or the chat frees its files at the next daily cleanup. An exported chat carries no files and
  says so, and an imported chat's tool calls cannot point at files.
- **Fork a chat or a Code session from a message.** *Fork from here* on any message opens a new chat, "<title>
  (fork)", with the original's settings (system prompt, model, sampling, tools, skills, agent, folder) and the shown
  history up to and including that message; the original is left as it was. In Code, *Fork from before this message*
  sits beside Revert and opens a new session with everything before that instruction, in its own worktree when the
  original had one; edits
  copied into a fork cannot be reverted there, so reverting in a fork only walks back the fork's own edits. Not offered
  while a Code run is live, on the reply still being written, or for sessions run by an external CLI agent. API:
  `POST /api/v1/conversations/:id/fork` and `POST /api/v1/code/sessions/:id/fork` with `{ messageId }`.
- **Switch a chat's agent after it has started.** The agent badge in the chat header is now a menu: picking another
  agent changes the chat's system prompt, allowed tools, skills and Research's web search, and the next reply runs
  under it; earlier messages are kept. If you edited the chat's system prompt yourself, TurboLLM asks before replacing
  it. A chat's agent is now stored with the chat, so another device or a cleared browser shows the right one; a chat
  whose agent was deleted says so and lets you pick another. Chats made by a routine keep their routine's agent.
- **Skills on by default, and @skill mentions.** Each skill in the Skills library has an *On by default* switch, and
  new chats start with those skills on (not on Blank or an agent that brings its own skills). Typing `@` and part of a
  skill's name in the chat box offers it, and a message that names skills with `@` turns them on for that chat.
  `POST /api/v1/conversations` without `skillIds` starts with the defaults; an explicit list, even an empty one, wins.
- **Keenable web search.** A fourth built-in web search provider in *Customize → Built-in web search*, beside Tavily,
  Kagi and SearXNG. It works without an API key (with a key the limits are higher), and the settings say plainly that
  Keenable logs the query, the results and your IP for every request, with or without a key. Only the host can switch
  to or from Keenable. Tavily stays the default.
- **`turbollm --version`** (`-v`) prints the installed version and exits without starting anything.

### Changed

- **The MCP Web Engine** catalog entry installs version 1.2.1.
- **TurboLLM now needs its native core to start.** The core ships as a platform package (`@turbollm/core-*`) installed
  with `turbollm`. On a system outside the supported list (Windows x64 and arm64, macOS x64 and arm64, Linux x64 and
  arm64 on glibc 2.28 or newer or musl, Android arm64 in Termux), or an install made with `--omit=optional`, TurboLLM
  exits at startup and says the native core is not available, instead of starting without it.

### Fixed

- **A chat waiting on a tool approval no longer freezes the page.** Refreshing, or opening such a chat from the sidebar,
  showed no approval bar and stalled the whole page within seconds. It now shows the bar, and a long reply that thought
  for a while comes back noticeably faster.
- **Windows CUDA builds installed from another project's GitHub release** (such as Unsloth's portable build) that ship
  without NVIDIA's CUDA runtime no longer fall back to the CPU without saying so: TurboLLM fetches the official
  llama.cpp runtime for the same CUDA version and installs it beside the engine. If that runtime cannot be found, the
  engine installs with the missing-runtime warning, as before.
- **Updating the llama.cpp CUDA engine** no longer fails when the newest upstream release is missing its builds; it
  takes the newest complete one.
- **Building an engine in the app** no longer runs out of memory on machines with little memory for their number of CPUs
  (such as WSL2 or a container), where the build hung or stalled the machine. It now runs as many compile jobs as both free memory
  and CPUs allow, says how many in the build log, and `TURBOLLM_BUILD_JOBS` sets the number yourself.
- **fetch_url's guard against local addresses** now also refuses NAT64 addresses that point at a private or local
  IPv4 address, which on a network with DNS64 let a request reach the local machine or a cloud metadata service.
- **The API answers 400 with a reason**, not 500, for a malformed conversation, folder, agent or skill request body.

### Discord

- Hands-free voice (beta): switch it on in Settings → Voice and just talk; TurboLLM listens, answers out loud and listens again. With a model that can hear and speak, like LFM3-Audio, you hear its own voice as the reply comes in, and you can cut in at any time.
- Python in your chats (experimental): the model can analyse the files you attach, draw charts and hand you CSVs to download, in a locked-down sandbox that asks before every run.
- Fork a chat from any message, switch a chat's agent mid-conversation, turn skills on by default, and search the web with Keenable.
- Fixes for a page freeze while a tool waits for approval, for Windows CUDA builds that quietly ran on the CPU, and for in-app engine builds running out of memory.

## [1.15.2] - 2026-11-15

Voice: talk to a model and have it read its answers back, all on your machine.

### Added

- **Voice input.** A microphone in the chat box records a message and stops by itself when you finish speaking (or
  when you press Done). What happens to the recording depends on what you have:
  - **Speech-to-text with [whisper.cpp](https://github.com/ggml-org/whisper.cpp).** The recording is turned into text
    in the chat box, where you can fix it before sending. *Settings → Voice* sets it up: on Windows and Linux one click
    installs whisper.cpp's own release build (checked against a pinned checksum); on macOS, where whisper.cpp publishes
    no build, it uses the one Homebrew installs (`brew install whisper.cpp`); anywhere, you can point it at a
    `whisper-server` of your own. The Android app is meant to carry whisper.cpp inside the app (a matching TurboLLM-Android
    release is needed for that; this release only looks for it), so a phone would need nothing installed. Then download a model (Base is a good start, and its compact build on a phone;
    Tiny to Large v3 Turbo are listed, and a ggml file you put in the models folder yourself is offered too). whisper
    runs on the CPU unless you turn the GPU option on, starts when you first record, and stops again after ten minutes
    unused. With that Android release a GPU server comes too (a second, Vulkan build of whisper-server, for Android 9 and
    later), so the option is there as well; if the phone's graphics driver cannot run it, the recording is
    transcribed on the CPU instead and *Settings → Voice* says why.
  - **Models that hear audio.** A model that takes audio as input (Voxtral, Ultravox, Qwen-Omni and others on
    llama.cpp, found from the engine's own `/props`; a LiteRT-LM bundle with an audio encoder in the Android app) can
    be sent the recording as it is, so it hears your voice, not only your words. With both available TurboLLM asks
    after each recording, **Send as audio** or **Convert to text**, and "Don't ask again" (or *Settings → Voice*) makes
    one the rule. A voice message shows in the chat as a player, is kept with the conversation as a file, and is sent
    again with later turns so the model keeps the thread; a model that cannot hear gets a `[Voice message]` placeholder
    in its place.
- **Read aloud.** A speaker button on every reply reads it in your device's own voice, skipping code blocks and
  markup. *Settings → Voice* picks the voice and speed, and can read replies out as they are written: every reply, or
  only the replies to messages you spoke.
  - **In the reply's language.** The language of a reply is worked out on your device and it is read by a voice for
    that language: an answer in Spanish gets a Spanish voice, a Japanese sentence in an English answer a Japanese one,
    whichever language your system is set to. A voice you pick is used for its own language. *Settings → Voice* lists
    the languages your device can read; when a reply is in one it has no voice for, TurboLLM says so once and reads on
    with the voice it has (in the Android app, **Get voices** opens the speech engine's downloads).
  - **Offline voices by default.** Only voices that speak on your device are used. **Allow online voices** lets a
    voice made on its maker's servers fill in for a language your device lacks; the text of the reply is sent there,
    so it is off until you turn it on.
- **Speech-to-text API.** `POST /v1/audio/transcriptions` and `/v1/audio/translations`, in the shape of OpenAI's
  Whisper API (`response_format` json, text, srt, vtt or verbose_json; `language`, `prompt`, `temperature`), answered
  by whisper.cpp once it is set up. Until then these paths go to the engine as before.
- **Voice clips in the chat API.** `POST /api/v1/conversations/:id/messages` takes `audio` (WAV or MP3 `data:` URLs)
  beside `images`, and refuses it with 409 `audio_unsupported` for a model that cannot hear. `GET /api/v1/status`
  reports `model.audio` for a loaded model that can.
- **Python sandbox runtime** (Experimental, off by default: Settings → Experimental → Python sandbox; desktop only).
  The first step of the Python sandbox (GitHub #52). With the switch on, Download fetches Deno 2.9.6 and Pyodide 0.29.5
  with pandas, numpy, matplotlib, Pillow, sympy and their dependencies, about 77 MB once and about 130 MB on disk, into
  `runtimes/sandbox/` next to the config. Every file is checked against a size and SHA-256 shipped inside TurboLLM, and
  the install is all or nothing. Turning the switch off keeps the runtime; Remove deletes it. Nothing runs Python yet;
  that comes with the `run_python` tool.

- **Read PDFs in fetch_url** (off by default: Settings → Tools). With it on, a PDF fetched by the tool is read as text for the model; changing the setting takes effect without a daemon restart.
- **llama.cpp-tq3 engine**: a build-from-source Engines card for the TurboQuant weight formats.
- **MCP Web Engine** stdio tools added to the MCP catalog.
- **Built-in engines on Android**: the Android app's own engines (LiteRT-LM and llama.cpp CPU) appear as proper Engines rows, and Discover and onboarding pick models the active engine can read.

### Changed

- **The desktop app may use the microphone**, and only the microphone: a page asking for the camera or the screen is
  still refused. macOS asks for permission the first time you record.
- **Voice input needs a secure page.** Browsers give a page the microphone only over https or on the machine itself,
  so over plain http on your LAN the microphone button explains this instead of recording. Remote access (https) and
  the desktop and Android apps are unaffected.
- **Right-click menu in the desktop app.**

### Fixed

- **MCP over streamable HTTP** now completes its handshake correctly, so hosted MCP servers that rejected the old one connect.

### Discord

- Talk to your models: a microphone in the chat box transcribes with whisper.cpp, and models that can hear get your voice directly.
- Replies can be read aloud in your device's own voice, in the reply's language.
- New: read PDFs in the web-fetch tool, an experimental Python sandbox runtime, and a TurboQuant llama.cpp engine card.
- The desktop app gets a right-click menu, and hosted MCP servers connect more reliably.

## [1.15.1] - 2026-11-07

A scalability release: TurboLLM stays responsive with years of chats, many routines, several models and several open
windows. Nothing changes in how you use it, and existing data is upgraded in place on first start.

### Added

- **Retention** (Settings). Old routine-run chats and old Code sessions are pruned on a schedule, and per-request usage
  rows older than a retention window are folded into daily totals, so the database stops growing without bound. It is on
  by default and runs a minute after start. A run you continued, one waiting for an approval, a running one and a Code
  session whose worktree has unsaved changes are always kept; usage totals do not change.
- **Chat search finds any part of a word**, and the sidebar and routine run history load in pages as you scroll, so
  they stay fast with tens of thousands of chats.
- **Screens update as things happen.** The web app listens to one change stream instead of polling every screen: a
  rename, a model load, a download or a routine run shows up within a moment, and a hidden tab makes no requests at all.
  Idle traffic from a focused tab drops from about 72 requests a minute to 14.
- **Request size cap** (`gateway.maxBodyMb`, default 128 MB). A larger request to `/v1/*` gets a 413 instead of
  exhausting memory.
- **A model load that makes no progress for two minutes fails with a Retry button** (`engineLoadStallSeconds`)
  instead of waiting forever. A load that is still warming up is never cut off.

### Changed

- **Several models at once.** Every engine has its own request queue, an engine that is generating is never unloaded to
  make room, and a request that arrives while the only engine is busy or auto-tuning gets a retryable 503 with a
  `Retry-After` header. Engine requests no longer have a 10-connection or 5-minute limit. A new model is placed on the
  GPU with the most free memory.
- **New chat images are stored as files** next to the database instead of inside it, so the database stays small, and
  an image used in two chats is stored once. Images already in your chats stay where they are and keep working.
- **Streaming follows the client's pace.** A reply to a slow or stalled client no longer fills the daemon's memory; a
  connection with no reader for two minutes is closed.
- **Chat, routines and the public API share one generation loop**, so a fix to the loop now reaches all three.
- **Quieter background work.** Language servers in Code are pooled and exit when a session is archived, terminal output
  is flow-controlled, and engine logs rotate.

### Fixed

- Stopping or disconnecting an MCP server on Windows left the server process running; it is now ended with its
  wrapper.
- Retry after a failed model load could send the wrong model key.

### Discord

- TurboLLM now stays fast with a huge chat history: search finds any part of a word, and long lists load as you scroll.
- Old routine runs are tidied up automatically, and your usage totals stay exactly the same.
- Screens update live as models load and downloads progress, and a background tab no longer keeps polling.
- Running several models is steadier: a model that is answering is never unloaded, and a busy engine asks apps to retry
  shortly.

## [1.15.0] - 2026-10-31

### Added

- **LiteRT-LM in the standalone Android app.** The app now ships LiteRT-LM built in, a native port of `litert-lm serve`
  over the same runtime Termux users run through Python. It needs no Python, updates with the app, and shows up in the
  app's Engines screen beside the bundled llama.cpp engine. Contributed by @ciroprogamer (#281).
- **Download LiteRT-LM models from Discover.** A LiteRT-LM repo (e.g. `litert-community/…`) lists its `.litertlm`
  bundles in the repo view, a chosen bundle downloads as one file, a direct `.litertlm` link imports like a `.gguf`
  one, and model search is no longer limited to GGUF repos while LiteRT-LM is the active engine. Contributed by
  @ciroprogamer (#277).
- **Pause and resume downloads** (Models → Discover → Downloads). Pause a running or queued download, or use Pause all
  and Resume all. A paused download keeps what it has, also across a restart, and Resume continues from there. Cancel
  all leaves paused downloads alone; a paused or failed download's Discard deletes its partial file, and Cancel or
  Discard asks first above 50 MB. The Library shows one line while downloads are running, paused or failed ("2
  downloads running · 1 paused · 1 failed") with a Show link. Asking again for a file whose download is paused
  (Discover, Import from URL, onboarding) resumes it and says "Resumed" or "Already downloading".
- **Install a prebuilt engine from a GitHub release** (Engines → Add engine → From a GitHub release, or a card's
  Install prebuilt). Name a repo, or pick a known fork, and TurboLLM lists the newest release's builds for your OS, CPU
  and GPU, downloads the one you choose, checks it runs, and only then adds it. Release engines update from new tags
  with the same check-before-swap, and the install keeps going if you close the dialog, leave the screen or reload;
  opening it again shows its progress. Cancel stops it.
- **Default KV cache types** (Settings → Models & loading → Advanced, #288). Pick the K and V cache types a model
  loads with when it has none saved of its own: q8_0 roughly halves KV memory, q4_0 quarters it. Automatic keeps
  today's choice (f16, q4_0 on Android). The list is the selected engine's; a model on an engine without the chosen
  type runs at f16. Contributed by @shunya0 (#296).
- **Hide a model** (Models → Library, a model's ⋯ menu → Hide). It leaves the Library list and every model picker
  until you unhide it (Show hidden models under the list). A hidden model keeps its files and settings, still loads
  when something names it (an API client, a routine, `turbollm launch --model`), and the choice holds on every device.
- **Show models for every engine** (Settings → Models & loading, off by default) lists every model in the Models
  screen, the pickers and the gateway's `GET /v1/models`, also those the selected engine is not expected to run. A
  model still loads only on the selected engine; if that engine can't load it, you see the engine's own error.
- **Search in the "Load a model" picker** (Chat, the Code composer and the terminal toolbar). Type to filter by name,
  quant, machine or repo; arrow keys and Enter pick a model. Clicking a model now closes the picker.
- **Tool-call approvals in chat wait a set time** (Settings → Tool permissions → Wait for an answer, 30 minutes by
  default, 0 waits forever). A call set to Ask that gets no answer in time is not run, the chat says so, and the reply
  goes on as after a Deny. Code's ask mode still waits until you answer.
- **API additions for apps and scripts.** `GET /api/v1/conversations/:id` reports `runningReplyId` and `compacting`,
  and each row of `GET /api/v1/conversations` reports `running`. `GET /api/v1/conversations/:id/stream` follows a
  chat's running reply from any page or device, and `POST /api/v1/chat/stop` takes the `messageId` of the reply to
  stop. `GET /api/v1/activity` now covers model loads, auto-tune, skill writing, title and memory calls, approval waits
  (in `waiting`), downloads and a status summary. `GET /api/v1/status` reports `poolModels` and `serving`. `POST
  /api/v1/daemon/flush` writes the database to disk at once. `GET /api/v1/code/sessions/:id` reports `compacting`, and
  each agent of `GET /api/v1/code/agents` reports `installing`.

### Changed

- **API keys are now required in more places when TurboLLM is reachable from other devices.** If you run TurboLLM
  on your LAN, behind Tailscale Serve or Cloudflare Access, or in Docker, check this one:
  - `--addr 0.0.0.0` (or any non-loopback `daemon.host`) now makes LAN clients present the API key, as `--help` always
    said. Before, that bind had no key check at all unless LAN access was also switched on in Settings.
  - A keyless device on an open LAN, a Tailscale Serve identity or a Cloudflare Access login now needs a real API key
    to delete a model, download from a URL, add or choose a model folder, start an engine with its own flags or model
    paths, add, edit or delete an MCP server, use MCP tools in a chat, agent or routine, save a skill, purge an engine
    or delete a build, or install the ComfyUI gate node. The web app asks for the key when this happens.
  - A remote-access token without "Load models" can no longer swap in a model that isn't loaded (it gets a 503); it
    still uses the models that are loaded. A remote-access token can now chat from the web UI.
  - Browser writes to `/api/*` from another website, or another localhost port, get a 403, and the UI can no longer be
    shown inside a frame. A reverse proxy on the same machine that forwards to 127.0.0.1 under its own public host name
    is no longer trusted as local; give it a key.
  - On Android, other apps on the phone are treated like LAN devices and need a key.
  - `config.json` and its backup are readable by your user only, and saved MCP environment values are no longer sent
    back to the browser (the edit form shows them masked).
- **Docker: the Compose files use host networking on Linux.** `docker-compose-nvidia.yaml` and
  `docker-compose-amd.yaml` now set `network_mode: "host"` instead of publishing port 6996, so the host's browser
  counts as local (the workspace and folder browsers work), and they mount `~/workspace` into the container for Code.
  The AMD image adds Vulkan packages and an `HSA_OVERRIDE_GFX_VERSION` setting for consumer GPUs. The images run
  `tini` as PID 1, and each container now mints its own API key on first start (the image build used to bake one key
  into every container). Contributed by @ahmadteeb (#292).
- **A chat reply runs in the daemon, not in the page.** Closing, reloading or leaving the page, Android's Back or a
  dropped connection no longer stops a reply, a Regenerate or a Save & Resend, or their tool calls and approvals. A
  page that opens the chat again, on this device or another, shows the reply live with its Stop button. Stop, Eject,
  deleting the chat, stopping the engine, and losing LAN or remote access still stop it, and so does revoking the key
  the reply was sent with. The text-classification playground's runs work the same way and gain a Cancel button.
- **A model's Load settings save only what you changed.** Load, Save, Remember these settings, Save as… and Auto-tune
  used to save the whole panel, so the first save froze every default (context 8192, GPU layers 99, the default
  sampling) and later changes to Settings → Model Defaults never reached that model again. Now only the controls you
  moved (plus what Auto-tune measured) are saved. Older saved values that equal the defaults count as not set.
- **Desktop app: closing the window keeps TurboLLM running** on Windows and Linux, with a tray icon (Open TurboLLM,
  Quit TurboLLM), so replies, Code runs, downloads and auto-tunes go on. Quit from the tray or the app menu stops it as
  before and installs a downloaded update. On a Linux desktop with no tray icons, closing minimizes instead. The app
  no longer opens a browser tab on launch, opens links in your system browser instead of an in-app window, runs as a
  single instance, and starts on the port saved in Settings.
- **LiteRT-LM models use their own defaults, and your settings reach them.** Backend Auto now uses the backend the
  bundle declares; the context is the bundle's own unless you set one; the bundle's own sampling is shown and used,
  and the sampling, penalties and stop strings you set are sent with each request. Thinking controls (chat, Code,
  Claude Code) now reach `.litertlm` models, and a bundle with a vision or audio encoder is treated as a vision or
  audio model. Models whose template supports tools now get the chat's tools (web search, fetch, MCP, skills) when
  they fit in the context, and past reasoning is sent the way the model's template expects. Top K 0 means "no limit",
  and Min P is no longer offered (LiteRT-LM has none). The chat says when a setting can't be applied.
- **LiteRT-LM through the gateway:** `tool_choice: "none"` sends no tools, a forced tool call (`"required"` or a named
  function) gets a 400 because LiteRT-LM can't force one, and parameters `litert-lm serve` ignores (`min_p`, `stop`,
  penalties) are named in an `X-Unapplied-Parameters` response header. An Anthropic client's `tool_choice: {"type":
  "none"}` is now "none" on every engine.
- **Gateway:** `GET /v1/models` (what Claude Code's `/model` shows) leaves out models the selected engine can't run,
  unless Show models for every engine is on. Thinking "Off" in a Code terminal session now really turns thinking off
  (it used to remove the cap), and `/v1/messages` honours `thinking: {"type": "disabled"}`. Streaming OpenAI clients
  get the usage chunk only when they ask for it, and a stream the engine cut off ends with an error instead of a
  normal finish.
- **One TurboLLM per data folder.** A second `turbollm` on the same data folder is refused, even on another port (it
  used to run alongside and share the database). Give it its own `--config` if you really want two.
- **A Settings restart started from a terminal stays in that terminal.** Ctrl+C, `docker stop`, `turbollm --stop` or
  closing the terminal still ends it, and the new daemon's output (a fresh `--print-token` included) appears there;
  `restart.log` is no longer written. A restart stops running Code turns and pauses running downloads.
- **Code:** what an agent's bash command starts in the background keeps running until its session is archived or
  deleted, or TurboLLM stops. Closing a Code terminal, or its shell exiting, ends everything started in it, `nohup`
  jobs included. A repository's own pi extensions (`.pi/extensions`) no longer load, since that ran the repo's code
  inside TurboLLM with no approval. ssh no longer asks for a passphrase or host key in TurboLLM's terminal during a
  git push; it uses the desktop's askpass dialog or fails at once.
- **Android app:** it reports its GPU to TurboLLM directly, keeps the model loaded and the phone awake during any
  engine work (loads, auto-tune, skill writing, a reply's title), keeps running while LAN, remote access or Turbo Link
  is on, and no longer checks npm for updates (it updates through the app).

### Fixed

- **Nothing TurboLLM starts outlives it.** Engines and their workers, extra loaded models, tunnels and the
  `tailscale` CLI, routine runs, agent CLI installs, MCP and language servers, engine builds and installs, probes, the
  export browser and the Code agent's searches now stop when TurboLLM stops, by any means, including a crash or a
  kill. Some used to run on forever. On Windows, their own children end too. git gets a moment to drop its locks, so
  `.git/index.lock` no longer blocks the next command.
- **TurboLLM shuts down gracefully** when you close the terminal it runs in, press Ctrl+C (or Ctrl+Break on Windows)
  under `npm start`, or Quit the desktop app on Windows; all of these used to end it at once. If the desktop app
  crashes, its daemon shuts down by itself, and reopening the app right after a Quit waits for the old daemon. A
  Settings restart under `npm start` works again.
- **Chat replies are saved correctly when they're cut short.** A Stop, or closing the page, saved the reply as
  finished (and still ran a tool call it was streaming); it is now saved as stopped and no tool call starts. A reply
  running when TurboLLM stops or restarts is saved as stopped with the text it had, and a reply's text is saved every
  10 seconds while it streams, so a crash keeps most of it. An empty cut-off reply reads "Generation failed or was
  stopped." A reload keeps the chat that was open.
- **Android: chats are no longer lost when the app is closed.** Chats are written to disk about a second after they
  change instead of every 10 seconds, and on Quit. A kill mid-write can no longer leave a broken database that loses
  every conversation, a clean shutdown now saves at all, and deleting a conversation removes all of its data.
  Contributed by @giveen (#283).
- **The idle timeout counts from the model's last use**, not from when it was loaded, so a model in active use is no
  longer unloaded between two replies. It also no longer unloads a model during a compaction or a reply's title and
  memory calls.
- **TurboQuant installs and updates are reliable.** An install whose GPU backend doesn't actually load (for example
  the Windows CUDA 13.3 archive, or an old driver) no longer silently runs on the CPU: TurboLLM checks the devices the
  build sees and moves on to the next build (CUDA 13.3 → CUDA 12.4 → Vulkan → CPU). The update check picks the newest
  release by version and can't offer an older one, a failed download or offline check leaves the working engine in
  place, a failed `nvidia-smi` no longer swaps a working CUDA build for Vulkan, an update is no longer offered forever
  after it's installed, and downloads are checked against GitHub's published sha256 where one exists. CUDA is detected
  on 600-series NVIDIA drivers. Contributed by @giveen (#284).
- **Downloads:** an `hf.co` link now downloads like a `huggingface.co` one, so gated models work from the short domain
  (contributed by @shunya0, #295). Your Hugging Face token is now sent only to Hugging Face, never to another download
  host. A resumed file that changed on the server starts over (or stops with a clear message for Hugging Face) instead
  of being spliced together, and Hugging Face downloads stay on the version they started from. A `.gguf` the server cut
  short is no longer marked done. A full disk says "Storage is full" and keeps the partial file. Dismiss all no longer
  deletes a failed download's partial file, Cancel leaves no empty `.part` behind, a stalled download stops showing
  its last speed, and a server that closes connections no longer crashes TurboLLM. Onboarding finds its download again
  after a closed tab or a restart.
- **LiteRT-LM errors say what went wrong.** A load failure or a refused request now shows `litert-lm serve`'s own
  reason instead of "fetch failed" or an HTML error page, and errors the engine sends mid-stream reach the chat instead
  of an empty message. Extension runs and routines show the engine's reason on every engine. Writing a skill with no
  model loaded, or one the engine refuses, now says why, and LiteRT-LM models can write skills. The context slider
  stops at the bundle's real limit, read from the file. Install no longer redoes a finished LiteRT-LM environment, and
  does redo a broken one for every Python engine.
- **Hardware readings:** RAM usage counts the page cache as available, which made Linux and Android machines look
  nearly out of memory. Auto CPU threads use the performance cores on phones and other big.LITTLE arm64 CPUs. On
  Android, the CPU name, core count, CPU usage and GPU load are read correctly.
- **A finished auto-tune result survives** Eject, loading a model, a restart or Quit; the results dialog offers it the
  next time you open that model. The VRAM estimate no longer counts a non-unified KV cache once per parallel slot.
- **Code:** Code terminals open on macOS (they failed with "posix_spawnp failed."). An agent terminal still printing
  with no tab open is no longer killed after 5 minutes. A running /compact shows on a reopened page and blocks a new
  turn until it ends. An agent CLI install shows "Installing…" after a reload and only runs once. The agent picker no
  longer hangs when an agent CLI's `--version` never answers. Committing a large new folder works on Windows, and
  worktree branch names are always ones Git for Windows can create.
- **An empty model picker says why** ("N hidden: the selected engine can't run them…" or "Download one in Models →
  Discover."), instead of a faint "No models found".
- The web app keeps working while the browser reports itself offline (Wi-Fi off with TurboLLM on the same machine).
- `fetch_url` can no longer be tricked into reaching TurboLLM's own API or your local network through DNS rebinding
  or a redirect.
- `/v1/messages` (Claude Code and other Anthropic clients) no longer drops a user turn that holds only a PDF or an
  empty content array; content the model can't read is replaced with a short note so the conversation can go on.
- Extension API: appending a message with `generate: false` to a chat that is answering is refused with 409
  `run_active`, like every other change to that chat.
- Desktop app: a port changed in Settings is kept when the app starts again (`TURBOLLM_PORT` still wins).
- Turbo Link's list of linked machines no longer shows remote-access tokens.
- KoboldCpp starts on the CPU on a machine with no GPU or with GPU layers 0, instead of failing at launch.
- Remote access: ngrok with a reserved custom domain connects instead of timing out.
- Updates: "Update & restart" works for npm installs on Windows, and Termux installs now see and apply updates.
- `--addr` accepts IPv6 addresses (`--addr [::1]:6996`), and clients reach a daemon bound to `::1` or another
  loopback address.

### Discord

- **Downloads can be paused now.** Pause one (or all), close TurboLLM, come back later and hit Resume. It picks up
  where it left off. LiteRT-LM models can also be downloaded straight from Discover.
- **Chat replies keep going when you close the tab.** The reply finishes in the background, and opening the chat again
  (even on another device) shows it live. On Windows and Linux, closing the desktop app's window now keeps TurboLLM
  running in the tray, so downloads and long replies aren't cut off.
- **If you share TurboLLM on your network, it asks for the API key in more places now.** Things like deleting models,
  adding MCP servers or downloading from a link need a key from other devices. The Docker setup also changed a bit
  (it uses host networking on Linux now), so check the compose file if you run it that way.
- **LiteRT-LM runs inside the Android app now**, no Termux needed, and lots of LiteRT-LM fixes landed on every
  platform. Thanks to @ciroprogamer, @giveen, @shunya0 and @ahmadteeb for contributing to this release.

## [1.14.5] - 2026-10-04

### Added

- **LiteRT-LM engine (experimental).** Google's on-device LLM runtime ([LiteRT-LM](https://github.com/google-ai-edge/LiteRT-LM))
  is now an engine you can install from Engines. The install is a small pip environment with no PyTorch or CUDA.
  It runs single-file `.litertlm` models (Gemma, Qwen3, Phi-4-mini, …), which the library now finds on disk, on the CPU or the GPU.
  Builds exist for Windows x64, Linux x64/arm64, macOS on Apple Silicon and Android (arm64 / x86_64). On Android it
  runs only when TurboLLM itself is started from Termux with `pkg install python`, because the standalone Android
  app has no Python. A model's settings page has a Backend choice (Auto / CPU / GPU), plus context length, CPU threads,
  port and custom flags. Choose GPU to force it on a device whose GPU can't be detected; choose CPU if a model won't
  load on the GPU. LiteRT-LM only loads a model on its first request, so TurboLLM sends a one-token request while
  loading, and a broken bundle or an unusable GPU shows up as a load error with the runtime's own message, not as a
  start that never finishes. The first load of a model can take a minute or more. Chat tools aren't offered on this
  engine yet. Prefill speed is estimated from prompt tokens and time to first token, because LiteRT-LM reports no
  timings. Contributed by @ciroprogamer (#271).

### Fixed

- **A model that fails to load on MLX, MLX-VLM, Rapid-MLX, vLLM or SGLang now keeps its real error.** TurboLLM read the
  load error from the engine's log, then stopped the engine, and the stop overwrote it with "The engine process
  exited unexpectedly." The load error is now what you see.

### Discord

- **New engine: LiteRT-LM (experimental).** Google's on-device runtime, for `.litertlm` models like Gemma and Qwen3.
  A small install with no CUDA or PyTorch, on the CPU or the GPU, on Windows, Linux, Apple Silicon Macs and Android via
  Termux. Thanks to @ciroprogamer for contributing it.

## [1.14.4] - 2026-10-04

### Added

- **Add your own engine by uploading its .zip.** In the Add-engine flow, "Upload a .zip…" now sits beside
  "Choose folder…": pick a fork's release archive and TurboLLM searches it at any depth for `llama-server`,
  extracts the binary together with the runtime libraries it needs (`.dll` / `.dylib` / `.so` and versioned
  sonames, found anywhere in the archive, symlinked library chains included), and probes it — the same
  confirm-and-register step as a folder. The files land under TurboLLM's own engine storage as
  `engines/build/<zip-name>/`, laid out flat so the Windows loader and the library search path the engine
  already launches with resolve them — including on Termux/Android — and the engine's Delete button removes
  them, exactly like a self-built engine. Re-uploading a same-named zip updates that engine in place, and a
  failed or wrong-platform re-upload leaves the working install untouched. Official llama.cpp Windows zips
  work (a CUDA build without the separate cudart zip gets a clear warning); on Linux, macOS, and Termux the
  official release assets are `.tar.gz`, so there it covers fork zips. The packaged Android app declines with
  a clear message (its OS forbids running downloaded binaries). Corrupt, encrypted, or oversized archives
  fail cleanly and never leave a half-installed build behind.

### Fixed

- **Copy buttons now work when TurboLLM is opened over your network or through a tunnel.** Browsers only allow
  the clipboard on HTTPS or on the machine itself, so from `http://192.168.x.x:6996` every Copy button (chat messages,
  code blocks, share links, the build commands, the API endpoint in onboarding, and the rest) silently did nothing.
  They now fall back to a selection-based copy that works on plain http and puts the text on the clipboard of the
  device you clicked on, not the computer running TurboLLM.

### Discord

- **Add your own engine from a .zip.** In Add engine, choose "Upload a .zip…" and TurboLLM finds and sets up the
  llama-server inside it, runtime libraries included.
- **Copy buttons work over your network.** Opening TurboLLM from another device on your LAN or through a tunnel no
  longer breaks Copy; it copies to the device you are on.

## [1.14.3] - 2026-09-30

### Added

- **Find in chat** (GitHub #52). Press Ctrl/Cmd+F in a chat, or use the new search button in its header, to search
  that conversation. It shows "3 of 17", Enter (Shift+Enter goes back) or the up and down buttons jump between
  matches, and Esc closes it. Matches are highlighted in place, phrases are found even where the text is bold, code or
  otherwise formatted, new text that streams in is picked up, and it works on phones through the button. It searches
  what is on screen, so open a collapsed thinking block to search inside it. A very common search counts up to 10,000
  matches ("1 of 10000+").
- **Name a Code session when you start it.** The launchpad has an optional "Session name" field. A name you give is
  kept: the automatically generated title no longer replaces it after the first reply. Leave it empty and the session
  is named after your task as before.

### Changed

- **An open thinking block now grows with the reasoning** instead of scrolling inside a small fixed box, so a fast
  model's reasoning can be skimmed as it streams. Drag its bottom edge to set a size: it is remembered, shared by
  every thinking block, and the newest text stays in view while it streams. It still starts collapsed, and the "hide
  thinking" setting is unchanged.
- **Windows installer: a running TurboLLM gets about a minute to close**, retried automatically, before the installer
  asks you to close it. If it still can't, what the installer found running is written to
  `%TEMP%\TurboLLM-installer-diagnostic.log`.

### Fixed

- **Windows: updating TurboLLM no longer stops at "TurboLLM cannot be closed"** (GitHub #250). An update removes the
  old version by first moving its files into a temporary folder, and a few files deep inside the bundled daemon ended
  up with paths longer than Windows' 260-character limit there. The move failed on the same file every time, so the
  update stopped even with nothing running, and Retry could never help. The installer now deletes that folder first,
  with a delete that works past the limit; the update installs a fresh copy. A few files in the new version are still
  that deep, so the file-copy step can still show the same message once; Retry there goes through.
- **Renaming a Code session before its first reply finishes now keeps your name.** The automatically generated title
  used to replace it when that first reply completed. Names are also kept to one line of at most 120 characters.

### Discord

- **Windows update fix.** Updating TurboLLM no longer stops at "TurboLLM cannot be closed" when nothing is running. The
  cause was over-long file paths inside the old install; the installer now clears them first.
- **Thinking blocks are resizable.** Drag one's bottom edge to the size you like and every thinking block remembers it.
- **Name a Code session when you start it.** The launchpad has an optional "Session name" field, and a name you give
  is kept.

## [1.14.2] - 2026-09-27

### Added

- **A "Text classification" category in Models → Discover.** Jev (NLI) and Laya models are both text classification
  models, so one chip beside the sort menu now finds both, whichever chat engine is active. It lists only what
  TurboLLM can run: a Laya bundle, or an NLI cross-encoder confirmed from its own `config.json`. Sentiment and
  toxicity classifiers, and repos with no `.safetensors` weights, are left out. Each row shows the runtime it loads on
  (Laya engine or vLLM).
- `GET /v1/models` marks these models with `"task": "text-classification"`. `kind` (`jev` or `laya`) is unchanged.
  `GET /api/v1/status` gains `textClassification`, beside `jev` and `laya`.
- **A Form view for the text classification playground's `questions` field**, beside the existing JSON view, with a
  toggle to switch between them. Form shows one card per question — an id, a type (Yes/no, Pick one, Scale),
  instructions, and type-specific fields: an optional "what does yes look like" for Yes/no, an option list for Pick
  one, and an ordered, reorderable level list for Scale. The JSON text stays the single source of truth; editing a
  question through the form re-serializes the whole `questions` object, so an untouched question never disappears but
  can still pick up a dropped `criteria.false`, an empty string for a `null` description, or (for a purely numeric id)
  a different position in the object, JavaScript's own key order. Two questions sharing an id, or two options sharing
  a name, are flagged right on the card and block Run, and are held back from the saved draft, instead of silently
  dropping a question or option the moment the clash appears.

### Changed

- **Desktop app on macOS and Linux: stopping the daemon from outside the app now closes the app.**
  For example, `turbollm --stop` in a terminal used to leave the window open with no daemon behind
  it.
- **Jev and Laya are now presented as one thing, "text classification".** The playground, the Models badge, the
  ready toast, the switch-model menu and the error messages all say so. The playground moved to
  `/workspace/text-classification`; the old `/workspace/jev` address redirects to it. A Jev model still takes the
  Workspace over while it is loaded, and a Laya model still loads beside your chat model.
- **The playground is a real Workspace tab.** A **Text classification** tab sits under Chat, Code and Routines
  whenever your library holds a text classification model, and stays after you eject it. This replaces the
  "Open playground" link that used to sit under the tabs. The playground's left column has the same tabs and lists
  your text classification models with Load and Eject; with none loaded it says so and lets you load one.

### Fixed

- **Windows installer: closes a running TurboLLM itself** (GitHub #250). Installing a new version while
  TurboLLM was open could stop at "TurboLLM cannot be closed", and Retry did not help. The installer and
  the uninstaller now close TurboLLM without asking first, and also stop any TurboLLM background process
  still running from the install folder, which could outlive the window and keep its files locked. If
  that still fails (for example when TurboLLM was started as administrator), the same message appears:
  close TurboLLM yourself and click Retry, which runs the whole automatic close again.
- **Desktop app: quitting after a daemon restart now stops the daemon too.** Restarting the daemon
  from Settings used to start the new daemon as a separate background process the app lost track
  of, so it kept running after you quit TurboLLM, holding port 6996 and files in the install
  folder (a likely cause of the installer's "TurboLLM cannot be closed" message,
  [#250](https://github.com/mohitsoni48/TurboLLM/issues/250)). The app now starts the restarted
  daemon itself and stops it when you quit. Restarting from a terminal (`npx turbollm` or a global
  npm install) is unchanged.
- **A Laya model could be picked where a chat model is required.** A routine and the `create_routine` tool refused a
  Jev model but accepted a Laya one, `turbollm launch` (also with `--model`) offered a Laya model to a coding agent,
  and `list_models` didn't mark it. All of them now treat both as text classification models.
- **The text classification playground's `questions` and `state` fields didn't reformat on their own.** Leaving a
  field now tidies valid JSON automatically, the same reformat the Format button already ran — except where that
  reformat itself would change what's sent: a `state` field holding a bare number, boolean or `null`, or text with a
  repeated object key, is left as typed until Format is clicked on purpose.
- **Tab, in either field, moved focus to the Format button instead of indenting.** Tab now inserts an indent, as in
  a code editor; Shift+Tab still moves focus backward.
- **An answer card didn't show which question it answered.** Two yes/no questions read identically ("0.945
  entailment probability") with nothing on screen to tell them apart. Every card now shows its question's id.
- **A Laya-shaped repo that actually names another runtime library was still offered as a Laya download.** An MLX,
  ONNX, CoreML or ggml port of a Laya checkpoint can match the same root file layout; it's now recognized from its
  Hugging Face `library_name` and excluded, the same way other non-Laya libraries already were.

### Discord

- **Jev and Laya are now one thing in the app: "text classification".** Find either kind from one chip in Discover,
  and switch to it from a real tab beside Chat, Code and Routines.
- **The questions you ask it can now be built with a form** — dropdowns and text fields — instead of hand-written
  JSON only. Switch between Form and JSON any time; both stay in sync.
- A batch of playground polish: JSON reformats itself when you tab away, Tab indents instead of jumping to a button,
  and every answer now shows which question it's for.
- **Windows installer users:** updating TurboLLM while it's running no longer gets stuck at "TurboLLM cannot be
  closed" (GitHub #250).

## [1.14.1] - 2026-09-25

### Added

- **Laya decision models** ([convaiinnovations/laya](https://huggingface.co/convaiinnovations/laya), Apache-2.0).
  Laya is a System One model: give it a state and typed questions (`noul`, `choice`, `score`), and it answers with
  calibrated probabilities in one forward pass, in 100+ languages.
  - A new **Laya engine** runs it (Engines page; Windows, macOS and Linux, on CPU, NVIDIA or Apple GPU).
  - `POST /v1/systemone` and the playground answer with a Laya model exactly as they do with a Jev one. The response
    adds `routing`, which names the checkpoint that answered (English or multilingual).
  - A Laya model always loads on the Laya engine, beside your chat model, whichever engine is active. Chat stays
    available, and the Workspace sidebar links to the playground while it is loaded.
  - Search for "laya" in Discover to find it. Its download fetches the English and multilingual checkpoints
    (~1.5 GB).
  - The GGUF conversions of Laya on Hugging Face use a separate runtime (`ggmlc`) that llama.cpp can't load. They are
    marked as not loadable and point you at the model that runs.

### Fixed

- **A model loaded in its own slot beside the chat model (an embedding model, for example) can no longer be deleted
  while it runs.** Delete now asks you to eject it first, as it already did for the chat model. Before, the check
  only looked at the chat model's slot.

### Discord

- **TurboLLM now runs Laya**, an open decision model. Ask it yes/no, pick-one and rating-scale questions about any
  text, and get calibrated answers in a fraction of a second, in 100+ languages.
- It runs beside your chat model on its own engine, on any OS, on your CPU or GPU. Install it from Engines, then
  search "laya" in Discover.
- Try it in the playground, or call `POST /v1/systemone` from your own code.

## [1.14.0] - 2026-09-22

### Added

- **Prompt cache RAM setting.** llama.cpp keeps finished prompts in RAM (up to 8 GB by default) so
  returning to an earlier conversation skips re-processing. A new **Prompt cache RAM (MiB)** field in a
  model's Advanced settings caps that (`--cache-ram`), and `0` turns it off to free the memory. It is
  blank by default, so nothing changes until you set it. Shown only on engines that support the flag.
- **Jev models: ask structured questions about anything, locally.** TurboLLM now recognises NLI
  cross-encoders (such as OpenJev) and runs them through vLLM. `POST /v1/systemone` takes a piece of
  content and a set of questions — yes/no, pick-one, or a position on a scale — and answers each one
  (a number for a yes/no question, probabilities plus a confidence for a pick-one or a scale) in the
  same field names as the public System One API, so a client written for that shape only changes its
  base URL and key. `POST /v1/classify` and `POST /v1/rerank` are there too for raw
  premise/hypothesis work. While a Jev model is loaded, Workspace becomes the **Jev Playground**: a
  state editor and a questions editor that *are* the request, Ctrl/Cmd+Enter to run, the answers per
  question, the raw response and a copyable `curl`. The answers are the model's NLI entailment
  scores, not a calibrated decision model, and the docs say exactly how each number is computed. A
  Jev model loads with an 8,192-token limit per request by default. Downloading one is easier too: a
  Hugging Face repo that keeps several checkpoints in subfolders now lists them one per row.
  Full guide: https://turbollm.dev/docs/jev

### Changed

- **`/v1/rerank` now belongs to Jev models.** TurboLLM serves it itself instead of passing it
  through to the engine, so a llama.cpp reranker is no longer reachable on that path.
- **An NLI cross-encoder already in your library is now treated as a Jev model.** It is no longer
  listed as an embedding model and no longer answers `/v1/embeddings`. Loading it from Models now
  replaces the model in the main slot instead of loading beside your chat model. A request through
  the gateway that names it can still load it beside a chat model, when Keep-N is 2 or more and
  there is room.

### Fixed

- **vLLM loads again under WSL.** Recent vLLM releases start with a new model runner that needs
  pinned memory, which vLLM switches off under WSL. Every model failed before loading anything, with
  `RuntimeError: UVA is not available`. On WSL, TurboLLM now starts vLLM with its previous model
  runner, which works there. Native Linux is unchanged. If you set `VLLM_USE_V2_MODEL_RUNNER`
  yourself, your setting is kept.

### Discord

- 🧠 **New: ask structured questions about any text, locally.** Load a Jev model (like OpenJev) and
  TurboLLM turns Workspace into a playground for `POST /v1/systemone` — send content plus a list of
  yes/no, pick-one, or scale questions, get back the answers with probabilities and a confidence
  score. Same field names as the public System One API, so an existing client mostly just points at
  your local TurboLLM.
- The playground is now two plain JSON editors — the request you send *is* what's on screen, with a
  copyable `curl` and the raw response right beside it.
- 🐛 Fixed: vLLM couldn't start at all under WSL on recent versions — that's sorted.
- Also in this release: a Prompt cache RAM setting to cap how much RAM llama.cpp keeps for finished
  conversations.
- Full guide: https://turbollm.dev/docs/jev

## [1.13.7] - 2026-09-19

### Fixed

- **A build that could only end in "Name already in use" no longer compiles for 15 minutes first.**
  If the name you gave a build already belonged to a different engine, TurboLLM built the whole
  thing and only then refused to register it. It now checks before it starts: the request fails in
  well under a second, says which engine holds the name, and, when that engine is another branch of
  the same repo, explains that a different branch is a separate engine and needs its own name. It
  only refuses when it is certain the build would not replace that engine, so a rebuild of the
  engine you already have is never blocked.
- **Rebuilding an engine while it is running now tells you to stop it first.** A rebuild replaces the
  engine's files, so doing it under a loaded model used to end in a raw "file in use" error from the
  operating system. It now stops before touching anything and names the engine to stop.
- **A Disabled engine you built from its card can be turned back on, and old-layout builds are found.**
  The card looked for the engine's build folder but forgot which branch it was built for, so Enable
  registered it as a different one. It now re-registers the engine with the branch its folder was
  really built for. A build made by an older version under the previous folder naming (Solar Open 2
  was one) also shows as installed again instead of "not installed." Engines pinned to an exact
  commit or patch, like Solar Open 2, now keep that identity when you Enable them, so their card
  recognises them afterwards instead of still saying "not installed."
- **The branch dropdown could show one branch while a build used another.** When an engine's default
  branch wasn't known and the fetched branch list didn't include it, the dropdown displayed the first
  branch in the list, but the build request went out with no branch at all. The same thing happened
  after typing in the branch search box: a search that didn't match the selected branch made the
  dropdown display the first match while the build still used the previous selection. The branch the
  build will use is now always in the list and always the one shown, and the "N of M" count no longer
  counts it twice.
- **Unusual repository addresses and engine paths are now safe.** A malformed repository address could
  point a build at a folder outside its own build folder, and an engine registered with an unusual
  binary path could make "delete files" select a whole folder of builds instead of just its own.
  Build folder names are now always a single, real folder name.
- **vLLM and SGLang were still misdiagnosed on macOS and less common systems.** uvloop ships macOS
  builds, so a failed check on a Mac is a broken environment, not "cannot run on macOS," and the
  message now says so. Only Windows is reported as unable to run them. The message calls Linux a
  supported platform, says only that uvloop itself supports macOS (both engines are experimental or
  unsupported upstream there), and describes any other system as unverified. The error detail in the
  message is also shortened and shows your home folder as `~`.

### Discord

- 🔧 **Engine builds:** if the name you picked already belongs to another engine, TurboLLM now tells
  you right away and names it, instead of compiling for a quarter of an hour and then failing.
- 🔧 **Engine rebuilds:** rebuilding an engine that's currently running now asks you to stop it first,
  rather than failing with a file-in-use error.
- 🔧 **Engine cards:** a disabled engine you built from its card can be re-enabled on the right
  branch, and older builds are recognised again.
- 🔧 **vLLM / SGLang on Mac:** the error message no longer wrongly says it can't run on macOS.

## [1.13.6] - 2026-09-19

### Fixed

- **Rebuilding an engine could still fail with "Name already in use."** v1.13.5 fixed one cause of
  this, but not the one most people hit. An engine added through **Add via git repo** with the
  branch left blank ("build the repo's own default branch") was registered with no branch on
  record, while the **Rebuild** action on that same engine always sends the branch explicitly
  (`main`, for example). The two never matched as the same engine, so the old entry was never
  replaced and kept its name, which blocked the rebuild after a full, successful compile. A blank
  branch is now resolved to the repo's real default branch before comparing, so rebuilding the
  default branch finds the engine it should replace. A build of a different branch still gets its
  own entry, and if the default branch can't be looked up, a blank branch is never treated as a
  named one. (If a Rebuild targets a branch other than the repo's default, it is a different
  engine and still needs its own name.)

- **Building Prism (and other engines whose default branch isn't `main`) could fail with "Remote
  branch main not found."** The branch dropdown showed the right branch (`prism`), but the build was
  sent with `main`. The card picked its default branch once, when it first appeared on the Engines
  page. If its catalog entry hadn't loaded yet at that moment, it locked in `main` and never updated,
  while the dropdown kept showing the correct one. It only affected engines whose default isn't
  `main` (Prism, the `master` ones, concedo), and only when the page loaded in that order. The
  default is now worked out fresh each time, and only a branch you pick yourself is remembered.
  If an engine has no known default branch, no branch is sent at all and git uses the repo's own
  default, instead of a guessed `main`. Every engine in the catalog was checked against its real
  repository, and each one's default branch is correct.
- **An engine you built from its own card wasn't recognised by that card afterwards.** After a
  successful build (Prism, or ik_llama.cpp after a Rebuild) the engine registered fine, but its card
  kept offering "Build from source" and couldn't Rebuild, Disable or Delete it. The card only
  recognised engines that had been recorded with no branch at all. Cards now recognise their engine
  whether the branch was left blank or recorded as the default, and an engine on any other branch
  stays its own entry. If you have two builds of the same repo, the card manages the one built on the
  default branch and the other appears under your custom engines.

### Discord

- 🔧 **Engine rebuilds:** rebuilding an engine you added from a git repo could finish compiling and
  then fail with "name already in use." That's fixed. Rebuild now replaces the old entry.
- 🔧 **Prism and similar engines:** building some engines could fail instantly with "remote branch
  main not found," even though the right branch was selected on screen. Fixed.
- 🔧 **Engine cards:** an engine you built from its card (like Prism) is now recognised by that card,
  so you can Rebuild, Disable or Delete it from there.

## [1.13.5] - 2026-09-18

### Fixed

- **vLLM and SGLang no longer blame a broken local install on "this platform isn't supported."**
  The preflight check that probes whether the Python environment can actually import `uvloop`
  treated *any* failure the same way — "vLLM/SGLang cannot run on Linux," even though Linux is
  uvloop's primary supported platform with real prebuilt wheels. A stale or incomplete
  environment (for example, after moving the data directory) now gets an honest "this
  environment looks broken — reinstall the engine" message instead of a false claim that the
  platform itself can't work. Only Windows and macOS (genuinely unsupported/experimental
  upstream) still show the platform-limitation message.
- **A custom engine build could get permanently stuck on "Name already in use."** Rebuilding an
  engine matched its previous registration by exact binary path first, then by an exact-text
  comparison of the source repo URL. Two spellings of the same repo (a trailing `.git` or
  slash) — or moving the data directory, which changes the absolute build path — could make that
  comparison miss, leaving the old registration (and its name) stranded and blocking every later
  build under that name with no way to recover except renaming.
- **SGLang's "Install" button was unconditionally disabled**, regardless of hardware. It shipped
  fully wired on the backend but was missed in the frontend's install/update dispatch, so
  clicking it never had any effect on any machine, NVIDIA GPU or not.
- **SGLang never showed an available update.** It shipped without a case in the engine-update
  resolver, so the Update button/badge never appeared and an `auto` update policy never fired for
  it — only the manual "Check for update" dropdown action worked.

### Discord

- 🔧 **vLLM/SGLang fix:** if either engine failed with a "not supported on this platform" error
  on Linux, that was wrong — it's now fixed to tell you the real problem (usually a broken
  install) instead.
- 🔧 **Engine builds:** rebuilding a custom engine could get stuck failing with "name already in
  use" forever. Fixed.
- 🔧 **SGLang:** the Install button on the Engines page actually works now — it was silently a
  no-op before, even with a supported GPU. Update notifications for it work now too.

## [1.13.4] - 2026-09-17

### Fixed

- **`/v1/embeddings` now reaches the embedding model's own engine, not whatever chat model
  happens to be loaded.** An embedding model loaded into its own pool slot (ADR-389) could
  load fine but never actually answer an embeddings request — the gateway only read the
  `model` field from the request body for `/v1/chat/completions`, so every other endpoint
  silently routed to the primary chat engine instead, which wasn't started with
  `--embeddings` and returned a 501.
- **Decoder-architecture embedding models (Qwen3-Embedding, gte-Qwen2) now get the pooling
  mode they need.** These rely on last-token pooling, which llama.cpp's own GGUF metadata
  auto-detection doesn't reliably infer for a causal architecture repurposed as an embedding
  model — previously producing silently wrong vectors with no error.
- **Ejecting a specific model no longer stops the wrong engine.** Ejecting an embedding
  model loaded alongside a chat model actually stopped the chat model instead, and retrying
  did nothing — the eject action had no way to say which model to stop and always targeted
  whatever the primary engine was running.

### Discord

- Fixed an embedding model (like Qwen3-Embedding) loaded alongside a chat model silently
  failing every embedding request — it now answers correctly.
- Fixed the pooling mode for these embedding models so they return correct vectors instead
  of wrong ones.
- Fixed the "Eject" button sometimes stopping the wrong model when more than one was loaded
  at once.

## [1.13.3] - 2026-09-16

### Added

- **Disk I/O and shared/spilled VRAM on the Monitor tab's hardware panel** (GitHub #211
  follow-up). Disk I/O shows live read/write MB/s (Windows via PhysicalDisk perf counters,
  Linux via `/proc/diskstats`; macOS reports a single combined Throughput figure, because stock
  `iostat` there has no read/write split — and that macOS path is designed but still unverified on
  real Apple hardware) — useful for spotting whether disk is the bottleneck
  during model load or a long KV-cache-memory session. Shared/spilled VRAM surfaces a discrete
  GPU's usage of system memory (Windows WDDM "Shared Usage" / Linux amdgpu GTT) next to its own
  VRAM figure, making it visible when a model has spilled out of the card's own pool.

### Fixed

- **Windows ROCm engine update failed with HTTP 404** (GitHub #220). llama.cpp renamed the
  Windows ROCm release asset (`*-bin-win-hip-radeon-x64.zip` → `*-bin-win-rocm-<toolkit-ver>-x64.zip`)
  and the updater was building the download URL from a hardcoded filename. It now resolves the
  real asset name from the release's own asset list, so a future upstream rename won't 404 again.

### Discord
- 🖴 **Disk I/O + shared VRAM on the Monitor tab** — see at a glance whether disk is the bottleneck
  while a model loads or a long chat fills the KV cache, and whether a model has spilled out of
  your GPU's own VRAM into system memory.
- 🔧 **Fixed:** updating the Windows ROCm engine no longer 404s after an upstream llama.cpp rename.

## [1.13.2] - 2026-09-15

### Added

- **Remote access** *(experimental, off by default)* — expose TurboLLM to the internet through
  Cloudflare (Quick or Named tunnel), Tailscale (Serve or Funnel), ngrok, or your own reverse
  proxy, from Settings → Network & sharing. A dedicated loopback ingress port replaces the old
  `cf-ray`-header trust check, closing a hole where turning on any non-Cloudflare provider could
  publish the daemon with no authentication at all. Enabling it mints a capability-scoped access
  token — restrict it to chat-only, or also allow loading/unloading models — instead of handing
  out your regular API key, and the token is revoked automatically when you turn it off. A live
  status chip shows connection state and lets you copy the current public URL or stop sharing
  from anywhere in the app. Provider verification against real Cloudflare/Tailscale/ngrok
  accounts is still in progress, so this stays behind Settings → Experimental for now — same as
  Turbo Link.

### Fixed

- **Auto-load last model on start has never actually worked, since v0.1.0.** Reported as "load a
  model, restart, and the last one doesn't come back." Root cause: the background model scan that
  runs at startup and auto-load's own wait for it disagreed about when the scan was actually done,
  so auto-load always looked up the last model against an empty library and silently gave up. Also
  fixes a related bug where deleting a model could leave it listed until the next full rescan, and
  quietly drifted start options (auto-load had its own copy of the model-launch flags that had
  fallen out of sync with the manual Load button's — wrong flags for KoboldCpp, missing vLLM args).

### Discord
- 🌐 **Remote access, now built-in (experimental)** — turn on Settings → Experimental → Remote
  access to share your TurboLLM instance over Cloudflare, Tailscale, ngrok, or your own tunnel,
  with a scoped access token instead of a wide-open key. It's opt-in while we finish verifying it
  against real accounts, so nothing changes unless you turn it on.
- 🐛 **Auto-load last model, actually fixed this time** — this has quietly never worked, since the
  very first release. If you restart TurboLLM expecting your last-used model to load automatically,
  it now will.

## [1.13.1] - 2026-09-10

### Fixed

- **Code showed no sessions and every action failed, since v1.12.5.** Opening Code, listing
  sessions, or doing anything with the Code/Agents feature silently failed. This was a routing
  bug, not data loss — every session was safe in your local database the whole time, just
  unreachable through the app. Update and it'll all be there again.

### Discord
- **Please update if Code has been broken for you.** Since v1.12.5, opening Code showed no
  sessions and nothing worked — that's fixed in v1.13.1. Nothing was ever lost; your session
  history was safe on disk the entire time, it just couldn't be reached. Update with
  `npm i -g turbollm@latest` (or `npx turbollm@latest`) and your sessions will be right where you
  left them.

## [1.13.0] - 2026-09-09

### Added

- **In-app self-update.** The version shown at the bottom of the nav rail (and in Settings →
  About) is now a clickable pill when a newer TurboLLM is available — click it for a dialog
  showing what changed, then **Update & restart** applies it without touching a terminal. Works
  for a global npm install and an `npx` run; other install methods (Docker, source checkout,
  Android) still show the copyable upgrade command, so the button is never a dead end. A new
  `off | notify | auto` policy setting controls whether updates are only surfaced or applied
  automatically at the next idle restart.
- **macOS download.** `/download` now links the real, CI-built `TurboLLM-arm64.dmg` instead of
  routing Mac users to the beta waitlist — it's been built on every release since v1.12.3, just
  never linked.

### Changed

- The desktop Windows/Linux/macOS installers are confirmed CI-built on every release
  (`.github/workflows/desktop-release.yml`) — the old manual local-build runbook (WSL2 rsync,
  `xvfb-run` smoke tests) is retired as duplicate work.
- The desktop app version now stays in lockstep with the npm version (was 3 minor versions
  behind), which is what the new auto-updater compares against — CI now fails the build if they
  ever drift again.
- The release process itself is now driven by `scripts/release.mjs`, a phase-ordered script that
  won't let a release step be silently skipped, includes an automated (token-based) npm publish
  path, and folds the telemetry-Worker-drift check directly into release prep instead of a
  separate always-on CI gate.

### Discord
- Update TurboLLM right from the app now — click the version in the bottom-left corner when an update's available, no more copy-pasting terminal commands.
- macOS users: the real download link is live on turbollm.dev/download instead of the beta waitlist.

## [1.12.7] - 2026-09-08

### Fixed

- **`npm i -g turbollm` failed outright with `'patch-package' is not recognized`**
  ([#226](https://github.com/mohitsoni48/TurboLLM/issues/226)). v1.12.5 added a `postinstall`
  script running `patch-package`, but npm does not install `devDependencies` for someone
  installing the published package — so the binary was never there and every fresh install and
  update hard-failed. The patch it was applying is a build-time concern that is not even
  published (`patches/` is outside `files`), so it now runs via `prepare`, which fires in the
  development repo and never for a registry install. A test fails the build if `postinstall`
  is ever reintroduced.
- **Extra command-line flags were passed to the engine as a single argument**
  ([#221](https://github.com/mohitsoni48/TurboLLM/issues/221)). Typing `--load-mode dio` into
  a model's "Extra command-line flags" produced one argv element containing a space, which
  llama-server cannot parse — visible in the launch command as `"--load-mode dio"`. A flag and
  its value can now be typed together and are split into real argv elements; quote a value that
  itself contains spaces. Normalisation happens on every load, so profiles already saved with a
  run-together flag repair themselves with no migration, and the HTTP API and a hand-edited
  `config.json` get the same treatment. Stop strings are deliberately left alone, since a space
  inside a stop sequence is meaningful.
- **Repeated extra flags were silently dropped, and removing one chip removed all its
  duplicates.** `--lora a.gguf --lora b.gguf` lost the second `--lora`, because the chip list
  deduplicated by value and deleted by value. argv is a sequence, not a set.
- **`reasoning_effort: "none"` was ignored instead of turning thinking off**
  ([#213](https://github.com/mohitsoni48/TurboLLM/issues/213)). opencode and other
  OpenAI-compatible clients send the standard `"none"` for their no-reasoning option. TurboLLM
  recognised `low`/`medium`/`high`/`xhigh` but not `"none"`, and an unrecognised value is
  dropped rather than passed to the engine — so the setting silently did nothing and the model
  kept thinking. `"none"` now turns thinking off, and OpenAI's `"minimal"` maps to the lowest
  thinking level instead of being ignored.
- **"Add via git repo" → Continue did nothing** ([#228](https://github.com/mohitsoni48/TurboLLM/pull/228)).
  Clicking Continue closed the form and returned you to the engine list with no error and no log
  line, because the build-guide dialog that should have opened saw the very click that opened it
  as an outside click and closed itself again.

### Added

- **Load mode and memory-mapping controls, under a model's Advanced settings**
  ([#222](https://github.com/mohitsoni48/TurboLLM/issues/222)). `--load-mode` (whose `dio`
  option uses direct I/O and skips the OS page cache — the usual pick when system RAM is tight)
  and an explicit `--no-mmap` toggle. Both appear only on engine builds that actually advertise
  them, and the load-mode choices are read from that engine's own `--help` rather than a
  hardcoded list, so a fork's extra mode or an upstream rename needs no change here. An
  untouched profile launches exactly as it did before. This is a deliberately curated pair, not
  a return of the generic all-flags panel removed in v1.10.2.

### Discord

- **Please update — v1.12.5 and v1.12.6 could not be installed or updated at all.** `npm i -g
  turbollm` failed partway through with a `patch-package` error. That's fixed. If you're stuck,
  stop TurboLLM first, then install again; a leftover half-removed folder in your global npm
  directory may need deleting by hand.
- Extra command-line flags actually work now. You can type a flag and its value together, like
  `--load-mode dio`, instead of adding them as two separate entries — and repeating a flag no
  longer silently drops the second one. Flags you already saved are repaired automatically.
- New under a model's Advanced settings: **Load mode** (its `dio` option skips the OS page cache,
  which helps a lot if your system RAM is tight) and a **Disable memory-mapping** toggle. Both
  appear only if your engine build supports them.
- Turning reasoning off from opencode or another OpenAI-compatible client now works. Sending
  `reasoning_effort: "none"` was being ignored, so the model kept thinking anyway.
- Adding an engine via a git repo works again — Continue used to just drop you back at the engine
  list without saying why.

## [1.12.6] - 2026-09-08

### Added

- **A developer request log, under Engines → Monitor → Requests.** The engine's own log can
  never show a request, a response, or a sampling parameter like temperature — TurboLLM now
  captures that separately, at the proxy layer, so it works identically across every engine.
  Every completion the daemon serves — external API clients (Claude Code, opencode, pi,
  scripts), Code sessions, and in-app Chat — shows up with its harness, model, status, duration,
  time-to-first-token, prompt→completion tokens, tokens/sec, and sampling params, filterable by
  source with configurable columns. Click a row for a Params / Request / Response detail view.
  Full prompt/response TEXT is opt-in ("Log prompts and responses" in the panel's gear menu or
  Settings → Privacy & telemetry) and off by default; everything here is in-memory only on your
  machine — never written to disk, never sent anywhere — and an Export JSONL button in the gear
  menu is the only way to keep a copy.

### Changed

- **Left nav dropped from 8 icons to 5.** Monitor and Usage are now tabs on Engines; Developer
  folded into a "Connect" tab on Customize (renamed from the old "Developer" screen — nothing
  there changed, it just lives one click over now). Old links to `/monitor`, `/usage`, and
  `/developer` still work and redirect to their new home.

### Fixed

- `GET /api/v1/engine/logs/stream` (Engines → Monitor's Engine log) was re-reading the whole log
  file from disk every 400ms while open — harmless on a short log, but on a long verbose session
  this periodically stalled other requests, including chat completions. It now reads only the
  new bytes since the last check.

### Discord
- New: a developer request log under Engines → Monitor → Requests — see exactly what your engine
  is being asked (params, timings, tokens) across the API, Code, and Chat, with an opt-in toggle
  to also capture the full prompt/response text. Everything stays local, nothing is ever sent
  anywhere.
- The left nav is tidier: Monitor and Usage now live as tabs on Engines, and Developer moved into
  Customize as a "Connect" tab — same features, fewer icons to scan.

## [1.11.9] - 2026-08-28

### Added

- **Web search and research tools now ship by default when you launch `pi`.** TurboLLM now best-effort installs the `pi-search` package (web search, code search, context/deep-wiki, and web fetch / Firecrawl tools) onto a launched `pi` so those capabilities are ready out of the box instead of needing a manual install. It is pinned to a specific version, installs at most once per machine, and announces itself once; you can opt out any time with `TOBOLLM_PI_DISABLE_SEARCH_INSTALL=1`. If it cannot install (for example, offline) the launch still works — you simply will not have web search until you install it by hand.

### Discord
- Web search and research tools now come pre-installed when you launch `pi` — no manual setup needed.
- They're ready out of the box: TurboLLM installs the pinned `pi-search` package (web search, code search, context/deep-wiki, web fetch/Firecrawl) best-effort on first launch.
- Turn it off anytime with the `TOBOLLM_PI_DISABLE_SEARCH_INSTALL=1` setting — your launch still works, just without the auto-install.

## [1.12.0] - 2026-08-31

### Added

- **Speculative decoding gains a DFlash mode.** The Speculative decoding section in a model's
  load settings now offers `DFlash` alongside `MTP`/`NextN`/`Draft`, showing up whenever the
  active engine reports support for it (`--spec-type` + `--spec-draft-model` +
  `spec-type:draft-dflash`) — capability-gated like the others, not tied to any one engine or
  fork. Picking it shows a single dropdown to choose a draft model from your library, scoped by
  default to files published in the same source repo as the target model (with a "Show all
  models" toggle, since a draft's own GGUF `arch` tag is deliberately different from the
  target's — filtering on that would hide the correct file). The draft window and adaptive
  controller reuse existing defaults, so there are no extra knobs to configure.
- **Message editing now matches the message's own size.** Editing a chat message opens a box the
  same size as the message it replaces — same width, font, and line metrics — instead of a small
  fixed-height box. It tracks as you type and as the layout resizes, so long messages no longer
  collapse into a tiny scroll window while you edit.

### Fixed

- **Code-session context gauge no longer freezes at its pre-compaction ceiling.** After
  `/compact`, the gauge reflects the post-compaction context size (a new `ctx_used` tracking
  value, DB migration to v49) instead of pinning at the largest request before compaction.
- **Custom-engine git builds no longer stomp on each other.** A rebuild of one repo no longer
  wipes a different fork's build directory (the build dir is now keyed on the full owner/repo
  identity), the engine's display name is no longer silently reverted to a previously built
  fork's name, and the catalog card now shows the build result instead of hiding it.
- **A routine whose model swap hits a busy ComfyUI now reports *skipped*, not *errored*.** A
  swap-in that yields to an in-flight ComfyUI render is a temporary skip, and the run now
  records `skipped (ComfyUI busy)` instead of ending in error.
- **Engine probing: flag classification and stale-capability rechecks.** `classifyFlag` no
  longer misclassifies flags with long help blocks, now understands the `{a,b,c}` / `(a|b|c)`
  enum spellings, and the stale-capabilities check no longer fires on genuinely old builds —
  a reprobe is only requested when a removed draft flag AND its successor are both present.
- **MoE VRAM estimate now honors `ngl`.** Mixture-of-experts models no longer report every
  layer as resident — offloading whole layers with `ngl` frees GPU VRAM on MoE too, so
  `ngl=0` no longer reads "fits fully" when nothing is on the GPU.
- **Model detail dialog: launch command visible when unloaded, and a stale tuned tok/s no
  longer masks a failed run.** The exact launch command now shows without requiring the model to
  be loaded, and a failed auto-tune run shows "Previous run: X tok/s (this run failed)"
  under the error instead of the stale number standing in for it.

### Discord
- Speculative decoding gains a DFlash mode — adaptive decoding with a separate draft model. It appears whenever your engine supports it; a dropdown picks the draft from your library, scoped by default to files published in the same source repo as the target model.
- Editing a chat message now opens at exactly the size of the message — same width and text, tracking as you type — instead of a small fixed box.
- Accuracy fixes: routine model swaps that hit a busy ComfyUI now show as *skipped* (not errored); rebuilding a custom engine no longer wipes another fork's build or reverts its name; the code-session context gauge updates after compaction instead of freezing; MoE VRAM estimates honor the offload setting; and the launch command is visible even before the model is loaded.

## [1.12.3] - 2026-09-04

### Added

- **Branch selector dropdown for all build-from-source engines.** Any catalog entry with `hasPrebuilt:false` and no pinned commit/patch now shows a searchable branch dropdown instead of a free-text input. Pick any branch — each build becomes a separate engine (e.g. Llama-main, Llama-my-feature). Forks use `<Engine>-<branch>` naming; official llama.cpp repos use `Llama-<branch>`. Branches are fetched from GitHub in the background on startup, with client-side search and a 'Show more' button for repos with many branches. `solar-open2` (pinned commit + patch) is excluded automatically.

### Changed

- **GitHub API calls now respect `GITHUB_TOKEN` env var.** When set, all GitHub API requests (releases, commits, branches) include an Authorization header, raising the rate limit from 60/hour to 5,000/hour. Without it, unauthenticated requests still work but are subject to the lower limit.

### Fixed

- **Branch selector UI now uses a proper dropdown.** Replaced the free-text input with a `<select>` element, a search bar (shown when the repo has >5 branches), and a 'Show more' button that loads the next 50 branches from GitHub. Rate-limit errors show a clear message with the `GITHUB_TOKEN` hint instead of silently falling back to a single branch.

### Discord
- Build from source now has branch selection — pick any branch and each becomes its own engine.
- Added `llama.cpp-source` entry: build `Llama-main` (or any branch) directly from source.

## [1.12.5] - 2026-09-08

### Added

- **A new Monitor tab** puts the live engine log and system hardware stats on one always-visible
  screen (issue #211), instead of the log being tucked under a collapsed drawer on Engines and
  stats only living in Settings → System. The top half auto-tracks the running engine's log with
  a toggle to pause auto-scroll and review earlier output; the bottom half is the same live
  CPU/RAM/GPU gauges and sparklines Settings → System already shows.
- **TurboLLM now runs as a native Android app.** The daemon ships inside the APK with a bundled
  Vulkan-accelerated `llama-server` engine, so a phone can load and run a model with no separate
  install step. The UI adapts for a phone: Engines, Discover, and Chat are simplified to the
  screens that make sense on-device, model recommendations are filtered to what the device can
  actually hold, a fresh install starts new chats on a lightweight agent with thinking off (to
  fit a tighter memory/compute budget), and hardware Back, safe-area insets, and touch gestures
  (like swiping between Engines pages) behave the way an Android app is expected to. GPU
  detection now correctly reports the phone's real Vulkan GPU instead of "CPU-only."

### Fixed

- **`reasoning_effort` sent by external OpenAI-compatible clients (opencode, LiteLLM, etc.)
  could silently do nothing.** Those tools send the standard top-level `reasoning_effort`
  field, which only took effect if the underlying llama.cpp engine build happened to translate
  it itself — an older build ignored it outright, so every effort level rendered identically
  with no error, and even on a build new enough to forward it, an unsupported value like the
  standard OpenAI `"high"` would 500 the whole turn. TurboLLM's gateway now translates and
  validates it directly, so it works no matter which engine build is installed, and `"high"`
  is mapped to Qwen3.8's own `"xhigh"` instead of erroring.
- **The download button for a gated Hugging Face repo stayed disabled even with a valid token
  configured** (#198). Gating actually has two independent halves — the license accepted on
  huggingface.co, and a token saved in Settings → Models & loading — but only the token half is
  visible to this screen, and the dialog was blocking on gated-ness alone regardless of it. A
  configured token now lets the download through, and Hugging Face's own response (401/403) is
  the authority on whether the license was actually accepted; the gated-repo notice now also
  shows on the safetensors (MLX/vLLM) download path, which previously gave no explanation at all.

### Discord

- TurboLLM now runs as a native Android app — the daemon and a Vulkan-accelerated engine ship
  inside the APK, so you can load and chat with a model right on your phone.
- The Android app adapts to your device: simplified screens, model picks filtered to what your
  phone can actually run, and a lighter default setup so chats stay fast on limited hardware.
- A new Monitor tab shows the live engine log and hardware stats (CPU/RAM/GPU) together on one
  screen instead of hunting through a drawer or Settings.
- Fixed: a gated Hugging Face model's download button now works once you've added a token in
  Settings, instead of staying greyed out regardless; and `reasoning_effort` from third-party
  tools like opencode/LiteLLM now actually takes effect.

## [1.12.4] - 2026-09-05

### Added

- **You can now save a GitHub token in Settings → Models & loading.** GitHub allows only 60
  unauthenticated API requests per hour per IP, shared across everything TurboLLM asks it —
  listing branches for a build-from-source engine, checking engines for updates, and downloading
  new engine builds. Once that budget is spent, all of those quietly stop working until the hour
  rolls over. Adding a token raises the limit to 5,000 requests/hour and applies to every one of
  those calls. The token is write-only: it is never shown again after saving, and the app only
  ever reports whether one is configured. It takes effect immediately, with no restart.

### Fixed

- **Prebuilt llama.cpp engines could never be updated.** "Manage GPU builds" reported *"Update
  status unavailable"* no matter how far behind the installed build was. llama.cpp tags every
  build `b#####` but also cuts occasional versioned releases (`v0.4.0`) and marks those as
  GitHub's "latest release" — so a build installed as `b10455` was being compared against
  `v0.4.0`, two formats that cannot be ordered, and the answer was always "can't tell". Updates
  now compare against the newest build tag, so an out-of-date engine is correctly offered as
  `b10455 → b10818` and installs.
- **The branch dropdown offered only "main" for every build-from-source engine.** The repository
  name was double-encoded before being sent to GitHub, so the lookup always failed and the list
  fell back to a single hardcoded "main" — which was also wrong for engines whose default branch
  is something else. The dropdown now lists the repository's real branches, and falls back to the
  engine's own default when GitHub cannot be reached: llama.cpp is `master`, KoboldCpp is
  `concedo`, Prism is `prism`, TurboQuant is `master`.
- **Repositories with more than 100 branches could not be fully listed or searched.** Only the
  first page of results was ever fetched, so the search box and "load more" could never reach the
  rest — llama.cpp alone has 771 branches. All of them are now listed and searchable.
- **A used-up GitHub rate limit was reported as "offline".** Update checks said *"Couldn't check
  for updates (offline)"* when the machine's network was perfectly fine and the real cause was
  the hourly API budget being spent — sending you to debug a connection that was never broken. It
  now says the rate limit was reached and links to where you can add a token to raise it.

### Changed

- **The branch list is fetched when you open the dropdown, not when the Engines screen loads.**
  Previously, merely visiting Engines queried GitHub for every build-from-source engine listed,
  spending part of the hourly API budget whether or not you intended to pick a branch.

### Discord
- Engine updates work again — a prebuilt llama.cpp build would say "update status unavailable" forever, no matter how old it was. It now sees the new build and installs it.
- The branch picker for build-from-source engines only ever showed "main". It now lists every branch in the repo (llama.cpp has 771 of them) and searching actually finds them.
- You can add a GitHub token in Settings → Models & loading. GitHub only allows 60 anonymous requests an hour, and running out is what made branch lists and update checks quietly stop working — a token raises that to 5,000.
- When you do hit that limit, TurboLLM now tells you so instead of claiming you're offline.

## [1.12.2] - 2026-09-02

### Added

- **A headless/Docker TurboLLM can now log itself in.** A container binds on `0.0.0.0`, so the daemon demands an API key the moment it starts and there is no browser inside the container to sign in with — before this the only way in was to read a key out of `docker logs` by hand, and only if one already existed. Now the first boot mints an API key and prints it (a new `--print-token` flag, on by default in both official Dockerfiles), so it is always one command away. Each restart mints a fresh key, so re-run after a restart rather than reusing an old value — old keys keep working and can be revoked from Developer → API Keys once you are in. **`TURBOLLM_ADVERTISED_HOST`** is a new env override for when the daemon can only see a container-internal bridge address (Docker networking) — set it to the address other devices should reach, and the LAN-sharing links point there instead.
- **Guided in-app engine builds now offer real install commands on a headless box.** The build-prerequisites step used to point at a dead website link; it now gives you the actual `apt`/`dnf`/`pacman`/`zypper`/`brew` command for your platform. The CUDA build runner also probes for a container-mounted `libcuda.so` (the NVIDIA runtime convention), so a from-source CUDA build's cmake configure succeeds on Kaggle/RunPod-style boxes instead of failing at the configure step.

### Fixed

- **Code sessions over Turbo Link no longer talk to the host's public gateway.** A linked code session was addressing the host's outer gateway port instead of the link facade, and sending the link token as a plain bearer token instead of the internal `X-TurboLLM-Auth` header. That was a real security defect: with "Require an API key" turned off, the capability checks behind those routes could be bypassed. It now routes through the same upstream-auth helpers chat already uses, so a linked code session goes where it should and the link token is never exposed as a bearer credential.
- **A rejected build can no longer freeze the UI on "Preparing" forever.** If a build request was rejected on the server (403/409/400) before a build ever started, the build dialog sat on "Preparing" with no explanation. It now shows the server's own error message and lets you act on it.
- **Five build/engine routes can no longer be triggered by just anyone on an open LAN.** The host-execution routes (build/run, build/cuda, install-prerequisites, add engine, scan engine) now require a verified API key from a non-host device, matching what Code sessions already needed — an open, keyless LAN still cannot trigger any of them, and a Turbo Link token is structurally excluded from them regardless.

### Discord
- Fixed: a headless/Docker TurboLLM can now log itself in — the first boot mints an API key and prints it (no browser needed inside the container), and every restart mints a fresh one. Grab it from `docker compose logs` and set `TURBOLLM_ADVERTISED_HOST` if your container only sees an internal address.
- Fixed: building an engine from source in-app now gives you the real install command for your OS instead of a dead link, and a from-source CUDA build reaches compilation on Kaggle/RunPod-style boxes instead of stalling at configure.
- Fixed: a Code session running over Turbo Link was addressing the host's public gateway and leaking the link token as a bearer token — a security hole when LAN key-requirement was off. Now it uses the link's own authenticated path.
- Fixed: a build that a server rejected used to leave the build dialog stuck on "Preparing" forever; you now see the real error.
- Fixed: an open, keyless LAN still can't trigger host build/engine actions — those routes now demand a verified API key from a remote device.

## [1.12.1] - 2026-09-01

### Fixed

- **Loading an embedding model no longer evicts a running chat model.** The manual "Load" button
  (and the Turbo Link facade sharing its code) now routes embedding models through the same
  reserved-slot logic the auto-swap gateway already used, so both stay loaded together. Also
  fixes the underlying detection gap that hid this in testing — decoder-architecture embedding
  models (e.g. Qwen3-Embedding) are now correctly recognized — and hides the Sampling /
  Speculative Decoding sections in an embedding model's config page, since they never applied.
- **LAN sharing now picks your real network adapter, not a virtual one.** Fixes an issue where
  LAN URLs could point at a Hyper-V/WSL virtual switch address instead of your actual Wi-Fi or
  Ethernet adapter, making them unreachable from other devices on the network.
- **The Downloads panel no longer grows unbounded and pushes the model list off screen.** It's
  now capped to a couple of rows with its own scrollbar, the per-row remove icon is now a clear
  Dismiss button, and you can Cancel all / Dismiss all from the panel header.

### Discord
- Fixed: loading an embedding model no longer kicks out your running chat model — both now stay loaded together.
- Fixed: LAN sharing now picks your real Wi-Fi/Ethernet adapter instead of a virtual one, so links actually work from other devices.
- Fixed: the Downloads panel no longer grows unbounded — it's capped with its own scroll, plus new Cancel all / Dismiss all buttons.

## [1.11.8] - 2026-08-24

### Added

- **Live hardware monitoring: a global bottom status bar and Settings gauges** (ADR-383). A persistent strip at the bottom of every screen shows real-time CPU, RAM, GPU and VRAM — values and percentages — pulled from `nvidia-smi`, WDDM counters, `rocm-smi`, AMD sysfs, `ioreg`, or `/proc` on Linux. Clicking the bar opens a detailed view in Settings → System with live gauges and ~60 s SVG sparklines (no charting library). A toggle in Settings → General → "Show hardware monitor" lets you turn it off entirely; the daemon stops polling as soon as the bar is hidden. Correct on NVIDIA, AMD, Intel, Apple Silicon, APUs and iGPUs — multi-GPU boxes show a per-card split in a tooltip, and unified-memory machines never display phantom adapters.

### Fixed

- **API-key auth on LAN was rejecting valid keys from remote clients.** A key that was stored as a plaintext string instead of a hashed record was silently ignored by the auth middleware, so remote devices could not authenticate even when the key was correct. The key record now stores the SHA-256 hash, matching the verification path used by every other credential surface.

### Discord
- Live hardware monitoring is now a persistent bottom bar on every screen — CPU, RAM, GPU, VRAM with values and percentages. Click it for gauges and sparklines in Settings. Toggle it off from Settings → General.
- Fixed: API keys stored from older versions were silently ignored on LAN — valid keys now work again.

## [1.11.7] - 2026-08-22

## [1.11.7] - 2026-08-22

### Added

- **Code sessions can run on a linked machine's model; the remote model pick is now daemon state**
  (ADR-382, ADR-385). A code agent connected to a linked host uses that host's loaded models, so
  you don't need the model loaded on every machine you code from. The linked machine's model is
  now reflected in the daemon's own state rather than resolved on every client.
- **One-click recovery to failed model loads** (ADR-338 Decision 4). A model that fails to load —
  out of memory, bad file, anything — now shows a single recover button in the UI, wired directly
  to the onboarding flow. No more manual retry or config editing to get the model working again.

### Fixed

- **A dual-GPU machine read as a single card and was sized for one.** The onboarding wizard summed
  VRAM across both cards instead of treating them as two separate compute resources, so it could
  recommend a model that exceeded one card's capacity. On a true dual-GPU box the wizard now
  evaluates each card individually. (#191)
- **A first-run model recommendation could size a model against memory an iGPU-only machine only
  has once.** The setup wizard read an integrated GPU's *shared* VRAM and the system RAM it is
  carved out of as two independent pools and added them together, so it could recommend a model
  that does not actually fit. A model's GPU and RAM requirements now have to fit the single shared
  pool together on such a machine. Machines with a real graphics card are unaffected, including
  one that has an iGPU sitting alongside it — only a box where every adapter shares system RAM
  counts as unified. (#164)
- **The model browser scrolled inside a box of its own instead of moving the page.** The Models
  library scrolled in a nested container while the page behind it stayed put, so the list felt
  trapped in a small window and the browser's own scrollbar never appeared. That tab now scrolls
  the page like an ordinary document. Also fixes Settings' sticky Save bar sitting behind the
  bottom navigation bar on a phone. (#178)
- **Backgrounding a browser tab could lose the entire reply.** When a tab went to the background
  the browser tore down the connection, and the dead connection unwound the generation before the
  reply was ever written to the database — the daemon had done the work and the message came back
  empty, without even being marked as interrupted. A client that goes away can no longer abort a
  run: generation continues, the reply is saved, and only the writes to the closed connection are
  dropped. Three more faults found alongside it: a stream cancellation could crash the daemon
  mid-generation and take the turn with it; a short reply interrupted early was saved as an empty
  message, because the streaming parser holds back up to 29 characters it has not yet decided
  about and that tail was never released on an interrupt; and a reply still being generated
  rendered as a red error in the chat until it finished. (#177)
- **Auto-tune reported "No candidate completed successfully" on every integrated GPU.** On an
  APU — an AMD/Intel iGPU, Apple Silicon, an ARM SoC — the GPU and the CPU share one physical
  pool of memory, so the "the GPU has been pushed out into system RAM" check that tells auto-tune
  a candidate is too big was true of every candidate it tried, and the sweep finished with nothing
  to pick. There is no VRAM/RAM boundary for anything to be pushed across on a shared-memory part,
  and offloading more layers only moves weights from one region of that same RAM to another, so
  the check is now skipped there entirely. Discrete cards are unchanged, including the rule that
  an unreadable VRAM figure is still treated as a spill rather than waved through. (#179)
- **The single-GPU gate in auto-tune judged a KV type the run would never use.** The bench
  probe evaluated a KV cache type that the model would never actually request, so a machine with a
  capable card could still get rejected. The probe now only tests the KV types the model
  configuration actually uses. (#191)
- **A dense model with half its layers on CPU is not worth a single-GPU probe.** A benchmark
  probe that placed only some layers on the GPU — the rest on CPU — would falsely suggest a
  smaller model should be loaded on a dedicated card. The probe now requires all layers on the GPU
  before reporting a meaningful speedup. (#194)
- **Prompt tokens read 0 on an interrupted turn**, so a stopped reply showed "0+147 tokens" and
  the context-used figure understated the conversation by the whole prompt, even though those
  tokens really were in the cache. The count now falls back to the total the engine itself
  reports while it ingests the prompt. It stays at 0, never a guess, when the engine reports no
  progress at all. (item 9 of #52)

### Changed

- **Chat: editing a message keeps it at full size instead of collapsing.** When you edit a
  message in the chat, the edit box stays expanded rather than shrinking back down, so you can
  write freely without fighting a collapsing input. Also re-fits the open edit box when the
  column width changes, so it doesn't overlap the sidebar on narrow layouts. (#193)

### Docs

- **Dual-GPU auto-tune convergence verified end-to-end.** The auto-tune now honours the user's
  Parallel requests (it does not tune them), and the measured convergence on a 2x T4 setup
  confirms the tool reaches the same configuration as manual tuning after a few rounds. Also
  documents the ten dual-GPU bugs that were found along the way, and the single-GPU probe
  improvement that a dense model with half its layers on CPU is not worth a single-GPU probe.
  Kaggle notebooks refreshed to point at the correct branches. (#192)

### Discord
- Added: code sessions can run on a linked machine's model; the remote pick is daemon state.
- Added: one-click recovery to failed model loads (ADR-338 Decision 4).
- Fixed: dual-GPU box was read as a single card and sized for one GPU.
- Fixed: first-run setup could recommend a model too big for an iGPU-only machine, because it counted the shared VRAM and the system RAM it comes out of as two separate pools.
- Fixed: switching to another browser tab mid-reply could lose the whole generation — the daemon kept generating but the reply was never saved. It's saved now, whatever the tab does.
- Fixed: on an integrated GPU (AMD/Intel APUs, Apple Silicon), auto-tune rejected every candidate and finished with "No candidate completed successfully". It was reading normal shared-memory use as the GPU overflowing — which can't happen when the GPU and CPU share one pool.
- Fixed: the single-GPU gate was judging a KV type the model would never use, and a dense model with half layers on CPU was falsely reported as worthwhile for a single-GPU setup.
- Fixed: the Models library scrolls the page properly instead of being stuck in a little box of its own.
- Changed: when editing a message in chat, the edit box stays open (doesn't collapse back down).
- Docs: dual-GPU auto-tune convergence verified end-to-end; kaggle notebooks refreshed to point at the correct branches.

## [1.11.6] - 2026-08-22

> Upgrading from 1.11.2 (the last version on npm) also picks up **1.11.3** and **1.11.5**,
> which were tagged but never published — the dual-GPU auto-tune fix and the External Chat API.
> Their entries are below, unchanged.

### Added

- **Turbo Link — use another machine's models as if they were local. Experimental, off by
  default** (Settings → Experimental → Turbo Link). Link a second TurboLLM install with a single
  pasted link string, and its models show up everywhere yours do: in the chat model picker
  (grouped by machine), in `/v1/models`, and in `launch --model`. Chat, load/unload, and downloads
  all work against the linked machine over the same connection. It is fully built and tested but
  has not yet been verified against a real second machine, which is why it ships behind the
  experimental toggle — while that toggle is off, nothing about the app changes.
- **One fleet view across your machines.** Models, Downloads, and Engines merge every linked
  machine's rows into the list you already use, each row labelled with the machine it lives on.
  Actions you can't perform on a remote row are disabled with the reason spelled out, rather than
  failing after the click.
- **Access you grant, not access you hand over.** A link key carries an explicit capability set —
  three one-click presets (use models only / run a server / full control) plus a Customize view for
  the raw permissions — and can be pinned to an allowlist of specific models. A granted key works
  only on the link surface: every other authenticated endpoint refuses it. Keys are listed,
  revocable from the host panel, and revocation takes effect on the peer without needing the peer's
  cooperation. Links never chain — a linked machine serves only its own models, never a third
  machine's.
- **Honest attribution across machines.** A generation that runs on a linked host counts as that
  host's work in its own stats and telemetry, so neither machine double-counts and neither
  machine's numbers quietly absorb the other's.

### Changed

- **Auto-tune now decides the multi-GPU split itself, even if you pinned one.** A saved
  `--tensor-split` used to be treated as off-limits, which quietly capped the tuner: the offload
  search can only move layers between GPU and CPU, so a split chosen for a different model or
  context size bounded how much VRAM the tuner could ever reach. It now starts from its own
  baseline and places layers by size. This applies only while auto-tune is running — normal loads
  still use exactly the split saved on the profile, and a tuned result replaces it only when you
  click Save in the results dialog.

### Discord
- Fixed: on a two-GPU machine, auto-tune was loading nearly everything onto one card and offloading the rest to your CPU. It now places layers per card, so both get used.
- New (experimental): Turbo Link lets you use another machine's models from this one, right in chat. Settings → Experimental.
- New (experimental): a public API for building your own chat apps on top of TurboLLM. Off by default, manual setup for now.

## [1.11.5] - 2026-08-22

### Added

- **A public External Chat API for building real chat apps on TurboLLM — `/api/ext/v1`.**
  **Experimental — requires manual setup, no onboarding UI yet.** Send a message, consume an SSE
  stream, and TurboLLM handles the rest: durable chat/message storage, editing with optimistic
  concurrency, and resumable generation — a `Run` is a resource you can poll or reconnect to, not
  just a stream that dies if the connection drops. Off by default (`api.ext.enabled` in
  `config.json`). Using it today requires two manual `config.json` edits, neither exposed in any UI
  yet: an API key with an explicit, non-`local` `tenant` field (the local tenant — TurboLLM's own
  desktop UI data — is deliberately never reachable through this API), and a configured `chatStore`
  adapter (the SQLite default only ever serves the `local` tenant, so a non-`local` request 501s
  without one — a working Postgres example ships in the repo, see below). The daemon logs a warning
  at startup while enabled, since a remote tenant's generations currently inherit this install's
  own tool permissions rather than an independent trust boundary of their own. Full guide at
  [turbollm.dev/docs/api/external](https://turbollm.dev/docs/api/external).
- **Bring your own database.** Storage behind the new API is a documented `ChatStore` interface —
  a complete, tested Postgres example ships in the repo under `examples/postgres-chat-store`, and
  it's what makes the API usable for a real (non-`local`) tenant at all today.
- **A generated OpenAPI 3.1 spec and a TypeScript client.** `@turbollm/chat-client` is a
  zero-dependency package that gets the one genuinely hard part of streaming — reconciling after a
  dropped connection without losing or duplicating content — right automatically.
- **Multi-tenant by design.** API keys carry a tenant and scopes, and every request is further
  scoped by an integrator-supplied `owner`, so one API key can serve many end users while keeping
  them isolated from each other — there's just no key-minting UI yet (see above).
- **A tenant-scoped audit log.** Every mutation through the new API — who, what, when, and the
  outcome — is recorded and queryable, with message/chat content deliberately never retained in it.

### Discord
- New (experimental, manual setup required): a public API for building real chat apps on top of TurboLLM. Send a message, get a resumable stream back — TurboLLM handles storage, editing, and reconnects for you.
- Comes with a ready-made TypeScript client and a working Postgres example — you'll need it, since the SQLite default only serves TurboLLM's own desktop UI, not external tenants yet. Off by default; full setup guide linked above.

## [1.11.4] - 2026-08-22

_No user-facing changes._

## [1.11.3] - 2026-08-21

### Fixed

- **Auto-tune is smarter about dual-GPU machines.** With two cards, a mixture-of-experts model
  that needed some CPU offload used to pile nearly all its weight onto one of them — measured on
  two 16 GB cards, one held 1.7 GB while the other sat at 14.7 GB, a step from running out.
  Auto-tune could only see the two cards added together, which still looked half free, so it read
  the ceiling it kept hitting as the pool's rather than one card's and kept moving *more* work to
  the CPU to escape it. The tune ended up using barely half the VRAM you have and running the
  model on your processor instead. TurboLLM now works out what each card will hold separately and
  places layers by their real size, so the search stops as soon as the model genuinely fits. On
  two Tesla T4s, Qwen3.6-35B-A3B at Q8 went from 16.4 GB of a 30.7 GB pool to 27.6 GB, and chat
  from 4.3 to **10.0 tok/s**, with both cards working instead of one idling. Single-GPU machines
  and dense (non-MoE) models are unaffected, and a GPU split you set yourself is never overridden.

### Added

- **A Kaggle notebook for reproducing multi-GPU behaviour on real hardware** (`deploy/kaggle/`).
  Kaggle hands out two Tesla T4s free, which makes it a genuine dual-GPU box for anyone without
  one to test on. The notebook brings up TurboLLM there with a prebuilt CUDA engine, and
  `bench_vs_chat.py` runs auto-tune and then measures real chat throughput at the same context
  depth the tuner used — reporting the engine and the daemon separately so a difference can be
  attributed rather than merely observed. This is research tooling, not part of the app; the
  dual-GPU fix above came out of it.

## [1.11.2] - 2026-08-20

### Added

- **`pi` and `opencode` join `claude` in the Code agent picker.** Either runs full-screen in the
  embedded terminal, wired to whatever model TurboLLM has loaded, and both were verified against a
  real install rather than assumed — session resumption, permission modes (auto/plan/ask), the
  opening message, and the per-session token are each built from flags read out of the CLI's own
  help. Choose one in Settings → Code agent.
- **A missing coding CLI now offers to install itself.** The picker shows every supported agent and
  says which are not installed yet, with an Install button, instead of letting you pick one and
  discovering it is missing when the session opens.
- **Every coding CLI gets the same behavioural rules `claude` had.** Loop detection and breaking,
  searching the web after repeated failures, checking a package's real current version before
  adding it, and knowing that TurboLLM Routines exist — these lived only on the Anthropic protocol,
  so only `claude` received them. They now apply to every OpenAI-protocol tool, including `kilo`,
  `openclaw`, `hermes` and your own scripts.
- **Coding activity from any CLI now reaches the Code dashboard** — files touched and diff lines,
  previously `claude`-only.
- **Your whole model library appears in each CLI's own model picker**, each entry carrying the
  context window it will actually load with rather than the maximum its file allows. A model
  configured for 32K no longer tells the CLI it has 131K, which is what caused a coding session to
  run past the real window and fail mid-task.
- **Routines can run on `opencode` or `pi` as well as `claude`.**

### Changed

- **A coding CLI launched by TurboLLM no longer inherits your cloud API keys.** A session started
  through TurboLLM is a local-model session; inheriting `OPENAI_API_KEY`/`GEMINI_API_KEY` meant a
  tool could quietly run a turn against a paid cloud provider, and buried your own models under
  dozens of cloud ones in its picker. An `opencode` session is likewise offered only TurboLLM's
  models.

### Fixed

- **`turbollm launch opencode|kilo|openclaw|hermes|pi` failed on Windows** with "is not installed or
  not on your PATH", even when the tool was installed. npm installs three files per command and
  TurboLLM picked the one Windows cannot execute. `claude` was unaffected, as it ships a real
  executable.

### Discord
- pi and opencode now sit alongside claude in the Code agent picker — pick one in Settings and it runs full-screen in the terminal, using whatever model you have loaded.
- Not installed yet? The picker now tells you, and installs it for you.
- Every coding CLI now gets the same smart behaviour claude had: breaking out of loops, looking things up when it gets stuck, and checking a package's real version before using it.
- A CLI launched from TurboLLM no longer sees your cloud API keys, so it can't quietly bill a turn to a paid provider — and its model list shows your models, not a wall of cloud ones.


## [1.11.1] - 2026-08-16

### Added
- **Reasoning-effort control for models that support it (e.g. Qwen3.8).** Some models take a
  `low`/`medium`/`xhigh` reasoning-depth hint baked into their own chat template, distinct from
  the existing thinking-budget slider. TurboLLM now detects this per model and, when present,
  swaps the thinking-budget slider for a new Off/Low/Medium/xhigh reasoning-effort slider in
  both the Chat and Code composers — including terminal-agent (external CLI) sessions.

### Fixed
- **Quant label showing roughly double the real bit-width for some dynamic ("UD") quants.**
  A handful of mixed-precision GGUFs (e.g. unsloth's UD quants) displayed a metadata-derived
  label like `Q4_K_S` when the file was actually 2-bit — the model list now trusts the
  filename's own quant token when it's readable, falling back to metadata only when it isn't.
- **Auto-tune could report "no candidate completed successfully" on some multi-GPU setups
  with NextN enabled.** A fixed memory allocation for NextN's draft context was being
  misread as VRAM spill on multi-GPU pools, rejecting every otherwise-valid candidate.

### Discord
- Fixed a couple of auto-tune/model-list rough edges (mislabeled dynamic quants, a multi-GPU + NextN auto-tune false alarm).
- Qwen3.8 and similar models now get their own reasoning-effort slider (Off/Low/Medium/xhigh) instead of the generic thinking-budget one.

## [1.11.0] - 2026-08-15

### Added
- **Model load presets.** Each model can now keep many named load-configs instead of one —
  tune for "max speed 32k", then for "200k context", and both survive. In the Model Detail
  panel, pick a preset from the dropdown, **Save as…** captures the current settings, and the
  ⋯ menu renames or deletes. Auto-tune mints a preset on every save (named `Auto-tune <date>`,
  badged with the measured tok/s), pinned so the next load uses that tune; retention keeps the
  ten newest auto-tune presets and never prunes your manual saves. Existing saved profiles are
  seeded as presets on first load, so an upgrade loses no tunes; deleting every preset restores
  exact pre-feature behaviour.
- A preset records the engine it was tuned on. If you pick one that belongs to a different
  engine than the one currently active, the panel says so and the preset is not applied to
  that engine's own saved tuning — switch engines first.

### Discord
- **Presets are here.** Your models can now keep as many named load configs as you want —
  "max speed", "long context", whatever — instead of each new tune wiping the last one.
- **Auto-tune now builds you a history.** Every tune you save becomes a preset tagged with
  its measured tok/s, so you can go back to the one that worked last week.
- Nothing to migrate: your existing tuning shows up as a preset automatically.

## [1.10.8] - 2026-08-13

### Added
- **MLX-VLM engine** (macOS Apple Silicon only, pip). Vision-language models on Apple's MLX
  framework — Qwen-VL, Gemma vision variants, LLaVA, and more — via an OpenAI-compatible
  `mlx_vlm.server`. No context/GPU-layer/KV knobs to set at load time; sampling is
  per-conversation only, same as Rapid-MLX.

### Fixed
- **APEX quantized GGUFs (localai-org/apex-quant) are now detected correctly.** These models
  were showing up with the model name literally displayed as "Safetensors" (confirmed: the
  files declare that string in a metadata field that isn't actually the model name — apparently
  a leftover from their conversion pipeline), and their quant tier wasn't recognized on the
  Discover tab. The name now falls back to the filename, and APEX's tier names (Nano / Mini /
  Compact / Balanced / Quality, optionally imatrix-calibrated) are recognized directly. If you
  already had an APEX model downloaded and tuned/pinned under its old "Safetensors" name, its
  saved load profile and pin won't carry over to the corrected name — re-run Auto-Tune once
  after updating. (#165)

### Discord
- **MLX-VLM is now a supported engine** — run vision-language models (Qwen-VL, Gemma vision,
  LLaVA, and more) locally on Apple Silicon with one-click install, no compiling required.
- **Fixed APEX quantized models** showing up with the wrong name and an unrecognized quant tier.

## [1.10.7] - 2026-08-11

### Added

- **A first-run setup wizard.** A fresh install now walks you through a short guided flow
  instead of dropping you on an empty Chat screen: pick how you'll use TurboLLM (casual chat,
  coding, tinkering, or full manual control), get a model recommended for your actual detected
  hardware — or bring your own from a folder you already have — watch it download and load for
  real, optionally auto-tune it, and try a real conversation or Code session before you're
  handed off. Skippable from every single step (top bar and a plain link, never a "are you
  sure?" dialog), safe to close mid-download, and resumable any time from a banner on the
  Models screen.
- **Developer profile hands off to the real Code launchpad** — pick "Developer" and your first
  "Open Code" click lands you on the same repo/model/task picker the Code section already has,
  not a mystery pre-made session.

### Changed

- The app nav is hidden while the setup wizard is open, and restored once you finish or skip it.

### Discord

- First run now walks you through picking a profile, getting a model recommended for your
  actual hardware, and trying a real conversation — instead of dropping you on an empty chat
  screen with no guidance.
- Skip it from any step if you'd rather set things up yourself; nothing you do in the wizard
  is ever destructive to work already in progress.

## [1.10.6] - 2026-08-07

### Fixed

- **Auto-tune no longer picks a configuration that secretly runs from system RAM.** When a model
  doesn't fit on your GPU, the driver doesn't fail — it quietly keeps the overflow in system memory,
  and the reported VRAM usage stops changing once the card is full. Auto-tune was reading only that
  number, so those configurations looked like a clean fit, and the search kept pushing more onto the
  GPU until it landed on one that crawled, timed out, or crashed. It now measures how much memory a
  configuration actually pushes into system RAM and rejects the ones that spill. On a 40 GB model
  and a 16 GB card, the offload settings that looked identical by VRAM turned out to differ by
  8.8 GB of hidden spill.
- **Auto-tune no longer gives up when its chosen configuration fails.** If the benchmark run
  crashed or timed out, the whole sweep ended with no result at all. It now steps back to the next
  safer setting and keeps going, so a run returns a working configuration instead of nothing.

### Changed

- **Auto-tune now picks the winner by how quickly you get a complete answer**, combining
  prompt-processing and generation speed, rather than by generation speed alone. Generation speed
  keeps improving as more of a model is forced onto the GPU — including past the point where it
  starts spilling — so optimising for it alone favoured settings that were slower in real use. On a
  32 GB model the newly-chosen setting finishes a turn 24% sooner than the old one.
- Auto-tune runs are also shorter, since detecting a bad configuration no longer requires waiting
  out a full benchmark.

### Discord

- Auto-tune could pick GPU settings that silently ran part of your model from system RAM — slow, and
  sometimes crashing. It now measures that directly and avoids those settings.
- It also picks the setting that gets you a complete answer fastest, instead of just the one with the
  highest raw generation speed. On one 32 GB model that's 24% quicker per turn.
- If a setting fails while being tested, auto-tune now falls back to the next safe one instead of
  ending with no result.

## [1.10.5] - 2026-08-07

### Fixed
- **Terminal-agent (`turbollm launch claude`) context meter could flicker between full and
  empty**, and **auto-compact could fail to fire at all** for a local model. Parallel Task-tool
  sub-agent calls share the same session as the main conversation turn, and the smaller sub-agent
  request could momentarily overwrite the Context ring with a much smaller number even though the
  real conversation hadn't shrunk — the ring now always reflects the session's largest request,
  not just the most recent one. Separately, the CLI now gets the real loaded model's context
  window passed explicitly, so it compacts against your actual local context instead of assuming
  a generic ~200K.
- **A multi-line first message could silently never reach the `claude` CLI** in a fresh Code
  session — since the composer's own hint text says "Shift+Enter for newline," a multi-line task
  description is the normal case, and it was being dropped instead of seeded, leaving the terminal
  open with no indication anything was wrong. Line breaks are now folded into the seeded command
  instead of disqualifying the whole message.
- **Local-model requests could show Claude Code's "Waiting for API response, retrying in `<n>`
  minutes" banner even though the model was actively working** — during a slow prefill on a large
  or uncached prompt, and while queued behind another request on a single-slot engine (e.g. a
  Task-tool sub-agent fan-out). The gateway now sends periodic keep-alive signals the whole time a
  request is waiting on the engine, so Claude Code's own idle-connection watchdog no longer
  mistakes real local-model work for a stalled connection.
- **The Workspace nav item always opened a brand-new chat**, even if you had a specific Code
  session or Routines panel open — navigating away (e.g. to Usage) and back now returns to exactly
  where you left off, for the current session.
- **The Workspace sidebar's collapsed/expanded state reset every time you switched screens** —
  collapsing it in a Code session and navigating elsewhere would re-expand it. It now stays exactly
  as you left it for the rest of the session.

### Discord
- Fixed a couple of real annoyances: the terminal-agent context meter could flicker or fail to
  auto-compact, a multi-line first message could silently vanish instead of starting your session,
  and Claude Code could show a false "Waiting for API response" banner while your local model was
  still genuinely working (including while queued behind another request).
- The Workspace nav item now remembers exactly where you were — the Code session or Routines panel
  you had open — instead of always landing on a new chat, and the sidebar's collapsed/expanded
  state now sticks for the rest of your session.

## [1.10.4] - 2026-08-06

### Fixed
- Auto-tune could recommend **zero** CPU offload for a MoE model that clearly needed some — on
  some engine builds (confirmed on BeeLlama.cpp) this silently spilled the model into system RAM
  instead of failing loudly, so auto-tune's own "0 experts on CPU" search step could look like it
  fit when it actually didn't. The offload count is now always passed explicitly to the engine,
  including zero, closing the ambiguity that let this happen.

### Discord
- Fixed a real auto-tune bug: it could occasionally recommend zero CPU offload for a MoE model that needed some, which silently tanked performance instead of erroring. Re-run Auto-Tune if a model has felt slower than it should since your last tune.

## [1.10.3] - 2026-08-06

### Changed
- If you've opted into the "Full" telemetry level, it now also reports which screens/buttons you
  interact with (click-level, no content — e.g. "Engines screen, install button") and which
  external coding-tool client is connecting to your local API (e.g. Claude Code, Cursor), on top
  of the model/feature usage it already reported. The "Anonymous" and "Off" levels are unaffected.
  Settings → Privacy → "Preview what we send" always shows the exact current payload for your
  level, and the README documents the full breakdown.
- Cleared 13 of 15 known dependency security advisories via routine updates (2 remain, both
  blocked on upstream releases not yet available).

### Fixed
- "Rename" and "Re-probe" are back for custom (git-built) engines on the Engines screen. A
  screen redesign several releases back had silently dropped these buttons from view even though
  renaming/re-probing kept working correctly underneath — they're now wired into the engine card
  again.

### Discord
- Fixed: "Rename" and "Re-probe" for your own custom-built engines, which had quietly stopped showing up a while back — they're back on the Engines screen.
- Cleared 13 known security advisories in our dependencies under the hood — nothing for you to do.
- If you've opted into full telemetry: it now also reports which screens/buttons you use and which coding-tool client connects to your API (Claude Code, Cursor, etc.), so we can see what's actually getting used. Totally optional — check exactly what's sent anytime in Settings → Privacy.

## [1.10.2] - 2026-08-05

### Added
- KV-cache quantization types are now discovered automatically from each engine's own `--help`
  output, instead of being hardcoded for one specific fork. Concretely: BeeLlama.cpp's KVarN cache
  types (`kvarn2`…`kvarn8`) now show up correctly in the KV cache type dropdown and work when
  loading a model — and any future fork's custom KV-cache types will too, without needing an app
  update.

### Discord
- KV-cache types now show up automatically for any engine fork instead of only one — if you use BeeLlama.cpp or another fork with custom KV-cache quant types, they'll now appear in the KV cache type dropdown out of the box.

## [1.10.1] - 2026-08-04

### Added
- Opt-in telemetry now reports **why** an engine install failed (network issue, no binary for
  your OS/platform, disk full, permission denied) instead of just pass/fail — makes a stuck
  install diagnosable instead of a silent dead end.
- Two telemetry event types that were designed but never actually sent anything now report real
  data (only relevant if you've opted into `full`): crash/failure signals, and a bucketed daily
  usage count per feature (never a raw number).

### Fixed
- Chat usage telemetry was undercounting: it only recognized the Stop-generation button, not
  actual message-sending or conversation activity. Only affects our own product-analytics
  accuracy — no user-visible behavior changed.
- Engine-load failure telemetry recognized fewer real out-of-memory/architecture/corruption
  messages than it should have, so more failures than necessary were logged as an unhelpful
  "other." Internal accuracy only.

### Discord
- Small internal update: fixed a telemetry accuracy bug (chat usage was being undercounted in
  our own analytics) and turned on two previously-inert telemetry signals — crash reporting and
  daily feature usage — for anyone on the `full` opt-in level. Nothing to do on your end, no
  behavior change in the app itself.

## [1.10.0] - 2026-08-04

### Added
- **Routines** — schedule a chat or Code task to run on its own, on a timer, with no one present.
  Pick "chat" (runs through a Customize → Agents persona) or "code" (runs a coding agent —
  in-app or the Claude Code CLI — against a real workspace) and a schedule (interval, daily, or
  weekly); a new routine always lands in "pending confirmation" and never fires until you
  explicitly confirm it in the Routines panel. From there, pause and resume it any time, trigger
  it manually with "Run now," and review every past fire's full result, error, or live tool-call
  approval in its run history — a routine that needs your OK mid-run (e.g. a Code routine about
  to run a command) waits for you instead of guessing. Chat and Code agents can set one up for
  you directly, describing the task in plain language.
  **Experimental, off by default** — turn it on in Settings → Experimental → Routines. While off,
  the whole feature stays out of the way: no Routines tab, no nav badge, and chat/Code both
  refuse to create one. Turning it off later also stops anything already scheduled from firing,
  not just new ones — a real off switch, not just a lock on the front door.

### Discord
- New, opt-in and still experimental: schedule a chat or Code task to run on its own on a timer — enable it in Settings → Experimental → Routines.

## [1.9.9] - 2026-08-03

### Fixed
- **Security: closed a sandbox escape in the `run_code` tool.** Code run through `run_code` could
  reach the real host process (full environment variables, arbitrary command execution) by walking
  from a shadowed built-in back to the host's own `Function`/`process` objects, instead of staying
  contained in its sandbox. The sandbox now runs in its own isolated JS realm with no host objects
  attached, in a separate worker thread with a hard memory/time ceiling, so a malicious or runaway
  script can no longer escape, hang, or crash the daemon.
- **"Auto-fit MoE CPU offload" now actually works.** This toggle (Model Detail panel, MoE models)
  was silently a no-op since it shipped — turning it on didn't engage llama.cpp's own smarter
  GPU/CPU placement the way it was supposed to, so a large MoE model could instantly run out of GPU
  memory and fail to load instead of gracefully spilling extra experts to system RAM. Fixed at the
  source: the toggle now genuinely hands the decision to llama.cpp.
- **AMD APU (Strix Halo, Ryzen AI) + ROCm: large models no longer hang on load.** A known upstream
  llama.cpp/ROCm issue on unified-memory APUs is now automatically worked around for big enough
  models, matching the confirmed fix from the reporter — no more hand-editing "Extra command-line
  flags" to add it yourself.
- The onboarding analytics funnel counted "building an engine from source" (an optional, manual,
  advanced-user action from the Engines screen) as a required setup step, which made it look like
  almost every install got stuck partway through setup — it didn't. That step is removed from the
  funnel, and a real "first message sent" step was added so onboarding is measured accurately.
  Internal analytics only; no visible app behavior changes.

### Discord
- Fixed a real sandbox-escape bug in the code-execution tool (`run_code`) — patched, no action needed beyond updating.
- "Auto-fit MoE CPU offload" for big Mixture-of-Experts models actually does something now — previously it silently did nothing, which could crash a load that should've fit.
- AMD Strix Halo / Ryzen AI users: the ROCm load-hang on large models is now auto-worked-around, no manual flag needed.

## [1.9.8] - 2026-08-02

### Changed
- **Telemetry now defaults to full (usage + benchmarks + crash reports) for every install, with no first-run prompt.** The forced choice card is gone — turning telemetry on is what makes the auto-tune speed estimates and setup-health data real instead of guesses, and the previous card meant almost no install ever completed it. Change your level any time from Settings → Privacy & telemetry; switching to Off still records only that one choice and nothing else, ever. Never sent: your conversations, prompts, files, paths, or keys.

### Fixed
- **A Code session whose project folder no longer exists now says so clearly, instead of "Cannot create process, error code: 267."** Reachable whenever a project is moved, renamed, deleted, an external drive gets unplugged, or a session's git worktree is removed by hand — the session also no longer looks stuck/undeletable afterward.
- **The Code launchpad's stats (Sessions / Tasks shipped / Files touched / Diff shipped) now count edits made through the terminal-agent Claude CLI**, not just the in-app agent. A CLI session applies its own edits in a subprocess and never reported back, so real work through it was invisible to the dashboard no matter how much happened. Only edits actually confirmed applied are counted — a failed or declined edit, or a retry, is never double-credited.

### Discord
- Telemetry now defaults to on (usage + benchmarks + crash reports) instead of asking on first run — it's what makes the speed estimates and setup-health picture real. Change it any time in Settings → Privacy & telemetry; Off still means basically nothing leaves your machine.
- Fixed: a Code session pointed at a deleted/moved project folder now gives a clear error instead of a cryptic Windows error code.
- Fixed: the Code launchpad's stats now count edits made through the terminal `claude` CLI, not just the in-app agent.

## [1.9.7] - 2026-08-01

### Added
- **"Use worktree" now creates a real, isolated git worktree.** Ticking it runs the session in its own checkout on its own branch at `<your-repo>/.turbollm/worktrees/<branch>`, so your actual checkout and current branch are never touched and `git status` in your repo stays clean while the agent works. Everything the session does happens in that worktree — the agent's edits, the `!command` shell escape, and the Commit / Push / diff actions. Deleting the session removes the worktree but never destroys work: if it still has uncommitted changes the removal is refused and you're given the exact command to finish, and committed work always survives because removing a worktree doesn't delete its branch. A branch name that's already taken is suffixed rather than reused, and a folder that isn't a git repository tells you so instead of silently working in it directly.

### Fixed
- **The "Use worktree" toggle previously did nothing at all.** It has been in the composer for several releases, described as "an isolated checkout on its own branch" — but nothing behind it was ever implemented, so the agent edited your real working tree on your current branch regardless. If you ticked it expecting your checkout to be protected, it wasn't. It now does what it always said it did.

### Discord
- "Use worktree" in Code now actually works. It had been in the composer for a while promising an isolated checkout on its own branch, but nothing behind it was implemented — the agent edited your real working tree regardless. Ticking it now runs the session in a genuine git worktree, so your own checkout and branch stay untouched.
- Deleting a session cleans up its worktree, but never at the cost of unmerged work: uncommitted changes block the removal and tell you how to finish it, and committed work always survives on its branch.

## [1.9.6] - 2026-08-01

### Added
- The Claude Code agent now follows the same working rules the in-app agent already did: it researches before it retries, looks up a package's current version and real documentation before adding a dependency, searches the web instead of guessing when something fails twice in a row, and gets stopped when it falls into a loop calling the same tool with the same arguments over and over.
- A fresh Code session's first message is now sent to the Claude Code agent automatically — previously the terminal opened empty and you had to type your message a second time.
- Background agents are now capped at the number of requests your engine can actually run at once, and the rest queue. Before, a fan-out of parallel agents all hit the engine together and evicted each other's cached prompt, so every one of them started over from scratch.

### Fixed
- **Web search in the Claude Code agent returned nothing at all, silently.** Every search came back empty with no error, so the agent quietly answered from memory instead — including for questions where it had explicitly decided it needed current information. Searches now return real, cited results.
- Web search and page fetches are no longer blocked by a permission prompt in Auto mode, where there is nobody present to answer one. Plan and Ask still ask, exactly as before.
- The Claude Code agent no longer starts up thinking it is a nested session of another agent when TurboLLM itself was launched from inside one — which turned its output plain white and silently disabled its transcript saving.
- On Node 25, a `DeprecationWarning` was printed on every Code-session open — once into TurboLLM's own console and once directly into the Code terminal, where it read as an unexplained error. Fixed, along with the real bug behind it: arguments containing a space (or a `|`, which every TurboLLM model key contains) could be split apart before reaching the agent.

### Discord
- Web search in the Claude Code agent was silently returning nothing — every search came back empty with no error, so the agent quietly answered from memory. It now returns real, cited results.
- Your first message in a new Code session is sent automatically instead of needing to be typed twice.
- The Claude Code agent now follows the same rules the in-app agent does: research before retrying, check a package's real version and docs before adding it, and stop instead of looping on the same failing tool call.
- Parallel background agents now queue to match what your engine can actually run, instead of all piling in at once and making each other slower.

## [1.9.5] - 2026-07-31

### Fixed
- llama.cpp-family engines now get 10 minutes to finish loading a model before TurboLLM gives up, instead of a flat 2 minutes — a large model that has to page in from disk (especially on unified-memory setups) could genuinely still be loading, not stuck.
- When that load-timeout did fire, the error shown was a generic "the engine process exited unexpectedly" instead of the real reason ("didn't become ready in time") — fixed so the actual cause is always shown.

### Discord
- Fixed: large models now get more time to finish loading before TurboLLM gives up, and if a load genuinely times out you'll now see why instead of a generic error.

## [1.9.4] - 2026-07-31

### Fixed
- A failed model load (readiness timeout, crash) now shows an error message and log excerpt wherever you are in the app — Chat, Code, anywhere. Previously that detail only ever appeared on the Engines screen, so a load that failed while you were chatting just went silent, with the "Loading model…" indicator disappearing and no explanation.
- Chat's "Loading model…" indicator now shows elapsed seconds, so a slow-but-still-loading model doesn't look frozen.

### Discord
- Fixed: if a model load fails, TurboLLM now tells you exactly why (right in Chat/Code) instead of silently giving up with no explanation.

## [1.9.3] - 2026-07-30

### Added
- Added logging and analytics.

### Discord
- Added logging and analytics.

## [1.9.2] - 2026-07-30

### Fixed
- **AMD APUs with shared memory (Strix Halo, Ryzen AI, and friends) reported almost no VRAM.**
  Only the small BIOS carveout was counted — a box with 108 GiB of GPU-shareable memory was
  detected as having 1.1 GB — so every model warned it would "spill to system RAM", quant
  auto-selection always picked the smallest file, and Auto-tune found nothing that fit. On these
  chips the shared (GTT) pool is the same memory at the same speed as the carveout, so it now
  counts toward the VRAM budget. Discrete cards are unaffected: their shared pool sits across
  PCIe and is still excluded. (Thanks @PCAssistSoftware, #85.)
- **Linux: the GPU name in Settings → Hardware** showed a raw PCI dump
  (`c6:00.0 Display controller Advanced Micro Devices, Inc. …`) instead of the device name.
- **An integrated GPU next to a graphics card from the same vendor inflated the VRAM estimate.**
  The two were added together, but an integrated GPU's memory *is* your system RAM — so the
  estimate double-counted it and could green-light a model far too big for the actual card. The
  integrated GPU is now excluded whenever a real card is present, and still counted in full when
  it's the only GPU you have.
- **Customize → Agents and Skills: card titles were cut off** ("De…", "Bla…"), so you couldn't
  tell which agent was which. The cards are wider and the "built-in" badge no longer competes
  with the name for the same row. (Thanks @PCAssistSoftware, #84.)

### Discord
- Big one for AMD APU owners (Strix Halo, Ryzen AI): TurboLLM now sees the **full** shared GPU memory pool instead of just the tiny BIOS carve-out, so models stop warning they'll spill to system RAM and auto-tune finally has something that fits.
- If you run an integrated GPU alongside a real graphics card, the VRAM estimate no longer double-counts your system RAM — no more "it said it would fit" surprises.
- Customize → Agents and Skills: you can actually read the card titles now.

## [1.9.1] - 2026-07-29

**Run Claude Code itself inside a Code session, on your local model — plus Docker deployment for NVIDIA/AMD GPUs, and a batch of gateway fixes.**

### Added
- **Claude Code runs inside Code.** Pick `claude` as your Code agent (Settings → Code agent) and a
  session opens it in a full-screen terminal on your local model, in your project folder. The
  model picker, context ring, thinking-budget slider and stats row all keep working around it —
  the CLI replaces the transcript, not the controls. This needs an optional native terminal
  component; where it can't be installed, TurboLLM runs normally and simply doesn't offer the
  agent.
- **The CLI starts in the mode you picked.** Auto, Plan first, or Ask each step now carries over to
  Claude Code's own permission mode instead of it always starting on its default.
- **Terminal sessions survive a daemon restart.** Restarting TurboLLM no longer loses the
  conversation — reopening the session resumes that exact conversation, not whichever one happened
  to be most recent in the folder.
- **The thinking-budget slider applies to the CLI live**, per request, with no restart.
- **Switching models keeps your scrollback.** Choosing a different model drives the CLI's own
  `/model` command instead of killing and relaunching the terminal.
- **Docker deployment for NVIDIA (CUDA) and AMD (ROCm) GPUs** — ready-made `Dockerfile`s and
  `docker-compose` configurations that run TurboLLM in an isolated container while still reaching
  your GPU directly. Setup steps for both are in the README. (Thanks @ahmadteeb, #83.)

### Changed
- **The Code stats row is readable.** Each number is labelled (`Think 3.0k · Context 15% of 200.0k
  · Last turn ↑36.6k ↓36 · 2.0 tok/s`) instead of one run-on string, and it's now the same
  component whether you're using the built-in agent or a CLI.
- **The terminal pane** got the same side margins as the bar beneath it, and no longer shows a
  scrollbar over the CLI's own interface (wheel scrolling is unchanged).
- **The Code agent picker offers `turbollm` and `claude` only.** `pi` and `opencode` are withdrawn
  until their terminal integration is verified against a real binary — no half-working choices.

### Fixed
- **`400 Failed to initialize samplers: failed to parse grammar`** when using tools with some
  models — certain validation keywords in a tool's schema (length/size/range limits) blew
  llama.cpp's grammar limits and failed the *entire* request, not just the offending field.
- **Requests rejected by models with strict chat templates** ("System message must be at the
  beginning") — mid-conversation system messages are now folded into the leading one.
- **Engine errors are reported as they really are.** A bad request, an incompatible model, an
  overloaded engine and a crash used to arrive as the same generic 500 with no way to tell them
  apart.
- **Switching models while an agent was working could start a second engine** and load two models
  at once.
- **Android: GPU detection and the Engines tab.** GPU detection now works on Android, and the
  Engines tab renders correctly there instead of breaking. (Thanks @ciroprogamer, #80.)

### Discord
- You can now run **Claude Code itself inside TurboLLM's Code tab**, driven by your local model —
  in a real terminal, in your project folder, with the model picker and thinking-budget slider
  still right there. It picks up the mode you chose, and survives a restart of TurboLLM.
- Fixed the **`failed to parse grammar` error** that broke tool calls on some models, and requests
  being rejected outright by models with strict chat templates.
- Model errors now say what actually went wrong instead of a generic failure.
- **TurboLLM now runs in Docker**, with ready-made NVIDIA (CUDA) and AMD (ROCm) setups that still
  reach your GPU directly — thanks to @ahmadteeb. And on Android, GPU detection and the Engines
  tab are fixed — thanks to @ciroprogamer.

## [1.9.0] - 2026-07-25

**Code is now available to everyone by default, and can be exposed to other AI coding tools over MCP.**

### Added
- **Code is generally available.** No longer an opt-in experimental toggle — it's on for every
  install, no setup required.
- **`turbollm mcp-server`** — exposes Code as an MCP tool (`delegate_code_task`) so other
  MCP-compatible tools (Claude Desktop, Cursor, Windsurf, Cline, Claude Code, and more — not
  TurboLLM-specific) can hand off real coding tasks to your local model. A new "TurboLLM MCP"
  section in Developer walks through setup for any of them.
- **MCP marketplace:** added Context7 and Firecrawl to the built-in MCP server catalog.
- **AGENTS.md support is now configurable** — set your own project and global AGENTS.md file
  paths instead of only the default location.
- **Real token/sec stats for Code**, shown per turn instead of missing entirely.
- **Tool-call lines in Code now visually distinguish reads from writes**, so it's easier to see at
  a glance what the agent actually changed.

### Changed
- **Reverting further back in Code now just works**, instead of requiring you to resume first —
  a second revert cleanly supersedes the first.
- **The Developer pane's Server URL now shows your LAN address** when sharing is on, instead of
  `localhost` (which only works from this machine).

### Fixed
- **Two real security gaps closed in the Developer pane's API key management:** while LAN sharing
  is on and "Require an API key" is off, key management (viewing, creating, and revoking keys, and
  the per-CLI connect setup snippets that embed a live key) is now restricted to this machine only
  — previously any device on the network could reach it with no credential at all.
- **A rare crash during very long, continuous Code turns** — the daemon now proactively stops a
  turn just before it would hit the model's real context limit, instead of erroring out.
- **AGENTS.md/CLAUDE.md content was being sent to the model twice every turn** in Code — now sent
  once.

### Discord
- Code just graduated from "experimental" to on-by-default for everyone.
- You can now plug TurboLLM's Code agent into Claude Desktop, Cursor, Windsurf, Cline, or any other
  MCP-compatible tool — not just Claude Code — via a new `turbollm mcp-server` command. Setup
  instructions are right there in the Developer tab.
- Closed two real security holes: on an open, unauthenticated LAN, another device could previously
  view/create/revoke your API keys or grab a live one from the connect-setup snippets just by
  loading the page. Both now require you to be on the host machine (or have auth turned on).
- Reverting further back in a Code session now just works, instead of demanding you resume first.

## [1.8.7] - 2026-07-24

**Code feature: a denser, more familiar terminal-style redesign, a real prefill progress bar, and a fix for a rare stuck-loop bug.**

### Added
- **Real prefill progress bar in Code.** While the model is processing a large prompt, Code now
  shows live progress (processed/total tokens) by polling the local engine's `/slots` endpoint —
  independent of the underlying agent SDK, which doesn't expose this natively.
- **Consecutive similar terminal commands are now grouped** into a single expandable unit (e.g. a
  run of `git` commands) instead of each appearing as its own separate line.
- **A hard stop for tool-call loops.** If the model keeps repeating the exact same tool call after
  already being told to stop, the run is now aborted outright and reported as a stopped run,
  instead of silently repeating the same unhelpful nudge forever.

### Changed
- **Code's UI redesigned toward a denser, more familiar terminal feel** — closer to what users of
  tools like opencode/Claude Code CLI already expect: flat tool-call lines instead of cards, a
  persistent stats footer, a loaded-resources header (AGENTS.md/skills), and updated icons.

### Fixed
- User message cards in Code had an odd, hard-to-notice copy/revert button layout and low-contrast
  background in dark theme — buttons moved outside the card and background contrast increased.
- Terminal commands run by the agent now default to **collapsed** instead of expanded.
- Removed a duplicate stat ("Auto · 16% ctx") that was shown twice in the Code composer footer.
- A visual clipping bug on the "running" status banner's rounded corners.

### Discord
- Code now shows a live prefill progress bar while the model processes large prompts.
- Code's UI got a denser, more familiar terminal-style redesign — flat tool lines, a persistent
  stats footer, and grouped terminal commands.
- Fixed a rare bug where a stuck AI tool-call loop in Code could repeat forever instead of
  stopping.

## [1.8.6] - 2026-07-24

**New engine: Solar Open 2, via a checksum-verified patch build.**

### Added
- **Solar Open 2 (250B-A15B) engine catalog entry.** Its architecture isn't in mainline
  llama.cpp yet — this builds official llama.cpp at a pinned commit with a community patch
  applied, entirely through the existing "Build from source" 1-click flow. The patch is
  downloaded and verified against a pinned SHA-256 before it's ever applied; a mismatch hard-fails
  the build with no fallback.
- The 1-click build pipeline gained a general `patchUrl`/`patchSha256` capability — reusable by
  any future engine that needs a pre-compile patch, not specific to this one.

### Fixed
- **Building official llama.cpp from source could fail on Windows with "Filename too long."**
  `core.longpaths` was never set, so any repo with deeply-nested paths (llama.cpp's own
  `tools/ui` and `examples/llama.swiftui` included) broke the checkout. Not specific to any one
  engine — this affected every Windows "Build from source" flow against the official repo.
- **The Engines screen could misreport a catalog entry as already built.** The "is this already
  installed" check matched any registered build of the same repository URL, ignoring which
  commit/patch it was built from — so an existing plain llama.cpp build could make a
  differently-pinned entry (like Solar Open 2) falsely show as installed, handing out a binary
  that didn't actually have the needed support.

### Discord
- New engine: **Solar Open 2** (Upstage's 250B model) — 1-click build right from the Engines
  screen, patch verified automatically before it's applied.
- Fixed a Windows bug where building official llama.cpp from source could fail on repos with long
  file paths.

## [1.8.5] - 2026-07-23

**Three gateway bugs fixed, all affecting the Claude Code / Anthropic-protocol integration
(`turbollm launch claude`).**

### Fixed
- **The OpenAI-compatible `/v1/*` pass-through could return a bodyless 500.** A client
  disconnecting at just the wrong moment (before its engine request was sent) left `fetch()` an
  already-aborted signal, which throws immediately with no guard around it. Now caught and
  returned as a structured error distinguishing a client disconnect from a real engine-unreachable
  failure.
- **Claude Code's extended-thinking budget was never forwarded to the local model.** With no
  budget set, the model could spend its entire response budget on reasoning and never reach a
  visible answer — the request succeeded, it just looked like silence. Now forwarded to the
  engine (defaulting to a conservative share of the response budget when the client leaves it
  unset), and bounded so an explicit budget can't do the same thing when a server-side response
  cap is configured.
- **A hook-injected context message could get silently misread as something the assistant had
  already said**, which made the local model treat its turn as already finished and produce no
  visible response at all — the real root cause of `turbollm launch claude` intermittently
  producing nothing. Now mapped correctly.

### Discord
- Fixed a bug where `turbollm launch claude` could silently produce no response at all — no error, just silence.
- Local models used with Claude Code now budget their reasoning properly instead of occasionally spending the whole response on thinking.

## [1.8.4] - 2026-07-22

**Two new engine catalog entries, and downloads can now actually be resumed.**

### Added
- **Engine catalog: Prism and BeeLlama** — two llama.cpp forks, build-from-source (guided
  walkthrough). Prism specializes in 1-2 bit ternary/Bonsai models; BeeLlama adds
  variance-normalized KV-cache quantization (KVarN), a KV precision tail, and adaptive DFlash
  speculative decoding.

### Fixed
- **Interrupted downloads can now be resumed.** A download interrupted mid-transfer (e.g. a daemon
  restart) previously came back showing "Paused" with no way to continue it — Cancel was the only
  option. A Resume action now picks up exactly where it left off, byte-for-byte.

### Discord
- Two new engines in the catalog: **Prism** (great for 1-2 bit ternary models) and **BeeLlama**
  (better KV-cache compression + speculative decoding). Both build from source with a guided
  walkthrough — no manual setup.
- Fixed a real annoyance: an interrupted download used to be stuck forever with no way to continue
  it. Now it just resumes.

## [1.8.3] - 2026-07-22

**API token tracking, tool/model config batch, and two real bug fixes (mmproj pairing, an
`/api/*` CORS hole).**

### Added
- **Usage tracking now covers the gateway, not just in-app chat** — tokens hitting the
  OpenAI/Anthropic-compatible gateway from external tools (Claude Code, other CLIs/extensions)
  now count toward the Overview totals and lifetime milestone, with a dedicated API tab for the
  breakdown by source and model. (#71)
- **Auto-allow-all tools toggle** (Settings → Tools & safety) — skip the approval prompt for every
  tool set to Ask; a tool explicitly set to Deny still stays blocked.
- **Custom/raw engine flags** — a field in the model config panel to append arbitrary
  command-line flags to the launch command.
- **Per-model engine port** — pin a model's engine to a specific port instead of always
  auto-assigning the first free one.
- **Independent K/V cache quant** — the KV cache type is now two selects (K and V) instead of one
  combined dropdown, so you can e.g. keep K at full quality while quantizing V.
- **Copy launch command** — copies the exact command to run the loaded model standalone with
  llama.cpp/the fork directly, no TurboLLM required.

### Fixed
- **Security: `/api/*` had wildcard CORS**, letting any website silently read a loopback user's
  GPU/CPU/RAM via unauthenticated `/api/v1/sysinfo` while the daemon ran. Tightened to an origin
  allowlist; the OpenAI/Anthropic gateway (`/v1/*`) stays fully open, as it needs to be.
- **A folder with more than one vision model could load the wrong image projector** onto a model,
  which then failed to start. Projector pairing now matches by filename correlation, falling back
  to closest-modified-time, instead of always picking the directory's largest file.
- **VRAM estimate assumed the V cache quant always matched K** — now weighted independently, so an
  asymmetric K/V setting (e.g. K=q8_0, V=f16) reads correctly instead of over- or under-estimating.
- Two token-tracking gaps found while building the API tab above: a non-streaming OpenAI-compatible
  request could silently record zero usage, and a streaming one omitted usage entirely without an
  explicit opt-in flag.

### Discord
- New Usage → API tab shows how many tokens Claude Code and other external tools are pulling through TurboLLM — not just in-app chat.
- Auto-allow-all toggle to skip tool approval prompts when you want; Deny always still blocks.
- Model config: pin a model to a specific port, add custom launch flags, set K and V cache quant separately, and copy a ready-to-run llama.cpp command.
- Fixed a bug where a folder with more than one vision model could load the wrong image projector.
- Closed a security hole where any website could quietly read your GPU info while TurboLLM was running.

## [1.8.2] - 2026-07-21

**Research mode that works to stay current, correct VRAM estimates for modern models, and a batch
of chat-UI polish.**

### Fixed
- **Research mode no longer leans on stale training data.** A full overhaul of the research
  pipeline: it now reads each source's real publication date, prefers primary/official sources
  over "best of" listicles, discovers what's *current* before drilling into names it already
  remembers, hands the model far more of each page to read (not a one-sentence snippet),
  de-duplicates results, and searches more before composing an answer. Ask it something like "the
  best open models for my GPU" and it works to surface today's answer instead of last year's.
- **VRAM fit estimates were badly over-counting for modern models.** Recent Qwen (3.5 / 3.6 /
  Next) and Gemma (3 / 4) use attention designs where only some layers keep a growing KV cache, but
  TurboLLM counted every layer at full context — over-estimating KV-cache memory by up to ~18× and
  wrongly flagging models as "tight" or "won't fit." Estimates now read the model's real attention
  layout from the GGUF. Models whose layout isn't declared keep the previous conservative estimate.
- **Chat markdown now renders with proper styling** — headings, lists, tables, and code blocks
  (with a language label and syntax highlighting) were previously flat, unstyled text.
- **Low-contrast text fixed** — faint/secondary text now meets WCAG AA contrast in both dark and
  light themes.
- **Scroll position is preserved when switching between conversations** instead of jumping to the
  bottom.
- **Windows: discrete AMD/Intel GPUs no longer misreport as ~4 GB VRAM** when the registry read
  exits with a non-zero status — the valid 64-bit VRAM value is now kept. (Thanks @almshary, #69.)
- **Code: the agent no longer gets stuck repeating the same action.** A local model could fall
  into an infinite loop, calling the same tool with the same arguments over and over — the run
  never finished and Stop/queue couldn't take effect. It now detects a repeated identical call and
  automatically breaks the model out of the loop, and its built-in "stop retrying, look it up"
  guidance (which had been silently ineffective) works again.

### Discord
- Code no longer gets stuck in an infinite loop repeating the same action — it now detects when a local model keeps making the identical call and automatically breaks it out so the run can finish.
- Research mode got a big accuracy overhaul — it now checks how recent each source is, prefers official/primary sources over SEO "best of" listicles, and reads full pages instead of snippets, so it works to give you today's answer instead of last year's.
- VRAM fit estimates are now correct for modern Qwen and Gemma models — TurboLLM was massively over-counting KV-cache memory and wrongly saying big models "won't fit" when they actually do.
- Chat renders markdown properly now (headings, tables, code blocks with syntax highlighting), text contrast is fixed in dark and light themes, and your scroll position is kept when you switch chats.
- Windows fix: AMD/Intel GPUs that were showing 4 GB now report their real VRAM — thanks to contributor @almshary.

## [1.8.1] - 2026-07-17

**A large batch of reliability fixes — auto-tune accuracy, Code's revert-to-message and /compact,
and a real VRAM-detection bug — plus an opt-in MoE auto-tune "VRAM-spill" search.**

### Added
- **MoE auto-tune "VRAM-spill" search** (opt-in) — set VRAM headroom to 0 (Settings → Models &
  loading → Advanced) to let auto-tune keep pushing more experts onto the GPU past its normal
  safety margin, as long as both generation AND prompt-processing speed keep improving. Off by
  default; your configured headroom is otherwise always honored exactly as before.
- Auto-tune's results dialog now also shows prefill (prompt-processing) speed, not just generation
  speed.

### Fixed
- **Auto-tune vs. real chat speed gap** — the benchmark now uses a representative prompt and depth
  instead of a short generic one, so the tok/s it reports is much closer to what you'll actually
  see in a real conversation.
- **Auto-tune no longer picks the KV-cache type for you** — it tunes GPU/CPU offload on whichever
  KV type you already have selected, and shows an advisory note (not an automatic switch) when a
  faster type is available. Fixes a case where the "quality-preserving" pick auto-tune made was
  measurably slower and used more VRAM than a manual choice.
- Auto-tune wrongly skipped single-GPU placement whenever a model missed fitting fully on one card
  by even a hair, forcing a slower cross-GPU split even when the split had plenty of room to spare
  (#62). A related fix stops a noisy VRAM reading from silently ruling out a smaller KV-cache type.
- Auto-tune could lose an unsaved manual config edit when a run started, and Cancel could take up
  to 8 seconds to actually stop.
- **AMD/Intel dedicated GPUs on Windows could be reported as ~4 GB VRAM** regardless of their real
  size, due to a 32-bit limit in the Windows API used to read it (#63).
- **1-click engine build failed with a bare "Code 1"** for a repo that isn't a CMake project (e.g.
  exllamav3) — now fails fast with a clear explanation instead (#61).
- **Code: long sessions that ran out of context just failed** instead of compacting, with no way
  to continue; a related crash from a background language-server message race is also fixed (#60).
- **Code: revert-to-message was fundamentally broken** — reverting to an earlier message could
  leave it (and its reply) still showing, or in some cases hide the wrong part of the conversation
  entirely. Reverting now correctly discards the reverted message and everything after it, and
  `/resume` still brings it back exactly as before.
- **Code: manual `/compact` always said "nothing to compact,"** no matter how long the real
  conversation was — root-caused to how a session's most recent turn interacted with the
  underlying compaction logic. Also added a real "Compacting conversation…" indicator; previously
  the composer just went blank with no feedback while it worked.
- Code: Blank persona could still leak tool instructions into the model despite promising none; an
  aborted/empty message kept showing Copy/Edit controls; an interrupted generation could show 0
  tokens even though real output was saved; and hover-only actions in chat/Code were unreachable on
  touch devices — all fixed.
- Code: custom-added engines (via "Add via git repo" or a manual path) now get the same
  Disable/Enable/Delete/Rebuild controls a built-in catalog engine has.
- Sidebar conversation titles now update live without a page reload; an auto-generated title no
  longer gets derailed by injected memory facts on a brand-new chat.
- macOS engine parity fixes (Metal builds, Rapid-MLX, and other cross-engine fixes) (#50).

### Discord
- Fixed a real VRAM-detection bug that showed some AMD/Intel GPUs as ~4 GB regardless of their
  actual size.
- Auto-tune is noticeably more accurate now — it no longer silently picks a slower KV-cache type
  or skips single-GPU placement when it shouldn't, and its benchmark better matches real chat speed.
- Code's revert-to-message and manual `/compact` were both broken in ways that made long coding
  sessions painful — both are fixed, and `/compact` now shows real progress instead of going silent.
- New opt-in "VRAM-spill" search for MoE models — trade a configurable safety margin for extra
  speed, only if you turn it on.

## [1.8.0] - 2026-07-14

**Code — a local coding agent that reads, edits, and runs commands in a real project directory,
entirely on your own machine — plus graduated thinking-budget control and a new Experimental
settings section.**

### Added
- **Code** (Workspace → Code, opt-in via Settings → Experimental) — a local coding agent built on
  the same model you already have loaded. Point it at a real repo folder (optionally in an
  isolated git worktree so your checkout stays untouched), hand it a task, and it plans, edits
  files, runs shell commands, and reports a real diff — all local, nothing leaves your machine.
  - **Session workspace**: persistent sessions with archive/filters, revert-to-message (with
    optional real file-edit reversal), "Add context" file attachments, honest skill invocation,
    `AGENTS.md`/`agents.md` support, transcript copy, and a real "Coding activity" dashboard
    (sessions, tasks shipped, files touched, diff shipped, streaks) — no mock data.
  - **Real LSP integration** for TypeScript/JavaScript and Python — Code detects the language,
    installs the language server if needed, and uses it for edits.
  - **The same tools Chat gets from Customize** — any connected MCP server, plus the sandboxed
    `run_code` tool — are now available to Code sessions too.
  - **Independent API-key gating** on non-host devices, separate from Chat's own gate.
- **Graduated thinking-budget control** (Chat and Code) — a real token-budget slider, not just an
  on/off toggle: cap reasoning to a specific token count, turn it off entirely, or leave it
  unlimited.
- **Settings → Experimental** — a new opt-in section gating three still-in-progress features
  (Code, Memory, Cloud Launch/RunPod), off by default. Disabling Code removes its entry point
  entirely.

### Fixed
- macOS: Metal builds, Rapid-MLX, and other cross-engine parity fixes (#50).
- Multi-GPU: the auto-tuner now tunes the actual split across cards, not just offload + KV quant
  (#57).
- Code: a turn could truncate to almost no output (a single reasoning token, then a hard stop)
  whenever the prompt — system prompt plus the full tool-schema catalog — used a large enough
  share of the loaded model's context window. Every Code turn now generates until it naturally
  finishes or the context genuinely runs out, instead of stopping at a stale token ceiling fixed
  at model-load time.
- Code: context-usage % now updates live during a run and no longer drops to near-zero on an
  aborted turn or resets to 0% right after a completed turn.
- Code: message and tool-call order is now preserved exactly as it happened on completed turns.
- Code: a stop hit while a turn was queued behind another generation is now recorded as a clean
  interrupt instead of a cryptic failure.

### Discord
**Features**
- **Thinking-budget slider** — dial reasoning length up, down, or off, for both Chat and Code.

**Bugfix**
- macOS: Metal builds, Rapid-MLX, and other cross-engine parity fixes.
- Multi-GPU: the auto-tuner now tunes the actual split across cards, not just offload + KV quant.

**Experimental** *(Settings → Experimental, off by default)*
- **Code** — a local coding agent, right in TurboLLM. Point it at a project folder, describe a task, and it reads, edits, and runs commands to get it done — entirely on your own GPU.
- **Memory**'s on/off switch now lives here too (its settings stay in General).
- **Cloud Launch (RunPod)** — earliest stage, a toggle for what's coming.

## [1.7.7] - 2026-07-10

**Custom engine self-service, auto-fit GPU/MoE offload, and two real bug fixes.**

### Added
- **Custom engine: build from any git repo** — Engines → "Add via git repo" lets you point at
  any llama.cpp-compatible fork's URL (+ optional branch) and build it in-app with one click,
  reusing the existing build pipeline. No more manually cloning and adding the binary by hand.
- **Auto-fit GPU layers / MoE CPU offload** — new toggles in a model's Load settings (and
  honored by Auto-tune) that let llama.cpp decide the GPU/CPU split for you at load time,
  instead of a fixed number — useful when a large context or model doesn't fit the old fixed
  default. Off by default.

### Fixed
- A brief empty message bubble could appear above the real reply on a fresh chat send, with
  working Copy/Edit/Delete controls on it — a backend placeholder message racing the UI's
  optimistic refresh.
- On a machine with an integrated GPU, its VRAM was sometimes reported as if it were dedicated
  graphics memory, causing wrong model-quant defaults and false "won't fit" warnings.

### Discord
- Add a custom engine straight from a git repo URL and build it in one click — no more manual clone-and-point.
- New "Auto-fit" option for GPU layers and MoE offload: let TurboLLM figure out the best split automatically instead of guessing a number yourself.
- Fixed a rare empty-message flash in chat and a VRAM-reporting bug on integrated GPUs.

## [1.7.6] - 2026-07-09

**Token usage dashboard and an opt-in auto-memory feature.**

### Added
- **Usage dashboard** (new nav tab, replaces nothing — sits above Developer) — an adaptive
  GitHub-style activity heatmap (1-hour boxes for the 7-day view, 12-hour for 30-day, 1-day for
  all-time, always the same overall size), 8 stat tiles (sessions, messages, total tokens, active
  days, streaks, peak hour, favorite model), a per-model tab with a stacked usage chart and ranked
  legend, and a lifetime milestone ladder with a rotating "you've generated more tokens than X"
  comparison.
- **Auto-memory** (Settings → Memory, tagged **Experimental**, off by default) — silently extracts
  durable facts you mention in chat (name, preferences, hardware, projects) using the model you
  already have loaded, and adds them to future new conversations. Nothing leaves your device. A
  reviewable, deletable fact list lives right in the toggle section — turning it off immediately
  stops new facts from being injected into new chats.

### Discord
- Added a usage dashboard to show your tokens — input and output, per model, with a daily
  activity heatmap and streaks.
- Added an experimental auto-memory option (off by default): TurboLLM can remember things you
  mention, like your name or hardware, and bring them into new chats. Reviewable and deletable
  from Settings, and it never leaves your machine.

## [1.7.5] - 2026-07-09

**Chat branching, message editing, preserve-thinking, and a background-generation UX pass — plus a real CUDA fallback bug and a model-swap silent failure fixed.**

### Added
- **Chat branching** — editing a message or regenerating a reply no longer overwrites history:
  both create a branch, switchable via a ‹ 1/2 › control on the message, including nested branch
  points (branching inside an already-branched conversation).
- **In-place message editing for assistant replies** — fixes the text without triggering a new
  generation; shows an "Edited" tag.
- **Preserve thinking across turns** (Thread settings) — resends the model's past reasoning on
  later turns, not just its final answers. On by default for new conversations.
- **Thread settings usable on a blank chat** — reachable as soon as a model is loaded, even
  before the first message is sent.
- **Sampling sliders now default to the loaded model's own recommended values** instead of fixed
  generic constants.
- **Skills list in Thread settings is now collapsible** (collapsed by default) with a master
  on/off checkbox.
- **Pinned models now sort to the top of the chat model picker**, not just the Library list.
- **Background-generation sidebar indicators** — a live spinner on any conversation still
  generating in the background, and a dot on one that finished while you were elsewhere.

### Changed
- **Switching conversations no longer cancels an in-flight reply** — it keeps generating and
  saves normally; only an explicit Stop/Eject/delete cancels a generation now.
- Custom-added engines now render their own card in the engine gallery instead of being invisible
  next to auto-downloaded official builds.

### Fixed
- The CUDA backend could silently fall back to CPU if its cudart runtime bundle never finished
  downloading — a completeness check now catches this and backfills existing installs without
  forcing a re-download.
- Reloading the same model or switching models could sometimes leave nothing loaded, with no
  error shown — a slow engine stop could abandon the load silently.
- Engine directory scanning could crash on a permission-restricted subfolder.
- A streaming display bug could briefly show an empty "thinking" block.
- The Thread settings dialog could overflow off-screen with a lot of skills installed.
- `ConversationSettingsDialog` now uses an accessible dialog title (screen-reader fix).

### Discord
- Editing a message or regenerating a reply no longer wipes out what came after it — every version is saved, and you can flip between them.
- Chats now remember their own reasoning across turns by default, so follow-up questions actually build on what the model already figured out.
- Switching to a different chat mid-reply no longer kills the generation — it finishes in the background, and the sidebar shows you which chats are still working (and which ones just finished).
- Fixed a couple of real bugs: the CUDA backend silently falling back to CPU on some installs, and switching models sometimes leaving nothing loaded at all.

## [1.7.4] - 2026-07-07

**Engines, Library, Developer, and Settings redesigned, and every screen now works on mobile.**

### Added
- Mobile-responsive layouts across every screen (drawer navigation, stacked cards, horizontal
  tab strips, split panes that stack vertically) — the desktop/landscape layout is unchanged.
- **Library**: a dedicated Folders dialog with a real folder picker for managing model
  directories, plus name search and facet-aware filter chips (a chip only appears if at least
  one model has it).
- **Engines**: per-card hardware-fit indicators (green/amber/red: Compatible / runs after a
  build / incompatible + reason) and grounded pros/cons for every engine.
- The folder/file picker (used by model folders and "Add your own engine") gained an editable
  address bar — paste or type an absolute path and jump there directly, alongside click-to-browse.

### Changed
- **Library**: rows are now a column-aligned two-tier layout (name + one state signal + quiet
  capability chips, with aligned Quant/Size/Ctx/Speed columns); multi-quant models fold into one
  row with a quant dropdown instead of a collapsible group.
- **Engines**: the active-engine bar and hardware-fit selector merged into one panel with a
  run-state traffic light (green running / amber starting / red error / grey stopped); llama.cpp
  variants unified under one "Manage GPU builds" card; "Add your own engine" moved into a compact
  strip.
- **Developer**: narrowed to connecting external tools — a Connection panel, one-command CLI
  setup cards, and a collapsed API reference. Cloud Deploy (RunPod) moved behind an internal
  feature flag, off by default.
- **Settings**: reorganized into a two-pane, five-category layout (General · Models & loading ·
  Tools & safety · Network & sharing · System) with one sticky Save bar; expert knobs (GPU
  layers, VRAM headroom, image/response token caps) moved into a collapsible Advanced section.
  Tool permissions moved here from Developer (Settings → Tools & safety).
- "Add your own engine" filesystem browsing is local-only (same restriction as engine scanning)
  but can now browse the whole local filesystem, including other drives on Windows — previously
  confined to your home directory.

### Fixed
- Every dialog now keeps a gutter on narrow screens instead of rendering flush to the viewport edge.
- Assorted mobile overflow issues: chat header controls clipping on narrow screens, Library
  action buttons pushed off-screen, Settings controls clipped at the edge, and long Hugging Face
  repo names/inline code overflowing their containers.

### Discord
- New, clearer look for the Engines, Library, Developer, and Settings screens.
- The whole app now works properly in your phone's browser, not just on desktop.
- Picking a model folder or a custom engine now lets you paste in a path directly, or browse to any drive.

## [1.7.3] - 2026-07-06

**The standalone Agents screen is retired — replaced by a shared Skills library used directly in chat, plus a new Agents tab in Customize for editing personas and building your own.**

### Added
- **Skills.** A shared library of reusable instructions (Claude-style SKILL.md format) any
  conversation can enable — via the `/` picker in the composer (Tab-complete included) or a
  conversation's settings. Manage the library from Customize → Skills: upload a SKILL.md
  directly, or have TurboLLM learn one from a folder of docs or distill one from an existing
  conversation's transcript.
- **Agents in Customize.** A new Agents tab (alongside Skills and MCP Servers) lets you edit any
  built-in persona's system prompt, skills, and tool access in place — with a Reset button to
  restore the original — or create your own custom agent from scratch. Each agent gets a name,
  description, system prompt, and checklists for which shared skills and which tools it may use
  (everything on by default). MCP tools are grouped by server with one toggle to select or
  deselect all of a server's tools at once, or expand to pick individually.
- **Two new built-in agents.** **Lite** strips the hidden system prompt to the bare minimum for the
  fastest possible responses (every tool still available); **Code** is tuned for precise, idiomatic
  code with minimal narration.

### Removed
- **The standalone Agents screen** (background tasks running separately from chat) is gone. It's
  replaced by Skills used directly inside chat — the same idea, giving the model reusable extra
  capabilities, without a separate surface to launch into, reconnect to, or lose track of.

### Discord
- New: Skills — a shared library of reusable instructions you enable per chat with `/`, manage in
  Customize, upload, or have TurboLLM learn from a folder or an existing conversation.
- New: Customize → Agents — edit any built-in agent's prompt/skills/tools in place, or create your
  own from scratch, with a Reset button on the built-ins.
- New: Lite (fastest, bare-bones prompt) and Code (coding-focused) agents.
- Changed: the old standalone Agents screen (background tasks) is retired in favor of Skills in
  chat.

## [1.7.2] - 2026-07-06

**MTP / speculative-decoding models load and run correctly, the Windows install crash is fixed, and auto-tune now respects your MTP setting.**

### Added
- **Developer → Connect a CLI now covers every launch target.** `openclaw` and `hermes` have their
  own cards (previously missing), and opencode / kilo / openclaw / hermes each lead with the
  one-command `turbollm launch <cli>` setup, with the manual config kept as a fallback.

### Changed
- **Auto-tune respects your MTP setting.** Running auto-tune on an MTP / NextN model now tunes with
  speculative decoding active — so the chosen GPU/CPU offload leaves room for its real memory
  footprint — and keeps MTP enabled in the saved profile instead of silently turning it off.

### Fixed
- **Install no longer crashes on Node 22.5–22.12.** TurboLLM uses Node's built-in SQLite, which only
  works without an experimental flag on **Node 22.13.0+**. Below that, `npx turbollm` crashed with an
  obscure `node:sqlite` error; it now requires 22.13.0+ and says so clearly. ([#40](https://github.com/mohitsoni48/TurboLLM/issues/40))
- **MTP / speculative-decoding models load again.** A newer llama.cpp renamed its speculative-decoding
  flags; TurboLLM kept passing the removed ones, so any MTP model failed to load. It now detects and
  uses the current flags, and auto-corrects engines that were already installed. ([#43](https://github.com/mohitsoni48/TurboLLM/issues/43))
- **MTP no longer balloons system RAM.** Native MTP was loading a second full copy of the model into
  RAM (tens of GB on large models) and running *slower*; it now uses only a small amount of extra
  memory and runs faster, as intended.

### Discord
- Fixed: MTP / speculative-decoding models load again.
- New: auto-tune keeps your MTP setting on (and tunes with it active) instead of quietly switching it off.
- New: the Developer → Connect a CLI screen now shows one-command setup for opencode, kilo, openclaw, and hermes too.

## [1.7.1] - 2026-07-05

**Local coding CLIs: model pinning restored, `/model` now lists your local models, and four new launch targets.**

### Added
- **`turbollm launch opencode|kilo|openclaw|hermes`** — wire any of these coding CLIs to your
  local model with one command, the same way `turbollm launch claude` already does. opencode,
  kilo, and openclaw each get a `turbollm` provider merged into their own config file (an
  existing config — comments included — is preserved as-is if it's already pointed at
  TurboLLM); hermes is configured through its own `hermes config set` command instead, since its
  config file is YAML.
- **Claude Code's `/model` picker now lists your local models**, so you can switch mid-session
  instead of only at launch. Turn on **Auto Model Swap** in Settings → Gateway first — the
  picker only shows local models when a pick can actually load (otherwise it would silently do
  nothing).

### Changed
- **`turbollm launch claude` pins the loaded model again by default**, not just when you pass
  `--model`. Claude Code uses the model name for its status line, `/status`, and context-window
  sizing even when talking to a local model, so this keeps all three accurate instead of
  guessing a cloud default.

### Discord
- New: `turbollm launch opencode`, `kilo`, `openclaw`, and `hermes` wire those coding CLIs to your local model, same as `turbollm launch claude`.
- New: Claude Code's `/model` picker can now show and switch between your local models (turn on Auto Model Swap in Settings → Gateway first).

## [1.7.0] - 2026-07-04

**A configurable VRAM headroom, a real tool-call approval gate for chat, and engine build fixes.**

### Added
- **VRAM headroom slider** (Settings → Engine, 300 MB–2 GB, default 1 GB) — tell auto-tune how
  much VRAM to keep free for other GPU workloads (ComfyUI, a browser full of tabs, etc.)
  instead of the previous fixed 1 GB margin.
- **Tool-call approval gate for chat** — every tool call (web search, fetch URL, run code, MCP
  tools) now asks for your approval by default before it runs. A small bar appears above the
  message box with **Deny**, **Allow**, **Allow for this chat**, or **Always Allow**. Set
  per-tool defaults (Ask / Allow / Deny) globally from Developer → Tool permissions. Replaces the
  old `run_code`-only confirmation, which didn't actually work (it always ran anyway). Background
  agents are unaffected — a tool an agent is configured to use still runs without a prompt, since
  there's no one there to ask.

### Fixed
- **Dual-GPU systems no longer show the wrong VRAM total** on the Engines screen — the "Your
  hardware" hero card fell back to a single un-summed GPU's VRAM instead of the primary-vendor
  sum whenever the recommendation query hadn't resolved yet, which happened on effectively every
  page load.
- Source builds (CUDA engines) no longer fail configure with a `-- unsupported Microsoft Visual
  Studio version!` CMake error on newer VS releases (e.g. VS2026) that CUDA's nvcc doesn't yet
  recognize as a supported host compiler — cmake now passes nvcc's own `-allow-unsupported-
  compiler` escape hatch by default, for both the in-app 1-click build and the manual command
  list in the build guide.
- The build guide's manual command list no longer produces an engine that silently runs CPU-only:
  a source build doesn't bundle the CUDA runtime, so the commands now also copy the CUDA
  DLLs/shared libs next to the binary — matching what the 1-click build already does.
- The opencode connect snippet now uses the correct singular `provider` config key.

### Discord
- New: a VRAM headroom slider in Settings → Engine lets you tell auto-tune how much VRAM to keep free for other apps like ComfyUI.
- Tool calls in chat (web search, fetch, run code, MCP tools) now ask for your approval by default, with Deny, Allow, Allow for this chat, or Always Allow.
- Fixed dual-GPU systems showing the wrong total VRAM on the Engines screen.

## [1.6.5] - 2026-07-03

**Per-engine model config, chat folders, and a real fix for the MTP draft window.**

Closes out the remaining items from issue #35. The v1.6.4 "MTP control" and "per-engine
config" fixes shipped incomplete — this release fixes both for real, plus adds chat
folders and better file-attachment support.

### Added
- **Model settings are now saved per engine, not shared across every installed engine.**
  Previously, switching from one engine to another (or between two installs of the same
  engine) silently reused the same saved profile. Each engine now keeps its own tuning;
  an untuned engine falls back to whichever engine's profile you saved most recently.
- **Chat folders** — organize conversations into folders in the sidebar (create, rename,
  delete, move). Deleting a folder never deletes the conversations inside it — they move
  back to Uncategorized.
- **The chat sidebar's width is now drag-resizable.**
- **More file types are accepted as chat attachments** — JSON, YAML, log files, and common
  source-code extensions, alongside the existing text/PDF/image support.

### Fixed
- **MTP and NextN speculative decoding now actually honor the draft min/max settings** —
  v1.6.4 wired the control into the generic "draft" mode only, not the MTP/NextN modes the
  original request was actually about.
- **The model-load menu now shows a visible settings icon on every row**, instead of relying
  on an easy-to-miss "Alt+click to configure" hint (Alt+click still works as a shortcut).
- **PDF attachments now extract real text** instead of silently sending garbled binary —
  they were already accepted, but the content sent to the model was unusable.
- **Folder contents in the sidebar are now visually distinguishable** from conversations
  outside any folder (a clear indent guide, plus an explicit "Uncategorized" label).

### Discord
- Model settings now save per engine — switching engines (or forks like ik_llama.cpp) no longer overwrites your other engine's tuning.
- Added chat folders — organize your conversations, with a drag-resizable sidebar.
- Fixed MTP/NextN draft-window controls (they only worked for one speculative mode before).
- PDF attachments now actually work — previously the text sent to the model was garbled.

## [1.6.4] - 2026-07-03

**GPU VRAM detection, Windows build fixes, multi-part download fixes, and model list improvements.**

### Added
- **MTP / speculative-decoding draft window is now configurable** — set min/max drafted
  tokens per step directly in a model's Load settings, instead of a fixed 16/1.
- **Pin/favourite models** to the top of your library list with a star toggle.
- **Auto-tune now reads a model's recommended sampling settings from a structured params
  file** when the quantizer publishes one (e.g. unsloth's `gpt-oss-120b-GGUF`), instead of
  only scraping the README — more accurate, and no extra model reload needed to find it.

### Fixed
- **Multi-GPU VRAM is now summed correctly, and a non-primary GPU (e.g. an Intel iGPU
  alongside your NVIDIA/AMD card) is excluded from the total** — a dual-GPU box was
  under-reporting its real VRAM, and a laptop with an iGPU could over-report it.
- **AMD GPU VRAM is now detected correctly on Windows** via `rocm-smi` — previously capped
  at ~4GB by a Windows limitation, so a 24GB card could show as 4GB.
- **Windows engine builds no longer fail with `spawn cmd.exe ENOENT`** during a from-source
  build (e.g. `ik_llama.cpp`).
- **Multi-part GGUF downloads (e.g. `gpt-oss-120b`) no longer get wrongly flagged "missing
  parts"** when every shard actually downloaded correctly.
- **Deleting a conversation now asks for confirmation** (toggle in Settings), and warns if a
  response is still generating in it.
- **The Discover model page no longer closes itself** every time you click Download — stays
  open so you can queue another quant without losing your place.
- **The built-in web search options (Customize) now show their descriptions** — including
  that SearXNG needs no API key.

### Discord
- Model VRAM detection is more accurate now — multi-GPU setups and AMD cards report correctly.
- Fixed a Windows bug where building an engine from source could fail outright.
- Multi-part model downloads (like gpt-oss-120b) no longer get stuck saying files are missing.
- You can now pin your favorite models to the top of the list, and tune MTP draft settings per model.
- The model download page stays open after you hit Download, so you can grab another quant right after.

## [1.6.3] - 2026-07-02

**Download folder structure, mmproj, and multipart quant fixes.**

A bug-fix release for Discover downloads. GGUF models were landing flat in your model
folder, split/multipart quants only fetched their first shard, and a vision model's
mmproj projector had to be found and placed manually. All three are fixed.

### Fixed
- **Downloads now land in a per-model `<owner>/<repo>` folder**, mirroring Hugging Face's
  own layout, instead of flat in the model root.
- **A vision model's mmproj projector is now fetched automatically** alongside the GGUF,
  into the same folder — no more manually hunting it down and no more vision models that
  silently fail to see images because the projector was missing.
- **Split/multipart quants (e.g. `gpt-oss-120b-GGUF`) now download every shard**, not just
  the first, so they load as a single working model instead of an orphaned partial file.
- **Pasting a Hugging Face model page into "Import from URL"** now opens that repo's quant
  picker instead of a dead-end "not a .gguf" error — a repo has many quants, so picking one
  there gets the same folder/mmproj/shard handling as downloading through Discover.

### Discord
- Improved model downloads — models now save into proper folders like Hugging Face itself uses.
- Added support for multipart GGUF downloads (like gpt-oss-120b) — grabs every part now, not just the first.
- Vision models now auto-download their mmproj file too.

## [1.6.2] - 2026-07-01

**Live model discovery, Linux builds, and MCP marketplace fixes.**

### Added
- **Linux support for the 1-click build pipeline** — compile llama.cpp from source with CUDA
  on Linux (WSL2 included), not just Windows. Detects your compiler, bundles the CUDA runtime
  libraries next to the binary automatically. Verified end-to-end in WSL Ubuntu.
- **Discover now browses Hugging Face live** instead of a static "Featured" list — sortable by
  trending / downloads / likes / recently updated / newest, in a persistent list + detail
  layout (both panes are resizable) instead of a click-to-open panel.
- **Rendered model card READMEs** — headings, images, links, and layout now render properly
  instead of showing as raw markdown source, sanitized to stay safe against untrusted content.
- **Built-in web search (Tavily/Kagi/SearXNG) is now its own section** in Customize, separate
  from the MCP marketplace — selecting one configures just that provider instead of a shared
  3-way panel.

### Changed
- App-wide scrollbars are now consistently styled everywhere.
- The quant picker shows a green/yellow/red VRAM-fit indicator per option.

### Fixed
- **Connected MCP servers now show their real brand logo** in the Connected tab.
- **The LAN API-key prompt no longer gets wiped out by a flaky connection** — a network hiccup
  used to occasionally clear whatever key you were typing.
- **The recommended quant no longer defaults to the largest/unquantized file** when nothing
  fits your VRAM — it now picks the smallest viable one instead.

### Discord
- Discover now browses Hugging Face live with sorting (trending/downloads/likes/etc), not a fixed list — and model card READMEs actually render now (images, formatting, the works).
- 1-click engine builds work on Linux/WSL2 too, not just Windows.
- Fixed the LAN API-key box sometimes clearing itself while you were typing, plus a couple of MCP marketplace annoyances (Tavily/Kagi/SearXNG selection, missing logos).

## [1.6.1] - 2026-07-01

**Auto-tune no longer breaks vision models.**

A bug-fix release. Auto-tuning a vision-capable GGUF model used to leave it unable to
see images afterward (`500: image input is not supported`) — this is now fixed at the
root, and any model profile already broken by a past auto-tune run repairs itself
automatically, with no reset needed.

### Fixed
- **Auto-tune preserves vision (mmproj) after tuning** (#31, #32) — the offload/KV-cache
  sweep now runs with the vision projector resident exactly as configured, instead of
  excluding it and only restoring the setting afterward; the chosen offload now
  genuinely accounts for the projector's VRAM footprint. `useMmproj` is also now
  self-healing on every profile resolve — it has no UI control of its own, so any
  profile already stuck disabled by a prior auto-tune run recovers automatically.
- **Anthropic gateway no longer double-counts cached tokens** — `prompt_tokens` was
  reported as `input_tokens` AND its cached subset was reported again as
  `cache_read_input_tokens`, nearly doubling the context usage shown to clients on
  cache-heavy sessions (e.g. Claude Code).
- **Ctrl+C and other native shortcuts work again** — the nav-rail keyboard handler was
  swallowing any Ctrl/Cmd shortcut whose key wasn't a digit 1-9, killing native
  copy/paste.

### Discord
- Fixed a bug where auto-tuning a vision model (like a Gemma or Qwen-VL GGUF) could leave it unable to see images afterward. If that ever happened to you, it's now fixed automatically — just reload the model, no need to reset anything.
- Fixed copy/paste (Ctrl+C etc.) getting eaten in some spots.
- Fixed a token-count display bug that could show your context as much fuller than it actually was.

## [1.6.0] - 2026-06-29

**MCP marketplace — one-click tools in Customize.**

The Customize screen becomes a curated MCP marketplace. A **Cloud** tab lists hosted MCPs you connect with a single API key, a **Local** tab lists open-source stdio MCPs (spawned via `npx`/`uvx`) plus the three built-in web-search providers, and a **Connected** tab shows everything currently active. Every entry carries a brand logo and a one-click connect panel. The guiding rule: a service is only listed if it actually connects with a static key — OAuth-only services are deliberately excluded so nothing ever shows a fake "connected" state.

### Added
- **MCP marketplace** (ADR-124) in Customize — Cloud / Local / Connected tabs with brand logos (tree-shaken `simple-icons`) and one-click connect.
- **10 verified hosted (Cloud) MCPs**, each confirmed to connect with a static Bearer/API key against its official endpoint: GitHub, Linear, Stripe, Atlassian, Neon, Supabase, Cloudflare, Zapier, Apify, and **Mixpanel** (ADR-125). Mixpanel uses a service-account `Bearer Basic <base64>` token; the card tells you exactly what to paste.
- **19 open-source local MCPs** (filesystem, memory, git, postgres, sqlite, playwright, puppeteer, docker, kubernetes, and more) plus the three built-in web-search providers surfaced as in-marketplace cards.
- Hosted-MCP auth: a per-server API key is injected as `Authorization: Bearer …`; the key is **write-only** and never echoed back by the API.

### Changed
- Web-search provider configuration moved inline into the MCP section's built-in cards — one place to wire up tools.
- Connected MCP tools now refresh live after any add / edit / delete / toggle — no daemon restart needed.

### Fixed
- **Hosted MCPs now actually connect**: replaced the legacy SSE handshake with **Streamable HTTP** (MCP 2025-03-26) — the transport every modern hosted MCP (GitHub, Linear, Stripe, …) actually uses.
- **Local MCPs now spawn on Windows**: `npx`/`uvx` (`.cmd` wrappers) are launched through a shell, and catalog command strings are split into command + args correctly.
- **Memory MCP works with zero config**: `MEMORY_FILE_PATH` is auto-set to `~/.turbollm/mcp-memory.jsonl`, so the server no longer crashes trying to read a directory as a file.
- Excluded services that cannot connect with a static key (Notion, Figma, Sentry, Vercel, HubSpot, Amplitude, Slack — OAuth-only; Google Stitch — custom header + OAuth2-only; Motion — no confirmed endpoint) so the catalog never offers a connection that silently fails.
- Removed a Node `DEP0190` deprecation warning from MCP subprocess spawning.

### Discord
- **New: a one-click MCP marketplace.** Open **Customize** and connect tools like GitHub, Linear, Stripe, Notion-grade integrations, Mixpanel, and more — most take just an API key. There's also a Local tab for open-source tools (filesystem, git, Postgres, Playwright…) that run on your own machine.
- **It just works now** — hosted tools connect on the modern MCP transport, local tools launch correctly on Windows, and the Memory tool needs no setup. Connected tools show up in chat instantly, no restart.
- We only list tools that genuinely connect — if a service needs a browser login we don't yet support, it's left out rather than faking a connection.

## [1.5.4] - 2026-06-28

**Python engines + pixel-perfect artifact export.**

SGLang joins the engine catalog (Linux/WSL2, OpenAI-compatible, safetensors). Two real vLLM/SGLang bugs fixed: `ninja` no longer needs to be installed system-wide, and the `repetition_penalty` sampling key is now mapped correctly. Artifact PNG/JPEG export switched to headless Chrome (puppeteer-core) for a pixel-perfect result, plus a series of static-render fixes. `turbollm launch` auto-discovers the daemon port and no longer pins a model unless `--model` is passed.

### Added
- **SGLang engine** (ADR-120, Linux/WSL2 only). Faster vLLM-class inference — OpenAI-compatible, HuggingFace safetensors, Python ≥3.10, CUDA 12/13. Load settings: `context-length`, `mem-fraction-static`, `tp`, `served-model-name`, `api-key`, `disable-flashinfer`. Greyed on Windows with a "Linux/WSL2 only" explanation, matching vLLM's treatment.
- **GitHub Sponsors** badge added to README.

### Fixed
- **BUG-005** — vLLM and SGLang fail to start when `ninja` is not installed system-wide. FlashInfer JIT-compiles a CUDA kernel at startup and shells out to `ninja` via `PATH`; the venv ships `ninja` in `venv/bin` but it was never added to `PATH`. Fix: prepend the engine venv's `bin` / `Scripts` directory to PATH in `pyEngineEnv` — applies to vLLM, MLX, and SGLang.
- **BUG-006** — vLLM and SGLang reject `repeat_penalty` (llama.cpp name); both engines expect `repetition_penalty`. Sampling key mapping corrected for both engines.
- **Pixel-perfect artifact export** (puppeteer-core) — PNG/JPEG downloads now use headless Chrome instead of html2canvas. The exported image matches the on-screen render exactly. html2canvas is removed.
- **Artifact static rendering** — a series of fixes to the frozen-viewport live preview: captures at the correct desktop aspect ratio (16:10); eliminates the white band below the artifact and nav alignment regressions; vertically centers single-line button/pill text that html2canvas mis-placed.
- **`turbollm launch`** — auto-discovers the running daemon port (pidfile → config.json → shipped default); no longer pins `ANTHROPIC_MODEL` unless `--model` is passed, so Claude Code connects to whatever model the gateway currently has loaded instead of forcing an auto-swap.

### Discord
- **SGLang is now a supported engine** — a faster alternative to vLLM for Python-based inference on Linux/WSL2. Same one-click setup as vLLM.
- **Artifact exports are pixel-perfect** — switched to headless Chrome (puppeteer-core) for PNG/JPEG downloads. What you export now matches exactly what you see on screen.
- **vLLM and SGLang start reliably** — fixed a startup failure when `ninja` wasn't installed system-wide; TurboLLM now uses the one bundled inside the engine's own virtual environment.
- **`turbollm launch` is smarter** — auto-detects the daemon port and uses your currently loaded model by default, no flags needed.

## [1.5.3] - 2026-06-27

**Bug-fix — HF blob URL normalization on import.**

### Fixed
- **Import from URL now works with Hugging Face "blob" viewer links** ([#28](https://github.com/mohitsoni48/TurboLLM/pull/28)). HF file-viewer pages use `/blob/` in the path; pasting one would fail because HTTP clients receive the HTML page, not the binary. Both the dialog URL pre-processor and the backend download manager now rewrite `/blob/` → `/resolve/` automatically, so any URL copied directly from the HF file browser imports cleanly.

### Discord
- You can now paste any Hugging Face file page URL directly into **Import from URL** — no more errors when copying the link straight from the HF file browser.

## [1.5.2] - 2026-06-26

**Bug-fix + batch-size release — llama.cpp batch controls, artifact rendering overhaul,
import-URL fixes, and the deferred v1.5.0 review nits.**

### Added
- **llama.cpp `--batch-size` / `--ubatch-size` controls** (#26). Logical batch size and
  physical micro-batch size are now first-class load settings (shown alongside context and
  MoE options, not buried in Advanced), for tuning prefill throughput and load-time VRAM.
- **Import from URL accepts more Hugging Face link shapes** — `?show_file_info=<file>.gguf`
  page URLs and `hf://owner/repo/file.gguf` URIs are auto-converted to a direct download link.
- **Static ↔ Interactive artifact toggle.** HTML artifacts render a real, non-interactive
  browser preview by default (pixel-accurate, can't run scripts) and can be switched to a fully
  interactive view. Mermaid/SVG render a crisp rasterized image.

### Changed
- **Defaultable number inputs.** Fields that used a `0 = default` sentinel now show the real
  default as placeholder text with a one-click reset, instead of asking you to type `0`.
  Number-input spinner arrows are hidden globally.
- **Higher-resolution artifact exports** — PNG/JPEG now enforce a 2048px minimum on the
  shortest side.
- **Agent runner hygiene** (BUG-007): per-run buffers/emitters are freed on finish (fixes an
  unbounded daemon-lifetime memory leak); interrupt status no longer mislabeled as "cancelled";
  the artifact `fetch` is guarded to `data:` URLs; Mermaid `securityLevel` is set explicitly.

### Fixed
- **BUG-009: Import from URL no longer always errors** — the HF blob regex is tested against
  `origin + pathname` (so `?download=true` links work), with an inline "→ add a model folder"
  hint when no model folder is configured.
- **BUG-008: artifact PNG/JPEG exports fill the theme background** instead of exporting on a
  transparent (black-on-paste) canvas.
- **Mermaid/SVG artifact cards size consistently** (fit-to-height) instead of occasionally
  blowing out to full column width.
- **MLX venv recovery** (#18, external contributor) — re-installing recovers from a broken or
  incompatible MLX venv (uv 0.11+ `--clear`, pinned interpreter).

## [1.5.1] - 2026-06-25

**Bugfix / polish release — auto-tune run log, TurboLLM Expert persona improvements.**

### Added
- **Auto-tune run log.** A "Download run log" checkbox (checked by default) appears in the
  Save Results dialog after an auto-tune completes. Checking it downloads a structured JSON log
  of every probe — parameters, outcomes, VRAM readings, timestamps, hardware info, and the
  winning config.
- **TurboLLM Expert persona.** The Expert is now a first-class persona in the persona picker
  (alongside Default, Designer, Research, etc.) instead of a hidden launch from Settings. It
  carries a comprehensive built-in knowledge base covering every screen, load profile parameter,
  engine, auto-tune algorithm, gateway, built-in tools, and troubleshooting patterns, and is
  given your actual hardware (GPU, VRAM, RAM, OS) so it can suggest models that fit your machine.

### Changed
- Removed the "Launch TurboLLM Expert" section from Settings — use the persona picker instead.

### Fixed
- **Mermaid artifact image export.** Downloading a Mermaid diagram (e.g. a flowchart the model
  drew) as PNG or JPEG failed with "Couldn't export this artifact as an image." Mermaid rendered
  text labels as HTML `<foreignObject>`, which taints the export canvas in the browser. Labels are
  now rendered as native SVG text, so PNG/JPEG export works.

## [1.5.0] - 2026-06-25

**Feature release — background agents, inline artifacts, and a Designer persona.** Run agent
tasks in the background while you keep chatting, get HTML/SVG/Mermaid replies rendered as live
previews you can export as images, and a new persona that produces polished, self-contained
designs by default.

### Added
- **Background agents.** A new **Agents** screen launches long-running agent tasks that run in
  the daemon — independent of the chat tab. Each run has a live-streaming view, queues behind any
  active run, **reconnects** to in-progress output if you navigate away or reload, lets you pick
  per-run tool consent (web search / fetch URL / run code) at launch, and can be cancelled. Runs
  are persisted, so they survive a restart (in-flight runs are marked interrupted).
- **Inline artifacts.** Fenced ` ```html `, ` ```svg `, and ` ```mermaid ` blocks now render as
  **live, sandboxed previews** presented as an image, with one-click export to **PNG / JPEG / SVG /
  animated GIF / HTML**. The preview card fits to its content (capped at ~60% of the screen) with a
  fit-width / fit-height toggle. Everything renders **fully offline** — the sandbox blocks all
  network access.
- **Designer persona.** A senior front-end designer that turns a request into a beautiful,
  self-contained artifact you can preview — with strong built-in defaults for typography, color,
  layout, depth, and accessibility, and a hard offline constraint (no CDNs, all assets inline).

### Changed
- **Personas now guide artifact use.** The **Default** persona advertises diagram & preview
  capability, and every persona gets guidance to reach for `html` / `svg` / `mermaid` when a visual
  is genuinely useful — and to stay in prose otherwise (no over-rendering).
- **Artifacts read as results, not code.** They are shown purely as a rendered image — no language
  tag, no code/preview toggle — with downloads offered by output format.

## [1.4.2] - 2026-06-23

**Bugfix — vLLM (safetensors) models now load and chat correctly.** Three issues kept vLLM
models from working: chat failed outright, the model card mislabeled them as MLX, and the
context-length control was locked.

### Fixed
- **Chat on vLLM no longer fails with "Engine returned 400".** The chat path attached tool
  definitions (web search, run code, …) to every engine, but vLLM rejects a `tools` array
  unless it was launched with `--enable-auto-tool-choice` and a `--tool-call-parser`, so every
  vLLM chat turn 400'd. Tools are now sent only to engines that accept them (the llama.cpp
  family); vLLM chat works. Tool-calling on vLLM remains unsupported for now.
- **vLLM/safetensors models are classified correctly.** Compressed-tensors checkpoints were
  mislabeled as MLX `fp16`; the quantization is now read from `quantization_config` (e.g.
  `w4a16`), so the model card shows the real quant instead of "MLX".
- **The vLLM "Max model length" control is settable again.** Multimodal configs nest
  `max_position_embeddings` under `text_config`; the scanner now reads it, so a model's native
  context length is no longer reported as `0` (which had clamped the max-model-len input to 0).

## [1.4.1] - 2026-06-23

**Maintenance — brand-name consistency.** The GitHub repository was renamed `Turbo-LLM` →
`TurboLLM` so the name matches everywhere (product, npm package `turbollm`, and repo). No
runtime or behavior changes.

### Changed
- Repository renamed to `github.com/mohitsoni48/TurboLLM`; all in-repo links (package metadata,
  README badges/images, the in-app "Register your engine" issue link) updated to the new URL.
  Old links continue to redirect.

## [1.4.0] - 2026-06-23

**Hygiene release — the small gaps that made the tool feel unfinished: stop the daemon from the CLI, launch Claude Code without pre-loading a model, see gateway-loaded models as loaded, and import chats from ChatGPT/Claude JSON.**

### Added
- **`turbollm --stop`.** Gracefully stop a running daemon from any terminal (reads a pidfile
  at `~/.turbollm/daemon.pid`). Unix sends SIGTERM then escalates to SIGKILL; Windows uses
  `taskkill /T /F`. Before killing it confirms a TurboLLM daemon is actually answering on the
  recorded port, so a stale pidfile whose PID the OS reused is never mistaken for the daemon.
- **`turbollm launch claude --model <key|name>`.** Load a specific model, then launch Claude
  Code against it. Resolves by exact key, exact name, or partial/case-insensitive name.
- **`turbollm launch claude` auto-loads a model** when none is running — the last-used model
  if known, otherwise the first in your library — so you no longer have to load one first.
- **Import chats from OpenAI-format JSON.** The chat importer now also accepts a standard
  `[{role, content}]` array (or `{messages: [...]}`) exported from ChatGPT, Claude, LM Studio,
  etc., auto-detecting it alongside the existing `.turbollm-chat.json` format.

### Fixed
- **Models loaded by the gateway now show as loaded** on the Models page. With keep-N > 1 a
  model auto-swapped in by a client lived in a separate pool slot that the Models page didn't
  consult, so it appeared unloaded; the page now reflects the whole keep-N pool.

## [1.3.2] - 2026-06-22

**TurboQuant now installs on macOS end-to-end — the Gatekeeper quarantine block, the per-platform release scan, and the Metal first-run timeout are all fixed — plus a Linux build.**

### Added
- **CPU option on macOS.** The Apple-Silicon Metal binary also runs CPU-only, so it now appears
  as a separate CPU backend too — the engine recommender always has a CPU variant to fall back to.
- **TurboQuant on Linux.** Linux x64 (Vulkan) is now listed as installable in the engine catalog.

### Fixed
- **macOS Gatekeeper blocking engine binaries.** Downloaded engine binaries carry the
  `com.apple.quarantine` attribute, which Gatekeeper uses to block execution — so the engine
  probe timed out even after the right binary downloaded. TurboLLM now strips the quarantine
  attribute from every extracted engine on macOS (and on re-install). Thanks @manish026.
- **TurboQuant install/update failing on macOS** with `no_release_asset`. The resolver used
  GitHub's `/releases/latest`, but TurboQuant publishes one release per OS, so the latest tag was
  often Linux-only and Mac users got nothing. It now scans releases for the newest one carrying a
  binary for the current platform.
- **Metal engines timing out on first launch.** macOS Metal builds JIT-compile their shaders on
  first run (10–30 s), which overran the 10 s probe and failed the engine. The probe now allows
  60 s on macOS (15 s elsewhere).

### Changed
- Unified TurboQuant's install and update paths onto a single per-platform release resolver so
  they can't drift apart, and removed the now-dead duplicate code.

## [1.3.0] - 2026-06-22

**End-to-end engine builds — compile a CUDA llama.cpp (or any fork) from inside the app, downloading CUDA itself if you don't have it.**

### Added
- **1-click build from source (Windows + CUDA).** The build guide now compiles for you:
  clone → `cmake` configure → compile `llama-server` → bundle its CUDA runtime → auto-register
  + activate the result, with a live phase + streaming compiler log and a **success screen**
  when the engine is ready. No copy-pasting commands. The manual command path is kept as a
  fallback. Builds with **Ninja inside the MSVC dev environment** (driving `nvcc` directly), so
  a standalone / conda CUDA works where the Visual Studio generator can't.
- **Automatic CUDA download.** No CUDA Toolkit? Click **Download CUDA** — TurboLLM fetches
  NVIDIA's official build components (nvcc + cudart + cuBLAS + headers, ~0.5 GB) and assembles a
  toolkit for you, picking a version your GPU driver supports. No NVIDIA installer, no account.
- **Self-contained builds.** The built engine bundles the CUDA runtime DLLs next to its binary,
  so it runs even without a CUDA Toolkit on PATH (and is portable).
- **Build environment (PATH override).** If your CUDA Toolkit or compiler lives in a conda
  env or a custom location (so `nvcc` wasn't on the system PATH and showed as "not
  available"), add that folder under **Build environment** and hit **Re-check** — those
  dirs are prepended to PATH for both prerequisite detection and the actual build.
- **One-click rebuild.** The "newer source available" chip on source-built engines now
  recompiles at the latest commit in place, instead of just linking to the repo.

### Changed
- Compile-from-source is no longer guidance-only; the prerequisite checker and the build
  both honor the configured toolchain dirs.

## [1.2.1] - 2026-06-22

**Auto-tuning that knows the model, a roomier config panel, and a built-in update check.**
Bundles the work tracked internally as 1.1.0 + 1.2.0 + 1.2.1 into one release off 1.0.0.

### Added
- **Auto-tune reads the model card** — after a sweep, TurboLLM reads the model's Hugging Face
  card and prefills the profile's sampling (temperature / top_k / top_p / min_p) with the
  author's recommended values, shown in the results dialog and applied on Save. Hybrid
  extraction: a deterministic scan first, then the just-tuned model itself as a fallback for
  prose-only cards. No card / no recommendation → your sampling is left unchanged.
- **Base-model fallback for recommended sampling** — most local GGUFs are third-party requants
  whose card omits the recommendation, so TurboLLM resolves the original model (via HF
  `base_model`) and reads its card. Well-known models (Gemma, Qwen, GLM, …) now get their
  recommended sampling even from a bare requant repo. Gated bases (e.g. Gemma) need a
  configured HuggingFace token.
- **Complete tuned config as a table** in the auto-tune results dialog — runtime (GPU layers,
  MoE offload, context, KV cache, flash attention), the full sampling (values from the card
  tagged "from card"), and measured speed / VRAM / first-token latency.
- **App self-update check** — Settings → About shows the running version and, when a newer
  TurboLLM is published on npm, an "update available" chip with a copy-paste
  `npm i -g turbollm` command. Cached 24h; silent when offline; never auto-updates.

### Changed
- **Model config is now a resizable side panel** — load/tune settings open as a right-docked
  panel that resizes the page instead of overlaying it (drag the edge to resize; width is
  remembered), shared by the Models screen and the Chat header. On narrow screens it becomes
  a full-screen takeover.

### Fixed
- Card-sampling extraction now works on **reasoning models** (Gemma 4, Qwen3) — thinking is
  disabled for the extraction step, so they emit usable JSON instead of empty or truncated
  output.
- **Large model cards** (e.g. Qwen3.5, ~80–95k chars) — the recommended-settings block deep
  in the card is now within the extraction window; values inside usage code blocks are
  ignored so demo numbers aren't mistaken for recommendations.

## [1.0.0] - 2026-06-21

**The engine overhaul — TurboLLM 1.0.** Engines are now hardware-aware, self-updating, and
bring-your-own from any source, behind a redesigned, beginner-first Engines screen.

### Added
- **Hardware-aware recommendation** — detects your GPU + OS and labels each engine by fit
  ("Recommended for you"); engines that can't run here are greyed with the reason.
- **Unified, fit-labeled engine catalog** — llama.cpp, KoboldCpp, llamafile, MLX, vLLM, plus
  forks (ik_llama, TurboQuant) — install and manage from one place.
- **KoboldCpp** and **llamafile** as first-class engine kinds (GGUF, OpenAI-compatible),
  verified end-to-end.
- **Guided "Add your own engine"** — pick a folder; TurboLLM scans for the server binary,
  probes its version + capabilities, and pre-fills the name. Optional source-repo URL.
- **Build-from-source guide** (Windows + CUDA) — prerequisite checker (git / CMake / CUDA /
  MSVC) + the exact build commands, then a handoff to "Add your own engine".
- **Honest engine updates** — checks the real upstream release / commit (and PyPI for
  pip engines); per-engine **Off / Notify / Auto** policy (default Notify); rollback-safe
  apply; a **"Rebuild available"** chip for source builds.
- **"Register my engine"** — nominate a fork via a prefilled GitHub issue form.
- **HuggingFace cache as a default model folder** on first run — your existing HF models
  appear with zero configuration.
- Grouped engine selection — one engine dropdown; a version dropdown (with a "latest" badge)
  appears only when you have more than one build.

### Changed
- **Redesigned Engines screen** — three calm zones: a status hero (hardware + a "Running now"
  switcher) → the unified Install & manage catalog → a collapsed Advanced section (GPU build
  picker + backend management). Replaces the old two-level Engine→Build selector + help accordion.
- De-pinned official llama.cpp for updates — the pinned build is now the first-install default only.
- **Route-level code-splitting** — initial JS bundle ~1 MB → ~314 kB; screens load on demand.

### Fixed
- "You're on the latest" was misleading for official llama.cpp (it only checked the pinned build
  on disk) — it now checks the real upstream release.
- llamafile launch on current versions (`--no-webui`, replacing the removed `--nobrowser`).
- Cross-engine KV-cache-type bleed — a model tuned under TurboQuant (turbo2/3/4 KV) no longer
  crashes standard llama.cpp / llamafile; the KV type is gated to what the engine actually supports.

## [0.8.0] - 2026-06-19

### Added
- **Research v2** — pluggable web-search providers (Tavily / Kagi / SearXNG); a deterministic
  retrieval service with a confidence loop and a sources panel; and a heuristic referee that flags
  reply claims not supported by their cited sources.
- **Chat portability** — share a chat via a LAN link or a debug snapshot, and export/import chats
  as `.turbollm-chat.json` (imported chats are fully continuable).
- **Agentic tool security** — SSRF/RFC-1918 block on `fetch_url` and a confirmation gate on `run_code`.
- **vLLM load controls** — max model length, GPU memory utilization, max concurrent sequences,
  dtype, KV-cache dtype, enforce-eager, trust-remote-code.
- **Engine lifecycle** — 3-state engine rows (Install / Update / Disable / Enable / Delete) for both
  the catalog engines (vLLM / MLX / TurboQuant) and the llama.cpp backends.
- **"All" models view** — list models unfiltered by the active engine, with compatibility badges.
- **Auto-tune** — live prefill-% progress and a Save / Cancel results dialog.

### Changed
- **Auto-tune** rewritten — binary search over GPU offload, a realistic bench prompt
  (`min(50k, 0.75 × ctx)`), a 3-minute-per-test cap, GPU settle between candidates, and a
  spill-aware peak confirmation (a config that spills VRAM to system memory is PCIe-bottlenecked,
  so throughput peaks at the no-spill edge).
- Stop / restart / load now act as **kill switches** — they cancel a running auto-tune and abort
  in-flight chat generations.
- The model load dialog is driven by the active engine kind (vLLM shows its real controls, not MLX
  copy); slim custom scrollbar; real GPU-layer count instead of "99".
- `turbollm launch claude` raises the request timeout so slow local models don't trigger retries.

### Fixed
- Claude Code context meter and cache-hit now show real numbers (gateway maps engine token usage to
  the Anthropic usage block).
- Qwen tool-loop empty reply after web searches (forced final answer pass).
- vLLM now fails fast with a clear message where it can't run (e.g. Windows), instead of a raw crash.
- ComfyUI reverse-gate log noise when ComfyUI is configured but not running.
- A stale engine error now resets when you switch the active engine.

## [0.7.2] - 2026-06-19

### Fixed
- **Engine load lock** — a static `Manager.loadGate` gate (shared across every Manager
  instance, including the gateway keep-N pool) ensures at most one model load/reload is ever
  in flight at a time. New `load()` method is the single entry point: stops the current engine,
  runs the ComfyUI reverse gate, spawns, and awaits readiness — all as one atomic operation.
  Eliminates the double-VRAM-allocation race when gateway auto-swap and a concurrent HTTP load
  fire simultaneously.
- **Orphan-engine reaping** — each engine records a pidfile (`run/engine-{pid}.pid`) carrying
  its port and owner-daemon pid. On startup, `reapStaleEngines()` kills any engine whose port
  is still live but whose owner daemon is gone (terminal closed, killed, crashed). A sync
  `killTrackedEnginesSync()` on process `exit` covers exits that bypass signal handlers.
  Owner-aware: a restarting daemon never reaps engines owned by the incoming process.
- **Client-cancel propagation** — the gateway wires an `AbortController` into every upstream
  engine fetch (`/v1/messages` and the OpenAI passthrough). `stream.onAbort` fires `ac.abort()`
  so a cancelled Claude turn actually stops the engine generating instead of running to
  completion and clogging its queue slot. `streamToAnthropic` uses `reader.cancel()` (not
  `releaseLock()`) so the upstream body tears down on client disconnect.
- **Daemon crash on client disconnect** — guarded the final `writeSSE('done')` in chat routes
  with a try/catch; added an `unhandledRejection` handler in the CLI that swallows expected
  `AbortError`s. A disconnecting client can no longer crash the daemon and orphan the engine.
- **`SIGHUP` handled** — added to the graceful-shutdown signal set so daemon manager restarts
  don't leave engines running.
- **ModelRouter `waitReady` eliminated** — readiness is now awaited inside `Manager.load()`
  under the load lock; `ModelRouter` just reads `status().state` after `load()` resolves.

## [0.7.1] - 2026-06-18

### Fixed
- **MLX incomplete shard detection** — scanner reads `model.safetensors.index.json` and verifies
  every listed shard exists on disk; partial downloads now surface as `incomplete: true` (blocks
  load) instead of letting mlx-lm crash with `ValueError: Missing N parameters`.
- **GPT-OSS channel streaming** — 4-phase state machine (`initial → reasoning → skipFinal →
  content`) correctly routes `<|channel|>analysis<|message|>…<|end|>` to reasoning events and
  the final answer to delta events; fixes channel framing tokens leaking into chat when whitespace
  separates `<|end|>` from `<|start|>assistant…`.
- **`delta.reasoning` field** — mlx-lm's reasoning field (`delta.reasoning`) now handled
  alongside llama-server's `delta.reasoning_content`.
- **Re-download button for incomplete models** — `inferRepoFromPath` now accepts MLX directory
  paths (2 segments) so the HF repo dialog opens correctly instead of always falling back to
  name-search.

## [0.7.0] - 2026-06-18

### Added
- **Agentic tool loop** — native `finish_reason: tool_calls` detection with up to 10 iterations;
  streams live tool-call cards (pending → done/error) in the chat UI as tools execute.
- **Built-in tools** — `web_search` (Tavily REST API, `search_depth: advanced`), `fetch_url`
  (HTML-stripped page text), and `run_code` (sandboxed Node.js `vm` — no network/file access).
- **MCP host client** — connect any MCP server via stdio subprocess or SSE HTTP transport;
  tools from all connected servers appear automatically in the tool list.
- **Customize screen** — new `/customize` nav item (Puzzle icon) for Tavily API key management
  and MCP server add/edit/delete. Settings is now focused on engine/model/network/startup/persona.
- **Research persona** — always fires `web_search` before composing a reply; `tool_choice` is
  forced at the protocol level for the first two iterations, guaranteeing at least two distinct
  searches; system prompt mandates a 3–5 query strategy with source citation.
- **Current-date injection** — today's date is baked into every new conversation's system prompt
  so temporal queries use the correct year without extra user instruction.
- **DB migration v5+v6** — `tool_calls` column on messages (persists tool invocation history);
  `tool_policy` column on conversations (drives per-conversation tool-choice enforcement).

### Changed
- Settings screen no longer contains Tools or MCP sections — both moved to the new Customize screen.
- Persona count increased to 8 (added Research); persona descriptions updated.

## [0.3.0] - 2026-06-17

### Added
- **Configurable multi-GPU, per model** — new GPU controls on each model's load profile,
  shown (only when more than one GPU is detected) in the model's Load settings:
  - **llama.cpp / TurboQuant:** split mode (`layer` / `row` / `none`), an optional custom
    per-GPU split, and a main-GPU pick — mapped to `--split-mode` / `--tensor-split` /
    `--main-gpu`.
  - **vLLM:** a tensor-parallel size that shards the model across N GPUs
    (`--tensor-parallel-size`).

  Defaults are no-ops, so single-GPU machines and existing profiles are unchanged. The VRAM
  estimate now budgets across the GPUs the chosen split actually uses (previously it only
  counted the first GPU).
- **Reverse ComfyUI GPU gate** — the symmetric direction of the 0.2.0 GPU coordination:
  when you run a prompt in TurboLLM, it first asks ComfyUI to free its VRAM, then loads, so
  whichever app you're actively driving wins the GPU automatically — in both directions. An
  in-flight render is never interrupted. Enable in Settings → ComfyUI.

### Changed
- **Live prefill % is now co-located with the session stats on the engine card**, at a
  larger size and higher contrast, so the headline live-progress signal is legible at a
  glance while a prompt runs.

## [0.2.0] - 2026-06-15

### Added
- **Share the GPU with ComfyUI** — push-based GPU coordination. A one-time-installed
  ComfyUI custom node signals TurboLLM the instant a render starts/ends; TurboLLM unloads
  its model and blocks new loads while ComfyUI renders, then reloads the exact model when
  the queue drains. Installed from Settings → ComfyUI (no polling; deterministic handoff).
- **vLLM** and **MLX** engine backends alongside llama.cpp, with one-click install/switch
  and an engine catalog. Model content hashing for provenance/dedup.
- **Live prefill % + generated-token count on the engine card for gateway traffic** —
  Claude Code (and any external API client) now shows the same live prompt-processing %
  and running token count as in-app chat, instead of a quiet card mid-request.
- **Global max response-token limit** — a "Max response tokens" setting (0 = unlimited)
  that caps generation for in-app chat and clamps external (Claude Code) requests too,
  so nothing on the machine can exceed it.

### Fixed
- Chat now accepts an **image- or file-only message with no typed text** (the server no
  longer rejects attachments that arrive without `content`).

---

## [0.1.1]

Published to npm. (Baseline before this changelog was started; see git history.)

## [0.1.0] - tagged `v0.1.0`

Initial tagged release. (See git history for details.)
