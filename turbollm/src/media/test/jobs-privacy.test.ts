// Where generation data goes while jobs run on a real daemon: network destinations, telemetry, the daemon log and the
// inputs left in ComfyUI (checks.md measure:mgen-network-destinations, inspect:mgen-telemetry-payloads,
// inspect:mgen-log-privacy, flow:mgen-comfy-input-cleanup). Each capture wraps one process-wide entry point and is
// restored when the test ends.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { ComfyStub } from './test-support/comfy-stub'
import type { InputImage, JobRecord, SubmitBody } from './test-support/contract-client'
import type { EventLog } from './test-support/event-log'
import { captureConnections, captureDaemonLog, captureTelemetry, waitUntil } from './test-support/jobs-capture'
import { subscribed } from './test-support/jobs-daemon'
import { asInput } from './test-support/jobs-images'
import { bootMediaDaemon, type MediaBootOptions, type MediaDaemon } from './test-support/media-daemon'
import { ALL_MODES, type Mode, TestBackend } from './test-support/test-backend'
import { fixtureBytes } from './test-support/vectors'

async function boot(t: TestContext, opts: MediaBootOptions): Promise<MediaDaemon> {
  const daemon = await bootMediaDaemon(opts)
  t.after(() => daemon.stop())
  return daemon
}

async function startStub(t: TestContext): Promise<ComfyStub> {
  const stub = await new ComfyStub().start()
  t.after(() => stub.stop())
  return stub
}

async function submitAccepted(d: MediaDaemon, body: SubmitBody, image?: InputImage): Promise<string> {
  const answer = await d.client.submit(body, image)
  assert.ok(answer.status >= 200 && answer.status < 300, `submission answered ${answer.status} ${JSON.stringify(answer.body)}`)
  return answer.body.id
}

async function record(d: MediaDaemon, jobId: string): Promise<JobRecord> {
  const status = await d.client.status(jobId)
  assert.equal(status.status, 200, `status of ${jobId} answered ${status.status} ${JSON.stringify(status.body)}`)
  return status.body.record
}

function inputImage(): InputImage {
  return asInput(fixtureBytes('input-4x4.png'), 'input-4x4.png', 'image/png')
}

/** One job of `mode` with `prompt` and `seed`, with an input image for the image modes. */
function modeJob(mode: Mode, prompt: string, seed?: number): { body: SubmitBody; image?: InputImage } {
  const body: SubmitBody = { mode, prompt, origin: { kind: 'api', request: `privacy-${mode}` } }
  if (seed !== undefined) body.seed = seed
  if (mode.endsWith('_video')) body.length_s = 4
  return mode.startsWith('image_') ? { body, image: inputImage() } : { body }
}

/** Runs one job of each mode to its end and returns the job IDs. */
async function fourJobs(d: MediaDaemon, events: EventLog, prompt: string, seed?: number): Promise<string[]> {
  const ids: string[] = []
  for (const mode of ALL_MODES) {
    const { body, image } = modeJob(mode, prompt, seed)
    const id = await submitAccepted(d, body, image)
    const end = await events.waitForEnd(id, 30_000)
    assert.equal(end.data.state, 'done', `${mode} job ended ${String(end.data.state)}`)
    ids.push(id)
  }
  return ids
}

test('MGEN-C-081.1 during a job TurboLLM opens no network connection for it other than to the selected backend and the requesting client', async (t) => {
  const net = captureConnections()
  t.after(() => net.restore())
  const stub = await startStub(t)
  const d = await boot(t, { backend: 'comfyui', comfyui: { url: stub.url } })
  const events = await subscribed(d)
  await fourJobs(d, events, 'a red fox')
  const daemonPort = Number(new URL(d.origin).port)
  assert.ok(net.connections.some((c) => c.port === stub.port), 'the run reached comfy-stub')
  const other = net.connections.filter((c) => !(['127.0.0.1', 'localhost'].includes(c.host) && [stub.port, daemonPort].includes(c.port)))
  assert.deepEqual(other, [], 'connections to a destination other than comfy-stub and the requesting client')
})

const TELEMETRY_CANARY = 'TELEMETRY-CANARY-7f3a'
const TELEMETRY_SEED = 913_577

test('MGEN-C-081.2 telemetry sent during a job contains no prompt text, no media and no job parameters', async (t) => {
  const backend = new TestBackend()
  const d = await boot(t, { backends: { test: backend } })
  const telemetry = d.deps.telemetry
  assert.ok(telemetry, 'the daemon has a telemetry emitter')
  const capture = captureTelemetry(telemetry)
  t.after(() => capture.restore())
  const events = await subscribed(d)
  const ids = await fourJobs(d, events, TELEMETRY_CANARY, TELEMETRY_SEED)
  const first = await record(d, ids[0])
  assert.equal(first.requested.prompt, TELEMETRY_CANARY, 'the jobs carried the canary prompt')
  assert.equal(first.resolved.seed, TELEMETRY_SEED, 'the jobs carried the canary seed')
  const media = [fixtureBytes('output-with-metadata.png'), fixtureBytes('input-4x4.png')]
  for (const call of capture.calls) {
    const text = JSON.stringify(call.args, (_key, value) => (value instanceof Uint8Array ? `<${value.length} bytes>` : value))
    const label = `telemetry ${call.method}(${text.slice(0, 200)})`
    assert.ok(!text.includes(TELEMETRY_CANARY), `${label} carries the prompt`)
    assert.ok(!text.includes(String(TELEMETRY_SEED)), `${label} carries the seed`)
    for (const id of ids) assert.ok(!text.includes(id), `${label} carries job ID ${id}`)
    for (const bytes of media) assert.ok(!text.includes(bytes.toString('base64').slice(0, 64)), `${label} carries media bytes`)
    assert.ok(!call.args.some((arg) => arg instanceof Uint8Array), `${label} carries bytes`)
  }
})

const LOG_CANARY = 'LOG-CANARY-19c2'

/** Runs one done and one failed job with the canary prompt while the daemon log is captured. */
async function loggedJobs(t: TestContext, captureBodies: boolean): Promise<{ lines: string[]; done: string; failed: string; events: EventLog }> {
  const backend = new TestBackend().next({}).next({ failure: 'sampler exploded' })
  const d = await boot(t, { backends: { test: backend }, configure: (c) => (c.requestLog.captureBodies = captureBodies) })
  const events = await subscribed(d)
  const log = captureDaemonLog()
  try {
    const body = { mode: 'text_to_image' as const, prompt: LOG_CANARY, origin: { kind: 'api', request: 'log-privacy' } }
    const done = await submitAccepted(d, body)
    const failed = await submitAccepted(d, body)
    await events.waitForEnd(done)
    await events.waitForEnd(failed)
    return { lines: [...log.lines], done, failed, events }
  } finally {
    log.restore()
  }
}

function statesOf(events: EventLog, jobId: string): string[] {
  return [...new Set(events.forJob(jobId).map((e) => String(e.data.state)))]
}

test('MGEN-C-081.3 with "Log prompts and responses" off the daemon log holds no prompt text from a job', async (t) => {
  const off = await loggedJobs(t, false)
  assert.deepEqual(off.lines.filter((line) => line.includes(LOG_CANARY)), [], 'the log holds the prompt with the setting off')
  for (const jobId of [off.done, off.failed]) {
    const lines = off.lines.filter((line) => line.includes(jobId))
    for (const state of statesOf(off.events, jobId)) {
      const line = lines.find((l) => new RegExp(`\\b${state}\\b`).test(l))
      assert.ok(line, `no log line for ${jobId} entering ${state}`)
      assert.match(line, /\bapi\b/, `the ${state} line names no origin kind`)
      assert.match(line, /\btext_to_image\b/, `the ${state} line names no mode`)
    }
  }
  assert.ok(off.lines.some((line) => line.includes(off.failed) && line.includes('backend_failed')), 'the failure line names its category')
  const on = await loggedJobs(t, true)
  assert.ok(on.lines.some((line) => line.includes(LOG_CANARY)), 'control: with the setting on the prompt appears in the log')
})

test('MGEN-C-082.1 after an image to image job the input TurboLLM uploaded is no longer in the ComfyUI input folder', async (t) => {
  const stub = await startStub(t)
  stub.inputFiles.set('user-file.png', fixtureBytes('input-4x4.png'))
  stub.next({}).next({ holdBeforeStep: 1 })
  const d = await boot(t, { backend: 'comfyui', comfyui: { url: stub.url } })
  const events = await subscribed(d)
  const night: SubmitBody = { mode: 'image_to_image', prompt: 'night', origin: { kind: 'api', request: 'cleanup' } }
  const done = await submitAccepted(d, night, inputImage())
  await events.waitForEnd(done)
  assert.equal(stub.requestsTo('/upload/image').length, 1, 'the done job uploaded its input')
  await waitUntil(() => stub.inputFiles.size === 1, 'removal of the done job input')
  const cancelled = await submitAccepted(d, night, inputImage())
  await events.waitFor((e) => e.event === 'mgen.job' && e.data.id === cancelled && e.data.state === 'rendering', 'second job rendering')
  await stub.waitForPrompts(2)
  assert.equal(stub.requestsTo('/upload/image').length, 2, 'the second job uploaded its input')
  const cancel = await d.client.cancel(cancelled)
  assert.equal(cancel.body.state, 'cancelled', `cancel answered ${cancel.status} ${JSON.stringify(cancel.body)}`)
  await events.waitForEnd(cancelled)
  await waitUntil(() => stub.inputFiles.size === 1, 'removal of the cancelled job input')
  assert.deepEqual([...stub.inputFiles.keys()], ['user-file.png'], 'a file placed by someone else was removed')
})
