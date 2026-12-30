# Turbo Dive

A small box that opens over any program (Ctrl+Shift+Space). It can be dragged anywhere by its dots and resized at its corner, and stays there; a double click on the dots puts it back. Type or say what should happen, and it marks where to click or, once you allow that, clicks and types for you. Turned on in Settings → Experimental or on the Turbo Dive page. Windows only for now.

It is a program of its own (Tauri), because a web page cannot appear over other programs or use the mouse. The daemon starts it while the feature is on and ends it with itself (`src/dive/companion.ts`). It brings no model: it asks the one that TurboLLM has loaded, and TurboLLM's own speech-to-text writes down what is said.

| Folder | What it is |
|---|---|
| `crates/core` | The types the others share |
| `crates/perception`, `crates/input` | Read and use other programs' windows |
| `crates/agent` | Turns a request into steps |
| `crates/safety` | What needs a click of the user's own; pausing and stopping |
| `crates/runtime` | Asks TurboLLM's model and speech-to-text |
| `crates/voice` | The microphone |
| `crates/app` | Requests, settings and history, without a window |
| `shell`, `ui` | The windows and their pages |

## What it must keep to

- No route and no message can give it a task. Only the person at the computer can, in the box.
- Every route is for this computer alone, whatever LAN or remote access allows.
- What is typed, said, asked or answered is in no file and no log. Pictures of the screen and sound stay in memory.
- What may delete, send, pay or install waits for a click of the user's own mouse on the card. So does everything that is not known to be harmless (`crates/safety/src/rules.rs`): buttons, links, switches and entries of lists, a double click, keys such as Enter, Space and Alt+S, and a right click where it may paste.
- Enter starts a search without a card only while the keyboard is still in the search field.
- A yes is for what stood there when the card opened. When the row of the control, or the text around it, is another one by then, the card comes again.
- Only the app on this computer is told that Turbo Dive is installed.
- Spoken words are read before they are done.

## Building and testing

`npm run build:dive` in `turbollm/` needs Rust, and on Linux also WebKitGTK and ALSA (`libwebkit2gtk-4.1-dev`, `libasound2-dev`). The daemon finds the result by itself. `TURBOLLM_DIVE_PATH` names another program and allows it on systems other than Windows, for testing.

`cargo test --workspace` in this folder tests the Rust side (run `node scripts/build-ui.mjs` once before). `npm test` in `turbollm/` covers the daemon's side and the words of the pages.
