// media-store-integrity: the media module is built in an order that works on its first call (MSTI-C-001.3, MSTI-C-105),
// and a stored item's record keeps every field and the nsfw-blur verdict (MSTI-C-001.5, MSTI-C-106).
// flow:msti-module-first-job and flow:msti-record-fields (checks.md); review:msti-module-assembly is a reviewer's
// reading and has no test here.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 src/media/test/integrity/msti-module.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { until } from '../../api/test/test-support/jobs-api'
import { classifierInstall, FakeClassifier } from '../../nsfw/test/test-support/fake-classifier'
import { blurInConfig } from '../../nsfw/test/test-support/nsfw-daemon'
import { pngSize } from '../characterisation/test-support/char-checks'
import type { MediaRecord } from '../test-support/contract-client'
import { captureDaemonLog } from '../test-support/jobs-capture'
import { backendOutput, FIXTURE_FILES } from './test-support/msti-fixtures'
import { bootMstiWorld, type MstiWorld } from './test-support/msti-world'

const LONG = { timeout: 180_000 }
const FRESH_RUNS = 5
const UNCAUGHT = /uncaught|unhandled|TypeError|ReferenceError|Cannot read properties of undefined/i

test('MSTI-C-001.3 flow:msti-module-first-job on a just-built daemon the first submit is accepted and runs to done, and a queued second job reads one job ahead without error', LONG, async (t) => {
  for (let run = 1; run <= FRESH_RUNS; run++) {
    await t.test(`fresh data folder ${run}`, async (sub) => {
      const log = captureDaemonLog()
      sub.after(() => log.restore())
      const w = await bootMstiWorld(sub, 'MSTI-C-001.3')
      const held = { holdBeforeStep: 1 }
      const first = await w.submit(held, { prompt: 'first' })
      const second = await w.submit(held, { prompt: 'second' })
      const queued = await w.daemon.client.status(second)
      assert.deepEqual({ status: queued.status, ahead: queued.body.jobs_ahead }, { status: 200, ahead: 1 }, 'the queued job reads one job ahead without error')
      await waitAccepted(w, first)
      w.backend.release(first)
      assert.equal((await w.jobEnd(first)).state, 'done', 'the first job ends done')
      await waitAccepted(w, second)
      w.backend.release(second)
      assert.equal((await w.jobEnd(second)).state, 'done', 'the second job ends done')
      log.restore()
      assert.deepEqual(log.lines.filter((line) => UNCAUGHT.test(line)), [], 'the daemon log has no uncaught error')
    })
  }
})

async function waitAccepted(w: MstiWorld, jobId: string): Promise<void> {
  await until(() => w.backend.accepted.some((entry) => entry.job.id === jobId), `${jobId} renders`, 30_000)
}

function recordFields(record: MediaRecord) {
  return {
    job_id: record.job_id,
    origin: record.origin.kind,
    mode: record.mode,
    workflow: record.workflow,
    media_type: record.media_type,
    bytes: record.bytes,
    width: record.width,
    height: record.height,
    duration_s: record.duration_s,
    created: Number.isFinite(record.created_at),
    verdict: (record as MediaRecord & { nsfw_verdict?: unknown }).nsfw_verdict,
  }
}

test('MSTI-C-001.5 flow:msti-record-fields a stored job item and a registration keep every record field and read the nsfw verdict pending; a WebM output keeps its duration', LONG, async (t) => {
  const classifier = new FakeClassifier().hold()
  const w = await bootMstiWorld(t, 'MSTI-C-001.5', { nsfw: { install: classifierInstall(), runtime: classifier }, configure: (c) => blurInConfig(c, true) })
  t.after(() => classifier.open())
  const job = await w.submit(undefined, { prompt: 'a red fox', seed: 7 })
  const end = await w.jobEnd(job)
  assert.equal(end.state, 'done', 'the job ends done')
  const record = (await w.daemon.client.mediaRead(end.media_ids[0] ?? '')).body
  const png = FIXTURE_FILES.outputWithMetadata().bytes
  const size = pngSize(png)
  assert.deepEqual(
    recordFields(record),
    { job_id: job, origin: 'chat', mode: 'text_to_image', workflow: end.record.workflow, media_type: 'image/png', bytes: png.length, width: size.width, height: size.height, duration_s: null, created: true, verdict: 'pending' },
    'the job item’s record holds every field and reads pending',
  )
  assert.ok(record.workflow?.name && record.workflow.version, 'with the workflow name and version')
  assert.equal((record.resolved as { seed?: number } | null)?.seed, 7, 'and its resolved parameters')

  const registered = await w.register(FIXTURE_FILES.outputSecond())
  assert.equal(registered.status, 201, `the registration answered ${registered.status}`)
  const second = FIXTURE_FILES.outputSecond().bytes
  const secondSize = pngSize(second)
  assert.deepEqual(
    recordFields((await w.daemon.client.mediaRead(registered.body.id)).body),
    { job_id: null, origin: 'chat', mode: registered.body.mode, workflow: registered.body.workflow, media_type: 'image/png', bytes: second.length, width: secondSize.width, height: secondSize.height, duration_s: null, created: true, verdict: 'pending' },
    'the registration’s record holds the same fields with no job and reads pending',
  )

  const video = await w.jobEnd(await w.submit({ outputs: [backendOutput(FIXTURE_FILES.videoSmall())] }, { mode: 'text_to_video', prompt: 'a lighthouse at dusk' }))
  const videoRecord = (await w.daemon.client.mediaRead(video.media_ids[0] ?? '')).body
  assert.equal(videoRecord.media_type, 'video/webm', 'a WebM output is stored as a WebM video')
  assert.equal(typeof videoRecord.duration_s, 'number', 'its duration is present')
  assert.equal(recordFields(videoRecord).verdict, 'pending', 'and its verdict reads pending')
})
