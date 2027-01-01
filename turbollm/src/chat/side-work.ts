// A chat's side work after a reply (auto-title, auto-memory; ADR-501 d6, arch §11.7 C1). A typed reply's calls run
// after their delay, as before. A voice reply's calls are held until the chat's voice run has been quiet for
// VOICE_QUIET_MS: run between voice turns, they would evict the voice prefix from the engine's only slot (ADR-457).
// The queue only times the calls; whether held work counts as using the engine is its owner's call (OR-12). A call
// that fails is reported once, here, and the next one still runs (route-modules RTMD-C-108).

export const VOICE_QUIET_MS = 90_000

/** What a side call does, as its failure line names it. */
export type SideCallKind = 'title' | 'memory'

export interface SideWork {
  convId: string
  /** Named in the call's failure line. */
  kind?: SideCallKind
  /** Typed work only: how long after `add()` the call runs. Held voice work ignores it; it is due `quietMs` after
   *  `add()` or after the chat's last `noteVoiceTurn`, whichever is later. */
  delayMs: number
  /** Held until the chat's voice run has gone quiet. */
  voice: boolean
  run: () => Promise<void>
}

export interface SideWorkQueueOptions {
  quietMs?: number
  /** Right before a call runs, held (`voice`) or not. */
  onStart: (convId: string, voice: boolean) => void
  /** After a call ends, whether it succeeded or failed. */
  onSettled: (convId: string, voice: boolean) => void
}

/** One chat's held voice work: the calls in order, the quiet-window timer, and whether one is running now. */
interface HeldRun {
  calls: SideWork[]
  quietTimer?: ReturnType<typeof setTimeout>
  running: boolean
}

export class SideWorkQueue {
  private readonly quietMs: number
  private readonly held = new Map<string, HeldRun>()
  private readonly delayTimers = new Set<ReturnType<typeof setTimeout>>()
  private disposed = false

  constructor(private readonly opts: SideWorkQueueOptions) {
    this.quietMs = opts.quietMs ?? VOICE_QUIET_MS
  }

  /** A typed reply's call runs after its delay. A voice reply's call is held and due quietMs after now (OR-11), so
   *  held work always has a due time even when no later voice turn comes. */
  add(work: SideWork): void {
    if (this.disposed) return
    if (!work.voice) {
      this.runAfterDelay(work)
      return
    }
    const run = this.held.get(work.convId) ?? { calls: [], running: false }
    this.held.set(work.convId, run)
    run.calls.push(work)
    this.restartQuietWindow(work.convId, run)
  }

  /** A voice turn of `convId` was accepted: its held work waits until quietMs after now. */
  noteVoiceTurn(convId: string): void {
    const run = this.held.get(convId)
    if (run) this.restartQuietWindow(convId, run)
  }

  /** Daemon shutdown: held and pending work is dropped (title and memory are best-effort). */
  dispose(): void {
    this.disposed = true
    for (const run of this.held.values()) clearTimeout(run.quietTimer)
    this.held.clear()
    for (const timer of this.delayTimers) clearTimeout(timer)
    this.delayTimers.clear()
  }

  private runAfterDelay(work: SideWork): void {
    const timer = setTimeout(() => {
      this.delayTimers.delete(timer)
      void this.runOne(work)
    }, work.delayMs)
    timer.unref?.()
    this.delayTimers.add(timer)
  }

  private restartQuietWindow(convId: string, run: HeldRun): void {
    clearTimeout(run.quietTimer)
    run.quietTimer = setTimeout(() => {
      run.quietTimer = undefined
      if (!run.running) void this.runHeldInOrder(convId, run)
    }, this.quietMs)
    run.quietTimer.unref?.()
  }

  /** Runs the chat's held calls one at a time. Stops when a new voice turn restarted the quiet window meanwhile (the
   *  window's timer resumes it) or when the queue was disposed. */
  private async runHeldInOrder(convId: string, run: HeldRun): Promise<void> {
    run.running = true
    while (run.calls.length > 0 && !run.quietTimer && this.held.get(convId) === run) {
      await this.runOne(run.calls.shift()!)
    }
    run.running = false
    if (run.calls.length === 0 && this.held.get(convId) === run) this.held.delete(convId)
  }

  private async runOne(work: SideWork): Promise<void> {
    this.opts.onStart(work.convId, work.voice)
    try {
      await work.run()
    } catch (error) {
      // Title and memory are best-effort: a failed call ends like a finished one, and the next one still runs.
      reportFailedSideCall(work.convId, work.kind, error)
    } finally {
      this.opts.onSettled(work.convId, work.voice)
    }
  }
}

/** The one line a failed side call leaves: the conversation, the kind of call and the error, never the messages'
 *  text (RTMD-C-013.3). */
export function reportFailedSideCall(convId: string, kind: SideCallKind | undefined, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error)
  console.warn(`[chat] ${kind ? `${kind} ` : ''}side call failed for ${convId}: ${message}`)
}

/** An engine answer to a side call whose status is not 2xx, as the error its caller reports: a refusal (a 503 while
 *  a model loads) is a failure as much as a refused connection. */
export function refusedAnswerError(res: Response): Error {
  return new Error(`the engine answered with status ${res.status}`)
}
