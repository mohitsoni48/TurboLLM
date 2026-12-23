// Placing staged files as media items (MSTI-C-101, MSTI-C-108): the records are committed not visible in one
// transaction, the files are moved into place, and one more transaction makes the records visible together with what
// must commit with them (references, a job's `done` state); only then are the items announced. A store that fails or
// is cancelled before that last transaction commits keeps nothing: its records are removed in one step and its moved
// and staged files are deleted before the failure is reported. A record a stopped store left is removed at the next
// start (`MediaStore.recoverStopped`, MSTI-C-102).
import type { ConversationStore } from '../../chat/db'
import type { MediaFiles, StagedFile } from './media-files'
import type { MediaItem, MediaRepository } from './media-repository'

export interface Placement {
  /** The items to place, each with its staged file. */
  entries: readonly { item: MediaItem; staged: StagedFile }[]
  /** The request key the records keep (a registration's, MGEN-C-055.5). */
  requestKey: string | null
  /** A cancel before the items are visible rolls the store back (MSTI-C-108). */
  signal?: AbortSignal
  /** Runs inside the transaction that makes the records visible; answers what to run once it has committed. */
  withVisibility(): () => void
}

export class MediaPlacement {
  constructor(
    private readonly db: ConversationStore,
    private readonly repo: MediaRepository,
    private readonly files: MediaFiles,
    private readonly announce: (item: MediaItem) => void,
  ) {}

  async place(placement: Placement): Promise<void> {
    const ids = placement.entries.map((entry) => entry.item.id)
    this.writeStoring(placement)
    const moved: string[] = []
    let committed: () => void
    try {
      for (const { item, staged } of placement.entries) {
        placement.signal?.throwIfAborted()
        await this.files.commit(staged, item.id)
        moved.push(item.id)
      }
      committed = this.db.transaction(() => {
        placement.signal?.throwIfAborted()
        this.repo.makeVisible(ids)
        return placement.withVisibility()
      })
    } catch (error) {
      this.rollBack(placement, ids, moved, error)
    }
    for (const { item } of placement.entries) this.announce(item)
    committed()
  }

  private writeStoring(placement: Placement): void {
    try {
      this.db.transaction(() => {
        for (const { item } of placement.entries) this.repo.insertStoring(item, placement.requestKey)
      })
    } catch (error) {
      this.discardStaged(placement, new Set(), error)
    }
  }

  /** Removes the store's records, then its moved and staged files, and throws `cause`; a cleanup that fails too is
   *  thrown with it. A record left behind stays not visible until the next start removes it. */
  private rollBack(placement: Placement, ids: string[], moved: string[], cause: unknown): never {
    try {
      this.db.transaction(() => this.repo.removeStoring(ids))
      for (const id of moved) this.files.removeNow(id)
    } catch (cleanup) {
      throw new AggregateError([cause, cleanup], 'a media store failed and its cleanup failed too')
    }
    this.discardStaged(placement, new Set(moved), cause)
  }

  private discardStaged(placement: Placement, moved: ReadonlySet<string>, cause: unknown): never {
    try {
      for (const { item, staged } of placement.entries) if (!moved.has(item.id)) this.files.discardNow(staged)
    } catch (cleanup) {
      throw new AggregateError([cause, cleanup], 'a media store failed and its cleanup failed too')
    }
    throw cause
  }
}
