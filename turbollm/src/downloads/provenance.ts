// Download provenance (spec 10 §3, DLSF-C-010.4, .5): which HF repo and file each finished download came from, kept
// permanently in `<data>/downloads/provenance.json`, one entry per destination. A write that fails is reported naming
// the row (DLSF-C-021.5) and never fails the download.
import { readFileSync } from 'node:fs'
import type { DownloadClock, Warn } from './download-seams'
import type { DownloadRecord, ProvenanceEntry } from './download-types'
import { reportFailure } from './download-warnings'
import { writeFileDurablySync } from '../util/atomic-write'

export class ProvenanceBook {
  /** The live list, changed in place: the manager hands it out by name (see SeamedDownloadManager.provenanceList). */
  readonly entries: ProvenanceEntry[]

  constructor(
    private readonly path: string,
    private readonly clock: DownloadClock,
    private readonly warn: Warn,
  ) {
    this.entries = loadEntries(path)
  }

  /** Adds a finished row, replacing an older entry for its destination; {@link save} writes it. */
  add(rec: DownloadRecord): void {
    const older = this.entries.findIndex((p) => p.dest === rec.dest)
    if (older >= 0) this.entries.splice(older, 1)
    this.entries.push({ repo: rec.repo, filename: rec.name, sha256: rec.sha256, dest: rec.dest, at: new Date(this.clock.now()).toISOString() })
  }

  /** Writes the list; a failure is reported naming the row that changed it. */
  save(downloadId: string | null): void {
    try {
      writeFileDurablySync(this.path, JSON.stringify({ version: 1, entries: this.entries }, null, 2))
    } catch (error) {
      reportFailure(this.warn, { downloadId, operation: 'provenance write', error })
    }
  }
}

/** The entries on disk; none when there is no file yet, or one that cannot be read (DLSF-SB-2, left for later). */
function loadEntries(path: string): ProvenanceEntry[] {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { entries?: ProvenanceEntry[] }
    return parsed.entries ?? []
  } catch {
    return [] // no provenance yet, or an unreadable file: DLSF-SB-2 decides what to do with the latter
  }
}
