// A manual clock for replaying an arrival timeline (vectors-preview-judge.test.ts). Unlike ManualClock
// (media-daemon.ts), moving to time t runs only the timers due before t: the frames arriving at t are offered first,
// and the timers due at t run on the next move. A delivery due at the same moment a frame arrives can then carry that
// frame, which is the ordering a latest-wins throttle needs to be judged fairly when the two coincide.
import type { MediaClock } from './media-daemon'

interface PendingTimer {
  at: number
  run: () => void
}

export class ArrivalClock implements MediaClock {
  private current = 0
  private readonly timers = new Map<number, PendingTimer>()
  private nextId = 1

  now(): number {
    return this.current
  }

  setTimeout(run: () => void, ms: number): number {
    const id = this.nextId++
    this.timers.set(id, { at: this.current + Math.max(0, ms), run })
    return id
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number)
  }

  /** Moves time to `at`, running in order every timer due before it (including timers those timers set). */
  moveTo(at: number): void {
    for (let due = this.nextDueBefore(at); due; due = this.nextDueBefore(at)) {
      this.timers.delete(due[0])
      this.current = due[1].at
      due[1].run()
    }
    this.current = Math.max(this.current, at)
  }

  private nextDueBefore(at: number): [number, PendingTimer] | undefined {
    return [...this.timers.entries()].filter(([, timer]) => timer.at < at).sort((a, b) => a[1].at - b[1].at)[0]
  }
}
