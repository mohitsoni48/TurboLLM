// inspect:gpgs-unit-isolation, holder half (gpu-guard-split GPGS-C-102.4): the holder unit (GpuHolders,
// comfy-guard-holders.ts, plan section 2) is exercised with the manual clock and plain functions for its collaborators:
// no engine manager, no HTTP client, no network. Fails until the unit exists.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { ManualClock, settle } from './test/test-support/manual-clock'

type Holder = 'queue' | 'gateNode'

/** The holder unit as plan section 2 names it. */
interface GpuHolders {
  acquire(holder: Holder): Promise<void>
  release(holder: Holder): Promise<void>
  renew(holder: Holder): void
  holderList(): Holder[]
  isClaimed(): boolean
  isHeld(): boolean
  acquireCount(): number
  whenFree(signal?: AbortSignal): Promise<void>
  onChange(listener: () => void): () => void
}

type GpuHoldersClass = new (collaborators: Record<string, unknown>) => GpuHolders

const UNIT_FILE = join(import.meta.dirname, 'comfy-guard-holders.ts')
const LEASE_MS = 60_000

async function holderUnit(): Promise<GpuHoldersClass> {
  const unit = (await import(new URL('./comfy-guard-holders.ts', import.meta.url).href)) as { GpuHolders?: GpuHoldersClass }
  assert.equal(typeof unit.GpuHolders, 'function', 'comfy-guard-holders.ts exports GpuHolders')
  return unit.GpuHolders!
}

async function rig(options: { gate?: boolean } = {}) {
  const GpuHolders = await holderUnit()
  const clock = new ManualClock()
  const calls: string[] = []
  let isGateOn = options.gate ?? true
  let isReloading = false
  let hasSomethingToLoad = true
  let finishUnload = () => {}
  const holders = new GpuHolders({
    clock,
    leaseMs: LEASE_MS,
    isGateOn: () => isGateOn,
    isReloading: () => isReloading,
    unload: () => {
      calls.push('unload')
      return new Promise<void>((resolve) => {
        finishUnload = resolve
      })
    },
    reloadForRelease: async () => {
      calls.push('reload')
    },
    hasSomethingToLoad: () => hasSomethingToLoad,
    announceHeldChange: () => calls.push('announce'),
    warn: (text: string) => calls.push(`warn ${text}`),
  })
  return {
    holders,
    clock,
    calls,
    finishUnload: () => finishUnload(),
    setGate: (on: boolean) => {
      isGateOn = on
    },
    setReloading: (on: boolean) => {
      isReloading = on
    },
    setSomethingToLoad: (on: boolean) => {
      hasSomethingToLoad = on
    },
  }
}

test('GPGS-C-102.4 the holder unit counts holders: the first acquire unloads once, the last release reloads', async () => {
  const r = await rig()
  const first = r.holders.acquire('gateNode')
  const second = r.holders.acquire('queue')
  await settle()
  assert.deepEqual({ claimed: r.holders.isClaimed(), held: r.holders.isHeld(), unloads: r.calls.filter((c) => c === 'unload').length }, { claimed: true, held: false, unloads: 1 })
  r.finishUnload()
  await Promise.all([first, second])
  assert.equal(r.holders.isHeld(), true)
  assert.deepEqual(r.holders.holderList(), ['gateNode', 'queue'])
  assert.equal(r.calls.filter((c) => c === 'announce').length, 1, 'the hold starting is announced once')
  await r.holders.release('gateNode')
  assert.deepEqual({ held: r.holders.isHeld(), reloads: r.calls.filter((c) => c === 'reload').length }, { held: true, reloads: 0 })
  const last = r.holders.release('queue')
  assert.equal(r.holders.isHeld(), false, 'not held before the first wait')
  await last
  assert.equal(r.calls.filter((c) => c === 'reload').length, 1)
  assert.equal(r.holders.acquireCount(), 2)
})

test('GPGS-C-102.4 the holder unit: leases on the manual clock release only their holder, with one warning naming it', async () => {
  const r = await rig()
  const acquiring = r.holders.acquire('gateNode')
  r.finishUnload()
  await acquiring
  await r.clock.advance(LEASE_MS / 2, settle)
  await r.holders.acquire('queue')
  await r.clock.advance(LEASE_MS / 2 - 1, settle)
  assert.deepEqual(r.holders.holderList(), ['gateNode', 'queue'])
  await r.clock.advance(1, settle)
  assert.deepEqual(r.holders.holderList(), ['queue'])
  assert.equal(r.calls.filter((c) => c.startsWith('warn') && c.includes('gateNode')).length, 1)
  r.holders.renew('queue')
  await r.clock.advance(LEASE_MS - 1, settle)
  assert.deepEqual(r.holders.holderList(), ['queue'], 'the renewal restarted the lease')
  await r.clock.advance(1, settle)
  assert.deepEqual(r.holders.holderList(), [])
  assert.equal(r.calls.filter((c) => c === 'reload').length, 1, 'the last expiry reloads')
  assert.equal(r.clock.pendingTimers().length, 0)
})

test('GPGS-C-102.4 the holder unit: the gate toggle, the wait for a free GPU and change notices', async () => {
  const r = await rig({ gate: false })
  await r.holders.acquire('gateNode')
  assert.deepEqual({ holders: r.holders.holderList(), unloads: r.calls.length, timers: r.clock.pendingTimers().length }, { holders: [], unloads: 0, timers: 0 })
  r.setGate(true)
  let notices = 0
  const off = r.holders.onChange(() => notices++)
  const acquiring = r.holders.acquire('gateNode')
  r.finishUnload()
  await acquiring
  assert.ok(notices >= 2, 'told when the holder is added and when the hold starts')
  let isFree = false
  void r.holders.whenFree().then(() => {
    isFree = true
  })
  r.setReloading(true)
  r.setSomethingToLoad(true)
  await r.holders.release('gateNode')
  await settle()
  assert.equal(isFree, false, 'a reload under way still waits')
  r.setReloading(false)
  off()
  const seen = notices
  const lastAcquire = r.holders.acquire('queue')
  r.finishUnload()
  await lastAcquire
  assert.equal(notices, seen, 'an unsubscribed listener is told nothing')
})

test('GPGS-C-102.4 the holder unit source imports no engine manager, no HTTP client and no real timer', () => {
  const source = readFileSync(UNIT_FILE, 'utf8')
  const imports = source.split('\n').filter((line) => /^\s*import\b/.test(line))
  assert.deepEqual(imports.filter((line) => /manager|slot-cache|fetch|undici|node:http/.test(line)), [], 'no engine manager or HTTP import')
  const realTimers = source.split('\n').filter((line) => /(^|[^.\w])(setTimeout|setInterval|clearTimeout|Date\.now)\(/.test(line))
  assert.deepEqual(realTimers, [], 'every timer and time read goes through the clock')
})
