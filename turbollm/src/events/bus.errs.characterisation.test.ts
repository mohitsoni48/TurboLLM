// contract:errs-bus-failing-subscriber, characterisation half (checks.md): one throwing subscriber leaves the other
// its window. Passes before and after the error-surfacing change.
//
// Run: npx tsx --test --test-concurrency=1 src/events/bus.errs.characterisation.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FIRST_WINDOW, hundredWindows, LATER_WINDOWS } from '../test/test-support/errs/bus-driver'

test('ERRS-C-002.1 (characterisation) with one subscriber throwing, the other subscriber receives every key of the same window', async () => {
  const { received } = await hundredWindows(false)
  assert.deepEqual(received[0], FIRST_WINDOW, 'S2 hears all three keys of the window S1 threw on')
  assert.equal(received.length, 1 + LATER_WINDOWS, 'S2 hears every one of the 100 windows')
  assert.ok(received.every((window) => window.length === 3), 'every window whole')
})
