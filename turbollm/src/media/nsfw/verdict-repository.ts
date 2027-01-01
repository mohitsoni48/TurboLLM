// The verdict columns of the media store (MGNB-C-101, MGNB-C-102; plan section 4): the newest pending item judging is
// wanted for, how many are left, and the one final write. A write only ever moves `pending` to a final verdict of an
// item that is not deleted, so a verdict is written once and never changes, and a deleted item is never written.
import type { SqlDb, SqlValue } from '../../chat/store/sqlite-adapter.js'
import type { JudgedVerdict } from './domain/verdict'

/** Which pending items judging is wanted for: all of them, or only those of the given credential identities. */
export type WantedItems = { kind: 'all' } | { kind: 'of'; identities: readonly string[] }

export interface PendingItem {
  id: string
  credential: string
  mediaType: string
}

/** Pending, not deleted, and visible: a record a store is still placing has no file in place to judge yet. */
const PENDING_LIVE = `nsfw_verdict = 'pending' AND deleted_at IS NULL AND visible = 1`

export class VerdictRepository {
  constructor(private readonly db: SqlDb) {}

  /** The newest pending, not deleted item judging is wanted for (created time, then ID, descending). */
  newestPending(wanted: WantedItems): PendingItem | null {
    const filter = identityFilter(wanted)
    if (!filter) return null
    const row = this.db
      .prepare(`SELECT id, credential, media_type FROM media_items WHERE ${PENDING_LIVE}${filter.sql} ORDER BY created_at DESC, id DESC LIMIT 1`)
      .get(...filter.params)
    return row ? { id: String(row.id), credential: String(row.credential), mediaType: String(row.media_type) } : null
  }

  /** How many pending, not deleted items judging is wanted for. */
  pendingCount(wanted: WantedItems): number {
    const filter = identityFilter(wanted)
    if (!filter) return 0
    const row = this.db.prepare(`SELECT COUNT(*) AS left FROM media_items WHERE ${PENDING_LIVE}${filter.sql}`).get(...filter.params)
    return Number(row?.left ?? 0)
  }

  /** Writes the final verdict of a pending, not deleted item; false when it was not (already judged, or deleted). */
  writeFinal(id: string, judged: JudgedVerdict): boolean {
    const sql = `UPDATE media_items SET nsfw_verdict = ?, nsfw_reason = ?, nsfw_classifier_version = ?, nsfw_judged_at = ? WHERE id = ? AND ${PENDING_LIVE}`
    return this.db.prepare(sql).run(judged.verdict, judged.reason, judged.classifierVersion, judged.judgedAt, id).changes > 0
  }
}

function identityFilter(wanted: WantedItems): { sql: string; params: SqlValue[] } | null {
  if (wanted.kind === 'all') return { sql: '', params: [] }
  if (wanted.identities.length === 0) return null
  return { sql: ` AND credential IN (${wanted.identities.map(() => '?').join(', ')})`, params: [...wanted.identities] }
}
