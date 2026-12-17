import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readSttGpuMemory } from './gpu-memory'
import type { GpuInfo, SysInfo } from './sysinfo'

function sys(gpus: GpuInfo[]): SysInfo {
  return { os: 'win32/x64', cpu: 'test', cores: 8, ramMB: 32000, gpus }
}

const card = (vramMb: number, over: Partial<GpuInfo> = {}): GpuInfo => ({ name: 'gpu', vramMb, vendor: 'nvidia', ...over })
const never = () => new Promise<never>(() => {})

test('no GPU: no memory kind and no free figure, and the cards are not read', async () => {
  let reads = 0
  const reading = await readSttGpuMemory(sys([]), { readCards: async () => { reads++; return [] } })
  assert.deepEqual(reading, { memory: null, freeVramMb: null })
  assert.equal(reads, 0)
})

test('a primary GPU that shares system memory: shared, with no free figure, and the cards are not read', async () => {
  let reads = 0
  const apu = sys([card(16000, { vendor: 'amd', unified: true })])
  assert.deepEqual(await readSttGpuMemory(apu, { readCards: async () => { reads++; return [100] } }), { memory: 'shared', freeVramMb: null })
  assert.equal(reads, 0)
})

test('an iGPU beside a discrete card is not the primary GPU: the discrete card\'s VRAM is read', async () => {
  const both = sys([card(8000, { vendor: 'intel', unified: true }), card(16000)])
  assert.deepEqual(await readSttGpuMemory(both, { readCards: async () => [0, 6000] }), { memory: 'dedicated', freeVramMb: 10000 })
})

test('dedicated cards: the most free VRAM on any card, total minus used', async () => {
  const two = sys([card(24000), card(16000)])
  assert.deepEqual(await readSttGpuMemory(two, { readCards: async () => [23000, 2000] }), { memory: 'dedicated', freeVramMb: 14000 })
})

test('dedicated cards with no reading, or fewer readings than cards: free is unknown', async () => {
  const two = sys([card(24000), card(16000)])
  assert.deepEqual(await readSttGpuMemory(two, { readCards: async () => null }), { memory: 'dedicated', freeVramMb: null })
  assert.deepEqual(await readSttGpuMemory(two, { readCards: async () => [100] }), { memory: 'dedicated', freeVramMb: null })
})

test('a reader that throws gives an unknown free figure and does not throw', async () => {
  const reading = await readSttGpuMemory(sys([card(16000)]), { readCards: async () => { throw new Error('nvidia-smi') } })
  assert.deepEqual(reading, { memory: 'dedicated', freeVramMb: null })
})

test('a reader that hangs gives an unknown free figure after 3 seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const reading = readSttGpuMemory(sys([card(16000)]), { readCards: never })
  t.mock.timers.tick(3000)
  assert.deepEqual(await reading, { memory: 'dedicated', freeVramMb: null })
})
