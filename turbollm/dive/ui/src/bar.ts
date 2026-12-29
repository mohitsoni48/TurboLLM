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
function fit(): void {
  const said = $("said");
  const words = said.hidden ? 0 : $("answer").offsetHeight + ($("options").childElementCount ? $("options").offsetHeight + 8 : 0) + 14;
  const to = Math.ceil($("ask").offsetHeight + words + 2);
  if (to === height) return;
  height = to;
  // One after the other, so that the last one is what stays.
  resizing = resizing.then(() => (to === height ? api.fitBar(to) : undefined)).catch(() => undefined);
}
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
void listen("bar-shown", () => { if (!working && !asking) say(""); void refresh().catch(problem); });
void api.onEvent(onEvent);
void api.onEar(onEar);
text.focus();
void refresh().catch(problem);
