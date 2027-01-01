// characterisation: today's ComfyUI GPU guard as its callers observe it (gpu-guard-split GPGS-C-001 to GPGS-C-009).
// Written before any code moves; every test here passes against the unchanged guard and then, with the same
// assertions, against the split one. Only the rig's builder (engines/test/test-support/comfy-guard-builder.ts) knows
// which guard it built. Methods: flow:gpgs-replay-guard-vectors and the flows of checks.md listed per test. A vector
// case runs here when its `input.build` is absent (both builds) or names the build the builder makes; the split-only
// cases (`build: split`, GPGS-C-010) are replayed by comfy-guard.reload-outcome.test.ts.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { builtGuard, type GuardCase, GuardRig, loadVectors, MODEL_M, replayGuardCase, rigInput, runsOn, vectorOpts } from './test/test-support/guard-rig'
import { settle } from './test/test-support/manual-clock'

const BUILD = builtGuard()
const CHARACTERISATION_CASES = loadVectors<GuardCase>('gpgs_guard').filter((guardCase) => guardCase.input.build !== 'split' && runsOn(guardCase, BUILD))

/** The restore skip lines error surfacing added after these vectors were written (ERRS-C-001.4: the moved engine's
 *  reload runs another cache key, reported as a different model). Every other case writes none. */
const RESTORE_SKIPS_BY_CASE: Record<string, string[]> = { 'gg-054': ['a different model is running'] }

/** The criterion IDs a vector case's note names. */
function criteriaOf(guardCase: GuardCase): string {
  return (guardCase.note.match(/GPGS-C-\d{3}\.\d+|MGEN-C-\d{3}\.\d+/g) ?? ['Values']).join(' ')
}

for (const guardCase of CHARACTERISATION_CASES) {
  test(`${criteriaOf(guardCase)} characterisation vector ${guardCase.id}: ${guardCase.note}`, async (t) => {
    const rig = await replayGuardCase(t, guardCase)
    assert.deepEqual(rig.effects, guardCase.expect.effects, `${guardCase.id}: effects in order`)
    assert.deepEqual(rig.reads, guardCase.expect.reads, `${guardCase.id}: reads`)
    assert.deepEqual(rig.restoreSkips, RESTORE_SKIPS_BY_CASE[guardCase.id] ?? [], `${guardCase.id}: restore skip lines (ERRS-C-001)`)
  })
}

test('GPGS-C-001.1 GPGS-C-001.2 GPGS-C-001.8 characterisation: acquires resolve only after the one force stop, a later acquire at once', async (t) => {
  const rig = await GuardRig.build(t, rigInput())
  const stop = rig.engine.holdNextStop()
  const resolved: string[] = []
  const first = rig.acquire('gateNode').then(() => resolved.push('first'))
  await settle()
  assert.deepEqual({ held: rig.guard.isBlocked(), claimed: rig.guard.gpuClaimed(), forceStops: rig.engine.forceStops }, { held: false, claimed: true, forceStops: 1 })
  const second = rig.acquire('queue').then(() => resolved.push('second'))
  const third = rig.acquire('gateNode').then(() => resolved.push('third'))
  await settle()
  assert.deepEqual(resolved, [], 'no acquire resolves while the stop is held')
  assert.equal(rig.engine.forceStops, 1)
  stop.release()
  await Promise.all([first, second, third])
  const status = rig.guard.snapshot()
  assert.deepEqual({ held: status.held, blocked: status.blocked, holders: status.holders }, { held: true, blocked: true, holders: ['gateNode', 'queue'] })
  let isFourthResolved = false
  void rig.acquire('queue').then(() => {
    isFourthResolved = true
  })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(isFourthResolved, true, 'an acquire while held resolves within one turn')
  assert.equal(rig.engine.forceStops, 1, 'no second stop')
  assert.equal(rig.clock.pendingTimers().length, 2, 'one lease per holder and no other timer')
})

test('GPGS-C-001.3 GPGS-C-001.4 characterisation: one release keeps the hold; the last reports not held at once, then starts M with its options', async (t) => {
  const rig = await GuardRig.build(t, rigInput({ engine: { state: 'running', opts: vectorOpts('model-m', { options: '-c 12288 --flash-attn on' }) } }))
  const loaded = rig.engine.current
  await rig.acquire('gateNode')
  await rig.acquire('queue')
  await rig.guard.release('gateNode')
  await settle()
  assert.deepEqual({ held: rig.guard.isBlocked(), starts: rig.engine.starts.length, holders: rig.guard.holderList() }, { held: true, starts: 0, holders: ['queue'] })
  const settleStart = { release: () => {} }
  rig.engine.nextStart({ settleGate: new Promise<void>((resolve) => { settleStart.release = resolve }) })
  const last = rig.guard.release('queue')
  assert.deepEqual({ held: rig.guard.snapshot().held, blocked: rig.guard.isBlocked() }, { held: false, blocked: false }, 'not held in the same turn as the call')
  await settle()
  assert.equal(rig.engine.starts.length, 1)
  assert.equal(rig.engine.starts[0].opts.model.key, 'model-m')
  assert.deepEqual(rig.engine.starts[0].opts.extraArgs, loaded?.extraArgs)
  assert.equal(rig.engine.starts[0].opts.modelPath, loaded?.modelPath)
  settleStart.release()
  await last
})

test('GPGS-C-002.1 GPGS-C-002.2 GPGS-C-002.4 GPGS-C-002.5 characterisation: lease timing on the manual clock', async (t) => {
  const rig = await GuardRig.build(t, { ...rigInput(), lease: { minutes: 30 } })
  const leaseWarnings = (holder: string) => rig.warnings(`no ${holder} signal before lease expiry`).length
  await rig.acquire('gateNode')
  await rig.clock.advance(1_799_999, settle)
  assert.deepEqual({ holders: rig.guard.holderList(), warnings: rig.warnings().length, starts: rig.engine.starts.length }, { holders: ['gateNode'], warnings: 0, starts: 0 })
  await rig.clock.advance(1, settle)
  assert.deepEqual({ holders: rig.guard.holderList(), warnings: leaseWarnings('gateNode'), starts: rig.engine.starts.length }, { holders: [], warnings: 1, starts: 1 })

  await rig.acquire('queue')
  await rig.clock.advance(1_200_000, settle)
  rig.guard.renew('queue')
  await rig.clock.advance(1_799_999, settle)
  assert.deepEqual({ holders: rig.guard.holderList(), warnings: leaseWarnings('queue') }, { holders: ['queue'], warnings: 0 })
  await rig.clock.advance(1, settle)
  assert.deepEqual({ holders: rig.guard.holderList(), warnings: leaseWarnings('queue') }, { holders: [], warnings: 1 })

  rig.guard.renew('gateNode')
  assert.deepEqual({ holders: rig.guard.holderList(), pendingTimers: rig.clock.pendingTimers().length }, { holders: [], pendingTimers: 0 })

  await rig.acquire('gateNode')
  await rig.clock.advance(600_000, settle)
  await rig.acquire('queue')
  await rig.clock.advance(1_200_000, settle)
  assert.deepEqual(
    { holders: rig.guard.holderList(), held: rig.guard.isBlocked(), gateWarnings: leaseWarnings('gateNode'), pendingTimers: rig.clock.pendingTimers().length },
    { holders: ['queue'], held: true, gateWarnings: 2, pendingTimers: 1 },
  )
})

test('GPGS-C-002.6 GPGS-C-005.9 characterisation: a stopped guard fires no lease, and a reload waiting to spawn spawns nothing', async (t) => {
  const rig = await GuardRig.build(t, rigInput())
  await rig.acquire('gateNode')
  rig.guard.stop()
  assert.equal(rig.clock.pendingTimers().length, 0)
  await rig.clock.advance(3_600_000, settle)
  assert.deepEqual({ starts: rig.engine.starts.length, warnings: rig.warnings().length, holders: rig.guard.holderList() }, { starts: 0, warnings: 0, holders: ['gateNode'] })

  const second = await GuardRig.build(t, rigInput())
  await second.acquire('gateNode')
  let releaseSpawn = () => {}
  const spawnHeld = new Promise<void>((resolve) => { releaseSpawn = resolve })
  second.engine.nextStart({ atSpawnPoint: () => spawnHeld })
  const reload = second.guard.release('gateNode')
  await settle()
  second.guard.stop()
  releaseSpawn()
  await assert.doesNotReject(reload)
  assert.equal(second.engine.starts.length, 0, 'nothing spawned')
  assert.equal(second.warnings('the daemon is stopping').length, 1)
})

test('GPGS-C-003.3 GPGS-C-003.4 characterisation: a deferred load is refused while nothing claims, recorded once an acquire began', async (t) => {
  const rig = await GuardRig.build(t, rigInput())
  const deferred = rig.startOpts(vectorOpts('model-d'))
  assert.equal(rig.guard.deferLoad(deferred), false)
  assert.deepEqual({ deferred: rig.guard.deferredLoad(), starts: rig.engine.starts.length }, { deferred: null, starts: 0 })
  rig.fire(rig.acquire('queue', { unload: 'held' }))
  await settle()
  assert.equal(rig.guard.deferLoad(deferred), true)
  assert.equal(rig.guard.deferredLoad()?.model.key, 'model-d')
  assert.equal(rig.engine.starts.length, 0)
  assert.equal(rig.effects.filter((effect) => effect.startsWith('load')).length, 0)
  rig.poolSlots.finishHeld()
})

test('GPGS-C-003.5 GPGS-C-003.6 GPGS-C-003.7 characterisation: the wait for a free GPU', async (t) => {
  const rig = await GuardRig.build(t, rigInput())
  const listenersBefore = rig.changeListeners()
  let isIdleResolved = false
  void rig.guard.whenFree().then(() => { isIdleResolved = true })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(isIdleResolved, true, 'resolves at once with nothing claiming')

  await rig.acquire('gateNode')
  await rig.acquire('queue')
  let isWaitingResolved = false
  void rig.guard.whenFree().then(() => { isWaitingResolved = true })
  const abort = new AbortController()
  let isAbortedResolved = false
  void rig.guard.whenFree(abort.signal).then(() => { isAbortedResolved = true })
  assert.equal(rig.changeListeners(), listenersBefore + 2)
  abort.abort()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(isAbortedResolved, true)
  assert.equal(rig.changeListeners(), listenersBefore + 1, 'the aborted wait removed its listener')

  let releaseStart = () => {}
  rig.engine.nextStart({ settleGate: new Promise<void>((resolve) => { releaseStart = resolve }) })
  await rig.guard.release('gateNode')
  await settle()
  assert.equal(isWaitingResolved, false, 'still a holder')
  rig.fire(rig.guard.release('queue'))
  await settle()
  assert.equal(isWaitingResolved, false, 'the reload has not settled')
  assert.equal(rig.guard.modelKeyReloading(), 'model-m')
  releaseStart()
  await settle()
  assert.equal(isWaitingResolved, true)
  assert.equal(rig.changeListeners(), listenersBefore, 'no listener of a wait remains')
})

test('GPGS-C-003.8 GPGS-C-003.9 characterisation: change notices and status invalidations', async (t) => {
  const rig = await GuardRig.build(t, rigInput())
  const stop = rig.engine.holdNextStop()
  const unsubscribedNotices: number[] = []
  const off = rig.guard.onChange(() => unsubscribedNotices.push(1))
  off()
  const from = () => rig.notices.length
  let mark = from()
  rig.fire(rig.acquire('gateNode'))
  await settle()
  assert.ok(rig.notices.slice(mark).some((notice) => notice.holders.includes('gateNode')), 'told when the holder is added')
  assert.equal(rig.statusInvalidations, 0, 'nothing held yet, nothing announced')
  mark = from()
  stop.release()
  await settle()
  assert.ok(rig.notices.slice(mark).some((notice) => notice.held), 'told when the hold starts')
  assert.equal(rig.statusInvalidations, 1, 'the hold starting announces one invalidation')
  await rig.acquire('queue')
  assert.equal(rig.statusInvalidations, 1, 'a step that does not change the held state announces none')
  mark = from()
  await rig.guard.release('gateNode')
  assert.ok(rig.notices.slice(mark).some((notice) => notice.holders.length === 1 && notice.holders[0] === 'queue'), 'told when a holder is removed')
  let releaseStart = () => {}
  rig.engine.nextStart({ settleGate: new Promise<void>((resolve) => { releaseStart = resolve }) })
  mark = from()
  rig.fire(rig.guard.release('queue'))
  await settle()
  assert.ok(rig.notices.slice(mark).some((notice) => notice.reloadKey === 'model-m'), 'told when the reload starts')
  assert.equal(rig.statusInvalidations, 2, 'the last release announces one invalidation')
  mark = from()
  releaseStart()
  await settle()
  assert.ok(rig.notices.slice(mark).some((notice) => notice.reloadKey === null), 'told when the reload settles')
  assert.deepEqual(unsubscribedNotices, [], 'an unsubscribed listener is told nothing')
})

// flow:gpgs-reload-engine-checks. The engine no longer selected is GPGS-C-010.5 and GPGS-C-010.6 (split only); how
// the split reports a removed engine is GPGS-C-010.7. What both builds share is asserted here.
test('GPGS-C-005.4 GPGS-C-005.5 characterisation: an engine moved to an existing binary reloads there; a removed engine is not started and its text names it', async (t) => {
  const moved = await GuardRig.build(t, rigInput())
  await moved.acquire('gateNode')
  moved.registry.register('e1', '/engines/e1-b2/llama-server', true)
  await moved.guard.release('gateNode')
  await settle()
  assert.deepEqual(moved.engine.starts.map((start) => [start.opts.model.key, moved.registry.display(start.opts.engine.binPath)]), [['model-m', '/engines/e1-b2/llama-server']])

  const removed = await GuardRig.build(t, rigInput())
  await removed.acquire('gateNode')
  removed.registry.remove('e1')
  await removed.guard.release('gateNode')
  await settle()
  assert.equal(removed.engine.starts.length, 0, 'not started')
  assert.notEqual(removed.engine.state, 'running', 'the model stays unloaded')
  const goneText = 'llama.cpp was updated or removed while ComfyUI was rendering, so the model was not loaded again. Load it from Models.'
  assert.equal(removed.logs.filter((line) => line.text.includes(goneText)).length, 1, 'one line carries the engine gone text with the engine name')
})

test('GPGS-C-005.7 characterisation: the reload starts inside the swap lock, and a gateway load of M waits and finds it running', async (t) => {
  const rig = await GuardRig.build(t, rigInput())
  await rig.acquire('gateNode')
  let releaseStart = () => {}
  rig.engine.nextStart({ settleGate: new Promise<void>((resolve) => { releaseStart = resolve }) })
  rig.fire(rig.guard.release('gateNode'))
  await settle()
  assert.deepEqual(rig.swapLock.order, ['enter guard'], 'the reload holds the lock')
  assert.equal(rig.engine.starts.length, 1, 'its start runs inside it')
  let sawRunning: string | null = null
  const gateway = rig.swapLock.runAs('gateway', async () => {
    sawRunning = rig.engine.state === 'running' ? (rig.engine.current?.model.key ?? null) : null
  })
  await settle()
  assert.deepEqual(rig.swapLock.order, ['enter guard'], 'the gateway load waits')
  releaseStart()
  await gateway
  assert.equal(sawRunning, 'model-m')
  assert.equal(rig.engine.starts.length, 1, 'no second copy')
  assert.deepEqual(rig.swapLock.order, ['enter guard', 'exit guard', 'enter gateway', 'exit gateway'])
})

test('GPGS-C-005.8 characterisation: the reloaded notice names the model and engine only when that model runs', async (t) => {
  const rig = await GuardRig.build(t, rigInput())
  await rig.acquire('gateNode')
  await rig.guard.release('gateNode')
  await settle()
  assert.deepEqual(rig.reloadedNotices, [{ modelKey: 'model-m', engineId: 'e1' }])
  await rig.acquire('gateNode')
  rig.engine.nextStart({ runningInstead: rig.startOpts(vectorOpts('model-n')) })
  await rig.guard.release('gateNode')
  await settle()
  assert.equal(rig.reloadedNotices.length, 1, 'another model running after the start: no notice')
})

test('GPGS-C-005.10 characterisation: a rejected reload start is one warning and the release still resolves', async (t) => {
  const rig = await GuardRig.build(t, rigInput())
  await rig.acquire('gateNode')
  rig.engine.nextStart({ rejectWith: 'spawn failed: no free port' })
  await assert.doesNotReject(rig.guard.release('gateNode'))
  assert.equal(rig.warnings('spawn failed: no free port').length, 1)
  assert.deepEqual({ held: rig.guard.isBlocked(), claimed: rig.guard.gpuClaimed() }, { held: false, claimed: false })
})

test('GPGS-C-005.12 GPGS-C-005.13 characterisation: the reload key from the release until the start settles', async (t) => {
  const rig = await GuardRig.build(t, rigInput())
  assert.equal(rig.guard.modelKeyReloading(), null)
  await rig.acquire('gateNode')
  assert.equal(rig.guard.modelKeyReloading(), null)
  assert.equal(rig.guard.modelKeyLoadedOnRelease(), 'model-m')
  let releaseStart = () => {}
  rig.engine.nextStart({ settleGate: new Promise<void>((resolve) => { releaseStart = resolve }) })
  rig.fire(rig.guard.release('gateNode'))
  await settle()
  assert.equal(rig.guard.modelKeyReloading(), 'model-m')
  assert.equal(rig.guard.modelKeyLoadedOnRelease(), null, 'nothing claims the GPU any more')
  releaseStart()
  await settle()
  assert.equal(rig.guard.modelKeyReloading(), null)
})

test('GPGS-C-008.4 characterisation: a release during the unload resolves while the stop is still held', async (t) => {
  const rig = await GuardRig.build(t, rigInput())
  const stop = rig.engine.holdNextStop()
  rig.fire(rig.acquire('gateNode'))
  await settle()
  let isReleaseResolved = false
  void rig.guard.release('gateNode').then(() => { isReleaseResolved = true })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(isReleaseResolved, true)
  stop.release()
  await settle()
})

test('GPGS-C-009.1 characterisation: the status has exactly the fields of today', async (t) => {
  const rig = await GuardRig.build(t, rigInput())
  assert.deepEqual(Object.keys(rig.guard.snapshot()).sort(), ['blocked', 'enabled', 'held', 'holders', 'installed', 'lastSignalAgoMs', 'suspendedModelKey'])
  await rig.acquire('gateNode')
  assert.deepEqual(Object.keys(rig.guard.snapshot()).sort(), ['blocked', 'enabled', 'held', 'holders', 'installed', 'lastSignalAgoMs', 'suspendedModelKey'])
})

test('GPGS-C-004.1 GPGS-C-004.5 characterisation: auto-tune cancelled once, pool slots stopped on every first acquire', async (t) => {
  const rig = await GuardRig.build(t, { ...rigInput(), auto_tune: true })
  await rig.acquire('gateNode')
  await rig.acquire('queue')
  assert.deepEqual({ cancels: rig.autoTune.cancels, poolStops: rig.poolSlots.calls, suspended: rig.guard.snapshot().suspendedModelKey }, { cancels: 1, poolStops: 1, suspended: null })
  await rig.guard.release('gateNode')
  await rig.guard.release('queue')
  await rig.acquire('queue')
  assert.equal(rig.poolSlots.calls, 2)
  assert.equal(MODEL_M.model, 'model-m')
})
