// flow:errs-stream-write-failures, characterisation half (checks.md): a write that fails after the page left writes no
// line, and keys heard after a failed key write still reach the connection. Connections are InvalidationRelays over
// scripted streams on one bus (the daemon's stream cannot fail a write while open, web.md ERRS-SF-3).
//
// Run: npx tsx --test --test-concurrency=1 src/events/events-routes.errs.characterisation.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { captureDaemonLog } from '../media/test/test-support/jobs-capture'
import { assertDaemonWarnLines } from '../test/test-support/errs/warn-lines'
import { invalidationConnections } from '../test/test-support/errs/stream-driver'

test('ERRS-C-003.1 (characterisation) a keep-alive or key write that fails after the page has left writes no warn line', async () => {
  const capture = captureDaemonLog()
  try {
    const { connection, emit, keepAlive } = invalidationConnections(['C1', 'C4'])
    connection('C1').stream.leave('aborted')
    keepAlive()
    await emit(['conversations'])
    connection('C1').stream.leave('closed')
    keepAlive()
    await emit(['status'])
    assert.ok(connection('C1').stream.attempts >= 2, 'C1 was written to after it left')
    assert.deepEqual(connection('C4').keys(), [['conversations'], ['status']], 'C4 got every key')
  } finally {
    capture.restore()
  }
  assertDaemonWarnLines(capture, 'writes to a page that left', { count: 0, names: ['[events]'] })
})

test('ERRS-C-003.5 (characterisation) after a failed key write, keys heard later are still written to that connection', async () => {
  const capture = captureDaemonLog()
  try {
    const { connection, emit } = invalidationConnections(['C3'])
    connection('C3').stream.failNextWrite()
    await emit(['conversations'])
    await emit(['downloads'])
    assert.deepEqual(connection('C3').keys(), [['downloads']], 'the key heard after the failure reaches C3')
  } finally {
    capture.restore()
  }
})
