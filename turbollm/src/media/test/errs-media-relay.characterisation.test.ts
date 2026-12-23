// contract:errs-relay-write-failures and contract:errs-relay-backlog, characterisation half (checks.md): a page that
// has gone closes its relay silently, and the backlog rule (errs_relay_backlog rb-001 to rb-007) holds. Passes before
// and after the error-surfacing change.
//
// Run: npx tsx --test --test-concurrency=1 src/media/test/errs-media-relay.characterisation.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RelayDriver, type Offer, type Received, settle } from '../../test/test-support/errs/relay-driver'
import { errsCase, loadErrsVectors } from '../../test/test-support/errs/vectors'
import { assertDaemonWarnLines } from '../../test/test-support/errs/warn-lines'
import { captureDaemonLog } from './test-support/jobs-capture'

const BACKLOG = loadErrsVectors<{ offered: Offer[] }, { sent: Received[]; closed: boolean; warns: number }>('errs_relay_backlog')

test('ERRS-C-007.1 (characterisation) a write that fails because the page has gone closes the relay with no warn line', async () => {
  const capture = captureDaemonLog()
  try {
    const r1 = await RelayDriver.opened()
    r1.stream.leave('aborted')
    r1.emit('mgen.job')
    await settle()
    r1.stream.aborted = false
    r1.emit('mgen.job')
    await settle()
    assert.equal(r1.stream.written.length, 1, 'only the first snapshot was ever written: the relay closed on the failed write')
  } finally {
    capture.restore()
  }
  assertDaemonWarnLines(capture, 'a relay whose page left', { count: 0, names: ['[media]'] })
})

async function backlog(id: string): Promise<{ driver: RelayDriver; received: Received[] }> {
  const driver = await RelayDriver.opened(true)
  driver.offer(errsCase(BACKLOG, id).input.offered)
  driver.stream.resumeReader()
  await settle()
  return { driver, received: driver.receivedAfterFirstSnapshot() }
}

for (const id of ['rb-001', 'rb-002', 'rb-003']) {
  test(`ERRS-C-007.4 (characterisation) vector:errs_relay_backlog/${id} ${errsCase(BACKLOG, id).note}`, async () => {
    const { received } = await backlog(id)
    assert.deepEqual(received, errsCase(BACKLOG, id).expect.sent)
  })
}

for (const id of ['rb-004', 'rb-007']) {
  test(`ERRS-C-007.5 (characterisation) vector:errs_relay_backlog/${id} ${errsCase(BACKLOG, id).note}`, async () => {
    const { received } = await backlog(id)
    assert.deepEqual(received, errsCase(BACKLOG, id).expect.sent)
  })
}

for (const id of ['rb-005', 'rb-006']) {
  test(`ERRS-C-007.6 (characterisation) vector:errs_relay_backlog/${id} ${errsCase(BACKLOG, id).note}`, async () => {
    const { driver, received } = await backlog(id)
    assert.deepEqual(received, errsCase(BACKLOG, id).expect.sent, 'what the page receives once it reads again')
    driver.emit('mgen.job')
    await settle()
    const closed = driver.receivedAfterFirstSnapshot().length === received.length
    assert.equal(closed, errsCase(BACKLOG, id).expect.closed, 'whether the relay closed (a later event is not sent)')
  })
}
