// flow:mgen-autostart-timeout and flow:mgen-autostart-cannot-run (checks.md): a started ComfyUI that never answers
// fails its job with backend_start_failed once value:mgen.backend.start_timeout_s passes, not a second earlier, and
// the jobs behind it fail the same way after one start attempt (MGEN-C-003.2, MGEN-C-003.4, vectors mgen_comfy_start
// cs-003/cs-004/cs-005); a start command that cannot be run fails at once, without waiting for the timeout
// (MGEN-C-003.6, cs-009/cs-010/cs-011). The start wait runs on the media module's injected clock (ManualClock).
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-timeout=180000 src/media/test/autostart-timeout.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bootComfyHost } from './test-support/autostart-daemon'
import { ComfyLauncher, freeLoopbackPort } from './test-support/autostart-launcher'
import type { EventLog } from './test-support/event-log'
import { acceptedJobId, jobEnd, stageKey, type JobEnd } from './test-support/forward-jobs'
import { until } from './test-support/forward-wait'
import { ManualClock, textToImage, type MediaDaemon } from './test-support/media-daemon'
import { MGEN_VALUES, specStrings } from './test-support/vectors'

const START_TIMEOUT_MS = MGEN_VALUES.startTimeoutS * 1000
const STRINGS = specStrings()

async function neverAnsweringHost(launcher: ComfyLauncher, clock: ManualClock): Promise<MediaDaemon> {
  const port = await freeLoopbackPort()
  return bootComfyHost({ url: `http://127.0.0.1:${port}`, startCommand: launcher.startCommand(port, 'never'), workingFolder: launcher.folder, clock })
}

async function submitAll(daemon: MediaDaemon, prompts: string[]): Promise<string[]> {
  const ids: string[] = []
  for (const prompt of prompts) ids.push(acceptedJobId(await daemon.client.submit(textToImage(prompt)), `submission "${prompt}"`))
  return ids
}

/** Waits until the first job shows starting_backend and the start wait is on the clock. */
async function startWaitArmed(events: EventLog, jobId: string, clock: ManualClock): Promise<void> {
  await events.waitFor((e) => e.event === 'mgen.job' && e.data.id === jobId && stageKey(e) === 'starting_backend', 'stage starting_backend')
  await until(() => (clock.pending() > 0 ? true : undefined), 'the start wait to be set on the media clock')
}

function assertStartFailed(end: JobEnd, what: string): void {
  assert.equal(end.state, 'failed', `${what}: ${JSON.stringify(end)}`)
  assert.equal(end.category, 'backend_start_failed', `${what}: ${JSON.stringify(end)}`)
  assert.equal(end.reason, STRINGS['mgen.error.backend_start_failed'], `${what}: the reason is the string`)
}

test('MGEN-C-003.2 a started ComfyUI that does not answer within the start timeout fails the job with backend_start_failed, not before', async () => {
  const launcher = ComfyLauncher.create()
  const clock = new ManualClock()
  const daemon = await neverAnsweringHost(launcher, clock)
  try {
    const events = daemon.subscribe()
    const [job] = await submitAll(daemon, ['one'])
    await startWaitArmed(events, job, clock)

    clock.advance(START_TIMEOUT_MS - 1000)
    const boundary = await daemon.client.status(job)
    assert.equal(boundary.status, 200, `status read answered ${boundary.status}`)
    assert.equal(boundary.body.stage?.replace(/^mgen\.stage\./, ''), 'starting_backend', 'one second before the timeout: still starting')
    assert.equal(events.forJob(job).some((e) => e.data.end != null), false, 'not ended one second before the timeout')

    clock.advance(2000)
    assertStartFailed(jobEnd(await events.waitForEnd(job)), 'after the timeout')
  } finally {
    await daemon.stop()
    launcher.killAll()
  }
})

test('MGEN-C-003.4 three jobs queued while ComfyUI fails to start cause one start attempt and all end backend_start_failed', async () => {
  const launcher = ComfyLauncher.create()
  const clock = new ManualClock()
  const daemon = await neverAnsweringHost(launcher, clock)
  try {
    const events = daemon.subscribe()
    const jobs = await submitAll(daemon, ['one', 'two', 'three'])
    await startWaitArmed(events, jobs[0], clock)
    await until(() => (launcher.runs().length > 0 ? true : undefined), 'the start program to record its run')

    clock.advance(START_TIMEOUT_MS + 1000)
    for (const job of jobs) assertStartFailed(jobEnd(await events.waitForEnd(job)), `job ${jobs.indexOf(job) + 1}`)
    assert.equal(launcher.runs().length, 1, 'one start attempt for the whole queue run')
  } finally {
    await daemon.stop()
    launcher.killAll()
  }
})

test('MGEN-C-003.6 a start program or working folder that does not exist fails the jobs with backend_start_failed without waiting for the timeout', async () => {
  const launcher = ComfyLauncher.create()
  const port = await freeLoopbackPort()
  const broken = [
    { name: 'missing program', startCommand: launcher.missingProgramCommand(port), workingFolder: launcher.folder },
    { name: 'missing folder', startCommand: launcher.startCommand(port, 1000), workingFolder: launcher.missingFolder() },
  ]
  for (const variant of broken) {
    const clock = new ManualClock()
    const daemon = await bootComfyHost({ url: `http://127.0.0.1:${port}`, ...variant, clock })
    try {
      const events = daemon.subscribe()
      const before = await daemon.client.availability()
      assert.equal(before.status, 200, `${variant.name}: availability read answered ${before.status}: ${JSON.stringify(before.body)}`)
      assert.equal(before.body.state, 'stopped_startable', `${variant.name}: both fields set, so startable before the attempt`)
      const jobs = await submitAll(daemon, ['one', 'two'])
      for (const job of jobs) assertStartFailed(jobEnd(await events.waitForEnd(job, 10_000)), `${variant.name}, clock never advanced`)
      assert.equal(launcher.runs().length, 0, `${variant.name}: the start program never ran`)
    } finally {
      await daemon.stop()
      launcher.killAll()
    }
  }
})
