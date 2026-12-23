// QA probe (not a project test): MGEN-C-055.3 in the bound test's order (a 2 GiB registration, then a job streaming
// 2 GiB), recording free disk space and the failed job's own failure detail, to tell a disk-full failure from a defect.
import { statfsSync } from 'node:fs'
import { test } from 'node:test'
import { tmpDir } from '../../../../../turbollm/src/test-support/tmp'
import { bootMediaDaemon } from '../../../../../turbollm/src/media/test/test-support/media-daemon'
import { DiskOutputBackend, registerStreamed, writeSizeLimitFiles } from '../../../../../turbollm/src/media/test/test-support/store-upload'
import { TestBackend } from '../../../../../turbollm/src/media/test/test-support/test-backend'

const freeGiB = () => { const s = statfsSync('/System/Volumes/Data'); return Number((s.bavail * s.bsize / 2 ** 30).toFixed(2)) }

test('probe: registration then job at the limit, failure detail', async (t) => {
  let min = freeGiB()
  const timer = setInterval(() => { min = Math.min(min, freeGiB()) }, 100)
  t.after(() => clearInterval(timer))
  const sizes = writeSizeLimitFiles(tmpDir('mgen-size-probe2-'))
  const daemon = await bootMediaDaemon({ backends: { test: new DiskOutputBackend(new TestBackend(), sizes.atLimit, 'video/mp4') } })
  t.after(() => daemon.stop())
  const events = daemon.subscribe()
  const origin = { kind: 'api', request: 'req-probe2' }
  const registered = await registerStreamed(daemon.origin, sizes.atLimit, 'video/mp4', { origin })
  console.log('PROBE registration', registered.status, 'free GiB now', freeGiB())
  const submitted = await daemon.client.submit({ mode: 'text_to_video', prompt: 'waves', length_s: 4, origin })
  await events.waitForEnd(submitted.body.id, 600_000)
  const job = await daemon.client.status(submitted.body.id)
  console.log('PROBE job', JSON.stringify(job.body).slice(0, 800))
  console.log('PROBE min free GiB during run (100 ms sampling)', min)
})
