// The one read-only view of a daemon's stored rows for the media suites (test-support TSUP-C-030; seam plan section
// 4.4), shared with media-store-integrity. The probe opens `<data>/turbollm.db` with its own read-only connection, so a
// check can read what the daemon stored but never change it (an UPDATE or INSERT is refused by SQLite), and it sees
// what the daemon commits after it opened. It is the only test module that opens the database. `editStoppedStore` is
// the one way to change a data folder's store: offline, while no daemon of this process runs on it.
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { isRunningOn } from '../../../test-support/test-daemon'

/** A media item as media-store-integrity's judge reads it. */
export interface MediaRecordSnapshot {
  id: string
  deletedAt: number | null
  /** Whether the item shows; true in a store whose schema has no `visible` column yet. */
  visible: boolean
}

/** The store as a whole: its records, the final media files and the names left in the partial-file folder. */
export interface StoreSnapshot {
  records: MediaRecordSnapshot[]
  files: string[]
  temp: string[]
}

/** Folders under `<data>/media` that hold no media file: the partial files and the workflow records. */
const NOT_MEDIA_FILES = new Set(['.tmp', 'workflows'])

export class StorageProbe {
  private constructor(
    private readonly db: DatabaseSync,
    private readonly dataDir: string,
  ) {}

  /** Opens `<dataDir>/turbollm.db` read-only; the caller closes it. */
  static open(dataDir: string): StorageProbe {
    return new StorageProbe(new DatabaseSync(join(dataDir, 'turbollm.db'), { readOnly: true }), dataDir)
  }

  /** Opens `daemon`'s store read-only and closes it when `t` ends. */
  static of(t: TestContext, daemon: { dataDir: string }): StorageProbe {
    const probe = StorageProbe.open(daemon.dataDir)
    t.after(() => probe.close())
    return probe
  }

  row<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined
  }

  rows<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...params) as T[]
  }

  /** The column names of `table`, in order. */
  columns(table: string): string[] {
    return this.rows<{ name: string }>(`PRAGMA table_info(${table})`).map((column) => column.name)
  }

  mediaItem(id: string): Record<string, unknown> | undefined {
    return this.row<Record<string, unknown>>('SELECT * FROM media_items WHERE id = ?', id)
  }

  /** Every media record's id, deleted time and visibility. */
  mediaRecords(): MediaRecordSnapshot[] {
    const hasVisible = this.columns('media_items').includes('visible')
    const sql = hasVisible ? 'SELECT id, deleted_at, visible FROM media_items ORDER BY id' : 'SELECT id, deleted_at FROM media_items ORDER BY id'
    return this.rows<{ id: string; deleted_at: number | null; visible?: number }>(sql).map((row) => ({
      id: row.id,
      deletedAt: row.deleted_at,
      visible: hasVisible ? row.visible === 1 : true,
    }))
  }

  /** The records, the files in `<data>/media` (no `.tmp`, no `workflows`) and the names in `<data>/media/.tmp`. */
  storeSnapshot(): StoreSnapshot {
    return { records: this.mediaRecords(), files: mediaFilesIn(this.dataDir), temp: partialFilesIn(this.dataDir) }
  }

  close(): void {
    this.db.close()
  }
}

/** The final media files of a data folder, by name. */
export function mediaFilesIn(dataDir: string): string[] {
  const dir = join(dataDir, 'media')
  return existsSync(dir) ? readdirSync(dir).filter((name) => !NOT_MEDIA_FILES.has(name)).sort() : []
}

/** The partial and temporary files of a data folder, by name. */
export function partialFilesIn(dataDir: string): string[] {
  const dir = join(dataDir, 'media', '.tmp')
  return existsSync(dir) ? readdirSync(dir).sort() : []
}

/** Changes a stopped daemon's store offline (seeding a store an older release left, TSUP-SF-4). Refuses while a test
 *  daemon of this process runs on `dataDir`. */
export function editStoppedStore(dataDir: string, edit: (db: DatabaseSync) => void): void {
  if (isRunningOn(dataDir)) throw new Error(`editStoppedStore: a test daemon still runs on ${dataDir}; stop it first`)
  const db = new DatabaseSync(join(dataDir, 'turbollm.db'))
  try {
    edit(db)
  } finally {
    db.close()
  }
}
