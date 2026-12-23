// A resume's SHA-256 covers the prefix already in its .part (DLSF-C-001.4): hashed while the row waits in the queue,
// so a large .part is not read while holding a download slot, at most MAX_PREFIX_HASHES at once (resuming many paused
// rows would otherwise open a read stream per row). The transfer uses the hash only when the .part is still exactly
// that long; a prefix that could not be read is hashed (and reported) by the transfer itself.
import { createHash, type Hash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { partSizeOf } from './destinations'
import type { DownloadRecord } from './download-types'

const MAX_PREFIX_HASHES = 2

export interface PrefixHash {
  done: boolean
  bytes: number
  /** Null when the prefix could not be read. */
  hash: Hash | null
}

export class PrefixHashes {
  /** @param hashes each waiting row's prefix hash by row ID, owned by the manager.
   *  @param hashed called when a hash settles, so the queue picks its row up again. */
  constructor(
    private readonly hashes: Map<string, PrefixHash>,
    private readonly hashed: () => void,
  ) {}

  /** True while `rec` must wait for its prefix hash (started here on the first call): only a row with a sha256 and a
   *  non-empty .part has one. */
  mustWait(rec: DownloadRecord): boolean {
    if (!rec.sha256) return false
    const known = this.hashes.get(rec.id)
    if (known) return !known.done
    if (this.hashingCount() >= MAX_PREFIX_HASHES) return true // waits its turn; the hash that ends calls `hashed`
    const bytes = partSizeOf(rec.dest)
    if (bytes === 0) return false
    const entry: PrefixHash = { done: false, bytes, hash: null }
    this.hashes.set(rec.id, entry)
    void this.hashPrefix(`${rec.dest}.part`, entry)
    return true
  }

  /** The row's settled prefix hash, handed over once (the transfer consumes it). */
  take(id: string): PrefixHash | undefined {
    const entry = this.hashes.get(id)
    this.hashes.delete(id)
    return entry
  }

  forget(id: string): void {
    this.hashes.delete(id)
  }

  private async hashPrefix(part: string, entry: PrefixHash): Promise<void> {
    const hash = createHash('sha256')
    try {
      for await (const chunk of createReadStream(part, { end: entry.bytes - 1 })) hash.update(chunk as Buffer)
      entry.hash = hash
    } catch (error) {
      // Unreadable now: the transfer hashes the prefix itself, and reports a .part it cannot read.
      if (!(error instanceof Error)) throw error
    }
    entry.done = true
    this.hashed()
  }

  private hashingCount(): number {
    let n = 0
    for (const h of this.hashes.values()) if (!h.done) n++
    return n
  }
}
