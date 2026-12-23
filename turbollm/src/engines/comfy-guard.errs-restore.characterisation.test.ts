// flow:errs-restore-reload-fails, flow:errs-restore-new-render and flow:errs-restore-request-fails (checks.md),
// characterisation, with the negative controls of flow:errs-restore-skip-reasons: the guard driver
// (test/test-support/errs/restore-driver.ts) over the real ComfyUI guard. Pass before and after the change.
//
// Run: npx tsx --test --test-concurrency=1 src/engines/comfy-guard.errs-restore.characterisation.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { captureDaemonLog } from '../media/test/test-support/jobs-capture'
import { CACHE_FILE, RELOAD_FAILURE, RestoreRig, type RestoreScript } from '../test/test-support/errs/restore-driver'
import { errsCase, loadErrsVectors } from '../test/test-support/errs/vectors'
import { assertDaemonWarnLines, warnLinesNaming } from '../test/test-support/errs/warn-lines'

const OUTCOME = loadErrsVectors<RestoreScript, { warn: string | null; restore_sent: boolean; cache_kept_for_render: boolean; warn_names_model: boolean | null }>('errs_restore_outcome')

async function run(id: string, during: (rig: RestoreRig) => Promise<void> = (rig) => rig.advance(135_001)) {
  const entry = errsCase(OUTCOME, id)
  const capture = captureDaemonLog()
  const rig = new RestoreRig(entry.input)
  try {
    await rig.acquire()
    await rig.release()
    await during(rig)
  } finally {
    await rig.end().finally(() => capture.restore())
  }
  return { entry, rig, capture }
}

test('ERRS-C-001.1 (characterisation) a reload after ComfyUI that fails writes the warn line reload after ComfyUI failed with the error message, and no restore request (ro-001)', async () => {
  const { rig, capture } = await run('ro-001')
  assertDaemonWarnLines(capture, 'the failed reload', { count: 1, names: ['comfy-guard', 'reload after ComfyUI failed', RELOAD_FAILURE] })
  assert.deepEqual(rig.restores(), [], 'no restore request')
})

for (const id of ['ro-007', 'ro-008', 'ro-017']) {
  test(`ERRS-C-001.5 (characterisation) a new render acquiring during the wait writes no restore line and its release restores the same cache file (${id})`, async () => {
    const { rig, capture } = await run(id, async (r) => {
      await r.advance(135_001)
      assert.deepEqual(r.restores(), [], `${id}: no restore request before the new render's release`)
      await r.releaseNewRender()
    })
    assert.deepEqual(warnLinesNaming(capture, ['comfy-guard', 'restore']), [], 'no warn line about the restore')
    assert.deepEqual(rig.restores().map((r) => r.filename), [CACHE_FILE], "the new render's release restores the file saved on the way in")
  })
}

for (const failure of ['network', 500] as const) {
  test(`ERRS-C-001.6 (characterisation) with the restore request failing (${failure}) a warn line says the cache could not be restored and the chat model keeps running (ro-009)`, async () => {
    let runningAfter = false
    const { rig, capture } = await run('ro-009', async (r) => {
      r.restoreFailure = failure
      await r.advance(35_000)
      runningAfter = r.isModelRunning()
    })
    assert.equal(rig.restores().length, 1, 'one restore request')
    const lines = warnLinesNaming(capture, ['restore'])
    assert.ok(lines.some((line) => /could not restore the prompt cache|restore returned 500/.test(line)), `a line says the cache could not be restored: ${JSON.stringify(lines)}`)
    assert.ok(runningAfter, 'the chat model is still running afterwards')
  })
}

for (const id of ['ro-010', 'ro-011', 'ro-012']) {
  test(`ERRS-C-001 (characterisation) control ${id}: the restore goes as before and no line is written`, async () => {
    const { entry, rig, capture } = await run(id)
    assert.equal(rig.restores().length > 0, entry.expect.restore_sent, `${entry.note}: restore sent`)
    assert.deepEqual(warnLinesNaming(capture, ['comfy-guard', 'restore']), [], 'no restore line')
    assert.deepEqual(warnLinesNaming(capture, ['restore']), [], 'no restore line from the cache module either')
  })
}
