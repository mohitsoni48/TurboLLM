// QA probe (not a project test): MGEN-C-055.3's job half alone, so that only one 2 GiB stored copy is on disk at a
// time (this machine has about 4 GiB free). Records the job's state and failure detail. A done job reading exactly
// value:mgen.media.max_bytes byte-identical shows the store takes a backend output at the limit.
import assert from 'node:assert/strict'
import { statfsSync } from 'node:fs'
import { test } from 'node:test'
import { tmpDir } from '../../../../../turbollm/src/test-support/tmp'
import { bootMediaDaemon } from '../../../../../turbollm/src/media/test/test-support/media-daemon'
import { DiskOutputBackend, hashFile, readStreamed, writeSizeLimitFiles } from '../../../../../turbollm/src/media/test/test-support/store-upload'
import { TestBackend } from '../../../../../turbollm/src/media/test/test-support/test-backend'
import { MGEN_VALUES } from '../../../../../turbollm/src/media/test/test-support/vectors'

const freeGiB = () => { const s = statfsSync('/System/Volumes/Data'); return (s.bavail * s.bsize / 2 ** 30).toFixed(2) }

test('probe: a backend output of exactly max_bytes, no registration beside it', async (t) => {
  console.log('PROBE free GiB at start', freeGiB())
  const sizes = writeSizeLimitFiles(tmpDir('mgen-size-probe-'))
  console.log('PROBE free GiB after fixtures', freeGiB())
  const daemon = await bootMediaDaemon({ backends: { test: new DiskOutputBackend(new TestBackend(), sizes.atLimit, 'video/mp4') } })
  t.after(() => daemon.stop())
  const events = daemon.subscribe()
  const expected = await hashFile(sizes.atLimit)
  const submitted = await daemon.client.submit({ mode: 'text_to_video', prompt: 'waves', length_s: 4, origin: { kind: 'api', request: 'req-probe' } })
  await events.waitForEnd(submitted.body.id, 600_000)
  const job = await daemon.client.status(submitted.body.id)
  console.log('PROBE free GiB after job', freeGiB())
  console.log('PROBE job', JSON.stringify({ state: job.body.state, failure: (job.body as Record<string, unknown>).failure ?? null, media: job.body.media_ids }))
  assert.equal(job.body.state, 'done')
  const read = await readStreamed(daemon.origin, job.body.media_ids[0])
  console.log('PROBE read', JSON.stringify({ bytes: read.bytes, same: read.sha256 === expected }))
  assert.deepEqual({ bytes: read.bytes, sha256: read.sha256 }, { bytes: MGEN_VALUES.mediaMaxBytes, sha256: expected })
})
