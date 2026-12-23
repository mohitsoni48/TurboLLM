// A hold the page's request waits on until the test releases it (test-support TSUP-C-010.4: every hold that page code
// waits on has a release-or-fail deadline). A hold the test never releases fails the waiting request at its deadline,
// naming what was held, instead of leaving the page waiting for the test's own timeout. The deadline runs on the real
// clock, taken when this module loads, so a test's fake timers never end a hold early.

/** `value:tsup.wait.default_deadline_ms` (specs/test-support/common.md). */
export const HOLD_DEADLINE_MS = 15_000

const realSetTimeout = globalThis.setTimeout
const realClearTimeout = globalThis.clearTimeout

interface Waiter {
  resolve(): void
  timer: ReturnType<typeof setTimeout>
}

export class ReleaseHold {
  private isReleased = false
  private readonly waiters = new Set<Waiter>()

  /** `what` names what the hold keeps waiting, for the failure at the deadline. */
  constructor(
    private readonly what: string,
    private readonly deadlineMs = HOLD_DEADLINE_MS,
  ) {}

  /** Resolves once released; rejects `<what> was not released by the test within <deadlineMs> ms` at the deadline. */
  wait(): Promise<void> {
    if (this.isReleased) return Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        timer: realSetTimeout(() => {
          this.waiters.delete(waiter)
          reject(new Error(`${this.what} was not released by the test within ${this.deadlineMs} ms`))
        }, this.deadlineMs),
      }
      this.waiters.add(waiter)
    })
  }

  release(): void {
    this.isReleased = true
    for (const waiter of this.waiters) {
      realClearTimeout(waiter.timer)
      waiter.resolve()
    }
    this.waiters.clear()
  }

  /** The test has ended: its deadline timers stop, and what still waits is left waiting. */
  abandon(): void {
    for (const waiter of this.waiters) realClearTimeout(waiter.timer)
    this.waiters.clear()
  }
}
