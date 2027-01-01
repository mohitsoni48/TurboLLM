// A forwarded transfer is cut only when it stalls (downloads-safety DLSF-C-051, DLSF-C-109; checks.md
// contract:dlsf-forwarded-stall, and contract:dlsf-forwarded-long-transfer on the injected clock as the owner allows).
// F runs on a manual media clock; the transfer tap holds, pauses or paces H's answer to F's media file read. No real
// time is waited for the stall: the test advances F's clock and gives F a bounded real-time moment to act.
//
// A paused or long transfer that completes proves nothing while F has no stall timer, so the tests of DLSF-C-051.1 and
// DLSF-C-051.3 also show, on the same F, that a body silent for the full stall time is cut: the completion then shows
// the timer restarts on each chunk and has no total deadline.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sha256 } from './test-support/forward-storage'
import { VIDEO_BYTES } from './test-support/forwarded-transfer-world'
import { bootStallWorld, endedByForwarder, settle, STALL_MS, type StallWorld, stallCutAfter } from './test-support/stall-steps'
import { FileReadPlan } from './test-support/transfer-tap'
import { TransferReading } from './test-support/transfer-reading'

const MB = 1_000_000

/** Relays the body of `plan` up to each of `stops` (all short of the file's end) in turn, advancing F's clock by
 *  `pauseMs` at each, then lets the rest through. */
async function relayWithPauses(w: StallWorld, plan: FileReadPlan, reading: TransferReading, stops: number[], pauseMs: number): Promise<void> {
  for (const stop of stops) {
    assert.ok(stop < VIDEO_BYTES, `a pause at byte ${stop} is inside the file`)
    plan.allowUpTo(stop)
    await reading.waitForReceived(stop, `byte ${stop}`)
    w.clock.advance(pauseMs)
    await settle()
    assert.equal(reading.ended, false, `the transfer is still open after a ${pauseMs} ms pause at byte ${stop}`)
  }
  plan.release()
}

test('DLSF-C-051.2 a forwarded download whose host stops sending body bytes for the stall time is ended by the forwarding device', async (t) => {
  const w = await bootStallWorld(t)
  const cut = await stallCutAfter(w, await w.forwardedAddress(w.video, 'download'), MB)
  assert.notEqual(cut.outcome.bytes.length, VIDEO_BYTES, 'the browser’s file is incomplete')
  assert.equal(cut.plan.entry?.abandonedByForwarder, true, 'F aborted its read of H')
})

test('DLSF-C-051.4 after a forwarded download is cut by a stall, a ranged request on the same address answers 206 and the joined file bytes equal the host file', async (t) => {
  const w = await bootStallWorld(t)
  const address = await w.forwardedAddress(w.video, 'download')
  const cut = await stallCutAfter(w, address, MB)
  const rest = await TransferReading.fetch(w.pair.forwarder.origin, address, { range: `bytes=${cut.outcome.bytes.length}-`, ifRange: `"${w.video.id}"` })
  assert.deepEqual(
    { status: rest.status, contentRange: rest.headers?.get('content-range') ?? null },
    { status: 206, contentRange: `bytes ${MB}-${VIDEO_BYTES - 1}/${VIDEO_BYTES}` },
    'the cut left the address unspent and it resumes from the received length (fr-002)',
  )
  assert.equal(sha256(Buffer.concat([cut.outcome.bytes, rest.bytes])), sha256(w.video.bytes), 'the joined file is the host’s file')
})

test('DLSF-C-051.3 a forwarded download that pauses three times for less than the stall time and then continues completes, while a body silent for the full stall time is cut', async (t) => {
  const w = await bootStallWorld(t)
  const plan = w.tap.planNextFileRead(FileReadPlan.holdBodyAfter(0))
  const paused = TransferReading.start(w.pair.forwarder.origin, await w.forwardedAddress(w.video, 'download'))
  try {
    await relayWithPauses(w, plan, paused, [MB, 2 * MB, 3 * MB], STALL_MS - 1)
    const outcome = await endedByForwarder(paused, 'the paused transfer')
    assert.deepEqual({ status: outcome.status, failure: outcome.failure, sha256: sha256(outcome.bytes) }, { status: 200, failure: null, sha256: sha256(w.video.bytes) }, 'the paused transfer completes with the host’s file')
  } finally {
    plan.release()
    paused.abort()
  }
  await stallCutAfter(w, await w.forwardedAddress(w.video, 'download'), MB)
})

test('DLSF-C-051.1 DLSF-C-109 on the injected clock, a forwarded download delivering a chunk every 10 s for 35 minutes completes with the host file bytes, while a body silent for the full stall time is cut', async (t) => {
  const w = await bootStallWorld(t)
  const everyMs = 10_000
  const pauses = (35 * 60_000) / everyMs + 1
  const chunkBytes = Math.floor(VIDEO_BYTES / pauses)
  const plan = w.tap.planNextFileRead(FileReadPlan.holdBodyAfter(0))
  const long = TransferReading.start(w.pair.forwarder.origin, await w.forwardedAddress(w.video, 'download'))
  const startedAt = w.clock.now()
  try {
    await relayWithPauses(w, plan, long, Array.from({ length: pauses }, (_, i) => (i + 1) * chunkBytes), everyMs)
    const outcome = await endedByForwarder(long, 'the 35-minute transfer')
    assert.deepEqual({ status: outcome.status, failure: outcome.failure, sha256: sha256(outcome.bytes) }, { status: 200, failure: null, sha256: sha256(w.video.bytes) }, 'the long transfer completes with the host’s file')
    assert.ok(w.clock.now() - startedAt >= 35 * 60_000, 'F’s clock moved 35 minutes during the transfer')
  } finally {
    plan.release()
    long.abort()
  }
  await stallCutAfter(w, await w.forwardedAddress(w.video, 'download'), MB)
})

test('DLSF-C-051.2 DLSF-C-109 a forwarded view whose host sends no answer is ended by the forwarding device at the stall time with no file bytes', async (t) => {
  const w = await bootStallWorld(t)
  const plan = w.tap.planNextFileRead(FileReadPlan.holdAnswer())
  const noAnswer = TransferReading.start(w.pair.forwarder.origin, await w.forwardedAddress(w.video, 'view'))
  try {
    await plan.bound()
    w.clock.advance(STALL_MS - 1)
    await settle()
    assert.equal(noAnswer.ended, false, 'still waiting one millisecond before the stall time')
    w.clock.advance(1)
    const outcome = await endedByForwarder(noAnswer, 'the view whose host never answered')
    assert.equal(outcome.bytes.includes(w.video.bytes.subarray(0, 64)), false, 'no file bytes reached the browser')
  } finally {
    plan.release()
    noAnswer.abort()
  }
})

test('DLSF-C-051.2 DLSF-C-109 one stall timer per transfer: of two forwarded downloads at once, the held one is cut at its own stall and the paced one completes', async (t) => {
  const w = await bootStallWorld(t)
  const [f1, f2] = [await w.forwardedAddress(w.video, 'download'), await w.forwardedAddress(w.video, 'download')]
  const held = w.tap.planNextFileRead(FileReadPlan.holdBodyAfter(MB))
  const g1 = TransferReading.start(w.pair.forwarder.origin, f1)
  await held.bound()
  const paced = w.tap.planNextFileRead(FileReadPlan.holdBodyAfter(0))
  const g2 = TransferReading.start(w.pair.forwarder.origin, f2)
  try {
    await g1.waitForReceived(MB, 'g1’s first megabyte')
    const chunk = 65_536
    for (let step = 1; !(g1.ended && g2.ended) && step <= STALL_MS / 1000 + 5; step++) {
      paced.allowUpTo(step * chunk)
      if (!g2.ended) await g2.waitForReceived(Math.min(step * chunk, VIDEO_BYTES), `g2 byte ${step * chunk}`)
      w.clock.advance(1000)
      await settle()
    }
    const [one, two] = [await endedByForwarder(g1, 'g1 at its stall'), await endedByForwarder(g2, 'g2')]
    assert.equal(one.bytes.length, MB, 'g1 was cut at its own stall, after the bytes it had')
    assert.deepEqual({ status: two.status, failure: two.failure, sha256: sha256(two.bytes) }, { status: 200, failure: null, sha256: sha256(w.video.bytes) }, 'g2 completed')
  } finally {
    held.release()
    paced.release()
    g1.abort()
    g2.abort()
  }
})
