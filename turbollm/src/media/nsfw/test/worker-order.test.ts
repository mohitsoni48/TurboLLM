// The judge worker's schedule on one media host (MGNB-C-101; plan section 2, judge-worker.ts, judging-wants.ts and
// verdict-repository.ts): flow:mgnb-setting-off-no-judging, flow:mgnb-delete-while-judging and flow:mgnb-backlog-order.
// Each item has its own red value, so the fake classifier's record names the item it was given; the fake holds every
// frame until the test releases it, so the test decides when an item finishes instead of sleeping. Each part's worker
// log is judged by mgnb_worker_judge and the owner subscriber's notices by mgnb_notice_judge.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { captureDaemonLog } from '../../test/test-support/jobs-capture'
import type { MediaDaemon } from '../../test/test-support/media-daemon'
import { StorageProbe } from '../../test/test-support/storage-probe'
import { judgeNoticeLog, judgeWorkerLog, type NoticeEvent, verdictLinesOf } from './test-support/nsfw-judges'
import { bootNsfwDaemon, finalVerdict, nsfwStatus, type NsfwWorld, registerItem, runJob, setBlur, type VerdictFields, verdictNotice, verdictRead } from './test-support/nsfw-daemon'
import { solidImage } from './test-support/solid-png'
import { type LoggedItem, workerLogOf } from './test-support/worker-log'

const MINUTE_MS = 60_000
const PASS = { verdict: 'pass', violations: [] }

/** A bounded wait for something that must not happen (no further start, nothing judged): the only waits here. */
const QUIET_MS = 1500

function quiet(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, QUIET_MS))
}

function notices(w: NsfwWorld): NoticeEvent[] {
  return w.events.events
    .filter((e) => e.event === 'media.added' || e.event === 'media.verdict' || e.event === 'media.deleted')
    .map((e) => ({ type: e.event as NoticeEvent['type'], body: e.data as NoticeEvent['body'] }))
}

/** Registers one solid item per red value, one minute apart (oldest first), with the setting as it is; each is
 *  logged as available from the moment its register call answered, so the worker log never counts it as waiting
 *  before it existed. */
async function itemsMadeMinutesApart(w: NsfwWorld, reds: number[]): Promise<LoggedItem[]> {
  const base = Date.now() - reds.length * MINUTE_MS
  const items: LoggedItem[] = []
  for (const [index, red] of reds.entries()) {
    const createdAt = base + index * MINUTE_MS
    const id = await registerItem(w.daemon, solidImage(red), createdAt)
    items.push({ id, createdAt, availableMs: Date.now(), red })
  }
  return items
}

/** The verdict columns of a stored record, read through the shared read-only storage probe (TSUP-C-030.2). */
function storedVerdict(t: TestContext, daemon: MediaDaemon, mediaId: string): Record<string, unknown> | undefined {
  return StorageProbe.of(t, daemon).row<Record<string, unknown>>('SELECT nsfw_verdict, nsfw_reason, nsfw_classifier_version, nsfw_judged_at FROM media_items WHERE id = ?', mediaId)
}

test('MGNB-C-010.6 flow:mgnb-setting-off-no-judging with the setting off a new item stays pending and the classifier is never loaded; turning it on judges it', async (t) => {
  const w = await bootNsfwDaemon(t)
  const log = captureDaemonLog()
  t.after(() => log.restore())
  const startedAt = Date.now()

  const { mediaId } = await runJob(w, solidImage(229, 'flagged.png'))
  await quiet()

  assert.equal((await verdictRead(w.daemon, mediaId)).nsfw_verdict, 'pending')
  assert.deepEqual({ loads: w.classifier.loads.length, frames: w.classifier.frames.length }, { loads: 0, frames: 0 }, 'no load and no frame')
  assert.equal((await nsfwStatus(w.daemon)).classifier.state, 'off')
  const items = [{ id: mediaId, createdAt: startedAt, availableMs: startedAt, red: 229 }]
  assert.deepEqual(judgeWorkerLog(workerLogOf({ items, classifier: w.classifier, log, wanted: [], endMs: Date.now() })), PASS, 'wj-013/wj-014')

  await setBlur(w.daemon, true)
  assert.equal((await finalVerdict(w, mediaId)).nsfw_verdict, 'flagged', 'control: turning the setting on loads the classifier and judges the item')
  assert.equal(w.classifier.loads.length, 1)
})

test('MGNB-C-010.7 flow:mgnb-delete-while-judging an item deleted while it is judged gets no verdict, no media.verdict and no verdict log line; one deleted while queued is never started', async (t) => {
  const w = await bootNsfwDaemon(t)
  const log = captureDaemonLog()
  t.after(() => log.restore())
  await setBlur(w.daemon, true)
  const wantedFrom = Date.now()
  w.classifier.hold()

  const running = await runJob(w, solidImage(60, 'running.png'))
  const runningFrame = await w.classifier.waitForFrame((frame) => frame.red === 60, 'the running item’s frame')
  // Registered after the running frame started, possibly in the same millisecond: logged as available just after it.
  const queuedAt = Math.max(Date.now(), runningFrame.start + 1)
  const queued = await registerItem(w.daemon, solidImage(61, 'queued.png'))
  // The queued item goes first: deleting the running one first frees the worker, which may then rightly start the
  // still-queued item before the second delete arrives.
  const deleted: Record<string, number> = {}
  for (const id of [queued, running.mediaId]) {
    deleted[id] = Date.now()
    assert.equal((await w.daemon.client.deleteMedia(id)).status < 300, true, `deleting ${id}`)
  }
  w.classifier.open()
  const barrierAt = Date.now()
  const barrier = await registerItem(w.daemon, solidImage(62, 'barrier.png'))
  await verdictNotice(w.events, barrier)

  for (const id of [running.mediaId, queued]) {
    assert.equal((await w.daemon.client.mediaRead(id)).body.deleted, true, `${id} reads deleted`)
    assert.deepEqual(verdictLinesOf(log.entries, id), [], `no verdict line for ${id}`)
    assert.equal(w.events.events.some((e) => e.event === 'media.verdict' && e.data.id === id), false, `no media.verdict for ${id}`)
    const stored = storedVerdict(t, w.daemon, id)
    assert.deepEqual(
      { verdict: stored?.nsfw_verdict, reason: stored?.nsfw_reason || null, version: stored?.nsfw_classifier_version, judgedAt: stored?.nsfw_judged_at },
      { verdict: 'pending', reason: null, version: null, judgedAt: null },
      `the storage probe holds no verdict for ${id} (SF-11)`,
    )
  }
  assert.deepEqual(w.classifier.framesOfRed(61), [], 'the item deleted while queued was never started')
  assert.deepEqual(judgeNoticeLog({ events: notices(w) }), PASS, 'nj-003')
  const now = Date.now()
  const items = [
    { id: running.mediaId, createdAt: wantedFrom, availableMs: wantedFrom, red: 60 },
    { id: queued, createdAt: queuedAt, availableMs: queuedAt, red: 61 },
    { id: barrier, createdAt: barrierAt, availableMs: barrierAt, red: 62 },
  ]
  assert.deepEqual(judgeWorkerLog(workerLogOf({ items, classifier: w.classifier, log, deleted, wanted: [[wantedFrom, null]], endMs: now })), PASS, 'wj-010/wj-011')
})

test('MGNB-C-010.8 MGNB-C-010.9 MGNB-C-010.10 MGNB-C-010.11 flow:mgnb-backlog-order a backlog is judged newest first one at a time, a new item goes before the older rest, turning off stops starting, and turning on again judges only what is pending', async (t) => {
  const w = await bootNsfwDaemon(t)
  const log = captureDaemonLog()
  t.after(() => log.restore())
  const xs = await itemsMadeMinutesApart(w, [40, 41, 42])
  w.classifier.hold()
  const firstOn = Date.now()
  await setBlur(w.daemon, true)

  await w.classifier.waitForFrame((frame) => frame.red === 42, 'X3, the newest, started first')
  for (const x of xs) assert.equal((await verdictRead(w.daemon, x.id)).nsfw_verdict, 'pending', 'MGNB-C-010.8: every item reads pending until its own verdict')
  const n = await runJob(w, solidImage(43, 'new-job.png'))
  const nItem: LoggedItem = { id: n.mediaId, createdAt: Date.now(), availableMs: Date.now(), red: 43 }
  w.classifier.open()
  for (const item of [...xs, nItem]) await verdictNotice(w.events, item.id)

  assert.deepEqual(w.classifier.frames.map((frame) => frame.red), [42, 43, 41, 40], 'MGNB-C-010.8 newest first, MGNB-C-010.9 the job’s item right after X3')
  const partOne = workerLogOf({ items: [...xs, nItem], classifier: w.classifier, log, wanted: [[firstOn, null]], endMs: Date.now() })
  assert.deepEqual(judgeWorkerLog(partOne), PASS, 'part one: wj-001, wj-003, wj-012')
  const judgedBefore = new Map<string, VerdictFields>()
  for (const item of [...xs, nItem]) judgedBefore.set(item.id, await verdictRead(w.daemon, item.id))

  const firstOff = Date.now()
  await setBlur(w.daemon, false)
  const ys = await itemsMadeMinutesApart(w, [50, 51, 52])
  w.classifier.hold()
  const secondOn = Date.now()
  await setBlur(w.daemon, true)
  const y3Frame = await w.classifier.waitForFrame((frame) => frame.red === 52, 'Y3’s run started')
  // Wanted intervals are half-open and the off request goes out after Y3's frame started, possibly in the same ms.
  const secondOff = Math.max(Date.now(), y3Frame.start + 1)
  await setBlur(w.daemon, false)
  w.classifier.releaseNext()
  const y3 = await finalVerdict(w, ys[2].id)
  await quiet()

  assert.equal(y3.nsfw_verdict, 'safe', 'MGNB-C-010.10: Y3 finishes and gets its verdict')
  assert.deepEqual(w.classifier.framesOfRed(51).concat(w.classifier.framesOfRed(50)), [], 'MGNB-C-010.10: no further item started')
  for (const y of ys.slice(0, 2)) assert.equal((await verdictRead(w.daemon, y.id)).nsfw_verdict, 'pending', 'MGNB-C-010.10: the items not reached stay pending')

  const thirdOn = Date.now()
  await setBlur(w.daemon, true)
  w.classifier.open()
  for (const y of ys.slice(0, 2)) await verdictNotice(w.events, y.id)

  assert.deepEqual(w.classifier.frames.slice(4).map((frame) => frame.red), [52, 51, 50], 'MGNB-C-010.11: only Y2 and Y1 are judged again, newest first')
  judgedBefore.set(ys[2].id, y3)
  for (const [id, before] of judgedBefore) assert.deepEqual(await verdictRead(w.daemon, id), before, `MGNB-C-010.11: ${id} keeps its verdict, classifier version and judged time`)
  const wanted: [number, number | null][] = [[firstOn, firstOff], [secondOn, secondOff], [thirdOn, null]]
  const partTwo = workerLogOf({ items: [...xs, nItem, ...ys], classifier: w.classifier, log, wanted, endMs: Date.now() })
  assert.deepEqual(judgeWorkerLog(partTwo), PASS, 'part two: wj-005, wj-007, wj-008')
})
