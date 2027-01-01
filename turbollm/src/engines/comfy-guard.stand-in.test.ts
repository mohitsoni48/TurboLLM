// The guard over the stand-in engine (a real engine Manager driving a stand-in llama-server process): the methods of
// gpu-guard-split checks.md that need the engine's own pre-start, pre-spawn, outcome-report and slot paths.
// characterisation: flow:gpgs-paused-load-checks, flow:gpgs-report-once, flow:gpgs-reload-refused-by-render,
// flow:gpgs-cache-save-order and flow:gpgs-cache-restore-match pass on today's guard (GPGS-C-003.1, 003.2, 004.2,
// 004.3, 005.6, 006.1 to 006.6; GPGS-C-004.4 is retired, its race is GPGS-C-010.2). flow:gpgs-restore-failure-logged (GPGS-C-103.5) is engineering and fails on
// today's guard, whose failed restore warns without the model's name.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SAVE_CAP_MS, slotCacheKey } from './slot-cache'
import { PAUSED_TEXT } from './test/test-support/guard-doubles'
import { eventually, SlotStandIn } from './test/test-support/slot-stand-in'

const skip = process.platform === 'win32' ? 'the stand-in engine is a POSIX shell wrapper' : false

/** The engine's error text and state, as /status shows them. */
function engineError(standIn: SlotStandIn): { state: string; message: string | null } {
  const status = standIn.manager.status()
  return { state: status.state, message: status.err?.message ?? null }
}

test('GPGS-C-003.1 characterisation stand-in: a load checked after an acquire began, before its unload ended, is paused with the paused text and not reported', { skip }, async (t) => {
  const standIn = SlotStandIn.build(t)
  const m = await standIn.model('model-m')
  await standIn.load(m)
  assert.equal(standIn.manager.status().state, 'running')
  const reportsBefore = standIn.reports.length
  let finishUnload = () => {}
  const unloadHeld = new Promise<void>((resolve) => {
    finishUnload = resolve
  })
  // The engine stops, then the unload stays open until the test ends it (checks.md: the stop held).
  const stopAndWait = standIn.manager.stopAndWait.bind(standIn.manager)
  t.mock.method(standIn.manager, 'stopAndWait', async (options?: Parameters<typeof stopAndWait>[0]) => {
    await stopAndWait(options)
    await unloadHeld
  })
  const acquiring = standIn.guard.acquire('gateNode')
  await eventually(() => standIn.manager.status().state === 'stopped', 'M force-stopped')
  const spawnsBefore = standIn.spawns().length
  const p = await standIn.model('model-p')
  await assert.rejects(standIn.load(p), { message: PAUSED_TEXT })
  assert.deepEqual(engineError(standIn), { state: 'error', message: PAUSED_TEXT })
  assert.equal(standIn.reports.length, reportsBefore, 'no failed-load report')
  assert.equal(standIn.spawns().length, spawnsBefore, 'no engine process spawned')
  finishUnload()
  await acquiring
})

test('GPGS-C-003.2 characterisation stand-in: a load past its pre-start check that meets a claim at its pre-spawn check is paused the same way', { skip }, async (t) => {
  const standIn = SlotStandIn.build(t)
  const q = await standIn.model('model-q')
  let passChecks = () => {}
  const between = new Promise<void>((resolve) => {
    passChecks = resolve
  })
  const loadQ = standIn.load(q, {
    beforeStart: async () => {
      await standIn.guard.freeComfyUIBeforeLoad()
      await between
    },
    beforeSpawn: () => standIn.guard.refuseLoadWhileHeld(),
  })
  await new Promise<void>((resolve) => setTimeout(resolve, 50))
  await standIn.guard.acquire('queue')
  passChecks()
  await assert.rejects(loadQ, { message: PAUSED_TEXT })
  assert.deepEqual(engineError(standIn), { state: 'error', message: PAUSED_TEXT })
  assert.equal(standIn.reports.length, 0)
  assert.equal(standIn.spawns().length, 0)

  const idle = SlotStandIn.build(t)
  const n = await idle.model('model-n')
  await idle.load(n, { beforeSpawn: () => idle.guard.refuseLoadWhileHeld() })
  assert.deepEqual(idle.reports, [{ model: 'model-n', loaded: true }], 'with nothing claiming the same load runs and reports loaded')
})

test('GPGS-C-004.2 GPGS-C-004.3 characterisation stand-in: a starting load is force-stopped, reports nothing, and its reload reports exactly once', { skip }, async (t) => {
  const standIn = SlotStandIn.build(t)
  const m = await standIn.model('model-m')
  standIn.control({ holdReadiness: true })
  const loading = standIn.load(m)
  await eventually(() => standIn.manager.status().state === 'starting' && standIn.spawns().length === 1, 'M spawned and starting')
  const forced = t.mock.method(standIn.manager, 'stopAndWait')
  await standIn.guard.acquire('gateNode')
  await loading
  assert.equal(forced.mock.calls.filter((call) => (call.arguments[0] as { force?: boolean } | undefined)?.force).length, 1, 'one force stop')
  assert.equal(standIn.reports.length, 0, 'the stopped load reports nothing')
  assert.equal(standIn.guard.snapshot().suspendedModelKey, m.model.key)
  const reload = standIn.guard.release('gateNode')
  await eventually(() => standIn.spawns().length === 2, 'the reload spawned')
  standIn.control({})
  await reload
  assert.deepEqual(standIn.reports, [{ model: 'model-m', loaded: true }], 'its reload reports exactly once')

  await standIn.guard.acquire('gateNode')
  await standIn.guard.release('gateNode')
  assert.deepEqual(standIn.reports, [{ model: 'model-m', loaded: true }], 'a model that was running is not reported again')
})

test('GPGS-C-004.2 characterisation stand-in: a primary still stopping for a swap is force-stopped by the acquire', { skip }, async (t) => {
  const standIn = SlotStandIn.build(t)
  const m = await standIn.model('model-m')
  await standIn.load(m)
  standIn.control({ slowStopMs: 8_000 })
  const n = await standIn.model('model-n')
  const swap = standIn.load(n).catch(() => undefined)
  await eventually(() => standIn.manager.status().state === 'stopping', 'M stopping for the swap')
  const forced = t.mock.method(standIn.manager, 'stopAndWait')
  const started = performance.now()
  await standIn.guard.acquire('queue')
  assert.equal(forced.mock.calls.filter((call) => (call.arguments[0] as { force?: boolean } | undefined)?.force).length, 1)
  assert.ok(performance.now() - started < 5_000, 'killed, not waited out')
  await swap
  assert.notEqual(standIn.manager.status().state, 'running', 'nothing runs under the render')
  assert.deepEqual(standIn.spawns().map((spawn) => spawn.model), ['model-m'], 'model N never spawned')
})

test('GPGS-C-005.6 GPGS-C-006.6 characterisation stand-in: an acquire before the reload spawns refuses it; M and its saved cache are the next release\'s', { skip }, async (t) => {
  const standIn = SlotStandIn.build(t, { cachePersist: true })
  const m = await standIn.model('model-m')
  await standIn.load(m)
  await standIn.guard.acquire('gateNode')
  assert.deepEqual(standIn.slotRequests().map((r) => r.action), ['save'])
  const releaseSpawn = standIn.holdSpawns()
  const reload = standIn.guard.release('gateNode')
  await new Promise<void>((resolve) => setTimeout(resolve, 100))
  await standIn.guard.acquire('queue')
  releaseSpawn()
  await reload
  assert.equal(standIn.spawns().length, 1, 'no engine process spawned under the render')
  assert.deepEqual({ suspended: standIn.guard.snapshot().suspendedModelKey, held: standIn.guard.isBlocked() }, { suspended: m.model.key, held: true })
  assert.deepEqual(standIn.slotRequests().map((r) => r.action), ['save'], 'no restore yet')
  await standIn.guard.release('queue')
  await eventually(() => standIn.slotRequests().length === 2, 'the restore at the next release')
  assert.deepEqual(standIn.spawns().map((spawn) => spawn.model), ['model-m', 'model-m'])
  assert.deepEqual(standIn.slotRequests().map((r) => [r.action, r.filename]), [['save', slotCacheKey(m)], ['restore', slotCacheKey(m)]])
})

for (const save of ['ok', 'fail', 'silent'] as const) {
  test(`GPGS-C-006.1 GPGS-C-006.2 characterisation stand-in: the save is asked before the stop, the stop follows (save answer ${save}), and only a saved cache is restored`, { skip }, async (t) => {
    const standIn = SlotStandIn.build(t, { cachePersist: true })
    const m = await standIn.model('model-m')
    await standIn.load(m)
    standIn.control({ save })
    const savesAtStop: number[] = []
    let stopAt = 0
    const stopAndWait = standIn.manager.stopAndWait.bind(standIn.manager)
    t.mock.method(standIn.manager, 'stopAndWait', async (options?: Parameters<typeof stopAndWait>[0]) => {
      savesAtStop.push(standIn.slotRequests().filter((r) => r.action === 'save').length)
      stopAt = performance.now()
      return stopAndWait(options)
    })
    const began = performance.now()
    await standIn.guard.acquire('gateNode')
    assert.deepEqual(savesAtStop, [1], 'the save request precedes the force stop')
    assert.ok(stopAt - began <= SAVE_CAP_MS + 1_000, `the stop followed within the save cap (${Math.round(stopAt - began)} ms)`)
    standIn.control({})
    await standIn.guard.release('gateNode')
    await new Promise<void>((resolve) => setTimeout(resolve, 300))
    const restores = standIn.slotRequests().filter((r) => r.action === 'restore')
    assert.equal(restores.length, save === 'ok' ? 1 : 0)
  })
}

test('GPGS-C-006.5 GPGS-C-006.4 characterisation stand-in: with the opt-in off no save and no restore; with it on the restore names the file saved from M', { skip }, async (t) => {
  const off = SlotStandIn.build(t)
  const m = await off.model('model-m')
  await off.load(m)
  await off.guard.acquire('gateNode')
  await off.guard.release('gateNode')
  await new Promise<void>((resolve) => setTimeout(resolve, 300))
  assert.deepEqual(off.slotRequests(), [])

  const on = SlotStandIn.build(t, { cachePersist: true })
  const m2 = await on.model('model-m')
  await on.load(m2)
  await on.guard.acquire('gateNode')
  await on.guard.release('gateNode')
  await eventually(() => on.slotRequests().length === 2, 'save and restore')
  assert.deepEqual(on.slotRequests().map((r) => [r.action, r.model, r.filename]), [['save', 'model-m', slotCacheKey(m2)], ['restore', 'model-m', slotCacheKey(m2)]])
})

for (const restore of ['fail', 'drop'] as const) {
  test(`GPGS-C-103.5 stand-in: a restore that fails (${restore === 'fail' ? 'failure status' : 'dropped connection'}) logs one warning naming the model and the release resolves`, { skip }, async (t) => {
    const standIn = SlotStandIn.build(t, { cachePersist: true })
    const m = await standIn.model('model-m')
    await standIn.load(m)
    await standIn.guard.acquire('gateNode')
    standIn.control({ restore })
    const warnings: string[] = []
    t.mock.method(console, 'warn', (...args: unknown[]) => warnings.push(args.map(String).join(' ')))
    await assert.doesNotReject(standIn.guard.release('gateNode'))
    await eventually(() => standIn.slotRequests().some((r) => r.action === 'restore'), 'the restore was asked')
    await new Promise<void>((resolve) => setTimeout(resolve, 300))
    assert.equal(warnings.filter((line) => line.includes('model-m')).length, 1, `warnings naming the model: ${warnings.join(' | ')}`)
    assert.equal(standIn.guard.isBlocked(), false)
  })
}

test('GPGS-C-103.5 stand-in: a successful restore logs no warning naming the model', { skip }, async (t) => {
  const standIn = SlotStandIn.build(t, { cachePersist: true })
  const m = await standIn.model('model-m')
  await standIn.load(m)
  await standIn.guard.acquire('gateNode')
  const warnings: string[] = []
  t.mock.method(console, 'warn', (...args: unknown[]) => warnings.push(args.map(String).join(' ')))
  await standIn.guard.release('gateNode')
  await eventually(() => standIn.slotRequests().some((r) => r.action === 'restore'), 'the restore was asked')
  await new Promise<void>((resolve) => setTimeout(resolve, 300))
  assert.deepEqual(warnings.filter((line) => line.includes('model-m')), [])
})
