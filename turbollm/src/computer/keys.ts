// The keys that activate what they land on. One table, read both by what decides whether a press must ask and by what
// presses it, so no spelling the browser accepts can be pressed without being judged.

export type Activation = 'Enter' | ' '

/** By lower-cased spelling. The browser library presses Enter for a carriage return and a line feed too. */
const ACTIVATIONS = new Map<string, Activation>([
  ['enter', 'Enter'], ['numpadenter', 'Enter'], ['\r', 'Enter'], ['\n', 'Enter'],
  [' ', ' '], ['space', ' '], ['spacebar', ' '],
])

export function activationOf(key: string): Activation | null {
  return ACTIVATIONS.get(key.toLowerCase()) ?? null
}

/** What the browser is told to press for what the model wrote. */
export function keyToPress(key: string): string {
  return activationOf(key) ?? key
}
