// Characterisation suite of media-store-integrity (MSTI-C-001.1, MSTI-C-107): today's outcomes of the delete paths: a
// chat, a message, a retention sweep, a fork, a single delete, an import rolled back, and an API video delete that an
// export pins, that the parent reads afterwards, and that a crash interrupts (the API delete's answers and visibility
// are in msti-char-api.test.ts), with their notices and what each leaves on disk until the orphan sweep.
// Driven through the daemon's public routes, its event channel and the harness hooks of checks.md only.
//
// base: 4b04a399 (see msti-char-suite.ts for pinned)
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 src/media/test/characterisation/msti-char-delete.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { ApiClient } from '../../api/test/test-support/jobs-api'
import { GalleryClient } from '../../gallery/test/test-support/gallery-client'
import { inspectExport } from '../../gallery/test/test-support/export-archive'
import { captureDaemonLog } from '../test-support/jobs-capture'
import { crashImageOf } from '../test-support/progress-restart'
import { keepFewestRoutineRuns, RUNS_KEPT, routineRuns, runOrphanSweep, runRetentionSweep } from '../test-support/store-fixture'
import { specStrings } from '../test-support/vectors'
import { assertVideoDeleted, bootApiStoreWorld, completedVideo, LIGHTHOUSE } from '../integrity/test-support/msti-api'
import { FIXTURE_FILES, largeImage, sha256Hex } from '../integrity/test-support/msti-fixtures'
import { bootMstiWorld, type MstiWorld, startFromImage } from '../integrity/test-support/msti-world'
import { crashImageApiVideoDeletedAt, crashImageRecords, hasStoredFile, recordOf as probedRecord, storedFileSha256 } from '../integrity/test-support/store-probe'
import { recordOf } from './test-support/char-checks'
import { deletedNotices, lyingBombArchive, NOTICE_WINDOW_MS, postImport, SHIPPED_GRACE_MS } from './test-support/char-deletes'

const LONG = { timeout: 120_000 }
const BIG = { timeout: 600_000 }
const MIB = 1024 * 1024
const PACE_MS = 50

/** Registers `count` items under new assistant messages of `chat`. */
async function itemsIn(w: MstiWorld, chat: string, count: number): Promise<string[]> {
  const ids: string[] = []
  for (let n = 0; n < count; n++) ids.push((await w.fixture.registerUnder(w.fixture.answer(chat), n % 2 ? FIXTURE_FILES.outputSecond() : FIXTURE_FILES.image4096())).id)
  return ids
}

async function listed(w: MstiWorld, query: Record<string, string> = {}): Promise<string[]> {
  return (await w.daemon.client.listAllPages(query)).flat()
}

test('MGEN-C-053.1 MGEN-C-053.2 MGEN-C-057.4 characterisation deleting a chat removes at once from every listing the items no other chat references, announces each once, and their files go after the grace period', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MGEN-C-053.1')
  const c1 = await w.fixture.chat('C1')
  const own = await itemsIn(w, c1, 3)
  const [shared] = await itemsIn(w, c1, 1)
  const c2 = await w.fixture.chat('C2')
  await w.fixture.reply(c2, { mediaIds: [shared] })
  await w.fixture.deleteChat(c1)

  const after = await listed(w)
  assert.deepEqual(own.filter((id) => after.includes(id)), [], 'MGEN-C-053.1 the unfiltered listing omits C1’s own items at once')
  assert.ok(after.includes(shared), 'and keeps the item C2 references')
  assert.deepEqual(await listed(w, { chat: c2 }), [shared], 'the listing filtered by C2 holds the shared item')
  await w.events.waitFor((e) => e.event === 'media.deleted' && e.data.id === own[2], 'the last media.deleted')
  await delay(NOTICE_WINDOW_MS)
  assert.deepEqual(deletedNotices(w.events, [...own, shared]), { [own[0]]: 1, [own[1]]: 1, [own[2]]: 1 }, 'MGEN-C-057.4 one media.deleted for each of the three, none for the shared item')
  assert.deepEqual(own.map((id) => hasStoredFile(w.daemon.dataDir, id)), [true, true, true], 'their files stay until the grace period has passed')
  await runOrphanSweep(w.daemon, 0)
  assert.deepEqual(own.map((id) => hasStoredFile(w.daemon.dataDir, id)), [false, false, false], 'MGEN-C-053.2 after the grace period their files are gone')
  assert.ok(hasStoredFile(w.daemon.dataDir, shared), 'the shared item’s file stays')
})

test('MGEN-C-053.3 MGEN-C-057.4 characterisation the retention sweep removes a routine run beyond the runs kept with the items no remaining message references, announced once each, and keeps a still referenced one', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MGEN-C-053.3')
  keepFewestRoutineRuns(w.daemon)
  const runs = routineRuns(w.daemon, RUNS_KEPT + 1)
  const dropped = (await w.fixture.registerUnder(runs[0], FIXTURE_FILES.image4096())).id
  const kept = (await w.fixture.registerUnder(runs[0], FIXTURE_FILES.outputSecond())).id
  await w.fixture.reply(await w.fixture.chat('ordinary'), { mediaIds: [kept] })
  await runRetentionSweep(w.daemon)

  assert.equal((await w.fixture.readChat(runs[0].conversation)).status, 404, 'the oldest run’s conversation is removed')
  const after = await listed(w)
  assert.equal(after.includes(dropped), false, 'its unreferenced item leaves the listing')
  assert.ok(after.includes(kept), 'the item an ordinary chat references stays')
  await w.events.waitFor((e) => e.event === 'media.deleted' && e.data.id === dropped, 'the media.deleted')
  await delay(NOTICE_WINDOW_MS)
  assert.deepEqual(deletedNotices(w.events, [dropped, kept]), { [dropped]: 1 }, 'MGEN-C-057.4 one media.deleted for it, none for the kept item')
})

test('MGEN-C-053.4 MGEN-C-057.4 characterisation deleting one message removes only the items no other message references and keeps one an edited copy shares', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MGEN-C-053.4')
  const chat = await w.fixture.chat('C3')
  const shared = w.fixture.answer(chat)
  const d = (await w.fixture.registerUnder(shared, FIXTURE_FILES.image4096())).id
  await w.fixture.copy(chat, shared.message)
  const own = w.fixture.answer(chat)
  const e = (await w.fixture.registerUnder(own, FIXTURE_FILES.outputSecond())).id
  await w.fixture.deleteMessage(own)
  await w.fixture.deleteMessage(shared)
  const after = await listed(w)
  assert.equal(after.includes(e), false, 'deleting its only message removes e')
  assert.ok(after.includes(d), 'deleting one of d’s two messages keeps d')
  await w.events.waitFor((ev) => ev.event === 'media.deleted' && ev.data.id === e, 'e’s media.deleted')
  await delay(NOTICE_WINDOW_MS)
  assert.deepEqual(deletedNotices(w.events, [d, e]), { [e]: 1 }, 'MGEN-C-057.4 media.deleted only for e')
})

test('MGEN-C-053.6 characterisation after a chat whose item a fork references is deleted, the item stays readable and listed with the same ID, file and origin, and deleting the fork removes it', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MGEN-C-053.6')
  const source = await w.fixture.chat('C1')
  const reply = w.fixture.answer(source)
  const item = (await w.fixture.registerUnder(reply, FIXTURE_FILES.image4096())).id
  const record = await recordOf(w.daemon.client, item)
  const bytes = (await w.daemon.client.mediaFile(item)).bytes
  const fork = await w.fixture.fork(source, reply.message)
  await w.fixture.deleteChat(source)
  assert.deepEqual(await recordOf(w.daemon.client, item), record, 'the same ID and record, origin still the source chat’s message')
  assert.ok((await w.daemon.client.mediaFile(item)).bytes.equals(bytes), 'the same file')
  assert.ok((await listed(w)).includes(item), 'still listed')
  await w.fixture.deleteChat(fork)
  assert.equal((await listed(w)).includes(item), false, 'deleting the fork removes it')
})

test('MGEN-C-054.1 MGEN-C-057.3 characterisation after deleting an item listings omit it, a read answers deleted with its prompt and mode, and one media.deleted names it, a listing made on its arrival omitting it', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MGEN-C-054.1')
  const job = await w.jobEnd(await w.submit(undefined, { prompt: 'a lighthouse at dusk' }))
  const item = job.media_ids[0]
  const answer = await w.daemon.client.deleteMedia(item)
  assert.equal(answer.status, 200, `the delete answered ${answer.status}`)
  await w.events.waitFor((e) => e.event === 'media.deleted' && e.data.id === item, 'its media.deleted')
  assert.equal((await listed(w)).includes(item), false, 'MGEN-C-057.3 a listing made on arrival omits it')
  const read = await w.daemon.client.mediaRead(item)
  assert.deepEqual(
    { deleted: read.body.deleted, reason: read.body.reason, prompt: read.body.prompt, mode: read.body.mode },
    { deleted: true, reason: specStrings()['mgen.media.deleted'], prompt: 'a lighthouse at dusk', mode: 'text_to_image' },
    'MGEN-C-054.1 the read answers deleted with its prompt and mode',
  )
  await delay(NOTICE_WINDOW_MS)
  assert.deepEqual(deletedNotices(w.events, [item]), { [item]: 1 }, 'MGEN-C-057.3 one media.deleted')
})

test('MGEN-C-054.2 MGEN-C-054.3 characterisation a deleted item’s file goes once the grace period has passed, and a second delete answers deleted again and changes nothing', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MGEN-C-054.2')
  const item = (await w.register(FIXTURE_FILES.image4096())).body.id
  const other = (await w.register(FIXTURE_FILES.outputSecond())).body.id
  const first = await w.daemon.client.deleteMedia(item)
  await runOrphanSweep(w.daemon, SHIPPED_GRACE_MS)
  assert.ok(hasStoredFile(w.daemon.dataDir, item), 'within the grace period the file stays')
  await runOrphanSweep(w.daemon, 0)
  assert.equal(hasStoredFile(w.daemon.dataDir, item), false, 'MGEN-C-054.2 after the grace period it is gone')
  const listing = await listed(w)
  const second = await w.daemon.client.deleteMedia(item)
  assert.deepEqual({ status: second.status, body: second.body }, { status: first.status, body: first.body }, 'MGEN-C-054.3 the second delete answers as the first')
  assert.deepEqual(await listed(w), listing, 'and changes no listing')
  assert.ok(hasStoredFile(w.daemon.dataDir, other), 'nor another item’s file')
  await delay(NOTICE_WINDOW_MS)
  assert.deepEqual(deletedNotices(w.events, [item]), { [item]: 1 }, 'and sends no second notice')
})

test('MSTI-C-003.1 characterisation a single delete leaves the item’s file in media storage until the grace period, announces once, sends nothing on a repeat, and never attempts a removal (del-001, del-002, del-015)', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MSTI-C-003.1')
  const x = (await w.register(FIXTURE_FILES.image4096())).body.id
  const z = (await w.register(FIXTURE_FILES.outputSecond())).body.id
  const answer = await w.daemon.client.deleteMedia(x)
  assert.equal(answer.body.deleted, true, 'the delete answers deleted')
  assert.ok(hasStoredFile(w.daemon.dataDir, x), 'X’s file is in place right after')
  await runOrphanSweep(w.daemon, SHIPPED_GRACE_MS)
  assert.ok(hasStoredFile(w.daemon.dataDir, x), 'and after a sweep before the shipped grace period has passed')
  const repeat = await w.daemon.client.deleteMedia(x)
  assert.equal(repeat.body.deleted, true, 'a repeat answers deleted')

  const since = w.faults.arm({ fail: 'remove', nth: 1 })
  const log = captureDaemonLog()
  t.after(() => log.restore())
  const zAnswer = await w.daemon.client.deleteMedia(z)
  log.restore()
  w.faults.disarm()
  assert.equal(zAnswer.body.deleted, true, 'del-015: with removals failing, Z’s single delete still answers deleted')
  assert.deepEqual(w.faults.log.slice(since).filter((e) => e.call === 'remove'), [], 'del-015: no removal was attempted')
  assert.deepEqual(log.lines.filter((line) => line.includes(z) && /remov|EIO/i.test(line)), [], 'del-015: no removal failure line')
  await delay(NOTICE_WINDOW_MS)
  assert.deepEqual(deletedNotices(w.events, [x, z]), { [x]: 1, [z]: 1 }, 'one media.deleted each, none for the repeat (del-002)')
})

test('MSTI-C-003.9 characterisation deleting the only chat that references an item, or the retention sweep removing its run, announces it once and leaves its file until the grace period has passed (del-005, del-006)', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MSTI-C-003.9')
  const chat = await w.fixture.chat('C')
  const x = (await w.fixture.registerUnder(w.fixture.answer(chat), FIXTURE_FILES.image4096())).id
  keepFewestRoutineRuns(w.daemon)
  const runs = routineRuns(w.daemon, RUNS_KEPT + 1)
  const r = (await w.fixture.registerUnder(runs[0], FIXTURE_FILES.outputSecond())).id
  await w.fixture.deleteChat(chat)
  await runRetentionSweep(w.daemon)
  assert.deepEqual([hasStoredFile(w.daemon.dataDir, x), hasStoredFile(w.daemon.dataDir, r)], [true, true], 'right after: both files in place')
  await runOrphanSweep(w.daemon, SHIPPED_GRACE_MS)
  assert.deepEqual([hasStoredFile(w.daemon.dataDir, x), hasStoredFile(w.daemon.dataDir, r)], [true, true], 'before the grace has passed: both files in place')
  await runOrphanSweep(w.daemon, 0)
  assert.deepEqual([hasStoredFile(w.daemon.dataDir, x), hasStoredFile(w.daemon.dataDir, r)], [false, false], 'after the grace: both gone')
  await delay(NOTICE_WINDOW_MS)
  assert.deepEqual(deletedNotices(w.events, [x, r]), { [x]: 1, [r]: 1 }, 'one media.deleted each')
})

test('MSTI-C-003.8 characterisation an import rolled back after registering two items marks both deleted, removes both from listings and sends one media.deleted for each (del-008)', BIG, async (t) => {
  const w = await bootMstiWorld(t, 'MSTI-C-003.8')
  const summaryBefore = (await w.daemon.client.summary()).body.total
  const answer = await postImport(w.daemon.origin, lyingBombArchive())
  assert.deepEqual({ status: answer.status, category: answer.body.error?.category }, { status: 413, category: 'too_large' }, 'the import is refused as too large')
  const added = w.events.named('media.added').map((e) => String(e.data.id))
  assert.equal(added.length, 2, `two items were registered first: ${JSON.stringify(added)}`)
  await w.events.waitFor((e) => e.event === 'media.deleted' && e.data.id === added[1], 'the second media.deleted')
  await delay(NOTICE_WINDOW_MS)
  assert.deepEqual(deletedNotices(w.events, added), { [added[0]]: 1, [added[1]]: 1 }, 'exactly one media.deleted for each')
  const order = w.events.events.filter((e) => e.event === 'media.added' || e.event === 'media.deleted').map((e) => e.event)
  assert.deepEqual(order, ['media.added', 'media.added', 'media.deleted', 'media.deleted'], 'both added, then both deleted')
  for (const id of added) assert.equal((await w.daemon.client.mediaRead(id)).body.deleted, true, `${id} reads deleted`)
  assert.deepEqual((await listed(w)).filter((id) => added.includes(id)), [], 'neither is listed')
  assert.deepEqual((await w.daemon.client.summary()).body.total, summaryBefore, 'neither is counted')
})

test('MSTI-C-003.3 characterisation flow:msti-api-delete-pinned an API video deleted while a with-media export of a chat referencing its item streams answers deleted, the export holds the item whole, and its file goes after the grace period (del-010)', LONG, async (t) => {
  const w = await bootApiStoreWorld(t, 'MSTI-C-003.3')
  const video = await completedVideo(w, w.ungranted().client)
  const chat = await w.fixture.chat('C')
  await w.fixture.registerUnder(w.fixture.answer(chat), largeImage(1))
  await w.fixture.reply(chat, { mediaIds: [video.mediaId] })
  const stored = storedFileSha256(w.daemon.dataDir, video.mediaId)
  const gallery = GalleryClient.owner(w.daemon.origin)
  const address = await gallery.exportAddress(chat, { include_media: true, tz: 'UTC' })
  assert.equal(address.status, 200, `the with-media export address answered ${address.status}`)
  const reader = ((await gallery.transferResponse(address.body.url)).body as ReadableStream<Uint8Array>).getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  while (received < MIB) {
    const next = await reader.read()
    if (next.done) assert.fail(`the export ended after ${received} bytes, before its first MiB`)
    chunks.push(next.value)
    received += next.value.byteLength
    await delay(PACE_MS)
  }
  assertVideoDeleted(await w.ungranted().client.delete(`/v1/videos/${video.videoId}`), video.videoId, 'the delete during the export')
  assert.ok(hasStoredFile(w.daemon.dataDir, video.mediaId), 'M’s file is in place when the delete answers')
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    chunks.push(next.value)
    await delay(PACE_MS)
  }
  const archive = inspectExport(Buffer.concat(chunks))
  const bytes = FIXTURE_FILES.apiVideo().bytes
  assert.ok(archive.entries.some((entry) => entry.sha256 === stored && entry.data.length === bytes.length), 'the export holds M whole')
  assert.equal(stored, sha256Hex(bytes), 'the stored file was the fixture')
  await runOrphanSweep(w.daemon, 0)
  assert.equal(hasStoredFile(w.daemon.dataDir, video.mediaId), false, 'after the grace period M’s file is gone')
})

test('MSTI-C-003.5 characterisation flow:msti-api-delete-parent-read after an API video is deleted its item reads deleted with the video’s prompt and mode', LONG, async (t) => {
  const w = await bootApiStoreWorld(t, 'MSTI-C-003.5')
  const ungranted = w.ungranted().client
  const video = await completedVideo(w, ungranted)
  assertVideoDeleted(await ungranted.delete(`/v1/videos/${video.videoId}`), video.videoId, 'the delete')
  const read = (await w.daemon.client.mediaRead(video.mediaId)).body
  assert.deepEqual({ deleted: read.deleted, prompt: read.prompt, mode: read.mode }, { deleted: true, prompt: LIGHTHOUSE, mode: 'text_to_video' }, 'M reads deleted with V’s prompt and mode')
})

test('MSTI-C-003.7 characterisation flow:msti-api-delete-interrupted an API video delete whose item’s deleted mark failed is completed at the next start: the item reads deleted, its file is gone and the video answers not_found', LONG, async (t) => {
  const w = await bootApiStoreWorld(t, 'MSTI-C-003.7')
  const ungranted = w.ungranted().client
  const video = await completedVideo(w, ungranted)
  const since = w.faults.arm({ fail: 'record_write', nth: 1, match: /SET deleted_at/ })
  await ungranted.delete(`/v1/videos/${video.videoId}`)
  w.faults.fired('record_write', 'failed', 'M’s deleted mark', since)
  const image = crashImageOf(w.daemon.dataDir)
  w.faults.disarm()
  await w.stop()
  assert.notEqual(crashImageApiVideoDeletedAt(image, video.videoId), null, 'precondition: in the crash image V carries its deleted marker')
  assert.equal(probedRecord(crashImageRecords(image), video.mediaId)?.deletedAt, null, 'precondition: and M is not marked deleted')

  const started = await startFromImage(t, image)
  assert.equal(hasStoredFile(started.dataDir, video.mediaId), false, 'after the start M’s file is gone, with no orphan sweep run')
  assert.equal((await started.client.mediaRead(video.mediaId)).body.deleted, true, 'M reads deleted')
  const retrieve = await ApiClient.loopback(started.origin).get(`/v1/videos/${video.videoId}`)
  assert.deepEqual({ status: retrieve.status, code: (retrieve.body.error as { code?: string } | undefined)?.code }, { status: 404, code: 'not_found' }, 'V answers not_found')
})
