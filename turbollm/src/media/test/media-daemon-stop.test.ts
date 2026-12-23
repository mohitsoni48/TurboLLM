// A media test daemon's stop is idempotent (test-support TSUP-SB-3, fixed now; seam plan section 4.2): a second stop of
// one daemon neither stops ticks nor restores the telemetry switch again, so a daemon still running keeps telemetry
// forced off.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TELEMETRY_ENV } from '../../telemetry/disabled'
import { bootMediaDaemon } from './test-support/media-daemon'
import { TestBackend } from './test-support/test-backend'

test('TSUP-SB-3 stopping one media daemon twice keeps TURBOLLM_TELEMETRY off while a second media daemon runs', async (t) => {
  const switchBefore = process.env[TELEMETRY_ENV]
  delete process.env[TELEMETRY_ENV]
  const first = await bootMediaDaemon({ backends: { test: new TestBackend() } })
  const second = await bootMediaDaemon({ backends: { test: new TestBackend() } })
  t.after(() => second.stop())
  t.after(() => {
    if (switchBefore === undefined) delete process.env[TELEMETRY_ENV]
    else process.env[TELEMETRY_ENV] = switchBefore
  })

  await first.stop()
  await first.stop()
  assert.equal(process.env[TELEMETRY_ENV], 'off', 'the second daemon still runs with telemetry off')

  await second.stop()
  assert.equal(process.env[TELEMETRY_ENV], undefined, 'control: the last daemon’s stop puts the switch back as it was')
})
