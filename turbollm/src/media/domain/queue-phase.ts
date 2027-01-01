// The queue phase is held by the queue, not by a job (MGEN-C-021.4, MGEN-C-030, MGEN-C-105): running while a job is
// queued or running, reloading from the last job's end until the swapped-out model is loaded, idle otherwise. When the
// queue drains while the gate node still holds the GPU, the phase goes idle and moves to reloading only once the gate
// node releases.
import type { QueuePhase } from './model-wait'

export type QueuePhaseEvent = 'submit' | 'end' | 'gate_acquire' | 'gate_release' | 'model_loaded' | 'reload_failed'

export interface PhaseStep {
  phase: QueuePhase
  changed: boolean
}

export class QueuePhaseTracker {
  private jobs = 0
  private gateHolds = false
  private reloadPending = false
  private isReloading = false
  private phase: QueuePhase = 'idle'

  /** `swaps`: the queue swapped the chat model out, so draining it reloads the model. */
  constructor(private readonly options: { swaps: boolean }) {}

  apply(event: QueuePhaseEvent): PhaseStep {
    this.record(event)
    const next = this.derive()
    const changed = next !== this.phase
    this.phase = next
    return { phase: next, changed }
  }

  current(): QueuePhase {
    return this.phase
  }

  private record(event: QueuePhaseEvent): void {
    if (event === 'submit') {
      this.jobs += 1
      this.isReloading = false
    } else if (event === 'end') this.endJob()
    else if (event === 'gate_acquire') this.gateHolds = true
    else if (event === 'gate_release') this.releaseGate()
    else this.isReloading = false
  }

  private endJob(): void {
    this.jobs = Math.max(0, this.jobs - 1)
    if (this.jobs > 0 || !this.options.swaps) return
    this.reloadPending = true
    this.startReloadIfFree()
  }

  private releaseGate(): void {
    this.gateHolds = false
    if (this.jobs === 0) this.startReloadIfFree()
  }

  private startReloadIfFree(): void {
    if (!this.reloadPending || this.gateHolds) return
    this.reloadPending = false
    this.isReloading = true
  }

  private derive(): QueuePhase {
    if (this.jobs > 0) return 'running'
    return this.isReloading ? 'reloading' : 'idle'
  }
}
