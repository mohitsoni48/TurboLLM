// media-store-integrity: the API's video delete goes through the store's one delete operation (MSTI-C-003.2, .4, .6,
// .10, .11, .12, MSTI-C-104), and a delete that arrives while the video's output is being saved keeps nothing
// (MSTI-C-008.1, .2, .4). flow:msti-api-delete-removes-file, flow:msti-api-delete-removal-fails and
// flow:msti-api-delete-while-saving (checks.md).
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 src/media/test/integrity/msti-api-delete.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { assertRefused } from '../../api/test/test-support/jobs-api'
import { captureDaemonLog } from '../test-support/jobs-capture'
import { runOrphanSweep } from '../test-support/store-fixture'
import { NEGATIVE_WINDOW_MS } from './test-support/msti-attempt'
import { type ApiStoreWorld, apiVideoScript, assertVideoDeleted, bootApiStoreWorld, completedVideo, createdVideo, LIGHTHOUSE } from './test-support/msti-api'
import { FIXTURE_FILES } from './test-support/msti-fixtures'
import { addedSince, assertStoreJudged, captureStore, captureStoreAfter } from './test-support/msti-world'
import { hasStoredFile, storedFileIds, tempNames } from './test-support/store-probe'

const LONG = { timeout: 180_000 }
/** MSTI-C-003.4: the notice arrives no later than 1 s after the answer. */
const NOTICE_DEADLINE_MS = 1_000
/** flow:msti-api-delete-while-saving: `wait: {seconds: 1}` before the hold is released. */
const DELETE_WAIT_MS = 1_000

async function summaryOf(w: ApiStoreWorld) {
  return (await w.daemon.client.summary()).body.total
}

function deletedNotices(w: ApiStoreWorld, mediaId: string) {
  return w.events.named('media.deleted').filter((e) => e.data.id === mediaId)
}

test('MSTI-C-003.2 MSTI-C-003.4 MSTI-C-003.6 flow:msti-api-delete-removes-file deleting a completed API video removes its file before the answer, announces it once within 1 s and counts one item and its bytes fewer (del-009)', LONG, async (t) => {
  const w = await bootApiStoreWorld(t, 'MSTI-C-003.2')
  const ungranted = w.ungranted().client
  const video = await completedVideo(w, ungranted)
  const before = await summaryOf(w)
  const answer = await ungranted.delete(`/v1/videos/${video.videoId}`)
  const answeredAt = Date.now()
  const atAnswer = hasStoredFile(w.daemon.dataDir, video.mediaId)
  assertVideoDeleted(answer, video.videoId, 'the delete')
  const after = await summaryOf(w)

  await t.test('MSTI-C-003.2 the file is gone when the answer arrives', () => {
    assert.equal(atAnswer, false, 'M’s file is not in media storage right after the answer, before any sweep')
  })
  await t.test('MSTI-C-003.4 exactly one media.deleted names M, no later than 1 s after the answer', async () => {
    const notice = await w.events.waitFor((e) => e.event === 'media.deleted' && e.data.id === video.mediaId, 'M’s media.deleted', NOTICE_DEADLINE_MS * 5)
    assert.ok(notice.at - answeredAt <= NOTICE_DEADLINE_MS, `the notice arrived ${notice.at - answeredAt} ms after the answer`)
    await delay(NEGATIVE_WINDOW_MS)
    assert.equal(deletedNotices(w, video.mediaId).length, 1, 'exactly one')
  })
  await t.test('MSTI-C-003.6 the summary counts one item and its bytes fewer', () => {
    assert.deepEqual(after, { count: before.count - 1, bytes: before.bytes - FIXTURE_FILES.apiVideo().bytes.length }, 'one item and 16707 bytes fewer')
  })
})

test('MSTI-C-003.10 MSTI-C-003.11 MSTI-C-003.12 flow:msti-api-delete-removal-fails an API video delete whose file removal fails still answers deleted, the item reads deleted, one log line names the failure, and the orphan sweep removes the file (del-013)', LONG, async (t) => {
  const w = await bootApiStoreWorld(t, 'MSTI-C-003.10')
  const ungranted = w.ungranted().client
  const video = await completedVideo(w, ungranted)
  const before = await summaryOf(w)
  const log = captureDaemonLog()
  t.after(() => log.restore())
  const since = w.faults.arm({ fail: 'remove', nth: 1 })
  const answer = await ungranted.delete(`/v1/videos/${video.videoId}`)
  const atAnswer = hasStoredFile(w.daemon.dataDir, video.mediaId)
  const retrieve = await ungranted.get(`/v1/videos/${video.videoId}`)
  const repeat = await ungranted.delete(`/v1/videos/${video.videoId}`)
  const read = await w.daemon.client.mediaRead(video.mediaId)
  const after = await summaryOf(w)
  await delay(NEGATIVE_WINDOW_MS)
  log.restore()
  const lines = [...log.lines]
  w.faults.disarm()
  const [failed] = w.faults.fired('remove', 'failed', 'the removal of M’s file', since)
  assert.equal(failed?.mediaId, video.mediaId, 'the failed removal was M’s file')

  await t.test('MSTI-C-003.10 the delete answers deleted, never a server error; retrieve and a repeat answer not_found', () => {
    assertVideoDeleted(answer, video.videoId, 'the delete with the removal failing')
    assertRefused(retrieve, { status: 404, code: 'not_found' }, 'the retrieve afterwards')
    assertRefused(repeat, { status: 404, code: 'not_found' }, 'the repeated delete')
  })
  await t.test('MSTI-C-003.11 one media.deleted, M reads deleted, one item fewer, and the file is left to the orphan sweep', async () => {
    assert.equal(deletedNotices(w, video.mediaId).length, 1, 'exactly one media.deleted names M')
    assert.equal(read.body.deleted, true, 'M reads deleted')
    assert.equal(after.count, before.count - 1, 'the summary counts one item fewer')
    assert.equal(atAnswer, true, 'M’s file is in place at the answer')
    await runOrphanSweep(w.daemon, 0)
    assert.equal(hasStoredFile(w.daemon.dataDir, video.mediaId), false, 'after the grace period the sweep removed it')
  })
  await t.test('MSTI-C-003.12 exactly one log line names M and the failed removal, and none holds the prompt', () => {
    const named = lines.filter((line) => line.includes(video.mediaId) && /EIO|i\/o error|remov/i.test(line))
    assert.equal(named.length, 1, `one line names M and the failure: ${JSON.stringify(named)}`)
    assert.deepEqual(lines.filter((line) => line.includes(LIGHTHOUSE)), [], 'no line holds the prompt')
  })
  await t.test('control: a second video deleted with no fault has its file removed before the answer and writes no removal failure line', async () => {
    const second = await completedVideo(w, ungranted)
    const control = captureDaemonLog()
    try {
      assertVideoDeleted(await ungranted.delete(`/v1/videos/${second.videoId}`), second.videoId, 'the control delete')
      assert.equal(hasStoredFile(w.daemon.dataDir, second.mediaId), false, 'its file is gone at the answer')
    } finally {
      control.restore()
    }
    assert.deepEqual(control.lines.filter((line) => line.includes(second.mediaId) && /EIO|i\/o error|fail/i.test(line)), [], 'no removal failure line')
  })
})

for (const hold of ['before_move', 'after_move'] as const) {
  test(`MSTI-C-008.1 MSTI-C-008.2 MSTI-C-008.4 flow:msti-api-delete-while-saving a video deleted while its output is held ${hold === 'before_move' ? 'before' : 'after'} its move answers deleted and keeps no item, file or temporary name (sj-033)`, LONG, async (t) => {
    const w = await bootApiStoreWorld(t, 'MSTI-C-008.1')
    await w.fixture.registerUnder(w.fixture.answer(await w.fixture.chat('E')), FIXTURE_FILES.outputSecond())
    const before = await captureStore(w.daemon)
    const storageBefore = { files: storedFileIds(w.daemon.dataDir), temp: tempNames(w.daemon.dataDir) }
    const mark = w.events.events.length
    const ungranted = w.ungranted().client
    const since = w.faults.arm({ hold, nth: 1 })
    const videoId = await createdVideo(w, ungranted, apiVideoScript())
    await w.faults.held()
    const pending = ungranted.delete(`/v1/videos/${videoId}`)
    await delay(DELETE_WAIT_MS)
    w.faults.releaseAll()
    const answer = await pending
    const rightAfter = { files: storedFileIds(w.daemon.dataDir), temp: tempNames(w.daemon.dataDir) }
    const output = w.faults.mediaIds(since)
    const apiList = (await w.daemon.client.listAllPages({ origin: 'api' })).flat()
    const allList = (await w.daemon.client.listAllPages()).flat()
    const summary = (await w.daemon.client.summary()).body.total.count
    const content = await ungranted.get(`/v1/videos/${videoId}/content`)
    await w.events.waitForEnd(videoId, 60_000)
    const status = (await w.daemon.client.status(videoId)).body

    await t.test('MSTI-C-008.4 the delete answers deleted and the content answers not_found', () => {
      assertVideoDeleted(answer, videoId, 'the delete during the save')
      assertRefused(content, { status: 404, code: 'not_found' }, 'the content afterwards')
    })
    await t.test('MSTI-C-008.1 no listing holds the output, the summary is unchanged and no media.added names it', async () => {
      assert.deepEqual(output.filter((id) => apiList.includes(id) || allList.includes(id)), [], 'neither the api listing nor the full listing holds it')
      assert.equal(summary, before.summary_count, 'the summary equals its before value')
      await delay(NEGATIVE_WINDOW_MS)
      assert.deepEqual(addedSince(w.events, mark).filter((id) => output.includes(id)), [], 'no media.added names it')
    })
    await t.test('MSTI-C-008.2 right after the answer, before any sweep, no file of the output and no new temporary name', () => {
      assert.deepEqual(output.filter((id) => rightAfter.files.includes(id)), [], 'no file of the output')
      assert.deepEqual(rightAfter.temp.filter((name) => !storageBefore.temp.includes(name)), [], 'no new temporary name')
    })
    await t.test('MSTI-C-008.1 MSTI-C-008.2 the job reads cancelled with no media, and msti_store_judge sj-033', async () => {
      assert.deepEqual({ state: status.state, media: status.media_ids }, { state: 'cancelled', media: [] }, 'the job reads cancelled with no media IDs')
      const after = await captureStoreAfter(w.daemon, addedSince(w.events, mark), output)
      assertStoreJudged({ store: 'job', fault: 'cancel_while_saving', answer: status.state, attempt: output, before, after }, `delete while held ${hold}`)
    })
  })
}
