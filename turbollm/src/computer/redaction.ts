// Removes every exact copy of a value typed into a sensitive field.
export const REDACTED = '[hidden]'

export function redactText(text: string, typed: readonly string[]): string {
  // Longest first, so a value inside another one does not leave the rest of it behind.
  return [...typed].filter(Boolean).sort((a, b) => b.length - a.length)
    .reduce((out, value) => out.replaceAll(value, REDACTED), text)
}

export function redactRun<T extends Record<string, string>>(fields: T, typed: readonly string[]): T {
  return Object.fromEntries(Object.entries(fields).map(([name, text]) => [name, redactText(text, typed)])) as T
}
