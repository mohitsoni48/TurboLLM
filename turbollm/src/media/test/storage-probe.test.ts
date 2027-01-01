// The shared read-only storage probe (test-support TSUP-C-030; seam plan section 4.4): flow:tsup-storage-probe-read-only,
// the record and store snapshots media-store-integrity reads (`mediaRecords()`, `storeSnapshot()`), and the offline
// seeding of a stopped daemon's data folder (`editStoppedStore`, TSUP-SF-4). Jobs run on the test backend; every read
// of a stored row goes through the probe, every answer through the contract client.
import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { textToImage } from './test-support/media-daemon'
import { editStoppedStore, StorageProbe } from './test-support/storage-probe'
import { mediaDir } from './test-support/store-fixture'
import { bootStoreWorld } from './test-support/store-world'

/** The fields a media item's row and its contract-client record both carry, under the same names. */
const SHARED_FIELDS = ['id', 'job_id', 'mode', 'media_type', 'bytes', 'width', 'height', 'created_at'] as const

function sharedFields(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(SHARED_FIELDS.map((field) => [field, record[field]]))
}

const READ_ONLY_REFUSAL = /readonly|read-only/i

test('TSUP-C-030.3 flow:tsup-storage-probe-read-only the probe reads the row the contract client reports, refuses UPDATE and INSERT as read-only, and the row stays unchanged', async (t) => {
  const w = await bootStoreWorld(t, 'TSUP-C-030.3')
  const { mediaIds } = await w.fixture.generate(w.events, textToImage('a probed fox'))
  const [mediaId] = mediaIds
  const answered = await w.daemon.client.mediaRead(mediaId)
  assert.equal(answered.status, 200, `the media read answered ${answered.status}`)

  const probe = StorageProbe.of(t, w.daemon)
  const row = probe.mediaItem(mediaId)
  assert.ok(row, `the probe finds no row for ${mediaId}`)
  assert.deepEqual(sharedFields(row), sharedFields(answered.body as unknown as Record<string, unknown>), 'step 1: the probe reads the row the client reports')

  assert.throws(() => probe.row('UPDATE media_items SET prompt = ? WHERE id = ?', 'rewritten', mediaId), READ_ONLY_REFUSAL, 'step 2: an UPDATE through the probe is refused as read-only')
  const insert = 'INSERT INTO media_items (id, origin_kind, origin, credential, media_type, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  assert.throws(() => probe.rows(insert, 'probe-insert', 'api', '{}', 'owner', 'image/png', 1, Date.now()), READ_ONLY_REFUSAL, 'step 2: an INSERT through the probe is refused as read-only')

  const reread = await w.daemon.client.mediaRead(mediaId)
  assert.deepEqual(reread.body, answered.body, 'step 3: the record the client reports is unchanged')
  assert.deepEqual(probe.rows('SELECT id FROM media_items WHERE id = ?', 'probe-insert'), [], 'the refused INSERT left no row')
})

test('TSUP-C-030.3 flow:tsup-storage-probe-read-only step 4: with a second job running a probe read succeeds, and the same probe sees what the daemon stores later', async (t) => {
  const w = await bootStoreWorld(t, 'TSUP-C-030.3 step 4')
  const first = await w.fixture.generate(w.events, textToImage('the first fox'))
  const probe = StorageProbe.of(t, w.daemon)
  w.backend.next({ holdBeforeStep: 1 })
  const submitted = await w.daemon.client.submit(textToImage('the held fox'))
  assert.equal(submitted.status < 300, true, `the second submission answered ${submitted.status}`)
  await w.backend.waitForAccepted(2)

  const whileRunning = probe.rows<{ id: string }>('SELECT id FROM media_items ORDER BY id').map((row) => row.id)
  assert.deepEqual(whileRunning, [...first.mediaIds].sort(), 'the read while the second job runs')

  w.backend.release(w.backend.accepted[1].job.id)
  await w.events.waitForEnd(submitted.body.id)
  const status = await w.daemon.client.status(submitted.body.id)
  assert.equal(status.body.state, 'done', `the second job ended ${status.body.state}`)
  const afterward = probe.rows<{ id: string }>('SELECT id FROM media_items ORDER BY id').map((row) => row.id)
  assert.deepEqual(afterward, [...first.mediaIds, ...status.body.media_ids].sort(), 'the item stored after the probe opened')
})

test('TSUP-C-030.2 StorageProbe.mediaRecords gives each record’s id, deleted time and visibility (media-store-integrity’s record snapshot)', async (t) => {
  const w = await bootStoreWorld(t, 'TSUP-C-030.2 mediaRecords')
  const kept = await w.barrier()
  const deleted = await w.barrier()
  const deletion = await w.daemon.client.deleteMedia(deleted)
  assert.equal(deletion.status < 300, true, `deleting ${deleted} answered ${deletion.status}`)

  const records = StorageProbe.of(t, w.daemon).mediaRecords()

  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id)
  assert.deepEqual(
    records.map((record) => ({ id: record.id, deleted: record.deletedAt !== null, visible: record.visible })).sort(byId),
    [
      { id: kept, deleted: false, visible: true },
      { id: deleted, deleted: true, visible: true },
    ].sort(byId),
  )
  assert.equal(records.find((record) => record.id === kept)?.deletedAt, null, 'a live record has no deleted time')
})

test('TSUP-C-030.2 StorageProbe.storeSnapshot gives the records, the media files (no .tmp, no workflows) and the names in media/.tmp', async (t) => {
  const w = await bootStoreWorld(t, 'TSUP-C-030.2 storeSnapshot')
  const item = await w.barrier()
  await w.daemon.stop()
  const media = mediaDir(w.daemon)
  mkdirSync(join(media, '.tmp'), { recursive: true })
  writeFileSync(join(media, '.tmp', 'left-behind.part'), 'partial')
  mkdirSync(join(media, 'workflows'), { recursive: true })
  const onDisk = readdirSync(media)
    .filter((name) => name !== '.tmp' && name !== 'workflows')
    .sort()
  assert.ok(onDisk.includes(item), `control: the item’s file ${item} is on disk`)

  const probe = StorageProbe.open(w.daemon.dataDir)
  t.after(() => probe.close())
  const snapshot = probe.storeSnapshot()

  assert.deepEqual(snapshot.records, probe.mediaRecords(), 'the snapshot’s records are mediaRecords()')
  assert.deepEqual([...snapshot.files].sort(), onDisk, 'the files under <data>/media, without .tmp and workflows')
  assert.deepEqual(snapshot.temp, ['left-behind.part'], 'the names in <data>/media/.tmp')
})

test('TSUP-C-030.2 editStoppedStore refuses while the folder’s daemon runs in this process, and edits the folder once it has stopped', async (t) => {
  const w = await bootStoreWorld(t, 'TSUP-C-030.2 editStoppedStore')
  const item = await w.barrier()
  let editsWhileRunning = 0
  assert.throws(() => editStoppedStore(w.daemon.dataDir, () => editsWhileRunning++), 'a running daemon’s folder is refused')
  assert.equal(editsWhileRunning, 0, 'the edit never ran against the running daemon’s store')

  await w.daemon.stop()
  editStoppedStore(w.daemon.dataDir, (db) => {
    db.prepare('UPDATE media_items SET prompt = ? WHERE id = ?').run('seeded offline', item)
  })

  const probe = StorageProbe.open(w.daemon.dataDir)
  t.after(() => probe.close())
  assert.equal(probe.mediaItem(item)?.prompt, 'seeded offline', 'the stopped folder holds the edit')
})
