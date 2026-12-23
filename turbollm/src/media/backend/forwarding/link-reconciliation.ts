// What a forwarding device does with its items when the link to their media host returns (error surfacing
// ERRS-C-010.7 to .13, ERRS-C-104): items the host deleted while the link was down are deleted here too, each
// announced once. The items this device holds on that link are noted as the link returns, before any listing of the
// host begins; then the host's whole list is read, every page to its end, and only the noted items the list does not
// name are read one by one: an item goes only when its own record says deleted. A list that cannot be read to its end
// deletes nothing.
import type { ChosenLink } from './forward-link'
import type { ForwardedRepository } from './forwarded-repository'
import { readHostRecord } from './host-record'

export interface LinkReconciliationDeps {
  repo: ForwardedRepository
  /** Whether the item is still live on this device. */
  isLive(mediaId: string): boolean
  /** The host deleted the item: it is deleted here and announced once. */
  hostDeleted(mediaId: string): void
}

export class LinkReconciliation {
  constructor(private readonly deps: LinkReconciliationDeps) {}

  /** The items live here on `link`'s host now, as the link returns: an item registered later is never reconciled. */
  heldOn(link: ChosenLink): string[] {
    return this.deps.repo.itemsOn(link.id).filter((mediaId) => this.deps.isLive(mediaId))
  }

  /** Deletes here the `held` items `link`'s host has deleted. */
  async reconcile(link: ChosenLink, held: readonly string[]): Promise<void> {
    const listed = await this.hostList(link)
    if (listed === null) return
    for (const mediaId of held) {
      if (listed.has(mediaId) || !this.deps.isLive(mediaId)) continue
      if ((await readHostRecord(link.client, mediaId)) === 'deleted') this.deps.hostDeleted(mediaId)
    }
  }

  /** Every item ID the host lists for this device, or null when the list could not be read to its end. */
  private async hostList(link: ChosenLink): Promise<Set<string> | null> {
    const listed = new Set<string>()
    let cursor: string | null = null
    do {
      const answer = await link.client.mediaList(cursor)
      if (answer.kind === 'unreachable' || answer.status < 200 || answer.status >= 300) return null
      const page = answer.body as { items?: { id?: unknown }[]; next_cursor?: unknown }
      for (const item of page.items ?? []) if (typeof item.id === 'string') listed.add(item.id)
      cursor = typeof page.next_cursor === 'string' ? page.next_cursor : null
    } while (cursor !== null)
    return listed
  }
}
