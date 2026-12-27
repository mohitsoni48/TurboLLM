// flow:chef-telemetry-failures (CHEF-C-041, CHEF-C-104): an unexpected telemetry failure writes one daemon log line
// naming the operation and the error's name and message, at most once per operation every
// value:chef.telemetry.log_interval_s seconds, with no event field values, and is never rethrown. The base flush
// swallows every error without a line. vector chef_log_gate drives the planned TelemetryFailureLog (plan section 3.7).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { captureDaemonLog } from '../../media/test/test-support/jobs-capture'
import { enqueue } from '../../telemetry/queue'
import { flush } from '../../telemetry/uploader'
import { tmpDir } from '../../test-support/tmp'
import { chefCases, chefValue } from './test-support/chef-vectors'
import { plannedExport, plannedModule } from './test-support/planned-module'
import { EVENT_VALUES, queuedEvent } from './test-support/telemetry-events'

async function flushWithThrowingUpload(message: string): Promise<string[]> {
  const dir = tmpDir('chef-telemetry-')
  assert.equal(enqueue(dir, queuedEvent()), true)
  const log = captureDaemonLog()
  try {
    await flush(dir, () => 'full', async () => {
      throw new Error(message)
    })
  } finally {
    log.restore()
  }
  return log.lines
}

describe('flow:chef-telemetry-failures', () => {
  // One flush for both: the default failure log may be one per process, so a second unexpected upload failure within
  // value:chef.telemetry.log_interval_s would rightly write nothing.
  it("CHEF-C-041.1 CHEF-C-041.2 an unexpected error in the uploader writes one daemon log line naming the upload step and the error message, holding none of the queued events' field values", async () => {
    const lines = (await flushWithThrowingUpload('chef boom 041')).filter((line) => line.includes('chef boom 041'))
    assert.equal(lines.length, 1, 'one line holds the message')
    assert.match(lines[0], /\[telemetry\]/)
    assert.match(lines[0], /upload|flush/i)
    assert.match(lines[0], /Error/)
    for (const value of Object.values(EVENT_VALUES)) assert.ok(!lines[0].includes(value), `the line holds ${value}`)
  })
})

interface GateInput {
  failures: { operation: string; at_s: number }[]
}

interface FailureLog {
  unexpected(operation: string, error: unknown): void
}

describe('vector chef_log_gate', () => {
  for (const c of chefCases<GateInput, { logged: number[] }>('chef_log_gate')) {
    it(`${c.id} ${c.note}`, async () => {
      const module = await plannedModule<Record<string, unknown>>(new URL('../../telemetry/failure-log.ts', import.meta.url), '3.7')
      const TelemetryFailureLog = plannedExport<new (clock: () => number, write: (line: string) => void) => FailureLog>(module, 'TelemetryFailureLog', '3.7')
      assert.equal(Number(chefValue('chef.telemetry.log_interval_s')), 60)
      let now = 0
      const written: string[] = []
      const gate = new TelemetryFailureLog(
        () => now,
        (line) => written.push(line),
      )
      const logged: number[] = []
      c.input.failures.forEach((failure, index) => {
        now = failure.at_s * 1000
        const before = written.length
        gate.unexpected(failure.operation, new Error(`failure ${index}`))
        if (written.length > before) logged.push(index)
      })
      assert.deepEqual(logged, c.expect.logged)
      for (const index of logged) assert.ok(written.some((line) => line.includes(`failure ${index}`) && line.includes(c.input.failures[index].operation)))
    })
  }
})
