// What the bar shows of what it is told. No page or program access, so it can
// be tested alone.
import type { Confirm, End, Mode, Model } from "./api.ts";

/** Whether the user has to read how a request ended. What was done can be seen
 *  in the program itself, and a marked control has its words beside it. */
export function mustBeRead(end: End, mode: Mode, marked: boolean): boolean {
  if (end === "done" || end === "stopped") return false;
  return !(end === "shown" && mode === "show_me" && marked);
}

export type Offer = "models" | "do_it" | "voice";
export const OFFERS: Record<Offer, string> = { models: "Load a model", do_it: "Let it do this for me", voice: "Set up voice" };

/** The way out that goes with how a request ended. */
export function offerFor(end: End, mode: Mode, marked: boolean, model: Model | null): Offer | null {
  if (end === "cannot" && !model) return "models";
  // It only told how: nothing on the screen could be marked.
  if (end === "shown" && mode === "show_me" && !marked) return "do_it";
  return null;
}

/** The empty input box. */
export const hintFor = (mode: Mode): string => (mode === "do_it" ? "What should I do?" : "What should I show you?");

/** Whether spoken words wait for a yes: speech can be heard wrong, and in this
 *  mode it would be done and not only shown. */
export const readFirst = (mode: Mode): boolean => mode === "do_it";

/** Spoken words end in a full stop that nobody said. */
export const spoken = (text: string): string => text.trim().replace(/(?<![.\s])\.$/, "");

/** "2. Save as" is mark number 2. */
export const numberOf = (label: string): string => /^\d+/.exec(label)?.[0] ?? "";

/** The card's first two lines. */
export function cardText(ask: Confirm): { what: string; where: string } {
  return { what: `${ask.what.replace(/\.$/, "")}?`, where: ask.window ? `In the window “${ask.window}”.` : "In a window without a name." };
}
