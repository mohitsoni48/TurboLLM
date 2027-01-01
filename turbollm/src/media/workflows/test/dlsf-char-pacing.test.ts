// Characterisation (downloads-safety, DLSF-C-012): media model download progress is paced, observed in real time as
// the baseline build runs it (checks.md contract:dlsf-media-progress-pacing, "on the baseline build the same counts
// hold with real time"). The manual-clock form of the same criteria is dlsf-pacing-clock.test.ts (DLSF-C-104).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { pacingRig } from '../../test/test-support/dlsf-pacing-rig'
import { until } from '../../test/test-support/forward-wait'

/** `value:dlsf.media.progress_interval_ms` */
const INTERVAL_MS = 1000
/** Ten changes this far apart all fall inside one interval (the tenth at 720 ms). */
const SPACING_MS = 80

test('DLSF-C-012.1 characterisation: while a file is part-way, ten row changes within one interval produce one progress event for that mode', async (t) => {
  const rig = pacingRig()
  t.after(() => rig.close())
  for (let change = 0; change < 10; change++) {
    if (change > 0) await sleep(SPACING_MS)
    rig.receiveA(1000 + change)
  }
  assert.equal(rig.sent.length, 1, `events inside the interval: ${JSON.stringify(rig.sent)}`)
  assert.equal(rig.sent[0].fileA.received, 1000, 'the one event is the first change, sent at once')
})

test('DLSF-C-012.2 characterisation: the last change held back is sent once the interval is up, with no further row change', async (t) => {
  const rig = pacingRig()
  t.after(() => rig.close())
  for (let change = 0; change < 10; change++) {
    if (change > 0) await sleep(SPACING_MS)
    rig.receiveA(1000 + change)
  }
  const held = await until(() => rig.sent[1], 'the held change to be sent', 3 * INTERVAL_MS)
  assert.equal(held.fileA.received, 1009, 'the held event carries the tenth change')
  assert.ok(held.at - rig.sent[0].at >= INTERVAL_MS - 1, `the held change waited for the interval: ${held.at - rig.sent[0].at} ms`)
  assert.equal(rig.sent.length, 2, 'one held event, no more')
})

test('DLSF-C-012.3 characterisation: a file ending done while no other file of the set is part-way is sent at once', async (t) => {
  const rig = pacingRig()
  t.after(() => rig.close())
  rig.receiveA(1000)
  await sleep(300)
  rig.receiveA(1001)
  assert.equal(rig.sent.length, 1, 'the part-way change at 300 ms is held back')
  await sleep(200)
  rig.endA('done')
  assert.equal(rig.sent.length, 2, `the file ending done is sent at once: ${JSON.stringify(rig.sent)}`)
  assert.deepEqual(rig.sent[1].fileA, { state: 'verified', received: 10_000_000 })
  assert.ok(rig.sent[1].at - rig.sent[0].at < INTERVAL_MS, 'inside the interval')
})
