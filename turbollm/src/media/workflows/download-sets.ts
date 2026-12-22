// A mode's download set (MGWF-C-023-027): the files one or more accepts asked for, kept in
// `<data>/media/workflows/download-sets.json` so a restart still shows them, and its view from the download manager's
// rows: each file's state, bytes and failure, the set's state, and a percent that never goes down.
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { DownloadFile, DownloadSet } from '../../contract/media-workflows'
import type { DownloadRecord } from '../../downloads/downloads'
import { writeFileAtomicSync } from '../../util/atomic-write'
import { isMode, type Mode } from '../domain/values'

export interface SetFile {
  name: string
  folderKind: string
  dest: string
  bytes: number
}

export interface StoredSet {
  id: string
  files: SetFile[]
}

export class DownloadSets {
  private readonly path: string
  private sets: Partial<Record<Mode, StoredSet>> | null = null
  /** The highest percent sent per set ID (MGWF-C-023.1, MGWF-C-025.3). */
  private readonly shown = new Map<string, number>()

  constructor(dataDir: string, private readonly warn: (line: string) => void) {
    this.path = join(dataDir, 'media', 'workflows', 'download-sets.json')
  }

  of(mode: Mode): StoredSet | null {
    return this.all()[mode] ?? null
  }

  modes(): Mode[] {
    return Object.keys(this.all()).filter(isMode)
  }

  /** Puts files into the mode's set: added to an unfinished one, or a new set when there is none or it has ended. */
  add(mode: Mode, files: readonly SetFile[], unfinished: boolean, newId: string): StoredSet {
    const current = this.of(mode)
    const kept = current && unfinished ? current : { id: newId, files: [] }
    const known = new Set(kept.files.map((file) => file.dest))
    const next = { id: kept.id, files: [...kept.files, ...files.filter((file) => !known.has(file.dest))] }
    this.save({ ...this.all(), [mode]: next })
    return next
  }

  /** Forgets a mode's set (its files were removed). */
  clear(mode: Mode): void {
    const next = { ...this.all() }
    delete next[mode]
    this.save(next)
  }

  /** The set as the client shows it, from the latest row of each file's destination. */
  view(set: StoredSet, rows: readonly DownloadRecord[]): DownloadSet {
    const files = set.files.map((file) => fileView(file, latestRow(rows, file.dest)))
    const received = files.reduce((sum, file) => sum + file.received, 0)
    const total = files.reduce((sum, file) => sum + file.total, 0)
    const percent = Math.max(this.shown.get(set.id) ?? 0, total === 0 ? 0 : Math.floor((100 * received) / total))
    this.shown.set(set.id, percent)
    return { state: setState(files), received, total, percent, files }
  }

  private all(): Partial<Record<Mode, StoredSet>> {
    this.sets ??= this.load()
    return this.sets
  }

  private save(sets: Partial<Record<Mode, StoredSet>>): void {
    mkdirSync(dirname(this.path), { recursive: true })
    writeFileAtomicSync(this.path, JSON.stringify({ version: 1, sets }))
    this.sets = sets
  }

  private load(): Partial<Record<Mode, StoredSet>> {
    if (!existsSync(this.path)) return {}
    try {
      return (JSON.parse(readFileSync(this.path, 'utf8')) as { sets?: Partial<Record<Mode, StoredSet>> }).sets ?? {}
    } catch (error) {
      this.warn(`[workflows] the download sets could not be read: ${(error as Error).message}`)
      return {}
    }
  }
}

function latestRow(rows: readonly DownloadRecord[], dest: string): DownloadRecord | undefined {
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].dest === dest) return rows[i]
  return undefined
}

const FILE_STATE: Record<DownloadRecord['status'], DownloadFile['state']> = {
  queued: 'queued',
  downloading: 'downloading',
  paused: 'paused',
  error: 'failed',
  done: 'verified',
  cancelled: 'cancelled',
}

function fileView(file: SetFile, row: DownloadRecord | undefined): DownloadFile {
  const base = { name: file.name, folderKind: file.folderKind, total: file.bytes }
  if (!row) {
    const present = existsSync(file.dest) && statSync(file.dest).size === file.bytes
    return { ...base, downloadId: '', state: present ? 'verified' : 'cancelled', received: present ? file.bytes : 0, bytesPerSec: 0, failure: null }
  }
  const state = FILE_STATE[row.status]
  const received = state === 'verified' ? file.bytes : Math.min(row.received, file.bytes)
  return { ...base, downloadId: row.id, state, received, bytesPerSec: Math.round(row.bytesPerSec), failure: state === 'failed' ? (row.failure ?? 'other') : null }
}

function setState(files: readonly DownloadFile[]): DownloadSet['state'] {
  const has = (state: DownloadFile['state']) => files.some((file) => file.state === state)
  if (files.length > 0 && files.every((file) => file.state === 'verified')) return 'done'
  if (has('downloading') || has('queued')) return 'downloading'
  if (has('failed')) return 'failed'
  if (has('paused')) return 'paused'
  return 'cancelled'
}
