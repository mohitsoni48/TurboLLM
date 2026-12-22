// The daemon's availability watch (SF-33, owner decision: every 5 s while an event-channel subscriber is connected,
// never otherwise), which fixes SB-8: a ComfyUI started or stopped outside TurboLLM is noticed and published with no
// client reading anything, and the ready transition recomputes readiness (MGWF-C-011.1). Driven by the media module's
// injected clock (`MediaBootOptions.clock`), so the 5 s interval is advanced, not waited for.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { ManualClock } from '../../test/test-support/media-daemon'
import { capabilitiesChange, readinessById, worldFor } from './test-support/dr-world-steps'

const WATCH_INTERVAL_MS = 5000
/** Real time a watch that fired early would have needed to publish (a bound, not a wait for a result). */
const QUIET_REAL_MS = 1500

test('SB-8 SF-33 MGWF-C-011.1 a ComfyUI started and stopped outside TurboLLM is published within one 5 s tick to a subscriber that reads nothing, and the watch stops with the last subscriber', async (t) => {
  const clock = new ManualClock()
  const w = await worldFor(t, { manifest: 'manifest-v1.json', comfy: 'stopped', install: 'none', clock })
  const events = w.subscribe()
  await events.waitFor((e) => e.event === 'mgen.snapshot', 'the snapshot')
  const isAvailability = (state: string) => (e: { event: string; data: Record<string, unknown> }) => e.event === 'mgen.availability' && e.data.state === state

  await w.stub.start()
  await delay(QUIET_REAL_MS)
  assert.equal(events.events.filter(isAvailability('ready')).length, 0, 'nothing is published before the watch ticks')

  clock.advance(WATCH_INTERVAL_MS)
  await events.waitFor(isAvailability('ready'), 'availability ready after one 5 s tick, with no read by any client')
  await capabilitiesChange(events, 'readiness', (read) => readinessById(read)['default.text_to_image'] === 'ready', 'the readiness change on the ready transition')

  await w.stub.stop()
  clock.advance(WATCH_INTERVAL_MS)
  await events.waitFor(
    (e) => e.event === 'mgen.availability' && e.data.state !== 'ready' && events.events.indexOf(e) > events.events.findIndex(isAvailability('ready')),
    'availability no longer ready after ComfyUI stopped',
  )

  await w.stub.start()
  events.close()
  await delay(QUIET_REAL_MS)
  const requestsBefore = w.stub.requests.length
  for (let elapsed = 0; elapsed < 60_000; elapsed += WATCH_INTERVAL_MS) clock.advance(WATCH_INTERVAL_MS)
  await delay(QUIET_REAL_MS)
  assert.equal(w.stub.requests.length - requestsBefore, 0, 'with no subscriber connected the watch sends ComfyUI nothing for 60 s')
})
