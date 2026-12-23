// contract:dlsf-forwarded-long-transfer for DLSF-C-051.1 (DLSF-C-109), in real time as the method asks (the long
// job): the transfer tap paces H's body of the 5 000 000-byte video so it ends 35 minutes after the request, one chunk
// every 10 seconds; the download through F's address must be 200, carry every byte with H's SHA-256, and deliver its
// last byte more than 30 minutes after the request, F never having ended it. On the base build F's media file read has
// a 30-minute total deadline, so this fails there for the reason the criterion names. The injected-clock form of the
// same criterion is in dlsf-forwarded-stall.test.ts. Not part of the default test glob (*.test.ts); run it with
//   cd turbollm && npx tsx --test --test-timeout=0 src/media/test/dlsf-forwarded-long-transfer.measure.ts
import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { sha256 } from './test-support/forward-storage'
import { bootForwardedTransferWorld, VIDEO_BYTES } from './test-support/forwarded-transfer-world'
import { FileReadPlan } from './test-support/transfer-tap'
import { TransferReading } from './test-support/transfer-reading'

const MINUTE_MS = 60_000
const TRANSFER_MS = 35 * MINUTE_MS
const CHUNK_EVERY_MS = 10_000
/** The read's own deadline (`timeout_ms: 2400000`). */
const READ_DEADLINE_MS = 40 * MINUTE_MS

test('DLSF-C-051.1 measure: a forwarded download that keeps delivering bytes for 35 minutes completes with the host file bytes, never cut by the forwarding device', async (t) => {
  const world = await bootForwardedTransferWorld(t)
  const plan = world.tap.planNextFileRead(FileReadPlan.holdBodyAfter(0))
  const chunks = TRANSFER_MS / CHUNK_EVERY_MS
  const chunkBytes = Math.ceil(VIDEO_BYTES / chunks)
  const requestedAt = Date.now()
  const long = TransferReading.start(world.pair.forwarder.origin, await world.forwardedAddress(world.video, 'download'), { deadlineMs: READ_DEADLINE_MS })
  for (let chunk = 1; chunk <= chunks && !long.ended; chunk++) {
    await delay(CHUNK_EVERY_MS)
    plan.allowUpTo(chunk * chunkBytes)
    if (chunk % 6 === 0) console.info(`[measure] minute ${chunk / 6}: ${long.received} bytes received, ${long.ended ? 'ended' : 'open'}`)
  }
  plan.release()
  const outcome = await long.outcome
  const lastByteAfterMs = Date.now() - requestedAt
  console.info(`[measure] status ${outcome.status}, ${outcome.bytes.length} bytes, failure ${outcome.failure}, last byte ${Math.round(lastByteAfterMs / 1000)} s after the request`)
  assert.deepEqual(
    { status: outcome.status, failure: outcome.failure, bytes: outcome.bytes.length, sha256: sha256(outcome.bytes) },
    { status: 200, failure: null, bytes: VIDEO_BYTES, sha256: sha256(world.video.bytes) },
    'the 35-minute transfer completed with H’s file',
  )
  assert.ok(lastByteAfterMs > 30 * MINUTE_MS, `the last byte arrived ${lastByteAfterMs} ms after the request, more than 30 minutes`)
})
