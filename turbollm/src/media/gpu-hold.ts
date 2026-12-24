// The generation queue's side of the one GPU hold it shares with the ComfyUI gate node (MGEN-C-030, MGEN-C-032,
// MGEN-C-034, MGEN-C-060): the queue holds the GPU through ComfyGuard as the holder `queue` when the backend shares
// this machine's GPU and a chat model is loaded (or the gate node already holds it), records the model it swaps out
// before the unload, and follows the guard so the queue phase, the hold reason and the model-wait state stay current.
import type { ComfyGuard } from '../engines/comfy-guard'
import type { Manager } from '../engines/manager'
import type { QueueGpuHold } from './queue/generation-queue'
import type { QueueStatus } from './queue/queue-status'
import type { SwapRecord } from './queue/swap-record'

export interface GuardHoldDeps {
  guard: ComfyGuard
  manager: Pick<Manager, 'status' | 'currentOpts' | 'onStateChange'>
  swapRecord: SwapRecord
}

export class GuardGpuHold implements QueueGpuHold {
  private holding = false
  private stopped = false
  private status: QueueStatus | null = null
  private gateHeld = false
  private wasReloading = false
  // The current reload's outcome was told to the queue status (at the engine's state change, or when it settled).
  private reloadTold = false

  constructor(private readonly d: GuardHoldDeps) {}

  /** Connects the queue status, which the module builds after this; returns the unsubscribe. */
  follow(status: QueueStatus): () => void {
    this.status = status
    this.observe()
    const offGuard = this.d.guard.onChange(() => this.observe())
    const offEngine = this.d.manager.onStateChange((state) => {
      if (state === 'running' || state === 'error') this.tellReload(state === 'running')
    })
    return () => {
      offGuard()
      offEngine()
    }
  }

  async acquire(freeing: (model: string) => void): Promise<void> {
    const st = this.d.manager.status()
    const loaded = st.state === 'running' || st.state === 'starting' ? this.d.manager.currentOpts() : null
    const claimed = this.d.guard.gpuClaimed()
    // A reload still to load the model ComfyUI unloaded would put it back on the GPU under this job: the job holds the
    // GPU, so the reload waits for (or is refused by) its hold and loads after it (SB-5, MGEN-C-030, GPGS-C-003).
    const reloadAhead = this.d.guard.pendingReload() !== null || this.d.guard.modelKeyReloading() !== null
    // Nothing to free and nobody holding: the queue runs without a hold (MGEN-C-032.1).
    if (!loaded && !claimed && !reloadAhead) return
    if (loaded && !claimed) {
      freeing(loaded.model.name)
      this.d.swapRecord.write(loaded)
      this.status?.swappedOut(loaded.model.name)
    }
    this.holding = true
    await this.d.guard.acquire('queue')
  }

  release(): void {
    if (!this.holding || this.stopped) return
    this.holding = false
    this.d.guard.release('queue').catch((error: unknown) => console.warn(`[media] releasing the GPU failed: ${String(error)}`))
  }

  stop(): void {
    this.stopped = true
  }

  /** Progress renews the queue's lease, so a long render is never cut short by the backstop (MGEN-C-034.3). */
  renew(): void {
    if (this.holding) this.d.guard.renew('queue')
  }

  private observe(): void {
    const status = this.status
    if (!status) return
    const holders = this.d.guard.holderList()
    const gate = holders.includes('gateNode')
    if (gate !== this.gateHeld) {
      this.gateHeld = gate
      status.apply(gate ? 'gate_acquire' : 'gate_release')
    }
    status.setHolds({ queue: holders.includes('queue'), gateNode: gate })
    const reloading = this.d.guard.modelKeyReloading() !== null
    if (reloading === this.wasReloading) return
    // The guard's reload (or the user's load in its place) began: the swap is over, so a later start loads nothing
    // from the record. Once it settles, the queue phase leaves reloading (if the engine's state did not tell it first).
    if (reloading) {
      this.wasReloading = true
      this.reloadTold = false
      this.d.swapRecord.clear()
      return
    }
    this.tellReload(this.d.manager.status().state === 'running')
    this.wasReloading = false
  }

  /** The reload's outcome, once: the queue phase leaves reloading as soon as the model runs or failed. */
  private tellReload(loaded: boolean): void {
    if (!this.wasReloading || this.reloadTold || !this.status) return
    this.reloadTold = true
    this.status.apply(loaded ? 'model_loaded' : 'reload_failed')
  }
}
