// flow:errs-engine-restart-fails (checks.md), characterisation: a Restart whose start fails is answered as accepted
// first and leaves the engine in its failed-load state (test-support/errs/restart-driver.ts).
//
// Run: npx tsx --test --test-concurrency=1 src/services/engine-lifecycle.errs.characterisation.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { restartThatFails, skipOnWindows as skip, START_FAILURE } from '../test/test-support/errs/restart-driver'

test('ERRS-C-004.1 (characterisation) the restart request is answered as accepted before the restart finishes', { skip }, async (t) => {
  const run = await restartThatFails(t)
  assert.equal(run.answer.status, 202, 'accepted')
  assert.ok(run.answeredAt < run.failedAt, 'answered before the restart failed')
})

test('ERRS-C-004.2 (characterisation) a restart that fails leaves the engine in its failed-load state', { skip }, async (t) => {
  const run = await restartThatFails(t)
  assert.equal(run.status.state, 'error', 'the failed-load state')
  assert.match(JSON.stringify(run.status), new RegExp(START_FAILURE), "with the start's error")
})
