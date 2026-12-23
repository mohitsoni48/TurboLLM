// Removes every exact copy of a value typed into a sensitive field.
export const REDACTED = '[hidden]'

export function redactText(text: string, typed: readonly string[]): string {
  // Longest first, so a value inside another one does not leave the rest of it behind.
  return [...typed].filter(Boolean).sort((a, b) => b.length - a.length)
    .reduce((out, value) => out.replaceAll(value, REDACTED), text)
}

/** The secrets given to a run's pages, kept in memory only. A field filled one key press at a time holds one value,
 *  known only as far as it has been typed. */
export class TypedSecrets {
  private readonly whole = new Set<string>()
  private readonly fields = new Map<number | string, string>()

  get values(): string[] {
    // Blank space alone is no secret, and hiding every space would leave nothing readable.
    return [...this.whole, ...this.fields.values()].filter((value) => value.trim())
  }

  /** A whole value given at once, replacing what the field held when the field is known. */
  give(value: string, field?: number | string): void {
    if (value) this.whole.add(value)
    if (field === undefined) return
    const before = this.fields.get(field)
    if (before) this.whole.add(before)
    this.fields.set(field, value)
  }

  /** One key press changes what the field holds. Returns how to take it back, for a press that was not made. */
  press(field: number | string, edit: (held: string) => string): () => void {
    const before = this.fields.get(field) ?? ''
    const after = edit(before)
    // What was rubbed out had still been typed.
    if (after.length < before.length) this.whole.add(before)
    this.fields.set(field, after)
    return () => { this.fields.set(field, before) }
  }
}

export function redactRun<T extends Record<string, string>>(fields: T, typed: readonly string[]): T {
  return Object.fromEntries(Object.entries(fields).map(([name, text]) => [name, redactText(text, typed)])) as T
}
