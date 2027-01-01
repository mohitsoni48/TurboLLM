// flow:mgen-autostart-local (checks.md): a configured local ComfyUI that is stopped is started with the start command
// the user typed, in the working folder the user gave, once, and the job renders once it answers; a subscriber hears
// availability go stopped_startable -> starting -> ready without reading it again (MGEN-C-003.1, MGEN-C-004.2,
// vectors mgen_comfy_start cs-001/cs-002). Real clock: the start program serves comfy-stub after a short delay.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-timeout=180000 src/media/test/autostart-local.test.ts
import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { test } from 'node:test'
import { bootComfyHost } from './test-support/autostart-daemon'
import { ComfyLauncher, freeLoopbackPort, isRunning } from './test-support/autostart-launcher'
import type { ReceivedEvent } from './test-support/event-log'
import { acceptedJobId, jobEnd, stageKey, stagesOf } from './test-support/forward-jobs'
import { textToImage } from './test-support/media-daemon'

const START_DELAY_MS = 1500
const JOB_DEADLINE_MS = 60_000

async function localHost(launcher: ComfyLauncher) {
  const port = await freeLoopbackPort()
  const daemon = await bootComfyHost({
    url: `http://127.0.0.1:${port}`,
    startCommand: launcher.startCommand(port, START_DELAY_MS),
    workingFolder: launcher.folder,
  })
  return { daemon, port }
}

test('MGEN-C-003.1 a job for a stopped local ComfyUI runs the start command once in the working folder, shows starting_backend, then renders', async () => {
  const launcher = ComfyLauncher.create()
  const { daemon, port } = await localHost(launcher)
  try {
    const events = daemon.subscribe()
    const before = await daemon.client.availability()
    assert.equal(before.status, 200, `availability read answered ${before.status}: ${JSON.stringify(before.body)}`)
    assert.equal(before.body.state, 'stopped_startable', 'both fields set and the address on this machine: startable (av-002)')

    const first = acceptedJobId(await daemon.client.submit(textToImage('fox')), 'the first submission')
    const end = jobEnd(await events.waitForEnd(first, JOB_DEADLINE_MS))
    assert.equal(end.state, 'done', `the job renders once ComfyUI answers: ${JSON.stringify(end)}`)

    const stages = stagesOf(events, first)
    assert.ok(stages.includes('starting_backend'), `stage starting_backend shown: ${stages.join(' > ')}`)
    assert.ok(stages.indexOf('starting_backend') < stages.indexOf('rendering'), `starting_backend before rendering: ${stages.join(' > ')}`)
    const firstStep = events.forJob(first).findIndex((e) => typeof e.data.step === 'number' && e.data.step > 0)
    const starting = events.forJob(first).findIndex((e) => stageKey(e) === 'starting_backend')
    assert.ok(starting >= 0 && starting < firstStep, 'starting_backend comes before any render step')

    const runs = launcher.runs()
    assert.equal(runs.length, 1, 'the start command ran exactly once')
    assert.equal(realpathSync(runs[0].cwd), realpathSync(launcher.folder), 'run in the working folder')
    assert.deepEqual(
      runs[0].argv.slice(1).map((arg, i) => (i === 0 ? realpathSync(arg) : arg)),
      [realpathSync(launcher.program), launcher.runsFile, String(port), String(START_DELAY_MS)],
      'the command line exactly as typed',
    )
    assert.equal(runs[0].uid, process.getuid?.() ?? null, 'run as the user running the daemon')
    assert.ok(isRunning(runs[0].pid), 'TurboLLM does not stop the ComfyUI it started')

    const second = acceptedJobId(await daemon.client.submit(textToImage('fox again')), 'the second submission')
    assert.equal(jobEnd(await events.waitForEnd(second, JOB_DEADLINE_MS)).state, 'done')
    assert.equal(launcher.runs().length, 1, 'control: ComfyUI answering, no second start')
  } finally {
    await daemon.stop()
    launcher.killAll()
  }
})

/** The availability state an event or snapshot part carries (a bare state, or `{ state }`). */
function availabilityState(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && typeof (value as { state?: unknown }).state === 'string') return (value as { state: string }).state
  return null
}

function heardStates(events: readonly ReceivedEvent[]): string[] {
  const states: string[] = []
  for (const event of events) {
    const state =
      event.event === 'mgen.snapshot' ? availabilityState(event.data.availability) : event.event === 'mgen.availability' ? availabilityState(event.data) : null
    if (state !== null && states.at(-1) !== state) states.push(state)
  }
  return states
}

test('MGEN-C-004.2 a subscriber hears availability go stopped_startable, starting, ready while ComfyUI is started, without polling', async () => {
  const launcher = ComfyLauncher.create()
  const { daemon } = await localHost(launcher)
  try {
    const events = daemon.subscribe()
    acceptedJobId(await daemon.client.submit(textToImage('fox')), 'the submission')
    await events.waitFor(
      (e) => e.event === 'mgen.availability' && availabilityState(e.data) === 'ready',
      'availability ready on the event stream',
      JOB_DEADLINE_MS,
    )
    const heard = heardStates(events.events)
    const order = ['stopped_startable', 'starting', 'ready'].map((state) => heard.indexOf(state))
    assert.ok(order.every((at) => at >= 0) && order[0] < order[1] && order[1] < order[2], `heard in order: ${heard.join(' > ')}`)
    assert.equal(launcher.runs().length, 1, 'one start')
  } finally {
    await daemon.stop()
    launcher.killAll()
  }
})
