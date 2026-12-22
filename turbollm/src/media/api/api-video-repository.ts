// The videos made through POST /v1/videos (MGAP-C-105, MGAP-C-106), in the chat database beside the parent's job
// records: which caller made each one, when, the size, seconds and model it asked for, and when it was deleted.
import type { SqlDb } from '../../chat/store/sqlite-adapter.js'

export interface ApiVideoRow {
  id: string
  credential: string
  callerKind: string
  createdAt: number
  deletedAt: number | null
  request: Record<string, unknown>
}

export class ApiVideoRepository {
  constructor(private readonly db: SqlDb) {}

  /** Records a video once; a repeat of its create (an Idempotency-Key) changes nothing. */
  add(row: Omit<ApiVideoRow, 'deletedAt'>): void {
    this.db
      .prepare('INSERT OR IGNORE INTO api_videos (id, credential, caller_kind, created_at, deleted_at, request) VALUES (?, ?, ?, ?, NULL, ?)')
      .run(row.id, row.credential, row.callerKind, row.createdAt, JSON.stringify(row.request))
  }

  get(id: string): ApiVideoRow | null {
    const row = this.db.prepare('SELECT * FROM api_videos WHERE id = ?').get(id)
    return row ? toRow(row) : null
  }

  /** Every video not deleted. */
  listed(): ApiVideoRow[] {
    return this.db.prepare('SELECT * FROM api_videos WHERE deleted_at IS NULL').all().map(toRow)
  }

  /** Every deleted video, for the boot step that finishes a delete the daemon stopped during. */
  deleted(): ApiVideoRow[] {
    return this.db.prepare('SELECT * FROM api_videos WHERE deleted_at IS NOT NULL').all().map(toRow)
  }

  /** Marks a video deleted; false when it already was. */
  markDeleted(id: string, at: number): boolean {
    return this.db.prepare('UPDATE api_videos SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(at, id).changes > 0
  }
}

function toRow(row: Record<string, unknown>): ApiVideoRow {
  return {
    id: String(row.id),
    credential: String(row.credential),
    callerKind: String(row.caller_kind),
    createdAt: Number(row.created_at),
    deletedAt: row.deleted_at === null || row.deleted_at === undefined ? null : Number(row.deleted_at),
    request: JSON.parse(String(row.request)) as Record<string, unknown>,
  }
}
