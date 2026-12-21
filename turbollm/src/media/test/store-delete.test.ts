// flow:mgen-media-delete (checks.md): a single media item can be deleted; it leaves every listing, its file goes after
// the orphan grace period, and a read of its ID answers deleted with the record's remaining details.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MediaRecord } from './test-support/contract-client'
import { textToImage } from './test-support/media-daemon'
import { fixtureFile, runOrphanSweep, storedFileHash, storedFiles } from './test-support/store-fixture'
import { bootStoreWorld, HOUR_MS, type StoreWorld } from './test-support/store-world'
import { specStrings } from './test-support/vectors'

const PROMPT = 'a lighthouse at dusk'

/** One image item from a job whose origin is a chat message (a question, as references.ts chatOrigin), and a second
 *  item registered under that message. */
async function chatItems(w: StoreWorld): Promise<{ item: MediaRecord; other: MediaRecord }> {
  const chat = await w.fixture.chat('pictures')
  const reply = { conversation: chat, message: w.fixture.question(chat, 'a picture') }
  const job = await w.fixture.generate(w.events, textToImage(PROMPT, { origin: { kind: 'chat', ...reply } }))
  const item = await w.read(job.mediaIds[0])
  const other = await w.fixture.registerUnder(reply, fixtureFile('output-second.png'))
  w.catalogue.add(item, [chat])
  w.catalogue.add(other, [chat])
  return { item, other }
}

test('MGEN-C-054.1 after deleting an item listings omit it and a read answers deleted with its prompt and mode', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-054.1')
  const { item } = await chatItems(w)
  const deleted = await w.daemon.client.deleteMedia(item.id)
  assert.ok(deleted.status >= 200 && deleted.status < 300, `the delete answered ${deleted.status}`)
  w.catalogue.markDeleted(item.id)
  assert.equal((await w.judgedListing({}, 'listing after the delete')).includes(item.id), false, 'the listing omits the item')
  const read = await w.daemon.client.mediaRead(item.id)
  assert.equal(read.body.deleted, true, 'the read answers deleted')
  assert.equal(read.body.reason, specStrings()['mgen.media.deleted'], 'with string:mgen.media.deleted')
  const resolved = (read.body.resolved ?? {}) as { prompt?: string }
  assert.equal(read.body.prompt ?? resolved.prompt, PROMPT, 'with its prompt')
  assert.equal(read.body.mode, 'text_to_image', 'and its mode')
})

test('MGEN-C-054.2 after deleting an item its file is gone from disk once the orphan grace period has passed', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-054.2')
  const { item, other } = await chatItems(w)
  const otherHash = storedFileHash(w.daemon, other.id)
  assert.ok(storedFileHash(w.daemon, item.id), 'the item has its file before the delete')
  await w.daemon.client.deleteMedia(item.id)
  await runOrphanSweep(w.daemon, HOUR_MS)
  assert.ok(storedFileHash(w.daemon, item.id), 'boundary: within the grace period the file is still there')
  await runOrphanSweep(w.daemon, 0)
  assert.equal(storedFileHash(w.daemon, item.id), null, 'after the grace period the file is gone')
  assert.equal(storedFileHash(w.daemon, other.id), otherHash, 'the other item’s file is untouched')
})

test('MGEN-C-054.3 deleting an item twice answers deleted both times and changes nothing the second time', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-054.3')
  const { item, other } = await chatItems(w)
  const d1 = await w.daemon.client.deleteMedia(item.id)
  assert.ok(d1.status >= 200 && d1.status < 300, `the first delete answered ${d1.status}`)
  w.catalogue.markDeleted(item.id)
  await runOrphanSweep(w.daemon, 0)
  const listingBefore = await w.judgedListing({}, 'listing after the first delete')
  const filesBefore = storedFiles(w.daemon)
  const d2 = await w.daemon.client.deleteMedia(item.id)
  assert.deepEqual({ status: d2.status, body: d2.body }, { status: d1.status, body: d1.body }, 'the second delete answers like the first')
  assert.deepEqual(await w.judgedListing({}, 'listing after the second delete'), listingBefore, 'no listing changes')
  assert.deepEqual(storedFiles(w.daemon), filesBefore, 'no file changes')
  assert.deepEqual(await w.read(other.id), other, 'the other item is unchanged')
  const [again1, again2] = await Promise.all([w.daemon.client.deleteMedia(other.id), w.daemon.client.deleteMedia(other.id)])
  assert.deepEqual([again1.status, again2.status], [d1.status, d1.status], 'two concurrent deletes of one item both answer deleted')
})
