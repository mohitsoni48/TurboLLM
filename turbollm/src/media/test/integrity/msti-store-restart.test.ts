// media-store-integrity: a daemon that stops or crashes part way through a store starts again with nothing of that
// store left, and keeps every item it had stored (MSTI-C-002.6, .7, .8, .12, MSTI-C-007.3, MSTI-C-102).
// flow:msti-restart-after-record-commit, flow:msti-restart-after-move, flow:msti-restart-job-saving,
// flow:msti-restart-keeps-items and flow:msti-restart-at-done-write (checks.md). A crash is the crash image of the
// harness: a copy of the data folder taken while the store is held at the named point, then a fresh daemon started on
// the copy; the original is closed without its result being read.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 src/media/test/integrity/msti-store-restart.test.ts
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { MediaRecord } from '../test-support/contract-client'
import { EventLog } from '../test-support/event-log'
import { crashImageOf, rebootOnDataDir } from '../test-support/progress-restart'
import { TestBackend } from '../test-support/test-backend'
import { NEGATIVE_WINDOW_MS, storedBefore } from './test-support/msti-attempt'
import { backendOutput, FIXTURE_FILES, sha256Hex, twoImageOutputs } from './test-support/msti-fixtures'
import { abandonOriginal, assertStoreJudged, bootMstiWorld, captureStore, captureStoreAfter, type MstiWorld, startFromImage } from './test-support/msti-world'
import type { StoreFault } from './test-support/store-judge'
import { crashImageRecords, hasStoredFile, recordOf } from './test-support/store-probe'

const LONG = { timeout: 180_000 }

type Started = Awaited<ReturnType<typeof startFromImage>>

/** Starts a fresh daemon on `image` with an owner subscriber opened at once; stopped when `t` ends. */
async function startWatched(t: TestContext, image: string): Promise<{ started: Started; events: EventLog }> {
  const started = await startFromImage(t, image)
  const events = EventLog.subscribe(started.origin)
  t.after(() => events.close())
  assert.equal(await events.opened, 200, 'the subscriber of the started daemon opened')
  return { started, events }
}

/** IDs that any media.added or media.deleted on `events` named. */
function noticed(events: EventLog): string[] {
  return events.events.flatMap((e) => (e.event === 'media.added' || e.event === 'media.deleted' ? [String(e.data.id)] : []))
}

/** Judges the started daemon's store against `before` for the attempt's media IDs. */
async function judgeStarted(started: Started, events: EventLog, judged: { store: 'registration' | 'job'; fault: StoreFault; answer: string; attempt: string[]; before: Awaited<ReturnType<typeof captureStore>> }, what: string): Promise<void> {
  await delay(NEGATIVE_WINDOW_MS)
  const after = await captureStoreAfter(started, events.named('media.added').map((e) => String(e.data.id)), judged.attempt)
  assertStoreJudged({ ...judged, after }, what)
}

async function heldRegistration(w: MstiWorld, hold: 'before_move' | 'after_move', origin = { kind: 'chat', ...w.message() }, requestKey?: string) {
  await storedBefore(w)
  const before = await captureStore(w.daemon)
  w.faults.arm({ hold, nth: 1 })
  const pending = w.daemon.client.register(FIXTURE_FILES.outputWithMetadata(), { origin, request_key: requestKey })
  pending.catch(() => {})
  const held = await w.faults.held()
  const image = crashImageOf(w.daemon.dataDir)
  await abandonOriginal(w)
  return { before, held, image, heldId: String(held.mediaId) }
}

test('MSTI-C-002.6 flow:msti-restart-after-record-commit a registration crashed after its record was written and before its file moved leaves nothing after the start (sj-018)', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MSTI-C-002.6')
  const run = await heldRegistration(w, 'before_move')
  const imaged = recordOf(crashImageRecords(run.image), run.heldId)
  assert.ok(imaged && !imaged.visible, `precondition: the crash image holds a not-visible record for ${run.heldId} (the window was reached): ${JSON.stringify(imaged)}`)
  assert.equal(hasStoredFile(run.image, run.heldId), false, 'precondition: its file is not in place in the crash image')

  const { started, events } = await startWatched(t, run.image)
  const read = await started.client.mediaRead(run.heldId)
  assert.ok(read.status !== 200 || read.body.deleted === true, `no read returns ${run.heldId}`)
  await judgeStarted(started, events, { store: 'registration', fault: 'restart_after_record', answer: 'none', attempt: [run.heldId], before: run.before }, 'restart after the record write')
  assert.deepEqual(noticed(events).filter((id) => id === run.heldId), [], 'no media.added or media.deleted names it')
})

test('MSTI-C-002.7 flow:msti-restart-after-move a registration crashed after its file moved leaves nothing after the start, and a retry with its request key stores exactly one new item (sj-020)', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MSTI-C-002.7')
  const origin = { kind: 'chat', ...w.message() }
  const key = randomUUID()
  const run = await heldRegistration(w, 'after_move', origin, key)
  assert.ok(hasStoredFile(run.image, run.heldId), 'precondition: the crash image holds the held item’s file in place')

  const { started, events } = await startWatched(t, run.image)
  await judgeStarted(started, events, { store: 'registration', fault: 'restart_after_move', answer: 'none', attempt: [run.heldId], before: run.before }, 'restart after the move')
  assert.equal(hasStoredFile(started.dataDir, run.heldId), false, 'media storage holds no file for it')

  const listedBefore = (await started.client.listAllPages()).flat()
  const retries = [await started.client.register(FIXTURE_FILES.outputWithMetadata(), { origin, request_key: key }), await started.client.register(FIXTURE_FILES.outputWithMetadata(), { origin, request_key: key })]
  for (const retry of retries) assert.equal(retry.status < 300, true, `the retry answered ${retry.status}`)
  const retried = retries[0]?.body as MediaRecord
  assert.notEqual(retried.id, run.heldId, 'the retry is stored with a new media ID')
  assert.equal(retries[1]?.body.id, retried.id, 'the retry sent twice answers the same item')
  const added = (await started.client.listAllPages()).flat().filter((id) => !listedBefore.includes(id))
  assert.deepEqual(added, [retried.id], 'exactly one new item is listed')
  assert.equal(sha256Hex((await started.client.mediaFile(retried.id)).bytes), sha256Hex(FIXTURE_FILES.outputWithMetadata().bytes), 'it reads byte-identical to output-with-metadata.png')
  await delay(NEGATIVE_WINDOW_MS)
  assert.equal(events.named('media.added').filter((e) => e.data.id === retried.id).length, 1, 'exactly one media.added names it')
})

for (const hold of [
  { hold: 'before_move', nth: 1 },
  { hold: 'after_move', nth: 1 },
  { hold: 'before_move', nth: 2 },
] as const) {
  test(`MSTI-C-002.8 flow:msti-restart-job-saving a two-output job crashed ${hold.hold.replace('_', ' ')} ${hold.nth} reads interrupted after the start with no item, file or temporary name of either output (sj-023)`, LONG, async (t) => {
    const w = await bootMstiWorld(t, 'MSTI-C-002.8')
    await storedBefore(w)
    const before = await captureStore(w.daemon)
    const since = w.faults.arm(hold)
    const job = await w.submit({ outputs: twoImageOutputs() }, { prompt: 'two foxes' })
    await w.faults.held()
    const image = crashImageOf(w.daemon.dataDir)
    const outputs = w.faults.mediaIds(since)
    await abandonOriginal(w)

    const { started, events } = await startWatched(t, image)
    const status = await started.client.status(job)
    assert.deepEqual({ state: status.body.state, media: status.body.media_ids }, { state: 'interrupted', media: [] }, 'the job reads interrupted with no media items')
    await judgeStarted(started, events, { store: 'job', fault: 'restart_during_save', answer: status.body.state, attempt: outputs, before }, `restart ${hold.hold} ${hold.nth}`)
  })
}

test('MSTI-C-002.12 flow:msti-restart-keeps-items after a clean restart and after a crash image start every stored item is listed and reads with the same bytes and record, and the summary is unchanged', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MSTI-C-002.12')
  const image = await w.jobEnd(await w.submit())
  const video = await w.jobEnd(await w.submit({ outputs: [backendOutput(FIXTURE_FILES.videoSmall())] }, { mode: 'text_to_video', prompt: 'a lighthouse at dusk' }))
  const registered = await w.register(FIXTURE_FILES.image4096())
  const ids = [...image.media_ids, ...video.media_ids, registered.body.id]
  assert.equal(ids.length, 3, 'two done jobs and one registration stored three items')
  const captured = await capturedItems(w.daemon.client, ids)
  const summary = (await w.daemon.client.summary()).body.total
  await w.stop()

  const restarted = await rebootOnDataDir(w.daemon.dataDir, { backends: { test: new TestBackend() } })
  t.after(() => restarted.stop())
  assert.deepEqual(await capturedItems(restarted.client, ids), captured, 'after a clean restart: the same records and bytes')
  assert.deepEqual((await restarted.client.summary()).body.total, summary, 'after a clean restart: the same summary')
  const listed = (await restarted.client.listAllPages()).flat()
  assert.deepEqual(ids.filter((id) => !listed.includes(id)), [], 'after a clean restart: every item is listed')

  const crashImage = crashImageOf(restarted.dataDir)
  const started = await startFromImage(t, crashImage)
  assert.deepEqual(await capturedItems(started.client, ids), captured, 'after a crash image start: the same records and bytes')
  assert.deepEqual((await started.client.summary()).body.total, summary, 'after a crash image start: the same summary')
  const listedAfterCrash = (await started.client.listAllPages()).flat()
  assert.deepEqual(ids.filter((id) => !listedAfterCrash.includes(id)), [], 'after a crash image start: every item is listed')
})

test('MSTI-C-007.3 flow:msti-restart-at-done-write a two-output job crashed at its done write reads interrupted after the start, with no item and no file of either output (sj-030)', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MSTI-C-007.3')
  await storedBefore(w)
  const before = await captureStore(w.daemon)
  const since = w.faults.arm({ crashImageAt: 'before_done_write', nth: 1 })
  const job = await w.submit({ outputs: twoImageOutputs() }, { prompt: 'two foxes' })
  const image = await w.faults.imaged()
  const log = w.faults.log.slice(since)
  const imagedAt = log.find((entry) => entry.outcome === 'imaged')?.at ?? Number.POSITIVE_INFINITY
  const moved = log.filter((entry) => entry.call === 'move' && entry.outcome === 'ran' && entry.at < imagedAt)
  assert.equal(moved.length, 2, `precondition: the crash image was taken at the done write, after both outputs’ moves: ${w.faults.describeLog()}`)
  const outputs = w.faults.mediaIds(since)
  await abandonOriginal(w)

  const { started, events } = await startWatched(t, image)
  const status = await started.client.status(job)
  assert.deepEqual({ state: status.body.state, media: status.body.media_ids }, { state: 'interrupted', media: [] }, 'the job reads interrupted with no media IDs')
  await judgeStarted(started, events, { store: 'job', fault: 'restart_at_done_write', answer: status.body.state, attempt: outputs, before }, 'restart at the done write')
  assert.deepEqual(outputs.filter((id) => hasStoredFile(started.dataDir, id)), [], 'media storage holds no file of either output')
  assert.deepEqual(noticed(events).filter((id) => outputs.includes(id)), [], 'no media.added or media.deleted names one')
})

/** Each item's record and the SHA-256 of its file, by media ID. */
async function capturedItems(client: Started['client'], ids: string[]): Promise<Record<string, { record: MediaRecord; sha256: string }>> {
  const items: Record<string, { record: MediaRecord; sha256: string }> = {}
  for (const id of ids) {
    const read = await client.mediaRead(id)
    assert.equal(read.status, 200, `${id} read ${read.status}`)
    items[id] = { record: read.body, sha256: sha256Hex((await client.mediaFile(id)).bytes) }
  }
  return items
}
