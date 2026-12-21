// One booted media daemon for a store check: the test backend, an owner subscriber on the event channel, the chat
// fixture and the catalogue the listing judge reads. Stopped by the test's own `after` hook.
import { randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import type { MediaRecord } from './contract-client'
import { bootMediaDaemon, type MediaBootOptions, type MediaDaemon } from './media-daemon'
import type { EventLog } from './event-log'
import { ChatFixture, fixtureFile, MediaCatalogue, storedRecord } from './store-fixture'
import { assertListingPasses, type ListingFilter } from './store-judge'
import { TestBackend } from './test-backend'

export const HOUR_MS = 3_600_000

export interface StoreWorld {
  backend: TestBackend
  daemon: MediaDaemon
  events: EventLog
  fixture: ChatFixture
  catalogue: MediaCatalogue
  /** Every page of a listing as the owner, judged against the catalogue; answers the IDs listed. */
  judgedListing(filter: ListingFilter, what: string): Promise<string[]>
  /** Registers an item under a fresh API origin and waits for its `media.added`: every notice of an earlier change
   *  has arrived by then, as the channel is ordered, so a test counts notices without sleeping. */
  barrier(): Promise<string>
  /** The record a read of `mediaId` answers as the owner. */
  read(mediaId: string): Promise<MediaRecord>
}

/** Boots a daemon with the test backend selected and an owner subscriber, stopped when `t` ends. */
export async function bootStoreWorld(t: TestContext, criterion: string, opts: Omit<MediaBootOptions, 'backends'> = {}): Promise<StoreWorld> {
  const backend = new TestBackend()
  const daemon = await bootMediaDaemon({ ...opts, backends: { test: backend } })
  t.after(() => daemon.stop())
  const events = daemon.subscribe()
  await events.opened
  const catalogue = new MediaCatalogue()
  return {
    backend,
    daemon,
    events,
    fixture: new ChatFixture(daemon, criterion),
    catalogue,
    async judgedListing(filter, what) {
      const query = Object.fromEntries(Object.entries(filter).filter(([, value]) => value !== undefined)) as Record<string, string>
      const pages = await daemon.client.listAllPages(query)
      assertListingPasses(catalogue.listing(filter, pages), `${criterion} ${what}`)
      return pages.flat()
    },
    async barrier() {
      const record = storedRecord(
        await daemon.client.register(fixtureFile('input-4x4.png'), { origin: { kind: 'api', request: `barrier-${randomUUID()}` } }),
        `${criterion}: registering the barrier item`,
      )
      catalogue.add(record, [])
      await events.waitFor((e) => e.event === 'media.added' && e.data.id === record.id, 'the barrier item’s media.added')
      return record.id
    },
    async read(mediaId) {
      return storedRecord(await daemon.client.mediaRead(mediaId), `${criterion}: reading ${mediaId}`)
    },
  }
}
