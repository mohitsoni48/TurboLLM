// contract:errs-bus-failing-subscriber (specs/error-surfacing/validation/checks.md): S1 throws on every window, S2
// records, S3 (the concurrent case) throws too. The warn lines are read from the one shared daemon log capture and
// judged by errs_warn_lines with the planted change key forbidden.
//
// Run: npx tsx --test --test-concurrency=1 src/events/bus.errs.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FIRST_WINDOW, hundredWindows, LATER_WINDOWS, LISTENER_FAILURE } from '../test/test-support/errs/bus-driver'
import { assertDaemonWarnLines, warnLinesNaming } from '../test/test-support/errs/warn-lines'

test('ERRS-C-002.2 the first failure of a subscriber writes one warn line with the error message and the number of keys in the window, and no key names', async () => {
  const { capture } = await hundredWindows(false)
  assertDaemonWarnLines(capture, 'S1 failing', { count: 1, names: [LISTENER_FAILURE, '3'] })
  const [line] = warnLinesNaming(capture, [LISTENER_FAILURE])
  for (const key of FIRST_WINDOW) assert.ok(!line?.includes(key), `the line names no key (found ${key} in "${line}")`)
})

test('ERRS-C-002.3 further failures of the same subscriber write no further warn line', async () => {
  const { capture } = await hundredWindows(false)
  assert.equal(warnLinesNaming(capture, [LISTENER_FAILURE]).length, 1, 'one line for S1 over 100 failing windows')
})

test('ERRS-C-109.1 a subscriber failing on every one of 100 windows produces exactly one warn line; a second failing subscriber adds exactly one of its own', async () => {
  const alone = await hundredWindows(false)
  assert.equal(warnLinesNaming(alone.capture, [LISTENER_FAILURE]).length, 1, 'S1 alone: one line in 100 windows')
  const both = await hundredWindows(true)
  assert.equal(warnLinesNaming(both.capture, [LISTENER_FAILURE]).length, 2, 'S1 and S3: one line each (errs_failure_log fl-003)')
  assert.equal(warnLinesNaming(both.capture, [`${LISTENER_FAILURE} (S3)`]).length, 1, "S3's own line, once")
  assert.equal(both.received.length, 1 + LATER_WINDOWS, 'S2 still hears every window')
})
