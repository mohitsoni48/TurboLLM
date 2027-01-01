// The queue phase, the GPU hold reason and the model-wait state (MGEN-C-021.4, MGEN-C-030, MGEN-C-031, MGEN-C-105),
// sent to subscribers whenever one of them changes. The phase is held by the queue, not by a job.
import { type ModelWait, modelWaitState } from '../domain/model-wait'
import { QueuePhaseTracker, type QueuePhaseEvent } from '../domain/queue-phase'
import type { MediaEventSink } from '../events/media-event-hub'

export type HoldReason = 'queue' | 'gate_node' | 'both' | null

export interface QueueStatusView {
  phase: string
  hold_reason: HoldReason
  model: string | null
}

export class QueueStatus {
  private readonly tracker: QueuePhaseTracker
  private swapped: string | null = null
  private holds = { queue: false, gateNode: false }
  private last = ''

  constructor(
    private readonly events: MediaEventSink,
    /** Jobs waiting behind the running one, for the model-wait count. */
    private readonly jobsLeft: () => number,
  ) {
    const status = this
    this.tracker = new QueuePhaseTracker({
      get swaps() {
        return status.swapped !== null
      },
    })
  }

  /** A queue or gate-node event; a draining queue that swapped the chat model out moves to reloading. */
  apply(event: QueuePhaseEvent): void {
    this.tracker.apply(event)
    if ((event === 'model_loaded' || event === 'reload_failed') && this.tracker.current() !== 'reloading') this.swapped = null
    this.publish()
  }

  /** The chat model the queue unloaded and will load again once it drains. */
  swappedOut(model: string): void {
    this.swapped = model
    this.publish()
  }

  /** Which holders hold the GPU now. */
  setHolds(holds: { queue: boolean; gateNode: boolean }): void {
    this.holds = holds
    this.publish()
  }

  view(): QueueStatusView {
    return { phase: this.tracker.current(), hold_reason: this.holdReason(), model: this.tracker.current() === 'reloading' ? this.swapped : null }
  }

  modelWait(): ModelWait {
    return modelWaitState({ phase: this.tracker.current(), gateNodeHolds: this.holds.gateNode, queued: this.jobsLeft(), model: this.swapped })
  }

  /** Sends the queue status, with the number of jobs waiting, and the model-wait state when they changed. */
  publish(): void {
    const view = { ...this.view(), queued: this.jobsLeft() }
    const wait = this.modelWait()
    const key = JSON.stringify([view, wait])
    if (key === this.last) return
    this.last = key
    this.events.publish({ name: 'mgen.queue', credential: null, data: view })
    this.events.publish({ name: 'mgen.model_wait', credential: null, data: { ...wait } })
  }

  private holdReason(): HoldReason {
    if (this.holds.queue && this.holds.gateNode) return 'both'
    if (this.holds.queue) return 'queue'
    return this.holds.gateNode ? 'gate_node' : null
  }
}
