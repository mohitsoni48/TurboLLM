// The program's commands and what they return. The shapes follow dive-app and
// the shell. `window.__TAURI__` is there because of `withGlobalTauri`, so no
// package is needed for it.
type Tauri = {
  core: { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> };
  event: { listen<T>(name: string, heard: (e: { payload: T }) => void): Promise<() => void> };
};
const tauri = (window as unknown as { __TAURI__: Tauri }).__TAURI__;
export const { invoke } = tauri.core;
export const { listen } = tauri.event;

export type Mode = "show_me" | "do_it";
export type Mark = { bounds: { x: number; y: number; w: number; h: number }; label: string };
export type AgentEvent = { agent: "thinking" } | { agent: "looking" } | { agent: "reading" } | { agent: "doing"; what: string } | { agent: "saying"; text: string } | { agent: "show"; marks: Mark[]; acting: boolean } | { agent: "clear" } | { agent: "step" };
/** What the Confirm card asks. */
export type Confirm = { what: string; window: string; reason: string };
export type End = "done" | "answered" | "shown" | "ask" | "cannot" | "failed" | "stopped";
export type Next = { then: "hide" } | { then: "say"; text: string } | { then: "wait" };
/** The model that TurboLLM has loaded. */
export type Model = { name: string; sees: boolean };
export type View = { model: Model | null; settings: { mode: Mode }; /** How wide and high the box is. */ bar: [number, number] };
/** From the microphone button. */
export type EarEvent = { ear: "level"; level: number } | { ear: "writing" } | { ear: "words"; text: string } | { ear: "nothing" } | { ear: "trouble"; text: string };
export type AppEvent = { event: "changed" } | { event: "agent"; agent: AgentEvent } | { event: "answer"; said: string; options: string[]; end: End } | { event: "working"; on: boolean }
  | { event: "paused"; on: boolean; mouse: boolean } | { event: "confirm"; ask: Confirm } | { event: "confirm_gone" };

export const api = {
  view: () => invoke<View>("view"),
  /** Opens a page of TurboLLM. */
  openPage: (page: "dive" | "models" | "voice") => invoke<void>("open_page", { page }),
  hideBar: () => invoke<void>("hide_bar"),
  submit: (text: string) => invoke<Next>("submit", { text }),
  choose: (option: number) => invoke<void>("choose", { option }),
  stop: () => invoke<void>("stop"),
  /** False: the notice about "Do it" was opened instead. */
  setMode: (mode: Mode) => invoke<boolean>("set_mode", { mode }),
  fitBar: (height: number) => invoke<void>("fit_bar", { height }),
  /** The mouse holds the handle, taken at this point: the window follows it. */
  dragBar: (x: number, y: number) => invoke<void>("drag_bar", { x, y }),
  sizeBar: (width: number, height: number, words: number, done: boolean) => invoke<void>("size_bar", { width, height, words, done }),
  /** Back to the first place and size. */
  resetBar: () => invoke<void>("reset_bar"),
  agreeToDoIt: (yes: boolean) => invoke<void>("agree_to_do_it", { yes }),
  /** Listens to one request, or ends the one that is being spoken. */
  listen: () => invoke<"on" | "finishing" | "not_set_up">("listen"),
  hush: () => invoke<void>("hush"),
  goOn: () => invoke<void>("go_on"),
  card: () => invoke<Confirm | null>("card"),
  answerCard: (yes: boolean, button: number[] | null) => invoke<boolean>("answer_card", { yes, button }),
  onEar: (f: (e: EarEvent) => void) => listen<EarEvent>("ear", (e) => f(e.payload)),
  onEvent: (f: (e: AppEvent) => void) => listen<AppEvent>("app-event", (e) => f(e.payload)),
};
