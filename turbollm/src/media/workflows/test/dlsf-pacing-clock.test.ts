// Media model download pacing on the media module's injected clock (downloads-safety DLSF-C-104 serving DLSF-C-012;
// checks.md contract:dlsf-media-progress-pacing, vectors dlsf_progress_pacing pp-002 to pp-004). The real ModelDownloads
// is made with a manual clock (plan section 5.1: `ModelDownloadsDeps.clock`); time moves only when the test advances
// it, and no real time is waited. Every assertion reads the events right after a change or an advance, so a pacing
// that still reads Date.now() or schedules with the system's setTimeout fails here.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pacingRig } from '../../test/test-support/dlsf-pacing-rig'
import { ManualClock } from '../../test/test-support/media-daemon'

/** `value:dlsf.media.progress_interval_ms` */
const INTERVAL_MS = 1000
const STEP_MS = 100

function manualRig(t: { after(fn: () => void): void }) {
  const clock = new ManualClock()
  const rig = pacingRig(clock)
  t.after(() => rig.close())
  const start = clock.now()
  return { rig, clock, elapsed: (at: number) => at - start }
}

test('DLSF-C-012.1 DLSF-C-104 on the manual clock, ten row changes within one interval while a file is part-way produce one progress event for the mode', (t) => {
  const { rig, clock, elapsed } = manualRig(t)
  rig.receiveA(1000)
  clock.advance(INTERVAL_MS)
  assert.equal(rig.sent.length, 1, 'nothing was held, so the interval passing sends nothing')
  for (let change = 0; change < 10; change++) {
    if (change > 0) clock.advance(STEP_MS)
    rig.receiveA(2000 + change)
  }
  assert.deepEqual(
    rig.sent.map((s) => ({ at: elapsed(s.at), received: s.fileA.received })),
    [
      { at: 0, received: 1000 },
      { at: INTERVAL_MS, received: 2000 },
    ],
    'the first change one manual interval after the last event is sent at once (pp-004), the nine after it inside that interval are held (pp-002)',
  )
})

test('DLSF-C-012.2 DLSF-C-104 advancing the manual clock to the end of the interval, with no further row change, sends the last change held back', (t) => {
  const { rig, clock, elapsed } = manualRig(t)
  for (let change = 0; change < 10; change++) {
    if (change > 0) clock.advance(STEP_MS)
    rig.receiveA(1000 + change)
  }
  clock.advance(INTERVAL_MS - 9 * STEP_MS - 1)
  assert.equal(rig.sent.length, 1, 'one millisecond before the interval is up nothing more is sent')
  clock.advance(1)
  assert.deepEqual(
    rig.sent.map((s) => ({ at: elapsed(s.at), received: s.fileA.received })),
    [
      { at: 0, received: 1000 },
      { at: INTERVAL_MS, received: 1009 },
    ],
    'the held tenth change is sent when the manual clock reaches the interval (pp-002), with no real time waited',
  )
})

test('DLSF-C-012.3 DLSF-C-104 a file ending done with no other file part-way is sent at once, and the next part-way change waits a manual interval from that send', (t) => {
  const { rig, clock, elapsed } = manualRig(t)
  rig.receiveA(1000)
  clock.advance(300)
  rig.receiveA(1001)
  clock.advance(200)
  rig.endA('done')
  assert.deepEqual(
    rig.sent.map((s) => ({ at: elapsed(s.at), a: s.fileA.state })),
    [
      { at: 0, a: 'downloading' },
      { at: 500, a: 'verified' },
    ],
    'the file ending done at 500 is sent at once (pp-003)',
  )
  clock.advance(900)
  rig.receiveB(4096)
  assert.equal(rig.sent.length, 2, 'file B part-way at 1400 is held: the done event at 500 started the interval')
  clock.advance(STEP_MS)
  assert.deepEqual(
    rig.sent.slice(2).map((s) => ({ at: elapsed(s.at), b: s.fileB.received })),
    [{ at: 1500, b: 4096 }],
    'and is sent when the manual clock reaches 1500',
  )
})
