// The download manager's rows, in creation order, with the index of which rows hold each destination (DLSF-C-008:
// one writer per file). A Map iterates in insertion order and rows are only ever added at the end, so listing needs no
// sort. The index holds every row that is or was live at a dest (an errored row resumed next to a paused one makes
// several); one that stopped being live is checked for at lookup.
import { join } from 'node:path'
import { destKey, foldsCase, safeRelativeSubdir, sameDest } from './destinations'
import { type DownloadRecord, type DownloadStatus, type EnqueueInput, LIVE, MAX_TERMINAL_RECORDS } from './download-types'

export class DownloadRows {
  private readonly liveByDest = new Map<string, Set<DownloadRecord>>()

  /** @param records every row by ID, owned by the manager. */
  constructor(private readonly records: Map<string, DownloadRecord>) {}

  get(id: string): DownloadRecord | undefined {
    return this.records.get(id)
  }

  values(): IterableIterator<DownloadRecord> {
    return this.records.values()
  }

  /** Adds a row that holds its dest. */
  add(rec: DownloadRecord): void {
    this.records.set(rec.id, rec)
    this.indexLive(rec)
  }

  /** Records `rec` as holding its dest again (a resume). */
  indexLive(rec: DownloadRecord): void {
    const key = destKey(rec.dest)
    const rows = this.liveByDest.get(key)
    if (rows) rows.add(rec)
    else this.liveByDest.set(key, new Set([rec]))
  }

  /** The queued, downloading or paused row that holds this dest, as the file system compares names. */
  liveAt(dest: string): DownloadRecord | undefined {
    for (const r of this.liveByDest.get(destKey(dest)) ?? []) {
      if (LIVE.includes(r.status) && sameDest(r.dest, dest)) return r
    }
    return undefined
  }

  /** Drops a row and what indexes it. */
  forget(rec: DownloadRecord): void {
    this.records.delete(rec.id)
    const key = destKey(rec.dest)
    const rows = this.liveByDest.get(key)
    if (rows?.delete(rec) && rows.size === 0) this.liveByDest.delete(key)
  }

  /** True when another row with one of `statuses` targets this row's dest: a stale errored row must neither delete a
   *  live row's .part nor start a second writer on it. */
  sharesDest(rec: DownloadRecord, statuses: readonly DownloadStatus[]): boolean {
    for (const r of this.records.values()) {
      if (r.id !== rec.id && sameDest(r.dest, rec.dest) && statuses.includes(r.status)) return true
    }
    return false
  }

  /** The oldest done and cancelled rows beyond MAX_TERMINAL_RECORDS, which the caller forgets. An errored row stays:
   *  it still owns a .part its Resume can continue. */
  terminalExcess(): DownloadRecord[] {
    const droppable = [...this.records.values()].filter((r) => r.status === 'done' || r.status === 'cancelled')
    return droppable.slice(0, Math.max(0, droppable.length - MAX_TERMINAL_RECORDS))
  }

  count(status: DownloadStatus): number {
    let n = 0
    for (const r of this.records.values()) if (r.status === status) n++
    return n
  }

  /** True while any row is queued or downloading. */
  hasUnsettledWork(): boolean {
    for (const r of this.records.values()) if (r.status === 'queued' || r.status === 'downloading') return true
    return false
  }

  /** What is left to fetch of a whole-folder download: the total of its files no live row already holds, matched file
   *  by file against the live dests collected once (one lookup per file, not one scan of every row per file). */
  folderToFetch(dir: string, folder: EnqueueInput['folder']): number {
    const files = folder?.files
    if (!Array.isArray(files)) return 0
    const exact = new Set<string>()
    const folded = new Set<string>()
    for (const r of this.records.values()) {
      if (!LIVE.includes(r.status)) continue
      if (foldsCase(r.dest)) folded.add(r.dest.toLowerCase())
      else exact.add(r.dest)
    }
    let need = 0
    for (const f of files) {
      if (typeof f?.path !== 'string' || typeof f.size !== 'number' || !Number.isFinite(f.size) || f.size <= 0) continue
      const dest = join(dir, safeRelativeSubdir(f.path))
      if (!exact.has(dest) && !folded.has(dest.toLowerCase())) need += f.size
    }
    return need
  }
}
