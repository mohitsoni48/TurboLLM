// The harness's pre-feature store (checks.md, Harness), built in the TypeScript harness as SF-10 accepted: a daemon
// data folder whose media schema is at version 3 (steps 1 to 3, as the release before this feature leaves it), holding
// the items a method asks for with known created times, and their files. A daemon is booted on an empty folder to write
// the config and the schema, registers one template item per content through the parent's media register, and is
// stopped; the folder's database is then taken back to version 3 (any nsfw columns and index of a later step are
// dropped), each wanted item is copied from its template's row and file under a new ID and created time, and the
// templates are removed. The build under test then starts on that folder, so schema step 4 and the boot backlog run
// exactly as on an upgrade.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ConfigStore } from '../../../../config/config'
import { bootMediaDaemon } from '../../../test/test-support/media-daemon'
import type { MediaFile } from '../../../test/test-support/store-fixture'
import { TestBackend } from '../../../test/test-support/test-backend'
import { blurInConfig, registerItem } from './nsfw-daemon'

const PRE_FEATURE_VERSION = 3

export interface OldItem {
  /** Which template the item copies (a key of `contents`). */
  content: string
  createdAt: number
}

export interface PreFeatureStore {
  dataDir: string
  /** The items' IDs, in the order of `items`. */
  ids: string[]
}

export async function preFeatureStore(contents: Record<string, MediaFile>, items: OldItem[], opts: { blurOn?: boolean } = {}): Promise<PreFeatureStore> {
  const seeding = await bootMediaDaemon({ backends: { test: new TestBackend() } })
  const templates: Record<string, string> = {}
  try {
    for (const [content, file] of Object.entries(contents)) templates[content] = await registerItem(seeding, file)
  } finally {
    await seeding.stop()
  }
  const dataDir = seeding.dataDir
  const db = new DatabaseSync(join(dataDir, 'turbollm.db'))
  try {
    toPreFeatureSchema(db)
    const ids = items.map((item) => copyItem(db, dataDir, templates[item.content], item.createdAt))
    for (const template of Object.values(templates)) removeItem(db, dataDir, template)
    if (opts.blurOn) ConfigStore.load(join(dataDir, 'config.json')).update((c) => blurInConfig(c, true))
    return { dataDir, ids }
  } finally {
    db.close()
  }
}

function toPreFeatureSchema(db: DatabaseSync): void {
  const row = db.prepare('SELECT version FROM media_schema').get() as { version: number } | undefined
  assert.ok(row && row.version >= PRE_FEATURE_VERSION, `the seeding daemon left media schema ${JSON.stringify(row)}`)
  db.exec('DROP INDEX IF EXISTS idx_media_items_nsfw')
  for (const column of mediaColumns(db).filter((name) => name.startsWith('nsfw_'))) db.exec(`ALTER TABLE media_items DROP COLUMN ${column}`)
  db.prepare('UPDATE media_schema SET version = ?').run(PRE_FEATURE_VERSION)
}

function mediaColumns(db: DatabaseSync): string[] {
  return (db.prepare('PRAGMA table_info(media_items)').all() as { name: string }[]).map((column) => column.name)
}

function copyItem(db: DatabaseSync, dataDir: string, templateId: string, createdAt: number): string {
  assert.ok(templateId, 'no template item for this content')
  const id = randomUUID()
  const columns = mediaColumns(db)
  const selected = columns.map((name) => (name === 'id' || name === 'created_at' ? '?' : name)).join(', ')
  const replaced: (string | number)[] = columns.flatMap((name): (string | number)[] => (name === 'id' ? [id] : name === 'created_at' ? [createdAt] : []))
  db.prepare(`INSERT INTO media_items (${columns.join(', ')}) SELECT ${selected} FROM media_items WHERE id = ?`).run(...replaced, templateId)
  copyFileSync(join(dataDir, 'media', templateId), join(dataDir, 'media', id))
  return id
}

function removeItem(db: DatabaseSync, dataDir: string, id: string): void {
  db.prepare('DELETE FROM media_items WHERE id = ?').run(id)
  rmSync(join(dataDir, 'media', id))
}
