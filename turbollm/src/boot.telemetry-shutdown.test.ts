// The last telemetry upload of a shutdown (boot.ts close), on a real test daemon with the ingest endpoint stubbed. The
// daemon uploads 3 s after its boot and then every 5 minutes, so what a short session queued used to wait for a next
// start that may never come. A restart uploads nothing here: its replacement drains the same queue.
//
// Nothing here reaches the network: fetch is replaced for the whole file, and each test's stub is in place before its
// daemon boots. Telemetry is turned on in the same tick as the close() that follows it, so no timer of the daemon's
// runs in between however slow the boot was.
import assert from 'node:assert/strict'
import { before, test, type TestContext } from 'node:test'
import type { StartOpts } from './engines/manager'
import { TELEMETRY_ENV } from './telemetry/disabled'
import { enqueue, readQueue } from './telemetry/queue'
import { INGEST_URL } from './telemetry/uploader'
import { fakeSdk, sdkAccepted, sdkStatus } from './test-support/fake-sdk'
import { bootTestDaemon, type TestDaemon } from './test-support/test-daemon'

const SDK_TOKEN_ENV = 'TURBOLLM_ANDROID_SDK_TOKEN'
const BOOT_FLUSH_DELAY_MS = 3_000

const QUEUED_EVENT = {
  schema: 1,
  event: 'app_first_run',
  ts: '2026-12-23T12:00:00.000Z',
  machineId: '00000000-0000-0000-0000-000000000000',
  app: { version: '1.16.7', os: 'win32/x64' },
}

interface UploadedEvent { event: string; payload?: unknown }

const refuseNetwork = (async (url: unknown) => { throw new Error(`no network in this file: ${String(url)}`) }) as typeof fetch

before(() => { globalThis.fetch = refuseNetwork })

/** Answers every upload with `answer` instead of the network, and records its events. Anything else goes to `others`. */
function stubIngest(t: TestContext, answer: () => Promise<Response>, others = refuseNetwork): UploadedEvent[][] {
  const uploads: UploadedEvent[][] = []
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) !== INGEST_URL) return others(url, init)
    uploads.push(JSON.parse(String(init?.body)) as UploadedEvent[])
    return answer()
  })
  return uploads
}

/** A test daemon boots with telemetry off; from here to its stop() it is on, at `level`. */
function turnTelemetryOn(d: TestDaemon, level: 'off' | 'full'): void {
  d.deps.store.update((c) => { c.telemetry.level = level })
  delete process.env[TELEMETRY_ENV]
}

function queueEvent(d: TestDaemon): void {
  assert.ok(enqueue(d.dataDir, QUEUED_EVENT), 'the event is queued')
}

const accepted = async () => new Response(null, { status: 204 })

test('a shutdown uploads what the session queued', async (t) => {
  const uploads = stubIngest(t, accepted)
  const d = await bootTestDaemon()
  try {
    queueEvent(d)
    turnTelemetryOn(d, 'full')
    await d.close()
    assert.deepEqual(uploads, [[QUEUED_EVENT]])
    assert.equal(readQueue(d.dataDir).length, 0)
  } finally {
    await d.stop()
  }
})

test('a restart uploads nothing, its boot upload included, and leaves the queue to its replacement', async (t) => {
  const uploads = stubIngest(t, accepted)
  const d = await bootTestDaemon()
  try {
    queueEvent(d)
    turnTelemetryOn(d, 'full')
    await d.close({ forRestart: true })
    await new Promise((resolve) => setTimeout(resolve, BOOT_FLUSH_DELAY_MS + 200)) // past when it would have run
    assert.deepEqual(uploads, [])
    assert.equal(readQueue(d.dataDir).length, 1)
  } finally {
    await d.stop()
  }
})

test('a shutdown uploads nothing once consent is off', async (t) => {
  const uploads = stubIngest(t, accepted)
  const d = await bootTestDaemon()
  try {
    queueEvent(d)
    turnTelemetryOn(d, 'off')
    await d.close()
    assert.deepEqual(uploads, [])
  } finally {
    await d.stop()
  }
})

test('a shutdown does not wait for an ingest endpoint that never answers', async (t) => {
  const uploads = stubIngest(t, () => new Promise<Response>(() => { /* never */ }))
  const d = await bootTestDaemon()
  try {
    queueEvent(d)
    turnTelemetryOn(d, 'full')
    const startedAt = performance.now()
    await d.close()
    assert.equal(uploads.length, 1)
    assert.ok(performance.now() - startedAt < 5_000, 'the teardown gave the upload up')
  } finally {
    await d.stop()
  }
})

const SDK_LOAD: StartOpts = {
  engine: {
    id: 'sdk', name: 'TurboLLM SDK', binPath: '', kind: 'turbollm-sdk', version: 'in-app', baseUrl: 'http://sdk.invalid:1',
    capabilities: { kvTypes: [], flags: [] }, addedAt: '',
  },
  model: { key: 'A', name: 'A', quant: '', ctx: 4096, vision: false },
  modelPath: '/models/A.gguf',
  extraArgs: [],
}

test('a shutdown during a load uploads that the load was cancelled', async (t) => {
  const previousToken = process.env[SDK_TOKEN_ENV]
  process.env[SDK_TOKEN_ENV] = 'tok'
  t.after(() => {
    if (previousToken === undefined) delete process.env[SDK_TOKEN_ENV]
    else process.env[SDK_TOKEN_ENV] = previousToken
  })
  const sdk = fakeSdk({
    'POST /sdk/v1/load': [sdkAccepted],
    'GET /sdk/v1/status': [sdkStatus('loading')],
    'POST /sdk/v1/unload': [sdkStatus('idle')],
  })
  const uploads = stubIngest(t, accepted, sdk.fetch)
  const d = await bootTestDaemon()
  try {
    const load = d.deps.manager.load(SDK_LOAD)
    for (let waited = 0; d.deps.manager.status().state !== 'starting'; waited += 5) {
      assert.ok(waited < 5_000, 'the load starts')
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    turnTelemetryOn(d, 'full')
    await d.close()
    await load
    const loads = uploads.flat().filter((e) => e.event === 'model_load')
    assert.deepEqual(loads.map((e) => e.payload), [{ outcome: 'cancelled', trigger: 'manual' }])
  } finally {
    await d.stop()
  }
})
