// The import journal (MGGL-C-043.2): an import in progress and the media items it has registered, in the chat
// database beside the media tables, so a stop partway is undone at the next start: every item it registered is
// deleted and its temporary files go. The chat itself is written last, in the same transaction that closes the
// journal entry, so a stopped import never leaves a chat.
import { inTransaction, type SqlDb } from '../../../chat/store/sqlite-adapter.js'

const SCHEMA_STEPS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS gallery_imports (
     id         TEXT PRIMARY KEY,
     started_at INTEGER NOT NULL
   );
   CREATE TABLE IF NOT EXISTS gallery_import_items (
     import_id TEXT NOT NULL,
     media_id  TEXT NOT NULL,
     PRIMARY KEY (import_id, media_id)
   );`,
]

export function ensureGallerySchema(db: SqlDb): void {
  db.exec('CREATE TABLE IF NOT EXISTS gallery_schema (version INTEGER NOT NULL)')
  const row = db.prepare('SELECT version FROM gallery_schema').get() as { version: number } | undefined
  for (let step = row?.version ?? 0; step < SCHEMA_STEPS.length; step++) {
    inTransaction(db, () => {
      db.exec(SCHEMA_STEPS[step])
      db.exec('DELETE FROM gallery_schema')
      db.prepare('INSERT INTO gallery_schema (version) VALUES (?)').run(step + 1)
    })
  }
}

export class ImportJournal {
  constructor(private readonly db: SqlDb) {}

  begin(importId: string, at: number): void {
    this.db.prepare('INSERT INTO gallery_imports (id, started_at) VALUES (?, ?)').run(importId, at)
  }

  registered(importId: string, mediaId: string): void {
    this.db.prepare('INSERT OR IGNORE INTO gallery_import_items (import_id, media_id) VALUES (?, ?)').run(importId, mediaId)
  }

  /** Closes the entry; call inside the transaction that writes the chat, or after undoing the import. */
  end(importId: string): void {
    this.db.prepare('DELETE FROM gallery_import_items WHERE import_id = ?').run(importId)
    this.db.prepare('DELETE FROM gallery_imports WHERE id = ?').run(importId)
  }

  /** Every unfinished import and the items it registered (boot recovery). */
  unfinished(): { importId: string; mediaIds: string[] }[] {
    return this.db
      .prepare('SELECT id FROM gallery_imports')
      .all()
      .map((row) => {
        const importId = String(row.id)
        const mediaIds = this.db.prepare('SELECT media_id FROM gallery_import_items WHERE import_id = ?').all(importId).map((item) => String(item.media_id))
        return { importId, mediaIds }
      })
  }
}
