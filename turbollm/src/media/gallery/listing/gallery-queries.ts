// The gallery's reads of the chat database (MGGL-C-101): which chat messages reference each item, with their chat's
// title and updated time (P1, the reference index joined to the chats), and the chats holding a listed item for the
// chat filter (SF-15). Read only; the reference index is the parent's (media-repository.ts).
import type { SqlDb } from '../../../chat/store/sqlite-adapter.js'

export interface ItemReference {
  mediaId: string
  messageId: string
  conversationId: string
  title: string
  /** ISO 8601. */
  updatedAt: string
  active: boolean
}

/** SQLite's own bound on the parameters of one statement is 999 on old builds. */
const IDS_PER_QUERY = 500

export class GalleryQueries {
  constructor(private readonly db: SqlDb) {}

  /** Every message referencing each of `mediaIds`, with its chat. */
  referencesOf(mediaIds: readonly string[]): Map<string, ItemReference[]> {
    const found = new Map<string, ItemReference[]>()
    for (let at = 0; at < mediaIds.length; at += IDS_PER_QUERY) {
      const ids = mediaIds.slice(at, at + IDS_PER_QUERY)
      const sql = `SELECT r.target_id AS media_id, m.id AS message_id, m.conv_id, m.is_active, c.title, c.updated_at
                   FROM media_refs r JOIN messages m ON m.id = r.message_id JOIN conversations c ON c.id = m.conv_id
                   WHERE r.kind = 'media' AND r.target_id IN (${ids.map(() => '?').join(', ')})`
      for (const row of this.db.prepare(sql).all(...ids)) {
        const reference = toReference(row)
        const list = found.get(reference.mediaId) ?? []
        list.push(reference)
        found.set(reference.mediaId, list)
      }
    }
    return found
  }

  /** Chats with at least one listed item, most recently updated first (SF-15). */
  chatsWithItems(): { id: string; title: string }[] {
    const sql = `SELECT c.id, c.title, MAX(c.updated_at) AS updated_at FROM conversations c
                 JOIN messages m ON m.conv_id = c.id
                 JOIN media_refs r ON r.message_id = m.id AND r.kind = 'media'
                 JOIN media_items i ON i.id = r.target_id AND i.deleted_at IS NULL
                 GROUP BY c.id ORDER BY updated_at DESC, c.id DESC`
    return this.db.prepare(sql).all().map((row) => ({ id: String(row.id), title: String(row.title) }))
  }

  /** The media items each message of `messageIds` references, oldest first. */
  itemsOfMessages(messageIds: readonly string[]): Map<string, string[]> {
    const found = new Map<string, string[]>()
    for (let at = 0; at < messageIds.length; at += IDS_PER_QUERY) {
      const ids = messageIds.slice(at, at + IDS_PER_QUERY)
      const sql = `SELECT r.message_id, r.target_id FROM media_refs r JOIN media_items i ON i.id = r.target_id
                   WHERE r.kind = 'media' AND r.message_id IN (${ids.map(() => '?').join(', ')}) ORDER BY i.created_at ASC, i.id ASC`
      for (const row of this.db.prepare(sql).all(...ids)) {
        const list = found.get(String(row.message_id)) ?? []
        list.push(String(row.target_id))
        found.set(String(row.message_id), list)
      }
    }
    return found
  }
}

function toReference(row: Record<string, unknown>): ItemReference {
  return {
    mediaId: String(row.media_id),
    messageId: String(row.message_id),
    conversationId: String(row.conv_id),
    title: String(row.title),
    updatedAt: String(row.updated_at),
    active: Number(row.is_active) === 1,
  }
}
