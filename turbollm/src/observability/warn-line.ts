// Where the daemon writes a failure it handles and carries on from (error surfacing, ERRS-C-101, ERRS-W-001): one
// warn-level line on standard error, naming the component, what it was doing and the error's message or code, never
// a token, a prompt, a file's contents or a change key. Every site takes a `WarnLine` at construction, so a test can
// read its lines; the composition roots pass `stderrWarn`.

/** Writes one warn line. */
export type WarnLine = (line: string) => void

/** The production warn line: `console.warn`, which Node writes to standard error. Looked up on each call so a
 *  console replaced after start-up (the daemon's log capture) still receives the line. */
export const stderrWarn: WarnLine = (line) => {
  console.warn(line)
}

/** The part of a thrown value a warn line may carry: an Error's message (or its code when it has no message), or the
 *  value as text. Never the error's other fields, which can hold request bodies or paths. */
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message || codeOf(error) || error.name
  return String(error)
}

/** The `code` of a Node system error (`EPERM`, `ENOENT`, ...), or the error's text when it has none. */
export function errorCode(error: unknown): string {
  return codeOf(error) ?? errorText(error)
}

function codeOf(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object' || !('code' in error)) return undefined
  const { code } = error as { code: unknown }
  return typeof code === 'string' ? code : undefined
}

/** A warn line that writes at most once: the first failure of something that keeps failing is the signal, and the
 *  rest would only flood the log (ERRS-C-109). */
export function oncePer(warn: WarnLine): WarnLine {
  let hasWritten = false
  return (line) => {
    if (hasWritten) return
    hasWritten = true
    warn(line)
  }
}
