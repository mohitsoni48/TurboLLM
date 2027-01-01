// The media tables, in the chat database so the reference index changes in the same database as the chat write that
// moves it (MGEN-C-108). Owned by the media module and created when it starts, apart from the chat store's migration
// ladder: a reference row names its message and goes with it (ON DELETE CASCADE), so a chat, message or routine-run
// delete drops the references in the same statement.
import { inTransaction, type SqlDb } from '../../chat/store/sqlite-adapter.js'

/** One step per schema version, appended only; a database at an older version gets the missing steps. A step is SQL,
 *  or a function for a step that must hold whatever columns the database already has. */
const SCHEMA_STEPS: readonly (string | ((db: SqlDb) => void))[] = [
  `CREATE TABLE IF NOT EXISTS generation_jobs (
     id          TEXT PRIMARY KEY,
     state       TEXT NOT NULL,
     credential  TEXT NOT NULL,
     request_key TEXT,
     record      TEXT NOT NULL,
     created_at  INTEGER NOT NULL
   );
   CREATE INDEX IF NOT EXISTS idx_generation_jobs_state ON generation_jobs(state);
   CREATE TABLE IF NOT EXISTS media_items (
     id          TEXT PRIMARY KEY,
     origin_kind TEXT NOT NULL,
     origin      TEXT NOT NULL,
     credential  TEXT NOT NULL,
     job_id      TEXT,
     mode        TEXT,
     resolved    TEXT,
     prompt      TEXT,
     workflow    TEXT,
     media_type  TEXT NOT NULL,
     bytes       INTEGER NOT NULL,
     width       INTEGER,
     height      INTEGER,
     duration_s  REAL,
     created_at  INTEGER NOT NULL,
     deleted_at  INTEGER,
     file_gone   INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX IF NOT EXISTS idx_media_items_listed ON media_items(deleted_at, created_at, id);
   CREATE INDEX IF NOT EXISTS idx_media_items_job ON media_items(job_id);
   CREATE TABLE IF NOT EXISTS media_refs (
     message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
     kind       TEXT NOT NULL,
     target_id  TEXT NOT NULL,
     PRIMARY KEY (message_id, kind, target_id)
   );
   CREATE INDEX IF NOT EXISTS idx_media_refs_target ON media_refs(kind, target_id);`,
  // A registration's request key (MGEN-C-055.5), and the forwarding device's own records (MGEN-C-107): its mirror of
  // each forwarded job, which of its items live on the media host, and the deletes still to be sent there.
  `ALTER TABLE media_items ADD COLUMN request_key TEXT;
   CREATE INDEX IF NOT EXISTS idx_media_items_request_key ON media_items(credential, request_key);
   CREATE TABLE IF NOT EXISTS forwarded_jobs (
     id             TEXT PRIMARY KEY,
     link_id        TEXT NOT NULL,
     record         TEXT NOT NULL,
     ended          INTEGER NOT NULL DEFAULT 0,
     cancel_pending INTEGER NOT NULL DEFAULT 0,
     created_at     INTEGER NOT NULL
   );
   CREATE TABLE IF NOT EXISTS forwarded_media (
     media_id TEXT PRIMARY KEY,
     link_id  TEXT NOT NULL
   );
   CREATE TABLE IF NOT EXISTS forwarded_deletes (
     media_id  TEXT PRIMARY KEY,
     link_id   TEXT NOT NULL,
     queued_at INTEGER NOT NULL
   );`,
  // Each stored file's SHA-256 (media-generation/gallery P2: a with-media export describes every file by it, and an
  // import checks the file against it). Null for items stored before; the gallery fills them in when it reads one.
  `ALTER TABLE media_items ADD COLUMN sha256 TEXT;`,
  // media-generation/nsfw-blur (MGNB-C-102): each item's verdict, `pending` until judged (every item stored before
  // reads pending), why it could not be judged, the classifier version and when. The index serves the judge worker's
  // newest pending item and the pending count.
  `ALTER TABLE media_items ADD COLUMN nsfw_verdict TEXT NOT NULL DEFAULT 'pending';
   ALTER TABLE media_items ADD COLUMN nsfw_reason TEXT;
   ALTER TABLE media_items ADD COLUMN nsfw_classifier_version TEXT;
   ALTER TABLE media_items ADD COLUMN nsfw_judged_at INTEGER;
   CREATE INDEX IF NOT EXISTS idx_media_items_nsfw ON media_items(nsfw_verdict, created_at, id);`,
  // media-generation/api (step 5, after nsfw-blur's step 4): the videos made through POST /v1/videos (MGAP-C-105, MGAP-C-106), by job ID, with the
  // caller that made them and when a delete was asked for (a delete the daemon stopped during is completed at boot).
  `CREATE TABLE IF NOT EXISTS api_videos (
     id          TEXT PRIMARY KEY,
     credential  TEXT NOT NULL,
     caller_kind TEXT NOT NULL,
     created_at  INTEGER NOT NULL,
     deleted_at  INTEGER,
     request     TEXT NOT NULL
   );
   CREATE INDEX IF NOT EXISTS idx_api_videos_listed ON api_videos(deleted_at, created_at, id);`,
  // media-store-integrity (MSTI-C-101, MSTI-C-102): a store writes its records not visible, moves the files into
  // place, then makes them visible; a record a stopped store left not visible is removed at the next start. Every
  // record written before was complete, so it is visible. A database whose version was taken back below this step
  // keeps its column, so the step adds it only when it is missing.
  (db) => {
    if (!hasColumn(db, 'media_items', 'visible')) db.exec('ALTER TABLE media_items ADD COLUMN visible INTEGER NOT NULL DEFAULT 1;')
  },
]

export function ensureMediaSchema(db: SqlDb): void {
  db.exec('CREATE TABLE IF NOT EXISTS media_schema (version INTEGER NOT NULL)')
  const row = db.prepare('SELECT version FROM media_schema').get() as { version: number } | undefined
  const current = row?.version ?? 0
  for (let step = current; step < SCHEMA_STEPS.length; step++) {
    inTransaction(db, () => {
      const change = SCHEMA_STEPS[step]
      if (typeof change === 'string') db.exec(change)
      else change(db)
      db.exec('DELETE FROM media_schema')
      db.prepare('INSERT INTO media_schema (version) VALUES (?)').run(step + 1)
    })
  }
}

function hasColumn(db: SqlDb, table: string, column: string): boolean {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((row) => row.name === column)
}
