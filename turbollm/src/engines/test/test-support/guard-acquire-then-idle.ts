// The child process of flow:gpgs-lease-process-exit (gpu-guard-split GPGS-C-002.7): builds the guard on the process
// clock with doubles for every other collaborator and a 30-minute lease, acquires as the gate node, prints "acquired"
// and then does nothing. With `--hold-plain-timer` (the method's control) it also holds a plain 30-minute timer that
// keeps the process alive, so the method can fail.
import { join } from 'node:path'
import { tmpDir } from '../../../test-support/tmp'
import { buildComfyGuard, processClock } from './comfy-guard-builder'
import { RigEngine, RigHttp, RigRegistry, RigSettings } from './guard-doubles'

const LEASE_MINUTES = 30
const root = tmpDir('tllm-gpgs-lease-exit-')
const effects: string[] = []
const settings = new RigSettings(join(root, 'data'))
const registry = new RigRegistry(join(root, 'fs'), new Map())
const engine = new RigEngine(effects, (p) => p, () => processClock.now(), { state: 'stopped', opts: null })
const http = new RigHttp(effects, () => 'engine', () => processClock.now())
const guard = buildComfyGuard({
  store: settings.store,
  manager: engine.manager,
  http: http.fetch,
  clock: processClock,
  stopPoolSlots: async () => {},
  autoTune: { isRunning: () => false, cancel: () => {} },
  swapLock: (fn) => fn(),
  engineLookup: registry.lookup,
  onReloaded: () => {},
  leaseMinutes: LEASE_MINUTES,
})
await guard.acquire('gateNode')
if (!guard.isBlocked()) throw new Error('the guard did not hold the GPU')
if (process.argv.includes('--hold-plain-timer')) setTimeout(() => {}, LEASE_MINUTES * 60_000)
process.stdout.write('acquired\n')
