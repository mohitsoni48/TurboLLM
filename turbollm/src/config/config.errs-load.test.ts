// flow:errs-config-load and flow:errs-config-not-object (checks.md): the config load through its file-system boundary
// (plan section 3.2: `ConfigStore.load(path, { files })`) with the permission tightening or the dead temp file's
// removal failing, and config files holding JSON values that are not objects (errs_config_reset). Each load is
// followed by a daemon booted on the loaded store; lines come from the one shared daemon log capture.
//
// Run: TURBOLLM_CORE_PATH=<core stub> npx tsx --test --test-concurrency=1 src/config/config.errs-load.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { captureDaemonLog, type LogCapture } from '../media/test/test-support/jobs-capture'
import {
  bootOnStore,
  brokenBackups,
  type ConfigFiles,
  type ConfigFsFailure,
  configText,
  defaultSettings,
  failingConfigFiles,
  KNOWN_MACHINE_NAME,
  savedConfigWithDeadTemp,
} from '../test/test-support/errs/config-fixture'
import { errsCase, loadErrsVectors } from '../test/test-support/errs/vectors'
import { assertDaemonWarnLines, assertNoPlantedSecret } from '../test/test-support/errs/warn-lines'
import { tmpDir } from '../test-support/tmp'
import { ConfigStore } from './config'

const RESET = loadErrsVectors<{ text: string }, { outcome: string; backup_written: boolean; starts: boolean }>('errs_config_reset')

/** The load with its file-system boundary (ConfigFiles) given, as the plan's ConfigStore.load options name it. */
const loadThroughBoundary = ConfigStore.load as unknown as (path: string, options: { files: ConfigFiles }) => ConfigStore

interface LoadRun {
  capture: LogCapture
  configPath: string
  tempPath: string
  machineName: unknown
}

async function loadWith(failure: ConfigFsFailure): Promise<LoadRun> {
  const { configPath, tempPath } = savedConfigWithDeadTemp()
  const capture = captureDaemonLog()
  try {
    const started = await bootOnStore(loadThroughBoundary(configPath, { files: failingConfigFiles(failure) }))
    try {
      return { capture, configPath, tempPath, machineName: (await started.get('/api/v1/settings')).body.machineName }
    } finally {
      await started.stop()
    }
  } finally {
    capture.restore()
  }
}

test('ERRS-C-012.1 with tightening the config file permissions failing, the daemon starts with the loaded config and a warn line names the config path and the error code', async () => {
  const run = await loadWith({ chmod: 'EPERM' })
  assert.equal(run.machineName, KNOWN_MACHINE_NAME, 'the daemon serves the loaded config')
  assertDaemonWarnLines(run.capture, 'the failed tightening', { count: 1, names: ['[config]', run.configPath, 'EPERM'] })
})

test('ERRS-C-012.2 with removing a dead save temp file failing, the load continues and a warn line names that temp file path and the error code', async () => {
  const run = await loadWith({ removeTemp: 'EACCES' })
  assert.equal(run.machineName, KNOWN_MACHINE_NAME, 'the load went on')
  assertDaemonWarnLines(run.capture, 'the failed temp removal', { count: 1, names: ['[config]', run.tempPath, 'EACCES'] })
})

test('ERRS-C-012.4 neither warn line contains any part of the config file contents', async () => {
  for (const failure of [{ chmod: 'EPERM' }, { removeTemp: 'EACCES' }]) {
    const run = await loadWith(failure)
    const configLines = run.capture.entries.filter((entry) => entry.text.includes('[config]'))
    assert.ok(configLines.length > 0, `${JSON.stringify(failure)}: a [config] line was written`)
    assertNoPlantedSecret(run.capture, JSON.stringify(failure), [KNOWN_MACHINE_NAME])
  }
})

interface ResetRun {
  dataDir: string
  configPath: string
  /** config.json as the load left it, read before the daemon boot adds its own first-run settings. */
  configFileAfterLoad: unknown
  status: number
  settings: Record<string, unknown>
}

async function startOn(text: string): Promise<ResetRun> {
  const { dataDir, configPath } = configText(text)
  const store = ConfigStore.load(configPath)
  const configFileAfterLoad: unknown = JSON.parse(readFileSync(configPath, 'utf8'))
  const started = await bootOnStore(store)
  try {
    return {
      dataDir,
      configPath,
      configFileAfterLoad,
      status: (await started.get('/api/v1/status')).status,
      settings: (await started.get('/api/v1/settings')).body,
    }
  } finally {
    await started.stop()
  }
}

/** The config.json a load on an empty data folder writes: the defaults as saved. */
function defaultConfigFile(): unknown {
  const dataDir = tmpDir('tllm-errs-default-file-')
  ConfigStore.load(join(dataDir, 'config.json'))
  return JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8'))
}

for (const id of ['cr-001', 'cr-002']) {
  const entry = errsCase(RESET, id)
  test(`ERRS-C-017.1 vector:errs_config_reset/${id} with the config file holding null, the daemon starts and serves its status with the default settings`, async () => {
    const defaults = await defaultSettings()
    const run = await startOn(entry.input.text)
    assert.equal(run.status, 200, 'the daemon starts and serves its status')
    assert.deepEqual(run.settings, defaults, 'the default settings')
  })

  test(`ERRS-C-017.2 vector:errs_config_reset/${id} a backup of the file original bytes is written beside it, owner read and write only, and the config file then holds the defaults`, async () => {
    const run = await startOn(entry.input.text)
    const backups = brokenBackups(run.dataDir)
    assert.equal(backups.length, 1, 'exactly one config.json.broken-<seconds>')
    assert.equal(backups[0].bytes.toString('utf8'), entry.input.text, 'the original bytes')
    assert.equal(backups[0].mode, 0o600, 'readable and writable by its owner only')
    assert.deepEqual(run.configFileAfterLoad, defaultConfigFile(), 'the load rewrote config.json with the defaults')
  })
}

test('ERRS-C-017.4 a config file holding any other JSON value that is not an object (cr-003 to cr-008) is backed up and reset, and the daemon starts', async () => {
  const defaults = await defaultSettings()
  for (const id of ['cr-003', 'cr-004', 'cr-005', 'cr-006', 'cr-007', 'cr-008']) {
    const entry = errsCase(RESET, id)
    const run = await startOn(entry.input.text).catch((error: unknown) => assert.fail(`${id} ${entry.note}: the start failed: ${String(error)}`))
    assert.equal(run.status, 200, `${id}: the daemon starts`)
    const backups = brokenBackups(run.dataDir)
    assert.equal(backups.length, 1, `${id} ${entry.note}: backed up`)
    assert.equal(backups[0].bytes.toString('utf8'), entry.input.text, `${id}: the original bytes`)
    assert.deepEqual(run.settings, defaults, `${id}: reset to the default settings`)
  }
})
