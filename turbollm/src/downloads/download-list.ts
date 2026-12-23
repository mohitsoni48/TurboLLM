// The persisted download list (`<data>/downloads/manifest.json`, DLSF-C-102): every unfinished row, written on every
// row change, read once at start so rows come back paused. The format is the one before downloads-safety, readable in
// both directions (DLSF-C-002.4). A list that exists but cannot be read or parsed is never written over (DLSF-C-023):
// it is set aside under a name holding the time before any write, and while it cannot be, nothing is written.
import { readFileSync, renameSync } from 'node:fs'
import type { DownloadClock, Warn } from './download-seams'
import type { FileVersion, RowOptions } from './download-types'
import { reportFailure, writeLine } from './download-warnings'
import { writeFileDurablySync } from '../util/atomic-write'

/** One row as the list holds it; live fields (speed, status) are not kept, as a restored row is paused. */
export interface ListEntry extends RowOptions {
  id: string
  name: string
  repo: string
  url: string
  dest: string
  total: number
  sha256?: string
  validator?: string
  fileVersion?: FileVersion
  createdAt: string
}

export class DownloadList {
  /** False while an unreadable list could not be set aside: writing would replace it. */
  private writable = true
  /** Whether the last write failed, so a run of failed writes is reported once. */
  private failing = false

  constructor(
    private readonly path: string,
    private readonly clock: DownloadClock,
    private readonly warn: Warn,
  ) {}

  /** The rows a previous run left, oldest first; none when there is no list, or an unreadable one (set aside). */
  read(): ListEntry[] {
    let text: string
    try {
      text = readFileSync(this.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      return this.setAside(error)
    }
    const entries = entriesOf(text)
    if (entries instanceof Error) return this.setAside(entries)
    // Written in creation order; sorted here so a hand-edited or old list still lists oldest first.
    return [...entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  write(entries: readonly ListEntry[]): void {
    if (!this.writable) return
    try {
      writeFileDurablySync(this.path, JSON.stringify({ version: 1, entries }, null, 2))
      this.failing = false
    } catch (error) {
      if (!this.failing) reportFailure(this.warn, { downloadId: null, operation: 'download list write', error })
      this.failing = true
    }
  }

  private setAside(reason: unknown): [] {
    const keptAs = `${this.path}.unreadable-${new Date(this.clock.now()).toISOString().replace(/[:.]/g, '-')}`
    const unreadable = `[downloads] the download list could not be read (${firstLine(reason)}); no download was restored from it`
    try {
      renameSync(this.path, keptAs)
    } catch (error) {
      this.writable = false
      writeLine(this.warn, unreadable)
      writeLine(this.warn, `[downloads] the unreadable download list could not be kept aside (${firstLine(error)}); the download list is not being written until the next start`)
      return []
    }
    writeLine(this.warn, `${unreadable}, and it was kept as ${keptAs}`)
    return []
  }
}

/** The entries of a list's text, or the error that makes it unusable. */
function entriesOf(text: string): ListEntry[] | Error {
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed === null || typeof parsed !== 'object') return new Error('it is not a download list')
    const entries = (parsed as { entries?: unknown }).entries ?? []
    return Array.isArray(entries) ? (entries as ListEntry[]) : new Error('its entries are not a list')
  } catch (error) {
    if (error instanceof SyntaxError) return error
    throw error
  }
}

function firstLine(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split(/\r?\n/, 1)[0]
}
