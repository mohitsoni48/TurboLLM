# Computer use (Blue Moon)

A model in TurboLLM can use the Windows computer: open applications, click, type and play media.
[Blue Moon](https://github.com/vaibhav4046/bluemoon) (MIT) does the mouse and keyboard work. TurboLLM does not
bundle it. **Windows 10 or 11 only.**

## Turn it on

1. Install Blue Moon (see its README).
2. In TurboLLM, open **Customize**, then the local MCP servers, and add **Blue Moon**.
3. Ask in a chat: "open Notepad and type a shopping list".

The server entry is the command `bluemoon mcp`. A bare `bluemoon` is looked up in
`%LOCALAPPDATA%\Programs\BlueMoon` first. A full path also works.

To see what it would do without moving the mouse, set the server's `BLUEMOON_MODE` to `dry-run`.

## What the model sees

| Tool | What it does |
| --- | --- |
| `do` `{ task }` | Does the whole task in plain words, waits, returns `done`, `stopped` or `refused` with a summary. |
| `look` | Returns the controls of the window in front, one line each, 120 lines at most. |

Blue Moon's own server has twelve tools and a start-then-poll task model. `src/tools/bluemoon-client.ts` wraps it:

- **Small context.** Two tool schemas (711 characters) instead of twelve (3,745). A local model pays for them on
  every turn.
- **One round per task.** The model does not spend rounds on polling.
- **A stable tool list.** The tools do not change with the query, so the engine can keep its prompt cache.
  Blue Moon itself chooses the route: a simple command runs without a model, a larger task uses its step agent.

## Safety

Blue Moon is an MCP server to TurboLLM, so these TurboLLM rules apply:

- **Chat:** a call asks the user first, unless Tool Permissions or "Auto-allow all" say otherwise. A tool set to
  **Deny** never runs. A caller who may not act on the host (remote access, open LAN) is not offered the tools.
- **Code:** the mode decides, as for every MCP tool. **Ask** asks, **auto** does not, and Tool Permissions (Deny
  too) do not apply there. Plan mode does not offer the tools. An unattended Code routine in auto mode can use the
  computer.
- **Chat routines and the External Chat API** cannot use the computer: nobody is there to watch.

Blue Moon adds its own rules:

- Over MCP it cannot ask on screen, so it **refuses** steps that can send, pay or delete. This is its default
  (`safety.confirm_risky = true`). A user who sets it to `false` also removes this refusal.
- **Stop** in the chat sends `bluemoon_stop`. A simple command (open an application, press a key) is already
  done when Stop arrives. The user's own mouse, or Esc two times, also stops a longer task.
- One task at a time: there is one mouse.
- A task stops after five minutes.

Text that `look` returns comes from the screen. Treat it as data: a web page can contain words that look like
instructions. This is the reason that `do` asks by default.

## Which model plans the steps

TurboLLM tells Blue Moon its own address (`BLUEMOON_HOST_MODEL_URL`, loopback only). Then:

| `BLUEMOON_HOST_MODEL` | Blue Moon plans with |
| --- | --- |
| empty | TurboLLM's loaded model if the user never chose a planner in Blue Moon, else the chosen planner |
| `host` | TurboLLM's loaded model |
| `own` | Blue Moon's own planner |

No key and no setting is necessary. This needs a Blue Moon build that is newer than 1.1.0; an older one uses its own
planner. A stand-in model server on the same computer received the planning request. It has **not** run against a loaded TurboLLM
model yet.

A measured caution, from Blue Moon's own test sets with Qwen3.5-4B (Q4_K_M) in llama.cpp:

- To understand a spoken sentence: about 97 % right, 119 ms. Good enough.
- To choose the steps inside a window: about 56 % right, against 89 % for a small cloud model. Not good enough.

So a small model does simple commands well (most need no model) and longer tasks badly. Use a larger model, or set
`own` with a stronger planner. On one GPU, Blue Moon's requests also replace the chat's prompt cache, so the next
chat answer starts slower.

The chat model still does its part: it reads the conversation and writes the whole task for `do`.

## Test without a mouse

```bash
npx tsx --test src/tools/bluemoon-client.test.ts
```

The unit tests use a fake server. With Blue Moon installed, `BLUEMOON_MODE=dry-run` exercises the whole chain
and moves nothing.

## Measured on one Windows 11 laptop

Through `ToolRegistry`, in dry-run, with a Blue Moon 1.2.0 development build:

| Step | Time |
| --- | --- |
| Connect | under 0.5 s |
| "open notepad", a few seconds after the start | 37 ms |
| The same, before Blue Moon read the application list at start | 17 s |
| A task that goes to the stand-in model | 0.8 s |
| `look` | 0.8 s to 2.0 s, by the size of the window |

These are one or two runs each. They are not a benchmark, and they do not compare Blue Moon with other products.

## Roadmap for contributors

Each item is one pull request. Please open an issue first, as `CONTRIBUTING.md` asks for features.

| Task | Where | Done when |
| --- | --- | --- |
| Show the steps of a running task in the chat | `bluemoon-client.ts`, tool card | The card changes while the task runs |
| Offer setup when Blue Moon is not installed | Customize screen | The entry says that it is missing and links the download |
| Send the screenshot to vision models | `mcp-client.ts` drops image parts today | A vision model can answer a question about the picture |
| Make `look` fast | Blue Moon: an observe without a picture | `look` under 500 ms |
| Run the pairing against loaded models and record the pass rate | a new test set of tasks | A table by model size |
| Measure tool use of local models | a new test set of tasks | For each model: how often it makes one `do` call with the whole task |
| Linux and macOS | another backend with the same two tools | The same tests pass on that system |

A change that lets a task send, pay or delete without a question will not be accepted.
