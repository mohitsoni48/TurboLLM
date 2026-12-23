// flow:gpgs-booted-unload and flow:gpgs-booted-reload (gpu-guard-split GPGS-C-101.4, GPGS-C-101.5, GPGS-C-005.7):
// the guard as boot wires it, in a daemon booted by its real boot (the GPU rig of media generation: the stand-in
// llama-server, the real gateway, registry and auto-tune runner), driven through the gate node's acquire and release
// routes. These hold on today's guard, wired by setters; they hold the split's boot wiring to the same behaviour.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { eventually, GpuRig } from './media/test/test-support/gpu-rig'

const skip = process.platform === 'win32' ? 'the stand-in engine is a POSIX shell wrapper' : false

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test("GPGS-C-101.4 booted daemon: a render's unload cancels a running auto-tune and force-stops the gateway's pool slots and the primary", { skip }, async (t) => {
  const rig = await GpuRig.boot(t, {
    criterion: 'GPGS-C-101.4',
    gate: true,
    configure: (c) => {
      c.gateway.keepN = 2
      c.comfyui.gatePath = '/comfyui/custom_nodes/turbollm_gate'
    },
  })
  const { M, X } = rig.models
  const router = rig.daemon.deps.modelRouter
  assert.equal((await rig.modelRequest(M).result).ok, true)
  await rig.waitLoaded(M)
  assert.equal((await rig.modelRequest(X).result).ok, true)
  await eventually(() => router.poolEngineIds().size > 0, 'GPGS-C-101.4: model X runs in a pool slot beside M')
  await rig.waitStarts(2)
  const pids = rig.starts().map((start) => start.pid)

  const bench = rig.daemon.deps.bench
  t.mock.method(bench, 'isRunning', () => true)
  const cancelled = t.mock.method(bench, 'cancel', () => {})
  const acquired = await rig.gateAcquire()
  assert.equal(acquired.status, 200)
  assert.equal(cancelled.mock.callCount(), 1, 'the running auto-tune is cancelled')
  assert.deepEqual([...router.poolEngineIds()], [], 'no pool slot remains')
  assert.equal(rig.daemon.deps.manager.status().state, 'stopped', 'the primary is stopped')
  await eventually(() => pids.every((pid) => !isAlive(pid)), 'GPGS-C-101.4: no engine process of X or M remains')
})

test('GPGS-C-101.5 GPGS-C-005.7 booted daemon: the reload runs under the gateway swap lock, the gateway records it, and the registry is checked', { skip }, async (t) => {
  const rig = await GpuRig.boot(t, { criterion: 'GPGS-C-101.5', gate: true, configure: (c) => { c.comfyui.gatePath = '/comfyui/custom_nodes/turbollm_gate' } })
  const { M, X } = rig.models
  const router = rig.daemon.deps.modelRouter
  assert.equal((await rig.modelRequest(M).result).ok, true)
  await rig.waitLoaded(M)
  // The guard reaches the gateway only through the ports boot wires: the swap lock and the reload record.
  let inSwapLock = 0
  const withSwapLock = router.withSwapLock.bind(router)
  t.mock.method(router, 'withSwapLock', async <T>(fn: () => Promise<T>): Promise<T> =>
    withSwapLock(async () => {
      inSwapLock++
      try {
        return await fn()
      } finally {
        inSwapLock--
      }
    }),
  )
  const reloadRecords: Array<{ modelKey: string; engineId: string; underSwapLock: boolean }> = []
  const reloadedAfterRender = router.reloadedAfterRender.bind(router)
  t.mock.method(router, 'reloadedAfterRender', (modelKey: string, engineId: string) => {
    reloadRecords.push({ modelKey, engineId, underSwapLock: inSwapLock > 0 })
    reloadedAfterRender(modelKey, engineId)
  })

  // A gateway load of X that the render kills while it starts: the reload brings X up, and the gateway records it.
  rig.engine.control({ holdLoads: true })
  const gatewayLoadOfX = rig.modelRequest(X)
  await eventually(() => rig.daemon.deps.manager.status().state === 'starting' && rig.starts().length === 2, 'GPGS-C-101.5: X starting')
  assert.equal((await rig.gateAcquire()).status, 200)
  await rig.waitUnloaded()
  assert.equal((await rig.gateRelease()).status, 200)
  await rig.waitStarts(3)
  assert.equal(rig.daemon.deps.comfy?.modelKeyReloading(), X.key, 'the reload of X is under way, its readiness held')
  const chat = rig.modelRequest(X)
  await new Promise<void>((resolve) => setTimeout(resolve, 200))
  assert.equal(chat.settled, false, 'GPGS-C-005.7: the gateway request for X waits for the reload')
  rig.engine.control({})
  const answer = await chat.result
  assert.equal(answer.ok, true, chat.describe())
  await rig.waitLoaded(X)
  assert.equal(rig.starts().filter((start) => start.model === X.name).length, 2, 'GPGS-C-005.7: no second copy of X was started')
  assert.deepEqual(reloadRecords, [{ modelKey: X.key, engineId: 'stand-in', underSwapLock: true }], 'GPGS-C-101.5: the gateway records the reload, made under its swap lock')
  await gatewayLoadOfX.result

  // The engine removed from the registry during the next render: the reload does not start, with the engine gone text.
  const warnings: string[] = []
  const warn = console.warn
  t.mock.method(console, 'warn', (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '))
    warn(...args)
  })
  assert.equal((await rig.gateAcquire()).status, 200)
  await rig.waitUnloaded()
  t.mock.method(rig.daemon.deps.registry, 'get', () => undefined)
  const startsBefore = rig.starts().length
  assert.equal((await rig.gateRelease()).status, 200)
  await eventually(() => warnings.some((line) => line.includes('was updated or removed while ComfyUI was rendering')), 'GPGS-C-101.5: the engine gone warning')
  assert.equal(warnings.filter((line) => line.includes('was updated or removed while ComfyUI was rendering')).length, 1)
  assert.equal(rig.starts().length, startsBefore, 'the reload started nothing')
  assert.notEqual(rig.daemon.deps.manager.status().state, 'running', 'the primary stays unloaded')
})
