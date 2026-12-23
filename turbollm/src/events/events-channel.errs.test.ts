// flow:errs-channel-relay-closed, flow:errs-channel-reopen, flow:errs-channel-early-leave and
// contract:errs-channel-single-end (checks.md): event channel connections on a running media test daemon through the
// channel driver, timelines judged by errs_channel_end, warn lines read from the one shared daemon log capture.
//
// Run: TURBOLLM_CORE_PATH=<core stub> npx tsx --test --test-concurrency=1 src/events/events-channel.errs.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MAX_PENDING_EVENTS, MAX_PENDING_NOTICES } from '../media/events/media-relay'
import { captureDaemonLog } from '../media/test/test-support/jobs-capture'
import { textToImage } from '../media/test/test-support/media-daemon'
import { judgeChannelEnd } from '../test/test-support/errs/channel-end'
import { type ChannelConnection, ChannelRig, type SubscriberCounts } from '../test/test-support/errs/channel-driver'
import { assertDaemonWarnLines, PLANTED } from '../test/test-support/errs/warn-lines'

const KEEP_ALIVE_MS = 200
/** Notices offered past the bound: one more than the bound, plus the writes already handed to the stream when the
 *  page stopped reading. */
const PAST_NOTICE_BOUND = MAX_PENDING_NOTICES + 5
const SNAPSHOT_FAILURE = 'errs forced snapshot failure'

type Cause = 'backlog' | 'write_failure' | 'snapshot_failure'

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** The page stops reading (the daemon's writes wait) while the relay is closed by `cause`. */
function closeRelay(rig: ChannelRig, cause: Cause): void {
  if (cause === 'backlog') {
    for (let i = 0; i < PAST_NOTICE_BOUND; i++) rig.publish('media.added', { id: `errs-notice-${i}` })
  } else if (cause === 'write_failure') {
    rig.publish('errs.test', { contents: PLANTED.content, size: 1n })
  } else {
    rig.failSnapshotOnce(SNAPSHOT_FAILURE)
    for (let i = 0; i < MAX_PENDING_EVENTS + 5; i++) rig.publish('mgen.job', { id: `errs-job-${i}` })
  }
}

interface ClosedRun {
  before: SubscriberCounts
  whileOpen: SubscriberCounts
  after: SubscriberCounts
  timeline: string[]
}

/** flow:errs-channel-relay-closed for one cause; `then` runs on the ended connection before teardown. */
async function relayClosed(cause: Cause, then?: (rig: ChannelRig, page: ChannelConnection) => Promise<void>): Promise<ClosedRun> {
  const rig = await ChannelRig.boot(KEEP_ALIVE_MS)
  try {
    const before = rig.counts()
    const page = await rig.open()
    await page.readUntil((m) => m.event === 'mgen.snapshot', 'the first media snapshot')
    const whileOpen = rig.counts()
    closeRelay(rig, cause)
    await page.untilEnded(10_000)
    await wait(5 * KEEP_ALIVE_MS)
    rig.bus.emit('conversations')
    await wait(50)
    const after = rig.counts()
    const timeline = [...rig.timeline]
    await then?.(rig, page)
    return { before, whileOpen, after, timeline }
  } finally {
    await rig.stop()
  }
}

function assertReleased(run: ClosedRun, what: string): void {
  assert.equal(run.whileOpen.bus, run.before.bus + 1, `${what}: the connection held one bus subscription while open`)
  assert.equal(run.after.bus, run.whileOpen.bus - 1, `${what}: one bus subscriber fewer than while open`)
  assert.equal(run.after.bus, run.before.bus, `${what}: the bus is back to its count before the connection`)
  assert.equal(run.after.hub, run.before.hub, `${what}: the relay is no longer subscribed to media events`)
}

test('ERRS-C-014.1 a relay closed past value:errs.relay.max_pending_notices ends the page event stream, and no keep-alive or change key is written to that connection afterwards', async () => {
  const run = await relayClosed('backlog')
  assert.deepEqual(judgeChannelEnd(run.timeline as never), [], `errs_channel_end (ce-001) on ${run.timeline.join(' ')}`)
})

test('ERRS-C-014.2 a relay closed after a failed event write, or after a failed snapshot, ends the page event stream', async () => {
  for (const cause of ['write_failure', 'snapshot_failure'] as const) {
    const capture = captureDaemonLog()
    let run: ClosedRun
    try {
      run = await relayClosed(cause)
    } finally {
      capture.restore()
    }
    assert.deepEqual(judgeChannelEnd(run.timeline as never), [], `${cause}: errs_channel_end (ce-004, ce-005) on ${run.timeline.join(' ')}`)
    const names = cause === 'write_failure' ? ['[media]', 'errs.test'] : ['[media]', 'mgen.snapshot', SNAPSHOT_FAILURE]
    assertDaemonWarnLines(capture, `${cause}: the relay's own line, still once`, { count: 1, names })
  }
})

test('ERRS-C-014.4 once the stream has ended, the connection invalidation subscription, keep-alive and relay are released', async () => {
  for (const cause of ['backlog', 'write_failure', 'snapshot_failure'] as const) {
    const run = await relayClosed(cause)
    assertReleased(run, cause)
    assert.ok(!judgeChannelEnd(run.timeline as never).includes('not_released'), `${cause}: every subscription and timer released (${run.timeline.join(' ')})`)
  }
})

test('ERRS-C-014.3 a page that reopens the event stream after such an end receives a media snapshot and then the media events of a job started after the reopen', async () => {
  await relayClosed('backlog', async (rig) => {
    const again = await rig.open()
    await again.readUntil((m) => m.event === 'mgen.snapshot', 'the snapshot of the reopened stream')
    const submitted = await rig.daemon.client.submit(textToImage('errs after reopen'))
    assert.equal(submitted.status, 202, `the job submit answered ${submitted.status}`)
    const jobId = submitted.body.id
    await again.readUntil((m) => m.event === 'mgen.job' && m.data.includes(jobId), `job ${jobId}'s events on the reopened stream`, 30_000)
    const order = again.messages.filter((m) => m.event !== 'comment' || m.data === 'connected').map((m) => (m.event === 'comment' ? 'connected' : m.event))
    assert.equal(order[0], 'connected')
    assert.equal(order[1], 'mgen.snapshot', 'one snapshot right after the connected line')
    assert.equal(order.filter((name) => name === 'mgen.snapshot').length, 1, 'one mgen.snapshot')
    assert.ok(order.indexOf('mgen.job') > 1, "the job's events after the snapshot")
  })
})

/** flow:errs-channel-early-leave's two early leaves, each judged five keep-alive intervals later. */
async function earlyLeave(point: 'while_snapshot_held' | 'before_connected'): Promise<{ before: SubscriberCounts; after: SubscriberCounts; timeline: string[] }> {
  const rig = await ChannelRig.boot(KEEP_ALIVE_MS)
  try {
    const before = rig.counts()
    if (point === 'while_snapshot_held') {
      const held = rig.holdSnapshot()
      const page = await rig.open()
      await page.readUntil((m) => m.event === 'comment' && m.data === 'connected', 'the connected line')
      await page.leave()
      held.release()
      await held.settled
    } else {
      const page = await rig.open()
      await page.leave()
    }
    await wait(5 * KEEP_ALIVE_MS)
    return { before, after: rig.counts(), timeline: [...rig.timeline] }
  } finally {
    await rig.stop()
  }
}

test('ERRS-C-015.1 a page that leaves while its media snapshot is being built: once the snapshot settles, the bus has its count from before the page connected and the relay is no longer subscribed', async () => {
  const run = await earlyLeave('while_snapshot_held')
  assert.deepEqual(run.after, run.before, `subscriber counts after the snapshot settled (timeline ${run.timeline.join(' ')})`)
  assert.ok(!judgeChannelEnd(run.timeline as never).includes('not_released'), `errs_channel_end ce-006: released (${run.timeline.join(' ')})`)
})

test('ERRS-C-015.2 a page that leaves before the connected line is written leaves the same subscriber counts', async () => {
  const run = await earlyLeave('before_connected')
  assert.deepEqual(run.after, run.before, `subscriber counts after the early leave (timeline ${run.timeline.join(' ')})`)
  assert.ok(!judgeChannelEnd(run.timeline as never).includes('not_released'), `errs_channel_end ce-008: released (${run.timeline.join(' ')})`)
})

test('ERRS-C-015.3 after a page leaves early, no keep-alive write is attempted for that connection once the keep-alive interval has passed', async () => {
  for (const point of ['while_snapshot_held', 'before_connected'] as const) {
    const run = await earlyLeave(point)
    const left = run.timeline.indexOf('page_left')
    assert.ok(!run.timeline.slice(left + 1).includes('write:keepalive'), `${point}: no keep-alive after the leave (ce-009) in ${run.timeline.join(' ')}`)
  }
})

test('ERRS-C-015.4 a page that leaves early writes no warn line', async () => {
  const capture = captureDaemonLog()
  try {
    await earlyLeave('while_snapshot_held')
    await earlyLeave('before_connected')
  } finally {
    capture.restore()
  }
  assertDaemonWarnLines(capture, 'early leaves (fl-015, fl-016)', { count: 0, names: ['[events]'] })
  assertDaemonWarnLines(capture, 'early leaves (fl-015, fl-016)', { count: 0, names: ['[media] event stream'] })
})

test('ERRS-C-110.1 a page leaving at the same moment its relay closes ends the connection once: the bus loses exactly one subscriber and the relay is unsubscribed once', async () => {
  const rig = await ChannelRig.boot(KEEP_ALIVE_MS)
  const capture = captureDaemonLog()
  try {
    for (const order of ['leave_then_close', 'close_then_leave'] as const) {
      for (let run = 0; run < 20; run++) {
        const before = rig.counts()
        const page = await rig.open()
        // The snapshot and the events sent right after it (MGWF-C-060.4) are read, so the connection has finished
        // starting before the page stops reading.
        await page.readUntil((m) => m.event === 'mgen.snapshot', 'the first media snapshot')
        await page.readFor(300)
        for (let i = 0; i < MAX_PENDING_NOTICES - 10; i++) rig.publish('media.added', { id: `errs-${order}-${run}-${i}` })
        const crossBound = () => {
          for (let i = 0; i < 20; i++) rig.publish('media.added', { id: `errs-${order}-${run}-last-${i}` })
        }
        if (order === 'leave_then_close') {
          const leaving = page.leave()
          crossBound()
          await leaving
        } else {
          crossBound()
          await page.leave()
        }
        await wait(500)
        const timeline = [...rig.timeline]
        if (order === 'close_then_leave') assert.ok(timeline.includes('relay_closed'), `${order} #${run}: the relay closed past its bound (${timeline.join(' ')})`)
        assert.deepEqual(rig.counts(), before, `${order} #${run}: counts back to before (${timeline.join(' ')})`)
        assert.ok(!judgeChannelEnd(timeline as never).includes('released_twice'), `${order} #${run}: each release once (ce-012, ce-013) in ${timeline.join(' ')}`)
      }
    }
  } finally {
    capture.restore()
    await rig.stop()
  }
  assertDaemonWarnLines(capture, 'single end', { count: 0, names: ['[events]'] })
})
