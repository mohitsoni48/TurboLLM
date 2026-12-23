// QA harness for flow:mgap-video-restart (MGAP-C-041.5), hard-kill step. The candidate's own test covers only the real
// stop; this runs the method's first step with the parent's crash model (crashImageOf: a copy of the data directory
// taken while the daemon runs, which is what a killed daemon leaves on disk), then reads GET /v1/videos/V.
// Run: cd turbollm && TURBOLLM_CORE_PATH=<core> npx tsx --test --test-reporter=tap <this file>
import assert from 'node:assert/strict'
import test from 'node:test'
import { bootFromConfigDir } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/test/test-support/store-access'
import { TestBackend } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/test/test-support/test-backend'
import { crashImageOf } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/test/test-support/progress-restart'
import { ApiClient, bootApiWorld, filled, HELD, until } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/api/test/test-support/jobs-api'

test('QA MGAP-C-041.5 hard kill (crash image): a video rendering when TurboLLM was killed reads failed interrupted after the restart', async (t) => {
  const world = await bootApiWorld(t, { scripts: [HELD] })
  const created = await world.loopback.json('POST', '/v1/videos', { prompt: 'waves' }).answer
  assert.equal(created.status, 200, `create answered ${created.status} ${created.text.slice(0, 300)}`)
  const id = String(created.body.id)
  await until(() => world.backend.accepted.some((a) => a.job.id === id), 'V reaches test-backend and renders')
  const image = crashImageOf(world.daemon.dataDir)
  const restarted = await bootFromConfigDir(image, { backends: { test: new TestBackend() }, platform: 'desktop' })
  t.after(() => restarted.stop())
  const after = await ApiClient.loopback(restarted.origin).get(`/v1/videos/${id}`)
  console.info(`[qa] after crash restart: ${after.status} ${after.text.slice(0, 400)}`)
  assert.equal(after.status, 200)
  assert.equal(after.body.status, 'failed')
  assert.deepEqual(after.body.error, { code: 'interrupted', message: filled('mgen.state.interrupted') })
})
