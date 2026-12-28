// The Confirm card. What it shows comes from the screen, so it is only ever
// set as text.
import { type Confirm, api, listen } from "./api.ts";
import { cardText } from "./words.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const HINT = "Only a click with your own mouse counts. Esc twice stops the task.";

function show(ask: Confirm | null): void {
  if (!ask) return;
  const t = cardText(ask);
  $("what").textContent = t.what;
  $("where").textContent = t.where;
  $("why").textContent = ask.reason;
  $("hint").textContent = HINT;
}

$("yes").addEventListener("click", () => {
  const b = $("yes").getBoundingClientRect();
  // The program checks for itself that a person clicked here.
  void api.answerCard(true, [b.x, b.y, b.width, b.height]).then((taken) => {
    if (!taken) $("hint").textContent = "That click did not count: it was too early, or did not come from your mouse. Please read the card and click again.";
  });
});
$("no").addEventListener("click", () => void api.answerCard(false, null));
void listen<Confirm | null>("card", (e) => show(e.payload));
void api.card().then(show);
