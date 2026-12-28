// Rings, words and a pointer over whatever is on the screen. The window lets
// every click through and never takes the keyboard.
import { invoke, listen } from "./api.ts";
import { numberOf } from "./words.ts";

type Drawing = { marks: { x: number; y: number; w: number; h: number; label: string }[]; acting: boolean };

const marks = document.getElementById("marks")!;
const pointer = document.getElementById("pointer")!;
/** Around the control, so that the ring does not cover its edge. */
const AIR = 7;
let at: { x: number; y: number } | null = null;

function draw({ marks: all }: Drawing): void {
  marks.replaceChildren(...all.map((m) => {
    const ring = document.createElement("div");
    ring.className = "mark";
    ring.classList.toggle("low", m.y + m.h > innerHeight - 60);
    ring.classList.toggle("right", m.x > innerWidth * 0.6);
    Object.assign(ring.style, { left: `${m.x - AIR}px`, top: `${m.y - AIR}px`, width: `${m.w + 2 * AIR}px`, height: `${m.h + 2 * AIR}px` });
    // Several marks are answers to a question: their names are in the bar.
    const words = document.createElement("span");
    words.className = all.length > 1 ? "number" : "words";
    words.textContent = all.length > 1 ? numberOf(m.label) : m.label;
    ring.append(words);
    return ring;
  }));
  const one = all.length === 1 ? all[0]! : null;
  pointer.classList.toggle("on", !!one);
  if (!one) return;
  const to = { x: one.x + one.w * 0.62, y: one.y + one.h * 0.55 };
  const from = at ?? { x: innerWidth / 2, y: innerHeight / 2 };
  at = to;
  const place = (p: { x: number; y: number }) => `translate(${p.x}px, ${p.y}px)`;
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  pointer.style.transform = place(to);
  if (!calm) pointer.animate([{ transform: place(from) }, { transform: place(to) }], { duration: 280, easing: "ease-out" });
}

void listen<Drawing>("drawing", (e) => draw(e.payload));
void invoke<Drawing>("drawing").then(draw);
