// media-store-integrity: a job reads done only together with readable items, and a job cancelled while it saves keeps
// none (MSTI-C-007.1, .2, .4, MSTI-C-008.3, MSTI-C-103). flow:msti-job-done-write-fails, flow:msti-job-read-while-saving
// and flow:msti-cancel-while-saving (checks.md); flow:msti-restart-at-done-write is in msti-store-restart.test.ts.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 src/media/test/integrity/msti-job-done.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { ReceivedEvent } from '../test-support/event-log'
import { afterAttempt, assertAttemptJudged, attempt } from './test-support/msti-attempt'
import { FIXTURE_FILES, largeImage, sha256Hex, twoImageOutputs } from './test-support/msti-fixtures'
import { addedSince, bootMstiWorld, type MstiWorld } from './test-support/msti-world'

const LONG = { timeout: 300_000 }
const BIG = { timeout: 900_000 }
const MOVE_DELAY_MS = 200
const POLL_MS = 5
const READ_RUNS = 20
const RACE_RUNS = 20
/** The race's cancel moments, from the first move to 600 ms after it, spread evenly so every run is reproducible. */
const RACE_STEP_MS = 600 / RACE_RUNS
const OUTPUT_SHA256 = [sha256Hex(FIXTURE_FILES.outputWithMetadata().bytes), sha256Hex(FIXTURE_FILES.outputSecond().bytes)]

function submitTwo(w: MstiWorld): Promise<string> {
  return w.submit({ outputs: twoImageOutputs() }, { prompt: 'two foxes' })
}

/** The media IDs a `mgen.job` notice names. */
function namedMedia(event: ReceivedEvent): string[] {
  const end = event.data.end as { media_ids?: string[] } | undefined
  return (event.data.media_ids as string[] | undefined) ?? end?.media_ids ?? []
}

test('MSTI-C-007.1 MSTI-C-007.2 flow:msti-job-done-write-fails a job whose done write fails does not read done, shows neither output and leaves no file (sj-026); the next job is stored', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MSTI-C-007.1')
  const run = await attempt(w, { fail: 'done_write', nth: 1 }, async () => w.jobEnd(await submitTwo(w)))
  w.faults.fired('done_write', 'failed', 'the job’s done write', run.since)
  const outputs = w.faults.movedIds(run.since)
  assert.equal(outputs.length, 2, `the fault log names both outputs’ moves: ${w.faults.describeLog()}`)

  await t.test('MSTI-C-007.1 the job is not done and no read, listing, summary or media.added shows an output', async () => {
    assert.notEqual(run.result.state, 'done', 'the job does not read done')
    assert.deepEqual(run.result.media_ids, [], 'and lists no media IDs')
    const { after } = await afterAttempt(w, run)
    assert.deepEqual(outputs.filter((id) => after.readable.includes(id) || after.listed.includes(id) || after.added.includes(id)), [], 'neither output is shown')
    assert.equal(after.summary_count, run.before.summary_count, 'the summary is unchanged')
  })
  await t.test('MSTI-C-007.2 right after the end, before any sweep, no file of either output and no new temporary name', () => {
    assert.deepEqual(outputs.filter((id) => run.rightAfter.files.includes(id)), [], 'no file of either output')
    assert.deepEqual(run.rightAfter.temp.filter((name) => !run.storageBefore.temp.includes(name)), [], 'no new temporary name')
  })
  await t.test('MSTI-C-007.1 MSTI-C-007.2 msti_store_judge sj-026', async () => {
    await assertAttemptJudged(w, run, { store: 'job', fault: 'done_write', answer: run.result.state, what: 'done write' })
  })
  await t.test('control: the next job ends done with both items shown (sj-002)', async () => {
    const control = await w.jobEnd(await submitTwo(w))
    assert.equal(control.state, 'done')
    const listed = (await w.daemon.client.listAllPages()).flat()
    assert.deepEqual(control.media_ids.filter((id) => !listed.includes(id)), [], 'both items are listed')
  })
})

/** One poll: the listing, then the job's state read after it. The job's done state and its items' visibility commit
 *  together, so an output listed while the later status read still says not done was listed before the job was done. */
interface Poll {
  listed: string[]
  state: string
  doneMediaIds: string[]
}

/** One job polled every 5 ms while it saves with slow moves; answers the polls that broke the two allowed shapes.
 *  `othersStored` answers the media IDs of stores other than the job that ran meanwhile; their moves are not the job's
 *  outputs. */
async function pollWhileSaving(w: MstiWorld, othersStored: () => Promise<string[]> = async () => []): Promise<string[]> {
  const since = w.faults.log.length
  const job = await submitTwo(w)
  const onDone = w.events.waitFor((e) => e.event === 'mgen.job' && e.data.id === job && e.data.state === 'done', `done of ${job}`, 60_000).then(async (event) => {
    const reads = await Promise.all(namedMedia(event).map(async (id) => ({ id, file: await w.daemon.client.mediaFile(id) })))
    return reads.flatMap(({ id, file }) => (file.status === 200 && OUTPUT_SHA256.includes(sha256Hex(file.bytes)) ? [] : [`the read of ${id} on the done event answered ${file.status}`]))
  })
  const polls: Poll[] = []
  const broken: string[] = []
  for (;;) {
    const listed = (await w.daemon.client.listAllPages()).flat()
    const status = (await w.daemon.client.status(job)).body
    polls.push({ listed, state: status.state, doneMediaIds: status.state === 'done' ? [...status.media_ids] : [] })
    if (status.state === 'done') broken.push(...(await unreadableOutputs(w, status.media_ids)))
    if (status.state === 'done' || status.state === 'failed' || status.state === 'cancelled' || status.state === 'interrupted') break
    await delay(POLL_MS)
  }
  const others = new Set(await othersStored())
  const outputs = w.faults.movedIds(since).filter((id) => !others.has(id))
  return [...broken, ...pollsOutsideAllowedShapes(polls, outputs), ...(await onDone)]
}

/** The done job's media IDs whose file read fails or differs from the scripted output at its position. */
async function unreadableOutputs(w: MstiWorld, mediaIds: string[]): Promise<string[]> {
  const broken: string[] = []
  for (const [index, id] of mediaIds.entries()) {
    const file = await w.daemon.client.mediaFile(id)
    if (file.status !== 200 || sha256Hex(file.bytes) !== OUTPUT_SHA256[index]) broken.push(`done but ${id} read ${file.status}`)
  }
  return broken
}

/** Each poll must either be not done and list none of the job's `outputs`, or be done naming exactly `outputs`. */
function pollsOutsideAllowedShapes(polls: Poll[], outputs: string[]): string[] {
  return polls.flatMap((poll) => {
    if (poll.state !== 'done') {
      const shown = outputs.filter((id) => poll.listed.includes(id))
      return shown.length > 0 ? [`${poll.state} with ${shown.join(', ')} listed`] : []
    }
    return [...poll.doneMediaIds].sort().join() === [...outputs].sort().join() ? [] : [`done naming ${poll.doneMediaIds.join(', ')}, outputs ${outputs.join(', ')}`]
  })
}

test('MSTI-C-007.4 flow:msti-job-read-while-saving in every poll while a job saves, either it is not done and lists no output, or it is done with both outputs readable whole; a read on the done event succeeds', LONG, async (t) => {
  const w = await bootMstiWorld(t, 'MSTI-C-007.4')
  w.faults.arm({ delayMovesMs: MOVE_DELAY_MS })
  const broken: string[] = []
  for (let run = 1; run <= READ_RUNS; run++) broken.push(...(await pollWhileSaving(w)).map((what) => `run ${run}: ${what}`))
  assert.deepEqual(broken, [], 'no poll outside the two allowed shapes')
})

test('MSTI-C-007.4 flow:msti-job-read-while-saving concurrency: the same while two large registrations store at the same time', BIG, async (t) => {
  const w = await bootMstiWorld(t, 'MSTI-C-007.4')
  w.faults.arm({ delayMovesMs: MOVE_DELAY_MS })
  const registrations = Promise.all([w.register(largeImage(1)), w.register(largeImage(2))])
  const broken = await pollWhileSaving(w, async () => {
    const answers = await registrations
    for (const answer of answers) assert.equal(answer.status, 201, `a registration answered ${answer.status}`)
    return answers.map((answer) => answer.body.id)
  })
  assert.deepEqual(broken, [], 'no poll outside the two allowed shapes')
})

for (const hold of [
  { hold: 'before_move', nth: 1 },
  { hold: 'after_move', nth: 1 },
  { hold: 'after_move', nth: 2 },
] as const) {
  test(`MSTI-C-008.3 flow:msti-cancel-while-saving a job cancelled while held ${hold.hold.replace('_', ' ')} ${hold.nth} ends cancelled and keeps neither output (sj-033)`, LONG, async (t) => {
    const w = await bootMstiWorld(t, 'MSTI-C-008.3')
    const run = await attempt(w, hold, async () => {
      const job = await submitTwo(w)
      await w.faults.held()
      const cancel = await w.daemon.client.cancel(job)
      w.faults.releaseAll()
      return { cancel: cancel.body.state, end: await w.jobEnd(job) }
    })
    const outputs = w.faults.mediaIds(run.since)
    assert.deepEqual({ cancel: run.result.cancel, state: run.result.end.state, media: run.result.end.media_ids }, { cancel: 'cancelled', state: 'cancelled', media: [] }, 'the cancel answer and the job read cancelled, with no media IDs')
    assert.deepEqual(outputs.filter((id) => run.rightAfter.files.includes(id)), [], 'right after the end, no file of either output')
    const after = await assertAttemptJudged(w, run, { store: 'job', fault: 'cancel_while_saving', answer: run.result.end.state, what: `cancel ${hold.hold} ${hold.nth}` })
    assert.deepEqual(outputs.filter((id) => after.added.includes(id) || after.listed.includes(id) || after.readable.includes(id)), [], 'no output is announced, listed or readable')
    assert.equal(after.summary_count, run.before.summary_count, 'nothing is counted')
  })
}

test('MSTI-C-008.3 flow:msti-cancel-while-saving race: a cancel sent at any moment from the first move to 600 ms after it ends cancelled with nothing kept, or done with both items and a cancel answer of done', BIG, async (t) => {
  const w = await bootMstiWorld(t, 'MSTI-C-008.3')
  w.faults.arm({ delayMovesMs: MOVE_DELAY_MS })
  const broken: string[] = []
  for (let run = 0; run < RACE_RUNS; run++) {
    const since = w.faults.log.length
    const mark = w.events.events.length
    const job = await submitTwo(w)
    while (!w.faults.log.slice(since).some((entry) => entry.call === 'move')) await delay(1)
    await delay(run * RACE_STEP_MS)
    const cancel = (await w.daemon.client.cancel(job)).body.state
    const end = await w.jobEnd(job)
    const outputs = w.faults.mediaIds(since)
    const listed = (await w.daemon.client.listAllPages()).flat()
    const kept = outputs.filter((id) => listed.includes(id) || addedSince(w.events, mark).includes(id))
    const cancelledClean = end.state === 'cancelled' && kept.length === 0
    const doneWhole = end.state === 'done' && cancel === 'done' && end.media_ids.length === 2 && end.media_ids.every((id) => listed.includes(id))
    if (!cancelledClean && !doneWhole) broken.push(`run ${run} (${Math.round(run * RACE_STEP_MS)} ms): cancel ${cancel}, end ${end.state}, kept ${kept.join(', ') || 'none'}`)
  }
  assert.deepEqual(broken, [], 'every run ended cancelled with nothing kept, or done whole')
})
