// contract:errs-relay-write-failures and contract:errs-relay-backlog (checks.md): R1 (page leaves), R2 (an event the
// serialiser rejects, carrying the planted contents), R3 (a snapshot that fails once, on a resync) and a fourth relay;
// and one relay past the hard notice bound. Lines come from the one shared daemon log capture.
//
// Run: npx tsx --test --test-concurrency=1 src/media/test/errs-media-relay.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RelayDriver, settle } from '../../test/test-support/errs/relay-driver'
import { assertDaemonWarnLines, warnLinesNaming } from '../../test/test-support/errs/warn-lines'
import { captureDaemonLog, type LogCapture } from './test-support/jobs-capture'
import { MAX_PENDING_EVENTS, MAX_PENDING_NOTICES } from '../events/media-relay'

const SNAPSHOT_FAILURE = 'errs forced snapshot failure'

interface FailureRun {
  capture: LogCapture
  relays: Record<'r1' | 'r2' | 'r3' | 'r4', RelayDriver>
  writtenBeforeLast: Record<'r1' | 'r2' | 'r3', number>
}

async function writeFailures(): Promise<FailureRun> {
  const capture = captureDaemonLog()
  try {
    const relays = { r1: await RelayDriver.opened(), r2: await RelayDriver.opened(), r3: await RelayDriver.opened(), r4: await RelayDriver.opened() }
    relays.r1.stream.leave('aborted')
    relays.r1.emit('mgen.job')
    relays.r2.emitUnserialisable('errs.test')
    relays.r3.snapshotFailsOnce(SNAPSHOT_FAILURE)
    relays.r3.stream.stopReader()
    relays.r3.offer([{ name: 'mgen.job', count: MAX_PENDING_EVENTS + 1 }])
    relays.r3.stream.resumeReader()
    await settle()
    const writtenBeforeLast = { r1: relays.r1.stream.written.length, r2: relays.r2.stream.written.length, r3: relays.r3.stream.written.length }
    for (const relay of Object.values(relays)) relay.emit('mgen.job', { id: 'the-last-job' })
    await settle()
    return { capture, relays, writtenBeforeLast }
  } finally {
    capture.restore()
  }
}

test('ERRS-C-007.2 an event whose data cannot be serialised writes one warn line naming the event name and the reason, with no event data, and closes the relay', async () => {
  const { capture, relays, writtenBeforeLast } = await writeFailures()
  assertDaemonWarnLines(capture, "R2's unserialisable event", { count: 1, names: ['[media]', 'errs.test', 'BigInt'] })
  assert.equal(relays.r2.stream.written.length, writtenBeforeLast.r2, 'nothing more is written to R2 (fl-013)')
  assert.ok(relays.r4.stream.dataOf('mgen.job').some((data) => data.includes('the-last-job')), 'a fourth relay still receives the last mgen.job')
})

test('ERRS-C-007.3 a snapshot that fails to build writes one warn line naming the snapshot event and the reason, and closes the relay', async () => {
  const { capture, relays, writtenBeforeLast } = await writeFailures()
  assertDaemonWarnLines(capture, "R3's failed snapshot", { count: 1, names: ['[media]', 'mgen.snapshot', SNAPSHOT_FAILURE] })
  assert.equal(relays.r3.snapshots, 2, 'the first snapshot and the failed resync snapshot')
  assert.equal(relays.r3.stream.written.length, writtenBeforeLast.r3, 'nothing more is written to R3 (fl-013)')
})

test('ERRS-C-106.1 at the relay, a write failing with the stream aborted is classed as gone and one failing with it open as a failure', async () => {
  const capture = captureDaemonLog()
  try {
    const gone = await RelayDriver.opened()
    gone.stream.leave('aborted')
    gone.emit('mgen.job')
    const open = await RelayDriver.opened()
    open.stream.failNextWrite('errs forced write failure')
    open.emit('mgen.job')
    await settle()
  } finally {
    capture.restore()
  }
  assert.equal(warnLinesNaming(capture, ['[media]', 'mgen.job', 'errs forced write failure']).length, 1, 'the open stream failure is logged with its event name')
  assert.equal(warnLinesNaming(capture, ['errs stream: the page has gone']).length, 0, 'the aborted stream failure is silent (fl-010)')
})

test('ERRS-C-007.7 a relay closed past value:errs.relay.max_pending_notices writes one warn line naming the bound (errs_relay_backlog rb-005; rb-006 writes none)', async () => {
  const past = captureDaemonLog()
  try {
    const driver = await RelayDriver.opened(true)
    driver.offer([{ name: 'media.added', count: MAX_PENDING_NOTICES + 1 }])
    driver.stream.resumeReader()
    await settle()
  } finally {
    past.restore()
  }
  assertDaemonWarnLines(past, 'one notice past the bound', { count: 1, names: ['[media]', String(MAX_PENDING_NOTICES)] })
  const at = captureDaemonLog()
  try {
    const driver = await RelayDriver.opened(true)
    driver.offer([{ name: 'media.added', count: MAX_PENDING_NOTICES }])
    driver.stream.resumeReader()
    await settle()
  } finally {
    at.restore()
  }
  assertDaemonWarnLines(at, 'exactly the bound', { count: 0, names: ['[media]', String(MAX_PENDING_NOTICES)] })
})
