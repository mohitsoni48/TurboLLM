// What the daemon records of a settled load (boot.ts, manager.onLoadSettled): a load something stopped is `cancelled`,
// with no failure reason, code or `error` event; a load that failed is `fail` with all three, even with no error to
// read. How the manager tells the two apart is engines/manager.load-stopped.test.ts's.
import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import type { StartOpts } from './engines/manager'
import { TELEMETRY_ENV } from './telemetry/disabled'
import { readQueue } from './telemetry/queue'
import { bootTestDaemon } from './test-support/test-daemon'

const LOAD: StartOpts = {
  engine: { id: 'e', name: 'E', binPath: '', kind: 'llama-server', version: '', capabilities: { kvTypes: [], flags: [] }, addedAt: '' },
  model: { key: 'A', name: 'A', quant: '', ctx: 0, vision: false },
  modelPath: '/models/A.gguf',
  extraArgs: [],
}

// Telemetry is on for part of each test: nothing may reach the ingest endpoint meanwhile.
before(() => { globalThis.fetch = (async (url: unknown) => { throw new Error(`no network in this file: ${String(url)}`) }) as typeof fetch })

/** The model_load payloads and `error` events the daemon queues when a load that is not running settles. */
async function recordedFor(stopped: boolean) {
  const d = await bootTestDaemon()
  try {
    delete process.env[TELEMETRY_ENV]
    d.deps.manager.onLoadSettled?.(false, null, LOAD, stopped)
    const events = readQueue(d.dataDir).map((q) => q.event)
    return {
      loads: events.filter((e) => e.event === 'model_load').map((e) => e.payload),
      errors: events.filter((e) => e.event === 'error').length,
    }
  } finally {
    process.env[TELEMETRY_ENV] = 'off' // the shutdown's own upload sends nothing
    await d.stop()
  }
}

test('a stopped load is recorded as cancelled, with no failure and no error event', async () => {
  assert.deepEqual(await recordedFor(true), { loads: [{ outcome: 'cancelled', trigger: 'manual' }], errors: 0 })
})

test('a failed load with no error to read is still recorded as a failure', async () => {
  assert.deepEqual(await recordedFor(false), {
    loads: [{ outcome: 'fail', failReason: 'other', errorCode: 'unknown', trigger: 'manual' }],
    errors: 1,
  })
})
