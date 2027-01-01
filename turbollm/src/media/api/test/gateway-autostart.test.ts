// flow:mgap-autostart-backend (checks.md): with ComfyUI configured on this machine and stopped, an image request made to
// the /v1 endpoint is accepted and its job goes through stage starting_backend (MGEN-C-003) before it renders, with one
// launch of the start command; with a start command whose ComfyUI never answers, the request answers 503
// backend_start_failed once value:mgen.backend.start_timeout_s has passed on the media clock (MGAP-C-001.5). The start
// program is the parent's comfy-install stand-in (autostart-launcher.ts), which serves comfy-stub after a delay.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-timeout=180000 src/media/api/test/gateway-autostart.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bootComfyHost } from '../../test/test-support/autostart-daemon'
import { ComfyLauncher, freeLoopbackPort } from '../../test/test-support/autostart-launcher'
import { stageKey, stagesOf } from '../../test/test-support/forward-jobs'
import { until } from '../../test/test-support/forward-wait'
import { ManualClock } from '../../test/test-support/media-daemon'
import { MGEN_VALUES } from '../../test/test-support/vectors'
import { WireRequest } from './test-support/held-wire-client'

const START_DELAY_MS = 1_500
const START_TIMEOUT_MS = MGEN_VALUES.startTimeoutS * 1_000

test('MGAP-C-001.5 with ComfyUI configured on this machine and stopped, an image request is accepted, its job goes through starting_backend once, and the answer carries the image', async () => {
  const launcher = ComfyLauncher.create()
  const port = await freeLoopbackPort()
  const daemon = await bootComfyHost({ url: `http://127.0.0.1:${port}`, startCommand: launcher.startCommand(port, START_DELAY_MS), workingFolder: launcher.folder })
  try {
    const events = daemon.subscribe()
    await events.opened
    const answer = new WireRequest(daemon.origin, 'POST', '/v1/images/generations', { prompt: 'a red fox' })
    await answer.done

    assert.equal(answer.status, 200, `MGAP-C-001.5: ${answer.describe()}`)
    const body = answer.json() as { data?: unknown[]; turbollm?: { job_id?: string } }
    assert.equal(body.data?.length, 1, 'MGAP-C-001.5: one data entry')
    const jobId = String(body.turbollm?.job_id)
    const stages = stagesOf(events, jobId)
    assert.ok(stages.includes('starting_backend') && stages.indexOf('starting_backend') < stages.indexOf('rendering'), `MGAP-C-001.5: starting_backend before rendering: ${stages.join(' > ')}`)
    assert.equal(launcher.runs().length, 1, 'MGAP-C-001.5: the start command ran exactly once')
  } finally {
    await daemon.stop()
    launcher.killAll()
  }
})

test('MGAP-C-001.5 with a start command whose ComfyUI never answers, an image request answers 503 backend_start_failed after the start timeout', async () => {
  const launcher = ComfyLauncher.create()
  const port = await freeLoopbackPort()
  const clock = new ManualClock()
  const daemon = await bootComfyHost({ url: `http://127.0.0.1:${port}`, startCommand: launcher.startCommand(port, 'never'), workingFolder: launcher.folder, clock })
  try {
    const events = daemon.subscribe()
    await events.opened
    const answer = new WireRequest(daemon.origin, 'POST', '/v1/images/generations', { prompt: 'a red fox' })
    const starting = events.waitFor((e) => e.event === 'mgen.job' && stageKey(e) === 'starting_backend', 'stage starting_backend')
    const first = await Promise.race([starting.then(() => 'starting' as const), answer.done.then(() => 'answered' as const)])
    assert.equal(first, 'starting', `MGAP-C-001.5: the request made a job that started the backend, instead: ${answer.describe()}`)
    await until(() => (clock.pending() > 0 ? true : undefined), 'the start wait to be set on the media clock')
    assert.equal(answer.settled, false, `MGAP-C-001.5: held while ComfyUI starts: ${answer.describe()}`)
    clock.advance(START_TIMEOUT_MS + 1_000)
    await answer.done

    assert.equal(answer.status, 503, `MGAP-C-001.5: ${answer.describe()}`)
    assert.equal((answer.json().error as { code?: string } | undefined)?.code, 'backend_start_failed', `MGAP-C-001.5: ${answer.describe()}`)
  } finally {
    await daemon.stop()
    launcher.killAll()
  }
})
