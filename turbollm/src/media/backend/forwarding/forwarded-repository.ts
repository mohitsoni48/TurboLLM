// The forwarding device's own records (MGEN-C-061, MGEN-C-107), in the chat database beside the media tables: the
// mirror of each forwarded job (kept across a restart, so the job is read again from the media host and never marked
// interrupted), a cancel still to be delivered, which local items live on the host, and the deletes still to send.
import type { SqlDb } from '../../../chat/store/sqlite-adapter.js'
import type { JobState } from '../../domain/job-state'

/** A forwarded job as this device knows it. Its ID is the media host's job ID. */
export interface ForwardedRecord {
  id: string
  linkId: string
  /** The identity of the credential that submitted it on this device. */
  credential: string
  /** What it was made for on this device (a chat message here, or an API request). */
  origin: Record<string, unknown>
  mode: string
  requestKey: string
  state: JobState
  mediaIds: string[]
  category: string | null
  reason: string | null
  timestamps: Partial<Record<JobState, number>>
}

export class ForwardedRepository {
  constructor(private readonly db: SqlDb) {}

  save(record: ForwardedRecord, ended: boolean): void {
    this.db
      .prepare(
        `INSERT INTO forwarded_jobs (id, link_id, record, ended, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET record = excluded.record, ended = excluded.ended`,
      )
      .run(record.id, record.linkId, JSON.stringify(record), ended ? 1 : 0, record.timestamps.queued ?? 0)
  }

  get(id: string): ForwardedRecord | null {
    const row = this.db.prepare('SELECT record FROM forwarded_jobs WHERE id = ?').get(id)
    return row ? (JSON.parse(String(row.record)) as ForwardedRecord) : null
  }

  /** Jobs not ended when this device last knew them, oldest first. */
  unfinished(): ForwardedRecord[] {
    return this.db
      .prepare('SELECT record FROM forwarded_jobs WHERE ended = 0 ORDER BY created_at, id')
      .all()
      .map((row) => JSON.parse(String(row.record)) as ForwardedRecord)
  }

  setCancelPending(id: string, pending: boolean): void {
    this.db.prepare('UPDATE forwarded_jobs SET cancel_pending = ? WHERE id = ?').run(pending ? 1 : 0, id)
  }

  pendingCancels(linkId: string): string[] {
    return this.db
      .prepare('SELECT id FROM forwarded_jobs WHERE cancel_pending = 1 AND ended = 0 AND link_id = ?')
      .all(linkId)
      .map((row) => String(row.id))
  }

  markOnHost(mediaId: string, linkId: string): void {
    this.db.prepare('INSERT OR IGNORE INTO forwarded_media (media_id, link_id) VALUES (?, ?)').run(mediaId, linkId)
  }

  /** The items this device recorded as living on link `linkId`'s host. */
  itemsOn(linkId: string): string[] {
    return this.db
      .prepare('SELECT media_id FROM forwarded_media WHERE link_id = ?')
      .all(linkId)
      .map((row) => String(row.media_id))
  }

  /** The link whose host stores the item, or null for an item stored on this device. */
  hostLinkOf(mediaId: string): string | null {
    const row = this.db.prepare('SELECT link_id FROM forwarded_media WHERE media_id = ?').get(mediaId)
    return row ? String(row.link_id) : null
  }

  queueDelete(mediaId: string, linkId: string, at: number): void {
    this.db.prepare('INSERT OR IGNORE INTO forwarded_deletes (media_id, link_id, queued_at) VALUES (?, ?, ?)').run(mediaId, linkId, at)
  }

  /** The deletes still to send to link `linkId`'s host, in the order they were queued: by insertion, as deletes made
   *  within one clock millisecond share their time (error surfacing ERRS-C-006.8). */
  queuedDeletes(linkId: string): string[] {
    return this.db
      .prepare('SELECT media_id FROM forwarded_deletes WHERE link_id = ? ORDER BY rowid')
      .all(linkId)
      .map((row) => String(row.media_id))
  }

  deleteSent(mediaId: string): void {
    this.db.prepare('DELETE FROM forwarded_deletes WHERE media_id = ?').run(mediaId)
  }
}
