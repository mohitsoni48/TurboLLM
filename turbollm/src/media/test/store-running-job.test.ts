// flow:mgen-origin-running-job (checks.md): a job that has not ended when its origin chat is deleted keeps running
// while a message still references it, and is cancelled, with no media item or file kept, once none does.
// Vectors: mgen_reference_index ri-005, ri-006.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { textToImage } from './test-support/media-daemon'
import { type ChatMessageRef, storedFiles, tempFiles } from './test-support/store-fixture'
import { bootStoreWorld, type StoreWorld } from './test-support/store-world'

/** A chat whose hook-written reply is the origin of a job held before its first step; answers the job's ID. */
async function heldJobFrom(w: StoreWorld, title: string): Promise<{ chat: string; reply: ChatMessageRef; jobId: string }> {
  const chat = await w.fixture.chat(title)
  w.fixture.question(chat, 'a picture')
  const reply = w.fixture.answer(chat)
  w.backend.next({ holdBeforeStep: 0 })
  const submitted = await w.daemon.client.submit(textToImage(`${title} fox`, { origin: { kind: 'chat', ...reply } }))
  assert.equal(submitted.status < 300, true, `submitting ${title}'s job answered ${submitted.status}`)
  return { chat, reply, jobId: submitted.body.id }
}

function rendering(w: StoreWorld, jobId: string): Promise<unknown> {
  return w.events.waitFor((e) => e.event === 'mgen.job' && e.data.id === jobId && e.data.state === 'rendering', `${jobId} rendering`)
}

test('MGEN-C-053.7 deleting the origin chat of a rendering job a fork references leaves it running, and it ends done with its media stored and listed', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-053.7')
  const j1 = await heldJobFrom(w, 'C1')
  await rendering(w, j1.jobId)
  const f1 = await w.fixture.fork(j1.chat, j1.reply.message)
  await w.fixture.deleteChat(j1.chat)

  assert.equal((await w.daemon.client.status(j1.jobId)).body.state, 'rendering', 'j1 still renders after its origin chat is deleted')
  assert.deepEqual(w.backend.interrupts, [], 'the backend received no interrupt for j1')
  w.backend.release(j1.jobId)
  await w.events.waitForEnd(j1.jobId)
  const status = await w.daemon.client.status(j1.jobId)
  assert.equal(status.body.state, 'done', 'j1 ends done')
  assert.equal(status.body.media_ids.length, 1, 'j1 stored its item')
  const item = await w.read(status.body.media_ids[0])
  assert.deepEqual(item.origin, { kind: 'chat', ...j1.reply }, 'its origin is unchanged')
  w.catalogue.add(item, [f1])
  assert.ok((await w.judgedListing({ chat: f1 }, 'listing filtered by F1')).includes(item.id), 'the fork’s listing holds it')
  assert.ok((await w.judgedListing({}, 'unfiltered listing')).includes(item.id), 'the unfiltered listing holds it')
})

test('MGEN-C-053.8 deleting the origin chat of a job no other message references cancels it, and no media item or file of it is kept', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-053.8')
  const j2 = await heldJobFrom(w, 'C2')
  await rendering(w, j2.jobId)
  const j3 = await heldJobFrom(w, 'C3')
  const filesBefore = storedFiles(w.daemon)

  await w.fixture.deleteChat(j3.chat)
  await w.events.waitForEnd(j3.jobId)
  assert.equal((await w.daemon.client.status(j3.jobId)).body.state, 'cancelled', 'queued j3 ends cancelled')
  await w.fixture.deleteChat(j2.chat)
  await w.events.waitForEnd(j2.jobId)
  const status = await w.daemon.client.status(j2.jobId)
  assert.equal(status.body.state, 'cancelled', 'rendering j2 ends cancelled')
  assert.deepEqual(w.backend.interrupts, [j2.jobId], 'the backend received exactly one interrupt, for j2')
  assert.deepEqual(w.backend.accepted.map((a) => a.job.id), [j2.jobId], 'the backend never received j3')
  assert.deepEqual(status.body.media_ids, [], 'j2 has no media item')
  assert.deepEqual(w.events.named('media.added'), [], 'no media.added was sent')
  assert.deepEqual(storedFiles(w.daemon), filesBefore, 'no media file of j2 is kept')
  assert.deepEqual(tempFiles(w.daemon), [], 'no partial or temporary file is kept')
  assert.deepEqual(await w.daemon.client.listAllPages(), [[]], 'the listing is empty')
})
