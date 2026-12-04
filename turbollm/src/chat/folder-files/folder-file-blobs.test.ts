import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { tmpDir } from '../../test-support/tmp'
import { IN_MEMORY_DATA_DIR } from '../db'
import { FolderFileBlobs } from './folder-file-blobs'

const HOUR_MS = 60 * 60_000

function freshStore(): { blobs: FolderFileBlobs; dataDir: string; folder: string } {
  const dataDir = tmpDir('folder-file-blobs')
  return { blobs: new FolderFileBlobs(dataDir), dataDir, folder: join(dataDir, 'folder-files') }
}

function makeOld(path: string): void {
  const twoHoursAgo = new Date(Date.now() - 2 * HOUR_MS)
  utimesSync(path, twoHoursAgo, twoHoursAgo)
}

test('write then read round-trips the bytes, creating the folder on first write', async () => {
  const { blobs, folder } = freshStore()
  const id = randomUUID()
  assert.equal(existsSync(folder), false)
  await blobs.write(id, 'md', new TextEncoder().encode('# hello'))
  assert.equal((await blobs.read(id, 'md'))?.toString('utf8'), '# hello')
  assert.deepEqual(readdirSync(folder), [`${id}.md`])
})

test('read of a missing file is null', async () => {
  const { blobs } = freshStore()
  assert.equal(await blobs.read(randomUUID(), 'md'), null)
})

test('remove of a missing file does not throw', async () => {
  const { blobs } = freshStore()
  await blobs.remove(randomUUID(), 'md')
})

test('remove deletes a written file', async () => {
  const { blobs } = freshStore()
  const id = randomUUID()
  await blobs.write(id, 'txt', new Uint8Array([0x61]))
  await blobs.remove(id, 'txt')
  assert.equal(await blobs.read(id, 'txt'), null)
})

test('write refuses an id that is not a UUID or an extension off the allow-list, creating nothing', async () => {
  const { blobs, dataDir, folder } = freshStore()
  await assert.rejects(blobs.write('../x', 'md', new Uint8Array([1])))
  await assert.rejects(blobs.write(randomUUID(), 'exe', new Uint8Array([1])))
  await assert.rejects(blobs.write(randomUUID(), '../md', new Uint8Array([1])))
  assert.equal(existsSync(folder), false)
  assert.deepEqual(readdirSync(dataDir), [])
})

test('read and remove with a bad id touch nothing', async () => {
  const { blobs } = freshStore()
  assert.equal(await blobs.read('../x', 'md'), null)
  await blobs.remove('../x', 'md')
})

test('an in-memory data dir disables the store and write rejects', async () => {
  const blobs = new FolderFileBlobs(IN_MEMORY_DATA_DIR)
  assert.equal(blobs.enabled, false)
  await assert.rejects(blobs.write(randomUUID(), 'md', new Uint8Array([1])))
  assert.equal(await blobs.read(randomUUID(), 'md'), null)
  assert.equal(await blobs.sweepOrphans(new Set(), 0), 0)
})

test('a real data dir enables the store', () => {
  assert.equal(freshStore().blobs.enabled, true)
})

test('sweepOrphans deletes old unknown files and stale temp files, keeps known and fresh ones', async () => {
  const { blobs, folder } = freshStore()
  const [known, oldUnknown, freshUnknown] = [randomUUID(), randomUUID(), randomUUID()]
  for (const id of [known, oldUnknown, freshUnknown]) await blobs.write(id, 'md', new Uint8Array([0x61]))
  const staleTemp = join(folder, `${randomUUID()}.md.${randomUUID()}.tmp`)
  writeFileSync(staleTemp, 'half')
  for (const path of [join(folder, `${known}.md`), join(folder, `${oldUnknown}.md`), staleTemp]) makeOld(path)

  const deleted = await blobs.sweepOrphans(new Set([`${known}.md`]), HOUR_MS)

  assert.equal(deleted, 2)
  assert.deepEqual(readdirSync(folder).sort(), [`${known}.md`, `${freshUnknown}.md`].sort())
})

test('sweepOrphans of a folder never written is 0', async () => {
  assert.equal(await freshStore().blobs.sweepOrphans(new Set(), 0), 0)
})
