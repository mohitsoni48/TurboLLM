// The guard rig's manual clock (gpu-guard-split checks.md, Harness): time starts at 1 000 000 ms, never at zero, and
// timers fire only when the test advances the clock. It counts pending timers and remembers which were marked not to
// keep the process alive.
import type { GuardClockPort } from './comfy-guard-builder'

export const CLOCK_START_MS = 1_000_000

interface PendingTimer {
  readonly id: number
  readonly dueAt: number
  readonly fire: () => void
  keepsProcessAlive: boolean
}

export interface ManualTimerHandle {
  readonly id: number
  unref(): ManualTimerHandle
  ref(): ManualTimerHandle
  hasRef(): boolean
}

export class ManualClock implements GuardClockPort {
  private time = CLOCK_START_MS
  private nextId = 1
  private readonly timers = new Map<number, PendingTimer>()

  now(): number {
    return this.time
  }

  setTimeout(fire: () => void, ms: number): ManualTimerHandle {
    const timer: PendingTimer = { id: this.nextId++, dueAt: this.time + Math.max(0, ms), fire, keepsProcessAlive: true }
    this.timers.set(timer.id, timer)
    const handle: ManualTimerHandle = {
      id: timer.id,
      unref: () => {
        timer.keepsProcessAlive = false
        return handle
      },
      ref: () => {
        timer.keepsProcessAlive = true
        return handle
      },
      hasRef: () => timer.keepsProcessAlive,
    }
    return handle
  }

  clearTimeout(handle: { unref?(): void }): void {
    const id = (handle as Partial<ManualTimerHandle>).id
    if (id !== undefined) this.timers.delete(id)
  }

  /** The timers that have not fired or been cleared, soonest first, with their delay from now. */
  pendingTimers(): Array<{ delayMs: number; keepsProcessAlive: boolean }> {
    return [...this.timers.values()]
      .sort((a, b) => a.dueAt - b.dueAt || a.id - b.id)
      .map((timer) => ({ delayMs: timer.dueAt - this.time, keepsProcessAlive: timer.keepsProcessAlive }))
  }

  /** Moves time forward by `ms`, firing every timer that falls due on the way at its own time, soonest first, and
   *  letting the work each one starts run (`settle`) before the next. */
  async advance(ms: number, settle: () => Promise<void>): Promise<void> {
    await this.advanceTo(this.time + ms, settle)
  }

  async advanceTo(target: number, settle: () => Promise<void>): Promise<void> {
    for (let due = this.nextDue(target); due; due = this.nextDue(target)) {
      this.timers.delete(due.id)
      this.time = due.dueAt
      due.fire()
      await settle()
    }
    this.time = Math.max(this.time, target)
  }

  private nextDue(target: number): PendingTimer | undefined {
    let soonest: PendingTimer | undefined
    for (const timer of this.timers.values()) {
      if (timer.dueAt > target) continue
      if (!soonest || timer.dueAt < soonest.dueAt || (timer.dueAt === soonest.dueAt && timer.id < soonest.id)) soonest = timer
    }
    return soonest
  }
}

/** Lets every promise chain the last step started run to its next real wait: the doubles answer on promises only, so
 *  a fixed number of event-loop turns is enough, and nothing here waits on real time. */
export async function settle(): Promise<void> {
  for (let turn = 0; turn < 40; turn++) await new Promise<void>((resolve) => setImmediate(resolve))
}
