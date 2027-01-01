// flow:mgen-remote-unreachable and flow:mgen-autostart-not-set (checks.md): a ComfyUI that does not answer and that
// TurboLLM may not start (its address is on another machine, or the start command or working folder is empty) fails
// its jobs with backend_unreachable, never shows starting_backend, and starts no process, even when a start command
// that would work is set (MGEN-C-003.3, MGEN-C-003.5; vectors mgen_availability av-005/av-013/av-014/av-015,
// mgen_comfy_start cs-006/cs-007/cs-008/cs-012). The other machine is TEST-NET-1 (192.0.2.1), whose connects this
// process fails at once (autostart-network.ts), so nothing leaves the machine.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-timeout=180000 src/media/test/autostart-unreachable.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bootComfyHost } from './test-support/autostart-daemon'
import { ComfyLauncher, freeLoopbackPort } from './test-support/autostart-launcher'
import { blockNonLoopbackConnects } from './test-support/autostart-network'
import { acceptedJobId, jobEnd, stagesOf } from './test-support/forward-jobs'
import { textToImage, type MediaDaemon } from './test-support/media-daemon'
import { specStrings } from './test-support/vectors'

const STRINGS = specStrings()
const OTHER_MACHINE = 'http://192.0.2.1:8188'

/** Submits `prompts`, waits for every end, and checks each failed unreachable without a start stage. */
async function assertAllUnreachable(daemon: MediaDaemon, prompts: string[], what: string): Promise<void> {
  const events = daemon.subscribe()
  const jobs: string[] = []
  for (const prompt of prompts) jobs.push(acceptedJobId(await daemon.client.submit(textToImage(prompt)), `${what}: submission (accepted, av-005)`))
  for (const job of jobs) {
    const end = jobEnd(await events.waitForEnd(job, 20_000))
    assert.equal(end.state, 'failed', `${what}: ${JSON.stringify(end)}`)
    assert.equal(end.category, 'backend_unreachable', `${what}: ${JSON.stringify(end)}`)
    assert.equal(end.reason, STRINGS['mgen.error.backend_unreachable'], `${what}: the reason is the string`)
    assert.ok(!stagesOf(events, job).includes('starting_backend'), `${what}: never starting_backend`)
  }
}

test('MGEN-C-003.3 a silent ComfyUI on another machine fails the job backend_unreachable and starts no process, with both start fields set', async () => {
  const launcher = ComfyLauncher.create()
  const port = await freeLoopbackPort()
  const network = blockNonLoopbackConnects()
  const daemon = await bootComfyHost({ url: OTHER_MACHINE, startCommand: launcher.startCommand(port, 1000), workingFolder: launcher.folder })
  try {
    const before = await daemon.client.availability()
    assert.equal(before.status, 200, `availability read answered ${before.status}: ${JSON.stringify(before.body)}`)
    assert.equal(before.body.state, 'unreachable', 'a silent remote address reads unreachable (av-015)')
    await assertAllUnreachable(daemon, ['fox'], 'remote address')
    assert.equal(launcher.runs().length, 0, 'no start for an address on another machine')
    assert.ok(
      network.attempts.every((a) => a.host === '192.0.2.1'),
      `only the configured address was contacted: ${JSON.stringify(network.attempts)}`,
    )
  } finally {
    await daemon.stop()
    network.restore()
    launcher.killAll()
  }
})

test('MGEN-C-003.5 a stopped local ComfyUI with the start command or working folder empty fails jobs backend_unreachable and starts nothing', async () => {
  const launcher = ComfyLauncher.create()
  const port = await freeLoopbackPort()
  const command = launcher.startCommand(port, 1000)
  const runs = [
    { name: 'no command', startCommand: '', workingFolder: launcher.folder },
    { name: 'no folder', startCommand: command, workingFolder: '' },
    { name: 'neither (fresh configuration)', startCommand: '', workingFolder: '' },
  ]
  for (const run of runs) {
    const daemon = await bootComfyHost({ url: `http://127.0.0.1:${port}`, startCommand: run.startCommand, workingFolder: run.workingFolder })
    try {
      const state = await daemon.client.availability()
      assert.equal(state.status, 200, `${run.name}: availability read answered ${state.status}: ${JSON.stringify(state.body)}`)
      assert.equal(state.body.state, 'unreachable', `${run.name}: unreachable, never stopped_startable (av-005/av-013/av-014)`)
      await assertAllUnreachable(daemon, ['fox', 'fox again'], run.name)
      assert.equal(launcher.runs().length, 0, `${run.name}: no process started`)
    } finally {
      await daemon.stop()
      launcher.killAll()
    }
  }
})
