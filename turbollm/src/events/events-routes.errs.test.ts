// flow:errs-stream-write-failures (checks.md): connections C1 to C4 on one bus. C1 leaves (aborted); C2 fails its next
// keep-alive while open; C3 fails its next key write while open, then once more; C4 is untouched. Lines come from
// the one shared daemon log capture, judged by errs_warn_lines with the planted change key forbidden.
//
// Run: npx tsx --test --test-concurrency=1 src/events/events-routes.errs.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { captureDaemonLog, type LogCapture } from '../media/test/test-support/jobs-capture'
import { invalidationConnections, type InvalidationConnections } from '../test/test-support/errs/stream-driver'
import { assertDaemonWarnLines, PLANTED, warnLinesNaming } from '../test/test-support/errs/warn-lines'

const FAILURE = 'errs forced write failure'

/** The method's steps, in order; answers the connections and the capture. */
async function writeFailures(): Promise<{ run: InvalidationConnections; capture: LogCapture }> {
  const capture = captureDaemonLog()
  try {
    const run = invalidationConnections(['C1', 'C2', 'C3', 'C4'])
    run.connection('C1').stream.leave('aborted')
    run.keepAlive()
    await run.emit(['conversations'])
    run.connection('C2').stream.failNextWrite(FAILURE)
    run.keepAlive()
    run.connection('C3').stream.failNextWrite(FAILURE)
    await run.emit([`conversation:${PLANTED.key}`])
    run.connection('C3').stream.failNextWrite('errs second write failure')
    await run.emit(['status'])
    await run.emit(['downloads'])
    await new Promise((resolve) => setImmediate(resolve))
    return { run, capture }
  } finally {
    capture.restore()
  }
}

test('ERRS-C-003.2 a keep-alive write that fails while the stream is still open writes one warn line naming the keep-alive and the error message', async () => {
  const { capture } = await writeFailures()
  assertDaemonWarnLines(capture, "C2's keep-alive", { count: 1, names: ['[events]', 'keep-alive', FAILURE] })
})

test('ERRS-C-003.3 a key write that fails while the stream is still open writes one warn line naming the invalidation write and the error message, without the keys', async () => {
  const { capture } = await writeFailures()
  assertDaemonWarnLines(capture, "C3's key write", { count: 1, names: ['[events]', 'invalidation write', FAILURE] })
})

test('ERRS-C-003.4 a second failed write on the same connection writes no further warn line', async () => {
  const { run, capture } = await writeFailures()
  assert.equal(warnLinesNaming(capture, ['errs second write failure']).length, 0, "C3's second failure adds no line")
  assert.equal(warnLinesNaming(capture, ['[events]']).length, 2, 'one line for C2 and one for C3, none for C1')
  assert.deepEqual(run.connection('C3').keys().at(-1), ['downloads'], 'C3 then receives downloads')
  assert.deepEqual(run.connection('C4').keys(), [['conversations'], [`conversation:${PLANTED.key}`], ['status'], ['downloads']], 'C4 received every key')
})

test('ERRS-C-106.1 a write failing with the stream already marked aborted is classed as gone, one failing with the stream open as a failure', async () => {
  const capture = captureDaemonLog()
  try {
    const run = invalidationConnections(['gone', 'open'])
    run.connection('gone').stream.leave('aborted')
    run.connection('open').stream.failNextWrite(FAILURE)
    await run.emit(['conversations'])
  } finally {
    capture.restore()
  }
  assert.equal(warnLinesNaming(capture, ['[events]', FAILURE]).length, 1, 'the open stream failure is logged (fl-009)')
  assert.equal(warnLinesNaming(capture, ['errs stream: the page has gone']).length, 0, 'the aborted stream failure is silent')
})
