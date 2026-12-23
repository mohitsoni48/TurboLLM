// What a spelling of a key does when the browser is told to press it. One table, read both by what decides whether a
// press must ask and by what presses it, so no spelling the browser accepts can be pressed without being judged.

export type Activation = 'Enter' | ' '

/** By lower-cased spelling. The browser library presses Enter for a carriage return and a line feed too. */
const ACTIVATIONS = new Map<string, Activation>([
  ['enter', 'Enter'], ['numpadenter', 'Enter'], ['\r', 'Enter'], ['\n', 'Enter'],
  [' ', ' '], ['space', ' '], ['spacebar', ' '],
])

/** The other names the browser library has for keys that move or that type a character. */
const OTHER_NAMES = new Map<string, string>([
  ['Numpad1', 'End'], ['Numpad2', 'ArrowDown'], ['Numpad3', 'PageDown'], ['Numpad4', 'ArrowLeft'],
  ['Numpad6', 'ArrowRight'], ['Numpad7', 'Home'], ['Numpad8', 'ArrowUp'], ['Numpad9', 'PageUp'],
  ['NumpadMultiply', '*'], ['NumpadAdd', '+'], ['NumpadSubtract', '-'], ['NumpadDivide', '/'], ['NumpadEqual', '='],
  ['Semicolon', ';'], ['Equal', '='], ['Comma', ','], ['Minus', '-'], ['Period', '.'], ['Slash', '/'],
  ['Backquote', '`'], ['BracketLeft', '['], ['Backslash', '\\'], ['BracketRight', ']'], ['Quote', "'"],
])

const LETTER_OR_DIGIT = /^(?:Key([A-Z])|Digit([0-9]))$/

export function activationOf(key: string): Activation | null {
  return ACTIVATIONS.get(key.toLowerCase()) ?? null
}

/** What the browser is told to press for what the model wrote. */
export function keyToPress(key: string): string {
  return activationOf(key) ?? key
}

/** The key the page hears, however the model spelled it. */
export function pressedKey(key: string): string {
  const [, letter, digit] = LETTER_OR_DIGIT.exec(key) ?? []
  return activationOf(key) ?? letter?.toLowerCase() ?? digit ?? OTHER_NAMES.get(key) ?? key
}

/** The one character a press types into whatever has the focus, or null. */
export function characterOf(key: string): string | null {
  const pressed = pressedKey(key)
  return [...pressed].length === 1 ? pressed : null
}
