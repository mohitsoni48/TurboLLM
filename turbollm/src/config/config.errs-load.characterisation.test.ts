// flow:errs-config-load and flow:errs-config-not-object, characterisation half (checks.md): with the config load's
// file work succeeding no line is written, the file ends at mode 0600 and the dead save's temp file is gone; a config
// file holding an object (errs_config_reset cr-010, cr-011) is loaded with no backup. Passes before and after the
// error-surfacing change.
//
// Run: TURBOLLM_CORE_PATH=<core stub> npx tsx --test --test-concurrency=1 src/config/config.errs-load.characterisation.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { captureDaemonLog } from '../media/test/test-support/jobs-capture'
import { bootOnStore, brokenBackups, configText, exists, fileMode, KNOWN_MACHINE_NAME, savedConfigWithDeadTemp } from '../test/test-support/errs/config-fixture'
import { errsCase, loadErrsVectors } from '../test/test-support/errs/vectors'
import { assertDaemonWarnLines, assertNoPlantedSecret } from '../test/test-support/errs/warn-lines'
import { ConfigStore } from './config'

const RESET = loadErrsVectors<{ text: string }, { outcome: string; backup_written: boolean; starts: boolean }>('errs_config_reset')

test('ERRS-C-012.3 (characterisation) when tightening and the temp removal both succeed, no warn line is written', async () => {
  const { configPath, tempPath } = savedConfigWithDeadTemp()
  const capture = captureDaemonLog()
  try {
    const started = await bootOnStore(ConfigStore.load(configPath))
    try {
      assert.equal((await started.get('/api/v1/settings')).body.machineName, KNOWN_MACHINE_NAME, 'the daemon serves the loaded config')
    } finally {
      await started.stop()
    }
  } finally {
    capture.restore()
  }
  assertDaemonWarnLines(capture, 'the config load', { count: 0, names: ['[config]'] })
  assertNoPlantedSecret(capture, 'the config load')
  assert.equal(fileMode(configPath), 0o600, 'config.json tightened to 0600')
  assert.equal(exists(tempPath), false, "the dead save's temp file is gone")
})

for (const id of ['cr-010', 'cr-011']) {
  const entry = errsCase(RESET, id)
  test(`ERRS-C-017.4 (characterisation) vector:errs_config_reset/${id} ${entry.note}`, async () => {
    const { dataDir, configPath } = configText(entry.input.text)
    const store = ConfigStore.load(configPath)
    assert.equal(store.brokenBackup(), '', 'not reset')
    assert.deepEqual(brokenBackups(dataDir), [], 'no backup written')
    const started = await bootOnStore(store)
    try {
      assert.equal((await started.get('/api/v1/status')).status, 200, 'the daemon starts and serves its status')
    } finally {
      await started.stop()
    }
  })
}
