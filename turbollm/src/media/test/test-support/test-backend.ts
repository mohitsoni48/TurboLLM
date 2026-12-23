// The harness's test-backend (checks.md, Harness): an in-process backend implementing only the backend contract of
// MGEN-C-101 (plan section 2, `backend/contract.ts`): availability, modes, accept, ordered events, interrupt, remove
// and shares-GPU. Scripted like comfy-stub: steps per pass, passes, preview frames, output files or a failure, and a
// hold before any step that the test releases. It records every call, so a test counts effects instead of sleeping.
import { DEFAULT_WAIT_DEADLINE_MS, untilDeadline } from './deadline'
import { fixtureBytes } from './vectors'

export type Mode = 'text_to_image' | 'text_to_video' | 'image_to_image' | 'image_to_video'
export const ALL_MODES: readonly Mode[] = ['text_to_image', 'text_to_video', 'image_to_image', 'image_to_video']

/** What the queue hands a backend (MGEN-C-101): the job ID, mode and resolved inputs. */
export interface BackendJob {
  id: string
  mode: Mode
  resolved: Record<string, unknown>
}

export interface BackendInputs {
  image?: { bytes: Uint8Array; type: string } | null
}

export interface BackendOutput {
  /** A name the backend gave the file; the store never uses it (MGEN-C-108). */
  name: string
  declaredType: string
  open(): Promise<ReadableStream<Uint8Array>>
}

/** The ordered backend events of MGEN-C-101. */
export type BackendEvent =
  | { jobId: string; type: 'stage'; stage: 'starting' | 'rendering' | 'saving' }
  | { jobId: string; type: 'progress'; step: number; total: number; nodesDone: number; nodesTotal: number }
  | { jobId: string; type: 'preview'; mime: string; data: Uint8Array }
  | { jobId: string; type: 'outputs'; outputs: BackendOutput[]; resolved?: Record<string, unknown> }
  | { jobId: string; type: 'failure'; detail: string }

export interface BackendAvailability {
  state: string
  machine?: string
}

export interface RenderScript {
  stepsPerPass: number
  passes: number
  previews: number
  outputs: { name: string; declaredType: string; bytes: Uint8Array }[]
  failure: string | null
  /** The seed the backend reports it used when the job asked for none. */
  usedSeed: number
  /** Hold the render before step `holdBeforeStep` (0 = before any step) until `release`. */
  holdBeforeStep: number | null
}

export function defaultScript(): RenderScript {
  return {
    stepsPerPass: 4,
    passes: 1,
    previews: 1,
    outputs: [{ name: 'ComfyUI_00001_.png', declaredType: 'image/png', bytes: fixtureBytes('output-with-metadata.png') }],
    failure: null,
    usedSeed: 123_456,
    holdBeforeStep: null,
  }
}

type Listener = (event: BackendEvent) => void

interface AcceptWaiter {
  count: number
  resolve: () => void
}

interface Running {
  job: BackendJob
  script: RenderScript
  step: number
  interrupted: boolean
  releaseTo: number
  wake: (() => void) | null
}

/** The scripted backend. `next` scripts the next accepted job; `release(jobId, toStep)` lets a held render go on. */
export class TestBackend {
  readonly kind = 'test'
  readonly accepted: { job: BackendJob; inputs: BackendInputs; workflow: unknown }[] = []
  readonly interrupts: string[] = []
  readonly removes: string[] = []
  readonly emitted: BackendEvent[] = []
  availabilityState: BackendAvailability = { state: 'ready' }
  servedModes: Mode[] = [...ALL_MODES]
  sharesGpuWithChat = true
  private readonly listeners = new Set<Listener>()
  private readonly scripts: Partial<RenderScript>[] = []
  private readonly running = new Map<string, Running>()
  private readonly acceptWaiters: AcceptWaiter[] = []

  /** Scripts the next accepted job (scripts queue up in acceptance order). */
  next(script: Partial<RenderScript>): this {
    this.scripts.push(script)
    return this
  }

  async availability(): Promise<BackendAvailability> {
    return this.availabilityState
  }

  modes(): readonly Mode[] {
    return this.servedModes
  }

  sharesGpu(): boolean {
    return this.sharesGpuWithChat
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async accept(job: BackendJob, inputs: BackendInputs, workflow: unknown): Promise<void> {
    this.accepted.push({ job, inputs, workflow })
    for (const waiter of [...this.acceptWaiters]) {
      if (this.accepted.length < waiter.count) continue
      this.acceptWaiters.splice(this.acceptWaiters.indexOf(waiter), 1)
      waiter.resolve()
    }
    const script = { ...defaultScript(), ...(this.scripts.shift() ?? {}) }
    const run: Running = { job, script, step: 0, interrupted: false, releaseTo: script.holdBeforeStep ?? Number.POSITIVE_INFINITY, wake: null }
    this.running.set(job.id, run)
    void this.render(run)
  }

  async interrupt(jobId: string): Promise<void> {
    this.interrupts.push(jobId)
    const run = this.running.get(jobId)
    if (!run) return
    run.interrupted = true
    run.wake?.()
  }

  async remove(jobId: string): Promise<void> {
    this.removes.push(jobId)
  }

  /** Resolves once `count` jobs have been accepted in total; rejects at `deadlineMs` naming how many were. */
  waitForAccepted(count: number, deadlineMs = DEFAULT_WAIT_DEADLINE_MS): Promise<void> {
    if (this.accepted.length >= count) return Promise.resolve()
    let waiter!: AcceptWaiter
    const accepted = new Promise<void>((resolve) => {
      waiter = { count, resolve }
    })
    this.acceptWaiters.push(waiter)
    const progress = () => `${this.accepted.length} of ${count} accepted jobs`
    return untilDeadline(accepted, 'test-backend', progress, deadlineMs).finally(() => this.forgetWaiter(waiter))
  }

  private forgetWaiter(waiter: AcceptWaiter): void {
    const at = this.acceptWaiters.indexOf(waiter)
    if (at >= 0) this.acceptWaiters.splice(at, 1)
  }

  /** Lets a held render go on up to (not including) step `toStep`; Infinity runs it to the end. */
  release(jobId: string, toStep = Number.POSITIVE_INFINITY): void {
    const run = this.running.get(jobId)
    if (!run) throw new Error(`test-backend: no running job ${jobId}`)
    run.releaseTo = toStep
    run.wake?.()
  }

  /** Sends one more event for a job whatever its state (a late backend event, MGEN-C-013.5). */
  emitLate(event: BackendEvent): void {
    this.emit(event)
  }

  private async render(run: Running): Promise<void> {
    const { job, script } = run
    this.emit({ jobId: job.id, type: 'stage', stage: 'rendering' })
    const total = script.stepsPerPass
    const nodesTotal = script.passes * total
    for (let pass = 0; pass < script.passes; pass++) {
      for (let step = 1; step <= total; step++) {
        await this.untilReleased(run)
        if (run.interrupted) return
        run.step++
        this.emit({ jobId: job.id, type: 'progress', step, total, nodesDone: pass * total + step, nodesTotal })
        if (step <= script.previews) this.emit({ jobId: job.id, type: 'preview', mime: 'image/png', data: fixtureBytes('input-4x4.png') })
      }
    }
    await this.untilReleased(run)
    if (run.interrupted) return
    this.running.delete(job.id)
    if (script.failure !== null) {
      this.emit({ jobId: job.id, type: 'failure', detail: script.failure })
      return
    }
    this.emit({ jobId: job.id, type: 'stage', stage: 'saving' })
    const seed = job.resolved.seed ?? script.usedSeed
    this.emit({ jobId: job.id, type: 'outputs', outputs: script.outputs.map(asOutput), resolved: { ...job.resolved, seed } })
  }

  private untilReleased(run: Running): Promise<void> {
    if (run.interrupted || run.step < run.releaseTo) return Promise.resolve()
    return new Promise<void>((resolve) => {
      run.wake = () => {
        if (!run.interrupted && run.step >= run.releaseTo) return
        run.wake = null
        resolve()
      }
    })
  }

  private emit(event: BackendEvent): void {
    this.emitted.push(event)
    for (const listener of this.listeners) listener(event)
  }
}

function asOutput(file: { name: string; declaredType: string; bytes: Uint8Array }): BackendOutput {
  return {
    name: file.name,
    declaredType: file.declaredType,
    open: async () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(file.bytes)
          controller.close()
        },
      }),
  }
}
