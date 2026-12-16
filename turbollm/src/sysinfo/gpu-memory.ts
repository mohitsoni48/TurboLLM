// The GPU memory speech-to-text can count on (ADR-503): whether the primary GPU has its own VRAM or shares system
// memory, and for its own VRAM how much is free on the card with the most. whisper takes only what is spare (ADR-460),
// and a GPU that shares system memory has no VRAM figure to judge.
import type { SttGpuMemory } from '../contract/voice'
import { readGpuVramPerCardMb } from '../bench/gpu-vram'
import { primaryVendor, type SysInfo } from './sysinfo'

export interface SttGpuMemoryReading {
  memory: SttGpuMemory | null
  /** The most free VRAM on any dedicated card, in MB; null for shared memory and when it cannot be read. */
  freeVramMb: number | null
}

export interface GpuMemoryDeps {
  /** Each card's VRAM use in MB, in sysinfo's order. */
  readCards: (sys: SysInfo) => Promise<number[] | null>
}

/** Longest a reading may take (nvidia-smi and rocm-smi each allow 8 s): past it the free figure is unknown. */
const READ_TIMEOUT_MS = 3000

/** Never throws. */
export async function readSttGpuMemory(sys: SysInfo, deps: Partial<GpuMemoryDeps> = {}): Promise<SttGpuMemoryReading> {
  if (sys.gpus.length === 0) return { memory: null, freeVramMb: null }
  if (primaryGpu(sys)?.unified) return { memory: 'shared', freeVramMb: null }
  return { memory: 'dedicated', freeVramMb: await mostFreeVramMb(sys, deps.readCards ?? readGpuVramPerCardMb) }
}

function primaryGpu(sys: SysInfo): SysInfo['gpus'][number] | undefined {
  const vendor = primaryVendor(sys)
  return sys.gpus.find((g) => g.vendor === vendor)
}

async function mostFreeVramMb(sys: SysInfo, readCards: GpuMemoryDeps['readCards']): Promise<number | null> {
  const usedMb = await withinTimeout(readCards(sys).catch(() => null))
  if (!usedMb || usedMb.length < sys.gpus.length) return null
  return Math.max(...sys.gpus.map((g, i) => g.vramMb - usedMb[i]))
}

function withinTimeout<T>(reading: Promise<T | null>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), READ_TIMEOUT_MS)
    timer.unref?.()
  })
  return Promise.race([reading, timeout]).finally(() => clearTimeout(timer))
}
