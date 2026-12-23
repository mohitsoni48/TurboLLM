// media-store-integrity: a store that fails part way leaves nothing behind, and nothing is shown before it can be read
// (MSTI-C-002, MSTI-C-101). flow:msti-register-record-write-fails, flow:msti-register-move-fails,
// flow:msti-job-record-write-fails, flow:msti-job-second-move-fails, flow:msti-sweep-during-store,
// flow:msti-listing-during-stores, flow:msti-added-after-readable and flow:msti-register-retry-during-store
// (checks.md), each judged by msti_store_judge where the method says so.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 src/media/test/integrity/msti-store-faults.test.ts
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { runOrphanSweep } from '../test-support/store-fixture'
import { afterAttempt, assertAttemptJudged, attempt, NEGATIVE_WINDOW_MS, storedBefore } from './test-support/msti-attempt'
import { FIXTURE_FILES, largeImage, sha256Hex, twoImageOutputs } from './test-support/msti-fixtures'
import { addedSince, bootMstiWorld, type MstiWorld, registrationAnswer } from './test-support/msti-world'
import type { Fault } from './test-support/store-faults'
import { hasStoredFile } from './test-support/store-probe'

const LONG = { timeout: 180_000 }
const BIG = { timeout: 600_000 }
const POLL_MS = 10
const MOVE_DELAY_MS = 200
/** MSTI-C-002.10 holds this many moves into place, one after another, and reads each item while its move is held. */
const HELD_MOVES = 3
const ARRIVAL_DEADLINE_MS = 60_000
const FOX_SHA256 = sha256Hex(FIXTURE_FILES.outputWithMetadata().bytes)

async function registrationWithRecordFault(w: MstiWorld, nth: 1 | 2) {
  const run = await attempt(w, { fail: 'record_write', nth }, () => w.register(FIXTURE_FILES.outputWithMetadata()))
  const listed = (await w.daemon.client.listAllPages()).flat()
  const summary = (await w.daemon.client.summary()).body.total.count
  w.faults.fired('record_write', 'failed', `record write ${nth}`, run.since)
  return { ...run, listed, summary }
}

/** Media IDs whose move into place the fault log shows held and not yet released. Only the test releases a hold, so
 *  until it does each of these moves is in flight whatever the timing. */
function movesHeld(w: MstiWorld): string[] {
  const held = new Map<string, boolean>()
  for (const entry of w.faults.log) {
    if (entry.call !== 'move' || !entry.mediaId) continue
    if (entry.outcome === 'held') held.set(entry.mediaId, true)
    if (entry.outcome === 'released') held.set(entry.mediaId, false)
  }
  return [...held].flatMap(([id, isHeld]) => (isHeld ? [id] : []))
}

/** Media IDs whose delayed move into place the fault log shows not yet run. A read sent now may be answered after the
 *  move completes, so a read that finds the item counts only if the move's completion is logged after its answer. */
function movesDelayed(w: MstiWorld): string[] {
  const delayed = new Map<string, boolean>()
  for (const entry of w.faults.log) {
    if (entry.call !== 'move' || !entry.mediaId) continue
    if (entry.outcome === 'delayed') delayed.set(entry.mediaId, true)
    if (entry.outcome === 'ran') delayed.set(entry.mediaId, false)
  }
  return [...delayed].flatMap(([id, isDelayed]) => (isDelayed ? [id] : []))
}

/** Reads the file of each of the next `count` items `media.added` names, as soon as its notice arrives. */
async function readEachOnArrival(w: MstiWorld, mark: number, count: number): Promise<{ id: string; status: number; sha256: string; arrivedAt: number }[]> {
  const handled = new Set<string>()
  const reads: Promise<{ id: string; status: number; sha256: string; arrivedAt: number }>[] = []
  for (let n = 0; n < count; n++) {
    const notice = await w.events.waitFor((e) => e.event === 'media.added' && !handled.has(String(e.data.id)) && w.events.events.indexOf(e) >= mark, `media.added ${n + 1}`, ARRIVAL_DEADLINE_MS)
    const id = String(notice.data.id)
    const arrivedAt = performance.now()
    handled.add(id)
    reads.push(w.daemon.client.mediaFile(id).then((file) => ({ id, status: file.status, sha256: sha256Hex(file.bytes), arrivedAt })))
  }
  return Promise.all(reads)
}

/** The fault-log time at which `mediaId`'s move into place completed, or null. */
function moveCompletedAt(w: MstiWorld, mediaId: string): number | null {
  return w.faults.log.find((entry) => entry.call === 'move' && entry.mediaId === mediaId && entry.outcome === 'ran')?.at ?? null
}

test('MSTI-C-002.1 MSTI-C-002.2 flow:msti-register-record-write-fails a registration whose record write fails is refused, leaves no file and shows nothing (sj-005)', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MSTI-C-002.1')
  const run = await registrationWithRecordFault(w, 1)

  await t.test('MSTI-C-002.1 refused, and media storage holds no file it did not hold before', () => {
    assert.ok(run.result.status >= 400, `the registration answered ${run.result.status} ${JSON.stringify(run.result.body).slice(0, 200)}`)
    assert.equal(typeof (run.result.body as { id?: unknown }).id, 'undefined', 'the refusal carries no media item')
    assert.deepEqual(run.rightAfter, run.storageBefore, 'right after the refusal, before any sweep: the same files and temporary names as before')
  })
  await t.test('MSTI-C-002.2 no item listed, the summary unchanged and no media.added', () => {
    assert.deepEqual(run.listed, run.before.listed, 'the listing equals its before value')
    assert.equal(run.summary, run.before.summary_count, 'the summary count equals its before value')
  })
  await t.test('MSTI-C-002.1 MSTI-C-002.2 msti_store_judge sj-005', async () => {
    await assertAttemptJudged(w, run, { store: 'registration', fault: 'record_write', answer: registrationAnswer(run.result), what: 'record write 1' })
    assert.deepEqual(addedSince(w.events, run.mark), [], 'no media.added since arming')
  })
})

test('MSTI-C-002.1 MSTI-C-002.2 flow:msti-register-record-write-fails variant nth 2: the write that makes the record visible fails, with the same observations (sj-010)', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MSTI-C-002.1')
  const run = await registrationWithRecordFault(w, 2)
  assert.ok(run.result.status >= 400, `the registration answered ${run.result.status} ${JSON.stringify(run.result.body).slice(0, 200)}`)
  assert.deepEqual(run.rightAfter, run.storageBefore, 'MSTI-C-002.1 no file left behind')
  assert.deepEqual(run.listed, run.before.listed, 'MSTI-C-002.2 the listing is unchanged')
  assert.equal(run.summary, run.before.summary_count, 'MSTI-C-002.2 the summary is unchanged')
  await assertAttemptJudged(w, run, { store: 'registration', fault: 'visibility_write', answer: registrationAnswer(run.result), what: 'record write 2' })
  assert.deepEqual(addedSince(w.events, run.mark), [], 'MSTI-C-002.2 no media.added')
})

test('MSTI-C-002.1 MSTI-C-002.2 flow:msti-register-record-write-fails boundary: with no fault the registration is stored and shown (sj-001)', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MSTI-C-002.1')
  const run = await attempt(w, null, () => w.register(FIXTURE_FILES.outputWithMetadata()))
  assert.equal(run.result.status, 201, `the registration answered ${run.result.status}`)
  await assertAttemptJudged(w, run, { store: 'registration', fault: 'none', answer: registrationAnswer(run.result), what: 'no fault' }, [run.result.body.id])
})

test('MSTI-C-002.1 MSTI-C-002.2 flow:msti-register-record-write-fails concurrency: of two registrations sent together with one record write failing, one is refused and leaves nothing, the other is stored and shown', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MSTI-C-002.1')
  const run = await attempt(w, { fail: 'record_write', nth: 1 }, () => Promise.all([w.register(FIXTURE_FILES.outputWithMetadata()), w.register(FIXTURE_FILES.image4096())]))
  const answers = run.result
  const stored = answers.filter((answer) => answer.status === 201)
  assert.deepEqual(answers.map((answer) => answer.status >= 400).sort(), [false, true], `exactly one is refused: ${answers.map((a) => a.status)}`)
  const kept = stored[0]?.body.id
  const { ids, after } = await afterAttempt(w, run)
  assert.ok(kept && after.listed.includes(kept) && after.readable.includes(kept) && after.added.includes(kept), 'the other is stored and shown')
  const refusedIds = ids.filter((id) => id !== kept)
  assert.deepEqual(refusedIds.filter((id) => after.files.includes(id) || after.records.includes(id) || after.readable.includes(id) || after.added.includes(id)), [], 'nothing of the refused one remains')
  assert.deepEqual(after.temp.filter((name) => !run.before.temp.includes(name)), [], 'no temporary name remains')
})

test('MSTI-C-002.3 flow:msti-register-move-fails a registration whose move into place fails is refused and leaves neither a record nor a file (sj-011)', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MSTI-C-002.3')
  const run = await attempt(w, { fail: 'move', nth: 1 }, () => w.register(FIXTURE_FILES.outputWithMetadata()))
  const [failed] = w.faults.fired('move', 'failed', 'the move into place', run.since)
  assert.ok(run.result.status >= 400 && (run.result.body as { id?: unknown }).id === undefined, `refused with no item: ${run.result.status}`)
  const read = await w.daemon.client.mediaRead(String(failed?.mediaId))
  assert.ok(read.status !== 200 || read.body.deleted === true, `no item is read for ${failed?.mediaId}: ${read.status}`)
  const after = await assertAttemptJudged(w, run, { store: 'registration', fault: 'move', answer: registrationAnswer(run.result), what: 'move 1' })
  assert.equal(after.records.includes(String(failed?.mediaId)), false, 'the record table holds no record for it')
})

test('MSTI-C-002.4 flow:msti-job-record-write-fails a job whose record write fails does not end done, lists no item and leaves no file (sj-014); the next job is stored', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MSTI-C-002.4')
  const run = await attempt(w, { fail: 'record_write', nth: 1 }, async () => w.jobEnd(await w.submit()))
  w.faults.fired('record_write', 'failed', 'the job’s record write', run.since)
  assert.notEqual(run.result.state, 'done', 'the job does not end done')
  assert.deepEqual(run.result.media_ids, [], 'and lists no media items')
  assert.deepEqual(run.rightAfter.files.filter((id) => !run.storageBefore.files.includes(id)), [], 'no file of its output')
  assert.deepEqual(run.rightAfter.temp.filter((name) => !run.storageBefore.temp.includes(name)), [], 'no new temporary name')
  await assertAttemptJudged(w, run, { store: 'job', fault: 'record_write', answer: run.result.state, what: 'job record write' })

  const control = await w.jobEnd(await w.submit())
  assert.equal(control.state, 'done', 'control: the next job ends done')
  assert.ok((await w.daemon.client.listAllPages()).flat().includes(control.media_ids[0] ?? ''), 'control: with its item shown')
})

for (const nth of [2, 1] as const) {
  test(`MSTI-C-002.5 flow:msti-job-second-move-fails ${nth === 2 ? '' : 'variant nth 1: '}a two-output job whose move ${nth} fails does not end done and keeps neither output (sj-016)`, LONG, async (t) => {
    const w = await bootMstiWorld(t, 'MSTI-C-002.5')
    const run = await attempt(w, { fail: 'move', nth }, async () => w.jobEnd(await w.submit({ outputs: twoImageOutputs() }, { prompt: 'two foxes' })))
    w.faults.fired('move', 'failed', `move ${nth}`, run.since)
    if (nth === 2) w.faults.fired('move', 'ran', 'the first output’s move', run.since)
    assert.notEqual(run.result.state, 'done', 'the job does not end done')
    const after = await assertAttemptJudged(w, run, { store: 'job', fault: 'move', answer: run.result.state, what: `move ${nth}` })
    const outputs = w.faults.mediaIds(run.since)
    assert.deepEqual(outputs.filter((id) => after.listed.includes(id) || after.readable.includes(id) || after.added.includes(id) || after.files.includes(id)), [], 'no item or file of either output')
    assert.equal(after.summary_count, run.before.summary_count, 'nothing counted')
  })
}

for (const hold of ['after_move', 'before_move'] as const) {
  test(`MSTI-C-002.9 flow:msti-sweep-during-store an orphan sweep run while a registration is held ${hold === 'after_move' ? 'after' : 'before'} its move leaves the stored item readable with its bytes`, BIG, async (t) => {
    const w = await bootMstiWorld(t, 'MSTI-C-002.9')
    const image = largeImage(1)
    const since = w.faults.arm({ hold, nth: 1 })
    const pending = w.register(image)
    const held = await w.faults.held()
    await runOrphanSweep(w.daemon, 0)
    const sweptAt = performance.now()
    w.faults.releaseAll()
    const answer = await pending
    assert.ok(held.at < sweptAt, 'the sweep ran while the registration was held')
    assert.equal(answer.status, 201, `the registration answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 200)}`)
    const read = await w.daemon.client.mediaFile(answer.body.id)
    assert.equal(read.status, 200, `the file read answered ${read.status}`)
    assert.equal(sha256Hex(read.bytes), sha256Hex(image.bytes), 'its bytes are image-8mib-1.png')
    assert.ok(hasStoredFile(w.daemon.dataDir, answer.body.id), 'media storage holds its file after the sweep')
    assert.ok(w.faults.mediaIds(since).includes(answer.body.id), 'the held move was this registration’s')
  })
}

test('MSTI-C-002.10 flow:msti-listing-during-stores while six registrations and a two-output job store with slow moves, every listed item reads whole and no item is read before its move completed', BIG, async (t) => {
  const w = await bootMstiWorld(t, 'MSTI-C-002.10')
  const files = ([1, 2, 3, 4, 5, 6] as const).map((n) => largeImage(n))
  const expected = new Map<string, string>()
  const before = (await w.daemon.client.listAllPages()).flat()
  const since = w.faults.arm({ delayMovesMs: MOVE_DELAY_MS })
  w.faults.arm({ hold: 'before_move', nth: 1 })
  let ended = false
  const calls = Promise.all([...files.map((file) => w.register(file)), w.submit({ outputs: twoImageOutputs() }, { prompt: 'two foxes' }).then((job) => w.jobEnd(job))]).finally(() => {
    ended = true
  })
  const reads: { id: string; sha256: string }[] = []
  const violations: string[] = []
  const readWhileHeld = new Set<string>()
  const released = new Set<string>()
  const readWhileDelayed: { id: string; answeredAt: number }[] = []
  let holdsArmed = 1
  while (!ended) {
    const listed = (await w.daemon.client.listAllPages()).flat()
    const summary = (await w.daemon.client.summary()).body.total.count
    const next = (await w.daemon.client.listAllPages()).flat()
    if (summary > next.length) violations.push(`a summary of ${summary} before a listing of ${next.length}`)
    for (const id of listed.filter((item) => !before.includes(item))) {
      const file = await w.daemon.client.mediaFile(id)
      if (file.status !== 200) violations.push(`listed ${id} read ${file.status}`)
      else reads.push({ id, sha256: sha256Hex(file.bytes) })
    }
    let held = movesHeld(w).filter((id) => !released.has(id))
    if (held.length > 0 && held.every((id) => readWhileHeld.has(id))) {
      w.faults.releaseAll()
      for (const id of held) released.add(id)
      held = []
      if (holdsArmed < HELD_MOVES) {
        w.faults.arm({ hold: 'before_move', nth: 1 })
        holdsArmed++
      }
    }
    for (const id of held) {
      const read = await w.daemon.client.mediaRead(id)
      if (read.status === 200 && read.body.deleted !== true) violations.push(`${id} was read before its move completed`)
      readWhileHeld.add(id)
    }
    for (const id of movesDelayed(w)) {
      const read = await w.daemon.client.mediaRead(id)
      if (read.status === 200 && read.body.deleted !== true) readWhileDelayed.push({ id, answeredAt: performance.now() })
    }
    await delay(POLL_MS)
  }
  const answers = await calls
  for (const [index, answer] of answers.slice(0, 6).entries()) {
    const registered = answer as { status: number; body: { id: string } }
    assert.equal(registered.status, 201, `registration ${index + 1} answered ${registered.status}`)
    expected.set(registered.body.id, sha256Hex(files[index]?.bytes ?? new Uint8Array()))
  }
  for (const id of (await w.daemon.client.listAllPages()).flat().filter((item) => !before.includes(item) && !expected.has(item))) {
    expected.set(id, sha256Hex((await w.daemon.client.mediaFile(id)).bytes))
  }
  for (const { id, answeredAt } of readWhileDelayed) {
    const completed = moveCompletedAt(w, id)
    if (completed === null || completed > answeredAt) violations.push(`${id} was read before its move completed`)
  }
  for (const read of reads) if (expected.get(read.id) !== read.sha256) violations.push(`${read.id} read with a hash other than its final one`)
  assert.deepEqual(violations, [], 'every listed item read whole, summaries never ran ahead, and no item was read before its move completed')
  assert.equal(expected.size, 8, 'exactly 8 new items')
  assert.ok(readWhileHeld.size >= 1, `at least one move was held and its item read while held: ${w.faults.describeLog()}`)
  assert.ok(w.faults.mediaIds(since).length >= 8, 'the moves went through the injector')
})

test('MSTI-C-002.11 flow:msti-added-after-readable each media.added arrives after its item’s move completed, and a file read made on its arrival succeeds with the stored bytes', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MSTI-C-002.11')
  const mark = w.events.events.length
  const arrivals = readEachOnArrival(w, mark, 3)
  w.faults.arm({ delayMovesMs: MOVE_DELAY_MS })
  const job = await w.submit({ outputs: twoImageOutputs() }, { prompt: 'two foxes' })
  const registered = await w.register(FIXTURE_FILES.outputSecond())
  const end = await w.jobEnd(job)
  await delay(NEGATIVE_WINDOW_MS)
  const added = addedSince(w.events, mark)
  assert.deepEqual([...added].sort(), [...end.media_ids, registered.body.id].sort(), 'three media.added, one per item')
  const expected = new Map([[end.media_ids[0], sha256Hex(FIXTURE_FILES.outputWithMetadata().bytes)], [end.media_ids[1], sha256Hex(FIXTURE_FILES.outputSecond().bytes)], [registered.body.id, sha256Hex(FIXTURE_FILES.outputSecond().bytes)]])
  for (const read of await arrivals) {
    assert.equal(read.status, 200, `the read of ${read.id} on its notice answered ${read.status}`)
    assert.equal(read.sha256, expected.get(read.id), `${read.id} read with its stored bytes`)
    const completed = moveCompletedAt(w, read.id)
    assert.ok(completed !== null && completed <= read.arrivedAt, `${read.id}'s notice arrived after its move completed`)
  }
})

for (const hold of ['before_move', 'after_move'] as const) {
  test(`MSTI-C-002.14 flow:msti-register-retry-during-store a retry with the same request key while the first registration is held ${hold === 'before_move' ? 'before' : 'after'} its move never answers an item that cannot be read`, LONG, async (t) => {
    const w = await bootMstiWorld(t, 'MSTI-C-002.14')
    await storedBefore(w)
    const key = randomUUID()
    const since = w.faults.arm({ hold, nth: 1 } satisfies Fault)
    const firstPending = w.register(FIXTURE_FILES.outputWithMetadata(), { requestKey: key })
    const held = await w.faults.held()
    const retryPending = w.register(FIXTURE_FILES.outputWithMetadata(), { requestKey: key }).then(async (retry) => {
      const answeredAt = performance.now()
      const read = retry.status < 300 ? await w.daemon.client.mediaRead(retry.body.id) : null
      return { retry, answeredAt, read }
    })
    await delay(NEGATIVE_WINDOW_MS)
    w.faults.releaseAll()
    const { retry, answeredAt, read } = await retryPending
    const first = await firstPending
    if (retry.status < 300) {
      assert.ok(read && read.status === 200 && read.body.deleted !== true, `the retry answered item ${retry.body.id}, and a read sent at once returned it not deleted: ${read?.status}`)
      const completed = moveCompletedAt(w, String(held.mediaId))
      assert.ok(retry.body.id !== held.mediaId || (completed !== null && completed <= answeredAt), 'the retry never carried H before H’s move completed')
    }
    assert.equal(first.status, 201, `the first registration answered ${first.status}`)
    assert.equal(sha256Hex((await w.daemon.client.mediaFile(first.body.id)).bytes), FOX_SHA256, 'the first reads byte-identical to output-with-metadata.png')
    assert.ok(w.faults.mediaIds(since).includes(String(held.mediaId)), 'the held move was the first registration’s')
  })
}
