// Job lifecycle on a real daemon: the backend contract with the test-backend, record parity with the ComfyUI backend,
// named states, resolved parameters, absorbing end states and backend failures (checks.md
// flow:mgen-test-backend-four-modes, contract:mgen-job-record-backend-parity, flow:mgen-job-lifecycle,
// contract:mgen-ended-job-absorbs (MGEN-C-013.5), flow:mgen-backend-failure).
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { ComfyStub } from './test-support/comfy-stub'
import type { InputImage, JobRecord, SubmitBody } from './test-support/contract-client'
import type { EventLog, ReceivedEvent } from './test-support/event-log'
import { captureConnections } from './test-support/jobs-capture'
import { standInChatModel, subscribed } from './test-support/jobs-daemon'
import { asInput } from './test-support/jobs-images'
import { bootMediaDaemon, type MediaBootOptions, type MediaDaemon, textToImage } from './test-support/media-daemon'
import { readyNoNegativeEngine, TEXT_TO_IMAGE_DEFAULT_ID } from './test-support/no-negative-workflow'
import { ALL_MODES, type Mode, TestBackend } from './test-support/test-backend'
import { fixtureBytes, MGEN_VALUES, specStrings } from './test-support/vectors'

async function boot(t: TestContext, opts: MediaBootOptions): Promise<MediaDaemon> {
  const daemon = await bootMediaDaemon(opts)
  t.after(() => daemon.stop())
  return daemon
}

/** Submits and asserts the submission was accepted, returning the job ID. */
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

/** The states a subscriber saw for one job, with repeats of the same state (progress events) folded. */
function stateHistory(events: EventLog, jobId: string): string[] {
  const states = events.forJob(jobId).map((e) => String(e.data.state))
  return states.filter((state, i) => i === 0 || state !== states[i - 1])
}

function modeSubmission(mode: Mode): { body: SubmitBody; image?: InputImage } {
  const body: SubmitBody = { mode, prompt: 'a red fox', origin: { kind: 'api', request: `four-modes-${mode}` } }
  if (mode.endsWith('_video')) body.length_s = 4
  if (!mode.startsWith('image_')) return { body }
  return { body, image: asInput(fixtureBytes('input-4x4.png'), 'input-4x4.png', 'image/png') }
}

test('MGEN-C-001.1 a test backend implementing only the backend contract runs a job of each of the four modes from queued to done with no ComfyUI present', async (t) => {
  const net = captureConnections()
  t.after(() => net.restore())
  const backend = new TestBackend()
  const d = await boot(t, { backends: { test: backend }, comfyui: { url: '' } })
  const events = await subscribed(d)
  for (const mode of ALL_MODES) {
    const { body, image } = modeSubmission(mode)
    const jobId = await submitAccepted(d, body, image)
    const end = await events.waitForEnd(jobId)
    assert.equal(end.data.state, 'done', `${mode}: end state`)
    assert.equal(stateHistory(events, jobId)[0], 'queued', `${mode}: first state`)
    assert.ok(((end.data.end as { media_ids?: string[] }).media_ids ?? []).length >= 1, `${mode}: at least one media item`)
    assert.equal((await record(d, jobId)).state, 'done')
  }
  assert.deepEqual(backend.accepted.map((a) => a.job.mode), [...ALL_MODES], 'every job reached the test-backend')
  const port = Number(new URL(d.origin).port)
  assert.deepEqual(net.connections.filter((c) => c.port !== port && !c.host.startsWith('127.')), [], 'no connection to a ComfyUI address')
  assert.deepEqual(net.connections.filter((c) => c.port === 8188), [], 'no connection to a ComfyUI port')

  const threeModes = new TestBackend()
  threeModes.servedModes = ['text_to_image', 'text_to_video', 'image_to_image']
  const narrow = await boot(t, { backends: { test: threeModes } })
  const { body, image } = modeSubmission('image_to_video')
  const refused = await narrow.client.submit(body, image)
  assert.ok(refused.failure, `a mode the backend does not serve was accepted: ${refused.status} ${JSON.stringify(refused.body)}`)
  assert.equal(threeModes.accepted.length, 0)
})

/** A record without the fields that differ by run: IDs, timestamps and media item IDs. */
function comparable(job: JobRecord, dropFailureDetail: boolean): Record<string, unknown> {
  const { id: _id, timestamps: _timestamps, media_ids: _mediaIds, reason, ...rest } = job
  return dropFailureDetail ? rest : { ...rest, reason }
}

test('MGEN-C-001.3 swapping the test backend for the ComfyUI backend changes no consumer-visible job record field other than backend-specific failure detail', async (t) => {
  const stub = await new ComfyStub().start()
  t.after(() => stub.stop())
  const backend = new TestBackend().next({ stepsPerPass: 20 }).next({ failure: 'test-backend detail' })
  stub.next({ stepsPerPass: 20 }).next({ error: 'comfy-stub detail' })
  const onTest = await boot(t, { backends: { test: backend } })
  const onComfy = await boot(t, { backend: 'comfyui', comfyui: { url: stub.url } })
  const body = textToImage('fox', { seed: 42, steps: 20, origin: { kind: 'api', request: 'parity' } })
  const records: JobRecord[][] = []
  for (const d of [onTest, onComfy]) {
    const events = await subscribed(d)
    const done = await submitAccepted(d, body)
    await events.waitForEnd(done)
    const failed = await submitAccepted(d, body)
    await events.waitForEnd(failed)
    records.push([await record(d, done), await record(d, failed)])
  }
  const [[testDone, testFailed], [comfyDone, comfyFailed]] = records
  assert.equal(testDone.state, 'done')
  assert.equal(testFailed.state, 'failed')
  assert.deepEqual(Object.keys(comfyDone).sort(), Object.keys(testDone).sort(), 'the done records have the same field set')
  assert.equal(comfyDone.media_ids.length, testDone.media_ids.length)
  assert.deepEqual(comparable(comfyDone, false), comparable(testDone, false), 'the done records differ')
  assert.deepEqual(Object.keys(comfyFailed).sort(), Object.keys(testFailed).sort(), 'the failed records have the same field set')
  assert.deepEqual(comparable(comfyFailed, true), comparable(testFailed, true), 'the failed records differ beyond the failure detail')
})

test('MGEN-C-013.1 a job on an idle queue with a loaded chat model reports queued, starting, freeing_gpu, rendering, saving, done in that order', { skip: process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper' }, async (t) => {
  const model = standInChatModel()
  const backend = new TestBackend()
  backend.sharesGpuWithChat = true
  const d = await boot(t, { backends: { test: backend }, sharesGpu: true, configure: (c) => model.register(c) })
  t.after(() => d.deps.manager.stopAndWait({ force: true }))
  await model.load(d)
  const events = await subscribed(d)
  const jobId = await submitAccepted(d, textToImage('fox', { negative_prompt: 'blur', seed: null }))
  await events.waitForEnd(jobId, 30_000)
  assert.deepEqual(stateHistory(events, jobId), ['queued', 'starting', 'freeing_gpu', 'rendering', 'saving', 'done'])
})

test('MGEN-C-013.2 a job submitted with an empty seed records a resolved seed within the seed range, the seed the backend used', async (t) => {
  const backend = new TestBackend().next({ usedSeed: 3_141_592 })
  const d = await boot(t, { backends: { test: backend } })
  const events = await subscribed(d)
  const jobId = await submitAccepted(d, textToImage('fox', { seed: null }))
  await events.waitForEnd(jobId)
  const outputs = backend.emitted.find((e) => e.jobId === jobId && e.type === 'outputs')
  assert.ok(outputs && outputs.type === 'outputs', 'the test-backend produced outputs for the job')
  const used = outputs.resolved?.seed
  const seed = (await record(d, jobId)).resolved.seed
  assert.ok(Number.isInteger(seed), `resolved seed ${String(seed)} is not an integer`)
  assert.ok((seed as number) >= 0 && (seed as number) <= MGEN_VALUES.seedMax, `resolved seed ${String(seed)} is out of range`)
  assert.equal(seed, used, 'the resolved seed is the seed the backend used')
})

test('MGEN-C-013.3 a job submitted with seed 42 records seed 42', async (t) => {
  const backend = new TestBackend()
  const d = await boot(t, { backends: { test: backend } })
  const events = await subscribed(d)
  const jobId = await submitAccepted(d, textToImage('fox', { seed: 42 }))
  await events.waitForEnd(jobId)
  assert.equal(backend.accepted[0]?.job.resolved.seed, 42, 'the backend received seed 42')
  assert.equal((await record(d, jobId)).resolved.seed, 42)
})

test('MGEN-C-013.4 a done job records the workflow name and version that ran and the list of ignored fields', async (t) => {
  const backend = new TestBackend()
  const d = await boot(t, { backends: { test: backend } })
  const events = await subscribed(d)
  const jobId = await submitAccepted(d, textToImage('fox', { negative_prompt: 'blur' }))
  await events.waitForEnd(jobId)
  const job = await record(d, jobId)
  assert.equal(job.state, 'done')
  assert.ok(job.workflow, 'the done record names no workflow')
  assert.equal(typeof job.workflow.name, 'string')
  assert.ok(job.workflow.name.length > 0, 'workflow name is empty')
  assert.equal(typeof job.workflow.version, 'string')
  assert.ok(job.workflow.version.length > 0, 'workflow version is empty')
  assert.ok(Array.isArray(job.ignored_fields), 'the done record has no ignored fields list')
  const given = backend.accepted[0]?.workflow as { name?: string; version?: string } | undefined
  if (given?.name !== undefined) assert.deepEqual({ name: job.workflow.name, version: job.workflow.version }, { name: given.name, version: given.version })
})

/** The harness's workflow that ignores the negative prompt (flow:mgen-job-lifecycle precondition): a text to image
 *  manifest workflow, given through the workflows manifest seam and made ready on comfy-stub, that maps every recorded
 *  field but `negative_prompt` (CHEF-C-070.3). */
const IGNORES_NEGATIVE_PROMPT = { id: TEXT_TO_IMAGE_DEFAULT_ID, name: 'test-ignores-negative-prompt', version: '3' } as const

test('MGEN-C-013.4 a done job run on comfy-stub records the workflow and version it ran and lists negative_prompt among ignored fields', async (t) => {
  const { stub, install, manifestPath } = await readyNoNegativeEngine(t, IGNORES_NEGATIVE_PROMPT)
  const d = await boot(t, { comfyui: { url: stub.url, gatePath: install.gatePath }, workflowManifest: manifestPath })
  const events = await subscribed(d)
  const jobId = await submitAccepted(d, textToImage('fox', { negative_prompt: 'blurry smudge', seed: null }))
  const end = await events.waitForEnd(jobId, 30_000)
  assert.equal(end.data.state, 'done', `the job ended ${JSON.stringify(end.data).slice(0, 300)}`)
  const job = await record(d, jobId)

  assert.deepEqual(job.workflow, { id: IGNORES_NEGATIVE_PROMPT.id, name: IGNORES_NEGATIVE_PROMPT.name, version: IGNORES_NEGATIVE_PROMPT.version }, 'the record names the workflow comfy-stub ran')
  assert.ok(job.ignored_fields.includes('negative_prompt'), `negative_prompt is not among the ignored fields: ${JSON.stringify(job.ignored_fields)}`)
  const prompts = stub.requestsTo('/prompt')
  assert.equal(prompts.length, 1, 'comfy-stub ran one prompt')
  assert.ok(!JSON.stringify(prompts[0].body).includes('blurry smudge'), 'the workflow comfy-stub ran received the ignored negative prompt')
})

/** A backend output event the test sends after the job ended (a late output, MGEN-C-013.5). */
function lateOutput(jobId: string) {
  const bytes = fixtureBytes('output-second.png')
  const open = async () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes)
        controller.close()
      },
    })
  return { jobId, type: 'outputs' as const, outputs: [{ name: 'late.png', declaredType: 'image/png', open }] }
}

test('MGEN-C-013.5 a late progress or output event from the backend after a job ended cancelled leaves it cancelled with no media', async (t) => {
  const backend = new TestBackend().next({ holdBeforeStep: 1, stepsPerPass: 4 })
  const d = await boot(t, { backends: { test: backend } })
  const events = await subscribed(d)
  const a = await submitAccepted(d, textToImage('fox'))
  await events.waitFor((e) => isJob(e, a) && e.data.state === 'rendering' && e.data.step === 1, 'a renders step 1')
  const cancels = await Promise.all([d.client.cancel(a), d.client.cancel(a)])
  for (const cancel of cancels) assert.equal(cancel.body.state, 'cancelled', `cancel answered ${cancel.status} ${JSON.stringify(cancel.body)}`)
  await events.waitForEnd(a)
  const endedAt = events.forJob(a).length
  backend.emitLate({ jobId: a, type: 'progress', step: 2, total: 4, nodesDone: 2, nodesTotal: 4 })
  backend.emitLate({ jobId: a, type: 'stage', stage: 'saving' })
  backend.emitLate(lateOutput(a))
  const b = await submitAccepted(d, textToImage('fox again'))
  await events.waitForEnd(b)
  const job = await record(d, a)
  assert.equal(job.state, 'cancelled')
  assert.deepEqual(job.media_ids, [])
  assert.deepEqual(events.forJob(a).slice(endedAt), [], 'an event for a was sent after it ended')
  assert.equal(events.forJob(a).filter((e) => e.data.end != null).length, 1, 'a sent exactly one end event')
  const listed = await d.client.list()
  assert.equal(listed.status, 200, `listing answered ${listed.status}`)
  assert.ok(listed.body.items.some((item) => item.job_id === b), 'b has a listed media item')
  assert.deepEqual(listed.body.items.filter((item) => item.job_id === a), [], 'a has a media item')
})

function isJob(e: ReceivedEvent, jobId: string): boolean {
  return e.event === 'mgen.job' && e.data.id === jobId
}

const E1 = 'Error while deserializing header: MetadataIncompleteBuffer'
const E2 = Array.from({ length: 4000 }, (_, i) => 'abcdefghij'[i % 10]).join('')

function backendFailed(detail: string): string {
  return specStrings()['mgen.error.backend_failed'].replace('{detail}', detail)
}

/** Two jobs whose ComfyUI renders end with execution errors E1 and E2, run to their end. */
async function failingRenders(t: TestContext): Promise<{ d: MediaDaemon; events: EventLog; first: string; second: string }> {
  const stub = await new ComfyStub().start()
  t.after(() => stub.stop())
  stub.next({ error: E1 }).next({ error: E2 })
  const d = await boot(t, { backend: 'comfyui', comfyui: { url: stub.url } })
  const events = await subscribed(d)
  const first = await submitAccepted(d, textToImage('first'))
  const second = await submitAccepted(d, textToImage('second'))
  await events.waitForEnd(first)
  await events.waitForEnd(second)
  return { d, events, first, second }
}

test("MGEN-C-014.1 a workflow that makes ComfyUI report an execution error ends failed with backend_failed and ComfyUI's message in the reason", async (t) => {
  assert.equal(E1.length, 58)
  const { d, events, first } = await failingRenders(t)
  const end = (await events.waitForEnd(first)).data
  assert.equal(end.state, 'failed')
  const failure = end.end as { category?: string; reason?: string }
  assert.equal(failure.category, 'backend_failed')
  assert.equal(failure.reason, backendFailed(E1))
  const job = await record(d, first)
  assert.equal(job.category, 'backend_failed')
  assert.equal(job.reason, backendFailed(E1))
})

test('MGEN-C-014.2 a backend message longer than the detail limit is stored cut to that length', async (t) => {
  const { d, second } = await failingRenders(t)
  const job = await record(d, second)
  assert.equal(job.state, 'failed')
  assert.equal(job.category, 'backend_failed')
  assert.equal(job.reason, backendFailed(E2.slice(0, MGEN_VALUES.failureDetailMaxChars)))
})
