// Job records in the chat database (MGEN-C-102, MGEN-C-109): one row per job, the whole record as JSON beside the
// columns the queue looks jobs up by. A record outlives its job, so its request key stays taken (MGEN-C-012).
import type { SqlDb } from '../../chat/store/sqlite-adapter.js'
import type { JobRecord } from './job-record'

export class JobRepository {
  constructor(private readonly db: SqlDb) {}

  save(record: JobRecord): void {
    this.db
      .prepare(
        `INSERT INTO generation_jobs (id, state, credential, request_key, record, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET state = excluded.state, record = excluded.record`,
      )
      .run(record.id, record.state, record.credential, record.request_key, JSON.stringify(record), record.timestamps.queued ?? 0)
  }

  get(id: string): JobRecord | null {
    const row = this.db.prepare('SELECT record FROM generation_jobs WHERE id = ?').get(id)
    return row ? (JSON.parse(String(row.record)) as JobRecord) : null
  }

  /** Jobs that had not ended when the daemon last stopped. */
  unfinished(): JobRecord[] {
    return this.db
      .prepare(`SELECT record FROM generation_jobs WHERE state NOT IN ('done', 'failed', 'cancelled', 'interrupted') ORDER BY created_at`)
      .all()
      .map((row) => JSON.parse(String(row.record)) as JobRecord)
  }

  /** Every request key in use, with its credential and job. */
  requestKeys(): { id: string; credential: string; requestKey: string }[] {
    return this.db
      .prepare('SELECT id, credential, request_key FROM generation_jobs WHERE request_key IS NOT NULL')
      .all()
      .map((row) => ({ id: String(row.id), credential: String(row.credential), requestKey: String(row.request_key) }))
  }
}
