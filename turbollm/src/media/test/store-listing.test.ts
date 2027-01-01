// contract:mgen-media-read-and-list (checks.md): media are read only as images or videos, and listed newest first,
// paged, each item once, filtered by type or by referencing chat (any message of the chat, on any branch, whatever
// chat the item was made in). Vectors: mgen_listing_judge ls-007, ls-011, ls-012, ls-014; mgen_reference_index
// ri-008, ri-009, ri-010.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MediaRecord } from './test-support/contract-client'
import { ManualClock } from './test-support/media-daemon'
import { type ChatMessageRef, fixtureFile, paddedMp4, sha256 } from './test-support/store-fixture'
import { assertListingPasses } from './test-support/store-judge'
import { bootStoreWorld, type StoreWorld } from './test-support/store-world'

const IMAGES = 1500
const VIDEOS = 500

async function registerMany(w: StoreWorld, origin: ChatMessageRef, chat: string, count: number, video: boolean): Promise<MediaRecord[]> {
  const records: MediaRecord[] = []
  for (let i = 0; i < count; i++) {
    const record = await w.fixture.registerUnder(origin, video ? paddedMp4(64, `clip-${i}.mp4`) : fixtureFile('input-4x4.png'))
    w.catalogue.add(record, [chat])
    records.push(record)
  }
  return records
}

interface ForkedChats {
  k1: string
  k2: string
  f2: string
  shared: MediaRecord[]
  k1Only: MediaRecord[]
  f2Own: MediaRecord[]
  v1: MediaRecord
  v2: MediaRecord
}

/** K1 whose first reply holds 10 items and second 3; F2, a fork of K1 at the first reply, with 5 items of its own;
 *  K2 whose reply holding v1 is on a branch not shown after its question was edited, and v2 on the shown branch. */
async function forkedChats(w: StoreWorld): Promise<ForkedChats> {
  const k1 = await w.fixture.chat('K1')
  w.fixture.question(k1, 'many pictures')
  const copied = w.fixture.answer(k1)
  const shared = await registerMany(w, copied, k1, 10, false)
  const k1Only = await registerMany(w, w.fixture.answer(k1), k1, 3, false)
  const f2 = await w.fixture.fork(k1, copied.message)
  for (const item of shared) w.catalogue.referencedFrom(item.id, f2)
  const f2Own = await registerMany(w, w.fixture.answer(f2), f2, 5, false)
  const k2 = await w.fixture.chat('K2')
  const u = w.fixture.question(k2, 'a picture')
  const [v1] = await registerMany(w, w.fixture.answer(k2), k2, 1, false)
  await w.fixture.editQuestion(k2, u, 'a different picture')
  const [v2] = await registerMany(w, w.fixture.answer(k2), k2, 1, false)
  return { k1, k2, f2, shared, k1Only, f2Own, v1, v2 }
}

const ids = (records: MediaRecord[]) => records.map((r) => r.id)

test('MGEN-C-056.1 a media read returns the stored bytes with an image or video content type, never one taken from a name', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-056.1')
  const chat = await w.fixture.chat('reads')
  const origin = w.fixture.answer(chat)
  const png = { ...fixtureFile('output-with-metadata.png'), filename: 'clip.mp4', declaredType: 'video/mp4' }
  const mp4 = { ...paddedMp4(4096), filename: 'still.png', declaredType: 'image/png' }
  const image = await w.fixture.registerUnder(origin, png)
  const video = await w.fixture.registerUnder(origin, mp4)
  const imageRead = await w.daemon.client.mediaFile(image.id)
  const videoRead = await w.daemon.client.mediaFile(video.id)
  assert.deepEqual([imageRead.status, imageRead.type, sha256(imageRead.bytes)], [200, 'image/png', sha256(png.bytes)], 'the PNG reads as image/png with its bytes')
  assert.deepEqual([videoRead.status, videoRead.type, sha256(videoRead.bytes)], [200, 'video/mp4', sha256(mp4.bytes)], 'the MP4 reads as video/mp4 with its bytes')
})

test('MGEN-C-056.2 a listing of 2000 items returns pages newest first, and a type filter returns only that type', async (t) => {
  const clock = new ManualClock()
  const w = await bootStoreWorld(t, 'MGEN-C-056.2', { clock })
  const chats = [await w.fixture.chat('K1'), await w.fixture.chat('K2'), await w.fixture.chat('K3')]
  const origins = chats.map((chat) => w.fixture.answer(chat))
  for (let i = 0; i < IMAGES + VIDEOS; i++) {
    if (i % 3 === 0) clock.advance(1)
    await registerMany(w, origins[i % 3], chats[i % 3], 1, i % 4 === 3)
  }
  const unfiltered = await w.judgedListing({}, 'unfiltered listing of 2000 items')
  assert.equal(unfiltered.length, IMAGES + VIDEOS, 'every stored item is listed once')
  assert.equal((await w.judgedListing({ type: 'video' }, 'listing filtered by video')).length, VIDEOS, 'the type filter returns only the videos')

  const pages: string[][] = []
  const first = await w.daemon.client.list()
  pages.push(first.body.items.map((item) => item.id))
  await registerMany(w, origins[0], chats[0], 20, false)
  for (let cursor = first.body.next_cursor; cursor; ) {
    const page = await w.daemon.client.list({ cursor })
    pages.push(page.body.items.map((item) => item.id))
    cursor = page.body.next_cursor
  }
  const listed = pages.flat()
  assert.equal(listed.length, new Set(listed).size, 'paging while 20 items are added repeats no item')
  assert.deepEqual(unfiltered.filter((id) => !listed.includes(id)), [], 'paging while 20 items are added skips no item that existed before the first page')
})

test('MGEN-C-056.3 a listing filtered by a chat returns the items its messages reference, including one a fork copied in, and no other', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-056.3')
  const chats = await forkedChats(w)
  const byFork = await w.judgedListing({ chat: chats.f2 }, 'listing filtered by F2')
  assert.deepEqual(new Set(byFork), new Set([...ids(chats.shared), ...ids(chats.f2Own)]), 'F2’s listing holds its 5 own items and the 10 items copied in from K1, and no other')
})

test('MGEN-C-056.4 an item referenced by messages of two chats appears once in an unfiltered listing and in the listing of each chat', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-056.4')
  const chats = await forkedChats(w)
  const unfiltered = await w.judgedListing({}, 'unfiltered listing')
  for (const id of ids(chats.shared)) assert.equal(unfiltered.filter((listed) => listed === id).length, 1, `${id} appears exactly once`)
  const byK1 = await w.judgedListing({ chat: chats.k1 }, 'listing filtered by K1')
  const byFork = await w.judgedListing({ chat: chats.f2 }, 'listing filtered by F2')
  assert.deepEqual(ids(chats.shared).filter((id) => !byK1.includes(id) || !byFork.includes(id)), [], 'each shared item is in K1’s and F2’s listings')
  assertListingPasses(w.catalogue.listing({}, [unfiltered]), 'MGEN-C-056.4 every stored item once')
})

test('MGEN-C-056.5 an item referenced only from a branch that is not shown is returned by the listing filtered by that chat', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-056.5')
  const chats = await forkedChats(w)
  const byK2 = await w.judgedListing({ chat: chats.k2 }, 'listing filtered by K2')
  assert.deepEqual(new Set(byK2), new Set([chats.v1.id, chats.v2.id]), 'K2’s listing holds v1 from the branch not shown as well as v2')
})
