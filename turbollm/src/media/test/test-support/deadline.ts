// Deadlines for the test-support waits (test-support TSUP-C-010; seam plan section 4.1). A wait that is never met
// rejects at its deadline with what it waited for and how far it got, so a test fails instead of hanging. Timers are
// taken from the global `setTimeout` at the moment a wait starts, so the runner's timer mock drives them, and each
// timer is cleared once its wait settles.

/** `value:tsup.wait.default_deadline_ms` (specs/test-support/common.md). */
export const DEFAULT_WAIT_DEADLINE_MS = 15_000

/** `settles`, or a rejection `<what>: <progress()> within <deadlineMs> ms` once the deadline passes first. */
export function untilDeadline<T>(settles: Promise<T>, what: string, progress: () => string, deadlineMs = DEFAULT_WAIT_DEADLINE_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what}: ${progress()} within ${deadlineMs} ms`)), deadlineMs)
    settles.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

/** Something a test waits to happen once. Its deadline starts only when someone waits, so a signal nobody waits for
 *  never rejects unhandled. */
export class Signal {
  private resolveFired: () => void = () => undefined
  private readonly fired: Promise<void>

  /** `owner` names the double that fires it; `missing` says what was not seen when a wait gives up. */
  constructor(
    private readonly owner: string,
    private readonly missing: string,
  ) {
    this.fired = new Promise<void>((resolve) => {
      this.resolveFired = resolve
    })
  }

  fire(): void {
    this.resolveFired()
  }

  /** Resolves once fired; rejects `<owner>: <missing> within <deadlineMs> ms` at the deadline. */
  wait(deadlineMs = DEFAULT_WAIT_DEADLINE_MS): Promise<void> {
    return untilDeadline(this.fired, this.owner, () => this.missing, deadlineMs)
  }
}
