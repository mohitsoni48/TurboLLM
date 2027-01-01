// checks.md contract:mgap-reattach on the api-daemon: within the grace period a retry by Idempotency-Key, or an
// identical request from the same caller, reattaches to the job instead of making one; another caller, a request made
// while the first is still connected, or one made after the period makes a new job (MGAP-C-031.5 to .10,
// MGAP-C-104, MGAP-C-109). Callers are remote-access credentials A and B on the ingress. Renders are held until the
// test releases them, and the grace period runs on the media module's manual clock.
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { ManualClock } from '../../test/test-support/media-daemon'
import {
  type ApiClient,
  type ApiWorld,
  bootApiWorld,
  dataOf,
  HELD,
  jobFootprint,
  jobStatus,
  MGAP_VALUES,
  newJobId,
  type OpenRequest,
  turbollmOf,
  until,
} from './test-support/jobs-api'

const GRACE_MS = MGAP_VALUES.disconnectGraceS * 1000
const GENERATIONS = '/v1/images/generations'
const SAME = { prompt: 'a red fox', size: '768x512', seed: 7 }

interface ReattachWorld extends ApiWorld {
  clock: ManualClock
  a: ApiClient
  b: ApiClient
}

async function reattachWorld(t: TestContext): Promise<ReattachWorld> {
  const clock = new ManualClock()
  const world = await bootApiWorld(t, { clock })
  return { ...world, clock, a: world.remote(['media:generate']).client, b: world.remote(['media:generate']).client }
}

/** Opens an image request whose render test-backend holds, and answers it with its new job. */
async function heldRequest(world: ReattachWorld, client: ApiClient, body: Record<string, unknown>, headers: Record<string, string> = {}) {
  world.backend.next(HELD)
  const known = (await jobFootprint(world)).queued
  const request = client.json('POST', GENERATIONS, body, headers)
  const job = await newJobId(world, known, `the image request ${JSON.stringify(body)}`, request)
  return { request, job }
}

/** Lets a held render finish once test-backend has it. */
async function release(world: ApiWorld, job: string): Promise<void> {
  await until(() => world.backend.accepted.some((a) => a.job.id === job), `test-backend received ${job}`)
  world.backend.release(job)
}

async function closeAndAwaitGrace(world: ReattachWorld, request: OpenRequest, what: string): Promise<void> {
  const timers = world.clock.pending()
  request.abort()
  await until(() => world.clock.pending() > timers, `${what}: a grace timer starts after the close`)
}

/** Sends a request that should reattach, and checks the queue gained no job while it waits. */
async function reattaching(world: ReattachWorld, client: ApiClient, body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<OpenRequest> {
  const before = await jobFootprint(world)
  const timers = world.clock.pending()
  const request = client.json('POST', GENERATIONS, body, headers)
  await until(() => world.clock.pending() < timers || request.isAnswered(), 'the retry attached and stopped the grace timer')
  assert.deepEqual(await jobFootprint(world), before, 'the retry made no job')
  return request
}

async function awaitState(world: ApiWorld, job: string, state: string): Promise<void> {
  await until(async () => (await jobStatus(world, job)).state === state, `${job} reads ${state}`)
}

test('MGAP-C-031.5 a retry with the same Idempotency-Key 30 s after the close reattaches and gets the job images, and the queue gained no job', async (t) => {
  const world = await reattachWorld(t)
  const a1 = await heldRequest(world, world.a, SAME, { 'Idempotency-Key': 'K1' })
  await closeAndAwaitGrace(world, a1.request, 'a1')
  world.clock.advance(30_000)
  const a2 = await reattaching(world, world.a, SAME, { 'Idempotency-Key': 'K1' })
  await release(world, a1.job)
  assert.equal(turbollmOf(await a2.answer).job_id, a1.job, "a2 is answered with a1's job")
})

test('MGAP-C-031.6 an identical request with no key from the same caller 30 s after the close reattaches, and no job is created', async (t) => {
  const world = await reattachWorld(t)
  const b1 = await heldRequest(world, world.a, SAME)
  await closeAndAwaitGrace(world, b1.request, 'b1')
  world.clock.advance(30_000)
  const b2 = await reattaching(world, world.a, SAME)
  await release(world, b1.job)
  assert.equal(turbollmOf(await b2.answer).job_id, b1.job, "b2 is answered with b1's job")
})

test('MGAP-C-031.7 an identical request from another caller during the period makes a new job, and the first is still cancelled', async (t) => {
  const world = await reattachWorld(t)
  const c1 = await heldRequest(world, world.a, SAME)
  await closeAndAwaitGrace(world, c1.request, 'c1')
  world.clock.advance(30_000)
  const c2 = await heldRequest(world, world.b, SAME)
  assert.notEqual(c2.job, c1.job, 'c2 made its own job')
  world.clock.advance(GRACE_MS - 30_000 + 1_000)
  await awaitState(world, c1.job, 'cancelled')
  assert.notEqual((await jobStatus(world, c2.job)).state, 'cancelled', 'c2 runs on')
})

test('MGAP-C-031.8 an identical request while the first is still connected makes a second job, and each gets its own images', async (t) => {
  const world = await reattachWorld(t)
  const d1 = await heldRequest(world, world.a, SAME)
  const d2 = await heldRequest(world, world.a, SAME)
  assert.notEqual(d2.job, d1.job, 'd2 made a second job')
  await release(world, d1.job)
  await release(world, d2.job)
  assert.equal(turbollmOf(await d1.request.answer).job_id, d1.job)
  assert.equal(turbollmOf(await d2.request.answer).job_id, d2.job)
})

test('MGAP-C-031.9 an identical request without a key after the period makes a new job, and the first reads cancelled', async (t) => {
  const world = await reattachWorld(t)
  const e1 = await heldRequest(world, world.a, SAME)
  await closeAndAwaitGrace(world, e1.request, 'e1')
  world.clock.advance(GRACE_MS + 15_000)
  await awaitState(world, e1.job, 'cancelled')
  const e2 = await heldRequest(world, world.a, SAME)
  assert.notEqual(e2.job, e1.job, 'e2 made a new job')
})

test('MGAP-C-031.10 a request reattaching to a job that ended done in the period gets its images in its own response_format', async (t) => {
  const world = await reattachWorld(t)
  const f1 = await heldRequest(world, world.a, { ...SAME, response_format: 'b64_json' })
  await closeAndAwaitGrace(world, f1.request, 'f1')
  await release(world, f1.job)
  await awaitState(world, f1.job, 'done')
  world.clock.advance(20_000)
  const before = await jobFootprint(world)
  const f2 = await world.a.json('POST', GENERATIONS, { ...SAME, response_format: 'url' }).answer
  assert.deepEqual(await jobFootprint(world), before, 'f2 made no job')
  const block = turbollmOf(f2)
  assert.equal(block.job_id, f1.job, "f2 is answered with f1's job")
  for (const entry of dataOf(f2)) assert.deepEqual(Object.keys(entry), ['url'], 'each entry carries url only, the format f2 asked for')
})
