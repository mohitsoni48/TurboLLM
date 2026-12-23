// The disk rule (spec 10 §6, MGWF-C-022, DLSF-C-006): the free space of a volume must hold the bytes still to write of
// every unfinished row on it (queued, downloading, paused, and failed with a partial file) plus the new bytes, times
// the margin. A free space that cannot be read refuses, with one warning naming the folder: the rule exists so a
// download never fills the disk holding the config and the database.
import { statSync } from 'node:fs'
import { dirname } from 'node:path'
import { bytesNeeded, fitsOnDisk } from '../media/workflows/domain/start-guard'
import { volumeOf } from './destinations'
import type { FreeSpace, Warn } from './download-seams'
import { DownloadError, type DownloadRecord } from './download-types'
import { writeLine } from './download-warnings'

/** The disk rule as the manager's collaborators check it. */
export type DiskRule = Pick<DiskGuard, 'assertFits'>

export class DiskGuard {
  constructor(
    private readonly freeSpace: FreeSpace,
    private readonly warn: Warn,
    private readonly rows: () => Iterable<DownloadRecord>,
  ) {}

  /** Throws `insufficient_disk` unless `size` more bytes fit in `dir`'s volume. `self` is the row being checked at its
   *  start or resume, counted through `size` only. */
  assertFits(dir: string, size: number, self?: DownloadRecord): void {
    const free = this.freeSpace(dir)
    const toWrite = this.unwrittenOnVolume(dir, self) + size
    if (free !== null && fitsOnDisk(free, toWrite)) return
    const need = bytesNeeded(toWrite)
    if (free === null) {
      writeLine(this.warn, `[downloads] the free space at ${dir} cannot be read; the download is refused`)
      throw new DownloadError('insufficient_disk', 'The free disk space at the destination cannot be read.', { need, free: 0 })
    }
    throw new DownloadError('insufficient_disk', `Not enough free disk space: need ~${gb(need)} GB, only ${gb(Math.max(0, free))} GB free.`, { need, free })
  }

  /** What the unfinished rows other than `self` still have to write to the volume holding `dir`. */
  private unwrittenOnVolume(dir: string, self?: DownloadRecord): number {
    const volume = volumeOf(dir)
    const volumes = new Map<string, string>() // per folder: a 4096-file folder has a few folders, not 4096 stats
    let bytes = 0
    for (const r of this.rows()) {
      const remaining = r === self ? 0 : remainingOf(r)
      if (remaining === 0) continue
      const folder = dirname(r.dest)
      let v = volumes.get(folder)
      if (v === undefined) volumes.set(folder, (v = volumeOf(folder)))
      if (v === volume) bytes += remaining
    }
    return bytes
  }
}

/** The bytes an unfinished row still has to write: none for a finished, cancelled or errored row without a .part. */
function remainingOf(r: DownloadRecord): number {
  if (r.status === 'queued' || r.status === 'downloading' || r.status === 'paused') return Math.max(0, r.total - r.received)
  if (r.status !== 'error') return 0
  const part = statSync(`${r.dest}.part`, { throwIfNoEntry: false })
  return part ? Math.max(0, r.total - part.size) : 0
}

function gb(bytes: number): string {
  return (bytes / 1e9).toFixed(1)
}
