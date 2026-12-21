// flow:mgen-origin-lifecycle and flow:mgen-retention-keeps-ordinary-chats (checks.md): a media item made for a chat
// message lives while any message references it, in any chat, branch or version, and dies with the last one; the
// retention sweep removes only routine-run conversations beyond the runs kept, never an ordinary chat.
// Vectors: mgen_reference_index ri-002, ri-003, ri-004, ri-011, ri-013, ri-016, ri-017, ri-018, ri-019;
// mgen_listing_judge ls-008, ls-013.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MediaRecord } from './test-support/contract-client'
import { textToImage } from './test-support/media-daemon'
import {
  ageChat,
  type ChatMessageRef,
  fixtureFile,
  keepFewestRoutineRuns,
  RUNS_KEPT,
  routineRuns,
  runOrphanSweep,
  runRetentionSweep,
  storedFileHash,
  storedRecord,
} from './test-support/store-fixture'
import { bootStoreWorld, HOUR_MS, type StoreWorld } from './test-support/store-world'
import { fixtureBytes } from './test-support/vectors'

const FIVE_YEARS_MS = 5 * 365 * 86_400_000

interface ForkedChat {
  c1: string
  f1: string
  r1: ChatMessageRef
  a1: MediaRecord
  a2: MediaRecord
  b: MediaRecord
  api: MediaRecord
}

/** C1 with reply r1 (a1 and a2, from a job whose origin is r1) and reply r2 (b), F1 a fork of C1 at r1, and an item
 *  of an API request that no chat references. */
async function forkedChat(w: StoreWorld): Promise<ForkedChat> {
  const c1 = await w.fixture.chat('C1')
  w.fixture.question(c1, 'two pictures please')
  const r1 = w.fixture.answer(c1)
  w.backend.next({
    outputs: [
      { name: 'ComfyUI_00001_.png', declaredType: 'image/png', bytes: fixtureBytes('output-with-metadata.png') },
      { name: 'ComfyUI_00002_.png', declaredType: 'image/png', bytes: fixtureBytes('output-second.png') },
    ],
  })
  const job = await w.fixture.generate(w.events, textToImage('a red fox', { origin: { kind: 'chat', ...r1 } }))
  assert.equal(job.mediaIds.length, 2, 'the job stored two items')
  const r2 = w.fixture.answer(c1)
  const b = await w.fixture.registerUnder(r2, fixtureFile('input-4x4.png'))
  const f1 = await w.fixture.fork(c1, r1.message)
  const api = storedRecord(await w.daemon.client.register(fixtureFile('output-second.png'), { origin: { kind: 'api', request: 'req-kept' } }), 'registering the API item')
  const [a1, a2] = [await w.read(job.mediaIds[0]), await w.read(job.mediaIds[1])]
  w.catalogue.add(a1, [c1, f1])
  w.catalogue.add(a2, [c1, f1])
  w.catalogue.add(b, [c1])
  w.catalogue.add(api, [])
  return { c1, f1, r1, a1, a2, b, api }
}

async function deleteChatOf(w: StoreWorld, chat: string, nowUnreferenced: string[]): Promise<void> {
  await w.fixture.deleteChat(chat)
  w.catalogue.forgetChat(chat)
  for (const id of nowUnreferenced) w.catalogue.markDeleted(id)
}

test('MGEN-C-053.1 deleting a chat removes at once from every listing its items no message of another chat references', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-053.1')
  const chat = await forkedChat(w)
  await deleteChatOf(w, chat.c1, [chat.b.id])
  const afterC1 = await w.judgedListing({}, 'first listing after deleting C1')
  assert.equal(afterC1.includes(chat.b.id), false, 'b, referenced only by C1, left the listing at once')
  assert.deepEqual([chat.a1.id, chat.a2.id, chat.api.id].filter((id) => !afterC1.includes(id)), [], 'a1, a2 (F1 references them) and the API item stay listed')
})

test('MGEN-C-053.2 after the orphan grace period the files of the deleted chat items no other message references are gone', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-053.2')
  const chat = await forkedChat(w)
  const hashes = { a1: storedFileHash(w.daemon, chat.a1.id), a2: storedFileHash(w.daemon, chat.a2.id), b: storedFileHash(w.daemon, chat.b.id) }
  assert.ok(hashes.a1 && hashes.a2 && hashes.b, 'every item has its file in the private media storage before the delete')
  await deleteChatOf(w, chat.c1, [chat.b.id])
  await runOrphanSweep(w.daemon, HOUR_MS)
  assert.equal(storedFileHash(w.daemon, chat.b.id), hashes.b, 'boundary: within the grace period b’s file is still there')
  await runOrphanSweep(w.daemon, 0)
  assert.equal(storedFileHash(w.daemon, chat.b.id), null, 'after the grace period b’s file is gone')
  assert.deepEqual([storedFileHash(w.daemon, chat.a1.id), storedFileHash(w.daemon, chat.a2.id)], [hashes.a1, hashes.a2], 'a1’s and a2’s files stay unchanged')
})

test('MGEN-C-053.3 the retention sweep removes a routine-run conversation beyond the runs kept with its unreferenced items and keeps a still referenced one', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-053.3')
  keepFewestRoutineRuns(w.daemon)
  const runs = routineRuns(w.daemon, RUNS_KEPT + 2)
  const [ro1, ro2] = runs
  const c = await w.fixture.registerUnder(ro1, fixtureFile('input-4x4.png'))
  const f = await w.fixture.registerUnder(ro2, fixtureFile('output-second.png'))
  const c5 = await w.fixture.fork(ro1.conversation, ro1.message)
  w.catalogue.add(c, [ro1.conversation, c5])
  w.catalogue.add(f, [ro2.conversation])
  const fFile = storedFileHash(w.daemon, f.id)
  assert.ok(fFile, 'f has its file before the sweep')

  await runRetentionSweep(w.daemon)
  w.catalogue.forgetChat(ro1.conversation)
  w.catalogue.forgetChat(ro2.conversation)
  w.catalogue.markDeleted(f.id)
  assert.deepEqual([(await w.fixture.readChat(ro1.conversation)).status, (await w.fixture.readChat(ro2.conversation)).status], [404, 404], 'RO1 and RO2 were removed')
  for (const kept of runs.slice(2)) assert.equal((await w.fixture.readChat(kept.conversation)).status, 200, 'the N newer runs stay')
  const listed = await w.judgedListing({}, 'listing after the retention sweep')
  assert.equal(listed.includes(f.id), false, 'f, referenced only by RO2, left the listings at once')
  assert.deepEqual((await w.read(c.id)).origin, c.origin, 'c stays readable with its origin unchanged, because C5 references it')
  await runOrphanSweep(w.daemon, 0)
  assert.equal(storedFileHash(w.daemon, f.id), null, 'f’s file is gone after the grace period')
  assert.ok(storedFileHash(w.daemon, c.id), 'c’s file stays')
})

test('MGEN-C-053.4 deleting one message removes only the items no other message references and keeps one an edited copy shares', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-053.4')
  const c3 = await w.fixture.chat('C3')
  w.fixture.question(c3, 'pictures')
  const m1 = w.fixture.answer(c3)
  const d = await w.fixture.registerUnder(m1, fixtureFile('input-4x4.png'))
  await w.fixture.copy(c3, m1.message)
  const m2 = w.fixture.answer(c3)
  const e = await w.fixture.registerUnder(m2, fixtureFile('output-second.png'))
  w.catalogue.add(d, [c3])
  w.catalogue.add(e, [c3])

  await w.fixture.deleteMessage(m2)
  w.catalogue.markDeleted(e.id)
  assert.equal((await w.judgedListing({}, 'listing after deleting m2')).includes(e.id), false, 'deleting m2 removes e')
  await w.fixture.deleteMessage(m1)
  const listed = await w.judgedListing({}, 'listing after deleting m1')
  assert.ok(listed.includes(d.id), 'deleting m1 keeps d, which the edited copy m1′ still references')
  assert.equal((await w.read(d.id)).deleted ?? false, false, 'd reads as an item, not as deleted')
})

test('MGEN-C-053.6 after the source chat is deleted a fork keeps its items with the same IDs, files and origin, and deleting the fork removes them', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-053.6')
  const chat = await forkedChat(w)
  const files = { a1: await w.daemon.client.mediaFile(chat.a1.id), a2: await w.daemon.client.mediaFile(chat.a2.id) }
  await deleteChatOf(w, chat.c1, [chat.b.id])

  assert.deepEqual([await w.read(chat.a1.id), await w.read(chat.a2.id)], [chat.a1, chat.a2], 'a1 and a2 read with the same IDs and records, origin still C1’s r1')
  assert.deepEqual((await w.read(chat.a1.id)).origin, { kind: 'chat', ...chat.r1 }, 'a1’s origin names C1’s r1')
  assert.ok((await w.daemon.client.mediaFile(chat.a1.id)).bytes.equals(files.a1.bytes), 'a1’s bytes are unchanged')
  assert.ok((await w.daemon.client.mediaFile(chat.a2.id)).bytes.equals(files.a2.bytes), 'a2’s bytes are unchanged')
  const forkList = await w.judgedListing({ chat: chat.f1 }, 'listing filtered by F1')
  assert.deepEqual([chat.a1.id, chat.a2.id].filter((id) => !forkList.includes(id)), [], 'F1’s listing holds a1 and a2')
  assert.equal((await w.daemon.client.mediaRead(chat.b.id)).body.deleted, true, 'b answers deleted')

  await deleteChatOf(w, chat.f1, [chat.a1.id, chat.a2.id])
  const afterF1 = await w.judgedListing({}, 'listing after deleting F1')
  assert.deepEqual(afterF1.filter((id) => id === chat.a1.id || id === chat.a2.id), [], 'deleting the fork removes a1 and a2')
  await runOrphanSweep(w.daemon, 0)
  assert.deepEqual([storedFileHash(w.daemon, chat.a1.id), storedFileHash(w.daemon, chat.a2.id)], [null, null], 'their files are gone after the grace period')
})

test('MGEN-C-053.10 a retention sweep leaves every ordinary chat, however old, with all of its media listed and readable', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-053.10')
  keepFewestRoutineRuns(w.daemon)
  const o1 = await w.fixture.chat('O1')
  const question = w.fixture.question(o1, 'a picture')
  const hidden = w.fixture.answer(o1)
  const o2 = await w.fixture.registerUnder(hidden, fixtureFile('input-4x4.png'))
  await w.fixture.editQuestion(o1, question, 'another picture')
  const o1Item = await w.fixture.registerUnder(w.fixture.answer(o1), fixtureFile('output-second.png'))
  const o2Chat = await w.fixture.chat('O2')
  w.fixture.question(o2Chat, 'a picture')
  const o3 = await w.fixture.registerUnder(w.fixture.answer(o2Chat), fixtureFile('output-with-metadata.png'))
  const o3Chat = await w.fixture.chat('O3')
  w.fixture.question(o3Chat, 'a picture')
  const o4 = await w.fixture.registerUnder(w.fixture.answer(o3Chat), fixtureFile('input-4x4.png'))
  const yearsAgo = new Date(Date.now() - FIVE_YEARS_MS)
  ageChat(w.daemon, o1, yearsAgo)
  ageChat(w.daemon, o2Chat, yearsAgo)
  const [oldestRun] = routineRuns(w.daemon, RUNS_KEPT + 1)
  const r = await w.fixture.registerUnder(oldestRun, fixtureFile('output-second.png'))
  const ordinary = [o1Item, o2, o3, o4]
  for (const item of ordinary) w.catalogue.add(item, [item === o3 ? o2Chat : item === o4 ? o3Chat : o1])
  w.catalogue.add(r, [oldestRun.conversation])
  const chatsBefore = await Promise.all([o1, o2Chat, o3Chat].map((id) => w.fixture.readChat(id)))
  const hashesBefore = ordinary.map((item) => storedFileHash(w.daemon, item.id))

  await runRetentionSweep(w.daemon)
  await runOrphanSweep(w.daemon, 0)
  await runRetentionSweep(w.daemon)
  w.catalogue.forgetChat(oldestRun.conversation)
  w.catalogue.markDeleted(r.id)

  const after = await w.judgedListing({}, 'listing after the sweeps')
  assert.equal(after.includes(r.id), false, 'control: r, of the run beyond the N kept, left the listings, so the sweep ran')
  assert.deepEqual(new Set(await w.judgedListing({ chat: o1 }, 'listing filtered by O1')), new Set([o1Item.id, o2.id]), 'O1’s listing holds o1 and o2')
  assert.deepEqual(await Promise.all(ordinary.map((item) => w.read(item.id))), ordinary, 'o1 to o4 read with the same records')
  assert.deepEqual(ordinary.map((item) => storedFileHash(w.daemon, item.id)), hashesBefore, 'their files stay with unchanged hashes after the grace period')
  assert.deepEqual(await Promise.all([o1, o2Chat, o3Chat].map((id) => w.fixture.readChat(id))), chatsBefore, 'O1, O2 and O3 keep every message, branch and title')
})
