// The generation queue on a real daemon with the test-backend: FIFO across origins and credentials, one render at a
// time, jobs-ahead counts and the snapshot, and the queue limit (checks.md flow:mgen-queue-fifo-mixed-origins,
// flow:mgen-queue-position, contract:mgen-queue-limit). Renders hold until the test releases them, so every count is
// read at a known moment and nothing sleeps.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { ContractClient, type SubmitBody } from './test-support/contract-client'
import type { EventLog, ReceivedEvent } from './test-support/event-log'
import { linkToken, subscribed } from './test-support/jobs-daemon'
import { queueShape, readQueue } from './test-support/jobs-submissions'
import { bootMediaDaemon, type MediaBootOptions, type MediaDaemon, textToImage } from './test-support/media-daemon'
import { chatOrigin } from './test-support/references'
import { type BackendEvent, TestBackend } from './test-support/test-backend'
import { MGEN_VALUES, specStrings } from './test-support/vectors'

async function boot(t: TestContext, opts: MediaBootOptions): Promise<MediaDaemon> {
  const daemon = await bootMediaDaemon(opts)
  t.after(() => daemon.stop())
  return daemon
}

async function submitAccepted(client: ContractClient, body: SubmitBody): Promise<{ id: string; jobs_ahead: number }> {
  const answer = await client.submit(body)
  assert.ok(answer.status >= 200 && answer.status < 300, `submission answered ${answer.status} ${JSON.stringify(answer.body)}`)
  return answer.body
}

function jobEvent(jobId: string, match: (data: Record<string, unknown>) => boolean): (e: ReceivedEvent) => boolean {
  return (e) => e.event === 'mgen.job' && e.data.id === jobId && match(e.data)
}

/** A daemon whose test-backend holds every render before its first step, with `count` jobs submitted. */
async function heldJobs(t: TestContext, count: number): Promise<{ d: MediaDaemon; backend: TestBackend; events: EventLog; jobs: { id: string; jobs_ahead: number }[] }> {
  const backend = new TestBackend()
  for (let i = 0; i < count; i++) backend.next({ holdBeforeStep: 0 })
  const d = await boot(t, { backends: { test: backend } })
  const events = await subscribed(d)
  const jobs: { id: string; jobs_ahead: number }[] = []
  for (let i = 1; i <= count; i++) jobs.push(await submitAccepted(d.client, textToImage(`j${i}`)))
  await backend.waitForAccepted(1)
  return { d, backend, events, jobs }
}

test('MGEN-C-020.1 jobs accepted from chat A, then chat B, then the API, then a linked device start in that order', async (t) => {
  const backend = new TestBackend().next({ holdBeforeStep: 0 })
  const linked = linkToken(['models:use', 'media:generate'])
  const d = await boot(t, { backends: { test: backend }, configure: (c) => linked.grantIn(c) })
  const events = await subscribed(d)
  const chatA = chatOrigin(d.deps, 'chat A')
  const chatB = chatOrigin(d.deps, 'chat B')
  const order: string[] = []
  order.push((await submitAccepted(d.client, textToImage('a', { origin: { kind: 'chat', ...chatA } }))).id)
  order.push((await submitAccepted(d.client, textToImage('b', { origin: { kind: 'chat', ...chatB } }))).id)
  order.push((await submitAccepted(d.client, textToImage('api', { origin: { kind: 'api', request: 'api-1' } }))).id)
  const asLink = ContractClient.linkFacade(d.origin, linked.token)
  order.push((await submitAccepted(asLink, textToImage('linked', { origin: { kind: 'forwarded', request: 'linked-1' } }))).id)
  const burst = await Promise.all(Array.from({ length: 10 }, (_, i) => submitAccepted(d.client, textToImage(`burst ${i}`))))
  await backend.waitForAccepted(1)
  backend.release(order[0])
  for (const job of [...order, ...burst.map((b) => b.id)]) await events.waitForEnd(job, 30_000)
  const started = backend.accepted.map((a) => a.job.id)
  assert.deepEqual(started.slice(0, 4), order, 'the first four jobs start as chat A, chat B, API, linked device')
  assert.deepEqual(new Set(started.slice(4)), new Set(burst.map((b) => b.id)))
  assert.equal(started.length, 14)
})

/** Each accept and each backend event, in the order they happened. */
function backendTimeline(backend: TestBackend): ({ type: 'accept'; jobId: string } | BackendEvent)[] {
  const timeline: ({ type: 'accept'; jobId: string } | BackendEvent)[] = []
  const accept = backend.accept.bind(backend)
  backend.accept = (job, inputs, workflow) => {
    timeline.push({ type: 'accept', jobId: job.id })
    return accept(job, inputs, workflow)
  }
  backend.subscribe((event) => timeline.push(event))
  return timeline
}

test('MGEN-C-020.2 at no moment do two jobs on one media host have state rendering', async (t) => {
  const backend = new TestBackend()
  const timeline = backendTimeline(backend)
  const d = await boot(t, { backends: { test: backend } })
  const events = await subscribed(d)
  const jobs = await Promise.all(Array.from({ length: 8 }, (_, i) => submitAccepted(d.client, textToImage(`render ${i}`))))
  for (const job of jobs) await events.waitForEnd(job.id, 30_000)
  const rendering = new Set<string>()
  let renderingStates = 0
  for (const e of events.named('mgen.job')) {
    const id = String(e.data.id)
    if (e.data.state === 'rendering') {
      renderingStates++
      rendering.add(id)
    } else rendering.delete(id)
    assert.ok(rendering.size <= 1, `two jobs rendering at once: ${[...rendering].join(', ')}`)
  }
  assert.ok(renderingStates >= jobs.length, 'every job was seen rendering')
  const atBackend = new Set<string>()
  for (const entry of timeline) {
    if (entry.type === 'accept') {
      assert.deepEqual([...atBackend], [], `job ${entry.jobId} reached the backend while another job was still rendering`)
      atBackend.add(entry.jobId)
    } else if (entry.type === 'outputs' || entry.type === 'failure') atBackend.delete(entry.jobId)
  }
  assert.equal(backend.accepted.length, jobs.length)
})

test('MGEN-C-021.1 the third queued job reports 2 ahead, then 1 ahead after the first job ends', async (t) => {
  const { backend, events, jobs } = await heldJobs(t, 3)
  const [j1, , j3] = jobs
  assert.deepEqual(jobs.map((j) => j.jobs_ahead), [0, 1, 2])
  backend.release(j1.id)
  await events.waitForEnd(j1.id)
  const update = await events.waitFor(jobEvent(j3.id, (data) => data.jobs_ahead === 1), 'j3 reports 1 ahead')
  assert.equal(update.data.state, 'queued')
})

test('MGEN-C-021.2 cancelling a queued job lowers the jobs-ahead count of every later job by one', async (t) => {
  const { d, events, jobs } = await heldJobs(t, 4)
  const [j1, j2, j3, j4] = jobs
  assert.deepEqual(jobs.map((j) => j.jobs_ahead), [0, 1, 2, 3])
  const cancel = await d.client.cancel(j2.id)
  assert.equal(cancel.body.state, 'cancelled', `cancel answered ${cancel.status} ${JSON.stringify(cancel.body)}`)
  await events.waitFor(jobEvent(j3.id, (data) => data.jobs_ahead === 1), 'j3 drops to 1 ahead')
  await events.waitFor(jobEvent(j4.id, (data) => data.jobs_ahead === 2), 'j4 drops to 2 ahead')
  const snapshot = await readQueue(d.client, 'MGEN-C-021.2')
  assert.equal(snapshot.running?.id, j1.id, 'j1 is still the running job')
  const ahead = Object.fromEntries(snapshot.jobs.map((job) => [job.id, job.jobs_ahead]))
  assert.equal(ahead[j3.id], 1)
  assert.equal(ahead[j4.id], 2)
})

test('MGEN-C-021.3 the queue snapshot names the running job and its stage and the number of queued jobs', async (t) => {
  const { d, events, jobs } = await heldJobs(t, 4)
  const [j1] = jobs
  const rendering = await events.waitFor(jobEvent(j1.id, (data) => data.state === 'rendering'), 'j1 rendering')
  const snapshot = await readQueue(d.client, 'MGEN-C-021.3')
  assert.equal(snapshot.running?.id, j1.id)
  assert.equal(snapshot.running?.stage, rendering.data.stage, 'the snapshot names the running job stage')
  assert.equal(typeof snapshot.running?.stage, 'string')
  assert.equal(snapshot.queued, 3)
})

test('MGEN-C-022.1 with the queue at its limit a submission is refused with queue_full and the queue length is unchanged', async (t) => {
  const backend = new TestBackend().next({ holdBeforeStep: 0 })
  const d = await boot(t, { backends: { test: backend } })
  for (let i = 1; i < MGEN_VALUES.queueMaxJobs; i++) await submitAccepted(d.client, textToImage(`fill ${i}`))
  const last = await submitAccepted(d.client, textToImage('last'))
  assert.equal(last.jobs_ahead, MGEN_VALUES.queueMaxJobs - 1)
  const full = await readQueue(d.client, 'MGEN-C-022.1')
  const over = await d.client.submit(textToImage('over'))
  assert.ok(over.failure, `the submission over the limit answered ${over.status} ${JSON.stringify(over.body)}`)
  assert.equal(over.failure.category, 'queue_full')
  assert.equal(over.failure.reason, specStrings()['mgen.error.queue_full'])
  const after = await readQueue(d.client, 'MGEN-C-022.1')
  assert.deepEqual(queueShape(after), queueShape(full))
  assert.equal(backend.accepted.length, 1)
})
