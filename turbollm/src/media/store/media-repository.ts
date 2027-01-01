// Media item records and the reference index (MGEN-C-050.3, MGEN-C-053, MGEN-C-056, MGEN-C-058, MGEN-C-108): the
// rows, the paged listing by created time and ID, and the references from chat messages to items and jobs. A chat
// item is listed while any message references it; an item of another origin while it is not deleted. A record a store
// has written but not yet made visible (MSTI-C-101) is not read, listed, counted or deleted by anything but the store
// that wrote it, and it keeps its file from the orphan sweep.
import type { ItemView } from '../domain/access'
import type { SqlDb, SqlValue } from '../../chat/store/sqlite-adapter.js'
import { type StoredVerdict, verdictFromFields } from '../nsfw/domain/verdict'

export interface MediaItem {
  id: string
  origin: Record<string, unknown>
  credential: string
  jobId: string | null
  mode: string | null
  resolved: Record<string, unknown> | null
  prompt: string | null
  workflow: { name: string; version: string } | null
  mediaType: string
  bytes: number
  width: number | null
  height: number | null
  durationS: number | null
  createdAt: number
  deletedAt: number | null
  /** SHA-256 of the stored file, hex; null for an item stored before hashes were recorded or kept on another machine. */
  sha256?: string | null
  /** Its NSFW verdict (media-generation/nsfw-blur MGNB-C-102); `pending` until judged. */
  verdict: StoredVerdict
}

export interface ListQuery {
  type?: 'image' | 'video'
  originKind?: string
  chat?: string
  /** Only the items a narrowed credential reaches (MGEN-C-071). */
  view?: ItemView
  after?: { createdAt: number; id: string }
  limit: number
}

export type RefKind = 'media' | 'job'

/** An item still counts while it is not deleted and, when it came from a chat, while a message references it. */
const LIVE = `i.visible = 1 AND i.deleted_at IS NULL AND (i.origin_kind <> 'chat' OR EXISTS (SELECT 1 FROM media_refs r WHERE r.kind = 'media' AND r.target_id = i.id))`

/** Whether a chat shows the item: it came from a chat, or a message references it. */
const IN_CHAT = `(i.origin_kind = 'chat' OR EXISTS (SELECT 1 FROM media_refs r WHERE r.kind = 'media' AND r.target_id = i.id))`

/** The SQL narrowing a listing to `view`, and its parameters. */
function viewFilter(view: ItemView | undefined): { sql: string | null; params: SqlValue[] } {
  if (!view) return { sql: null, params: [] }
  return { sql: view.orChatItems ? `(i.credential = ? OR ${IN_CHAT})` : 'i.credential = ?', params: [view.identity] }
}

type Row = Record<string, unknown>

const VISIBLE = 1
const STORING = 0

export class MediaRepository {
  constructor(private readonly db: SqlDb) {}

  /** Records an item that is visible at once (another machine stores its file). */
  insert(item: MediaItem, requestKey: string | null = null): void {
    this.write(item, requestKey, VISIBLE)
  }

  /** Records an item a store is placing: not visible until `makeVisible` (MSTI-C-101). */
  insertStoring(item: MediaItem, requestKey: string | null): void {
    this.write(item, requestKey, STORING)
  }

  /** Makes the records of a completed store visible, in one statement. */
  makeVisible(ids: readonly string[]): void {
    this.db.prepare(`UPDATE media_items SET visible = ${VISIBLE} WHERE visible = ${STORING} AND id IN (${placeholders(ids)})`).run(...ids)
  }

  /** Removes the records of a store that did not complete; a visible record is never removed. */
  removeStoring(ids: readonly string[]): void {
    this.db.prepare(`DELETE FROM media_items WHERE visible = ${STORING} AND id IN (${placeholders(ids)})`).run(...ids)
  }

  /** IDs of every record a store left not visible (a store the daemon stopped during). */
  storingIds(): string[] {
    return this.db
      .prepare(`SELECT id FROM media_items WHERE visible = ${STORING}`)
      .all()
      .map((row) => String(row.id))
  }

  /** The visible item a registration with this request key from this credential already made, deleted or not; a
   *  store still placing one does not count (MSTI-SF-9). */
  byRequestKey(credential: string, requestKey: string): MediaItem | null {
    const row = this.db.prepare(`SELECT * FROM media_items WHERE credential = ? AND request_key = ? AND visible = ${VISIBLE}`).get(credential, requestKey)
    return row ? toItem(row) : null
  }

  /** The visible item `id`, deleted or not. */
  get(id: string): MediaItem | null {
    const row = this.db.prepare(`SELECT * FROM media_items WHERE id = ? AND visible = ${VISIBLE}`).get(id)
    return row ? toItem(row) : null
  }

  /** Whether the item is listed (not deleted, and referenced when it came from a chat). */
  isLive(id: string): boolean {
    return this.db.prepare(`SELECT 1 FROM media_items i WHERE i.id = ? AND ${LIVE}`).get(id) !== undefined
  }

  /** Whether a chat shows the item, deleted or not. */
  isInChat(id: string): boolean {
    return this.db.prepare(`SELECT 1 FROM media_items i WHERE i.id = ? AND ${IN_CHAT}`).get(id) !== undefined
  }

  /** Marks the item deleted; false when it already was. */
  markDeleted(id: string, at: number): boolean {
    return this.db.prepare('UPDATE media_items SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(at, id).changes > 0
  }

  /** Chat items no message references any more and not yet marked deleted. */
  unreferencedChatItems(): MediaItem[] {
    return this.db
      .prepare(
        `SELECT * FROM media_items i WHERE i.visible = ${VISIBLE} AND i.deleted_at IS NULL AND i.origin_kind = 'chat'
           AND NOT EXISTS (SELECT 1 FROM media_refs r WHERE r.kind = 'media' AND r.target_id = i.id)`,
      )
      .all()
      .map(toItem)
  }

  list(query: ListQuery): MediaItem[] {
    const where = [LIVE]
    const params: SqlValue[] = []
    if (query.type) {
      where.push('i.media_type LIKE ?')
      params.push(`${query.type}/%`)
    }
    if (query.originKind) {
      where.push('i.origin_kind = ?')
      params.push(query.originKind)
    }
    const view = viewFilter(query.view)
    if (view.sql) {
      where.push(view.sql)
      params.push(...view.params)
    }
    if (query.chat) {
      where.push(`EXISTS (SELECT 1 FROM media_refs r JOIN messages m ON m.id = r.message_id WHERE r.kind = 'media' AND r.target_id = i.id AND m.conv_id = ?)`)
      params.push(query.chat)
    }
    if (query.after) {
      where.push('(i.created_at < ? OR (i.created_at = ? AND i.id < ?))')
      params.push(query.after.createdAt, query.after.createdAt, query.after.id)
    }
    params.push(query.limit)
    const sql = `SELECT * FROM media_items i WHERE ${where.join(' AND ')} ORDER BY i.created_at DESC, i.id DESC LIMIT ?`
    return this.db.prepare(sql).all(...params).map(toItem)
  }

  /** Count and byte sum of listed items, split by image and video (MGEN-C-058). */
  summary(view?: ItemView): { kind: string; count: number; bytes: number }[] {
    const { sql: narrowed, params } = viewFilter(view)
    const filter = narrowed ? `AND ${narrowed}` : ''
    const sql = `SELECT CASE WHEN i.media_type LIKE 'video/%' THEN 'video' ELSE 'image' END AS kind, COUNT(*) AS count, COALESCE(SUM(i.bytes), 0) AS bytes
                 FROM media_items i WHERE ${LIVE} ${filter} GROUP BY kind`
    return this.db.prepare(sql).all(...params) as { kind: string; count: number; bytes: number }[]
  }

  /** Items marked deleted before `before` whose file is still on disk (the orphan sweep's list). */
  deletedWithFiles(before: number): string[] {
    return this.db
      .prepare('SELECT id FROM media_items WHERE deleted_at IS NOT NULL AND deleted_at <= ? AND file_gone = 0')
      .all(before)
      .map((row) => String(row.id))
  }

  /** Records the SHA-256 of an item stored before hashes were recorded. */
  setSha256(id: string, sha256: string): void {
    this.db.prepare('UPDATE media_items SET sha256 = ? WHERE id = ? AND sha256 IS NULL').run(sha256, id)
  }

  markFileGone(id: string): void {
    this.db.prepare('UPDATE media_items SET file_gone = 1 WHERE id = ?').run(id)
  }

  /** Every item ID with a record, deleted or not (the sweep keeps their files until it removes them itself). */
  knownIds(ids: readonly string[]): Set<string> {
    const known = new Set<string>()
    const lookup = this.db.prepare('SELECT 1 FROM media_items WHERE id = ?')
    for (const id of ids) if (lookup.get(id) !== undefined) known.add(id)
    return known
  }

  addRef(messageId: string, kind: RefKind, targetId: string): void {
    this.db.prepare('INSERT OR IGNORE INTO media_refs (message_id, kind, target_id) VALUES (?, ?, ?)').run(messageId, kind, targetId)
  }

  /** The references of message `from`, copied to message `to` (a fork or an edit-style copy). */
  copyRefs(from: string, to: string): void {
    this.db.prepare('INSERT OR IGNORE INTO media_refs (message_id, kind, target_id) SELECT ?, kind, target_id FROM media_refs WHERE message_id = ?').run(to, from)
  }

  /** Every message referencing job `jobId` now references each of `mediaIds` too (a job's media follow its job). */
  refsFollowJob(jobId: string, mediaIds: readonly string[]): void {
    const copy = this.db.prepare(`INSERT OR IGNORE INTO media_refs (message_id, kind, target_id) SELECT message_id, 'media', ? FROM media_refs WHERE kind = 'job' AND target_id = ?`)
    for (const id of mediaIds) copy.run(id, jobId)
  }

  isReferenced(kind: RefKind, targetId: string): boolean {
    return this.db.prepare('SELECT 1 FROM media_refs WHERE kind = ? AND target_id = ?').get(kind, targetId) !== undefined
  }

  messageExists(messageId: string, conversationId: string): boolean {
    return this.db.prepare('SELECT 1 FROM messages WHERE id = ? AND conv_id = ?').get(messageId, conversationId) !== undefined
  }

  /** Whether a message of `conversationId` references media item `mediaId` (generated there, or copied in by a fork). */
  chatReferencesMedia(conversationId: string, mediaId: string): boolean {
    const row = this.db
      .prepare(`SELECT 1 FROM media_refs r JOIN messages m ON m.id = r.message_id WHERE r.kind = 'media' AND r.target_id = ? AND m.conv_id = ?`)
      .get(mediaId, conversationId)
    return row !== undefined
  }

  private write(item: MediaItem, requestKey: string | null, visible: typeof VISIBLE | typeof STORING): void {
    this.db
      .prepare(
        `INSERT INTO media_items (id, origin_kind, origin, credential, job_id, mode, resolved, prompt, workflow, media_type, bytes, width, height, duration_s, created_at, request_key, sha256,
                                  nsfw_verdict, nsfw_reason, nsfw_classifier_version, nsfw_judged_at, visible)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        item.id,
        String(item.origin.kind),
        JSON.stringify(item.origin),
        item.credential,
        item.jobId,
        item.mode,
        json(item.resolved),
        item.prompt,
        json(item.workflow),
        item.mediaType,
        item.bytes,
        item.width,
        item.height,
        item.durationS,
        item.createdAt,
        requestKey,
        item.sha256 ?? null,
        item.verdict.verdict,
        item.verdict.reason,
        item.verdict.classifierVersion,
        item.verdict.judgedAt,
        visible,
      )
  }
}

function placeholders(ids: readonly string[]): string {
  return ids.map(() => '?').join(', ')
}

function json(value: unknown): string | null {
  return value === null || value === undefined ? null : JSON.stringify(value)
}

function parsed<T>(value: unknown): T | null {
  return typeof value === 'string' ? (JSON.parse(value) as T) : null
}

function toItem(row: Row): MediaItem {
  return {
    id: String(row.id),
    origin: parsed<Record<string, unknown>>(row.origin) ?? {},
    credential: String(row.credential),
    jobId: (row.job_id as string | null) ?? null,
    mode: (row.mode as string | null) ?? null,
    resolved: parsed(row.resolved),
    prompt: (row.prompt as string | null) ?? null,
    workflow: parsed(row.workflow),
    mediaType: String(row.media_type),
    bytes: Number(row.bytes),
    width: row.width === null ? null : Number(row.width),
    height: row.height === null ? null : Number(row.height),
    durationS: row.duration_s === null ? null : Number(row.duration_s),
    createdAt: Number(row.created_at),
    deletedAt: row.deleted_at === null ? null : Number(row.deleted_at),
    sha256: typeof row.sha256 === 'string' ? row.sha256 : null,
    verdict: verdictFromFields(row),
  }
}
