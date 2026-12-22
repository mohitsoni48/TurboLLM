// checks.md contract:mgap-video-status and flow:mgap-video-restart on the api-daemon: `GET /v1/videos/{id}` maps the
// parent job status through the Video status table (MGAP-C-041.1 to .7, MGAP-C-105). The parent's own percent never
// decreases (media/domain/percent.ts clampPercent), so the API's own floor on progress (MGAP-C-041.7) is proven by
// vector mgap_video_status/vs-007 on the pure seam; here every poll of a two-pass render is checked never to go down.
import assert from 'node:assert/strict'
import test from 'node:test'
import { bootFromConfigDir } from '../../test/test-support/store-access'
import { TestBackend } from '../../test/test-support/test-backend'
import { type ApiAnswer, type ApiWorld, ApiClient, bootApiWorld, filled, HELD, jobStatus, until } from './test-support/jobs-api'

const VIDEOS = '/v1/videos'

async function createVideo(world: ApiWorld, body: Record<string, unknown> = { prompt: 'waves' }): Promise<string> {
  const created = await world.loopback.json('POST', VIDEOS, body).answer
  assert.equal(created.status, 200, `create answered ${created.status} ${created.text.slice(0, 300)}`)
  return String(created.body.id)
}

async function retrieve(client: ApiClient, id: string): Promise<ApiAnswer> {
  const answer = await client.get(`${VIDEOS}/${id}`)
  assert.equal(answer.status, 200, `retrieve ${id} answered ${answer.status} ${answer.text.slice(0, 300)}`)
  return answer
}

interface VideoTurbollm {
  stage?: string
  step?: number
  total?: number
  jobs_ahead?: number
}

test('MGAP-C-041.1 MGAP-C-041.3 MGAP-C-041.7 a rendering video reads in_progress with the parent percent rounded down, then completed at 100 with its resolved seconds and size', async (t) => {
  const world = await bootApiWorld(t, { scripts: [{ stepsPerPass: 30, passes: 2, holdBeforeStep: 12 }] })
  const id = await createVideo(world)
  await world.events.waitFor((e) => e.event === 'mgen.job' && e.data.id === id && e.data.step === 12, 'V1 reports step 12 of 30')
  const parent = await jobStatus(world, id)
  const rendering = await retrieve(world.loopback, id)
  assert.equal(rendering.body.status, 'in_progress')
  assert.equal(rendering.body.progress, Math.floor(parent.percent as number), 'progress is the parent percent rounded down')
  const block = rendering.body.turbollm as VideoTurbollm
  assert.deepEqual({ stage: block.stage, step: block.step, total: block.total }, { stage: 'rendering', step: parent.step, total: parent.total })
  assert.equal(rendering.body.completed_at, null)

  const progressSeen = [rendering.body.progress as number]
  world.backend.release(id, 33)
  await world.events.waitFor((e) => e.event === 'mgen.job' && e.data.id === id && e.data.step === 3, 'V1 starts its second sampling pass')
  progressSeen.push((await retrieve(world.loopback, id)).body.progress as number)
  world.backend.release(id)
  await world.events.waitForEnd(id)
  const done = await retrieve(world.loopback, id)
  progressSeen.push(done.body.progress as number)
  for (let i = 1; i < progressSeen.length; i++) assert.ok(progressSeen[i] >= progressSeen[i - 1], `progress never went down: ${progressSeen.join(', ')}`)

  const { record } = await jobStatus(world, id)
  assert.deepEqual(
    { status: done.body.status, progress: done.body.progress, error: done.body.error, seconds: done.body.seconds, size: done.body.size },
    { status: 'completed', progress: 100, error: null, seconds: String(record.resolved.length_s), size: `${record.resolved.width}x${record.resolved.height}` },
  )
  assert.equal(typeof done.body.completed_at, 'number', 'completed_at is set')
})

test('MGAP-C-041.2 a video behind two jobs reads queued with jobs_ahead 2', async (t) => {
  const world = await bootApiWorld(t, { scripts: [HELD] })
  for (const prompt of ['running', 'queued']) {
    const job = await world.daemon.client.submit({ mode: 'text_to_image', prompt, origin: { kind: 'chat', conversation: 'c', message: prompt } })
    assert.ok(job.status < 300, `${prompt} answered ${job.status}`)
  }
  const id = await createVideo(world)
  const read = await retrieve(world.loopback, id)
  assert.equal(read.body.status, 'queued')
  assert.equal((read.body.turbollm as VideoTurbollm).jobs_ahead, 2)
})

test('MGAP-C-041.4 a video that ended backend_failed reads failed with error.code backend_failed and the parent reason', async (t) => {
  const world = await bootApiWorld(t, { scripts: [{ failure: 'KSampler: out of memory' }] })
  const id = await createVideo(world)
  await world.events.waitForEnd(id)
  const { record } = await jobStatus(world, id)
  const read = await retrieve(world.loopback, id)
  assert.equal(read.body.status, 'failed')
  assert.deepEqual(read.body.error, { code: 'backend_failed', message: record.reason })
  assert.ok(String(record.reason).includes('KSampler: out of memory'), 'the parent reason holds the backend text')
})

test('MGAP-C-041.6 a cancelled video reads failed with error.code cancelled and the cancelled message', async (t) => {
  const world = await bootApiWorld(t, { scripts: [HELD] })
  await world.daemon.client.submit({ mode: 'text_to_image', prompt: 'running', origin: { kind: 'chat', conversation: 'c', message: 'r' } })
  const id = await createVideo(world)
  const cancelled = await world.daemon.client.cancel(id)
  assert.ok(cancelled.status < 300, `the parent cancel answered ${cancelled.status}`)
  await world.events.waitForEnd(id)
  const read = await retrieve(world.loopback, id)
  assert.equal(read.body.status, 'failed')
  assert.deepEqual(read.body.error, { code: 'cancelled', message: filled('mgap.error.cancelled') })
})

test('MGAP-C-041.5 a video rendering when TurboLLM stopped reads failed interrupted after the restart', async (t) => {
  const world = await bootApiWorld(t, { scripts: [HELD] })
  const id = await createVideo(world)
  await until(() => world.backend.accepted.some((a) => a.job.id === id), 'V reaches test-backend and renders')
  await world.stop()
  const restarted = await bootFromConfigDir(world.daemon.dataDir, { backends: { test: new TestBackend() }, platform: 'desktop' })
  t.after(() => restarted.stop())
  const after = await retrieve(ApiClient.loopback(restarted.origin), id)
  assert.equal(after.body.status, 'failed')
  assert.deepEqual(after.body.error, { code: 'interrupted', message: filled('mgen.state.interrupted') })
})
