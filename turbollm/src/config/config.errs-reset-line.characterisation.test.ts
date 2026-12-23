// flow:errs-config-not-object (checks.md), ERRS-C-017.3, characterisation on errs_config_reset cr-009 (text that is not
// valid JSON): the daemon's own start (cli.ts, run as a process with `--config`, `--port 0`, `--no-open` and
// `--no-telemetry`, its home in a temp folder and every connection beyond loopback refused) writes the existing line
// saying the config was reset and naming the backup's path, on its standard error.
//
// Run: TURBOLLM_CORE_PATH=<core stub> npx tsx --test --test-concurrency=1 src/config/config.errs-reset-line.characterisation.test.ts
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { brokenBackups, configText } from '../test/test-support/errs/config-fixture'
import { linesNaming, moduleUrl, runDaemonProcess } from '../test/test-support/errs/process-daemon'
import { errsCase, loadErrsVectors } from '../test/test-support/errs/vectors'
import { tmpDir } from '../test-support/tmp'

const RESET = loadErrsVectors<{ text: string }, { outcome: string }>('errs_config_reset')

test('ERRS-C-017.3 (characterisation) the start writes the existing line saying the config was reset and naming the backup path (vector:errs_config_reset/cr-009)', async () => {
  const entry = errsCase(RESET, 'cr-009')
  const { dataDir, configPath } = configText(entry.input.text)
  const home = tmpDir('tllm-errs-home-')
  const run = await runDaemonProcess(
    `
import { blockNonLoopbackConnects } from ${moduleUrl('media/test/test-support/autostart-network.ts')}
blockNonLoopbackConnects()
process.argv = [process.argv[0], 'turbollm', '--config', ${JSON.stringify(configPath)}, '--port', '0', '--no-open', '--no-telemetry']
await import(${moduleUrl('cli.ts')})
`,
    { env: { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config') }, stopWhen: /listening on/ },
  )
  const backups = brokenBackups(dataDir)
  const detail = `exit ${run.code}\nstdout:\n${run.stdout.slice(0, 2000)}\nstderr:\n${run.stderr.slice(0, 2000)}`
  assert.equal(backups.length, 1, `one backup beside config.json; ${detail}`)
  const backupPath = join(dataDir, backups[0].name)
  assert.equal(linesNaming(run.stderr, ['config was reset', backupPath]).length, 1, `one line on standard error naming the backup; ${detail}`)
  assert.deepEqual(linesNaming(run.stdout, ['config was reset']), [], 'not on standard output')
})
