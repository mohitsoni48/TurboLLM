// ComfyUI's node definition listing as every readiness computation shares it (MGWF-C-011, MGWF-C-103): fetched once
// per backend `ready` transition and again on each recheck trigger, dropped when the backend leaves `ready`. Reads
// are serialised, so two callers noticing the same transition cause one fetch.
import type { NodeListing } from './domain/graph'

export interface NodeListingDeps {
  /** The selected backend's availability state; reading it also tells subscribers of a change (MGEN-C-004.2). */
  availability(): Promise<{ state: string }>
  /** The backend's listing, or null when it has none or gave none (SF-26). */
  fetch(signal: AbortSignal): Promise<Record<string, unknown> | null>
  log(line: string): void
}

export class NodeListingState {
  private ready = false
  private listing: NodeListing | null = null
  private turn: Promise<unknown> = Promise.resolve()

  constructor(private readonly deps: NodeListingDeps) {}

  /** The listing while the backend is ready and gave one, else null (every workflow reads `not_checked`). */
  current(): NodeListing | null {
    return this.ready ? this.listing : null
  }

  isReady(): boolean {
    return this.ready
  }

  /** Reads availability; fetches the listing on a transition to ready. Answers whether the listing changed. */
  follow(): Promise<boolean> {
    return this.serialised(() => this.followNow(false))
  }

  /** Reads availability and fetches a fresh listing when the backend is ready (a recheck trigger). */
  recheck(): Promise<boolean> {
    return this.serialised(() => this.followNow(true))
  }

  private async followNow(fresh: boolean): Promise<boolean> {
    const isReady = (await this.deps.availability()).state === 'ready'
    if (!isReady) {
      const changed = this.ready
      this.ready = false
      this.listing = null
      return changed
    }
    if (this.ready && !fresh) return false
    this.ready = true
    this.listing = (await this.deps.fetch(AbortSignal.timeout(30_000))) as NodeListing | null
    if (this.listing === null) this.deps.log('[workflows] the backend is ready but gave no node listing: workflows read not_checked')
    return true
  }

  private serialised<T>(step: () => Promise<T>): Promise<T> {
    const next = this.turn.then(step, step)
    this.turn = next.catch(() => undefined)
    return next
  }
}
