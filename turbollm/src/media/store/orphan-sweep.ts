// The media step of the orphan sweep (chat/attachment-janitor.ts, MGEN-C-054.2, MSTI-C-101): removes the file of every
// item deleted at least the grace period ago that no export is streaming, and every file in place that no record
// names. A record in any state keeps its file, so a store placing a file is never undone by the sweep.
import type { MediaClock } from '../clock'
import type { MediaFiles } from './media-files'
import type { MediaPins } from './media-pins'
import type { MediaRepository } from './media-repository'

export class OrphanSweep {
  constructor(
    private readonly repo: MediaRepository,
    private readonly files: MediaFiles,
    private readonly pins: MediaPins,
    private readonly clock: MediaClock,
  ) {}

  /** Removes what the sweep may remove; answers how many files it removed. */
  async sweep(graceMs: number): Promise<number> {
    return (await this.removeDeletedFiles(this.clock.now() - graceMs)) + (await this.removeUnrecordedFiles())
  }

  private async removeDeletedFiles(deletedBefore: number): Promise<number> {
    const ids = this.repo.deletedWithFiles(deletedBefore).filter((id) => !this.pins.has(id))
    for (const id of ids) {
      await this.files.remove(id)
      this.repo.markFileGone(id)
    }
    return ids.length
  }

  private async removeUnrecordedFiles(): Promise<number> {
    const stored = this.files.layout.storedIds()
    const known = this.repo.knownIds(stored)
    const orphans = stored.filter((id) => !known.has(id))
    for (const id of orphans) await this.files.remove(id)
    return orphans.length
  }
}
