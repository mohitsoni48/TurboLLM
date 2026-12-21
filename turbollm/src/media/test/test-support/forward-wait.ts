// Waits for the link-pair and autostart flows that count effects instead of sleeping: a promise with a deadline, and
// a condition re-checked on every turn of the event loop until it holds or the deadline passes. A timeout is a test
// failure naming what did not happen, never a skip (checks.md, pass rules).

/** `promise`, or a failure naming `what` once `deadlineMs` passes. */
export async function withDeadline<T>(promise: Promise<T>, what: string, deadlineMs = 15_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${deadlineMs} ms waiting for ${what}`)), deadlineMs)
  })
  try {
    return await Promise.race([promise, deadline])
  } finally {
    clearTimeout(timer)
  }
}

/** Re-runs `check` until it returns a value other than undefined, yielding to I/O between runs, or fails naming
 *  `what` at the deadline. A check that makes a request paces itself by that request's round trip. */
export async function until<T>(check: () => Promise<T | undefined> | T | undefined, what: string, deadlineMs = 15_000): Promise<T> {
  const started = Date.now()
  for (;;) {
    const value = await check()
    if (value !== undefined) return value
    if (Date.now() - started > deadlineMs) throw new Error(`timed out after ${deadlineMs} ms waiting for ${what}`)
    await new Promise((resolve) => setImmediate(resolve))
  }
}
