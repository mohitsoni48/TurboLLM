// The media reference index kept in step with chat writes (MGEN-C-053, MGEN-C-108): a fork copies its messages'
// references in the same transaction; after a delete, every chat item no message references is marked deleted, and
// every unfinished chat job no message references is cancelled as by MGEN-C-043.
import type { ReferenceObserver } from '../chat/db'
import type { GenerationQueue } from './queue/generation-queue'
import type { MediaStore } from './store/media-store'

export class MediaReferences implements ReferenceObserver {
  constructor(
    private readonly store: MediaStore,
    private readonly queue: GenerationQueue,
  ) {}

  messagesCopied(copied: ReadonlyMap<string, string>): void {
    for (const [from, to] of copied) this.store.repo.copyRefs(from, to)
  }

  messagesDeleted(): void {
    this.store.afterChatWrite()
    for (const id of [...this.queue.order()]) {
      const record = this.queue.book.liveJob(id)?.record
      if (record?.origin.kind === 'chat' && !this.store.repo.isReferenced('job', id)) this.queue.cancel(id)
    }
  }
}
