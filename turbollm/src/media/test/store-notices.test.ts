// flow:mgen-media-notices (checks.md): every subscriber hears `media.added` and `media.deleted` once per item, naming
// only the item ID and its origin reference, after the change can be observed through read and list. Each count is
// taken after a barrier notice (StoreWorld.barrier), never after a sleep.
// Vectors: mgen_reference_index ri-001, ri-002, ri-004, ri-011, ri-012, ri-019.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReceivedEvent } from './test-support/event-log'
import type { MediaRecord } from './test-support/contract-client'
import { textToImage } from './test-support/media-daemon'
import { fixtureFile, keepFewestRoutineRuns, RUNS_KEPT, routineRuns, runRetentionSweep, sha256 } from './test-support/store-fixture'
import { bootStoreWorld, type StoreWorld } from './test-support/store-world'
import { fixtureBytes } from './test-support/vectors'

const CANARY = 'NOTICE-CANARY-5e1d'
const CANARY_SEED = 913_577
const TWO_OUTPUTS = [
  { name: 'ComfyUI_00001_.png', declaredType: 'image/png', bytes: fixtureBytes('output-with-metadata.png') },
  { name: 'ComfyUI_00002_.png', declaredType: 'image/png', bytes: fixtureBytes('output-second.png') },
]

function notices(w: StoreWorld, name: 'media.added' | 'media.deleted', id: string): ReceivedEvent[] {
  return w.events.named(name).filter((e) => e.data.id === id)
}

/** Counts of `name` per item ID, for every notice received. */
function noticeCounts(w: StoreWorld, name: 'media.added' | 'media.deleted'): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const e of w.events.named(name)) counts[String(e.data.id)] = (counts[String(e.data.id)] ?? 0) + 1
  return counts
}

async function itemUnder(w: StoreWorld, chat: string, file = 'input-4x4.png'): Promise<MediaRecord> {
  return w.fixture.registerUnder(w.fixture.answer(chat), fixtureFile(file))
}

test('MGEN-C-057.1 a job ending done with two items sends media.added for each, and a read of each named ID succeeds on arrival', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-057.1')
  const chat = await w.fixture.chat('C1')
  const origin = { kind: 'chat', ...w.fixture.answer(chat) }
  w.backend.next({ outputs: TWO_OUTPUTS })
  const submitted = await w.daemon.client.submit(textToImage('two foxes', { origin }))
  assert.equal(submitted.status < 300, true, `the submission answered ${submitted.status}`)
  const readsOnArrival: number[] = []
  const first = await w.events.waitFor((e) => e.event === 'media.added', 'the first media.added')
  readsOnArrival.push((await w.daemon.client.mediaRead(String(first.data.id))).status)
  const second = await w.events.waitFor((e) => e.event === 'media.added' && e.data.id !== first.data.id, 'the second media.added')
  readsOnArrival.push((await w.daemon.client.mediaRead(String(second.data.id))).status)
  await w.events.waitForEnd(submitted.body.id)
  const items = (await w.daemon.client.status(submitted.body.id)).body.media_ids
  await w.barrier()

  assert.deepEqual(readsOnArrival, [200, 200], 'each read made when its notice arrived succeeds')
  assert.deepEqual(new Set([first.data.id, second.data.id]), new Set(items), 'the two notices name the job’s two items')
  for (const id of items) {
    assert.equal(notices(w, 'media.added', id).length, 1, `${id} is announced once`)
    assert.deepEqual(notices(w, 'media.added', id)[0].data.origin, origin, `${id}'s notice names its origin reference`)
  }
})

test('MGEN-C-057.2 registering an item sends one media.added naming it', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-057.2')
  const reg = await itemUnder(w, await w.fixture.chat('C1'))
  await w.barrier()
  assert.equal(notices(w, 'media.added', reg.id).length, 1, 'exactly one media.added names the registered item')
  assert.deepEqual(notices(w, 'media.added', reg.id)[0].data.origin, reg.origin, 'naming its origin reference')
})

test('MGEN-C-057.3 deleting one item sends one media.deleted naming it, and a listing made when it arrives omits the item', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-057.3')
  const reg = await itemUnder(w, await w.fixture.chat('C1'))
  const deleted = w.events.waitFor((e) => e.event === 'media.deleted' && e.data.id === reg.id, 'media.deleted of the item')
  await w.daemon.client.deleteMedia(reg.id)
  await deleted
  const listedOnArrival = (await w.daemon.client.listAllPages()).flat()
  await w.barrier()
  assert.equal(listedOnArrival.includes(reg.id), false, 'the listing made on the notice’s arrival omits the item')
  assert.equal(notices(w, 'media.deleted', reg.id).length, 1, 'exactly one media.deleted names it')
})

test('MGEN-C-057.4 chat, message and retention deletes send media.deleted once for each item no remaining message references, and none for a still referenced one', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-057.4')
  keepFewestRoutineRuns(w.daemon)
  const c2 = await w.fixture.chat('C2')
  const a = w.fixture.answer(c2)
  const aItem = await w.fixture.registerUnder(a, fixtureFile('input-4x4.png'))
  const b = w.fixture.answer(c2)
  const bItem = await w.fixture.registerUnder(b, fixtureFile('input-4x4.png'))
  await w.fixture.copy(c2, b.message)
  await itemUnder(w, c2)
  const c3 = await w.fixture.chat('C3')
  const c3Items = [await itemUnder(w, c3), await itemUnder(w, c3), await itemUnder(w, c3)]
  const ordinary = await itemUnder(w, await w.fixture.chat('ordinary'))
  const runs = routineRuns(w.daemon, RUNS_KEPT + 1)
  const ro4 = [await w.fixture.registerUnder(runs[0], fixtureFile('input-4x4.png')), await w.fixture.registerUnder(runs[0], fixtureFile('output-second.png'))]
  const keptRunItem = await w.fixture.registerUnder(runs[1], fixtureFile('input-4x4.png'))

  await w.fixture.deleteMessage(a)
  await w.fixture.deleteMessage(b)
  await w.fixture.deleteChat(c3)
  await runRetentionSweep(w.daemon)
  await w.barrier()

  const expected = Object.fromEntries([aItem, ...c3Items, ...ro4].map((item) => [item.id, 1]))
  assert.deepEqual(noticeCounts(w, 'media.deleted'), expected, 'one media.deleted for a’s item, each of C3’s three and RO4’s g and h; none for b’s item, a kept run’s or an ordinary chat’s')
  assert.deepEqual([bItem, ordinary, keptRunItem].map((item) => notices(w, 'media.deleted', item.id).length), [0, 0, 0])
})

test('MGEN-C-057.6 no media.added or media.deleted notice contains prompt text, parameters or file bytes', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-057.6')
  const chat = await w.fixture.chat('C1')
  const origin = { kind: 'chat', ...w.fixture.answer(chat) }
  w.backend.next({ outputs: TWO_OUTPUTS })
  const job = await w.fixture.generate(w.events, textToImage(CANARY, { origin, seed: CANARY_SEED }))
  const reg = await w.fixture.registerUnder(w.fixture.answer(chat), fixtureFile('input-4x4.png'), { prompt: CANARY })
  await w.daemon.client.deleteMedia(reg.id)
  await w.daemon.client.deleteMedia(job.mediaIds[0])
  await w.barrier()

  const raw = [...w.events.named('media.added'), ...w.events.named('media.deleted')]
  assert.ok(w.events.named('media.deleted').length >= 2, 'the deletes were announced')
  const forbidden = [CANARY, String(CANARY_SEED), ...['output-with-metadata.png', 'output-second.png', 'input-4x4.png'].flatMap((f) => [sha256(fixtureBytes(f)), fixtureBytes(f).toString('base64')])]
  for (const notice of raw) {
    assert.deepEqual(Object.keys(notice.data).sort(), ['id', 'origin'], `${notice.event} holds only the item ID and origin reference`)
    const text = JSON.stringify(notice.data)
    assert.deepEqual(forbidden.filter((value) => text.includes(value)), [], `${notice.event} carries no prompt, parameter or bytes`)
  }
})

test('MGEN-C-057.8 deleting a chat whose item a fork still references sends no media.deleted for that item', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-057.8')
  const c7 = await w.fixture.chat('C7')
  w.fixture.question(c7, 'two pictures')
  const rx = w.fixture.answer(c7)
  const x = await w.fixture.registerUnder(rx, fixtureFile('input-4x4.png'))
  const y = await itemUnder(w, c7, 'output-second.png')
  await w.fixture.fork(c7, rx.message)
  const yDeleted = w.events.waitFor((e) => e.event === 'media.deleted' && e.data.id === y.id, 'media.deleted of y')
  await w.fixture.deleteChat(c7)
  await yDeleted
  const listedOnArrival = (await w.daemon.client.listAllPages()).flat()
  await w.barrier()
  assert.ok(listedOnArrival.includes(x.id), 'the listing made on y’s notice still holds x')
  assert.deepEqual([notices(w, 'media.deleted', y.id).length, notices(w, 'media.deleted', x.id).length], [1, 0], 'one media.deleted for y and none for x, which F7 still references')
})
