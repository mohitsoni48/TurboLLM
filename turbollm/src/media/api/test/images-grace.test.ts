// checks.md contract:mgap-grace-period on the api-daemon: a client that closes a pending image request leaves its job
// for value:mgap.disconnect_grace_s, then the job is cancelled through the parent cancel unless a request attached
// (MGAP-C-031.1 to .4, .11, .12, MGAP-C-104, MGAP-C-109). The grace timer runs on the media module's injected clock
// (plan section 2: every timer goes through MediaClock), here a manual clock the test moves on, so a period passes
// without waiting. A grace timer is told from the media module's other timers (the parent's availability watch
// reschedules its own timer while the event channel is subscribed) by its length: it is the only one set for exactly
// value:mgap.disconnect_grace_s. It is seen to start when the live timers of that length grow after a close, and to
// stop when they shrink.
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { ManualClock } from '../../test/test-support/media-daemon'
import {
  type ApiWorld,
  bootApiWorld,
  HELD,
  jobFootprint,
  jobStatus,
  MGAP_VALUES,
  NEGATIVE_WINDOW_MS,
  newJobId,
  type OpenRequest,
  turbollmOf,
  until,
} from './test-support/jobs-api'

const GRACE_MS = MGAP_VALUES.disconnectGraceS * 1000
const GENERATIONS = '/v1/images/generations'

/** The manual media clock, also counting the live timers set for exactly one grace period. */
class GraceClock extends ManualClock {
  private readonly graceTimers = new Set<unknown>()

  override setTimeout(fn: () => void, ms: number): number {
    if (ms !== GRACE_MS) return super.setTimeout(fn, ms)
    const id = super.setTimeout(() => {
      this.graceTimers.delete(id)
      fn()
    }, ms)
    this.graceTimers.add(id)
    return id
  }

  override clearTimeout(handle: unknown): void {
    this.graceTimers.delete(handle)
    super.clearTimeout(handle)
  }

  pendingGraceTimers(): number {
    return this.graceTimers.size
  }
}

interface GraceWorld extends ApiWorld {
  clock: GraceClock
}

async function graceWorld(t: TestContext): Promise<GraceWorld> {
  const clock = new GraceClock()
  const world = await bootApiWorld(t, { clock })
  return { ...world, clock }
}

/** A held job of chat origin, submitted through the parent contract (the job R or the jobs q2, q3 of the method). */
async function parentJob(world: ApiWorld, prompt: string): Promise<string> {
  world.backend.next(HELD)
  const answer = await world.daemon.client.submit({ mode: 'text_to_image', prompt, origin: { kind: 'chat', conversation: 'c', message: prompt } })
  assert.ok(answer.status < 300, `the parent job ${prompt} answered ${answer.status} ${JSON.stringify(answer.body)}`)
  return answer.body.id
}

/** Opens an image request and answers it with the job it made. */
async function imageRequest(world: ApiWorld, body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<{ request: OpenRequest; job: string }> {
  const known = (await jobFootprint(world)).queued
  const request = world.loopback.json('POST', GENERATIONS, body, headers)
  return { request, job: await newJobId(world, known, `the image request ${JSON.stringify(body)}`, request) }
}

/** Closes the request from the client side and waits until the daemon started the grace timer. */
async function closeAndAwaitGrace(world: GraceWorld, request: OpenRequest, what: string): Promise<void> {
  const timers = world.clock.pendingGraceTimers()
  request.abort()
  await until(() => world.clock.pendingGraceTimers() > timers, `${what}: a grace timer starts on the media clock after the close`)
}

async function stateOf(world: ApiWorld, job: string): Promise<string> {
  return (await jobStatus(world, job)).state
}

async function awaitState(world: ApiWorld, job: string, state: string): Promise<void> {
  await until(async () => (await stateOf(world, job)) === state, `${job} reads ${state}`)
}

test('MGAP-C-031.1 a queued image request closed with no retry stays queued for the period, then ends cancelled and later jobs move up by one', async (t) => {
  const world = await graceWorld(t)
  await parentJob(world, 'R running')
  await world.backend.waitForAccepted(1)
  const q1 = await imageRequest(world, { prompt: 'q1' })
  const q2 = await parentJob(world, 'q2')
  const q3 = await parentJob(world, 'q3')
  const ahead = async (job: string) => (await jobStatus(world, job)).jobs_ahead
  assert.deepEqual([await ahead(q1.job), await ahead(q2), await ahead(q3)], [1, 2, 3], 'q1, q2, q3 wait behind R in order')
  await closeAndAwaitGrace(world, q1.request, 'q1')
  world.clock.advance(GRACE_MS - 1_000)
  await delay(NEGATIVE_WINDOW_MS)
  assert.equal(await stateOf(world, q1.job), 'queued', 'q1 keeps its place during the period')
  assert.deepEqual([await ahead(q1.job), await ahead(q2), await ahead(q3)], [1, 2, 3], 'nobody moved during the period')
  world.clock.advance(2_000)
  await awaitState(world, q1.job, 'cancelled')
  assert.deepEqual([await ahead(q2), await ahead(q3)], [1, 2], 'q2 and q3 each moved up by one')
  assert.ok(!world.backend.accepted.some((a) => a.job.id === q1.job), 'test-backend never received q1')
})

test('MGAP-C-031.2 a rendering image request closed with no retry keeps rendering through the period, then is interrupted and keeps no media', async (t) => {
  const world = await graceWorld(t)
  world.backend.next({ holdBeforeStep: 1, stepsPerPass: 10 })
  const r1 = await imageRequest(world, { prompt: 'r1' })
  await until(() => world.backend.accepted.some((a) => a.job.id === r1.job), 'test-backend received r1')
  await closeAndAwaitGrace(world, r1.request, 'r1')
  world.backend.release(r1.job, 3)
  await world.events.waitFor((e) => e.event === 'mgen.job' && e.data.id === r1.job && e.data.step === 3, 'r1 renders on during the period')
  assert.deepEqual(world.backend.interrupts, [], 'nothing was interrupted during the period')
  world.clock.advance(GRACE_MS + 1_000)
  await until(() => world.backend.interrupts.includes(r1.job), 'the render is interrupted when the period ends')
  await awaitState(world, r1.job, 'cancelled')
  assert.equal(world.backend.interrupts.filter((id) => id === r1.job).length, 1, 'one interrupt')
  const items = (await world.daemon.client.list()).body.items
  assert.ok(!items.some((item) => item.job_id === r1.job), 'no media item exists for r1')
})

test('MGAP-C-031.3 closing the connection after the job is done keeps its media item with origin api', async (t) => {
  const world = await graceWorld(t)
  const request = world.loopback.json('POST', GENERATIONS, { prompt: 'd1' })
  const response = await request.headers
  assert.equal(response.status, 200, `d1 answered ${response.status}`)
  request.abort()
  const job = world.backend.accepted.at(-1)?.job.id as string
  await awaitState(world, job, 'done')
  world.clock.advance(GRACE_MS * 2)
  await delay(NEGATIVE_WINDOW_MS)
  const items = (await world.daemon.client.list()).body.items.filter((item) => item.job_id === job)
  assert.equal(items.length, 1, "d1's media item stays in the store")
  assert.equal(items[0].origin.kind, 'api')
})

test('MGAP-C-031.4 two open requests on one Idempotency-Key: one closing starts no period, and the other receives the images', async (t) => {
  const world = await graceWorld(t)
  world.backend.next(HELD)
  const k1 = await imageRequest(world, { prompt: 'shared' }, { 'Idempotency-Key': 'K' })
  const k2 = world.loopback.json('POST', GENERATIONS, { prompt: 'shared' }, { 'Idempotency-Key': 'K' })
  await delay(NEGATIVE_WINDOW_MS)
  assert.equal((await jobFootprint(world)).queued.length, 1, 'k2 joined the job of k1')
  const timers = world.clock.pendingGraceTimers()
  k1.request.abort()
  await delay(NEGATIVE_WINDOW_MS)
  assert.equal(world.clock.pendingGraceTimers(), timers, 'no grace timer started')
  world.clock.advance(GRACE_MS * 2)
  await delay(NEGATIVE_WINDOW_MS)
  assert.notEqual(await stateOf(world, k1.job), 'cancelled', 'the job is never cancelled')
  await until(() => world.backend.accepted.some((a) => a.job.id === k1.job), 'test-backend received the shared job')
  world.backend.release(k1.job)
  const answer = await k2.answer
  assert.equal(turbollmOf(answer).job_id, k1.job, 'k2 receives the images of the shared job')
})

test('MGAP-C-031.11 a request that reattached and then closes starts a new full period', async (t) => {
  const world = await graceWorld(t)
  world.backend.next(HELD)
  const s1 = await imageRequest(world, { prompt: 'second period', seed: 5 })
  await closeAndAwaitGrace(world, s1.request, 's1')
  world.clock.advance(50_000)
  const timers = world.clock.pendingGraceTimers()
  const s2 = world.loopback.json('POST', GENERATIONS, { prompt: 'second period', seed: 5 })
  await until(() => world.clock.pendingGraceTimers() < timers, 's2 reattached and stopped the grace timer')
  assert.equal((await jobFootprint(world)).queued.length, 1, 's2 made no job')
  world.clock.advance(5_000)
  await closeAndAwaitGrace(world, s2, 's2')
  world.clock.advance(10_000)
  await delay(NEGATIVE_WINDOW_MS)
  assert.notEqual(await stateOf(world, s1.job), 'cancelled', 'not cancelled 65 s after the first close')
  world.clock.advance(GRACE_MS - 10_000 + 1_000)
  await awaitState(world, s1.job, 'cancelled')
})

test('MGAP-C-031.12 a different prompt from the same caller during the period makes a new job, and the first is still cancelled', async (t) => {
  const world = await graceWorld(t)
  await parentJob(world, 'R running')
  await world.backend.waitForAccepted(1)
  const p1 = await imageRequest(world, { prompt: 'p1' })
  await closeAndAwaitGrace(world, p1.request, 'p1')
  world.clock.advance(20_000)
  const p2 = await imageRequest(world, { prompt: 'p2' })
  assert.notEqual(p2.job, p1.job, 'p2 made its own job')
  world.clock.advance(GRACE_MS - 20_000 + 1_000)
  await awaitState(world, p1.job, 'cancelled')
  assert.equal(await stateOf(world, p2.job), 'queued', 'p2 waits on')
})

test('MGAP-C-109 the Idempotency-Key of a job its grace period cancelled answers 409 cancelled and makes no job', async (t) => {
  const world = await graceWorld(t)
  await parentJob(world, 'R running')
  await world.backend.waitForAccepted(1)
  const first = await imageRequest(world, { prompt: 'given up' }, { 'Idempotency-Key': 'gone' })
  await closeAndAwaitGrace(world, first.request, 'the first request')
  world.clock.advance(GRACE_MS + 1_000)
  await awaitState(world, first.job, 'cancelled')
  const before = await jobFootprint(world)
  const again = await world.loopback.json('POST', GENERATIONS, { prompt: 'given up' }, { 'Idempotency-Key': 'gone' }).answer
  assert.equal(again.status, 409, `the repeat answered ${again.status} ${again.text.slice(0, 300)}`)
  assert.equal((again.body.error as { code?: string }).code, 'cancelled')
  assert.deepEqual(await jobFootprint(world), before, 'no job was created')
})
