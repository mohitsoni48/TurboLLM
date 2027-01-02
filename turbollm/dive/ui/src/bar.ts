// The command bar: an input box for typed and spoken requests. What was done
// is seen in the program itself, so words appear below the box only when the
// user must read them. A screen reader is told the rest too.
import { type AgentEvent, type AppEvent, type EarEvent, type Mode, type Model, api, listen } from "./api.ts";
import { OFFERS, type Offer, hintFor, mustBeRead, offerFor, readFirst, spoken } from "./words.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const text = $<HTMLInputElement>("text");
let working = false;
let mode: Mode = "show_me";
let model: Model | null = null;
/** Something on the screen is marked for the request. */
let marked = false;
/** A question waits for its answer. */
let asking = false;
let ear: "off" | "listening" | "writing" = "off";

async function refresh(): Promise<void> {
  const v = await api.view();
  ({ model } = v);
  ({ mode } = v.settings);
  dress();
  if (!pulling) setBox(v.bar);
}
/** The box and its buttons, as things are now. */
function dress(): void {
  text.placeholder = ear === "listening" ? "Listening…" : ear === "writing" ? "One moment…" : hintFor(mode);
  $("mic").setAttribute("aria-pressed", String(ear === "listening"));
  $("mic").hidden = working;
  $("stop").hidden = !working;
  if (!working) $("go-on").hidden = true;
  document.body.classList.toggle("busy", (working && $("go-on").hidden) || ear === "writing");
}
function setWorking(on: boolean): void { working = on; dress(); }
function setEar(to: typeof ear): void { ear = to; $("mic").style.setProperty("--level", "0"); dress(); }

/** The window is as high as what is in it. */
let height = 0;
let resizing: Promise<void> = Promise.resolve();
/** How high the words below the box are. */
const wordsHeight = () => $("said").hidden ? 0 : Math.ceil($("answer").offsetHeight + ($("options").childElementCount ? $("options").offsetHeight + 8 : 0) + 14);
function fit(): void {
  const to = Math.ceil(box[1] + wordsHeight());
  if (to === height) return;
  height = to;
  // One after the other, so that the last one is what stays.
  resizing = resizing.then(() => (to === height ? api.fitBar(to) : undefined)).catch(() => undefined);
}
/** How wide and high the box is. */
let box: [number, number] = [440, 46];
function setBox(to: [number, number]): void {
  box = to;
  document.body.style.setProperty("--box", `${to[1]}px`);
  fit();
}
/** The user pulls at the box now. */
let pulling = false;
/** `both`: the height too, not only the width. */
function pull(handle: HTMLElement, both: boolean): void {
  // Not pointer events: the page never hears that the button was let go after
  // the window was dragged, and the next press is then no "pointerdown".
  handle.addEventListener("mousedown", (down) => {
    if (down.button !== 0 || pulling) return;
    // The keyboard stays in the box.
    down.preventDefault();
    pulling = true;
    const [wide, high] = box;
    let sent: Promise<void> = Promise.resolve();
    let waiting = false;
    const tell = (done: boolean) => {
      waiting = true;
      sent = sent.then(() => { waiting = false; return api.sizeBar(...box, wordsHeight(), done); }).catch(problem);
    };
    const move = (e: MouseEvent) => {
      // Let go where nobody saw it.
      if (!(e.buttons & 1)) return end();
      const limit = (v: number, least: number, most: number) => Math.round(Math.min(Math.max(v, least), most));
      // The same limits as in the program (dive/shell/src/bar.rs).
      box = [limit(wide + e.clientX - down.clientX, 260, 1400), both ? limit(high + e.clientY - down.clientY, 40, 90) : high];
      document.body.style.setProperty("--box", `${box[1]}px`);
      if (!waiting) tell(false);
    };
    const end = () => {
      removeEventListener("mousemove", move);
      removeEventListener("mouseup", end);
      tell(true);
      void sent.then(() => { pulling = false; height = 0; fit(); });
    };
    addEventListener("mousemove", move);
    addEventListener("mouseup", end);
  });
}
pull($("side"), false);
pull($("corner"), true);
// The window is dragged once the mouse moves, not when it is pressed: Windows
// takes the mouse over then, and a double click would never be heard of.
let held: MouseEvent | null = null;
$("grip").addEventListener("mousedown", (e) => { e.preventDefault(); if (e.button === 0) held = e; });
addEventListener("mouseup", () => { held = null; });
addEventListener("mousemove", (e) => {
  if (!held || Math.hypot(e.clientX - held.clientX, e.clientY - held.clientY) < 3) return;
  const { clientX, clientY } = held;
  held = null;
  if (e.buttons & 1) api.dragBar(clientX, clientY).catch(problem);
});
$("grip").addEventListener("dblclick", () => { api.resetBar().then(refresh).catch(problem); });

function button(name: string, press: () => void): HTMLButtonElement {
  const b = Object.assign(document.createElement("button"), { type: "button", textContent: name });
  b.addEventListener("click", () => { press(); text.focus(); });
  return b;
}
/** Shows words below the box. None: only the box. */
function say(words: string, buttons: HTMLButtonElement[] = []): void {
  $("answer").textContent = words;
  $("options").replaceChildren(...buttons);
  $("said").hidden = !words && !buttons.length;
  $("quiet").textContent = "";
  asking = false;
  fit();
}
/** For a screen reader only. */
function murmur(words: string): void { say(""); $("quiet").textContent = words; }
const problem = (e: unknown) => say(String(e));

function offer(what: Offer | null): HTMLButtonElement[] {
  if (!what) return [];
  return [button(OFFERS[what], () => {
    if (what !== "do_it") return void api.openPage(what).then(hide).catch(problem);
    const again = text.value;
    // The first time a notice opens instead, and the user asks again after it.
    api.setMode("do_it").then((on) => { if (on) { mode = "do_it"; text.value = again; send(); } }).catch(problem);
  })];
}

function onAgent(e: AgentEvent): void {
  // While paused the bar keeps saying so.
  if (!$("go-on").hidden) return;
  if (e.agent === "show") { marked = e.marks.length > 0; if (e.marks.length === 1) murmur(e.marks[0]!.label); }
  else if (e.agent === "doing") murmur(e.what);
  // The answer to a question, as it comes.
  else if (e.agent === "saying") say(e.text);
}
function onEvent(e: AppEvent): void {
  switch (e.event) {
    case "changed": return void refresh().catch(problem);
    case "agent": return onAgent(e.agent);
    case "answer":
      if (!mustBeRead(e.end, mode, marked)) return murmur(e.said);
      if (!e.options.length) return say(e.said, offer(offerFor(e.end, mode, marked, model)));
      say(e.said, e.options.map((name, i) => button(`${i + 1}. ${name}`, () => { say(""); void api.choose(i).catch(problem); })));
      asking = true;
      return;
    case "working": return setWorking(e.on);
    case "paused":
      $("go-on").hidden = !e.on;
      dress();
      return e.on ? say(`Paused, because you used the ${e.mouse ? "mouse" : "keyboard"}.`) : say("");
    case "confirm": return murmur("Waiting for your click on the card.");
    case "confirm_gone": return say("");
  }
}

$("ask").addEventListener("submit", (e) => { e.preventDefault(); send(); });
function send(): void {
  const asked = text.value.trim();
  if (!asked) return;
  if (ear !== "off") hush();
  say("");
  marked = false;
  // Shown at once: the program itself may be busy for a moment.
  setWorking(true);
  text.select();
  api.submit(asked).then((next) => {
    if (next.then === "wait") return;
    setWorking(false);
    if (next.then === "hide") { text.value = ""; hide(); }
    if (next.then === "say") say(next.text);
  }).catch((e) => { setWorking(false); problem(e); });
}

// Speaking. When it only shows things, the words are carried out as soon as
// they are written down.
$("mic").addEventListener("click", () => {
  text.focus();
  if (ear === "writing") return;
  const starting = ear === "off";
  if (starting) { say(""); text.value = ""; setEar("listening"); }
  api.listen().then((is) => {
    if (is !== "not_set_up") return;
    setEar("off");
    say("To speak to it, first set up voice in TurboLLM.", offer("voice"));
  }).catch((e) => { setEar("off"); problem(e); });
});
function onEar(e: EarEvent): void {
  if (e.ear === "level") return $("mic").style.setProperty("--level", e.level.toFixed(2));
  if (e.ear === "writing") return setEar("writing");
  setEar("off");
  if (e.ear === "words") {
    text.value = spoken(e.text);
    if (!readFirst(mode)) return send();
    say("Did I hear that right? Press Enter to do it.", [button("Do it", send)]);
    text.focus();
  }
  else say(e.ear === "trouble" ? e.text : "I did not hear anything.");
}
function hush(): void { setEar("off"); void api.hush().catch(problem); }
// Who starts to type has changed their mind about speaking.
text.addEventListener("input", () => { if (ear !== "off") hush(); });

// The bar hides when all keys are let go, not while one is down: a window that
// disappears in between never hears of the release, and then swallows the next
// key typed.
const down = new Set<string>();
let leaving = false;
function hide(): void {
  leaving = down.size > 0;
  if (!leaving) void api.hideBar();
}
document.addEventListener("keydown", (e) => { down.add(e.code); if (e.key === "Escape") { if (ear !== "off") hush(); else if (working || asking) stop(); else hide(); } });
function stop(): void { say(""); void api.stop().catch(problem); text.focus(); }
$("stop").addEventListener("click", stop);
$("go-on").addEventListener("click", () => { api.goOn().catch(problem); text.focus(); });
document.addEventListener("keyup", (e) => { down.delete(e.code); if (leaving) hide(); });
// The old text is selected when the bar goes away, not when it comes back:
// by then the user may be typing already, and the first letter would be lost.
// Not at once either: while another window closes, the bar can lose the keyboard
// for a moment in the middle of a word.
addEventListener("blur", () => { down.clear(); leaving = false; text.focus(); setTimeout(() => { if (!document.hasFocus()) text.select(); }, 250); });
void listen("bar-leave", hide);
// A size that was set while the window was not there yet may not have been kept.
void listen("bar-shown", () => { height = 0; fit(); if (!working && !asking) say(""); void refresh().catch(problem); });
void api.onEvent(onEvent);
void api.onEar(onEar);
text.focus();
void refresh().catch(problem);
