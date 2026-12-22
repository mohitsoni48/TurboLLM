// checks.md contract:mgap-video-create and contract:mgap-video-without-client on the api-daemon: `POST /v1/videos`
// submits one job and answers at once with the Video object in status queued, whose id is the job ID; the job runs
// to its end whether or not its client stays (MGAP-C-040.1 to .4, .6, MGAP-C-045.1, MGAP-C-102, MGAP-C-105). The
// Video object's `model` is the ID of the workflow the job runs (SF-65, owner decision: recommended option).
import assert from 'node:assert/strict'
import test from 'node:test'
import { fixtureBytes } from '../../test/test-support/vectors'
import { type ApiWorld, bootApiWorld, HELD, jobFootprint, jobStatus, until } from './test-support/jobs-api'

const VIDEOS = '/v1/videos'
const ONE_SECOND_MS = 1_000

/** One video job rendering and held, and one image job queued behind it (the method's preconditions). */
async function busyWorld(t: Parameters<typeof bootApiWorld>[0]): Promise<ApiWorld> {
  const world = await bootApiWorld(t)
  world.backend.next(HELD)
  const rendering = await world.daemon.client.submit({ mode: 'text_to_video', prompt: 'already rendering', origin: { kind: 'chat', conversation: 'c', message: 'm1' } })
  assert.ok(rendering.status < 300, `the rendering video answered ${rendering.status}`)
  await world.backend.waitForAccepted(1)
  const queued = await world.daemon.client.submit({ mode: 'text_to_image', prompt: 'queued image', origin: { kind: 'chat', conversation: 'c', message: 'm2' } })
  assert.ok(queued.status < 300, `the queued image answered ${queued.status}`)
  return world
}

test('MGAP-C-040.1 MGAP-C-040.3 MGAP-C-040.6 a JSON create answers at once with a queued text to video Video object whose id is the job ID', async (t) => {
  const world = await busyWorld(t)
  const before = await jobFootprint(world)
  const started = performance.now()
  const t2v = await world.loopback.json('POST', VIDEOS, { prompt: 'waves' }).answer
  const elapsed = performance.now() - started
  assert.equal(t2v.status, 200, `create answered ${t2v.status} ${t2v.text.slice(0, 300)}`)
  assert.ok(elapsed < ONE_SECOND_MS, `the answer arrived within one second (${Math.round(elapsed)} ms) while another video renders (MGAP-C-040.6)`)
  const id = String(t2v.body.id)
  const record = await jobStatus(world, id)
  assert.equal(record.state, 'queued', 'the answer arrived before the job left queued')
  assert.equal(world.backend.accepted.length, before.accepted, 'test-backend received nothing for it')
  assert.deepEqual(
    { object: t2v.body.object, status: t2v.body.status, progress: t2v.body.progress },
    { object: 'video', status: 'queued', progress: 0 },
  )
  assert.equal((t2v.body.turbollm as { jobs_ahead?: number }).jobs_ahead, record.jobs_ahead, "jobs_ahead is the parent's count")
  assert.equal(record.jobs_ahead, 2)
  assert.equal(record.record.mode, 'text_to_video', 'a JSON create with no input_reference is text to video (MGAP-C-040.3)')
  assert.equal(record.record.origin.kind, 'api')
  assert.equal(t2v.body.model, (record.record.workflow as { id?: string } | null)?.id ?? 'default', 'model names the workflow the job runs (SF-65)')
  assert.equal(t2v.body.expires_at, null)
})

test('MGAP-C-040.2 MGAP-C-040.6 a multipart create with an input_reference PNG makes an image to video job whose input is that file', async (t) => {
  const world = await busyWorld(t)
  const png = fixtureBytes('input-4x4.png')
  const started = performance.now()
  const i2v = await (await world.loopback.multipart(VIDEOS, { prompt: 'waves' }, [{ field: 'input_reference', bytes: png, filename: 'input-4x4.png' }])).answer
  assert.ok(performance.now() - started < ONE_SECOND_MS, 'the answer arrived within one second while another video renders')
  assert.equal(i2v.status, 200, `create answered ${i2v.status} ${i2v.text.slice(0, 300)}`)
  const id = String(i2v.body.id)
  assert.equal((await jobStatus(world, id)).record.mode, 'image_to_video')
  world.backend.release(world.backend.accepted[0].job.id)
  await until(() => world.backend.accepted.some((a) => a.job.id === id), 'the image to video job reaches test-backend')
  const received = world.backend.accepted.find((a) => a.job.id === id)
  assert.ok(Buffer.from(received?.inputs.image?.bytes ?? []).equals(png), "test-backend's input image is the uploaded file")
})

test('MGAP-C-040.4 seconds "8" and seconds 8 each give the job length 8', async (t) => {
  const world = await bootApiWorld(t)
  for (const seconds of ['8', 8]) {
    const created = await world.loopback.json('POST', VIDEOS, { prompt: 'waves', seconds }).answer
    assert.equal(created.status, 200, `seconds ${JSON.stringify(seconds)} answered ${created.status} ${created.text.slice(0, 300)}`)
    assert.equal((await jobStatus(world, String(created.body.id))).record.requested.length_s, 8, `seconds ${JSON.stringify(seconds)}`)
  }
})

test('MGAP-C-045.1 a video whose creator closed every connection right after the create reads completed later, with no interrupt', async (t) => {
  const world = await bootApiWorld(t, { scripts: [HELD] })
  const created = await world.loopback.json('POST', VIDEOS, { prompt: 'waves' }, { connection: 'close' }).answer
  assert.equal(created.status, 200, `create answered ${created.status} ${created.text.slice(0, 300)}`)
  const id = String(created.body.id)
  await until(() => world.backend.accepted.some((a) => a.job.id === id), 'the video reaches test-backend')
  world.backend.release(id)
  await world.events.waitForEnd(id)
  const later = await world.loopback.get(`${VIDEOS}/${id}`, { connection: 'close' })
  assert.equal(later.status, 200)
  assert.equal(later.body.status, 'completed')
  assert.deepEqual(world.backend.interrupts, [], 'test-backend received no interrupt')
  const status = await jobStatus(world, id)
  assert.equal(status.record.media_ids.length > 0, true, "the job's media item exists")
})
