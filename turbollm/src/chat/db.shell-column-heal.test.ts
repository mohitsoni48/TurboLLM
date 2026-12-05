// ADR-491, G-6: agent_runs.shell exists however the data dir reached the latest version. When two branches append a
// migration step at the same number, a data dir that ran the other branch's step is already at that version and never
// runs this one, so without the heal every Code-session list query (it selects `shell`) fails.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { ConversationStore, ensureLateColumns } from './db'
import { MIGRATIONS, runMigrations } from './db-migrations'
import { openSqlDb, type SqlDb } from './store/sqlite-adapter'
import { tmpDir } from '../test-support/tmp'

const hasShellColumn = (db: SqlDb) =>
  (db.prepare('PRAGMA table_info(agent_runs)').all() as Array<{ name: string }>).some((c) => c.name === 'shell')
const userVersion = (db: SqlDb) => (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version

/** A data dir at the latest version number whose last step was another branch's, so the shell step never ran. */
function dataDirThatSkippedTheShellStep(): string {
  const dir = tmpDir('tllm-shell-heal-')
  const db = openSqlDb(join(dir, 'turbollm.db'))
  runMigrations(db, MIGRATIONS.length - 1)
  db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`)
  assert.equal(hasShellColumn(db), false, 'the simulated collision leaves the column out')
  db.close()
  return dir
}

test('opening a data dir that skipped the shell step adds the column and leaves user_version alone', () => {
  const dir = dataDirThatSkippedTheShellStep()
  const store = new ConversationStore(dir)
  try {
    assert.equal(hasShellColumn(store.handle), true)
    assert.equal(userVersion(store.handle), MIGRATIONS.length)
    const conv = store.createConversation({ kind: 'agent' })
    const run = store.createAgentRun({ convId: conv.id, title: 't', allowedTools: [], shell: 'wsl:Arch' })
    assert.deepEqual(store.listAgentRuns().map((r) => [r.id, r.shell]), [[run.id, 'wsl:Arch']])
  } finally {
    store.close()
  }
})

test('opening the healed data dir again changes nothing and does not throw', () => {
  const dir = dataDirThatSkippedTheShellStep()
  new ConversationStore(dir).close()
  const store = new ConversationStore(dir)
  try {
    assert.equal(hasShellColumn(store.handle), true)
    assert.equal(userVersion(store.handle), MIGRATIONS.length)
  } finally {
    store.close()
  }
})

test('ensureLateColumns is a no-op on a database that already has the column', () => {
  const db = openSqlDb(join(tmpDir('tllm-shell-heal-'), 'turbollm.db'))
  try {
    runMigrations(db)
    ensureLateColumns(db)
    assert.equal(hasShellColumn(db), true)
    assert.equal(userVersion(db), MIGRATIONS.length)
  } finally {
    db.close()
  }
})
