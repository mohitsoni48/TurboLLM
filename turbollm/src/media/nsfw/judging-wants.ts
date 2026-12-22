// Whether judging is wanted, and for which items (MGNB-C-101, MGNB-C-106; SF-5): for every item while this daemon's
// own "Blur NSFW results" is on, and for the items of a linked device while that device holds a judge lease. Leases
// are held in memory only; a forwarding device sends its lease again whenever its link returns.
import type { WantedItems } from './verdict-repository'

export class JudgingWants {
  private readonly leases = new Set<string>()
  private readonly listeners = new Set<() => void>()

  constructor(private readonly setting: () => boolean) {}

  /** Judging is wanted for some items: the setting is on or a device holds a lease. */
  isWanted(): boolean {
    return this.setting() || this.leases.size > 0
  }

  /** The items judging is wanted for now. */
  items(): WantedItems {
    return this.setting() ? { kind: 'all' } : { kind: 'of', identities: [...this.leases] }
  }

  /** A linked device starts or stops wanting its own items judged; idempotent. */
  lease(identity: string, wanted: boolean): void {
    const had = this.leases.has(identity)
    if (wanted === had) return
    if (wanted) this.leases.add(identity)
    else this.leases.delete(identity)
    this.changed()
  }

  /** Called when the setting changed (or anything else that changes what is wanted). */
  changed(): void {
    for (const listener of this.listeners) listener()
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}
