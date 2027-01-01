// The media reference index kept in step with chat writes (MGEN-C-053, MGEN-C-108): a fork copies its messages'
// references in the same transaction; after a delete, every chat item no message references is marked deleted, and
// whoever runs the jobs follows: the local queue cancels every unfinished chat job no message references, as by
// MGEN-C-043, and a forwarding device also sends the host deletes for its items (MGEN-C-053.5, MGEN-C-053.9).
import type { ReferenceObserver } from '../chat/db'
import type { GenerationQueue } from './queue/generation-queue'
import type { MediaItem } from './store/media-repository'
import type { MediaStore } from './store/media-store'

/** What happens after a chat write dropped references: `deleted` are the items it left unreferenced. */
export type OrphanFollower = (deleted: readonly MediaItem[]) => void

export class MediaReferences implements ReferenceObserver {
  constructor(
    private readonly store: MediaStore,
    private readonly followOrphans: OrphanFollower,
  ) {}

  messagesCopied(copied: ReadonlyMap<string, string>): void {
    for (const [from, to] of copied) this.store.repo.copyRefs(from, to)
  }

  messagesDeleted(): void {
    this.followOrphans(this.store.afterChatWrite())
  }
}

/** The local queue's part: every unfinished chat job no message references is cancelled. */
export function cancelUnreferencedJobs(queue: GenerationQueue, store: MediaStore): OrphanFollower {
  return () => {
    for (const id of [...queue.order()]) {
      const record = queue.book.liveJob(id)?.record
      if (record?.origin.kind === 'chat' && !store.repo.isReferenced('job', id)) queue.cancel(id)
    }
  }
}
