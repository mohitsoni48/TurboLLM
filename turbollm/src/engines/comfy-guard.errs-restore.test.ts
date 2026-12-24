// flow:errs-restore-skip-reasons, flow:errs-restore-deadline and flow:errs-restore-request-fails (checks.md): the
// guard driver (test/test-support/errs/restore-driver.ts) over the real ComfyUI guard, judged by
// errs_restore_outcome and errs_warn_lines. A skip line is found by `comfy-guard` and `restore skipped` (wl-001) and
// its reason by its words: engine failed, not ready in time (wl-013), different model, address unknown.
//
// Run: npx tsx --test --test-concurrency=1 src/engines/comfy-guard.errs-restore.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { captureDaemonLog, type LogCapture } from '../media/test/test-support/jobs-capture'
import { RestoreRig, type RestoreScript, SAVED_MODEL } from '../test/test-support/errs/restore-driver'
import { errsCase, loadErrsVectors } from '../test/test-support/errs/vectors'
import { assertDaemonWarnLines, warnLinesNaming } from '../test/test-support/errs/warn-lines'

const OUTCOME = loadErrsVectors<RestoreScript, { warn: string | null; restore_sent: boolean; cache_kept_for_render: boolean; warn_names_model: boolean | null }>('errs_restore_outcome')
const SKIP = ['comfy-guard', 'restore skipped']
const REASON: Record<string, RegExp> = {
  engine_failed: /engine failed/i,
  not_ready_in_time: /not ready in time/i,
  different_model: /different model/i,
  address_unknown: /address.*unknown|unknown.*address/i,
}

function skipLines(capture: LogCapture): string[] {
  return warnLinesNaming(capture, SKIP)
}

const SKIPS: [string, string][] = [
  ['ro-002', 'ERRS-C-001.2 ERRS-C-001.11 with the engine reaching its error state during the wait, one warn line says the restore was skipped because the engine failed, without the model, and no restore request is sent'],
  ['ro-003', 'ERRS-C-001.3 ERRS-C-001.11 with the engine never running, one warn line says the restore was skipped because the model was not ready in time, without the model, and no restore request is sent'],
  ['ro-006', 'ERRS-C-001.4 ERRS-C-001.11 with a different model running, one warn line says the restore was skipped because a different model is running, without the model, and no restore request is sent'],
  ['ro-014', 'ERRS-C-001.4 a different model with the address also unknown is reported as the different model'],
  ['ro-013', 'ERRS-C-001.10 ERRS-C-001.11 with the model running and the engine address unknown, one warn line says the restore was skipped because the address is unknown, without the model, and no restore request is sent'],
  ['ro-015', 'ERRS-C-001.9 the error state reached only at the deadline is reported as not ready in time'],
]

for (const [id, title] of SKIPS) {
  test(`${title} (vector:errs_restore_outcome/${id})`, async () => {
    const entry = errsCase(OUTCOME, id)
    const capture = captureDaemonLog()
    const rig = new RestoreRig(entry.input)
    try {
      await rig.acquire()
      await rig.release()
      await rig.advance(130_001 + 5000)
    } finally {
      await rig.end().finally(() => capture.restore())
    }
    assert.deepEqual(rig.restores(), [], 'no restore request')
    assertDaemonWarnLines(capture, `${id} the skip`, { count: 1, names: SKIP, forbiddenInSiteLines: [SAVED_MODEL] })
    const [line] = skipLines(capture)
    assert.match(line, REASON[entry.expect.warn as string], `${id}: the line names the reason ${entry.expect.warn}`)
  })
}

interface Checkpoint {
  restores: number
  skips: string[]
}

async function deadlineRun(id: string) {
  const entry = errsCase(OUTCOME, id)
  const capture = captureDaemonLog()
  const rig = new RestoreRig(entry.input)
  const at: Record<string, Checkpoint> = {}
  const record = (name: string) => {
    at[name] = { restores: rig.restores().length, skips: skipLines(capture) }
  }
  try {
    await rig.acquire()
    await rig.release()
    await rig.advance(129_999)
    record('at_129999')
    await rig.advance(1)
    record('at_130000')
    await rig.advance(1)
    record('at_130001')
    await rig.advance(5000)
    record('at_end')
  } finally {
    await rig.end().finally(() => capture.restore())
  }
  return { entry, at, rig }
}

for (const id of ['ro-004', 'ro-016']) {
  test(`ERRS-C-001.8 with the engine running at ${id === 'ro-004' ? 'exactly 130000 ms' : '129999 ms'} after the wait began, the restore request is sent and no skip line is written (vector:errs_restore_outcome/${id})`, async () => {
    const { at } = await deadlineRun(id)
    assert.equal(at.at_end.restores, 1, 'the restore request is sent')
    assert.deepEqual(at.at_end.skips, [], 'no skip line')
  })
}

for (const id of ['ro-005', 'ro-003']) {
  test(`ERRS-C-001.9 with the engine ${id === 'ro-005' ? 'turning running at 130001 ms' : 'never running'}, the wait ends at the 130000 ms deadline with the not-ready skip line and no restore request (vector:errs_restore_outcome/${id})`, async () => {
    const { at } = await deadlineRun(id)
    assert.deepEqual(at.at_129999, { restores: 0, skips: [] }, 'at 129999 ms: no line and no request yet')
    assert.equal(at.at_130000.restores, 0, 'at 130000 ms: no restore request')
    assert.equal(at.at_130000.skips.length, 1, `at 130000 ms: exactly the not-ready skip line; ${JSON.stringify(at)}`)
    assert.match(at.at_130000.skips[0], REASON.not_ready_in_time)
    assert.equal(at.at_end.skips.length, 1, 'no further skip line by the end')
    assert.equal(at.at_end.restores, 0, 'no restore request by the end, the late running state included')
  })
}

test('ERRS-C-001.5 a new render at 130000 ms, before the deadline, is still seen: silent (vector:errs_restore_outcome/ro-017)', async () => {
  const { at } = await deadlineRun('ro-017')
  assert.deepEqual(at.at_end, { restores: 0, skips: [] })
})

for (const failure of ['network', 500] as const) {
  test(`ERRS-C-001.7 with the restore request failing (${failure}), exactly one warn line is written about the restore and it names the model the cache was saved from (vector:errs_restore_outcome/ro-009)`, async () => {
    const entry = errsCase(OUTCOME, 'ro-009')
    const capture = captureDaemonLog()
    const rig = new RestoreRig(entry.input)
    rig.restoreFailure = failure
    try {
      await rig.acquire()
      await rig.release()
      await rig.advance(35_000)
    } finally {
      await rig.end().finally(() => capture.restore())
    }
    assert.equal(rig.restores().length, 1, 'one restore request')
    assertDaemonWarnLines(capture, 'the restore failure (wl-015)', { count: 1, names: ['restore'] })
    assertDaemonWarnLines(capture, 'the restore failure naming the model (wl-014)', { count: 1, names: ['could not restore the prompt cache', SAVED_MODEL] })
    if (failure === 500) assert.equal(warnLinesNaming(capture, ['could not restore the prompt cache', '500']).length, 1, 'the line holds the status')
  })
}
