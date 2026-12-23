// contract:gpgs-construction and flow:gpgs-gateway-resolved-at-call (gpu-guard-split GPGS-C-101.1 to GPGS-C-101.3):
// the split guard takes every collaborator when it is built, names the one that is missing, offers no setter, and
// reaches the gateway (built after it) through collaborators resolved at call time. Fails on today's guard, which is
// built with two collaborators and wired by setters afterwards.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import type { StartOpts } from './manager'
import * as guardModule from './comfy-guard'
import type { ComfyGuard } from './comfy-guard'
import { tmpDir } from '../test-support/tmp'
import { RigEngine, RigHttp, RigRegistry, RigSettings, startOptsOf } from './test/test-support/guard-doubles'
import { MODEL_M } from './test/test-support/guard-rig'
import { ManualClock, settle } from './test/test-support/manual-clock'

/** The gateway as the split's `GuardGateway` names it (ModelRouter satisfies it). */
interface GuardGateway {
  poolEngineIds(): Iterable<string>
  stopPoolSlotsOnEngine(id: string, options: { force: true }): Promise<void>
  withSwapLock<T>(fn: () => Promise<T>): Promise<T>
  reloadedAfterRender(modelKey: string, engineId: string): void
}

/** The guard module as plan section 2 shapes it. */
interface SplitGuardModule {
  ComfyGuard: new (ports: Record<string, unknown>) => ComfyGuard
  bindableGateway?: () => { ports: Record<string, unknown>; bind(gateway: GuardGateway): void }
  systemGuardClock?: { now(): number; setTimeout(fire: () => void, ms: number): unknown; clearTimeout(handle: unknown): void }
}

const split = guardModule as unknown as SplitGuardModule
const REQUIRED_PORTS = ['store', 'manager', 'http', 'clock', 'stopPoolSlots', 'autoTune', 'swapLock', 'engineLookup', 'onReloaded'] as const
const TODAYS_SETTERS = ['setPoolStopper', 'setAutoTune', 'setSwapLock', 'setEngineLookup', 'setOnReloaded']

function doubles() {
  const effects: string[] = []
  const root = tmpDir('tllm-gpgs-construction-')
  const clock = new ManualClock()
  const settings = new RigSettings(join(root, 'data'))
  const registry = new RigRegistry(join(root, 'fs'), new Map([['e1', 'llama.cpp']]))
  registry.register('e1', MODEL_M.binary, true)
  const running: StartOpts = startOptsOf(MODEL_M, registry.engineFor(MODEL_M))
  const engine = new RigEngine(effects, (p) => registry.display(p), () => clock.now(), { state: 'running', opts: running })
  const http = new RigHttp(effects, () => 'engine', () => clock.now())
  const ports: Record<string, unknown> = {
    store: settings.store,
    manager: engine.manager,
    http: http.fetch,
    clock,
    stopPoolSlots: async () => {
      effects.push('stop pool slots')
    },
    autoTune: { isRunning: () => false, cancel: () => {} },
    swapLock: <T>(fn: () => Promise<T>) => fn(),
    engineLookup: registry.lookup,
    onReloaded: () => {},
  }
  return { effects, clock, engine, ports }
}

for (const port of REQUIRED_PORTS) {
  for (const empty of [undefined, null]) {
    test(`GPGS-C-101.1 building the guard with ${port} ${String(empty)} fails and names ${port}`, () => {
      const { ports } = doubles()
      ports[port] = empty
      assert.throws(
        () => new split.ComfyGuard(ports),
        (error: unknown) => error instanceof Error && error.message.includes(`ComfyGuard needs ${port}`),
      )
    })
  }
}

test('GPGS-C-101.1 the lease length is optional and defaults to 30 minutes', async (t) => {
  const before = process.env.TURBOLLM_COMFY_LEASE_MIN
  delete process.env.TURBOLLM_COMFY_LEASE_MIN
  t.after(() => {
    if (before !== undefined) process.env.TURBOLLM_COMFY_LEASE_MIN = before
  })
  const { ports, clock } = doubles()
  const guard = new split.ComfyGuard(ports)
  t.after(() => guard.stop())
  await guard.acquire('queue')
  assert.deepEqual(clock.pendingTimers().map((timer) => timer.delayMs), [1_800_000], 'one lease of 30 minutes, on the clock given')
})

test('GPGS-C-101.2 the guard offers no way to replace a collaborator after it is built', () => {
  const methods = Object.getOwnPropertyNames(split.ComfyGuard.prototype)
  assert.deepEqual(methods.filter((name) => TODAYS_SETTERS.includes(name)), [], "today's five setters are gone")
  assert.deepEqual(methods.filter((name) => /^(set|replace|use|with)[A-Z]/.test(name)), [], 'no other setter or replacement')
})

test('GPGS-C-101.3 a collaborator that resolves the gateway fails before the gateway is bound, and reaches it after', async (t) => {
  assert.equal(typeof split.bindableGateway, 'function', 'the guard module offers bindableGateway()')
  const gateway = split.bindableGateway!()
  const { ports } = doubles()
  const guard = new split.ComfyGuard({ ...ports, ...gateway.ports })
  t.after(() => guard.stop())
  await assert.rejects(guard.acquire('gateNode'), (error: unknown) => error instanceof Error && /gateway/.test(error.message) && /not bound/.test(error.message))
  assert.equal(guard.isBlocked(), false, 'no hold recorded as if the unload had worked')

  const calls: string[] = []
  gateway.bind({
    poolEngineIds: () => ['pool-a'],
    stopPoolSlotsOnEngine: async (id, options) => {
      calls.push(`stop ${id} force=${String(options.force)}`)
    },
    withSwapLock: async (fn) => {
      calls.push('swap lock')
      return fn()
    },
    reloadedAfterRender: (modelKey, engineId) => {
      calls.push(`reloaded ${modelKey} ${engineId}`)
    },
  })
  await guard.release('gateNode')
  await settle()
  await guard.acquire('gateNode')
  assert.deepEqual(calls.filter((call) => call.startsWith('stop')), ['stop pool-a force=true'], 'the bound gateway stops its pool slots once')
  assert.ok(calls.includes('swap lock'), 'the reload ran under the bound gateway swap lock')
})

test('GPGS-C-101.1 the system clock the daemon builds the guard with is offered by the guard module', () => {
  assert.equal(typeof split.systemGuardClock?.now, 'function')
  assert.equal(typeof split.systemGuardClock?.setTimeout, 'function')
  assert.equal(typeof split.systemGuardClock?.clearTimeout, 'function')
})
