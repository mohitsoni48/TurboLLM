// Job submission on a real daemon: the answer, field validation, untrusted input images, request keys, the not
// configured refusal and the availability read (checks.md contract:mgen-submit-answer, contract:mgen-submit-validation,
// contract:mgen-untrusted-input-image, contract:mgen-request-key, flow:mgen-not-configured (daemon half),
// contract:mgen-availability-states).
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { freePort } from '../../test-support/stand-in-engine'
import { tmpDir } from '../../test-support/tmp'
import { ComfyStub } from './test-support/comfy-stub'
import { ContractClient, type SubmitBody } from './test-support/contract-client'
import { captureConnections } from './test-support/jobs-capture'
import { linkToken, subscribed } from './test-support/jobs-daemon'
import { asInput, pngImage } from './test-support/jobs-images'
import {
  assertSubmissionAnswer,
  caseSubmission,
  queueLength,
  queueShape,
  readQueue,
  type SubmissionCase,
  type SubmissionExpect,
  type SubmissionInput,
} from './test-support/jobs-submissions'
import { bootMediaDaemon, type MediaBootOptions, type MediaDaemon, textToImage } from './test-support/media-daemon'
import { chatOrigin } from './test-support/references'
import { TestBackend } from './test-support/test-backend'
import { fixtureBytes, loadVectors, MGEN_VALUES, specStrings } from './test-support/vectors'

const ALL_MODES = ['text_to_image', 'text_to_video', 'image_to_image', 'image_to_video']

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

/** A daemon on the test-backend whose first job holds before any step, with `queued` jobs submitted. */
async function heldQueue(t: TestContext, queued: number): Promise<MediaDaemon> {
  const backend = new TestBackend().next({ holdBeforeStep: 0 })
  const d = await boot(t, { backends: { test: backend } })
  for (let i = 0; i < queued; i++) {
    const answer = await d.client.submit(textToImage(`queued ${i}`))
    assert.equal(answer.status < 300, true, `setup submission answered ${answer.status} ${JSON.stringify(answer.body)}`)
  }
  await backend.waitForAccepted(1)
  return d
}

/** Runs the vector cases whose note names `tag` (all cases when `tag` is null) and checks each answer. */
async function runVectorCases(d: MediaDaemon, criterion: string, select: (c: SubmissionCase) => boolean): Promise<number> {
  const cases = loadVectors<SubmissionInput, SubmissionExpect>('mgen_submission').cases.filter(select)
  assert.ok(cases.length > 0, `${criterion}: no vector case selected`)
  for (const vector of cases) {
    const { body, image } = caseSubmission(vector.input, vector.id)
    const answer = await d.client.submit(body, image)
    assertSubmissionAnswer(answer, vector.expect, `${criterion} ${vector.id} (${vector.note})`)
  }
  return cases.length
}

const noted = (tag: string) => (c: SubmissionCase) => c.note.includes(tag)

test('MGEN-C-002.1 a submission with no ComfyUI address set is refused with category not_configured', async (t) => {
  const d = await boot(t, { backend: 'comfyui', comfyui: { url: '' } })
  const answer = await d.client.submit(textToImage('fox'))
  assert.ok(answer.failure, `expected a not_configured refusal, got ${answer.status} ${JSON.stringify(answer.body)}`)
  assert.equal(answer.failure.category, 'not_configured')
  assert.equal(answer.failure.code, 'mgen.error.not_configured')
  assert.equal(answer.failure.reason, specStrings()['mgen.error.not_configured'])
  assert.equal((answer.body as { id?: string }).id, undefined, 'a refusal carries no job ID')
})

test('MGEN-C-002.2 after a not_configured refusal the queue holds no job and no job record exists for it', async (t) => {
  const d = await boot(t, { backend: 'comfyui', comfyui: { url: '' } })
  const before = await readQueue(d.client, 'MGEN-C-002.2')
  const answer = await d.client.submit(textToImage('fox'))
  assert.equal(answer.failure?.category, 'not_configured', `the submission answered ${answer.status} ${JSON.stringify(answer.body)}`)
  const after = await readQueue(d.client, 'MGEN-C-002.2')
  assert.deepEqual(queueShape(after), queueShape(before))
  assert.equal(queueLength(after), 0)
  const refusedId = (answer.body as { id?: string }).id
  if (refusedId !== undefined) assert.equal((await d.client.status(refusedId)).status, 404, 'no job record exists for the refusal')
})

test('MGEN-C-004.1 availability reads not_configured, stopped_startable, ready, unreachable for a silent remote and unreachable without a start command or working folder', async (t) => {
  const net = captureConnections()
  t.after(() => net.restore())
  const stub = await startStub(t)
  const stoppedLocal = `http://127.0.0.1:${await freePort()}`
  const folder = tmpDir('tllm-mgen-comfy-folder-')
  const start = { startCommand: 'node start-comfy.js', workingFolder: folder }
  const configurations: [string, MediaBootOptions['comfyui'], string][] = [
    ['none', { url: '' }, 'not_configured'],
    ['stopped_local', { url: stoppedLocal, ...start }, 'stopped_startable'],
    ['running_local', { url: stub.url, ...start }, 'ready'],
    ['silent_remote', { url: 'http://192.0.2.1:8188', ...start }, 'unreachable'],
    ['stopped_local_no_command', { url: stoppedLocal, startCommand: '', workingFolder: folder }, 'unreachable'],
    ['stopped_local_no_folder', { url: stoppedLocal, startCommand: start.startCommand, workingFolder: '' }, 'unreachable'],
  ]
  for (const [name, comfyui, expected] of configurations) {
    const d = await bootMediaDaemon({ backend: 'comfyui', comfyui })
    try {
      const events = await subscribed(d)
      const read = await d.client.availability()
      assert.equal(read.status, 200, `${name}: availability answered ${read.status} ${JSON.stringify(read.body)}`)
      assert.equal(read.body.state, expected, `${name}: availability`)
      if (expected === 'ready') assert.deepEqual([...(read.body.modes as string[])].sort(), [...ALL_MODES].sort(), `${name}: modes`)
      const snapshot = await events.waitFor((e) => e.event === 'mgen.snapshot', `${name}: subscriber snapshot`)
      assert.equal((snapshot.data.availability as { state?: string } | undefined)?.state, expected, `${name}: snapshot availability`)
    } finally {
      await d.stop()
    }
  }
  assert.equal(net.connections.filter((c) => c.host === '192.0.2.1').length > 0, true, 'the silent remote address was health-checked')
})

test('MGEN-C-010.1 a valid submission returns a job ID, state queued and a jobs-ahead count before any render starts', async (t) => {
  const stub = await startStub(t)
  stub.next({ holdBeforeStep: 0 })
  const d = await boot(t, { backend: 'comfyui', comfyui: { url: stub.url } })
  const running = await d.client.submit(textToImage('already running'))
  assert.equal(running.status < 300, true, `the first submission answered ${running.status} ${JSON.stringify(running.body)}`)
  await stub.waitForPrompts(1)
  const answer = await d.client.submit(videoBody(chatOrigin(d.deps)))
  assert.ok(answer.status >= 200 && answer.status < 300, `answered ${answer.status} ${JSON.stringify(answer.body)}`)
  assert.equal(typeof answer.body.id, 'string')
  assert.ok(answer.body.id.length > 0)
  assert.notEqual(answer.body.id, running.body.id)
  assert.equal(answer.body.state, 'queued')
  assert.equal(answer.body.jobs_ahead, 1)
  assert.equal(stub.prompts.length, 1, 'comfy-stub received no prompt for the new job before the answer')
})

function videoBody(origin: { conversation: string; message: string }): SubmitBody {
  return {
    mode: 'text_to_video',
    prompt: 'waves',
    negative_prompt: 'blur',
    width: 832,
    height: 480,
    length_s: 4,
    seed: 7,
    steps: 25,
    workflow_id: 'default.text_to_video',
    origin: { kind: 'chat', ...origin },
  }
}

test('MGEN-C-010.2 the job record holds the submitted mode, requested parameters and origin exactly as submitted', async (t) => {
  const stub = await startStub(t)
  stub.next({ holdBeforeStep: 0 })
  const d = await boot(t, { backend: 'comfyui', comfyui: { url: stub.url } })
  const running = await d.client.submit(textToImage('already running'))
  assert.equal(running.status < 300, true, `the first submission answered ${running.status} ${JSON.stringify(running.body)}`)
  await stub.waitForPrompts(1)
  const body = videoBody(chatOrigin(d.deps))
  const answer = await d.client.submit(body)
  assert.equal(answer.status < 300, true, `answered ${answer.status} ${JSON.stringify(answer.body)}`)
  const status = await d.client.status(answer.body.id)
  assert.equal(status.status, 200, `status answered ${status.status} ${JSON.stringify(status.body)}`)
  const { record } = status.body
  assert.equal(record.mode, body.mode)
  for (const field of ['prompt', 'negative_prompt', 'width', 'height', 'length_s', 'seed', 'steps', 'workflow_id'] as const) {
    assert.deepEqual(record.requested[field], body[field], `requested ${field}`)
  }
  assert.deepEqual(record.origin, body.origin)
})

test('MGEN-C-011.1 an empty prompt is refused with invalid_input naming prompt', async (t) => {
  const d = await heldQueue(t, 2)
  const ran = await runVectorCases(d, 'MGEN-C-011.1', (c) => ['sub-001', 'sub-002', 'sub-003', 'sub-004', 'sub-005', 'sub-006', 'sub-007'].includes(c.id))
  assert.equal(ran, 7)
})

test('MGEN-C-011.2 an input image whose content is not PNG, JPEG or WebP is refused naming the input image whatever its declared type', async (t) => {
  const stub = await startStub(t)
  const d = await boot(t, { backend: 'comfyui', comfyui: { url: stub.url } })
  const events = await subscribed(d)
  const night = { mode: 'image_to_image' as const, prompt: 'night', origin: { kind: 'api', request: 'untrusted' } }
  for (const fixture of ['input-gif-named.png', 'output-text-named.png']) {
    const answer = await d.client.submit(night, asInput(fixtureBytes(fixture), fixture, 'image/png'))
    assertSubmissionAnswer(answer, { accepted: false, category: 'invalid_input', fields: ['input_image'] }, `MGEN-C-011.2 ${fixture}`)
  }
  const control = await d.client.submit(night, asInput(fixtureBytes('input-4x4.png'), 'input-4x4.png', 'image/png'))
  assertSubmissionAnswer(control, { accepted: true }, 'MGEN-C-011.2 control PNG')
  await events.waitForEnd(control.body.id)
  assert.equal(stub.requestsTo('/upload/image').length, 1, 'comfy-stub received an upload for the accepted PNG only')
})

test('MGEN-C-011.3 an input image over the byte limit or with a side over the side limit is refused naming the input image', async (t) => {
  const stub = await startStub(t)
  const d = await boot(t, { backend: 'comfyui', comfyui: { url: stub.url } })
  const events = await subscribed(d)
  const night = { mode: 'image_to_image' as const, prompt: 'night', origin: { kind: 'api', request: 'limits' } }
  const side = MGEN_VALUES.inputMaxSide
  const inputs: [string, Buffer, boolean][] = [
    ['png_at_max_bytes', pngImage(4000, 3000, MGEN_VALUES.inputMaxBytes), true],
    ['png_one_byte_over', pngImage(4000, 3000, MGEN_VALUES.inputMaxBytes + 1), false],
    ['png_8192_wide', pngImage(side, 1), true],
    ['png_8193_high', pngImage(1, side + 1), false],
  ]
  const accepted: string[] = []
  for (const [name, bytes, ok] of inputs) {
    const answer = await d.client.submit(night, asInput(bytes, `${name}.png`, 'image/png'))
    const expect = ok ? { accepted: true } : { accepted: false, category: 'invalid_input', fields: ['input_image'] }
    assertSubmissionAnswer(answer, expect, `MGEN-C-011.3 ${name}`)
    if (ok) accepted.push(answer.body.id)
  }
  for (const id of accepted) await events.waitForEnd(id, 60_000)
  assert.equal(stub.requestsTo('/upload/image').length, 2, 'comfy-stub received uploads for the two accepted inputs only')
})

test('MGEN-C-011.4 an image mode with no input image and a text mode with one are each refused naming the input image', async (t) => {
  const d = await heldQueue(t, 2)
  const ran = await runVectorCases(d, 'MGEN-C-011.4', noted('MGEN-C-011.4'))
  assert.equal(ran, 4)
})

test('MGEN-C-011.5 a length, step count or seed outside its range is refused naming that field, and two bad fields are both listed', async (t) => {
  const d = await heldQueue(t, 2)
  const ran = await runVectorCases(d, 'MGEN-C-011.5', (c) => c.note.includes('MGEN-C-011.5') || c.id === 'sub-032')
  assert.equal(ran, 14)
})

test('MGEN-C-011.6 after any invalid_input refusal the queue is unchanged', async (t) => {
  const d = await heldQueue(t, 2)
  const cases = loadVectors<SubmissionInput, SubmissionExpect>('mgen_submission').cases
  let refusals = 0
  for (const vector of cases) {
    const before = await readQueue(d.client, 'MGEN-C-011.6')
    const { body, image } = caseSubmission(vector.input, vector.id)
    const answer = await d.client.submit(body, image)
    assertSubmissionAnswer(answer, vector.expect, `MGEN-C-011.6 ${vector.id}`)
    const after = await readQueue(d.client, 'MGEN-C-011.6')
    if (vector.expect.accepted) {
      assert.equal(queueLength(after), queueLength(before) + 1, `${vector.id}: an accepted case adds one job`)
      continue
    }
    refusals++
    assert.deepEqual(queueShape(after), queueShape(before), `${vector.id}: the queue changed after a refusal`)
  }
  assert.ok(refusals >= 15, `only ${refusals} refusals were exercised`)
})

test('MGEN-C-012.1 submitting twice with one request key returns the same job ID and the queue grows by one', async (t) => {
  const stub = await startStub(t)
  stub.next({ holdBeforeStep: 0 })
  const d = await boot(t, { backend: 'comfyui', comfyui: { url: stub.url } })
  const before = queueLength(await readQueue(d.client, 'MGEN-C-012.1'))
  const first = await d.client.submit(textToImage('fox', { request_key: 'k-1' }))
  const second = await d.client.submit(textToImage('fox', { request_key: 'k-1' }))
  assert.equal(first.status < 300, true, `answered ${first.status} ${JSON.stringify(first.body)}`)
  assert.equal(second.body.id, first.body.id)
  assert.equal(queueLength(await readQueue(d.client, 'MGEN-C-012.1')), before + 1)
  const race = await Promise.all(Array.from({ length: 5 }, () => d.client.submit(textToImage('race', { request_key: 'k-2' }))))
  assert.equal(new Set(race.map((answer) => answer.body.id)).size, 1, 'five concurrent submissions with one key answer one job')
  assert.equal(typeof race[0].body.id, 'string')
  assert.equal(queueLength(await readQueue(d.client, 'MGEN-C-012.1')), before + 2)
})

test('MGEN-C-012.2 the same request key from a different credential is treated as a different request', async (t) => {
  const stub = await startStub(t)
  stub.next({ holdBeforeStep: 0 })
  const linked = linkToken(['models:use', 'media:generate'])
  const d = await boot(t, { backend: 'comfyui', comfyui: { url: stub.url }, configure: (c) => linked.grantIn(c) })
  const asLink = ContractClient.linkFacade(d.origin, linked.token)
  const before = queueLength(await readQueue(d.client, 'MGEN-C-012.2'))
  const owner = await d.client.submit(textToImage('fox', { request_key: 'k-1' }))
  const link = await asLink.submit(textToImage('fox', { request_key: 'k-1' }))
  assert.equal(owner.status < 300, true, `owner answered ${owner.status} ${JSON.stringify(owner.body)}`)
  assert.equal(link.status < 300, true, `link token answered ${link.status} ${JSON.stringify(link.body)}`)
  assert.equal(typeof link.body.id, 'string')
  assert.notEqual(link.body.id, owner.body.id)
  assert.equal(queueLength(await readQueue(d.client, 'MGEN-C-012.2')), before + 2)
})
