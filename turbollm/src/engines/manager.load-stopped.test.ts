// A load that ends because something stopped it is told apart from one that failed (Manager.onLoadSettled's `stopped`):
// both leave the engine not running, and a crash can leave no error behind, so the null error says nothing. On the
// attached SDK engine with an injected fetch: no process and no socket, on any OS. The manager's own poll of a starting
// load (loadTiming.sleep) is the test's to hold, so what happens between a load's end and its report is not a race.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { afterEach, beforeEach, test, type TestContext } from 'node:test'
import { ConfigStore } from '../config/config'
import { fakeSdk, sdkAccepted, sdkStatus, type SdkReply } from '../test-support/fake-sdk'
import { tmpDir } from '../test-support/tmp'
import { loadTiming, Manager, type StartOpts } from './manager'

const TOKEN_ENV = 'TURBOLLM_ANDROID_SDK_TOKEN'
const STATE_DEADLINE_MS = 5_000

const nextTurn = () => new Promise<void>((resolve) => { setImmediate(resolve) })

const real = { ...loadTiming }
let pollMayGoOn: Promise<void>
beforeEach(() => {
  pollMayGoOn = Promise.resolve()
  loadTiming.sleep = async () => { await pollMayGoOn; await nextTurn() }
})
afterEach(() => Object.assign(loadTiming, real))

/** Holds the manager's poll of a starting load, and with it the load's report, until the returned function is called. */
function holdReports(): () => void {
  let release: () => void = () => {}
  pollMayGoOn = new Promise((resolve) => { release = resolve })
  return release
}

function sdkLoad(key: string): StartOpts {
  return {
    engine: {
      id: 'sdk', name: 'TurboLLM SDK', binPath: '', kind: 'turbollm-sdk', version: 'in-app', baseUrl: 'http://sdk.invalid:1',
      capabilities: { kvTypes: [], flags: [] }, addedAt: '',
    },
    model: { key, name: key, quant: '', ctx: 4096, vision: false },
    modelPath: `/models/${key}.gguf`,
    extraArgs: [],
  }
}

/** A Manager whose engine answers each status poll from `statuses`, and what it reported of each load. */
function reportingManager(t: TestContext, statuses: SdkReply[]) {
  const previous = process.env[TOKEN_ENV]
  process.env[TOKEN_ENV] = 'tok'
  t.after(() => {
    if (previous === undefined) delete process.env[TOKEN_ENV]
    else process.env[TOKEN_ENV] = previous
  })
  const sdk = fakeSdk({
    'POST /sdk/v1/load': [sdkAccepted],
    'GET /sdk/v1/status': statuses,
    'POST /sdk/v1/unload': [sdkStatus('idle')],
  })
  const manager = new Manager(ConfigStore.load(join(tmpDir('tllm-load-stopped-'), 'config.json')), { fetch: sdk.fetch })
  const reports: { key: string; ok: boolean; stopped: boolean }[] = []
  manager.onLoadSettled = (ok, _err, opts, stopped) => reports.push({ key: opts.model.key, ok, stopped })
  return { manager, reports }
}

async function untilState(manager: Manager, state: string): Promise<void> {
  const deadline = Date.now() + STATE_DEADLINE_MS
  while (manager.status().state !== state) {
    if (Date.now() > deadline) throw new Error(`the engine is ${manager.status().state}, not ${state}, after ${STATE_DEADLINE_MS} ms`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

for (const [call, stop] of [
  ['stop()', (m: Manager) => m.stop()],
  ['stopAndWait()', (m: Manager) => void m.stopAndWait()],
  ['stopAndWait({ force: true })', (m: Manager) => void m.stopAndWait({ force: true })],
  ['shutdown()', (m: Manager) => void m.shutdown()],
] as const) {
  test(`${call} while a load starts: the load is reported as stopped`, async (t) => {
    const { manager, reports } = reportingManager(t, [sdkStatus('loading')])
    const load = manager.load(sdkLoad('A'))
    await untilState(manager, 'starting')
    stop(manager)
    await load
    assert.deepEqual(reports, [{ key: 'A', ok: false, stopped: true }])
  })
}

test('a load whose engine fails is reported as failed, not stopped', async (t) => {
  const { manager, reports } = reportingManager(t, [sdkStatus('error')])
  await manager.load(sdkLoad('A'))
  assert.deepEqual(reports, [{ key: 'A', ok: false, stopped: false }])
})

test('a failed load stays failed when stop() clears its error before it is reported', async (t) => {
  const { manager, reports } = reportingManager(t, [sdkStatus('error')])
  const releaseReports = holdReports()
  const load = manager.load(sdkLoad('A'))
  await untilState(manager, 'error')
  manager.stop()
  assert.equal(manager.status().state, 'stopped')
  releaseReports()
  await load
  assert.deepEqual(reports, [{ key: 'A', ok: false, stopped: false }])
})

test('a load that replaces a running model and fails is failed: the stop was the old model\'s', async (t) => {
  const ready = sdkStatus('ready', { model: { contextSize: 4096 } })
  const { manager, reports } = reportingManager(t, [ready, sdkStatus('error')])
  await manager.load(sdkLoad('A'))
  await manager.load(sdkLoad('B'))
  assert.deepEqual(reports, [
    { key: 'A', ok: true, stopped: false },
    { key: 'B', ok: false, stopped: false },
  ])
})

test('stoppedLoadReported() waits for the report of a load that shutdown() cut short', async (t) => {
  const { manager, reports } = reportingManager(t, [sdkStatus('loading')])
  const releaseReports = holdReports()
  const load = manager.load(sdkLoad('A'))
  await untilState(manager, 'starting')
  void manager.shutdown()
  let reported = false
  const waited = manager.stoppedLoadReported().then(() => { reported = true })
  await nextTurn()
  assert.equal(reported, false, 'the load has not reported yet')
  releaseReports()
  await waited
  assert.deepEqual(reports, [{ key: 'A', ok: false, stopped: true }])
  await load
})

test('stoppedLoadReported() waits for nothing when no load runs, or for one that nothing stopped', async (t) => {
  const { manager, reports } = reportingManager(t, [sdkStatus('loading')])
  await manager.stoppedLoadReported()
  const load = manager.load(sdkLoad('A'))
  await untilState(manager, 'starting')
  await manager.stoppedLoadReported()
  assert.deepEqual(reports, [])
  manager.stop()
  await load
})
