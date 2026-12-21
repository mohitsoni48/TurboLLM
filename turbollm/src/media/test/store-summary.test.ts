// contract:mgen-storage-summary (checks.md), owner half: the summary counts each item once, in total and per type,
// only items not deleted, and drops a deleted item at once, before its file is removed. The link token half
// (MGEN-C-058.3) is in access-link.test.ts. Vectors: mgen_storage_summary ss-001, ss-002.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MediaRecord, StorageSummary } from './test-support/contract-client'
import { type ChatMessageRef, paddedMp4, paddedPng, storedFileHash } from './test-support/store-fixture'
import { bootStoreWorld, type StoreWorld } from './test-support/store-world'
import { loadVectors } from './test-support/vectors'

interface SummaryCase {
  items: { type: 'image' | 'video'; bytes: number; identity: string; deleted: boolean }[]
}

const SUMMARY = loadVectors<SummaryCase, StorageSummary>('mgen_storage_summary')
const vector = (id: string) => {
  const found = SUMMARY.cases.find((c) => c.id === id)
  assert.ok(found, `vector ${id}`)
  return found
}

/** The four owner items of ss-001 (three images of 1, 2 and 3 MB and a 10 MB video), registered under one chat. */
async function ownerItems(w: StoreWorld): Promise<{ chat: string; origin: ChatMessageRef; items: MediaRecord[] }> {
  const chat = await w.fixture.chat('sized media')
  const origin = w.fixture.answer(chat)
  const items: MediaRecord[] = []
  for (const [index, item] of vector('ss-001').input.items.entries()) {
    const file = item.type === 'image' ? paddedPng(item.bytes, `image-${index}.png`) : paddedMp4(item.bytes, `video-${index}.mp4`)
    items.push(await w.fixture.registerUnder(origin, file))
  }
  return { chat, origin, items }
}

/** The count and byte sum of a full listing made by the same caller, split as a summary is. */
async function listingSums(w: StoreWorld): Promise<StorageSummary> {
  const sums: StorageSummary = { total: { count: 0, bytes: 0 }, image: { count: 0, bytes: 0 }, video: { count: 0, bytes: 0 } }
  for (const id of (await w.daemon.client.listAllPages()).flat()) {
    const record = await w.read(id)
    const part = record.media_type.startsWith('video') ? sums.video : sums.image
    part.count++
    part.bytes += record.bytes
    sums.total.count++
    sums.total.bytes += record.bytes
  }
  return sums
}

async function summary(w: StoreWorld): Promise<StorageSummary> {
  const answer = await w.daemon.client.summary()
  assert.equal(answer.status, 200, `the storage summary answered ${answer.status}`)
  const { total, image, video } = answer.body
  return { total, image, video }
}

test('MGEN-C-058.1 with images of 1, 2 and 3 MB and a 10 MB video stored the summary reads 4 items and 16 MB, 3 images and 6 MB, 1 video and 10 MB', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-058.1')
  await ownerItems(w)
  const full = await summary(w)
  assert.deepEqual(full, vector('ss-001').expect, 'the summary equals ss-001')
  assert.deepEqual(full, await listingSums(w), 'the summary equals the count and byte sum of a full listing')
})

test('MGEN-C-058.2 right after an item is deleted, and before the orphan sweep removes its file, the summary no longer counts it', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-058.2')
  const { chat, origin, items } = await ownerItems(w)
  const twoMb = items[1]
  await w.daemon.client.deleteMedia(twoMb.id)
  const afterDelete = await summary(w)
  assert.deepEqual(afterDelete, vector('ss-002').expect, 'the summary equals ss-002 right after the delete')
  assert.ok(storedFileHash(w.daemon, twoMb.id), 'the deleted item’s file is still on disk')
  await w.fixture.fork(chat, origin.message)
  assert.deepEqual(await summary(w), afterDelete, 'a fork’s references count each item once')
})
