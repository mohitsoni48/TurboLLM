// flow:errs-engine-restart-fails (checks.md), ERRS-C-004.3. checks.md marks it characterisation, but it fails on this
// branch: Manager.load "never throws on a model that simply fails to load" (manager.ts), so restartEngine's catch, the
// only writer of `engine restart failed`, is not reached when the restarted engine's start fails; the failed-load state
// is set and no line is written. Kept with the failing tests and reported to the coordinator.
//
// Run: npx tsx --test --test-concurrency=1 src/services/engine-lifecycle.errs.test.ts
import { test } from 'node:test'
import { restartThatFails, skipOnWindows as skip, START_FAILURE } from '../test/test-support/errs/restart-driver'
import { assertDaemonWarnLines } from '../test/test-support/errs/warn-lines'

test('ERRS-C-004.3 (characterisation) a restart that fails writes the warn line engine restart failed with the error; engine restart is its component (wl-018)', { skip }, async (t) => {
  const run = await restartThatFails(t)
  assertDaemonWarnLines(run.capture, 'the failed restart', { count: 1, names: ['engine restart', 'engine restart failed', START_FAILURE] })
})
