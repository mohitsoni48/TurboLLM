// TSUP-C-010.4 (inspect:tsup-wait-deadlines, step 3: one check per wait that it rejects at its deadline with a message
// naming what it waited for). The waits Base leaves without a deadline: the slow-unload guard's `unloadBegun` and its
// delayed unload (gpu-guard-double.ts), the held backend output's `pulled` (progress-frames.ts) and the GPU rig's
// `holdUnloads` (gpu-rig.ts). The test backend's `waitForAccepted` has its own flow (flow:tsup-wait-accepted).
//
// Each in-process wait is driven by the timer mock, so no check sleeps; the rig's held unload runs in a real daemon and
// is given a short deadline of its own. No check awaits a wait that may never settle: it reads whether the wait has
// settled after the deadline, so a wait with no deadline fails the assertion instead of hanging the file.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-timeout=60000 src/media/test/test-support-deadlines.test.ts
import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import { guardWithSlowUnload } from './test-support/gpu-guard-double'
import { track, type Tracked } from './test-support/gpu-requests'
import { eventually, GpuRig, turn } from './test-support/gpu-rig'
import { HeldOutput } from './test-support/progress-frames'

/** `value:tsup.wait.default_deadline_ms` (specs/test-support/common.md). */
const DEFAULT_WAIT_DEADLINE_MS = 15_000
const SHORT_DEADLINE_MS = 50
const RIG_HOLD_DEADLINE_MS = 200
/** How long the rig check waits, in real time, for the held unload to give up: far beyond the hold's own deadline. */
const RIG_GIVE_UP_WITHIN_MS = 5_000
const DELAYED_UNLOAD_NOT_FINISHED = /the delayed unload was not finished by the test/
const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'

function mockedTimeouts(t: TestContext): void {
  t.mock.timers.enable({ apis: ['setTimeout'] })
}

/** Lets every promise reaction run that a mocked timer set going (they settle without I/O). */
async function settleReactions(): Promise<void> {
  for (let i = 0; i < 5; i++) await turn()
}

/** The failure a wait ended with; fails the check if the wait is still pending or resolved. */
function failureOf(wait: Tracked<unknown>): string {
  assert.ok(wait.settled, 'the wait is still pending after its deadline')
  const outcome = wait.describe()
  assert.match(outcome, /Error/, `the wait resolved instead of failing at its deadline: ${outcome}`)
  return outcome
}

test('TSUP-C-010.4 the slow-unload guard’s unloadBegun(deadline) rejects at its deadline naming the unload it waited for', { timeout: 5_000 }, async (t) => {
  mockedTimeouts(t)
  const double = guardWithSlowUnload()
  t.after(() => double.guard.stop())

  const begun = track(double.unloadBegun(SHORT_DEADLINE_MS))
  t.mock.timers.tick(SHORT_DEADLINE_MS - 1)
  await settleReactions()
  assert.equal(begun.settled, false, `unloadBegun settled before its deadline: ${begun.describe()}`)
  t.mock.timers.tick(1)
  await settleReactions()

  const message = failureOf(begun)
  assert.match(message, /unload/i, `the rejection does not name the unload it waited for: ${message}`)
  assert.match(message, new RegExp(`${SHORT_DEADLINE_MS} ms`), `the rejection does not state its deadline: ${message}`)
})

test('TSUP-C-010.4 the slow-unload guard’s unloadBegun() resolves once the guard asks the engine to unload', { timeout: 5_000 }, async (t) => {
  mockedTimeouts(t)
  const double = guardWithSlowUnload()
  t.after(() => double.guard.stop())

  const begun = track(double.unloadBegun())
  const acquiring = track(double.guard.acquire('gateNode'))
  await settleReactions()
  assert.ok(begun.settled, 'unloadBegun() did not resolve once the unload began')
  assert.doesNotMatch(begun.describe(), /Error/)
  assert.equal(acquiring.settled, false, 'the acquire ended before the delayed unload was finished')
  double.finishUnload()
  await settleReactions()
  assert.ok(acquiring.settled, 'the acquire did not end after finishUnload()')
  assert.doesNotMatch(acquiring.describe(), /Error/)
})

test('TSUP-C-010.4 a delayed unload the test never finishes fails at the default deadline with "the delayed unload was not finished by the test"', { timeout: 5_000 }, async (t) => {
  mockedTimeouts(t)
  const double = guardWithSlowUnload()
  t.after(() => double.guard.stop())

  const acquiring = track(double.guard.acquire('gateNode'))
  await settleReactions()
  t.mock.timers.tick(DEFAULT_WAIT_DEADLINE_MS - 1)
  await settleReactions()
  assert.equal(acquiring.settled, false, `the delayed unload gave up before value:tsup.wait.default_deadline_ms: ${acquiring.describe()}`)
  t.mock.timers.tick(1)
  await settleReactions()

  assert.match(failureOf(acquiring), DELAYED_UNLOAD_NOT_FINISHED)
})

test('TSUP-C-010.4 a held output’s pulled(deadline) rejects at its deadline when the daemon never reads past the head', { timeout: 5_000 }, async (t) => {
  mockedTimeouts(t)
  const output = new HeldOutput('out.png', 'image/png', Uint8Array.of(1, 2, 3))

  const pulled = track(output.pulled(SHORT_DEADLINE_MS))
  t.mock.timers.tick(SHORT_DEADLINE_MS - 1)
  await settleReactions()
  assert.equal(pulled.settled, false, `pulled settled before its deadline: ${pulled.describe()}`)
  t.mock.timers.tick(1)
  await settleReactions()

  const message = failureOf(pulled)
  assert.match(message, /out\.png|output/, `the rejection does not name the output it waited for: ${message}`)
  assert.match(message, new RegExp(`${SHORT_DEADLINE_MS} ms`), `the rejection does not state its deadline: ${message}`)
})

test('TSUP-C-010.4 a held output’s pulled() resolves once the reader asks for the bytes after the head', { timeout: 5_000 }, async (t) => {
  mockedTimeouts(t)
  const output = new HeldOutput('out.png', 'image/png', Uint8Array.of(1, 2, 3))
  const reader = (await output.open()).getReader()

  const pulled = track(output.pulled())
  assert.deepEqual((await reader.read()).value, Uint8Array.of(1, 2, 3))
  const rest = reader.read()
  await settleReactions()
  assert.ok(pulled.settled, 'pulled() did not resolve once the rest was asked for')
  assert.doesNotMatch(pulled.describe(), /Error/)
  output.finish(Uint8Array.of(4))
  assert.deepEqual((await rest).value, Uint8Array.of(4))
})

test('TSUP-C-010.4 the GPU rig’s held unloads fail at the hold’s deadline when the test never releases them', { skip: SKIP_WINDOWS, timeout: 60_000 }, async (t) => {
  const rig = await GpuRig.boot(t, { criterion: 'TSUP-C-010.4' })
  await rig.loadModel(rig.models.M)
  const release = rig.holdUnloads(RIG_HOLD_DEADLINE_MS)
  try {
    const unloading = track(rig.daemon.deps.manager.stopAndWait())
    await eventually(() => unloading.settled, 'TSUP-C-010.4: the held unload gives up at its deadline', RIG_GIVE_UP_WITHIN_MS)

    assert.match(failureOf(unloading), DELAYED_UNLOAD_NOT_FINISHED)
    assert.deepEqual(rig.unloads, [{ model: rig.models.M.name, ended: false }], 'the held unload is recorded and never ended')
  } finally {
    release()
  }
})
