<p align="center">
  <img src="https://raw.githubusercontent.com/mohitsoni48/TurboLLM/main/turbollm/web/public/brand/turbollm-icon-512.jpeg?v=2" width="84" height="84" alt="TurboLLM" />
</p>

<h1 align="center">TurboLLM</h1>

<p align="center">
  <strong>The open-source Claude/Codex-style AI workspace — chat, a coding agent, custom agents and<br/>
  scheduled routines — running entirely on your own models.</strong><br/>
  Free, local, offline. No account. No cloud key. One command.
</p>

<p align="center">
  Run local LLMs like Qwen, Gemma and gpt-oss on Windows, macOS and Linux, with an engine tuned to your GPU.<br/>
  An alternative to <a href="https://turbollm.dev/compare/lm-studio">LM Studio</a> and
  <a href="https://turbollm.dev/compare/ollama">Ollama</a> that also runs llama.cpp forks, MLX and vLLM.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/turbollm"><img src="https://img.shields.io/npm/v/turbollm.svg?color=e2552e" alt="npm version" /></a>
  <a href="#license"><img src="https://img.shields.io/badge/license-FSL--1.1--ALv2-blue.svg" alt="license" /></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-555.svg" alt="platforms" />
  <a href="https://discord.gg/NBzy8cRuGB"><img src="https://img.shields.io/badge/Discord-join%20chat-5865F2?logo=discord&logoColor=white" alt="Discord" /></a>
</p>

<p align="center">
  <a href="https://turbollm.dev"><strong>Website</strong></a> ·
  <a href="https://turbollm.dev/download">Download the app</a> ·
  <a href="https://turbollm.dev/docs">Docs</a> ·
  <a href="https://turbollm.dev/models">What can I run?</a> ·
  <a href="https://www.youtube.com/@TurboLLM">Videos</a>
</p>

<!-- Brand: shipped app icon web/public/brand/turbollm-icon-512.jpeg · high-res masters web/brand-assets/ (unshipped) · in-app mark web/src/components/Logo.tsx · favicon web/public/favicon.svg -->

```bash
npx turbollm
```

That starts a local daemon, opens the app in your browser, and picks the right inference engine
for your GPU. Pick a model, click **Load**, and you're working. Everything stays on your machine.

<p align="center">
  <img src="https://raw.githubusercontent.com/mohitsoni48/TurboLLM/main/assets/screenshots/readme-code.png" width="880" alt="TurboLLM Code: a coding agent that works in your repo, running on a local model" />
</p>

---

## Everything you'd use Claude or Codex for — on your own hardware

|  |  |
|---|---|
| **💬 Chat**<br/>Streaming chat with branching, artifacts, web search, hands-free voice you can interrupt by speaking, memory and tool approval. Use any model you've loaded.<br/><br/><img src="https://raw.githubusercontent.com/mohitsoni48/TurboLLM/main/assets/screenshots/readme-chat.png" alt="TurboLLM Chat" /> | **🧑‍💻 Code**<br/>A coding agent that works in a real repo folder: reads files, edits code, runs commands and reports diffs. Optional worktree isolation keeps changes clean.<br/><br/><img src="https://raw.githubusercontent.com/mohitsoni48/TurboLLM/main/assets/screenshots/readme-code.png" alt="TurboLLM Code" /> |
| **🧩 Agents, skills & MCP**<br/>Edit any built-in agent, or build your own with a system prompt and a tool allow-list. Add `SKILL.md` skills and MCP servers.<br/><br/><img src="https://raw.githubusercontent.com/mohitsoni48/TurboLLM/main/assets/screenshots/readme-agents.png" alt="TurboLLM Agents, Skills and MCP" /> | **⏰ Routines**<br/>Run a chat or Code task on a timer — a daily digest, a nightly test run. Every routine waits for your confirmation first, and a run history shows what happened.<br/><br/><img src="https://raw.githubusercontent.com/mohitsoni48/TurboLLM/main/assets/screenshots/readme-routines.png" alt="TurboLLM Routines" /> |

It runs **real models locally**, so quality depends on the model you load. TurboLLM gives you the
workspace; your hardware and your choice of model give you the intelligence. See
[what runs on your GPU](https://turbollm.dev/models).

---

## Already use Claude Code? Keep it.

TurboLLM speaks the **Anthropic and OpenAI APIs** on the same port, so the tools you already use
work unchanged — pointed at your own GPU instead of the cloud:

```bash
turbollm launch claude          # the real Claude Code CLI, on your local model
turbollm launch opencode        # also: kilo, openclaw, hermes
```

Same install, same slash commands, no cloud key and no token cost.
[Watch it run →](https://www.youtube.com/watch?v=E5eT8iaTplQ)

---

## And it's fast

Same GPU (RTX 5070 Ti 16 GB), same model, same 200K context. TurboLLM auto-tunes the launch flags
on your hardware, runs **any** `llama.cpp`-compatible engine (including community forks), and
shows measured tokens/sec instead of promises.

| Qwen3.6-35B-A3B · 200K | TurboLLM | LM Studio | Speed-up |
|---|:---:|:---:|:---:|
| official llama.cpp — `q4_0` | **74.7 t/s** | 61.0 t/s | **1.2×** |
| official llama.cpp — `q8_0` | **72.3 t/s** | ~66 t/s | **1.1×** |

| Qwen3.6-27B · 200K · matched quality | TurboLLM + TurboQuant fork | LM Studio | Speed-up |
|---|:---:|:---:|:---:|
| `turbo4` vs `q8_0` | **24.6 t/s** | 11.4 t/s | **2.2×** |

<sub>Measured in July 2026 with LM Studio 0.4.16; both apps have changed since. One model and one fork on one GPU, so read the 2.2× as a best case and the 1.1–1.2× as the
typical one. Full method and caveats in the [reference](https://github.com/mohitsoni48/TurboLLM/blob/main/REFERENCE.md#speed-turbollm-vs-lm-studio).</sub>

**More than llama.cpp:** llama.cpp, ik_llama.cpp, TurboQuant, KoboldCpp, llamafile, MLX, vLLM,
SGLang — or any community fork you compiled yourself. Models you already downloaded for
LM Studio are reused in place.

---

## Quick start

```bash
npx turbollm                    # run without installing
npm install -g turbollm         # or install it, then run: turbollm
```

Needs **Node.js 22.13+** (or [download the app](https://turbollm.dev/download)). On first run it
detects your GPU, downloads a matching engine, and walks you through picking a model that fits
your hardware. A GPU is recommended, not required.

Windows, macOS and Linux (x64 and arm64). An Android app exists too; see the
[website](https://turbollm.dev).

**Use it from any device:** `turbollm --addr 0.0.0.0:6996` serves the UI to every phone and laptop
on your network (an API key is required off-loopback).

---

## How TurboLLM compares

All four are good tools, and the others move fast. Checked in December 2026; see each tool's
current docs for the moving rows.

| | **TurboLLM** | LM Studio | Ollama | Open WebUI |
|---|:---:|:---:|:---:|:---:|
| Run **any engine / community forks** | ✅ | ❌ | ❌ | ❌ |
| Benchmark-based auto-tune | ✅ | ◐ | ◐ | ❌ |
| **Measured** t/s in the model list | ✅ | ◐ | ◐ | ❌ |
| Anthropic API → Claude Code | ✅ | ✅ | ✅ | ✅ |
| OpenAI-compatible API | ✅ | ✅ | ✅ | ✅ |
| Built-in coding agent | ✅ | ◐ separate app | ◐ launches others | ◐ add-on |
| Scheduled routines | ✅ | ◐ separate app | ❌ | ✅ |
| Custom agents, skills & MCP | ✅ | ◐ | ❌ | ✅ |
| Lightweight (no Electron / Python) | ✅ | ❌ | ✅ | ❌ |
| Offline-first | ✅ | ◐ | ✅ | ✅ |

Detail: [vs LM Studio](https://turbollm.dev/compare/lm-studio) · [vs Ollama](https://turbollm.dev/compare/ollama) · [full reference](https://github.com/mohitsoni48/TurboLLM/blob/main/REFERENCE.md#how-turbollm-compares).

---

## Who it's for

**You'll like it if** you want a local Claude/Codex-style workspace, you point coding agents at a
local model, you want community forks and new quant formats on day 0 without compiling, or you
already have folders of GGUFs you don't want to re-download.

**Look elsewhere if** you want a zero-terminal one-click installer for everything (the
[desktop app](https://turbollm.dev/download) is the closest), you're happy with one stock runtime,
or you need training or fine-tuning. TurboLLM is inference only.

---

## Privacy

Offline-first: no account, no backend, no internet needed. **Your prompts, chats, files and keys
never leave your machine**, and the client is source-available so you can check. Anonymous usage,
benchmark and crash telemetry is **on by default**; turn it off any time in
*Settings → Privacy & telemetry*, or start with `--no-telemetry`. Details in the
[reference](https://github.com/mohitsoni48/TurboLLM/blob/main/REFERENCE.md#privacy).

---

## Docs & reference

The full feature lists, CLI flags, configuration, Docker (NVIDIA / AMD), LAN sharing,
troubleshooting and build-from-source live in **[REFERENCE.md](https://github.com/mohitsoni48/TurboLLM/blob/main/REFERENCE.md)** and on
**[turbollm.dev/docs](https://turbollm.dev/docs)**.

## Community

Questions and show-and-tell: the [Discord](https://discord.gg/NBzy8cRuGB). Want to contribute? See
[CONTRIBUTING.md](https://github.com/mohitsoni48/TurboLLM/blob/main/CONTRIBUTING.md). If it saved
you time, a ⭐ helps others find it, and you can support the project on
[GitHub Sponsors](https://github.com/sponsors/mohitsoni48) or [Ko-fi](https://ko-fi.com/mohitsoni).

## License

Source-available under the **Functional Source License 1.1 (Apache-2.0 future grant)**, SPDX
`FSL-1.1-ALv2`. Free for personal and internal business use, self-hosting and forking; the one
restriction is shipping it as a competing commercial product. **Each release converts to Apache-2.0
two years after it ships.** Full text: [LICENSE.md](https://github.com/mohitsoni48/TurboLLM/blob/main/turbollm/LICENSE.md);
plain-language FAQ in the [reference](https://github.com/mohitsoni48/TurboLLM/blob/main/REFERENCE.md#license).

<p align="center"><sub>Built for people who refuse to wait for the mainstream to bless the fast path. ⚡</sub></p>
