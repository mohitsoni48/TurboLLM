// The holder unit of the ComfyUI GPU guard (gpu-guard-split GPGS-D-001): who holds the GPU, their crash-recovery
// leases, whether the unload for them is done, the wait for a free GPU and the change notices. It decides when to
// unload and when to reload; what those do is the reload unit's.
import type { GpuHolder, GuardClock, TimerHandle } from './comfy-guard-ports'

export interface GpuHoldersCollaborators {
  clock: GuardClock
  leaseMs: number
  /** The gate toggle: the gate node's hold counts only while it is on; the queue's always counts. */
  isGateOn(): boolean
  /** The reload after a render is loading its model (a request needing a chat model waits for it too). */
  isReloading(): boolean
  /** The first holder's unload: frees the GPU. */
  unload(): Promise<void>
  /** The last release's load: the deferred load, else the paused one, else the model unloaded. */
  reloadForRelease(): Promise<void>
  /** A model is waiting to be loaded when the hold ends (suspended, deferred or paused). */
  hasSomethingToLoad(): boolean
  /** The hold started or ended, which /status shows and nothing else announces. */
  announceHeldChange(): void
  warn(text: string): void
}

export class GpuHolders {
  // The unload for the holders is done and at least one holder remains.
  private held = false
  private readonly holders = new Set<GpuHolder>()
  private readonly leases = new Map<GpuHolder, TimerHandle>()
  private readonly listeners = new Set<() => void>()
  // Serialises concurrent acquires (rapid-fire enqueues) onto one unload.
  private acquiring: Promise<void> | null = null
  // Counts acquires: a reload compares it to tell that a new render began meanwhile.
  private acquires = 0
  private lastSignalAt = 0

  constructor(private readonly collaborators: GpuHoldersCollaborators) {}

  /** Counts `holder` and re-arms its lease; the first holder unloads, and every acquirer resolves once the GPU is free. */
  async acquire(holder: GpuHolder): Promise<void> {
    if (holder === 'gateNode' && !this.collaborators.isGateOn()) return
    this.acquires++
    this.lastSignalAt = this.collaborators.clock.now()
    this.armLease(holder)
    if (!this.holders.has(holder)) {
      this.holders.add(holder)
      this.announceChange()
    }
    if (this.held) return
    if (this.acquiring !== null) return this.acquiring
    this.acquiring = this.unloadThenHold()
    try {
      await this.acquiring
    } finally {
      this.acquiring = null
      this.announceChange()
    }
    // Every holder released while the unload ran (SB-2): that release is applied now that unloading has ended.
    if (this.holders.size === 0 && this.collaborators.hasSomethingToLoad()) await this.releaseAll()
  }

  /** Drops `holder`. The last one unblocks loads at once (before the first await) and starts the reload, whose
   *  settling the returned promise follows; it never rejects. During the unload, the acquire applies it instead. */
  release(holder: GpuHolder): Promise<void> {
    this.clearLease(holder)
    this.lastSignalAt = this.collaborators.clock.now()
    const removed = this.holders.delete(holder)
    const isLast = this.holders.size === 0 && this.acquiring === null
    if (isLast && (this.held || this.collaborators.hasSomethingToLoad())) return this.releaseAll()
    if (removed) this.announceChange()
    return Promise.resolve()
  }

  /** Renews `holder`'s lease (the queue does on every progress event, MGEN-C-034.3); nothing for a non-holder. */
  renew(holder: GpuHolder): void {
    if (this.holders.has(holder)) this.armLease(holder)
  }

  holderList(): GpuHolder[] {
    return [...this.holders]
  }

  /** From the moment an acquire begins until the release. Loads are refused meanwhile. */
  isClaimed(): boolean {
    return (this.held || this.acquiring !== null || this.holders.size > 0) && this.holdCounts()
  }

  /** The unload is done and the hold counts: loads are blocked, as /status shows. */
  isHeld(): boolean {
    return this.held && this.holdCounts()
  }

  acquireCount(): number {
    return this.acquires
  }

  lastSignalAgoMs(): number | null {
    return this.lastSignalAt ? this.collaborators.clock.now() - this.lastSignalAt : null
  }

  /** A request needing a chat model waits: a holder claims the GPU, or the model is being loaded back. */
  waitsForGpu(): boolean {
    return this.isClaimed() || this.collaborators.isReloading()
  }

  /** Resolves once nothing claims the GPU and no reload is under way; `signal` ends the wait early. */
  whenFree(signal?: AbortSignal): Promise<void> {
    if (!this.waitsForGpu()) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const done = () => {
        off()
        signal?.removeEventListener('abort', done)
        resolve()
      }
      const off = this.onChange(() => {
        if (!this.waitsForGpu()) done()
      })
      signal?.addEventListener('abort', done, { once: true })
    })
  }

  /** Calls `listener` whenever the holders, the hold or the reload change; returns the unsubscribe. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Tells the listeners of a change outside this unit (the reload starting or settling, a deferred load). */
  announceChange(): void {
    for (const listener of this.listeners) listener()
  }

  /** Clears every lease (daemon shutdown), so no backstop fires mid-teardown. */
  stop(): void {
    for (const holder of [...this.leases.keys()]) this.clearLease(holder)
  }

  private async unloadThenHold(): Promise<void> {
    await this.collaborators.unload()
    if (this.holders.size === 0) return
    this.held = true
    this.collaborators.announceHeldChange()
    this.announceChange()
  }

  /** Unblocked at once, but told to the followers only once the reload is under way: a request woken in between found
   *  neither a hold nor a reload, and went on before the model was back. */
  private releaseAll(): Promise<void> {
    this.held = false
    this.collaborators.announceHeldChange()
    const reloading = this.collaborators.reloadForRelease()
    this.announceChange()
    return reloading
  }

  private holdCounts(): boolean {
    return this.holders.has('queue') || this.collaborators.isGateOn()
  }

  /** The backstop for a holder that vanished (ComfyUI crashed mid-render): released when its lease runs out. */
  private armLease(holder: GpuHolder): void {
    this.clearLease(holder)
    const timer = this.collaborators.clock.setTimeout(() => this.expire(holder), this.collaborators.leaseMs)
    timer.unref?.()
    this.leases.set(holder, timer)
  }

  private expire(holder: GpuHolder): void {
    this.collaborators.warn(`[comfy-guard] no ${holder} signal before lease expiry — auto-releasing (assuming it exited).`)
    this.release(holder).catch((e: unknown) => this.collaborators.warn(`[comfy-guard] lease release failed: ${String(e)}`))
  }

  private clearLease(holder: GpuHolder): void {
    const timer = this.leases.get(holder)
    if (timer) this.collaborators.clock.clearTimeout(timer)
    this.leases.delete(holder)
  }
}
