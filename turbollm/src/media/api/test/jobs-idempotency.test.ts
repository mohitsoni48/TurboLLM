// checks.md contract:mgap-idempotency-key on the api-daemon: the Idempotency-Key header is the parent request key
// scoped to the caller, so a repeat is answered from the existing job and makes none (MGAP-C-050.1 to .3, MGAP-C-109).
// SB-24 (owner decision: fix now in the API path): a repeated key is looked up before availability and validation, so a
// retry after the backend went unreachable still answers the job that exists. Callers are remote credentials A and B.
import assert from 'node:assert/strict'
import test from 'node:test'
import { bootApiWorld, HELD, jobFootprint, turbollmOf } from './test-support/jobs-api'

const VIDEOS = '/v1/videos'
const GENERATIONS = '/v1/images/generations'

test('MGAP-C-050.1 two video creates with one key return the same id and add one job; five concurrent creates with another key add one job', async (t) => {
  const world = await bootApiWorld(t, { scripts: [HELD, HELD, HELD] })
  const a = world.remote(['media:generate']).client
  const before = await jobFootprint(world)
  const first = await a.json('POST', VIDEOS, { prompt: 'waves' }, { 'Idempotency-Key': 'v-1' }).answer
  const second = await a.json('POST', VIDEOS, { prompt: 'waves' }, { 'Idempotency-Key': 'v-1' }).answer
  assert.equal(first.status, 200, `first answered ${first.status} ${first.text.slice(0, 300)}`)
  assert.equal(second.status, 200, `second answered ${second.status} ${second.text.slice(0, 300)}`)
  assert.equal(second.body.id, first.body.id, 'the repeat answers the same video')
  assert.equal(second.body.object, 'video', 'the repeat answers the Video object')
  assert.equal((await jobFootprint(world)).queued.length, before.queued.length + 1, 'the queue grew by one')

  const racing = await Promise.all(Array.from({ length: 5 }, () => a.json('POST', VIDEOS, { prompt: 'race' }, { 'Idempotency-Key': 'v-2' }).answer))
  for (const answer of racing) assert.equal(answer.status, 200, `a concurrent create answered ${answer.status} ${answer.text.slice(0, 300)}`)
  assert.equal(new Set(racing.map((answer) => answer.body.id)).size, 1, 'the five concurrent creates answer one id')
  assert.equal((await jobFootprint(world)).queued.length, before.queued.length + 2, 'and add one job')
})

test('MGAP-C-050.2 an image request repeated with the key of a done job answers 200 with the same media IDs and creates no job', async (t) => {
  const world = await bootApiWorld(t)
  const a = world.remote(['media:generate']).client
  const done = await a.json('POST', GENERATIONS, { prompt: 'fox' }, { 'Idempotency-Key': 'i-1' }).answer
  const firstBlock = turbollmOf(done)
  const before = await jobFootprint(world)
  const again = await a.json('POST', GENERATIONS, { prompt: 'fox' }, { 'Idempotency-Key': 'i-1' }).answer
  assert.deepEqual(turbollmOf(again).media_ids, firstBlock.media_ids, 'the same media IDs')
  assert.equal(turbollmOf(again).job_id, firstBlock.job_id)
  assert.deepEqual(await jobFootprint(world), before, 'no job was created')
})

test('MGAP-C-050.2 SB-24 a repeated key is answered from its done job even after the backend became unreachable', async (t) => {
  const world = await bootApiWorld(t)
  const a = world.remote(['media:generate']).client
  const done = turbollmOf(await a.json('POST', GENERATIONS, { prompt: 'fox' }, { 'Idempotency-Key': 'outage' }).answer)
  world.backend.availabilityState = { state: 'unreachable' }
  const control = await a.json('POST', GENERATIONS, { prompt: 'a new request' }).answer
  assert.equal(control.status, 503, `control: a new request during the outage answers 503, got ${control.status} ${control.text.slice(0, 300)}`)
  const before = await jobFootprint(world)
  const retry = await a.json('POST', GENERATIONS, { prompt: 'fox' }, { 'Idempotency-Key': 'outage' }).answer
  assert.equal(retry.status, 200, `the retry answered ${retry.status} ${retry.text.slice(0, 300)}`)
  assert.deepEqual(turbollmOf(retry).media_ids, done.media_ids, 'the retry gets the existing job images')
  assert.deepEqual(await jobFootprint(world), before, 'no job was created')
})

test('MGAP-C-109 SB-24 a repeated video key is answered with its Video object even when the repeat would now fail validation', async (t) => {
  const world = await bootApiWorld(t, { scripts: [HELD] })
  const a = world.remote(['media:generate']).client
  const first = await a.json('POST', VIDEOS, { prompt: 'waves' }, { 'Idempotency-Key': 'v-outage' }).answer
  assert.equal(first.status, 200, `first answered ${first.status} ${first.text.slice(0, 300)}`)
  world.backend.availabilityState = { state: 'unreachable' }
  const repeat = await a.json('POST', VIDEOS, { prompt: 'waves' }, { 'Idempotency-Key': 'v-outage' }).answer
  assert.equal(repeat.status, 200, `the repeat answered ${repeat.status} ${repeat.text.slice(0, 300)}`)
  assert.equal(repeat.body.id, first.body.id)
})

test('MGAP-C-109 the key of a failed image job answers its error again and creates no job', async (t) => {
  const world = await bootApiWorld(t, { scripts: [{ failure: 'KSampler: out of memory' }] })
  const a = world.remote(['media:generate']).client
  const failed = await a.json('POST', GENERATIONS, { prompt: 'fails' }, { 'Idempotency-Key': 'f-1' }).answer
  assert.equal(failed.status, 502, `the failed job answered ${failed.status} ${failed.text.slice(0, 300)}`)
  const before = await jobFootprint(world)
  const again = await a.json('POST', GENERATIONS, { prompt: 'fails' }, { 'Idempotency-Key': 'f-1' }).answer
  assert.equal(again.status, 502)
  assert.deepEqual(again.body.error, failed.body.error, 'the same error')
  assert.deepEqual(await jobFootprint(world), before, 'no job was created')
})

test('MGAP-C-050.3 the same key from a different remote credential creates a separate job', async (t) => {
  const world = await bootApiWorld(t, { scripts: [HELD, HELD] })
  const a = world.remote(['media:generate']).client
  const b = world.remote(['media:generate']).client
  const mine = await a.json('POST', VIDEOS, { prompt: 'waves' }, { 'Idempotency-Key': 'v-1' }).answer
  const other = await b.json('POST', VIDEOS, { prompt: 'waves' }, { 'Idempotency-Key': 'v-1' }).answer
  assert.equal(mine.status, 200, `A answered ${mine.status} ${mine.text.slice(0, 300)}`)
  assert.equal(other.status, 200, `B answered ${other.status} ${other.text.slice(0, 300)}`)
  assert.notEqual(other.body.id, mine.body.id, 'B gets its own video')
})
